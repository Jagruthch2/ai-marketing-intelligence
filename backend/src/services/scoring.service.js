import { SEO_METRIC_IDS, SEO_METRIC_WEIGHTS } from './seo.service.js';

const METRIC_ORDER = Object.values(SEO_METRIC_IDS);
const VALID_METRIC_STATUSES = new Set(['pass', 'fail', 'partial', 'unavailable']);

function hasEligibleHtmlPage(crawlReport) {
  return Array.isArray(crawlReport?.pages) && crawlReport.pages.some((page) => {
    if (typeof page?.body !== 'string' || page.body.trim() === '' || page.status === 204 || page.status === 205) return false;
    if (Number.isFinite(page.status) && (page.status < 200 || page.status >= 300)) return false;
    if (page.contentType === null || page.contentType === undefined) {
      return /^\s*(<!doctype\s+html|<html[\s>])/i.test(page.body.replace(/^\uFEFF/, '').slice(0, 1024));
    }
    const contentType = String(page.contentType).split(';')[0].trim().toLowerCase();
    return ['text/html', 'application/xhtml+xml'].includes(contentType);
  });
}

function crawlCoverage(crawlReport, linkMetric) {
  const counts = crawlReport?.counts ?? {};
  return {
    status: crawlReport?.status ?? 'unknown',
    terminationReason: crawlReport?.terminationReason ?? null,
    analysedPages: counts.analysedPages ?? crawlReport?.pages?.length ?? 0,
    trackedDestinations: counts.discoveredDestinations ?? crawlReport?.links?.length ?? 0,
    discoveredInternalLinks: counts.discoveredInternalLinks ??
      (crawlReport?.links ?? []).filter((link) => Array.isArray(link.sourcePages) && link.sourcePages.length > 0).length,
    verifiedInternalLinks: linkMetric?.verifiedCount ?? 0,
    unknownInternalLinks: linkMetric?.unknownCount ?? 0,
    uncheckedInternalLinks: linkMetric?.uncheckedCount ?? 0,
    httpRequests: counts.httpRequests ?? null,
  };
}

// Combines only validated metric scores. It performs no crawling or metric analysis.
export function calculateSeoScore(metrics, crawlReport) {
  const byId = new Map((Array.isArray(metrics) ? metrics : []).map((metric) => [metric?.id, metric]));
  const contributions = [];
  const excludedMetrics = [];
  let weightedPoints = 0;
  let availableOriginalWeight = 0;
  let hasPartialMetric = false;
  const initialCrawlFailed = crawlReport?.status === 'failed' || crawlReport?.failure != null;
  const hasPages = hasEligibleHtmlPage(crawlReport);

  for (const id of METRIC_ORDER) {
    const weight = SEO_METRIC_WEIGHTS[id];
    const metric = byId.get(id);
    let reason = null;
    if (initialCrawlFailed) {
      reason = 'initial-crawl-failed';
    } else if (!hasPages) {
      reason = 'no-eligible-html-pages';
    } else if (!metric) {
      reason = 'metric-missing';
    } else if (!VALID_METRIC_STATUSES.has(metric.status)) {
      reason = 'invalid-metric-status';
    } else if (metric.status === 'unavailable' || metric.score === null) {
      reason = 'metric-unavailable';
    } else if (typeof metric.score !== 'number' || !Number.isFinite(metric.score) || metric.score < 0 || metric.score > 100) {
      reason = 'invalid-metric-score';
    }

    if (reason) {
      excludedMetrics.push({ id, name: metric?.name ?? id, weight, reason });
      continue;
    }

    const weightedContribution = metric.score * weight / 100;
    contributions.push({
      id,
      name: metric.name,
      score: metric.score,
      weight,
      weightedContribution,
    });
    weightedPoints += metric.score * weight;
    availableOriginalWeight += weight;
    if (metric.status === 'partial') hasPartialMetric = true;
  }

  const canScore = !initialCrawlFailed && hasPages && availableOriginalWeight > 0;
  const rawOverall = canScore ? weightedPoints / availableOriginalWeight : null;
  const score = rawOverall === null ? null : Math.round((rawOverall + Number.EPSILON) * 100) / 100;
  const provisional = canScore && (
    excludedMetrics.length > 0 ||
    hasPartialMetric ||
    crawlReport?.status === 'partial'
  );
  const linkMetric = byId.get(SEO_METRIC_IDS.brokenLinks);

  return {
    score,
    status: score === null ? 'unavailable' : provisional ? 'provisional' : 'final',
    provisional,
    contributions,
    excludedMetrics,
    availableOriginalWeight,
    totalOriginalWeight: METRIC_ORDER.reduce((total, id) => total + SEO_METRIC_WEIGHTS[id], 0),
    crawlCoverage: crawlCoverage(crawlReport, linkMetric),
  };
}
