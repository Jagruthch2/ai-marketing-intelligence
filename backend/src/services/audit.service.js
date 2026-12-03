// Audit orchestration (Stage 5): crawl -> deterministic SEO metrics -> deterministic score -> AI advice.
//
// runAudit returns a PUBLIC report. It never contains raw HTML bodies, response headers, redirect
// chains or resolved IP addresses. An initial-crawl failure throws an AuditError (the API maps it to
// an HTTP status) and Gemini is not called. An AI failure never fails the audit: the report keeps all
// deterministic results and carries an AI result with status "unavailable" or "failed".
import { crawlWebsite } from './crawler.service.js';
import { analyzeSeo, SEO_METRIC_IDS } from './seo.service.js';
import { calculateSeoScore } from './scoring.service.js';
import { generateRecommendations, skippedAiResult } from './ai.service.js';

const MAX_PUBLIC_TEXT = 500;

export class AuditError extends Error {
  constructor(code, message, httpStatus) {
    super(message);
    this.name = 'AuditError';
    this.code = code;
    this.httpStatus = httpStatus;
  }
}

// Failure codes of the INITIAL URL that mean the submitted destination is not allowed (HTTP 400).
const REJECTED_DESTINATION_CODES = new Set([
  'EMPTY_URL', 'INVALID_URL', 'UNSUPPORTED_PROTOCOL', 'CREDENTIALS_NOT_ALLOWED', 'URL_TOO_LONG',
  'BLOCKED_HOST', 'UNSUPPORTED_PORT',
]);
const TIMEOUT_CODES = new Set(['TIMEOUT', 'CRAWL_DEADLINE_EXCEEDED']);

// 400 prohibited/invalid destination, 504 initial timeout, 502 every other initial network or HTTP failure.
export function httpStatusForInitialFailure(code) {
  if (REJECTED_DESTINATION_CODES.has(code)) return 400;
  if (TIMEOUT_CODES.has(code)) return 504;
  return 502;
}

// Copies a value, shortening long strings so page text cannot bloat the public response.
function clip(value) {
  if (typeof value === 'string') return value.length > MAX_PUBLIC_TEXT ? `${value.slice(0, MAX_PUBLIC_TEXT)}…` : value;
  if (Array.isArray(value)) return value.map(clip);
  if (value && typeof value === 'object') {
    // Finding IDs are references and must stay exact.
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, key === 'id' ? item : clip(item)]));
  }
  return value;
}

function publicMetric(metric) {
  const { evidence, findings, ...summary } = metric;
  return summary;
}

function buildPages(crawlReport, metrics) {
  const byMetric = (id) => new Map((metrics.find((metric) => metric.id === id)?.evidence ?? []).map((item) => [item.pageUrl, item]));
  const metadata = byMetric(SEO_METRIC_IDS.metadata);
  const h1 = byMetric(SEO_METRIC_IDS.h1);
  const indexability = byMetric(SEO_METRIC_IDS.indexability);
  const structuredData = byMetric(SEO_METRIC_IDS.structuredData);
  const checks = (map, url) => {
    const { pageUrl, ...rest } = map.get(url) ?? {};
    return pageUrl === undefined ? null : clip(rest);
  };
  return crawlReport.pages.map((page) => ({
    url: page.url,
    depth: page.depth,
    status: page.status,
    contentType: page.contentType,
    metadata: checks(metadata, page.url),
    h1: checks(h1, page.url),
    indexability: checks(indexability, page.url),
    structuredData: checks(structuredData, page.url),
  }));
}

function buildLimitations(crawlReport, overallScore, metrics) {
  const limitations = [];
  if (crawlReport.status === 'partial') {
    limitations.push(`The crawl was partial (${crawlReport.terminationReason}); ${crawlReport.counts.analysedPages} page(s) were analysed, so results may not represent the whole site.`);
  }
  if (overallScore.provisional) {
    limitations.push('The overall score is provisional because some metrics were unavailable, partial or based on incomplete coverage.');
  }
  for (const excluded of overallScore.excludedMetrics) {
    limitations.push(`${excluded.name} is excluded from the overall score (${excluded.reason}).`);
  }
  for (const metric of metrics) limitations.push(...metric.limitations);
  return [...new Set(limitations)];
}

// options (internal; the API never passes user input here):
//   signal                      AbortSignal, e.g. the client disconnected
//   crawl, analyze, score, recommend   injectable steps, used by tests
//   crawlOptions, aiOptions     forwarded to the crawler / AI service
export async function runAudit(url, options = {}) {
  const {
    signal,
    crawl = crawlWebsite,
    analyze = analyzeSeo,
    score = calculateSeoScore,
    recommend = generateRecommendations,
    crawlOptions = {},
    aiOptions = {},
  } = options;

  const crawlReport = await crawl(url, { ...crawlOptions, signal });
  if (crawlReport.status === 'failed') {
    const failure = crawlReport.failure ?? {};
    throw new AuditError(
      failure.code ?? 'INITIAL_CRAWL_FAILED',
      failure.message ?? 'The website could not be crawled.',
      httpStatusForInitialFailure(failure.code),
    );
  }

  const metrics = analyze(crawlReport);
  const overallScore = score(metrics, crawlReport);
  const findings = metrics.flatMap((metric) => metric.findings).map(clip);
  const limitations = buildLimitations(crawlReport, overallScore, metrics);
  const publicMetrics = metrics.map(publicMetric);
  const crawlSummary = {
    status: crawlReport.status,
    terminationReason: crawlReport.terminationReason,
    durationMs: crawlReport.durationMs,
    counts: crawlReport.counts,
    coverage: overallScore.crawlCoverage,
  };

  let aiRecommendations;
  if (signal?.aborted) {
    aiRecommendations = skippedAiResult('AUDIT_NOT_COMPLETED');
  } else {
    try {
      aiRecommendations = await recommend(
        { auditedUrl: crawlReport.auditedUrl, crawl: crawlSummary, overallScore, metrics: publicMetrics, findings, limitations },
        { signal, ...aiOptions },
      );
    } catch {
      aiRecommendations = {
        status: 'failed',
        recommendations: [],
        code: 'AI_SERVICE_ERROR',
        message: 'AI recommendations are unavailable because of an unexpected error.',
        validationIssues: [],
      };
    }
  }

  return {
    requestedUrl: crawlReport.requestedUrl,
    auditedUrl: crawlReport.auditedUrl,
    status: crawlReport.status,
    crawl: crawlSummary,
    overallScore: {
      score: overallScore.score,
      status: overallScore.status,
      provisional: overallScore.provisional,
      availableOriginalWeight: overallScore.availableOriginalWeight,
      totalOriginalWeight: overallScore.totalOriginalWeight,
      contributions: overallScore.contributions,
      excludedMetrics: overallScore.excludedMetrics,
    },
    metrics: publicMetrics,
    pages: buildPages(crawlReport, metrics),
    internalLinks: (metrics.find((metric) => metric.id === SEO_METRIC_IDS.brokenLinks)?.evidence ?? []).map(clip),
    findings,
    aiRecommendations,
    warnings: crawlReport.warnings,
    limitations,
  };
}
