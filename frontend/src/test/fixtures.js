// Hand-written report fixtures that follow the shape returned by POST /api/audit
// (see backend/src/services/audit.service.js). They are test data, not real audit results.
export const ROOT = 'https://site.test/'

const metadataField = (text, length, valid) => ({ text, present: text !== '', hasText: text !== '', length, lengthValid: valid, tagCount: 1 })

export const GONE_FINDING_ID = `broken_internal_links:${encodeURIComponent('https://site.test/gone')}:http-404`

export function makeLinks(count) {
  return Array.from({ length: count }, (_, index) => ({
    url: `https://site.test/page-${index}`,
    responseUrl: `https://site.test/page-${index}`,
    status: 200,
    outcome: 'response',
    result: 'healthy',
    failureClassification: null,
    failureCode: null,
    sourcePages: [ROOT],
  }))
}

export function makeReport(overrides = {}) {
  return {
    requestedUrl: 'https://site.test',
    auditedUrl: ROOT,
    status: 'completed',
    crawl: {
      status: 'completed',
      terminationReason: 'queue-exhausted',
      durationMs: 4200,
      counts: { httpRequests: 6, analysedPages: 2 },
      coverage: {
        status: 'completed',
        analysedPages: 2,
        trackedDestinations: 3,
        discoveredInternalLinks: 3,
        verifiedInternalLinks: 3,
        unknownInternalLinks: 0,
        uncheckedInternalLinks: 0,
      },
    },
    overallScore: {
      score: 69,
      status: 'final',
      provisional: false,
      availableOriginalWeight: 100,
      totalOriginalWeight: 100,
      contributions: [
        { id: 'metadata', name: 'Title and meta description', score: 50, weight: 25, weightedContribution: 12.5 },
      ],
      excludedMetrics: [],
    },
    metrics: [
      { id: 'metadata', name: 'Title and meta description', weight: 25, score: 50, status: 'fail', evaluatedItems: 2, passingCount: 1, failingCount: 1, unknownCount: 0, uncheckedCount: 0 },
      { id: 'broken_internal_links', name: 'Broken internal links', weight: 30, score: 66.7, status: 'fail', evaluatedItems: 3, passingCount: 2, failingCount: 1, unknownCount: 0, uncheckedCount: 0, verifiedCount: 3 },
      { id: 'h1_quality', name: 'H1 heading quality', weight: 15, score: 100, status: 'pass', evaluatedItems: 2, passingCount: 2, failingCount: 0, unknownCount: 0, uncheckedCount: 0 },
      { id: 'indexability_signals', name: 'Indexability signals', weight: 20, score: 100, status: 'pass', evaluatedItems: 2, passingCount: 2, failingCount: 0, unknownCount: 0, uncheckedCount: 0 },
      { id: 'structured_data', name: 'Structured data readiness', weight: 10, score: 50, status: 'fail', evaluatedItems: 2, passingCount: 1, failingCount: 1, unknownCount: 0, uncheckedCount: 0 },
    ],
    pages: [
      {
        url: ROOT,
        depth: 0,
        status: 200,
        contentType: 'text/html',
        metadata: { passed: true, title: metadataField('A good page title that is long enough', 38, true), description: metadataField('D'.repeat(80), 80, true) },
        h1: { passed: true, headingCount: 1, headings: ['Home'] },
        indexability: { passed: true, indexability: 'no-blocking-directive-found', metaDirectives: [], xRobotsTag: null, canonical: [{ href: ROOT, url: ROOT }], canonicalAnomalies: [] },
        structuredData: { passed: true, jsonLdScriptCount: 1, malformedScripts: [], discoveredTypes: [{ type: 'Organization', schemaOrgContext: true, recognised: true }], recognisedTypes: ['Organization'] },
      },
      {
        url: 'https://site.test/about',
        depth: 1,
        status: 200,
        contentType: 'text/html',
        metadata: { passed: false, title: metadataField('Short', 5, false), description: metadataField('', 0, false) },
        h1: { passed: true, headingCount: 1, headings: ['About'] },
        indexability: { passed: true, indexability: 'no-blocking-directive-found', metaDirectives: [], xRobotsTag: null, canonical: [], canonicalAnomalies: ['canonical-missing'] },
        structuredData: { passed: false, jsonLdScriptCount: 0, malformedScripts: [], discoveredTypes: [], recognisedTypes: [] },
      },
    ],
    internalLinks: [
      ...makeLinks(2),
      { url: 'https://site.test/gone', responseUrl: 'https://site.test/gone', status: 404, outcome: 'response', result: 'broken', failureClassification: 'confirmed-missing', failureCode: null, sourcePages: [ROOT, 'https://site.test/about'] },
    ],
    findings: [
      {
        id: GONE_FINDING_ID,
        metricId: 'broken_internal_links',
        subject: 'https://site.test/gone',
        code: 'http-404',
        severity: 'error',
        message: 'The linked destination returned HTTP 404 (confirmed-missing).',
      },
    ],
    aiRecommendations: {
      status: 'generated',
      code: null,
      message: 'Recommendations generated from the deterministic audit evidence.',
      validationIssues: [],
      recommendations: [
        {
          priority: 'high',
          title: 'Fix the broken link to /gone',
          explanation: 'Two pages link to a page that returns HTTP 404.',
          actionableSteps: ['Update or remove the link on the home page.', 'Update or remove the link on the about page.'],
          expectedBenefit: 'Visitors and crawlers no longer hit a dead end.',
          estimatedEffort: 'low',
          findingIds: [GONE_FINDING_ID],
        },
      ],
    },
    warnings: [],
    limitations: ['Pages are read as static HTML.'],
    ...overrides,
  }
}

export function makePartialReport(overrides = {}) {
  const report = makeReport()
  report.status = 'partial'
  report.crawl = {
    ...report.crawl,
    status: 'partial',
    terminationReason: 'request-budget',
    coverage: { ...report.crawl.coverage, status: 'partial', verifiedInternalLinks: 2, unknownInternalLinks: 1, uncheckedInternalLinks: 4 },
  }
  report.overallScore = { ...report.overallScore, status: 'provisional', provisional: true }
  // A 100% link score with incomplete coverage must still read "Partial".
  report.metrics = report.metrics.map((metric) =>
    metric.id === 'broken_internal_links'
      ? { ...metric, score: 100, status: 'partial', failingCount: 0, passingCount: 2, unknownCount: 1, uncheckedCount: 4, verifiedCount: 2 }
      : metric,
  )
  report.warnings = [{ code: 'CRAWL_REQUEST_BUDGET', message: 'The limit of 100 HTTP requests was reached.' }]
  return { ...report, ...overrides }
}
