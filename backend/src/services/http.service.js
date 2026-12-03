// Safe HTTP fetching for the crawler (Stage 3A).
//
// How a request is made safe:
//  1. The URL is normalised and only default ports (80 for http, 443 for https) are allowed.
//  2. assertPublicDestination resolves the hostname ONCE and checks every returned IP.
//  3. The connection uses an agent whose `lookup` can only answer with those validated IPs (and
//     only for that hostname), so Node never performs a second DNS lookup that could return a
//     different (rebound) address. Axios still gets the original URL, so the Host header, TLS SNI
//     and certificate verification all use the real hostname.
//  4. Redirects are followed by us, one hop at a time, and every hop repeats steps 1-3.
//
//  5. An optional `beforeRequest` callback (used by the crawler for robots.txt and polite delays)
//     runs before EVERY hop, but only AFTER steps 1-2 succeeded. It can refuse a hop; it can never
//     allow a destination that validation rejected.
//
// Known limits: response bodies are decoded as utf-8 only, robots.txt is not consulted here (the
// crawler does that through `beforeRequest`), and a DNS lookup (getaddrinfo) cannot be cancelled,
// only abandoned (see raceAbort).
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import axios from 'axios';
import { UrlError, normalizeUrl, resolveLink, isInternalUrl, assertPublicDestination } from '../utils/url.utils.js';

export const MAX_REDIRECTS = 5;
export const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
export const REQUEST_TIMEOUT_MS = 10_000;
export const USER_AGENT = 'AIMarketingIntelligenceBot/1.0 (SEO audit crawler; educational project)';

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const RELEVANT_HEADERS = ['content-type', 'content-length', 'content-language', 'last-modified', 'link', 'location', 'x-robots-tag'];
const TOO_LARGE_MESSAGE = 'The response body is larger than the allowed limit.';

// DNS problems mean "we could not check"; every other UrlError means "we refused to check".
const UNVERIFIED_URL_ERRORS = new Set(['DNS_LOOKUP_FAILED', 'DNS_NO_ADDRESSES']);

// Outcomes a beforeRequest callback may use when it refuses a hop.
const REFUSAL_OUTCOMES = new Set(['blocked', 'unverified', 'skipped']);

const defaultClient = axios.create();
const defaultHttpClient = (config) => defaultClient.request(config);

// ---------------------------------------------------------------------------
// Pinned connections
// ---------------------------------------------------------------------------

function toFamily(value) {
  if (value === 4 || value === 'IPv4') return 4;
  if (value === 6 || value === 'IPv6') return 6;
  return 0; // any
}

// Returns a function usable as the `lookup` option of net/tls/http(s).
// It never touches DNS: it only answers with `addresses` and only for `hostname`.
// Node may call it with { all: true } (it expects an array) or without (it expects one address),
// and with family 4 or 6 to restrict the result.
export function createPinnedLookup(hostname, addresses) {
  const expectedHost = hostname.toLowerCase();
  const entries = addresses.map((address) => ({ address, family: net.isIP(address) }));

  return (requestedHost, options, callback) => {
    if (typeof options === 'function') {
      callback = options;
      options = {};
    }
    const family = toFamily(options?.family);
    const matching = family === 0 ? entries : entries.filter((entry) => entry.family === family);

    if (requestedHost.toLowerCase() !== expectedHost || matching.length === 0) {
      const error = Object.assign(new Error(`No validated address for ${requestedHost}`), {
        code: 'ENOTFOUND',
        hostname: requestedHost,
      });
      return process.nextTick(callback, error);
    }
    if (options?.all) return process.nextTick(callback, null, matching);
    return process.nextTick(callback, null, matching[0].address, matching[0].family);
  };
}

// One short-lived agent pair per hop. keepAlive is off so no socket outlives the hop, and
// certificate verification is enabled explicitly (it is also Node's default).
export function createPinnedAgents(hostname, addresses) {
  const lookup = createPinnedLookup(hostname, addresses);
  return {
    httpAgent: new http.Agent({ lookup, keepAlive: false }),
    httpsAgent: new https.Agent({ lookup, keepAlive: false, rejectUnauthorized: true }),
  };
}

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

// Stops WAITING for a promise when the signal aborts. The underlying work is not cancelled:
// dns.lookup (getaddrinfo) runs on libuv's thread pool and cannot be interrupted, so a hanging
// lookup keeps its thread until the OS resolver gives up. Its late result is simply ignored.
// (The HTTP request itself IS cancelled, because Axios receives the same signal.)
// The abort listener is removed as soon as the promise settles, so listeners do not pile up on a
// long-lived signal such as the crawler's overall deadline.
function raceAbort(promise, signal) {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason);
    const onAbort = () => reject(signal.reason);
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort));
  });
}

function assertDefaultPort(url) {
  // URL drops :80 on http and :443 on https, so any port still present is non-default.
  if (new URL(url).port !== '') {
    throw new UrlError('UNSUPPORTED_PORT', 'Only the default ports (80 for http, 443 for https) are allowed.');
  }
}

function buildRequestConfig(url, agents, signal) {
  return {
    url,
    method: 'GET',
    adapter: 'http', // Node.js http adapter
    responseType: 'stream', // we read the body ourselves so the size limit is exact
    maxRedirects: 0, // redirects are handled manually in fetchPage
    validateStatus: () => true, // 4xx/5xx are valid HTTP responses, not errors
    proxy: false, // ignore HTTP_PROXY / HTTPS_PROXY environment variables
    withCredentials: false,
    httpAgent: agents.httpAgent,
    httpsAgent: agents.httpsAgent,
    signal,
    headers: {
      'User-Agent': USER_AGENT,
      Accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.5',
    },
  };
}

function getMediaType(contentTypeHeader) {
  if (typeof contentTypeHeader !== 'string') return null;
  return contentTypeHeader.split(';')[0].trim().toLowerCase() || null;
}

function isTextual(mediaType) {
  return mediaType === null || mediaType.startsWith('text/') || mediaType === 'application/xhtml+xml';
}

function pickHeaders(headers) {
  const picked = {};
  for (const name of RELEVANT_HEADERS) {
    if (typeof headers?.[name] === 'string') picked[name] = headers[name];
  }
  return picked;
}

// Reads a (already decompressed) stream into a string, failing as soon as it exceeds maxBytes.
async function readBody(stream, maxBytes) {
  const chunks = [];
  let total = 0;
  for await (const chunk of stream) {
    total += chunk.length;
    if (total > maxBytes) {
      throw Object.assign(new Error('Response body too large'), { code: 'RESPONSE_TOO_LARGE' });
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

// Turns any error into { outcome, code, message }. Abort signals are checked first because
// aborted requests surface as many different error types.
function describeError(err, callerSignal, hopSignal) {
  if (callerSignal?.aborted) return { outcome: 'unverified', code: 'ABORTED', message: 'The request was cancelled.' };
  if (hopSignal?.aborted) return { outcome: 'unverified', code: 'TIMEOUT', message: 'The request timed out.' };
  if (err instanceof UrlError) {
    const outcome = UNVERIFIED_URL_ERRORS.has(err.code) ? 'unverified' : 'blocked';
    return { outcome, code: err.code, message: err.message };
  }
  if (err?.code === 'RESPONSE_TOO_LARGE') return { outcome: 'response', code: 'RESPONSE_TOO_LARGE', message: TOO_LARGE_MESSAGE };
  return { outcome: 'unverified', code: 'NETWORK_ERROR', message: `Connection failed (${err?.code ?? 'unknown error'}).` };
}

// ---------------------------------------------------------------------------
// fetchPage
// ---------------------------------------------------------------------------

// Fetches one URL with GET, following redirects manually and safely. Never throws for expected
// failures; always resolves to a result object:
//
//   requestedUrl   normalised start URL (the raw input if it could not be normalised)
//   finalUrl       the last URL a request was attempted to (SENT to), or null if no request was
//                  sent. This is NOT necessarily the URL that produced `status`: see responseUrl.
//   responseUrl    the URL that returned `status` / `contentType` / `headers` / `body`, or null if
//                  no HTTP response was received. It differs from finalUrl when a later hop
//                  failed (e.g. a redirect target timed out): then `status` is still the 3xx.
//   status         HTTP status of the last response received (3xx included when we stopped
//                  following it), or null if no HTTP response was received. Never invented.
//   contentType    media type of the last response, lower-case, or null
//   headers        selected headers of the last response (content-type, x-robots-tag, link, ...)
//   body           response text (utf-8), or null if not read / not available
//   redirectChain  [{ url, status, location }] for every redirect response received
//   requestCount   HTTP requests attempted, including redirect hops and failed attempts
//   outcome        'response'     an HTTP response was received (any status, 404/500 included)
//                  'blocked'      refused before connecting: our own validation (SSRF, port, scheme)
//                                 or a `beforeRequest` refusal that says 'blocked' (e.g. robots.txt)
//                  'unverified'   could not be checked: DNS/network error, timeout, cancellation,
//                                 redirect loop / too many redirects / bad Location, budget exhausted
//                  'skipped'      a `beforeRequest` refusal that says 'skipped' (the caller chose
//                                 not to make the request, e.g. its own budget or deadline)
//                  'out-of-scope' redirected to another host while cross-host redirects were not allowed
//   failureCode    null or a machine-readable code, e.g. BLOCKED_HOST, UNSUPPORTED_PORT,
//                  DNS_LOOKUP_FAILED, TIMEOUT, ABORTED, NETWORK_ERROR, REDIRECT_LOOP,
//                  TOO_MANY_REDIRECTS, REDIRECT_MISSING_LOCATION, REDIRECT_INVALID_LOCATION,
//                  REDIRECT_CROSS_HOST, REQUEST_BUDGET_EXHAUSTED, RESPONSE_TOO_LARGE,
//                  PRE_REQUEST_CHECK_FAILED, or any code supplied by `beforeRequest`
//   error          null or a short, safe human-readable message
//
// A page is a broken link only when outcome === 'response' && status >= 400.
// With outcome 'response', a failureCode (TIMEOUT, ABORTED, RESPONSE_TOO_LARGE) means the status
// is real but the body could not be read (body is null).
//
// options (set by our own code, never by end users):
//   allowCrossHostRedirect  true only for the initial request of an audit (default false)
//   remainingRequests       how many more HTTP requests the caller allows (default MAX_REDIRECTS + 1)
//   signal                  caller's AbortSignal: cancellation or an overall deadline
//                           (e.g. AbortSignal.timeout(60000))
//   timeoutMs               deadline per hop covering DNS, headers and body (default 10 s). Time the
//                           `beforeRequest` callback spends (delays, robots.txt) is NOT counted.
//   shouldReadBody          ({ status, contentType, url }) => boolean, asked once the final response is
//                           known (`url` = responseUrl). false means the body is not downloaded
//                           (body stays null, no failureCode). Default: read text/*, XHTML and
//                           unknown content types.
//   beforeRequest           async ({ url, requestCount, signal }) => decision, called before EVERY
//                           hop (redirects included) once the URL has passed validation.
//                           `requestCount` = requests this call has already made.
//                           decision = { allow: true }
//                                   or { allow: false, outcome: 'blocked'|'unverified'|'skipped', code, message }
//                           Anything else (or a throw) refuses the hop (fail closed).
//   lookup, httpClient      injectable DNS lookup and Axios-like client, used by tests
export async function fetchPage(url, options = {}) {
  const {
    allowCrossHostRedirect = false,
    remainingRequests = MAX_REDIRECTS + 1,
    signal,
    timeoutMs = REQUEST_TIMEOUT_MS,
    shouldReadBody = ({ contentType }) => isTextual(contentType),
    beforeRequest,
    lookup,
    httpClient = defaultHttpClient,
  } = options;

  const result = {
    requestedUrl: typeof url === 'string' ? url : null,
    finalUrl: null,
    responseUrl: null,
    status: null,
    contentType: null,
    headers: {},
    body: null,
    redirectChain: [],
    requestCount: 0,
    outcome: null,
    failureCode: null,
    error: null,
  };
  const finish = (outcome, failureCode, error) => Object.assign(result, { outcome, failureCode, error });

  let current;
  try {
    current = normalizeUrl(url);
  } catch (err) {
    return finish('blocked', err.code, err.message);
  }
  result.requestedUrl = current;
  const visited = new Set([current]);
  const callerSignal = signal ?? new AbortController().signal; // a signal that never aborts

  for (;;) {
    if (signal?.aborted) return finish('unverified', 'ABORTED', 'The request was cancelled.');
    if (result.requestCount >= remainingRequests) {
      return finish('unverified', 'REQUEST_BUDGET_EXHAUSTED', 'The request limit has been reached.');
    }

    // The hop deadline covers DNS, the request and reading the body, but not the beforeRequest
    // callback: it first runs against the DNS phase, then a new signal gets the remaining time.
    const hopStartedAt = Date.now();
    let hopSignal = AbortSignal.any([AbortSignal.timeout(timeoutMs), callerSignal]);
    let agents;
    try {
      assertDefaultPort(current);
      const addresses = await raceAbort(assertPublicDestination(current, { lookup }), hopSignal);

      // Validation has passed. The callback may still refuse the hop, but it cannot override a refusal above.
      if (beforeRequest) {
        hopSignal = undefined; // callback time is not part of the hop deadline
        const decision = await raceAbort(
          Promise.resolve()
            .then(() => beforeRequest({ url: current, requestCount: result.requestCount, signal: callerSignal }))
            .catch(() => undefined), // a throwing callback is treated like any other refusal
          callerSignal,
        );
        if (signal?.aborted) return finish('unverified', 'ABORTED', 'The request was cancelled.');
        if (decision?.allow !== true) {
          const outcome = REFUSAL_OUTCOMES.has(decision?.outcome) ? decision.outcome : 'unverified';
          return finish(outcome, decision?.code ?? 'PRE_REQUEST_CHECK_FAILED', decision?.message ?? 'The request was refused.');
        }
        const remainingMs = Math.max(1, timeoutMs - (Date.now() - hopStartedAt));
        hopSignal = AbortSignal.any([AbortSignal.timeout(remainingMs), callerSignal]);
      }

      agents = createPinnedAgents(new URL(current).hostname, addresses);

      result.requestCount += 1;
      result.finalUrl = current;
      const response = await raceAbort(httpClient(buildRequestConfig(current, agents, hopSignal)), hopSignal);

      result.responseUrl = current;
      result.status = response.status;
      result.contentType = getMediaType(response.headers?.['content-type']);
      result.headers = pickHeaders(response.headers);
      const stream = response.data;

      if (REDIRECT_STATUSES.has(response.status)) {
        stream?.destroy?.();
        const location = response.headers?.location;
        result.redirectChain.push({ url: current, status: response.status, location: location ?? null });

        if (!location) return finish('unverified', 'REDIRECT_MISSING_LOCATION', 'Redirect response has no Location header.');
        const next = resolveLink(location, current);
        if (!next) return finish('unverified', 'REDIRECT_INVALID_LOCATION', 'Redirect Location header is not a usable http(s) URL.');
        if (!allowCrossHostRedirect && !isInternalUrl(next, result.requestedUrl)) {
          return finish('out-of-scope', 'REDIRECT_CROSS_HOST', 'Redirects to another host are not followed for internal pages.');
        }
        if (visited.has(next)) return finish('unverified', 'REDIRECT_LOOP', 'Redirect loop detected.');
        if (result.redirectChain.length > MAX_REDIRECTS) {
          return finish('unverified', 'TOO_MANY_REDIRECTS', `More than ${MAX_REDIRECTS} redirects.`);
        }
        visited.add(next);
        current = next;
        continue;
      }

      // Any other status is the final answer. 404 and 500 are valid responses, not failures.
      finish('response', null, null);
      if (!shouldReadBody({ status: result.status, contentType: result.contentType, url: result.responseUrl })) {
        stream?.destroy?.();
        return result;
      }
      if (Number(result.headers['content-length']) > MAX_RESPONSE_BYTES) {
        stream?.destroy?.();
        return finish('response', 'RESPONSE_TOO_LARGE', TOO_LARGE_MESSAGE);
      }
      try {
        result.body = await raceAbort(readBody(stream, MAX_RESPONSE_BYTES), hopSignal);
      } catch (err) {
        stream?.destroy?.();
        const failure = describeError(err, signal, hopSignal);
        finish('response', failure.code, failure.message);
      }
      return result;
    } catch (err) {
      const failure = describeError(err, signal, hopSignal);
      return finish(failure.outcome, failure.code, failure.message);
    } finally {
      agents?.httpAgent.destroy();
      agents?.httpsAgent.destroy();
    }
  }
}
