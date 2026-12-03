import dns from 'node:dns';
import http from 'node:http';
import net from 'node:net';
import zlib from 'node:zlib';
import { Readable } from 'node:stream';
import axios from 'axios';
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import {
  fetchPage,
  createPinnedLookup,
  createPinnedAgents,
  MAX_RESPONSE_BYTES,
  USER_AGENT,
} from '../src/services/http.service.js';

const PUBLIC_IP = '93.184.216.34';

// ---- helpers: fake DNS and fake HTTP client (no network is used) ------------------------------

function lookupTable(table) {
  return vi.fn(async (hostname) => {
    if (!(hostname in table)) throw Object.assign(new Error('getaddrinfo ENOTFOUND'), { code: 'ENOTFOUND' });
    return [].concat(table[hostname]).map((address) => ({ address, family: address.includes(':') ? 6 : 4 }));
  });
}

const hosts = () =>
  lookupTable({
    'example.com': PUBLIC_IP,
    'other.com': '93.184.216.35',
    'internal.example.org': '10.0.0.5',
    'mixed.example.org': [PUBLIC_IP, '169.254.169.254'],
  });

function reply(status, { headers = {}, body = '' } = {}) {
  return {
    status,
    headers: { 'content-type': 'text/html; charset=utf-8', ...headers },
    data: body === '' ? Readable.from([]) : Readable.from([Buffer.from(body)]),
  };
}

const redirect = (status, location) => reply(status, { headers: location === undefined ? {} : { location } });

// Client that returns the given replies in order and records every request config.
function clientReturning(...replies) {
  const client = vi.fn();
  for (const r of replies) client.mockImplementationOnce(async () => r);
  return client;
}

// Client that waits forever, but (like Axios) rejects when its abort signal fires.
const hangingClient = () =>
  vi.fn(
    (config) =>
      new Promise((_, reject) => config.signal.addEventListener('abort', () => reject(config.signal.reason))),
  );

const requestedUrls = (client) => client.mock.calls.map(([config]) => config.url);
const lookedUpHosts = (lookup) => lookup.mock.calls.map(([host]) => host);

// ---- success, HTTP errors and request configuration -------------------------------------------

describe('fetchPage - responses', () => {
  it('fetches a page on a public destination', async () => {
    const lookup = hosts();
    const client = clientReturning(
      reply(200, { headers: { 'x-robots-tag': 'noindex', 'set-cookie': 'a=b' }, body: '<html>hello</html>' }),
    );

    const result = await fetchPage('HTTPS://Example.com/page#frag', { lookup, httpClient: client });

    expect(result).toEqual({
      requestedUrl: 'https://example.com/page',
      finalUrl: 'https://example.com/page',
      responseUrl: 'https://example.com/page',
      status: 200,
      contentType: 'text/html',
      headers: { 'content-type': 'text/html; charset=utf-8', 'x-robots-tag': 'noindex' },
      body: '<html>hello</html>',
      redirectChain: [],
      requestCount: 1,
      outcome: 'response',
      failureCode: null,
      error: null,
    });
  });

  it.each([[404], [410], [500], [503]])('treats HTTP %i as a valid response, not a failure', async (status) => {
    const result = await fetchPage('https://example.com/missing', {
      lookup: hosts(),
      httpClient: clientReturning(reply(status, { body: 'error page' })),
    });

    expect(result.outcome).toBe('response');
    expect(result.status).toBe(status);
    expect(result.failureCode).toBeNull();
    expect(result.body).toBe('error page');
  });

  it('returns a non-redirect 3xx (304) as the final response', async () => {
    const result = await fetchPage('https://example.com/', { lookup: hosts(), httpClient: clientReturning(reply(304)) });
    expect(result).toMatchObject({ outcome: 'response', status: 304, requestCount: 1 });
  });

  it('does not read the body of non-text content', async () => {
    const response = reply(200, { headers: { 'content-type': 'image/png' }, body: 'binary' });
    const result = await fetchPage('https://example.com/logo.png', { lookup: hosts(), httpClient: clientReturning(response) });

    expect(result).toMatchObject({ outcome: 'response', status: 200, contentType: 'image/png', body: null, failureCode: null });
    expect(response.data.destroyed).toBe(true);
  });

  it('sends a safe, fixed Axios configuration', async () => {
    const client = clientReturning(reply(200));
    await fetchPage('https://example.com/', { lookup: hosts(), httpClient: client });
    const config = client.mock.calls[0][0];

    expect(config).toMatchObject({ method: 'GET', adapter: 'http', maxRedirects: 0, proxy: false, responseType: 'stream' });
    expect(config.validateStatus(404)).toBe(true);
    expect(config.validateStatus(500)).toBe(true);
    expect(config.headers['User-Agent']).toBe(USER_AGENT);
    expect(USER_AGENT).toContain('Bot');
    const sentHeaderNames = Object.keys(config.headers).map((name) => name.toLowerCase());
    expect(sentHeaderNames).not.toContain('cookie');
    expect(sentHeaderNames).not.toContain('authorization');
    expect(config.auth).toBeUndefined();
    expect(config.signal).toBeInstanceOf(AbortSignal);
  });
});

// ---- blocking before any transport ------------------------------------------------------------

describe('fetchPage - destinations that are refused before connecting', () => {
  it.each([
    ['a hostname resolving to a private IP', 'http://internal.example.org/'],
    ['a hostname with mixed public and private IPs', 'http://mixed.example.org/'],
    ['a private IP literal', 'http://192.168.1.10/'],
    ['the loopback IP', 'http://127.0.0.1/'],
    ['the cloud metadata IP', 'http://169.254.169.254/latest/meta-data/'],
    ['localhost', 'http://localhost/'],
    ['localhost with a trailing dot', 'http://localhost./'],
  ])('blocks %s', async (_name, url) => {
    const client = vi.fn();
    const result = await fetchPage(url, { lookup: hosts(), httpClient: client });

    expect(result).toMatchObject({
      outcome: 'blocked',
      failureCode: 'BLOCKED_HOST',
      status: null,
      finalUrl: null,
      requestCount: 0,
    });
    expect(client).not.toHaveBeenCalled();
  });

  it.each([
    ['http://example.com:8080/'],
    ['https://example.com:8443/'],
    ['https://example.com:80/'],
    ['http://example.com:443/'],
  ])('blocks the non-standard port in %s before DNS and transport', async (url) => {
    const lookup = hosts();
    const client = vi.fn();
    const result = await fetchPage(url, { lookup, httpClient: client });

    expect(result).toMatchObject({ outcome: 'blocked', failureCode: 'UNSUPPORTED_PORT', status: null, requestCount: 0 });
    expect(lookup).not.toHaveBeenCalled();
    expect(client).not.toHaveBeenCalled();
  });

  it.each([['http://example.com:80/'], ['https://example.com:443/']])('allows the explicit default port in %s', async (url) => {
    const client = clientReturning(reply(200));
    const result = await fetchPage(url, { lookup: hosts(), httpClient: client });

    expect(result.outcome).toBe('response');
    expect(requestedUrls(client)[0]).not.toMatch(/:(80|443)\//); // normalised without the port
  });

  it.each([
    ['ftp://example.com/', 'UNSUPPORTED_PROTOCOL'],
    ['https://user:pw@example.com/', 'CREDENTIALS_NOT_ALLOWED'],
    ['not a url', 'INVALID_URL'],
    ['', 'EMPTY_URL'],
  ])('blocks the invalid start URL %j', async (url, code) => {
    const client = vi.fn();
    const result = await fetchPage(url, { lookup: hosts(), httpClient: client });

    expect(result).toMatchObject({ outcome: 'blocked', failureCode: code, status: null, requestCount: 0 });
    expect(client).not.toHaveBeenCalled();
  });

  it('reports a DNS failure as unverified, without inventing an HTTP status', async () => {
    const client = vi.fn();
    const result = await fetchPage('https://unknown.example.com/', { lookup: hosts(), httpClient: client });

    expect(result).toMatchObject({ outcome: 'unverified', failureCode: 'DNS_LOOKUP_FAILED', status: null, requestCount: 0 });
    expect(client).not.toHaveBeenCalled();
  });

  it('reports a connection error as unverified and counts the attempt', async () => {
    const client = vi.fn().mockRejectedValue(Object.assign(new Error('connect failed'), { code: 'ECONNREFUSED' }));
    const result = await fetchPage('https://example.com/', { lookup: hosts(), httpClient: client });

    expect(result).toMatchObject({ outcome: 'unverified', failureCode: 'NETWORK_ERROR', status: null, requestCount: 1 });
    expect(result.error).toContain('ECONNREFUSED');
  });
});

// ---- redirects --------------------------------------------------------------------------------

describe('fetchPage - redirects', () => {
  it('follows relative redirects and records the chain', async () => {
    const client = clientReturning(redirect(301, '../about'), redirect(302, '/new?x=1'), reply(200, { body: 'done' }));
    const result = await fetchPage('https://example.com/blog/post', { lookup: hosts(), httpClient: client });

    expect(requestedUrls(client)).toEqual([
      'https://example.com/blog/post',
      'https://example.com/about',
      'https://example.com/new?x=1',
    ]);
    expect(result).toMatchObject({
      outcome: 'response',
      status: 200,
      finalUrl: 'https://example.com/new?x=1',
      requestCount: 3,
      body: 'done',
    });
    expect(result.redirectChain).toEqual([
      { url: 'https://example.com/blog/post', status: 301, location: '../about' },
      { url: 'https://example.com/about', status: 302, location: '/new?x=1' },
    ]);
  });

  it('validates the DNS of every hop', async () => {
    const lookup = hosts();
    const client = clientReturning(redirect(301, 'https://other.com/landing'), reply(200));
    await fetchPage('https://example.com/', { lookup, httpClient: client, allowCrossHostRedirect: true });

    expect(lookedUpHosts(lookup)).toEqual(['example.com', 'other.com']);
  });

  it('follows a cross-host redirect when it is allowed (initial request)', async () => {
    const client = clientReturning(redirect(301, 'https://other.com/landing'), reply(200, { body: 'hi' }));
    const result = await fetchPage('https://example.com/', { lookup: hosts(), httpClient: client, allowCrossHostRedirect: true });

    expect(result).toMatchObject({ outcome: 'response', status: 200, finalUrl: 'https://other.com/landing', requestCount: 2 });
  });

  it('does not follow a cross-host redirect for normal traversal', async () => {
    const lookup = hosts();
    const client = clientReturning(redirect(301, 'https://other.com/landing'), reply(200));
    const result = await fetchPage('https://example.com/old', { lookup, httpClient: client });

    expect(result).toMatchObject({
      outcome: 'out-of-scope',
      failureCode: 'REDIRECT_CROSS_HOST',
      status: 301, // the real status of the last response received
      finalUrl: 'https://example.com/old',
      requestCount: 1,
    });
    expect(client).toHaveBeenCalledTimes(1);
    expect(lookedUpHosts(lookup)).toEqual(['example.com']);
  });

  it('does not treat www as the same host during traversal', async () => {
    const lookup = lookupTable({ 'example.com': PUBLIC_IP, 'www.example.com': PUBLIC_IP });
    const result = await fetchPage('https://example.com/', {
      lookup,
      httpClient: clientReturning(redirect(301, 'https://www.example.com/')),
    });
    expect(result).toMatchObject({ outcome: 'out-of-scope', failureCode: 'REDIRECT_CROSS_HOST' });
  });

  it('allows a same-host http to https upgrade during traversal', async () => {
    const client = clientReturning(redirect(301, 'https://example.com/'), reply(200));
    const result = await fetchPage('http://example.com/', { lookup: hosts(), httpClient: client });

    expect(result).toMatchObject({ outcome: 'response', status: 200, finalUrl: 'https://example.com/', requestCount: 2 });
  });

  it.each([
    ['a hostname resolving to a private IP', 'http://internal.example.org/admin'],
    ['a private IP literal', 'http://10.0.0.1/'],
    ['the cloud metadata IP', 'http://169.254.169.254/latest/meta-data/'],
  ])('blocks a redirect to %s', async (_name, location) => {
    const lookup = hosts();
    const client = clientReturning(redirect(302, location), reply(200, { body: 'secret' }));
    const result = await fetchPage('https://example.com/', { lookup, httpClient: client, allowCrossHostRedirect: true });

    expect(result).toMatchObject({ outcome: 'blocked', failureCode: 'BLOCKED_HOST', status: 302, requestCount: 1, body: null });
    expect(client).toHaveBeenCalledTimes(1);
  });

  it('blocks a same-host redirect to a non-standard port', async () => {
    const client = clientReturning(redirect(302, 'https://example.com:8443/'), reply(200));
    const result = await fetchPage('https://example.com/', { lookup: hosts(), httpClient: client });

    expect(result).toMatchObject({ outcome: 'blocked', failureCode: 'UNSUPPORTED_PORT', requestCount: 1 });
    expect(client).toHaveBeenCalledTimes(1);
  });

  it('detects a redirect loop', async () => {
    const client = clientReturning(redirect(302, '/b'), redirect(302, '/a'), reply(200));
    const result = await fetchPage('https://example.com/a', { lookup: hosts(), httpClient: client });

    expect(result).toMatchObject({ outcome: 'unverified', failureCode: 'REDIRECT_LOOP', requestCount: 2 });
    expect(client).toHaveBeenCalledTimes(2);
  });

  it('detects a redirect to itself', async () => {
    const result = await fetchPage('https://example.com/a', {
      lookup: hosts(),
      httpClient: clientReturning(redirect(302, '/a#section'), reply(200)),
    });
    expect(result).toMatchObject({ failureCode: 'REDIRECT_LOOP', requestCount: 1 });
  });

  it('follows five redirects but not a sixth', async () => {
    const five = clientReturning(
      redirect(302, '/r1'), redirect(302, '/r2'), redirect(302, '/r3'), redirect(302, '/r4'), redirect(302, '/r5'),
      reply(200, { body: 'ok' }),
    );
    const allowed = await fetchPage('https://example.com/', { lookup: hosts(), httpClient: five });
    expect(allowed).toMatchObject({ outcome: 'response', status: 200, requestCount: 6, finalUrl: 'https://example.com/r5' });
    expect(allowed.redirectChain).toHaveLength(5);

    const six = clientReturning(
      redirect(302, '/r1'), redirect(302, '/r2'), redirect(302, '/r3'), redirect(302, '/r4'), redirect(302, '/r5'),
      redirect(302, '/r6'), reply(200),
    );
    const tooMany = await fetchPage('https://example.com/', { lookup: hosts(), httpClient: six });
    expect(tooMany).toMatchObject({ outcome: 'unverified', failureCode: 'TOO_MANY_REDIRECTS', requestCount: 6 });
    expect(six).toHaveBeenCalledTimes(6);
  });

  it('handles a redirect without a Location header', async () => {
    const result = await fetchPage('https://example.com/', { lookup: hosts(), httpClient: clientReturning(redirect(302)) });

    expect(result).toMatchObject({ outcome: 'unverified', failureCode: 'REDIRECT_MISSING_LOCATION', status: 302, requestCount: 1 });
  });

  it.each([['javascript:alert(1)'], ['mailto:a@example.com'], ['http://'], ['https://user:pw@example.com/']])(
    'handles the malformed or unusable Location %j',
    async (location) => {
      const result = await fetchPage('https://example.com/', { lookup: hosts(), httpClient: clientReturning(redirect(302, location)) });

      expect(result).toMatchObject({ outcome: 'unverified', failureCode: 'REDIRECT_INVALID_LOCATION', status: 302 });
    },
  );
});

// ---- request budget, deadlines, size limits and cancellation ----------------------------------

describe('fetchPage - request budget', () => {
  it('makes no request when the budget is already exhausted', async () => {
    const lookup = hosts();
    const client = vi.fn();
    const result = await fetchPage('https://example.com/', { lookup, httpClient: client, remainingRequests: 0 });

    expect(result).toMatchObject({ outcome: 'unverified', failureCode: 'REQUEST_BUDGET_EXHAUSTED', requestCount: 0, status: null });
    expect(client).not.toHaveBeenCalled();
    expect(lookup).not.toHaveBeenCalled();
  });

  it('stops following redirects when the budget runs out and counts every attempt', async () => {
    const client = clientReturning(redirect(301, '/a'), reply(200));
    const result = await fetchPage('https://example.com/', { lookup: hosts(), httpClient: client, remainingRequests: 1 });

    expect(result).toMatchObject({ outcome: 'unverified', failureCode: 'REQUEST_BUDGET_EXHAUSTED', requestCount: 1, status: 301 });
    expect(client).toHaveBeenCalledTimes(1);
  });

  it('allows exactly the budgeted number of requests', async () => {
    const client = clientReturning(redirect(301, '/a'), reply(200));
    const result = await fetchPage('https://example.com/', { lookup: hosts(), httpClient: client, remainingRequests: 2 });

    expect(result).toMatchObject({ outcome: 'response', status: 200, requestCount: 2 });
  });

  it('counts failed attempts too', async () => {
    const client = vi.fn().mockRejectedValue(Object.assign(new Error('reset'), { code: 'ECONNRESET' }));
    const result = await fetchPage('https://example.com/', { lookup: hosts(), httpClient: client });
    expect(result.requestCount).toBe(1);
  });
});

describe('fetchPage - deadlines and cancellation', () => {
  it('times out a request that never answers', async () => {
    const result = await fetchPage('https://example.com/', { lookup: hosts(), httpClient: hangingClient(), timeoutMs: 40 });

    expect(result).toMatchObject({ outcome: 'unverified', failureCode: 'TIMEOUT', status: null, requestCount: 1 });
  });

  it('enforces the deadline even if the client ignores the abort signal', async () => {
    const stuckClient = vi.fn(() => new Promise(() => {}));
    const result = await fetchPage('https://example.com/', { lookup: hosts(), httpClient: stuckClient, timeoutMs: 40 });

    expect(result).toMatchObject({ outcome: 'unverified', failureCode: 'TIMEOUT', status: null });
  });

  it('includes DNS resolution in the deadline', async () => {
    const stuckLookup = vi.fn(() => new Promise(() => {}));
    const client = vi.fn();
    const result = await fetchPage('https://example.com/', { lookup: stuckLookup, httpClient: client, timeoutMs: 40 });

    expect(result).toMatchObject({ outcome: 'unverified', failureCode: 'TIMEOUT', status: null, requestCount: 0 });
    expect(client).not.toHaveBeenCalled();
  });

  it('keeps the real status when the body stalls, but returns no body', async () => {
    const stalled = new Readable({ read() {} });
    stalled.push('partial');
    const client = vi.fn().mockResolvedValue({ status: 200, headers: { 'content-type': 'text/html' }, data: stalled });
    const result = await fetchPage('https://example.com/', { lookup: hosts(), httpClient: client, timeoutMs: 60 });

    expect(result).toMatchObject({ outcome: 'response', status: 200, failureCode: 'TIMEOUT', body: null });
    expect(stalled.destroyed).toBe(true);
  });

  it('supports cancellation through an AbortSignal while a request is in flight', async () => {
    const controller = new AbortController();
    const client = hangingClient();
    const promise = fetchPage('https://example.com/', { lookup: hosts(), httpClient: client, signal: controller.signal });

    await vi.waitFor(() => expect(client).toHaveBeenCalled());
    controller.abort();
    const result = await promise;

    expect(result).toMatchObject({ outcome: 'unverified', failureCode: 'ABORTED', status: null, requestCount: 1 });
  });

  it('does nothing when the signal is already aborted', async () => {
    const lookup = hosts();
    const client = vi.fn();
    const result = await fetchPage('https://example.com/', { lookup, httpClient: client, signal: AbortSignal.abort() });

    expect(result).toMatchObject({ outcome: 'unverified', failureCode: 'ABORTED', requestCount: 0 });
    expect(lookup).not.toHaveBeenCalled();
    expect(client).not.toHaveBeenCalled();
  });

  it('honours an overall deadline supplied as a signal', async () => {
    const result = await fetchPage('https://example.com/', {
      lookup: hosts(),
      httpClient: hangingClient(),
      signal: AbortSignal.timeout(40),
    });
    expect(result).toMatchObject({ outcome: 'unverified', failureCode: 'ABORTED' });
  });
});

describe('fetchPage - response size limit', () => {
  const chunks = (count, size) =>
    Readable.from(
      (async function* () {
        for (let i = 0; i < count; i += 1) yield Buffer.alloc(size, 'a');
      })(),
    );

  it('rejects a body that grows past 2 MB while streaming', async () => {
    const client = vi.fn().mockResolvedValue({ status: 200, headers: { 'content-type': 'text/html' }, data: chunks(5, 512 * 1024) });
    const result = await fetchPage('https://example.com/', { lookup: hosts(), httpClient: client });

    expect(result).toMatchObject({ outcome: 'response', status: 200, failureCode: 'RESPONSE_TOO_LARGE', body: null });
  });

  it('rejects early when Content-Length already exceeds the limit', async () => {
    const response = reply(200, { headers: { 'content-length': String(MAX_RESPONSE_BYTES + 1) }, body: 'x' });
    const result = await fetchPage('https://example.com/', { lookup: hosts(), httpClient: clientReturning(response) });

    expect(result).toMatchObject({ outcome: 'response', status: 200, failureCode: 'RESPONSE_TOO_LARGE', body: null });
    expect(response.data.destroyed).toBe(true);
  });

  it('accepts a body of exactly 2 MB', async () => {
    const client = vi.fn().mockResolvedValue({ status: 200, headers: { 'content-type': 'text/html' }, data: chunks(2, 1024 * 1024) });
    const result = await fetchPage('https://example.com/', { lookup: hosts(), httpClient: client });

    expect(result.failureCode).toBeNull();
    expect(result.body).toHaveLength(MAX_RESPONSE_BYTES);
  });
});

// ---- responseUrl, shouldReadBody and beforeRequest --------------------------------------------

describe('fetchPage - responseUrl', () => {
  it('is the URL that answered, even when a later hop fails', async () => {
    const client = vi
      .fn()
      .mockImplementationOnce(async () => redirect(301, '/next'))
      .mockRejectedValueOnce(Object.assign(new Error('reset'), { code: 'ECONNRESET' }));
    const result = await fetchPage('https://example.com/old', { lookup: hosts(), httpClient: client });

    expect(result).toMatchObject({
      outcome: 'unverified',
      status: 301, // still the last response actually received
      responseUrl: 'https://example.com/old',
      finalUrl: 'https://example.com/next', // the last URL a request was attempted to
      requestCount: 2,
    });
  });

  it('is the last redirect target when it answers, and null when nothing answered', async () => {
    const answered = await fetchPage('https://example.com/old', {
      lookup: hosts(),
      httpClient: clientReturning(redirect(301, '/new'), reply(404)),
    });
    expect(answered).toMatchObject({ status: 404, responseUrl: 'https://example.com/new', finalUrl: 'https://example.com/new' });

    const blocked = await fetchPage('http://localhost/', { lookup: hosts(), httpClient: vi.fn() });
    expect(blocked).toMatchObject({ status: null, responseUrl: null, finalUrl: null });
  });
});

describe('fetchPage - shouldReadBody', () => {
  it('skips downloading the body when it returns false, without reporting a failure', async () => {
    const response = reply(200, { body: '<html>large page</html>' });
    const shouldReadBody = vi.fn(() => false);
    const result = await fetchPage('https://example.com/', { lookup: hosts(), httpClient: clientReturning(response), shouldReadBody });

    expect(shouldReadBody).toHaveBeenCalledWith({ status: 200, contentType: 'text/html', url: 'https://example.com/' });
    expect(result).toMatchObject({ outcome: 'response', status: 200, body: null, failureCode: null });
    expect(response.data.destroyed).toBe(true);
  });
});

describe('fetchPage - beforeRequest callback', () => {
  const allow = () => ({ allow: true });

  it('runs before every hop, redirects included, after DNS validation and before the request', async () => {
    const order = [];
    const lookup = vi.fn(async (host) => {
      order.push(`dns ${host}`);
      return [{ address: PUBLIC_IP, family: 4 }];
    });
    const client = vi.fn(async (config) => {
      order.push(`request ${config.url}`);
      return order.filter((entry) => entry.startsWith('request')).length === 1 ? redirect(301, '/b') : reply(200);
    });
    const beforeRequest = vi.fn(async ({ url }) => {
      order.push(`callback ${url}`);
      return allow();
    });

    await fetchPage('https://example.com/a', { lookup, httpClient: client, beforeRequest });

    expect(beforeRequest.mock.calls.map(([arg]) => [arg.url, arg.requestCount])).toEqual([
      ['https://example.com/a', 0],
      ['https://example.com/b', 1],
    ]);
    expect(order).toEqual([
      'dns example.com', 'callback https://example.com/a', 'request https://example.com/a',
      'dns example.com', 'callback https://example.com/b', 'request https://example.com/b',
    ]);
  });

  it('cannot bypass destination validation: it is never asked about a blocked host, and allow does not help', async () => {
    const beforeRequest = vi.fn(async () => allow());
    const client = vi.fn();
    const result = await fetchPage('http://internal.example.org/', { lookup: hosts(), httpClient: client, beforeRequest });

    expect(result).toMatchObject({ outcome: 'blocked', failureCode: 'BLOCKED_HOST', requestCount: 0 });
    expect(beforeRequest).not.toHaveBeenCalled();
    expect(client).not.toHaveBeenCalled();

    // A redirect to a private host is also stopped by validation before the callback runs for it.
    const redirected = await fetchPage('https://example.com/', {
      lookup: hosts(),
      httpClient: clientReturning(redirect(302, 'http://internal.example.org/'), reply(200)),
      allowCrossHostRedirect: true,
      beforeRequest,
    });
    expect(redirected).toMatchObject({ outcome: 'blocked', failureCode: 'BLOCKED_HOST', status: 302 });
    expect(beforeRequest).toHaveBeenCalledTimes(1); // only for the first hop
  });

  it.each([
    ['blocked', 'ROBOTS_DISALLOWED'],
    ['skipped', 'HOST_SUSPENDED'],
    ['unverified', 'SOMETHING_ELSE'],
  ])('reports a refusal as outcome %s with the supplied code, and sends no request', async (outcome, code) => {
    const client = vi.fn();
    const result = await fetchPage('https://example.com/', {
      lookup: hosts(),
      httpClient: client,
      beforeRequest: async () => ({ allow: false, outcome, code, message: 'refused' }),
    });

    expect(result).toMatchObject({ outcome, failureCode: code, error: 'refused', status: null, responseUrl: null, finalUrl: null, requestCount: 0 });
    expect(client).not.toHaveBeenCalled();
  });

  it('keeps the redirect evidence when it refuses a redirect target', async () => {
    const client = clientReturning(redirect(301, '/private'), reply(200));
    const result = await fetchPage('https://example.com/', {
      lookup: hosts(),
      httpClient: client,
      beforeRequest: async ({ url }) => (url.endsWith('/private') ? { allow: false, outcome: 'blocked', code: 'ROBOTS_DISALLOWED', message: 'no' } : allow()),
    });

    expect(result).toMatchObject({
      outcome: 'blocked',
      failureCode: 'ROBOTS_DISALLOWED',
      status: 301,
      responseUrl: 'https://example.com/',
      finalUrl: 'https://example.com/', // nothing was sent to /private
      requestCount: 1,
    });
    expect(result.redirectChain).toEqual([{ url: 'https://example.com/', status: 301, location: '/private' }]);
    expect(client).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['throws', async () => { throw new Error('boom'); }],
    ['returns nothing', async () => undefined],
    ['returns a truthy non-decision', async () => ({ allow: 'yes' })],
  ])('fails closed when the callback %s', async (_name, beforeRequest) => {
    const client = vi.fn();
    const result = await fetchPage('https://example.com/', { lookup: hosts(), httpClient: client, beforeRequest });

    expect(result).toMatchObject({ outcome: 'unverified', failureCode: 'PRE_REQUEST_CHECK_FAILED', requestCount: 0 });
    expect(client).not.toHaveBeenCalled();
  });

  it('does not count the time spent in the callback against the hop deadline', async () => {
    const result = await fetchPage('https://example.com/', {
      lookup: hosts(),
      httpClient: clientReturning(reply(200, { body: 'ok' })),
      timeoutMs: 60,
      beforeRequest: async () => {
        await new Promise((resolve) => setTimeout(resolve, 120)); // e.g. a polite delay
        return allow();
      },
    });

    expect(result).toMatchObject({ outcome: 'response', status: 200, body: 'ok' });
  });

  it('can be cancelled while the callback is still waiting', async () => {
    const controller = new AbortController();
    const client = vi.fn();
    const promise = fetchPage('https://example.com/', {
      lookup: hosts(),
      httpClient: client,
      signal: controller.signal,
      beforeRequest: () => new Promise(() => {}), // never answers
    });
    setTimeout(() => controller.abort(), 20);

    expect(await promise).toMatchObject({ outcome: 'unverified', failureCode: 'ABORTED', requestCount: 0 });
    expect(client).not.toHaveBeenCalled();
  });

  it('removes its abort listeners from the caller signal when operations settle', async () => {
    const controller = new AbortController();
    const added = vi.spyOn(controller.signal, 'addEventListener');
    const removed = vi.spyOn(controller.signal, 'removeEventListener');

    await fetchPage('https://example.com/', {
      lookup: hosts(),
      httpClient: clientReturning(reply(200)),
      signal: controller.signal,
      beforeRequest: async () => allow(),
    });

    expect(added).toHaveBeenCalled();
    expect(removed).toHaveBeenCalledTimes(added.mock.calls.length);
  });
});

// ---- the controlled lookup itself -------------------------------------------------------------

describe('createPinnedLookup', () => {
  const call = (lookup, host, options) =>
    new Promise((resolve, reject) => lookup(host, options, (err, ...rest) => (err ? reject(err) : resolve(rest))));

  const lookup = createPinnedLookup('Example.com', [PUBLIC_IP, '2606:2800:220:1:248:1893:25c8:1946']);

  it('answers a single-address request with the first validated address', async () => {
    expect(await call(lookup, 'example.com', {})).toEqual([PUBLIC_IP, 4]);
  });

  it('answers an all-addresses request with every validated address as objects', async () => {
    expect(await call(lookup, 'example.com', { all: true })).toEqual([
      [
        { address: PUBLIC_IP, family: 4 },
        { address: '2606:2800:220:1:248:1893:25c8:1946', family: 6 },
      ],
    ]);
  });

  it('honours the requested address family (number or string)', async () => {
    expect(await call(lookup, 'example.com', { family: 6 })).toEqual(['2606:2800:220:1:248:1893:25c8:1946', 6]);
    expect(await call(lookup, 'example.com', { family: 'IPv4', all: true })).toEqual([[{ address: PUBLIC_IP, family: 4 }]]);
  });

  it('fails with ENOTFOUND when no validated address matches the family', async () => {
    const v4Only = createPinnedLookup('example.com', [PUBLIC_IP]);
    await expect(call(v4Only, 'example.com', { family: 6 })).rejects.toMatchObject({ code: 'ENOTFOUND' });
  });

  it('refuses to answer for any other hostname', async () => {
    await expect(call(lookup, 'evil.example.net', {})).rejects.toMatchObject({ code: 'ENOTFOUND' });
    await expect(call(lookup, 'localhost', { all: true })).rejects.toMatchObject({ code: 'ENOTFOUND' });
  });

  it('accepts the (hostname, callback) call form', async () => {
    const result = await new Promise((resolve, reject) =>
      lookup('example.com', (err, address, family) => (err ? reject(err) : resolve([address, family]))),
    );
    expect(result).toEqual([PUBLIC_IP, 4]);
  });
});

describe('fetchPage - connection is pinned to the validated addresses', () => {
  it('gives the HTTP client agents that can only resolve to the validated IPs, without a second DNS lookup', async () => {
    // Simulated DNS rebinding: the first answer is public, any later answer would be loopback.
    const lookup = vi
      .fn()
      .mockResolvedValueOnce([{ address: PUBLIC_IP, family: 4 }])
      .mockResolvedValue([{ address: '127.0.0.1', family: 4 }]);
    const client = clientReturning(reply(200));
    await fetchPage('https://example.com/', { lookup, httpClient: client });
    const { httpAgent, httpsAgent } = client.mock.calls[0][0];

    for (const agent of [httpAgent, httpsAgent]) {
      const answers = await new Promise((resolve, reject) =>
        agent.options.lookup('example.com', { all: true }, (err, result) => (err ? reject(err) : resolve(result))),
      );
      expect(answers).toEqual([{ address: PUBLIC_IP, family: 4 }]);
      await expect(
        new Promise((resolve, reject) => agent.options.lookup('other.com', {}, (err, result) => (err ? reject(err) : resolve(result)))),
      ).rejects.toMatchObject({ code: 'ENOTFOUND' });
    }
    expect(lookup).toHaveBeenCalledTimes(1);
  });

  it('keeps the original hostname in the request and does not weaken TLS', async () => {
    const client = clientReturning(reply(200));
    await fetchPage('https://example.com/pricing', { lookup: hosts(), httpClient: client });
    const config = client.mock.calls[0][0];

    expect(new URL(config.url).hostname).toBe('example.com'); // not the IP address
    const agentOptions = config.httpsAgent.options;
    expect(agentOptions.rejectUnauthorized).toBe(true); // certificate verification is explicit
    expect(agentOptions.servername).toBeUndefined();
    expect(agentOptions.host).toBeUndefined();
    expect(agentOptions.checkServerIdentity).toBeUndefined();
  });
});

// ---- real sockets on loopback (no external network, no real DNS) ------------------------------

describe('pinned agents with real sockets', () => {
  let server;
  let port;
  let lastRequestHost;

  beforeAll(async () => {
    server = http.createServer((req, res) => {
      lastRequestHost = req.headers.host;
      res.end('hello from the pinned address');
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    port = server.address().port;
  });

  afterAll(() => new Promise((resolve) => server.close(resolve)));

  it('connects to the pinned IP for a name that DNS cannot resolve, and keeps the Host header', async () => {
    const dnsSpy = vi.spyOn(dns, 'lookup');
    const { httpAgent } = createPinnedAgents('pinned.invalid', ['127.0.0.1']);

    const response = await axios.get(`http://pinned.invalid:${port}/`, { httpAgent, proxy: false });

    expect(response.data).toBe('hello from the pinned address');
    expect(lastRequestHost).toBe(`pinned.invalid:${port}`);
    expect(dnsSpy).not.toHaveBeenCalled();
    dnsSpy.mockRestore();
    httpAgent.destroy();
  });

  it('refuses to connect to any hostname other than the validated one (no secondary DNS)', async () => {
    const dnsSpy = vi.spyOn(dns, 'lookup');
    const { httpAgent } = createPinnedAgents('pinned.invalid', ['127.0.0.1']);

    await expect(axios.get(`http://other.invalid:${port}/`, { httpAgent, proxy: false })).rejects.toMatchObject({ code: 'ENOTFOUND' });
    expect(dnsSpy).not.toHaveBeenCalled();
    dnsSpy.mockRestore();
    httpAgent.destroy();
  });

  it('sends the original hostname as TLS SNI even though the socket goes to the pinned IP', async () => {
    let clientHello = Buffer.alloc(0);
    const received = new Promise((resolve) => {
      const tcpServer = net.createServer((socket) => {
        socket.on('data', (data) => {
          clientHello = Buffer.concat([clientHello, data]);
          socket.destroy();
          tcpServer.close();
          resolve();
        });
      });
      tcpServer.listen(0, '127.0.0.1', () => {
        const { httpsAgent } = createPinnedAgents('secure-site.invalid', ['127.0.0.1']);
        axios
          .get(`https://secure-site.invalid:${tcpServer.address().port}/`, { httpsAgent, proxy: false })
          .catch(() => {}) // the fake server never completes the handshake
          .finally(() => httpsAgent.destroy());
      });
    });

    await received;
    expect(clientHello.toString('latin1')).toContain('secure-site.invalid');
  });
});

// ---- real Axios against a local server --------------------------------------------------------
// The shim only rewrites the URL to a loopback test server (our policy would refuse loopback);
// everything else in the request config is what fetchPage built.

describe('fetchPage with the real Axios client', () => {
  let server;
  let port;
  let seenRequests;

  beforeAll(async () => {
    server = http.createServer((req, res) => {
      seenRequests.push(req.headers);
      const html = { 'Content-Type': 'text/html; charset=utf-8' };
      if (req.url === '/gzip-ok') {
        res.writeHead(200, { ...html, 'Content-Encoding': 'gzip' });
        return res.end(zlib.gzipSync('<html>compressed page</html>'));
      }
      if (req.url === '/gzip-bomb') {
        res.writeHead(200, { ...html, 'Content-Encoding': 'gzip' });
        return res.end(zlib.gzipSync(Buffer.alloc(3 * 1024 * 1024, 'a'))); // about 3 KB on the wire
      }
      if (req.url === '/missing') {
        res.writeHead(404, html);
        return res.end('<html>not found</html>');
      }
      if (req.url === '/hang') return; // never answers
      res.writeHead(200, html);
      return res.end('<html>ok</html>');
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    port = server.address().port;
  });

  afterAll(() => {
    server.closeAllConnections();
    return new Promise((resolve) => server.close(resolve));
  });

  const realClient = (path) => (config) =>
    axios.request({ ...config, url: `http://127.0.0.1:${port}${path}`, httpAgent: undefined, httpsAgent: undefined });

  const run = (path, extra = {}) => {
    seenRequests = [];
    return fetchPage('https://example.com/page', { lookup: hosts(), httpClient: realClient(path), ...extra });
  };

  it('returns a real 404 as a valid response', async () => {
    const result = await run('/missing');
    expect(result).toMatchObject({ outcome: 'response', status: 404, body: '<html>not found</html>', failureCode: null });
  });

  it('decompresses gzip bodies', async () => {
    const result = await run('/gzip-ok');
    expect(result).toMatchObject({ outcome: 'response', status: 200, body: '<html>compressed page</html>' });
  });

  it('enforces the 2 MB limit on DECOMPRESSED content (gzip bomb)', async () => {
    const result = await run('/gzip-bomb');
    expect(result).toMatchObject({ outcome: 'response', status: 200, failureCode: 'RESPONSE_TOO_LARGE', body: null });
  });

  it('sends no cookies or credentials and identifies itself', async () => {
    await run('/');
    const headers = seenRequests[0];

    expect(headers['user-agent']).toBe(USER_AGENT);
    expect(headers.cookie).toBeUndefined();
    expect(headers.authorization).toBeUndefined();
  });

  it('ignores proxy environment variables', async () => {
    const previous = process.env.HTTP_PROXY;
    process.env.HTTP_PROXY = 'http://127.0.0.1:9'; // nothing listens here
    try {
      const result = await run('/');
      expect(result).toMatchObject({ outcome: 'response', status: 200 });
    } finally {
      if (previous === undefined) delete process.env.HTTP_PROXY;
      else process.env.HTTP_PROXY = previous;
    }
  });

  it('times out a server that never answers', async () => {
    const result = await run('/hang', { timeoutMs: 100 });
    expect(result).toMatchObject({ outcome: 'unverified', failureCode: 'TIMEOUT', status: null, requestCount: 1 });
  });

  it('can be cancelled while waiting for a server', async () => {
    const controller = new AbortController();
    const promise = run('/hang', { signal: controller.signal });
    await vi.waitFor(() => expect(seenRequests.length).toBe(1));
    controller.abort();

    expect(await promise).toMatchObject({ outcome: 'unverified', failureCode: 'ABORTED' });
  });
});
