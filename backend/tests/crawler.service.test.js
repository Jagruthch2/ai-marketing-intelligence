import { Readable } from 'node:stream';
import { describe, it, expect, vi } from 'vitest';
import { crawlWebsite, extractLinks, classifyBrokenLink, CRAWL_LIMITS, ROBOTS_USER_AGENT_TOKEN } from '../src/services/crawler.service.js';

// ---- helpers: an in-memory website (no network, no real DNS) ----------------------------------
// A route is an HTML string, or { status, type, body, location, hang, error }.
// type: null sends no Content-Type header. Unknown URLs answer 404.

const PUBLIC_IP = '93.184.216.34';
const lookup = vi.fn(async (hostname) => {
  if (!['example.com', 'www.example.com', 'other.com'].includes(hostname)) {
    throw Object.assign(new Error('getaddrinfo ENOTFOUND'), { code: 'ENOTFOUND' });
  }
  return [{ address: PUBLIC_IP, family: 4 }];
});

const links = (...hrefs) => `<html><head><title>t</title></head><body>${hrefs.map((href) => `<a href="${href}">x</a>`).join('')}</body></html>`;
const robots = (text) => ({ type: 'text/plain', body: text });

function makeSite(routes) {
  return vi.fn(async (config) => {
    let route = routes[config.url];
    if (route === undefined) route = { status: 404, body: config.url.endsWith('/robots.txt') ? '' : '<html>Not found <a href="/from-404">x</a></html>' };
    if (typeof route === 'string') route = { body: route };

    if (route.hang) {
      return new Promise((_, reject) => config.signal.addEventListener('abort', () => reject(config.signal.reason)));
    }
    if (route.error) throw Object.assign(new Error('network'), { code: route.error });

    const headers = {};
    if (route.type !== null) headers['content-type'] = route.type ?? 'text/html; charset=utf-8';
    if (route.location) headers.location = route.location;
    const body = route.body ?? '';
    const data = body === '' ? Readable.from([]) : Readable.from([Buffer.from(body)]);
    return { status: route.status ?? 200, headers, data };
  });
}

const crawl = (url, client, extra = {}) =>
  crawlWebsite(url, { lookup, httpClient: client, sleep: async () => {}, ...extra });

const requested = (client) => client.mock.calls.map(([config]) => config.url);
const pageRequests = (client) => requested(client).filter((url) => !url.endsWith('/robots.txt'));
const link = (report, url) => report.links.find((entry) => entry.url === url);

const SITE = 'https://example.com';

// ---- BFS traversal ----------------------------------------------------------------------------

describe('crawlWebsite - BFS traversal', () => {
  it('visits pages breadth-first, once each, tracks depth and survives circular links', async () => {
    const client = makeSite({
      [`${SITE}/`]: links('/a', '/b', '/a#again'),
      [`${SITE}/a`]: links('/c', '/', '/b'),
      [`${SITE}/b`]: links('/c', '/a'),
      [`${SITE}/c`]: links('/', '/a'),
    });
    const report = await crawl(`${SITE}/`, client);

    expect(pageRequests(client)).toEqual([`${SITE}/`, `${SITE}/a`, `${SITE}/b`, `${SITE}/c`]);
    expect(report.pages.map((page) => [page.url, page.depth])).toEqual([
      [`${SITE}/`, 0], [`${SITE}/a`, 1], [`${SITE}/b`, 1], [`${SITE}/c`, 2],
    ]);
    expect(report).toMatchObject({
      status: 'completed',
      terminationReason: 'queue-exhausted',
      failure: null,
      warnings: [],
      counts: { discoveredDestinations: 4, destinationsWithHttpOutcome: 4, analysedPages: 4, httpRequests: 5, robotsRequests: 1 },
    });
    expect(link(report, `${SITE}/c`).sourcePages).toEqual([`${SITE}/a`, `${SITE}/b`]);
  });

  it('reports pages with their headers and body, and keeps bodies out of link records', async () => {
    const client = makeSite({ [`${SITE}/`]: { body: links('/doc.pdf'), headers: {} }, [`${SITE}/doc.pdf`]: { type: 'application/pdf', body: 'x' } });
    const report = await crawl(`${SITE}/`, client);

    expect(report.pages[0]).toMatchObject({ url: `${SITE}/`, depth: 0, status: 200, contentType: 'text/html', body: links('/doc.pdf') });
    expect(report.pages[0].headers['content-type']).toContain('text/html');
    expect(report.links.every((entry) => !('body' in entry))).toBe(true);
  });

  it('rejects an unusable start URL without making requests', async () => {
    const client = makeSite({});
    const report = await crawl('ftp://example.com/', client);

    expect(report).toMatchObject({ status: 'failed', failure: { stage: 'initial-url', code: 'UNSUPPORTED_PROTOCOL' }, counts: { httpRequests: 0 } });
    expect(client).not.toHaveBeenCalled();
  });
});

// ---- link extraction --------------------------------------------------------------------------

describe('extractLinks', () => {
  it('resolves relative links, keeps queries, drops fragments, ignores unusable schemes, dedupes', () => {
    const html = `<a href="rel">1</a><a href="../up">2</a><a href="/search?q=a b&x=1#frag">3</a><a href="/search?q=a%20b&x=1">4</a>
      <a href="mailto:a@b.c">5</a><a href="tel:123">6</a><a href="javascript:void(0)">7</a><a href="data:text/html,x">8</a>
      <a href="#top">9</a><a>10</a><a href="">11</a><area href="/map"><a href="https://other.com/x">12</a>`;

    expect(extractLinks(html, 'https://example.com/dir/page')).toEqual([
      'https://example.com/dir/rel',
      'https://example.com/up',
      'https://example.com/search?q=a%20b&x=1',
      'https://example.com/dir/page', // "#top" is the page itself; href="" is ignored
      'https://example.com/map',
      'https://other.com/x',
    ]);
  });

  it('uses the first <base href>, resolved against the page, and ignores an unusable one', () => {
    const body = '<a href="rel">1</a><a href="/abs">2</a>';
    expect(extractLinks(`<head><base href="/other/"><base href="/ignored/"></head>${body}`, 'https://example.com/dir/page')).toEqual([
      'https://example.com/other/rel',
      'https://example.com/abs',
    ]);
    expect(extractLinks(`<head><base href="sub/"></head>${body}`, 'https://example.com/dir/page')[0]).toBe('https://example.com/dir/sub/rel');
    expect(extractLinks(`<head><base href="https://cdn.other.com/"></head>${body}`, 'https://example.com/')[0]).toBe('https://cdn.other.com/rel');
    expect(extractLinks(`<head><base href="javascript:alert(1)"></head>${body}`, 'https://example.com/dir/page')[0]).toBe('https://example.com/dir/rel');
    expect(extractLinks(`<head><base target="_blank"></head>${body}`, 'https://example.com/dir/page')[0]).toBe('https://example.com/dir/rel');
  });
});

describe('crawlWebsite - internal links only', () => {
  it('never requests external hosts, subdomains or other schemes', async () => {
    const client = makeSite({
      [`${SITE}/`]: links('https://other.com/x', 'https://www.example.com/', 'mailto:a@example.com', '/inside'),
      [`${SITE}/inside`]: links('http://other.com/'),
    });
    const report = await crawl(`${SITE}/`, client);

    expect(pageRequests(client)).toEqual([`${SITE}/`, `${SITE}/inside`]);
    expect(report.links.map((entry) => entry.url)).toEqual([`${SITE}/`, `${SITE}/inside`]);
    expect(lookup).not.toHaveBeenCalledWith('other.com');
  });

  it('resolves relative links against <base href> while crawling', async () => {
    const client = makeSite({
      [`${SITE}/dir/page`]: '<base href="/base/"><a href="x">x</a>',
      [`${SITE}/base/x`]: links(),
    });
    const report = await crawl(`${SITE}/dir/page`, client);

    expect(pageRequests(client)).toEqual([`${SITE}/dir/page`, `${SITE}/base/x`]);
    expect(link(report, `${SITE}/base/x`).sourcePages).toEqual([`${SITE}/dir/page`]);
  });
});

// ---- source pages and broken-link evidence ----------------------------------------------------

describe('crawlWebsite - broken link evidence', () => {
  it('keeps every source page of a broken destination and fetches it once', async () => {
    const client = makeSite({
      [`${SITE}/`]: links('/a', '/b', '/gone'),
      [`${SITE}/a`]: links('/gone'),
      [`${SITE}/b`]: links('/gone', '/boom', '/private'),
      [`${SITE}/boom`]: { status: 500, body: 'oops' },
      [`${SITE}/private`]: { status: 403 },
    });
    const report = await crawl(`${SITE}/`, client);

    expect(requested(client).filter((url) => url.endsWith('/gone'))).toHaveLength(1);
    expect(report.brokenLinks).toEqual([
      expect.objectContaining({ url: `${SITE}/gone`, status: 404, kind: 'confirmed-missing', sourcePages: [`${SITE}/`, `${SITE}/a`, `${SITE}/b`] }),
      expect.objectContaining({ url: `${SITE}/boom`, status: 500, kind: 'server-error', sourcePages: [`${SITE}/b`] }),
      expect.objectContaining({ url: `${SITE}/private`, status: 403, kind: 'access-restricted', sourcePages: [`${SITE}/b`] }),
    ]);
    expect(report.status).toBe('completed'); // broken links are findings, not crawl problems
  });

  it('adds a source page found AFTER the destination was already fetched', async () => {
    const client = makeSite({
      [`${SITE}/`]: links('/gone', '/late'),
      [`${SITE}/late`]: links('/gone'),
    });
    const report = await crawl(`${SITE}/`, client);

    expect(pageRequests(client)).toEqual([`${SITE}/`, `${SITE}/gone`, `${SITE}/late`]); // /gone was fetched before /late was read
    expect(report.brokenLinks[0]).toMatchObject({ url: `${SITE}/gone`, sourcePages: [`${SITE}/`, `${SITE}/late`] });
  });

  it('does not analyse a 404 page or follow its links', async () => {
    const client = makeSite({ [`${SITE}/`]: links('/missing') }); // the default 404 page contains a link to /from-404
    const report = await crawl(`${SITE}/`, client);

    expect(pageRequests(client)).not.toContain(`${SITE}/from-404`);
    expect(report.pages).toHaveLength(1);
    expect(link(report, `${SITE}/missing`)).toMatchObject({ status: 404, analysis: 'http-error' });
  });

  it.each([
    [404, 'confirmed-missing'], [410, 'confirmed-missing'], [401, 'access-restricted'], [403, 'access-restricted'],
    [429, 'rate-limited'], [400, 'client-error'], [500, 'server-error'], [503, 'server-error'],
  ])('classifies HTTP %i as %s', (status, kind) => {
    expect(classifyBrokenLink(status)).toBe(kind);
  });

  it('keeps redirect evidence on the destination and treats a redirect to a 404 as broken', async () => {
    const client = makeSite({ [`${SITE}/`]: links('/old'), [`${SITE}/old`]: { status: 301, location: '/gone' } });
    const report = await crawl(`${SITE}/`, client);

    expect(report.brokenLinks).toEqual([
      expect.objectContaining({
        url: `${SITE}/old`,
        status: 404,
        responseUrl: `${SITE}/gone`,
        redirectChain: [{ url: `${SITE}/old`, status: 301, location: '/gone' }],
      }),
    ]);
  });
});

describe('crawlWebsite - unverified results are not broken links', () => {
  it('reports a timeout and a network error as unverified, not broken', async () => {
    const client = makeSite({
      [`${SITE}/`]: links('/slow', '/reset', '/fine'),
      [`${SITE}/slow`]: { hang: true },
      [`${SITE}/reset`]: { error: 'ECONNRESET' },
      [`${SITE}/fine`]: links(),
    });
    const report = await crawl(`${SITE}/`, client, { limits: { hopTimeoutMs: 40 } });

    expect(report.brokenLinks).toEqual([]);
    expect(report.unverifiedDestinations.map((entry) => [entry.url, entry.failureCode, entry.status])).toEqual([
      [`${SITE}/slow`, 'TIMEOUT', null],
      [`${SITE}/reset`, 'NETWORK_ERROR', null],
    ]);
    expect(report).toMatchObject({ status: 'partial', terminationReason: 'queue-exhausted', counts: { discoveredDestinations: 4, destinationsWithHttpOutcome: 2 } });
    expect(report.warnings.map((warning) => warning.code)).toContain('DESTINATIONS_UNVERIFIED');
  });
});

// ---- HTML vs other resources ------------------------------------------------------------------

describe('crawlWebsite - HTML versus other resources', () => {
  it('checks the status of non-HTML resources but never analyses them', async () => {
    const pdf = { type: 'application/pdf', body: '<a href="/hidden">looks like html</a>' };
    const client = makeSite({
      [`${SITE}/`]: links('/file.pdf', '/logo.png', '/notes.txt'),
      [`${SITE}/file.pdf`]: pdf,
      [`${SITE}/logo.png`]: { type: 'image/png', body: 'PNG' },
      [`${SITE}/notes.txt`]: { type: 'text/plain', body: '<a href="/hidden">x</a>' },
    });
    const report = await crawl(`${SITE}/`, client);

    expect(pageRequests(client)).not.toContain(`${SITE}/hidden`);
    expect(report.pages.map((page) => page.url)).toEqual([`${SITE}/`]);
    for (const path of ['/file.pdf', '/logo.png', '/notes.txt']) {
      expect(link(report, `${SITE}${path}`)).toMatchObject({ outcome: 'response', status: 200, analysis: 'not-html' });
    }
  });

  it('analyses XHTML, and a response without Content-Type only if it looks like HTML', async () => {
    const client = makeSite({
      [`${SITE}/`]: links('/xhtml', '/untyped-html', '/untyped-json'),
      [`${SITE}/xhtml`]: { type: 'application/xhtml+xml', body: links('/from-xhtml') },
      [`${SITE}/untyped-html`]: { type: null, body: `<!DOCTYPE html>${links('/from-untyped')}` },
      [`${SITE}/untyped-json`]: { type: null, body: '{"a":"<a href=\\"/from-json\\">"}' },
      [`${SITE}/from-xhtml`]: links(),
      [`${SITE}/from-untyped`]: links(),
    });
    const report = await crawl(`${SITE}/`, client);

    expect(report.pages.map((page) => page.url)).toEqual([`${SITE}/`, `${SITE}/xhtml`, `${SITE}/untyped-html`, `${SITE}/from-xhtml`, `${SITE}/from-untyped`]);
    expect(link(report, `${SITE}/untyped-json`).analysis).toBe('not-html');
    expect(pageRequests(client)).not.toContain(`${SITE}/from-json`);
  });
});

// ---- redirects --------------------------------------------------------------------------------

describe('crawlWebsite - redirects', () => {
  it('follows an initial redirect to another host, audits that host and does not widen the boundary', async () => {
    const client = makeSite({
      'http://example.com/': { status: 301, location: 'https://www.example.com/' },
      'https://www.example.com/': links('/a', 'https://example.com/a', 'https://www.example.com/'),
      'https://www.example.com/a': links(),
    });
    const report = await crawl('http://example.com', client);

    expect(requested(client)).toEqual([
      'http://example.com/robots.txt',
      'http://example.com/',
      'https://www.example.com/robots.txt', // a new host gets its own robots.txt check
      'https://www.example.com/',
      'https://www.example.com/a',
    ]);
    expect(report).toMatchObject({ requestedUrl: 'http://example.com', auditedUrl: 'https://www.example.com/', auditedHostname: 'www.example.com', status: 'completed' });
    expect(report.warnings.map((warning) => warning.code)).toEqual(['INITIAL_REDIRECT_HOST_CHANGED']);
    expect(link(report, 'http://example.com/').redirectChain).toEqual([{ url: 'http://example.com/', status: 301, location: 'https://www.example.com/' }]);
    expect(link(report, 'https://example.com/a')).toBeUndefined(); // old host is external now
    // the page's own link to its final URL reuses the answer already received
    expect(link(report, 'https://www.example.com/')).toMatchObject({ reusedResponse: true, analysis: 'duplicate-page', status: 200 });
    expect(report.counts).toMatchObject({ httpRequests: 5, robotsRequests: 2, analysedPages: 2 });
  });

  it('does not follow a redirect to another host during traversal', async () => {
    const client = makeSite({ [`${SITE}/`]: links('/leave'), [`${SITE}/leave`]: { status: 301, location: 'https://other.com/x' } });
    const report = await crawl(`${SITE}/`, client);

    expect(requested(client).some((url) => url.includes('other.com'))).toBe(false);
    expect(link(report, `${SITE}/leave`)).toMatchObject({ outcome: 'out-of-scope', failureCode: 'REDIRECT_CROSS_HOST', status: 301 });
    expect(report.skippedDestinations.map((entry) => entry.url)).toEqual([`${SITE}/leave`]);
    expect(report.brokenLinks).toEqual([]);
  });

  it('analyses a page once when redirects converge, whatever the order of the links', async () => {
    const routes = { [`${SITE}/old`]: { status: 301, location: '/new' }, [`${SITE}/new`]: links('/') };

    const aliasFirst = makeSite({ ...routes, [`${SITE}/`]: links('/old', '/new') });
    const first = await crawl(`${SITE}/`, aliasFirst);
    expect(pageRequests(aliasFirst)).toEqual([`${SITE}/`, `${SITE}/old`, `${SITE}/new`]); // /new is not requested again
    expect(first.pages.map((page) => page.url)).toEqual([`${SITE}/`, `${SITE}/new`]);
    expect(link(first, `${SITE}/new`)).toMatchObject({ reusedResponse: true, analysis: 'duplicate-page' });
    expect(link(first, `${SITE}/old`)).toMatchObject({ responseUrl: `${SITE}/new`, analysis: 'analysed' });

    const targetFirst = makeSite({ ...routes, [`${SITE}/`]: links('/new', '/old') });
    const second = await crawl(`${SITE}/`, targetFirst);
    expect(pageRequests(targetFirst)).toEqual([`${SITE}/`, `${SITE}/new`, `${SITE}/old`, `${SITE}/new`]); // documented repeat request
    expect(second.pages.map((page) => page.url)).toEqual([`${SITE}/`, `${SITE}/new`]);
    expect(link(second, `${SITE}/old`)).toMatchObject({ responseUrl: `${SITE}/new`, analysis: 'duplicate-page' });
    expect(second.counts.analysedPages).toBe(2);
  });
});

// ---- limits -----------------------------------------------------------------------------------

describe('crawlWebsite - limits', () => {
  it('has the documented default limits', () => {
    expect(CRAWL_LIMITS).toEqual({ maxPages: 20, maxHttpRequests: 100, maxDestinations: 500, maxDepth: 3, deadlineMs: 120_000, hopTimeoutMs: 10_000, minRequestDelayMs: 250 });
  });

  it('stops analysing at the page limit but still checks discovered links', async () => {
    const client = makeSite({
      [`${SITE}/`]: links('/a', '/b', '/c'),
      [`${SITE}/a`]: links('/d'),
      [`${SITE}/b`]: links('/e'),
      [`${SITE}/c`]: links(),
      [`${SITE}/d`]: links(),
      [`${SITE}/e`]: links(),
    });
    const report = await crawl(`${SITE}/`, client, { limits: { maxPages: 2 } });

    expect(report.pages.map((page) => page.url)).toEqual([`${SITE}/`, `${SITE}/a`]);
    expect(pageRequests(client)).toEqual([`${SITE}/`, `${SITE}/a`, `${SITE}/b`, `${SITE}/c`, `${SITE}/d`]); // /e is only on /b, which was not analysed
    for (const path of ['/b', '/c', '/d']) expect(link(report, `${SITE}${path}`)).toMatchObject({ status: 200, analysis: 'page-limit' });
    expect(report.status).toBe('partial');
    expect(report.warnings.map((warning) => warning.code)).toEqual(['PAGE_LIMIT_REACHED']);
  });

  it('stops analysing beyond the depth limit but still checks links found on the last analysed level', async () => {
    const client = makeSite({
      [`${SITE}/`]: links('/a'),
      [`${SITE}/a`]: links('/b'),
      [`${SITE}/b`]: links('/c'),
      [`${SITE}/c`]: links(),
    });
    const report = await crawl(`${SITE}/`, client, { limits: { maxDepth: 1 } });

    expect(report.pages.map((page) => [page.url, page.depth])).toEqual([[`${SITE}/`, 0], [`${SITE}/a`, 1]]);
    expect(link(report, `${SITE}/b`)).toMatchObject({ depth: 2, status: 200, analysis: 'depth-limit' });
    expect(link(report, `${SITE}/c`)).toBeUndefined();
    expect(report.status).toBe('partial');
    expect(report.warnings.map((warning) => warning.code)).toEqual(['DEPTH_LIMIT_REACHED']);
  });

  it('tracks at most maxDestinations URLs and reports the links it could not track', async () => {
    const client = makeSite({ [`${SITE}/`]: links('/a', '/b', '/c', '/d', '/e') });
    const report = await crawl(`${SITE}/`, client, { limits: { maxDestinations: 3 } });

    expect(report.links.map((entry) => entry.url)).toEqual([`${SITE}/`, `${SITE}/a`, `${SITE}/b`]);
    expect(pageRequests(client)).not.toContain(`${SITE}/c`);
    expect(report).toMatchObject({ status: 'partial', counts: { untrackedLinks: 3 } });
    expect(report.warnings.map((warning) => warning.code)).toContain('DESTINATION_LIMIT_REACHED');
  });

  it('bounds zero-request outcomes by the destination limit, not by the request budget', async () => {
    const many = Array.from({ length: 600 }, (_, i) => `/p/${i}`);
    const client = makeSite({ [`${SITE}/robots.txt`]: robots('User-agent: *\nDisallow: /p/'), [`${SITE}/`]: links(...many) });
    const report = await crawl(`${SITE}/`, client);

    expect(requested(client)).toEqual([`${SITE}/robots.txt`, `${SITE}/`]);
    expect(report.links).toHaveLength(500);
    expect(report.blockedDestinations).toHaveLength(499);
    expect(report.counts).toMatchObject({ httpRequests: 2, untrackedLinks: 101 });
  });

  it('stops scheduling requests at the HTTP request budget (robots.txt included) and lists what was not checked', async () => {
    const client = makeSite({ [`${SITE}/`]: links('/a', '/b', '/c', '/d'), [`${SITE}/a`]: links(), [`${SITE}/b`]: links() });
    const report = await crawl(`${SITE}/`, client, { limits: { maxHttpRequests: 4 } });

    expect(requested(client)).toEqual([`${SITE}/robots.txt`, `${SITE}/`, `${SITE}/a`, `${SITE}/b`]);
    expect(report).toMatchObject({ status: 'partial', terminationReason: 'request-budget', counts: { httpRequests: 4, robotsRequests: 1 } });
    expect(report.skippedDestinations.map((entry) => [entry.url, entry.failureCode, entry.status])).toEqual([
      [`${SITE}/c`, 'REQUEST_BUDGET_EXHAUSTED', null],
      [`${SITE}/d`, 'REQUEST_BUDGET_EXHAUSTED', null],
    ]);
    expect(report.brokenLinks).toEqual([]);
  });

  it('counts redirect hops in the request budget', async () => {
    const client = makeSite({ [`${SITE}/`]: links('/r1', '/z'), [`${SITE}/r1`]: { status: 301, location: '/r2' }, [`${SITE}/r2`]: { status: 301, location: '/r3' }, [`${SITE}/r3`]: links() });
    const report = await crawl(`${SITE}/`, client, { limits: { maxHttpRequests: 5 } });

    // robots, /, /r1, /r2, /r3 = 5 requests (every redirect hop counts); /z is then not checked
    expect(report.counts.httpRequests).toBe(5);
    expect(requested(client)).toEqual([`${SITE}/robots.txt`, `${SITE}/`, `${SITE}/r1`, `${SITE}/r2`, `${SITE}/r3`]);
    expect(link(report, `${SITE}/z`)).toMatchObject({ outcome: 'skipped', failureCode: 'REQUEST_BUDGET_EXHAUSTED' });
  });

  it('never lets robots.txt use the last request', async () => {
    const client = makeSite({ [`${SITE}/`]: links() });
    const report = await crawl(`${SITE}/`, client, { limits: { maxHttpRequests: 1 } });

    expect(client).not.toHaveBeenCalled();
    expect(report).toMatchObject({ status: 'failed', terminationReason: 'request-budget', failure: { code: 'REQUEST_BUDGET_EXHAUSTED' } });
  });
});

// ---- deadline and cancellation ----------------------------------------------------------------

describe('crawlWebsite - overall deadline and cancellation', () => {
  it('fails when the deadline passes before the start page answers', async () => {
    const client = makeSite({ [`${SITE}/robots.txt`]: { hang: true } });
    const report = await crawl(`${SITE}/`, client, { limits: { deadlineMs: 50 } });

    expect(report).toMatchObject({ status: 'failed', terminationReason: 'deadline', failure: { stage: 'initial-url', code: 'ABORTED' } });
    expect(report.durationMs).toBeLessThan(2000);
  });

  it('returns a partial report when the deadline passes mid-crawl, listing unchecked destinations', async () => {
    const client = makeSite({ [`${SITE}/`]: links('/ok', '/stuck', '/never'), [`${SITE}/ok`]: links(), [`${SITE}/stuck`]: { hang: true } });
    const report = await crawl(`${SITE}/`, client, { limits: { deadlineMs: 100, minRequestDelayMs: 0 } });

    expect(report).toMatchObject({ status: 'partial', terminationReason: 'deadline' });
    expect(link(report, `${SITE}/stuck`)).toMatchObject({ outcome: 'unverified', failureCode: 'ABORTED' });
    expect(link(report, `${SITE}/never`)).toMatchObject({ outcome: 'skipped', failureCode: 'CRAWL_DEADLINE_EXCEEDED' });
    expect(pageRequests(client)).not.toContain(`${SITE}/never`);
    expect(report.brokenLinks).toEqual([]);
    expect(report.pages.map((page) => page.url)).toEqual([`${SITE}/`, `${SITE}/ok`]);
  });

  it('can be cancelled by the caller', async () => {
    const client = makeSite({ [`${SITE}/`]: links() });
    const report = await crawl(`${SITE}/`, client, { signal: AbortSignal.abort() });

    expect(client).not.toHaveBeenCalled();
    expect(report).toMatchObject({ status: 'failed', terminationReason: 'cancelled', failure: { code: 'CRAWL_CANCELLED' } });
  });
});

// ---- robots.txt -------------------------------------------------------------------------------

describe('crawlWebsite - robots.txt', () => {
  it('requests robots.txt first, once, and applies Disallow rules to links', async () => {
    const client = makeSite({
      [`${SITE}/robots.txt`]: robots('User-agent: *\nDisallow: /private\nAllow: /private/public'),
      [`${SITE}/`]: links('/private/a', '/private/public/b', '/open', '/open2'),
      [`${SITE}/open`]: links(),
      [`${SITE}/open2`]: links(),
      [`${SITE}/private/public/b`]: links(),
    });
    const report = await crawl(`${SITE}/`, client);

    expect(requested(client)[0]).toBe(`${SITE}/robots.txt`);
    expect(requested(client).filter((url) => url.endsWith('/robots.txt'))).toHaveLength(1);
    expect(pageRequests(client)).toEqual([`${SITE}/`, `${SITE}/private/public/b`, `${SITE}/open`, `${SITE}/open2`]);
    expect(report.blockedDestinations).toEqual([
      expect.objectContaining({ url: `${SITE}/private/a`, outcome: 'blocked', failureCode: 'ROBOTS_DISALLOWED', status: null, sourcePages: [`${SITE}/`] }),
    ]);
    expect(report.brokenLinks).toEqual([]); // a robots restriction is not a broken link
    expect(report.status).toBe('partial');
    expect(report.robots).toEqual([expect.objectContaining({ origin: SITE, policy: 'rules' })]);
  });

  it('uses the group for our user agent instead of the * group', async () => {
    const client = makeSite({
      [`${SITE}/robots.txt`]: robots(`User-agent: *\nDisallow: /\n\nUser-agent: ${ROBOTS_USER_AGENT_TOKEN}\nDisallow: /secret\n`),
      [`${SITE}/`]: links('/secret/a', '/open'),
      [`${SITE}/open`]: links(),
    });
    const report = await crawl(`${SITE}/`, client);

    expect(pageRequests(client)).toEqual([`${SITE}/`, `${SITE}/open`]);
    expect(report.blockedDestinations.map((entry) => entry.url)).toEqual([`${SITE}/secret/a`]);
  });

  it('fails the crawl when robots.txt disallows the start URL', async () => {
    const client = makeSite({ [`${SITE}/robots.txt`]: robots('User-agent: *\nDisallow: /'), [`${SITE}/`]: links() });
    const report = await crawl(`${SITE}/`, client);

    expect(requested(client)).toEqual([`${SITE}/robots.txt`]);
    expect(report).toMatchObject({ status: 'failed', failure: { stage: 'initial-url', code: 'ROBOTS_DISALLOWED' }, counts: { httpRequests: 1 } });
    expect(report.pages).toEqual([]);
  });

  it('applies robots.txt to redirect targets and keeps the redirect evidence', async () => {
    const client = makeSite({
      [`${SITE}/robots.txt`]: robots('User-agent: *\nDisallow: /private'),
      [`${SITE}/`]: links('/a'),
      [`${SITE}/a`]: { status: 301, location: '/private/page' },
      [`${SITE}/private/page`]: links(),
    });
    const report = await crawl(`${SITE}/`, client);

    expect(requested(client)).not.toContain(`${SITE}/private/page`);
    expect(link(report, `${SITE}/a`)).toMatchObject({
      outcome: 'blocked',
      failureCode: 'ROBOTS_DISALLOWED',
      status: 301,
      redirectChain: [{ url: `${SITE}/a`, status: 301, location: '/private/page' }],
    });
    expect(report.brokenLinks).toEqual([]);
  });

  it('applies robots.txt of a new host reached by the initial redirect', async () => {
    const client = makeSite({
      'http://example.com/': { status: 301, location: 'https://www.example.com/' },
      'https://www.example.com/robots.txt': robots('User-agent: *\nDisallow: /'),
      'https://www.example.com/': links(),
    });
    const report = await crawl('http://example.com/', client);

    expect(requested(client)).toEqual(['http://example.com/robots.txt', 'http://example.com/', 'https://www.example.com/robots.txt']);
    expect(report).toMatchObject({ status: 'failed', failure: { code: 'ROBOTS_DISALLOWED' }, counts: { httpRequests: 3 } });
  });

  it('follows a robots.txt redirect without checking robots.txt for it, and counts both requests', async () => {
    const client = makeSite({
      [`${SITE}/robots.txt`]: { status: 301, location: '/policy/robots.txt' },
      [`${SITE}/policy/robots.txt`]: robots('User-agent: *\nDisallow: /hidden'),
      [`${SITE}/`]: links('/hidden/x'),
    });
    const report = await crawl(`${SITE}/`, client);

    expect(requested(client)).toEqual([`${SITE}/robots.txt`, `${SITE}/policy/robots.txt`, `${SITE}/`]);
    expect(report.counts).toMatchObject({ httpRequests: 3, robotsRequests: 2 });
    expect(link(report, `${SITE}/hidden/x`)).toMatchObject({ outcome: 'blocked', failureCode: 'ROBOTS_DISALLOWED' });
  });

  it.each([[404], [410]])('treats a %i robots.txt as "no restrictions"', async (status) => {
    const client = makeSite({ [`${SITE}/robots.txt`]: { status, body: 'gone' }, [`${SITE}/`]: links('/a'), [`${SITE}/a`]: links() });
    const report = await crawl(`${SITE}/`, client);

    expect(report.status).toBe('completed');
    expect(report.robots).toEqual([expect.objectContaining({ policy: 'allow-all', status })]);
  });

  it('treats an empty 200 robots.txt as "no restrictions"', async () => {
    const client = makeSite({ [`${SITE}/robots.txt`]: robots(''), [`${SITE}/`]: links() });
    expect((await crawl(`${SITE}/`, client)).status).toBe('completed');
  });

  it.each([[401], [403], [500], [503]])('treats an unverifiable robots.txt (HTTP %i) as disallowed and does not retry', async (status) => {
    const client = makeSite({ [`${SITE}/robots.txt`]: { status }, [`${SITE}/`]: links() });
    const report = await crawl(`${SITE}/`, client);

    expect(requested(client)).toEqual([`${SITE}/robots.txt`]);
    expect(report).toMatchObject({ status: 'failed', failure: { code: 'ROBOTS_UNAVAILABLE' } });
    expect(report.robots).toEqual([expect.objectContaining({ policy: 'disallow-all', status })]);
    expect(report.warnings.map((warning) => warning.code)).toContain('ROBOTS_UNVERIFIABLE');
  });

  it('treats a robots.txt network failure as disallowed', async () => {
    const client = makeSite({ [`${SITE}/robots.txt`]: { error: 'ECONNRESET' }, [`${SITE}/`]: links() });
    const report = await crawl(`${SITE}/`, client);

    expect(requested(client)).toEqual([`${SITE}/robots.txt`]);
    expect(report).toMatchObject({ status: 'failed', failure: { code: 'ROBOTS_UNAVAILABLE' } });
  });
});

// ---- politeness and rate limits ---------------------------------------------------------------

describe('crawlWebsite - polite crawling', () => {
  it('waits at least 250 ms before every request to the same host, redirect hops and robots.txt included', async () => {
    const sleep = vi.fn(async () => {});
    const client = makeSite({ [`${SITE}/`]: links('/a'), [`${SITE}/a`]: { status: 301, location: '/b' }, [`${SITE}/b`]: links() });
    const report = await crawl(`${SITE}/`, client, { sleep, now: () => 1000 });

    expect(requested(client)).toEqual([`${SITE}/robots.txt`, `${SITE}/`, `${SITE}/a`, `${SITE}/b`]);
    expect(sleep.mock.calls.map(([ms]) => ms)).toEqual([250, 250, 250]); // all but the very first request
    expect(report.status).toBe('completed');
  });

  it('honours a longer Crawl-delay from robots.txt', async () => {
    const sleep = vi.fn(async () => {});
    const client = makeSite({ [`${SITE}/robots.txt`]: robots('User-agent: *\nCrawl-delay: 2'), [`${SITE}/`]: links('/a'), [`${SITE}/a`]: links() });
    const report = await crawl(`${SITE}/`, client, { sleep, now: () => 1000 });

    expect(sleep.mock.calls.map(([ms]) => ms)).toEqual([2000, 2000]);
    expect(report.robots[0].crawlDelayMs).toBe(2000);
  });

  it('does not wait when a request is refused', async () => {
    const sleep = vi.fn(async () => {});
    const client = makeSite({ [`${SITE}/robots.txt`]: robots('User-agent: *\nDisallow: /p'), [`${SITE}/`]: links('/p/1', '/p/2') });
    await crawl(`${SITE}/`, client, { sleep, now: () => 1000 });

    expect(sleep).toHaveBeenCalledTimes(1); // only for the start page
  });

  it('stops after HTTP 429, records it as rate-limited evidence and reports incomplete coverage', async () => {
    const client = makeSite({ [`${SITE}/`]: links('/a', '/limited', '/later'), [`${SITE}/a`]: links(), [`${SITE}/limited`]: { status: 429 } });
    const report = await crawl(`${SITE}/`, client);

    expect(pageRequests(client)).toEqual([`${SITE}/`, `${SITE}/a`, `${SITE}/limited`]);
    expect(report).toMatchObject({ status: 'partial', terminationReason: 'rate-limited' });
    expect(report.brokenLinks).toEqual([expect.objectContaining({ url: `${SITE}/limited`, status: 429, kind: 'rate-limited' })]);
    expect(link(report, `${SITE}/later`)).toMatchObject({ outcome: 'skipped', failureCode: 'HOST_RATE_LIMITED' });
    expect(report.warnings.map((warning) => warning.code)).toContain('CRAWL_RATE_LIMITED');
  });

  it('stops without crawling when robots.txt itself answers HTTP 429', async () => {
    const client = makeSite({ [`${SITE}/robots.txt`]: { status: 429 }, [`${SITE}/`]: links() });
    const report = await crawl(`${SITE}/`, client);

    expect(requested(client)).toEqual([`${SITE}/robots.txt`]);
    expect(report).toMatchObject({ status: 'failed', terminationReason: 'rate-limited', failure: { code: 'HOST_SUSPENDED' } });
  });
});

// ---- failed and partial results ---------------------------------------------------------------

describe('crawlWebsite - failed crawls and initial-URL failures', () => {
  it('reports an initial HTTP error as a failed crawl, not as broken-link evidence', async () => {
    const client = makeSite({ [`${SITE}/`]: { status: 404, body: links('/a') } });
    const report = await crawl(`${SITE}/`, client);

    expect(report).toMatchObject({
      status: 'failed',
      terminationReason: 'initial-url-failed',
      auditedUrl: null,
      auditedHostname: null,
      failure: { stage: 'initial-url', code: 'INITIAL_HTTP_ERROR', status: 404 },
    });
    expect(report.brokenLinks).toEqual([]);
    expect(report.pages).toEqual([]);
    expect(pageRequests(client)).toEqual([`${SITE}/`]);
  });

  it('keeps a failure of the start URL (failure) apart from failures of discovered links (brokenLinks)', async () => {
    const client = makeSite({ [`${SITE}/`]: links('/gone') });
    const report = await crawl(`${SITE}/`, client);

    expect(report.failure).toBeNull();
    expect(report.brokenLinks).toHaveLength(1);
  });

  it('fails for a start URL that does not resolve, without any request or invented status', async () => {
    const client = makeSite({});
    const report = await crawl('https://nodns.example.com/', client);

    expect(client).not.toHaveBeenCalled();
    expect(report).toMatchObject({ status: 'failed', failure: { code: 'DNS_LOOKUP_FAILED', status: null }, counts: { httpRequests: 0 } });
  });

  it('fails for a start URL on a private address', async () => {
    const client = makeSite({});
    const report = await crawl('http://127.0.0.1/', client);

    expect(client).not.toHaveBeenCalled();
    expect(report).toMatchObject({ status: 'failed', failure: { code: 'BLOCKED_HOST' } });
  });

  it('fails when the start URL is not an HTML page', async () => {
    const client = makeSite({ [`${SITE}/`]: { type: 'application/pdf', body: '%PDF' } });
    const report = await crawl(`${SITE}/`, client);

    expect(report).toMatchObject({ status: 'failed', failure: { code: 'INITIAL_NOT_HTML' } });
  });

  it('fails when the start page answers 200 but its body cannot be read', async () => {
    // the status is real, but the body stalls until the hop times out
    const stalled = vi.fn(async (config) => {
      if (config.url.endsWith('/robots.txt')) return { status: 404, headers: {}, data: Readable.from([]) };
      return { status: 200, headers: { 'content-type': 'text/html' }, data: new Readable({ read() {} }) };
    });
    const report = await crawl(`${SITE}/`, stalled, { limits: { hopTimeoutMs: 40 } });

    expect(report).toMatchObject({ status: 'failed', failure: { code: 'INITIAL_BODY_UNAVAILABLE' } });
  });
});

describe('crawlWebsite - page and robots edge cases', () => {
  it('does not analyse 204, 205, empty or whitespace-only HTML responses', async () => {
    const client = makeSite({
      [`${SITE}/`]: links('/no-content', '/reset-content', '/empty', '/whitespace'),
      [`${SITE}/no-content`]: { status: 204, body: links('/must-not-follow') },
      [`${SITE}/reset-content`]: { status: 205, body: links('/must-not-follow') },
      [`${SITE}/empty`]: { status: 200, body: '' },
      [`${SITE}/whitespace`]: { status: 200, body: ' \n\t ' },
    });
    const report = await crawl(`${SITE}/`, client);

    expect(report.pages.map((page) => page.url)).toEqual([`${SITE}/`]);
    expect(link(report, `${SITE}/no-content`)).toMatchObject({ status: 204, analysis: 'unexpected-status' });
    expect(link(report, `${SITE}/reset-content`)).toMatchObject({ status: 205, analysis: 'unexpected-status' });
    expect(link(report, `${SITE}/empty`)).toMatchObject({ status: 200, analysis: 'empty-body' });
    expect(link(report, `${SITE}/whitespace`)).toMatchObject({ status: 200, analysis: 'empty-body' });
    expect(pageRequests(client)).not.toContain(`${SITE}/must-not-follow`);
  });

  it('does not start a request when a robots Crawl-delay exceeds the remaining deadline', async () => {
    const sleep = vi.fn(async () => {});
    const client = makeSite({
      [`${SITE}/robots.txt`]: robots('User-agent: *\nCrawl-delay: 999999999999999999999999999999999999999999'),
      [`${SITE}/`]: links(),
    });
    const report = await crawl(`${SITE}/`, client, {
      sleep,
      now: () => 1000,
      limits: { deadlineMs: 100 },
    });

    expect(requested(client)).toEqual([`${SITE}/robots.txt`]);
    expect(sleep).not.toHaveBeenCalled();
    expect(report).toMatchObject({
      status: 'failed',
      terminationReason: 'deadline',
      failure: { stage: 'initial-url', code: 'CRAWL_DEADLINE_EXCEEDED' },
      counts: { httpRequests: 1 },
    });
    expect(Number.isFinite(report.robots[0].crawlDelayMs)).toBe(true);
  });

  it('limits robots.txt parsing by UTF-8 bytes, not JavaScript string length', async () => {
    const comment = 'é'.repeat(270_000); // fewer than 512 Ki JavaScript code units, more than 512 KiB
    const robotsBody = `User-agent: *\nAllow: /\n#${comment}\nDisallow: /hidden`;
    expect(robotsBody.length).toBeLessThan(512 * 1024);
    expect(Buffer.byteLength(robotsBody)).toBeGreaterThan(512 * 1024);
    const client = makeSite({
      [`${SITE}/robots.txt`]: robots(robotsBody),
      [`${SITE}/`]: links('/hidden'),
      [`${SITE}/hidden`]: links(),
    });
    const report = await crawl(`${SITE}/`, client);

    expect(pageRequests(client)).toContain(`${SITE}/hidden`);
    expect(report.blockedDestinations).toEqual([]);
  });
});
