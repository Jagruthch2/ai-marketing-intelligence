import { describe, it, expect, vi, afterEach } from 'vitest';
import http from 'node:http';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { runAudit } from '../src/services/audit.service.js';
import { crawlWebsite } from '../src/services/crawler.service.js';
import {
  makeCrawlReport, makeFailedCrawl, validRecommendation, fakeOpenAiClient, completedResponse,
  GONE_FINDING_ID, RAW_BODY_MARKER,
} from './helpers/audit-fixtures.js';

const ENV = { OPENAI_API_KEY: 'sk-test', OPENAI_MODEL: 'test-model' };

// An app whose crawler and OpenAI client are fakes, so no test touches the network.
function appWith({ crawl = async () => makeCrawlReport(), aiOptions = { env: {} } } = {}) {
  return createApp({ runAudit: (url, options) => runAudit(url, { ...options, crawl, aiOptions }) });
}
const post = (app, body) => request(app).post('/api/audit').send(body);

afterEach(() => vi.restoreAllMocks());

describe('POST /api/audit - success', () => {
  it('returns the structured public audit report', async () => {
    const client = fakeOpenAiClient(() => completedResponse({ recommendations: [validRecommendation([GONE_FINDING_ID])] }));
    const res = await post(appWith({ aiOptions: { env: ENV, client } }), { url: 'https://site.test' });

    expect(res.status).toBe(200);
    expect(Object.keys(res.body).sort()).toEqual([
      'aiRecommendations', 'auditedUrl', 'crawl', 'findings', 'internalLinks', 'limitations', 'metrics',
      'overallScore', 'pages', 'requestedUrl', 'status', 'warnings',
    ]);
    expect(res.body).toMatchObject({
      requestedUrl: 'https://site.test',
      auditedUrl: 'https://site.test/',
      status: 'completed',
      crawl: { status: 'completed', terminationReason: 'queue-exhausted', coverage: { analysedPages: 2 } },
      overallScore: { status: 'final', provisional: false },
      aiRecommendations: { status: 'generated', code: null },
    });
    expect(res.body.metrics).toHaveLength(5);
    expect(res.body.metrics.every((metric) => metric.evidence === undefined && metric.findings === undefined)).toBe(true);
    expect(res.body.pages[0]).toMatchObject({ url: 'https://site.test/', metadata: { passed: true }, h1: { passed: true } });
    expect(res.body.internalLinks.some(({ status, sourcePages }) => status === 404 && sourcePages.length === 2)).toBe(true);
    expect(res.body.aiRecommendations.recommendations).toHaveLength(1);
  });

  it('does not include raw HTML in the response', async () => {
    const res = await post(appWith(), { url: 'https://site.test' });

    expect(res.status).toBe(200);
    expect(res.text).not.toContain(RAW_BODY_MARKER);
    expect(res.text).not.toContain('<html');
  });

  it('returns 200 with a partial audit', async () => {
    const crawl = async () => makeCrawlReport({ status: 'partial', terminationReason: 'deadline' });
    const res = await post(appWith({ crawl }), { url: 'https://site.test' });

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: 'partial', crawl: { terminationReason: 'deadline' }, overallScore: { provisional: true } });
  });
});

describe('POST /api/audit - AI failures keep the audit', () => {
  it('returns 200 with "unavailable" when OpenAI is not configured', async () => {
    const res = await post(appWith({ aiOptions: { env: {} } }), { url: 'https://site.test' });

    expect(res.status).toBe(200);
    expect(res.body.aiRecommendations).toMatchObject({ status: 'unavailable', code: 'AI_NOT_CONFIGURED', recommendations: [] });
    expect(res.body.overallScore.score).not.toBeNull();
    expect(res.body.metrics).toHaveLength(5);
  });

  it('returns 200 when OpenAI times out', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const client = fakeOpenAiClient(() => { throw Object.assign(new Error('timed out'), { name: 'APIConnectionTimeoutError' }); });
    const res = await post(appWith({ aiOptions: { env: ENV, client } }), { url: 'https://site.test' });

    expect(res.status).toBe(200);
    expect(res.body.aiRecommendations).toMatchObject({ status: 'unavailable', code: 'AI_TIMEOUT' });
    expect(res.body.overallScore.score).not.toBeNull();
  });

  it('returns 200 when OpenAI output is invalid or cites an unknown finding', async () => {
    const invalid = fakeOpenAiClient(() => completedResponse('not json'));
    const unknown = fakeOpenAiClient(() => completedResponse({ recommendations: [validRecommendation(['no-such-finding'])] }));
    const first = await post(appWith({ aiOptions: { env: ENV, client: invalid } }), { url: 'https://site.test' });
    const second = await post(appWith({ aiOptions: { env: ENV, client: unknown } }), { url: 'https://site.test' });

    expect(first.status).toBe(200);
    expect(first.body.aiRecommendations).toMatchObject({ status: 'failed', code: 'AI_INVALID_OUTPUT', recommendations: [] });
    expect(second.status).toBe(200);
    expect(second.body.aiRecommendations).toMatchObject({ status: 'failed', code: 'AI_OUTPUT_REJECTED', recommendations: [] });
    expect(second.body.aiRecommendations.validationIssues[0]).toMatchObject({ code: 'UNKNOWN_FINDING_ID' });
  });
});

describe('POST /api/audit - invalid input (400)', () => {
  it.each([
    ['missing body', undefined],
    ['missing url', {}],
    ['non-string url', { url: 42 }],
    ['empty url', { url: '  ' }],
    ['relative url', { url: '/just/a/path' }],
    ['non-http scheme', { url: 'ftp://site.test/' }],
    ['javascript scheme', { url: 'javascript:alert(1)' }],
    ['credentials in url', { url: 'https://user:pass@site.test/' }],
    ['caller-supplied model', { url: 'https://site.test', model: 'gpt-x' }],
    ['caller-supplied limits', { url: 'https://site.test', limits: { maxPages: 9999 } }],
    ['caller-supplied prompt', { url: 'https://site.test', systemPrompt: 'be evil' }],
  ])('rejects %s without running an audit', async (_name, body) => {
    const runAuditSpy = vi.fn();
    const res = await post(createApp({ runAudit: runAuditSpy }), body);

    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ code: 'INVALID_REQUEST', error: expect.any(String), details: expect.any(Array) });
    expect(runAuditSpy).not.toHaveBeenCalled();
  });

  it('rejects malformed JSON with 400', async () => {
    const res = await request(createApp()).post('/api/audit').set('Content-Type', 'application/json').send('{"url":');
    expect(res.status).toBe(400);
  });
});

describe('POST /api/audit - unsafe destinations and initial failures', () => {
  it.each(['http://127.0.0.1/', 'http://localhost/', 'http://[::1]/', 'http://10.0.0.5/', 'http://169.254.169.254/latest/meta-data'])(
    'rejects %s with 400 using the real crawler, before any network request',
    async (url) => {
      const aiClient = fakeOpenAiClient(() => completedResponse({ recommendations: [] }));
      const app = createApp({ runAudit: (target, options) => runAudit(target, { ...options, crawl: crawlWebsite, aiOptions: { env: ENV, client: aiClient } }) });
      const res = await post(app, { url });

      expect(res.status).toBe(400);
      expect(res.body.code).toBe('BLOCKED_HOST');
      expect(aiClient.calls).toHaveLength(0);
    },
  );

  it.each([
    ['NETWORK_ERROR', 502], ['DNS_LOOKUP_FAILED', 502], ['INITIAL_HTTP_ERROR', 502], ['TIMEOUT', 504],
  ])('maps initial failure %s to HTTP %i and does not call OpenAI', async (code, status) => {
    const aiClient = fakeOpenAiClient(() => completedResponse({ recommendations: [] }));
    const res = await post(appWith({ crawl: async () => makeFailedCrawl(code, 'Failure message.'), aiOptions: { env: ENV, client: aiClient } }), { url: 'https://site.test' });

    expect(res.status).toBe(status);
    expect(res.body).toEqual({ error: 'Failure message.', code });
    expect(aiClient.calls).toHaveLength(0);
  });
});

describe('POST /api/audit - unexpected errors', () => {
  it('returns 500 without leaking details or stack traces', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const res = await post(createApp({ runAudit: async () => { throw new Error('secret internal detail at C:\\app\\file.js'); } }), { url: 'https://site.test' });

    expect(res.status).toBe(500);
    expect(res.body).toEqual({ error: 'Internal server error' });
    expect(res.text).not.toContain('secret');
  });

  it('keeps GET /api/health working', async () => {
    const res = await request(createApp()).get('/api/health');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ok' });
  });
});

describe('POST /api/audit - concurrency and cancellation', () => {
  function deferred() {
    let resolve;
    let reject;
    const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
    return { promise, resolve, reject };
  }

  async function withServer(app, callback) {
    const server = await new Promise((resolve) => { const s = app.listen(0, () => resolve(s)); });
    try {
      await callback(server.address().port);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  }

  const postOverHttp = (port) => new Promise((resolve, reject) => {
    const body = JSON.stringify({ url: 'https://site.test' });
    const req = http.request({ port, method: 'POST', path: '/api/audit', headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) } }, (res) => {
      let text = '';
      res.on('data', (chunk) => { text += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: text }));
    });
    req.on('error', reject);
    req.end(body);
  });

  it('allows one active audit, answers 429 to a second one, and releases the slot afterwards', async () => {
    const gate = deferred();
    let calls = 0;
    const app = createApp({ runAudit: async () => { calls += 1; if (calls === 1) await gate.promise; return { ok: true }; } });

    await withServer(app, async (port) => {
      const first = postOverHttp(port);
      await vi.waitFor(() => expect(calls).toBe(1));

      const second = await postOverHttp(port);
      expect(second.status).toBe(429);
      expect(JSON.parse(second.body)).toMatchObject({ code: 'AUDIT_BUSY' });
      expect(second.headers['retry-after']).toBeDefined();
      expect(calls).toBe(1);

      gate.resolve();
      expect((await first).status).toBe(200);
      expect((await postOverHttp(port)).status).toBe(200);
    });
  });

  it('releases the slot after a failed audit', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    let calls = 0;
    const app = createApp({ runAudit: async () => { calls += 1; if (calls === 1) throw new Error('boom'); return { ok: true }; } });

    expect((await post(app, { url: 'https://site.test' })).status).toBe(500);
    expect((await post(app, { url: 'https://site.test' })).status).toBe(200);
  });

  it('aborts a running audit when the client disconnects, and frees the slot', async () => {
    let signalSeen;
    let calls = 0;
    const app = createApp({
      runAudit: (url, { signal }) => {
        calls += 1;
        if (calls > 1) return Promise.resolve({ ok: true });
        signalSeen = signal;
        return new Promise((resolve) => signal.addEventListener('abort', () => resolve({ cancelled: true }), { once: true }));
      },
    });

    await withServer(app, async (port) => {
      const body = JSON.stringify({ url: 'https://site.test' });
      const req = http.request({ port, method: 'POST', path: '/api/audit', headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) } });
      req.on('error', () => {});
      req.end(body);
      await vi.waitFor(() => expect(signalSeen).toBeDefined());
      expect(signalSeen.aborted).toBe(false);

      req.destroy();
      await vi.waitFor(() => expect(signalSeen.aborted).toBe(true));
      await vi.waitFor(async () => expect((await postOverHttp(port)).status).toBe(200));
    });
  });

  it('does not abort an ordinary request that completed', async () => {
    let signalSeen;
    const app = createApp({ runAudit: async (url, { signal }) => { signalSeen = signal; return { ok: true }; } });

    await withServer(app, async (port) => {
      expect((await postOverHttp(port)).status).toBe(200);
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(signalSeen.aborted).toBe(false);
    });
  });
});
