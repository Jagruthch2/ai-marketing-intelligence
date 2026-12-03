// BFS website crawler (Stage 3B).
//
// crawlWebsite(url) crawls ONE website politely and returns a structured report. It does not
// compute SEO metrics or scores; it only collects evidence for them:
//   - HTML pages that were fetched and are eligible for analysis (with their body),
//   - every internal link destination with its HTTP outcome and ALL the pages that link to it.
//
// Pages and destinations are different things:
//   destination  a normalised internal URL found in a link. Its HTTP status is CHECKED (once).
//   page         a destination whose final response is successful HTML. Only pages are ANALYSED
//                (their links are extracted and followed). A linked PDF/image/404 is checked only.
//
// Counting (all limits are application configuration, see CRAWL_LIMITS):
//   HTTP requests  every attempt made through the safe fetch layer: ordinary pages, each redirect
//                  hop, robots.txt and each of ITS redirect hops. Requests that fail validation
//                  (blocked host, bad DNS, non-standard port) never reach the network, count 0.
//   pages          successfully fetched HTML pages that were analysed (max 20).
//   destinations   distinct internal URLs tracked (max 500). Every destination is processed at most
//                  once, so zero-request outcomes (DNS failure, blocked, robots) are bounded by
//                  this limit and the overall deadline, not by the request budget.
//
// Repeated HTTP requests are possible only for the same final URL reached through different
// redirecting URLs (A -> C and B -> C requests C twice), and for the robots.txt of each distinct
// scheme+host (fetched once per audit, never retried).
//
// robots.txt policy (per scheme + host, cached for the whole audit, fetched BEFORE any other request
// to that host, including for every redirect hop):
//   2xx with a readable body   parse it and apply the group for our user agent (Allow/Disallow)
//   404 or 410                 no published restrictions: everything allowed
//   any other status (401, 403, other 4xx, 429, 5xx, 3xx that could not be followed, ...)
//   network error, timeout, DNS failure, unreadable or oversized body
//                              UNVERIFIABLE -> everything on that host is treated as disallowed
//   If our own budget, deadline or a rate-limit suspension stops the robots.txt request, nothing is
//   cached and the page is reported as skipped (not as blocked by robots).
//   Crawl-delay is honoured when present (our minimum is 250 ms between requests to a host).
//   A 429 anywhere suspends that host and ends the crawl as incomplete.
//
// Missing or ambiguous Content-Type: a response is analysed as HTML only if its media type is
// text/html or application/xhtml+xml and the status is not 204/205. Empty/whitespace-only bodies
// are not pages. If there is no Content-Type header, the body is read and analysed only if it
// starts like an HTML document (<!doctype html or <html). Everything else is checked, not analysed.
//
// The raw HTML bodies in `pages[].body` are internal crawl data for the metric stage. A future
// public API response must not return them.
import * as cheerio from 'cheerio';
import robotsParser from 'robots-parser';
import { fetchPage, USER_AGENT, REQUEST_TIMEOUT_MS } from './http.service.js';
import { normalizeUrl, resolveLink, isInternalUrl } from '../utils/url.utils.js';

export const CRAWL_LIMITS = Object.freeze({
  maxPages: 20, // analysed HTML pages
  maxHttpRequests: 100, // attempted requests, including redirects and robots.txt
  maxDestinations: 500, // tracked internal destinations
  maxDepth: 3, // deepest page that is analysed; the start page is depth 0
  deadlineMs: 120_000, // overall crawl deadline
  hopTimeoutMs: REQUEST_TIMEOUT_MS, // per HTTP hop (DNS + request + body), enforced by http.service
  minRequestDelayMs: 250, // minimum gap between requests to the same hostname
});

// The product token that robots.txt groups are matched against, e.g. "AIMarketingIntelligenceBot".
export const ROBOTS_USER_AGENT_TOKEN = USER_AGENT.split('/')[0];

const MAX_ROBOTS_BYTES = 512 * 1024;
const MAX_TIMER_DELAY_MS = 2_147_483_647;
const HTML_TYPES = new Set(['text/html', 'application/xhtml+xml']);

// Why a destination or robots.txt request was never sent, per crawl stop reason.
const UNCHECKED_CODE = {
  deadline: 'CRAWL_DEADLINE_EXCEEDED',
  cancelled: 'CRAWL_CANCELLED',
  'request-budget': 'REQUEST_BUDGET_EXHAUSTED',
  'rate-limited': 'HOST_RATE_LIMITED',
};

// ---------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------

// Returns the unique, normalised http(s) URLs of every <a href> and <area href> in a page.
// Relative links are resolved against the page URL, or against the first <base href> if there is
// one that is usable. Queries are kept, fragments are dropped, mailto:/tel:/javascript:/data: and
// malformed links are ignored. Does not decide what is internal.
export function extractLinks(html, pageUrl) {
  const $ = cheerio.load(html);

  let baseUrl = pageUrl;
  const baseHref = $('base[href]').first().attr('href');
  if (baseHref !== undefined) baseUrl = resolveLink(baseHref, pageUrl) ?? pageUrl;

  const links = new Set();
  $('a[href], area[href]').each((_, element) => {
    const link = resolveLink($(element).attr('href'), baseUrl);
    if (link) links.add(link);
  });
  return [...links];
}

// Used only when a response has no Content-Type header.
function looksLikeHtml(body) {
  return /^\s*(<!doctype\s+html|<html[\s>])/i.test(body.replace(/^\uFEFF/, '').slice(0, 1024));
}

function truncateUtf8Bytes(text, maxBytes) {
  const bytes = Buffer.from(text, 'utf8');
  if (bytes.length <= maxBytes) return text;
  let end = maxBytes;
  let truncated = bytes.subarray(0, end).toString('utf8');
  while (Buffer.byteLength(truncated, 'utf8') > maxBytes) {
    end -= 1;
    truncated = bytes.subarray(0, end).toString('utf8');
  }
  return truncated;
}

// How to read a verified 4xx/5xx response. Only 404/410 are confirmed "page is gone"; 403, 429
// and 5xx can be blocking or temporary behaviour, so they are labelled differently.
export function classifyBrokenLink(status) {
  if (status === 404 || status === 410) return 'confirmed-missing';
  if (status === 401 || status === 403) return 'access-restricted';
  if (status === 429) return 'rate-limited';
  if (status >= 500) return 'server-error';
  return 'client-error';
}

const hostnameOf = (url) => new URL(url).hostname;

function defaultSleep(ms, signal) {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve();
    const done = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal?.addEventListener('abort', done, { once: true }); // the caller re-checks the signal
  });
}

// ---------------------------------------------------------------------------
// crawlWebsite
// ---------------------------------------------------------------------------

// options (internal; users of the future API cannot set any of these):
//   signal                  AbortSignal to cancel the crawl
//   limits                  partial override of CRAWL_LIMITS (used by tests)
//   lookup, httpClient      forwarded to fetchPage (injectable DNS and HTTP, used by tests)
//   sleep(ms, signal), now  injectable timing, used by tests
export async function crawlWebsite(inputUrl, options = {}) {
  const limits = { ...CRAWL_LIMITS, ...options.limits };
  const { lookup, httpClient, sleep = defaultSleep, now = Date.now } = options;
  const startedAtMs = now();
  const deadlineAtMs = startedAtMs + limits.deadlineMs;

  const deadlineSignal = AbortSignal.timeout(limits.deadlineMs);
  const crawlSignal = AbortSignal.any([deadlineSignal, ...(options.signal ? [options.signal] : [])]);

  // ---- crawl state ----
  const destinations = new Map(); // normalised URL -> destination record (sourcePages is a Set)
  const queue = []; // BFS queue of records; `head` is the index of the next one to process
  let head = 0;
  const analysedPages = new Map(); // final response URL -> page (also de-duplicates redirect aliases)
  const responseIndex = new Map(); // final response URL (reached via a redirect) -> known result
  const robotsPolicies = new Map(); // scheme+host -> robots policy
  const lastRequestAt = new Map(); // hostname -> time of the last request
  const suspendedHosts = new Set(); // hosts that answered HTTP 429
  let httpRequests = 0;
  let robotsRequests = 0;
  let untrackedLinks = 0; // links to NEW destinations that were not tracked because of the limit
  let stopReason = null; // why the crawl ended early; null = queue exhausted
  let boundaryUrl = null; // the audited website: its hostname is the only internal one
  let initialFailure = null;

  // ---- small state helpers ----

  const requestStop = (reason) => {
    stopReason ??= reason;
  };

  function checkStopConditions() {
    if (crawlSignal.aborted) requestStop(options.signal?.aborted ? 'cancelled' : 'deadline');
    if (httpRequests >= limits.maxHttpRequests) requestStop('request-budget');
    return stopReason !== null;
  }

  // Called after every fetchPage call, including the ones made for robots.txt.
  function recordFetch(result) {
    if (result.finalUrl) lastRequestAt.set(hostnameOf(result.finalUrl), now());
    if (result.outcome === 'response' && result.status === 429) {
      suspendedHosts.add(hostnameOf(result.responseUrl));
      requestStop('rate-limited');
    }
    if (result.failureCode === 'REQUEST_BUDGET_EXHAUSTED') requestStop('request-budget');
    if (result.failureCode === 'ABORTED') checkStopConditions();
  }

  function newRecord(url, depth, isStart) {
    return {
      url,
      depth,
      isStart,
      sourcePages: new Set(),
      outcome: null, // null = never checked
      status: null,
      responseUrl: null,
      finalUrl: null,
      contentType: null,
      redirectChain: [],
      failureCode: null,
      error: null,
      analysis: null,
      reusedResponse: false,
    };
  }

  // Adds a destination to the BFS queue, or only records one more source page if it is known.
  // This runs for every link on every analysed page, so late-found sources are never lost.
  function trackDestination(url, depth, sourceUrl) {
    const known = destinations.get(url);
    if (known) {
      known.sourcePages.add(sourceUrl);
      return;
    }
    if (destinations.size >= limits.maxDestinations) {
      untrackedLinks += 1;
      return;
    }
    const record = newRecord(url, depth, false);
    record.sourcePages.add(sourceUrl);
    destinations.set(url, record);
    queue.push(record);
  }

  // ---- polite crawling ----

  async function waitForTurn(hostname, crawlDelayMs) {
    const delay = Math.max(limits.minRequestDelayMs, crawlDelayMs);
    const last = lastRequestAt.get(hostname);
    if (last !== undefined) {
      const wait = last + delay - now();
      if (wait > 0) {
        const remainingDeadlineMs = deadlineAtMs - now();
        if (wait > remainingDeadlineMs || wait > MAX_TIMER_DELAY_MS) {
          requestStop('deadline');
          return false;
        }
        await sleep(wait, crawlSignal);
        if (crawlSignal.aborted) {
          checkStopConditions();
          return false;
        }
      }
    }
    lastRequestAt.set(hostname, now());
    return true;
  }

  const skip = (code, message) => ({ allow: false, outcome: 'skipped', code, message });

  // The beforeRequest callback given to fetchPage. It runs before EVERY hop (redirects too), after
  // fetchPage has validated the destination. `forRobots` hops skip the robots check, which is what
  // prevents robots.txt from needing robots.txt.
  function createGuard({ forRobots }) {
    return async ({ url, requestCount }) => {
      const { origin, hostname } = new URL(url);
      if (suspendedHosts.has(hostname)) return skip('HOST_SUSPENDED', 'The host answered HTTP 429; no further requests are sent to it.');
      if (httpRequests + requestCount >= limits.maxHttpRequests) {
        return skip('REQUEST_BUDGET_EXHAUSTED', 'The crawl request limit has been reached.');
      }

      let crawlDelayMs = 0;
      if (!forRobots) {
        const policy = await getRobotsPolicy(origin, requestCount);
        if (policy.interrupted) return policy.interrupted;
        if (suspendedHosts.has(hostname)) return skip('HOST_SUSPENDED', 'The host answered HTTP 429; no further requests are sent to it.');

        if (policy.kind === 'disallow-all') return { allow: false, outcome: 'blocked', code: 'ROBOTS_UNAVAILABLE', message: policy.reason };
        if (policy.kind === 'rules') {
          // isAllowed returns undefined for a URL on another origin: treat that as not allowed.
          if (policy.parser.isAllowed(url, ROBOTS_USER_AGENT_TOKEN) !== true) {
            return { allow: false, outcome: 'blocked', code: 'ROBOTS_DISALLOWED', message: 'robots.txt does not allow this URL for our crawler.' };
          }
          crawlDelayMs = policy.crawlDelayMs;
        }
      }

      if (!(await waitForTurn(hostname, crawlDelayMs))) {
        return skip('CRAWL_DEADLINE_EXCEEDED', 'The required host delay exceeds the remaining crawl deadline.');
      }
      return { allow: true };
    };
  }

  // Returns the cached robots policy for a scheme+host, fetching robots.txt first if needed.
  // `requestsInFlight` = requests the page fetch that triggered this has already made.
  // Returns { interrupted: decision } instead when the check itself could not run (not cached).
  async function getRobotsPolicy(origin, requestsInFlight) {
    const cached = robotsPolicies.get(origin);
    if (cached) return cached;

    // Keep one request for the page itself, so a robots.txt can never use the last request.
    const available = limits.maxHttpRequests - httpRequests - requestsInFlight - 1;
    if (available < 1) {
      return { interrupted: skip('REQUEST_BUDGET_EXHAUSTED', 'Not enough request budget to read robots.txt, so the URL was not requested.') };
    }

    const robotsUrl = `${origin}/robots.txt`;
    const result = await fetchPage(robotsUrl, {
      allowCrossHostRedirect: true, // RFC 9309: robots.txt redirects are followed; every hop is still validated
      remainingRequests: available,
      signal: crawlSignal,
      timeoutMs: limits.hopTimeoutMs,
      beforeRequest: createGuard({ forRobots: true }),
      lookup,
      httpClient,
    });
    httpRequests += result.requestCount;
    robotsRequests += result.requestCount;
    recordFetch(result);

    const interrupted =
      result.outcome === 'skipped' || result.failureCode === 'ABORTED' || result.failureCode === 'REQUEST_BUDGET_EXHAUSTED';
    if (interrupted) {
      return { interrupted: skip(result.failureCode ?? 'ROBOTS_NOT_CHECKED', 'robots.txt could not be requested, so the URL was not requested.') };
    }

    const policy = robotsPolicyFromResult(result, robotsUrl);
    robotsPolicies.set(origin, policy);
    return policy;
  }

  function robotsPolicyFromResult(result, robotsUrl) {
    const summary = { origin: new URL(robotsUrl).origin, status: result.status };
    const disallowAll = (reason) => ({ ...summary, kind: 'disallow-all', reason: `robots.txt could not be verified (${reason}); the host is treated as disallowed.` });

    if (result.outcome !== 'response') return disallowAll(result.failureCode ?? 'request failed');
    if (result.status === 404 || result.status === 410) return { ...summary, kind: 'allow-all', reason: 'No robots.txt is published.' };
    if (result.status < 200 || result.status >= 300) return disallowAll(`HTTP ${result.status}`);
    if (result.body === null) return disallowAll(result.failureCode ?? 'unreadable body');

    const parser = robotsParser(robotsUrl, truncateUtf8Bytes(result.body, MAX_ROBOTS_BYTES));
    const crawlDelaySeconds = Number(parser.getCrawlDelay(ROBOTS_USER_AGENT_TOKEN));
    const crawlDelayMs = crawlDelaySeconds > 0
      ? Math.min(Number.MAX_SAFE_INTEGER, crawlDelaySeconds * 1000)
      : 0;
    return { ...summary, kind: 'rules', parser, crawlDelayMs, reason: 'robots.txt rules applied.' };
  }

  // ---- destination processing ----

  // Decides what a fetched response is: see the `analysis` values listed in the report docs.
  function judgeAnalysis(result, canAnalyse, depth) {
    const { status, contentType } = result;
    if (status >= 400) return 'http-error';
    if (status === 204 || status === 205) return 'unexpected-status';
    if (status < 200 || status >= 300) return 'unexpected-status';
    if (contentType !== null && !HTML_TYPES.has(contentType)) return 'not-html';
    if (analysedPages.has(result.responseUrl)) return 'duplicate-page';
    if (!canAnalyse) return depth > limits.maxDepth ? 'depth-limit' : 'page-limit';
    if (result.body === null) return 'body-unavailable';
    if (result.body.trim() === '') return 'empty-body';
    if (contentType === null && !looksLikeHtml(result.body)) return 'not-html';
    return 'analysable';
  }

  // Copies the result of a destination that was already answered through a redirect.
  function reuseKnownResponse(record, known) {
    Object.assign(record, known, {
      redirectChain: [],
      finalUrl: null,
      analysis: known.analysis === 'analysed' ? 'duplicate-page' : known.analysis,
      reusedResponse: true,
    });
  }

  function analysePage(record, result) {
    const page = {
      url: result.responseUrl,
      requestedUrl: record.url,
      depth: record.depth,
      status: result.status,
      contentType: result.contentType,
      headers: result.headers,
      redirectChain: result.redirectChain,
      body: result.body,
    };
    analysedPages.set(page.url, page);

    for (const link of extractLinks(result.body, page.url)) {
      if (isInternalUrl(link, boundaryUrl)) trackDestination(link, record.depth + 1, page.url);
    }
  }

  async function processDestination(record) {
    const known = responseIndex.get(record.url);
    if (known) return reuseKnownResponse(record, known);

    const canAnalyse = record.depth <= limits.maxDepth && analysedPages.size < limits.maxPages;
    const result = await fetchPage(record.url, {
      allowCrossHostRedirect: record.isStart, // only the first request may change the audited host
      remainingRequests: limits.maxHttpRequests - httpRequests,
      signal: crawlSignal,
      timeoutMs: limits.hopTimeoutMs,
      beforeRequest: createGuard({ forRobots: false }),
      // Only download bodies we will analyse; everything else is just a status check.
      shouldReadBody: ({ status, contentType, url }) =>
        canAnalyse &&
        status !== 204 &&
        status !== 205 &&
        status >= 200 &&
        status < 300 &&
        (contentType === null || HTML_TYPES.has(contentType)) &&
        !analysedPages.has(url),
      lookup,
      httpClient,
    });
    httpRequests += result.requestCount;
    recordFetch(result);

    Object.assign(record, {
      outcome: result.outcome,
      status: result.status,
      responseUrl: result.responseUrl,
      finalUrl: result.finalUrl,
      contentType: result.contentType,
      redirectChain: result.redirectChain,
      failureCode: result.failureCode,
      error: result.error,
      analysis: result.outcome === 'response' ? judgeAnalysis(result, canAnalyse, record.depth) : 'not-fetched',
    });

    if (record.isStart && record.analysis === 'analysable') boundaryUrl = result.responseUrl; // set before links are classified
    if (record.analysis === 'analysable') {
      analysePage(record, result);
      record.analysis = 'analysed';
    }

    // Later links to the page this URL redirected to must not trigger a second request.
    if (result.outcome === 'response' && result.responseUrl !== record.url && !responseIndex.has(result.responseUrl)) {
      const { outcome, status, responseUrl, contentType, failureCode, error, analysis } = record;
      responseIndex.set(result.responseUrl, { outcome, status, responseUrl, contentType, failureCode, error, analysis });
    }
  }

  // ---- run the crawl ----

  let startUrl = null;
  let startRecord = null;
  try {
    startUrl = normalizeUrl(inputUrl);
  } catch (err) {
    initialFailure = { stage: 'initial-url', code: err.code, message: err.message, status: null };
    requestStop('initial-url-failed');
  }

  if (startUrl) {
    startRecord = newRecord(startUrl, 0, true);
    destinations.set(startUrl, startRecord);
    queue.push(startRecord);

    if (!checkStopConditions()) {
      head = 1;
      await processDestination(startRecord);
    }
    if (startRecord.analysis !== 'analysed') {
      initialFailure = describeInitialFailure(startRecord);
      requestStop('initial-url-failed');
    }
  }

  while (!stopReason && head < queue.length && !checkStopConditions()) {
    await processDestination(queue[head]);
    head += 1;
  }

  // Everything still waiting was discovered but never checked: say so instead of leaving it blank.
  for (const record of queue) {
    if (record.outcome !== null) continue;
    const code = UNCHECKED_CODE[stopReason] ?? 'NOT_CHECKED';
    Object.assign(record, {
      outcome: 'skipped',
      failureCode: code,
      error: 'Discovered but not checked because the crawl ended early.',
      analysis: 'not-fetched',
    });
  }

  return buildReport();

  // ---- report ----

  function describeInitialFailure(record) {
    const byAnalysis = {
      'http-error': ['INITIAL_HTTP_ERROR', `The start URL answered HTTP ${record.status}.`],
      'not-html': ['INITIAL_NOT_HTML', 'The start URL did not return an HTML page.'],
      'body-unavailable': ['INITIAL_BODY_UNAVAILABLE', 'The start page was fetched but its body could not be read.'],
      'empty-body': ['INITIAL_EMPTY_BODY', 'The start URL returned an empty or whitespace-only HTML body.'],
      'unexpected-status': ['INITIAL_UNEXPECTED_STATUS', `The start URL answered HTTP ${record.status}, which is not a page.`],
    };
    const [code, message] =
      record.outcome === null
        ? [UNCHECKED_CODE[stopReason] ?? 'NOT_CHECKED', 'The start URL was never requested because the crawl was stopped.']
        : record.outcome === 'response'
          ? byAnalysis[record.analysis] ?? ['INITIAL_NOT_ANALYSABLE', 'The start page could not be analysed.']
          : [record.failureCode, record.error];
    return { stage: 'initial-url', code, message, status: record.status };
  }

  function toLinkRecord(record) {
    return {
      url: record.url,
      depth: record.depth,
      isStart: record.isStart,
      sourcePages: [...record.sourcePages],
      checked: record.outcome === 'response',
      outcome: record.outcome,
      status: record.status,
      responseUrl: record.responseUrl,
      finalUrl: record.finalUrl,
      contentType: record.contentType,
      redirectChain: record.redirectChain,
      failureCode: record.failureCode,
      error: record.error,
      analysis: record.analysis,
      reusedResponse: record.reusedResponse,
    };
  }

  function buildWarnings(linkRecords, auditedHostname) {
    const warnings = [];
    const add = (code, message) => warnings.push({ code, message });
    const count = (predicate) => linkRecords.filter(predicate).length;

    const stopMessages = {
      deadline: `The ${limits.deadlineMs / 1000}s crawl deadline was reached.`,
      cancelled: 'The crawl was cancelled.',
      'request-budget': `The limit of ${limits.maxHttpRequests} HTTP requests was reached.`,
      'rate-limited': 'A host answered HTTP 429; requests to it were stopped.',
    };
    if (stopMessages[stopReason]) add(`CRAWL_${stopReason.toUpperCase().replace('-', '_')}`, stopMessages[stopReason]);

    if (startUrl && auditedHostname && auditedHostname !== hostnameOf(startUrl)) {
      add('INITIAL_REDIRECT_HOST_CHANGED', `The start URL redirected to ${auditedHostname}; only that hostname was audited.`);
    }
    if (untrackedLinks > 0) {
      add('DESTINATION_LIMIT_REACHED', `${limits.maxDestinations} destinations are tracked; ${untrackedLinks} further link(s) to new URLs were not checked.`);
    }
    const unanalysed = (analysis) => count((r) => r.analysis === analysis);
    if (unanalysed('page-limit')) add('PAGE_LIMIT_REACHED', `${unanalysed('page-limit')} HTML page(s) were checked but not analysed (limit ${limits.maxPages} pages).`);
    if (unanalysed('depth-limit')) add('DEPTH_LIMIT_REACHED', `${unanalysed('depth-limit')} HTML page(s) deeper than ${limits.maxDepth} were checked but not analysed.`);
    if (unanalysed('body-unavailable')) add('PAGE_BODY_UNAVAILABLE', `${unanalysed('body-unavailable')} HTML page(s) answered but their body could not be read.`);

    const outcomeCount = (outcome) => count((r) => r.outcome === outcome);
    if (outcomeCount('blocked')) add('DESTINATIONS_BLOCKED', `${outcomeCount('blocked')} destination(s) were not requested (robots.txt or safety rules).`);
    if (outcomeCount('unverified')) add('DESTINATIONS_UNVERIFIED', `${outcomeCount('unverified')} destination(s) could not be verified (network, timeout or redirect problem).`);
    if (outcomeCount('skipped') + outcomeCount('out-of-scope')) {
      add('DESTINATIONS_NOT_CHECKED', `${outcomeCount('skipped') + outcomeCount('out-of-scope')} destination(s) were not checked or redirect to another host.`);
    }
    for (const policy of robotsPolicies.values()) {
      if (policy.kind === 'disallow-all') add('ROBOTS_UNVERIFIABLE', `${policy.origin}: ${policy.reason}`);
    }
    return warnings;
  }

  function buildReport() {
    const linkRecords = [...destinations.values()].map(toLinkRecord);
    const startOk = initialFailure === null;
    const auditedUrl = startOk ? startRecord.responseUrl : null;
    const auditedHostname = auditedUrl ? hostnameOf(auditedUrl) : null;

    const brokenLinks = linkRecords
      .filter((r) => !r.isStart && r.outcome === 'response' && r.status >= 400)
      .map((r) => ({
        url: r.url,
        status: r.status,
        kind: classifyBrokenLink(r.status),
        responseUrl: r.responseUrl,
        redirectChain: r.redirectChain,
        sourcePages: r.sourcePages,
        reusedResponse: r.reusedResponse,
      }));

    const warnings = buildWarnings(linkRecords, auditedHostname);

    const incomplete = stopReason !== null || warnings.some((w) => w.code !== 'INITIAL_REDIRECT_HOST_CHANGED' && w.code !== 'ROBOTS_UNVERIFIABLE');
    let status = 'completed';
    if (!startOk) status = 'failed';
    else if (incomplete) status = 'partial';

    const endedAtMs = now();
    return {
      requestedUrl: typeof inputUrl === 'string' ? inputUrl : null,
      startUrl,
      auditedUrl,
      auditedHostname,
      status,
      terminationReason: stopReason ?? 'queue-exhausted',
      failure: initialFailure, // set only when the INITIAL URL failed; link failures are in the lists below
      startedAt: new Date(startedAtMs).toISOString(),
      durationMs: endedAtMs - startedAtMs,
      limits: { ...limits },
      counts: {
        httpRequests,
        robotsRequests,
        discoveredDestinations: linkRecords.length,
        discoveredInternalLinks: linkRecords.filter((r) => r.sourcePages.length > 0).length,
        destinationsWithHttpOutcome: linkRecords.filter((r) => r.checked).length,
        analysedPages: analysedPages.size,
        untrackedLinks,
      },
      pages: [...analysedPages.values()],
      links: linkRecords,
      brokenLinks,
      unverifiedDestinations: linkRecords.filter((r) => r.outcome === 'unverified'),
      blockedDestinations: linkRecords.filter((r) => r.outcome === 'blocked'),
      skippedDestinations: linkRecords.filter((r) => r.outcome === 'skipped' || r.outcome === 'out-of-scope'),
      robots: [...robotsPolicies.values()].map(({ origin, kind, status: robotsStatus, reason, crawlDelayMs }) => ({
        origin,
        policy: kind,
        status: robotsStatus,
        reason,
        crawlDelayMs: crawlDelayMs ?? 0,
      })),
      warnings,
    };
  }
}
