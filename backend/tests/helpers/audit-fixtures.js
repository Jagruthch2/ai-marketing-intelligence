// Shared fixtures for the Stage 5 tests. Nothing here touches the network or Gemini.
import { ApiError } from '@google/genai';
import { analyzeSeo } from '../../src/services/seo.service.js';
import { calculateSeoScore } from '../../src/services/scoring.service.js';

export const ROOT = 'https://site.test/';
export const ABOUT = 'https://site.test/about';
export const GONE = 'https://site.test/gone';
export const RAW_BODY_MARKER = 'RAW-BODY-MARKER-9f3a';

const goodHtml = `<html><head><title>${'T'.repeat(35)}</title><meta name="description" content="${'D'.repeat(80)}">
  <script type="application/ld+json">{"@context":"https://schema.org","@type":"Organization"}</script></head>
  <body><h1>Home</h1><p>${RAW_BODY_MARKER}</p></body></html>`;
const badHtml = `<html><head></head><body><p>${RAW_BODY_MARKER}</p></body></html>`;

const page = (url, body, depth) => ({
  url,
  requestedUrl: url,
  depth,
  status: 200,
  contentType: 'text/html',
  headers: { 'content-type': 'text/html', 'x-robots-tag': 'all' },
  redirectChain: [],
  body,
});
const link = (url, fields) => ({
  url,
  depth: 1,
  isStart: false,
  sourcePages: [ROOT],
  checked: true,
  outcome: 'response',
  status: 200,
  responseUrl: url,
  finalUrl: url,
  contentType: 'text/html',
  redirectChain: [],
  failureCode: null,
  error: null,
  analysis: 'analysed',
  ...fields,
});

export function makeCrawlReport(overrides = {}) {
  const pages = [page(ROOT, goodHtml, 0), page(ABOUT, badHtml, 1)];
  const links = [
    link(ROOT, { isStart: true, depth: 0, sourcePages: [] }),
    link(ABOUT, {}),
    link(GONE, { status: 404, analysis: 'http-error', sourcePages: [ROOT, ABOUT] }),
  ];
  return {
    requestedUrl: 'https://site.test',
    startUrl: ROOT,
    auditedUrl: ROOT,
    auditedHostname: 'site.test',
    status: 'completed',
    terminationReason: 'queue-exhausted',
    failure: null,
    startedAt: '2026-01-01T00:00:00.000Z',
    durationMs: 1200,
    counts: {
      httpRequests: 4, robotsRequests: 1, discoveredDestinations: links.length,
      discoveredInternalLinks: 2, destinationsWithHttpOutcome: 3, analysedPages: pages.length, untrackedLinks: 0,
    },
    pages,
    links,
    brokenLinks: [],
    warnings: [],
    ...overrides,
  };
}

export function makeFailedCrawl(code, message = 'The website could not be reached.') {
  return makeCrawlReport({
    status: 'failed',
    auditedUrl: null,
    auditedHostname: null,
    terminationReason: 'initial-url-failed',
    failure: { stage: 'initial-url', code, message, status: null },
    pages: [],
    links: [],
    counts: { httpRequests: 1, robotsRequests: 1, discoveredDestinations: 1, discoveredInternalLinks: 0, destinationsWithHttpOutcome: 0, analysedPages: 0, untrackedLinks: 0 },
  });
}

// Builds the evidence object the audit service hands to the AI service, from real deterministic code.
export function makeEvidence(crawlReport = makeCrawlReport()) {
  const metrics = analyzeSeo(crawlReport);
  const overallScore = calculateSeoScore(metrics, crawlReport);
  return {
    auditedUrl: crawlReport.auditedUrl,
    crawl: { status: crawlReport.status, terminationReason: crawlReport.terminationReason, coverage: overallScore.crawlCoverage },
    overallScore,
    metrics: metrics.map(({ evidence, findings, ...summary }) => summary),
    findings: metrics.flatMap((metric) => metric.findings),
    limitations: ['Example limitation.'],
  };
}

export const validRecommendation = (findingIds, overrides = {}) => ({
  priority: 'high',
  title: 'Fix the broken link',
  explanation: 'A linked page returns HTTP 404.',
  actionableSteps: ['Update or remove the link on the source page.'],
  expectedBenefit: 'Visitors and crawlers no longer hit a dead end.',
  estimatedEffort: 'low',
  findingIds,
  ...overrides,
});

// A minimal fake of the GoogleGenAI client: models.generateContent(params) returns what `respond` gives.
export function fakeGeminiClient(respond) {
  const calls = [];
  return {
    calls,
    models: {
      generateContent: async (params) => {
        calls.push(params);
        return respond(params);
      },
    },
  };
}

// Mirrors the parts of a real GenerateContentResponse that the service reads.
export const completedResponse = (payload, finishReason = 'STOP') => {
  const text = typeof payload === 'string' ? payload : JSON.stringify(payload);
  return { candidates: [{ finishReason, content: { role: 'model', parts: [{ text }] } }], text };
};

// Builds the error the SDK throws for a non-2xx response: an ApiError whose message is the JSON body.
export const geminiApiError = (status, error = {}) =>
  new ApiError({ status, message: JSON.stringify({ error: { code: status, message: 'provider detail', ...error } }) });

export const GONE_FINDING_ID = `broken_internal_links:${encodeURIComponent(GONE)}:http-404`;
