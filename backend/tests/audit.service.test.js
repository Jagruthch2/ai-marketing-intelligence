import { describe, it, expect, vi } from 'vitest';
import { runAudit, AuditError, httpStatusForInitialFailure } from '../src/services/audit.service.js';
import {
  makeCrawlReport, makeFailedCrawl, validRecommendation, fakeOpenAiClient, completedResponse,
  GONE_FINDING_ID, RAW_BODY_MARKER, ROOT, ABOUT,
} from './helpers/audit-fixtures.js';

const ENV = { OPENAI_API_KEY: 'sk-test', OPENAI_MODEL: 'test-model' };
const audit = (crawlReport, options = {}) => runAudit('https://site.test', { crawl: async () => crawlReport, ...options });

describe('runAudit', () => {
  it('combines deterministic crawl, metrics, score and AI recommendations into a public report', async () => {
    const client = fakeOpenAiClient(() => completedResponse({ recommendations: [validRecommendation([GONE_FINDING_ID])] }));
    const report = await audit(makeCrawlReport(), { aiOptions: { env: ENV, client } });

    expect(report).toMatchObject({
      requestedUrl: 'https://site.test',
      auditedUrl: ROOT,
      status: 'completed',
      crawl: { status: 'completed', terminationReason: 'queue-exhausted', coverage: { analysedPages: 2 } },
      aiRecommendations: { status: 'generated' },
    });
    expect(report.metrics.map(({ id }) => id)).toEqual(['metadata', 'broken_internal_links', 'h1_quality', 'indexability_signals', 'structured_data']);
    expect(report.overallScore).toMatchObject({ status: 'final', provisional: false });
    expect(report.overallScore.score).toBeCloseTo(report.overallScore.contributions.reduce((sum, item) => sum + item.weightedContribution, 0), 5);
    expect(report.pages.map(({ url }) => url)).toEqual([ROOT, ABOUT]);
    expect(report.pages[0].metadata.passed).toBe(true);
    expect(report.pages[1].metadata.passed).toBe(false);
    expect(report.internalLinks.find(({ url }) => url.endsWith('/gone'))).toMatchObject({ status: 404, result: 'broken', sourcePages: [ROOT, ABOUT] });
    expect(report.findings.map(({ id }) => id)).toContain(GONE_FINDING_ID);
    expect(report.aiRecommendations.recommendations[0].findingIds).toEqual([GONE_FINDING_ID]);
  });

  it('is deterministic: the AI result never changes metrics or the score', async () => {
    const withAi = await audit(makeCrawlReport(), { aiOptions: { env: ENV, client: fakeOpenAiClient(() => completedResponse({ recommendations: [] })) } });
    const withoutAi = await audit(makeCrawlReport(), { aiOptions: { env: {} } });

    expect(withoutAi.aiRecommendations.status).toBe('unavailable');
    expect({ ...withAi, aiRecommendations: null }).toEqual({ ...withoutAi, aiRecommendations: null });
  });

  it('never exposes raw HTML, headers or redirect chains', async () => {
    const json = JSON.stringify(await audit(makeCrawlReport()));

    expect(json).not.toContain(RAW_BODY_MARKER);
    expect(json).not.toContain('<html');
    expect(json).not.toContain('x-robots-tag');
    expect(json).not.toContain('redirectChain');
    expect(json).not.toContain('"headers"');
  });

  it('keeps the audit and score when the AI call fails or throws', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const failing = fakeOpenAiClient(() => { throw Object.assign(new Error('boom'), { name: 'APIConnectionTimeoutError' }); });
    const timedOut = await audit(makeCrawlReport(), { aiOptions: { env: ENV, client: failing } });
    const thrown = await audit(makeCrawlReport(), { recommend: async () => { throw new Error('unexpected'); } });

    expect(timedOut.aiRecommendations).toMatchObject({ status: 'unavailable', code: 'AI_TIMEOUT', recommendations: [] });
    expect(thrown.aiRecommendations).toMatchObject({ status: 'failed', recommendations: [] });
    for (const report of [timedOut, thrown]) {
      expect(report.overallScore.score).not.toBeNull();
      expect(report.metrics).toHaveLength(5);
    }
  });

  it('reports a partial crawl as a provisional audit and tells the AI service about coverage', async () => {
    const recommend = vi.fn(async () => ({ status: 'skipped', recommendations: [], code: null, message: '', validationIssues: [] }));
    const report = await audit(
      makeCrawlReport({ status: 'partial', terminationReason: 'request-budget', warnings: [{ code: 'CRAWL_REQUEST_BUDGET', message: 'The limit of 100 HTTP requests was reached.' }] }),
      { recommend },
    );

    expect(report).toMatchObject({ status: 'partial', crawl: { status: 'partial', terminationReason: 'request-budget' }, overallScore: { provisional: true, status: 'provisional' } });
    expect(report.warnings).toHaveLength(1);
    expect(report.limitations.join(' ')).toContain('crawl was partial');
    expect(recommend.mock.calls[0][0]).toMatchObject({ crawl: { status: 'partial' }, overallScore: { provisional: true } });
  });

  it('throws an AuditError and does not call OpenAI when the initial crawl fails', async () => {
    const recommend = vi.fn();
    const failure = audit(makeFailedCrawl('TIMEOUT', 'The request timed out.'), { recommend });

    await expect(failure).rejects.toMatchObject({ name: 'AuditError', code: 'TIMEOUT', httpStatus: 504, message: 'The request timed out.' });
    await expect(failure).rejects.toBeInstanceOf(AuditError);
    expect(recommend).not.toHaveBeenCalled();
  });

  it('skips AI when the request was already cancelled', async () => {
    const recommend = vi.fn();
    const controller = new AbortController();
    controller.abort();
    const report = await audit(makeCrawlReport(), { recommend, signal: controller.signal });

    expect(report.aiRecommendations).toMatchObject({ status: 'skipped', recommendations: [] });
    expect(recommend).not.toHaveBeenCalled();
  });

  it('passes the signal to the crawler but no user-controlled options', async () => {
    const crawl = vi.fn(async () => makeCrawlReport());
    const controller = new AbortController();
    await runAudit('https://site.test', { crawl, signal: controller.signal, aiOptions: { env: {} } });

    expect(crawl).toHaveBeenCalledWith('https://site.test', { signal: controller.signal });
  });
});

describe('httpStatusForInitialFailure', () => {
  it.each([
    ['BLOCKED_HOST', 400], ['UNSUPPORTED_PROTOCOL', 400], ['UNSUPPORTED_PORT', 400], ['INVALID_URL', 400],
    ['TIMEOUT', 504], ['CRAWL_DEADLINE_EXCEEDED', 504],
    ['NETWORK_ERROR', 502], ['DNS_LOOKUP_FAILED', 502], ['INITIAL_HTTP_ERROR', 502], ['INITIAL_NOT_HTML', 502],
    ['ROBOTS_DISALLOWED', 502], [undefined, 502],
  ])('%s -> %i', (code, status) => {
    expect(httpStatusForInitialFailure(code)).toBe(status);
  });
});
