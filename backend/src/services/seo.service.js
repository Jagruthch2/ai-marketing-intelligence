import * as cheerio from 'cheerio';
import { resolveLink } from '../utils/url.utils.js';

export const SEO_METRIC_IDS = Object.freeze({
  metadata: 'metadata',
  brokenLinks: 'broken_internal_links',
  h1: 'h1_quality',
  indexability: 'indexability_signals',
  structuredData: 'structured_data',
});

export const SEO_METRIC_WEIGHTS = Object.freeze({
  [SEO_METRIC_IDS.metadata]: 25,
  [SEO_METRIC_IDS.brokenLinks]: 30,
  [SEO_METRIC_IDS.h1]: 15,
  [SEO_METRIC_IDS.indexability]: 20,
  [SEO_METRIC_IDS.structuredData]: 10,
});

const METRIC_NAMES = {
  [SEO_METRIC_IDS.metadata]: 'Title and meta description',
  [SEO_METRIC_IDS.brokenLinks]: 'Broken internal links',
  [SEO_METRIC_IDS.h1]: 'H1 heading quality',
  [SEO_METRIC_IDS.indexability]: 'Indexability signals',
  [SEO_METRIC_IDS.structuredData]: 'Structured data readiness',
};

const ELIGIBLE_HTML_TYPES = new Set(['text/html', 'application/xhtml+xml']);
const RELEVANT_SCHEMA_TYPES = new Set([
  'Organization',
  'WebSite',
  'WebPage',
  'Product',
  'SoftwareApplication',
  'Service',
  'Article',
  'BreadcrumbList',
]);
const UNANALYSED_PAGE_STATES = new Set(['page-limit', 'depth-limit', 'body-unavailable']);
const UNVERIFIABLE_LINK_OUTCOMES = new Set(['blocked', 'unverified', 'out-of-scope']);

// Character lengths use Unicode code points (Array.from), not UTF-16 code units. An emoji counts
// as one; a combining mark is a separate code point.
function characterLength(text) {
  return Array.from(text).length;
}

function stableFindingId(metricId, subject, code) {
  return `${metricId}:${encodeURIComponent(subject)}:${code}`;
}

function makeFinding(metricId, subject, code, message, severity = 'warning', details = {}) {
  return {
    id: stableFindingId(metricId, subject, code),
    metricId,
    subject,
    code,
    severity,
    message,
    ...details,
  };
}

function pageMetricBase(metricId, passingCount, failingCount, unknownCount, evidence, findings, limitations) {
  const evaluatedItems = evidence.length;
  let score = null;
  let status = 'unavailable';
  if (evaluatedItems > 0) {
    // Unknown and unanalysed pages are reported as coverage; they are not part of the score denominator.
    score = (passingCount / evaluatedItems) * 100;
    status = failingCount > 0 ? 'fail' : unknownCount > 0 ? 'partial' : 'pass';
  } else if (unknownCount > 0) {
    status = 'partial';
  }
  return {
    id: metricId,
    name: METRIC_NAMES[metricId],
    weight: SEO_METRIC_WEIGHTS[metricId],
    score,
    status,
    evaluatedItems,
    passingCount,
    failingCount,
    unknownCount,
    uncheckedCount: 0,
    evidence,
    findings,
    limitations,
  };
}

function isEligiblePage(page) {
  if (!page || typeof page.body !== 'string' || page.body.trim() === '') return false;
  if (page.status === 204 || page.status === 205) return false;
  if (Number.isFinite(page.status) && (page.status < 200 || page.status >= 300)) return false;
  const contentType = typeof page.contentType === 'string'
    ? page.contentType.split(';')[0].trim().toLowerCase()
    : null;
  if (contentType !== null && !ELIGIBLE_HTML_TYPES.has(contentType)) return false;
  if (contentType === null && !/^\s*(<!doctype\s+html|<html[\s>])/i.test(page.body.replace(/^\uFEFF/, '').slice(0, 1024))) {
    return false;
  }
  return typeof page.url === 'string';
}

function getUnknownPageCount(crawlReport, knownPages) {
  const seen = new Set(knownPages.map((page) => page.url));
  let count = 0;
  for (const link of crawlReport?.links ?? []) {
    if (!UNANALYSED_PAGE_STATES.has(link.analysis)) continue;
    const url = link.responseUrl ?? link.url;
    if (url && !seen.has(url)) {
      seen.add(url);
      count += 1;
    }
  }
  return count;
}

function readPageDocuments(crawlReport) {
  const pages = Array.isArray(crawlReport?.pages) ? crawlReport.pages.filter(isEligiblePage) : [];
  // Every eligible page is parsed exactly once; all page metrics reuse this Cheerio document.
  return pages.map((page) => ({ page, $: cheerio.load(page.body) }));
}

function metricTitleAndDescription(documents, unknownCount) {
  const id = SEO_METRIC_IDS.metadata;
  let passingCount = 0;
  const findings = [];
  const evidence = documents.map(({ page, $ }) => {
    // Only direct children of <head> count, so embedded SVG <title> elements are ignored.
    const titleTags = $('head > title').toArray();
    const titleText = titleTags.length ? $(titleTags[0]).text().trim() : '';
    const descriptions = $('head > meta').toArray().filter((element) => {
      const name = $(element).attr('name');
      return typeof name === 'string' && name.trim().toLowerCase() === 'description';
    });
    const descriptionText = descriptions.length ? String($(descriptions[0]).attr('content') ?? '').trim() : '';
    const titleLength = characterLength(titleText);
    const descriptionLength = characterLength(descriptionText);
    const title = {
      text: titleText,
      present: titleTags.length > 0,
      hasText: titleText.length > 0,
      length: titleLength,
      lengthValid: titleLength >= 30 && titleLength <= 60,
      tagCount: titleTags.length,
    };
    const description = {
      text: descriptionText,
      present: descriptions.length > 0,
      hasText: descriptionText.length > 0,
      length: descriptionLength,
      lengthValid: descriptionLength >= 70 && descriptionLength <= 160,
      tagCount: descriptions.length,
    };
    const passed = title.present && title.hasText && title.lengthValid &&
      description.present && description.hasText && description.lengthValid;
    if (passed) {
      passingCount += 1;
    } else {
      findings.push(makeFinding(id, page.url, 'metadata-incomplete', 'The page title and description must both be present and within their required lengths.', 'error', {
        pageUrl: page.url,
        title,
        description,
      }));
    }
    if (title.tagCount > 1) {
      findings.push(makeFinding(id, page.url, 'duplicate-title', 'The page contains multiple title elements; only the first is evaluated.', 'warning', {
        pageUrl: page.url,
        tagCount: title.tagCount,
      }));
    }
    if (description.tagCount > 1) {
      findings.push(makeFinding(id, page.url, 'duplicate-description', 'The page contains multiple description meta tags; only the first is evaluated.', 'warning', {
        pageUrl: page.url,
        tagCount: description.tagCount,
      }));
    }
    return { pageUrl: page.url, passed, title, description };
  });

  return pageMetricBase(
    id,
    passingCount,
    evidence.length - passingCount,
    unknownCount,
    evidence,
    findings,
    [
      'Title and description lengths count Unicode code points after trimming surrounding whitespace.',
      'When duplicate tags exist, the first title and first matching description meta tag are evaluated; duplicates are warnings only.',
    ],
  );
}

function linkFailureClassification(status) {
  if (status === 404 || status === 410) return 'confirmed-missing';
  if (status === 403 || status === 401) return 'access-restricted';
  if (status === 429) return 'rate-limited';
  if (status >= 500) return 'server-error';
  return 'client-error';
}

function metricBrokenLinks(crawlReport) {
  const id = SEO_METRIC_IDS.brokenLinks;
  const linkedDestinations = new Map();
  for (const link of crawlReport?.links ?? []) {
    if (typeof link?.url !== 'string' || !Array.isArray(link.sourcePages) || link.sourcePages.length === 0) continue;
    const known = linkedDestinations.get(link.url);
    if (known) {
      for (const source of link.sourcePages) known.sourcePages.add(source);
    } else {
      linkedDestinations.set(link.url, { ...link, sourcePages: new Set(link.sourcePages) });
    }
  }

  let passingCount = 0;
  let failingCount = 0;
  let unknownCount = 0;
  let uncheckedCount = 0;
  const findings = [];
  const evidence = [...linkedDestinations.values()].map((link) => {
    const status = link.status;
    let result = 'unknown';
    let failureClassification = null;
    if (link.outcome === 'response' && Number.isInteger(status) && status >= 200 && status < 300) {
      result = 'healthy';
      passingCount += 1;
    } else if (link.outcome === 'response' && Number.isInteger(status) && status >= 400 && status <= 599) {
      result = 'broken';
      failureClassification = linkFailureClassification(status);
      failingCount += 1;
      findings.push(makeFinding(id, link.url, `http-${status}`, `The linked destination returned HTTP ${status} (${failureClassification}).`, 'error', {
        url: link.url,
        responseUrl: link.responseUrl ?? null,
        status,
        failureClassification,
        sourcePages: [...link.sourcePages],
      }));
    } else if (link.outcome === 'skipped' || link.outcome === null || link.outcome === undefined) {
      result = 'unchecked';
      uncheckedCount += 1;
      findings.push(makeFinding(id, link.url, 'destination-unchecked', 'The linked destination was discovered but was not checked.', 'warning', {
        url: link.url,
        responseUrl: link.responseUrl ?? null,
        status: status ?? null,
        failureCode: link.failureCode ?? null,
        sourcePages: [...link.sourcePages],
      }));
    } else if (UNVERIFIABLE_LINK_OUTCOMES.has(link.outcome) || link.outcome !== 'response') {
      unknownCount += 1;
      findings.push(makeFinding(id, link.url, 'destination-unverified', 'The linked destination has no conclusive HTTP outcome.', 'warning', {
        url: link.url,
        responseUrl: link.responseUrl ?? null,
        status: status ?? null,
        outcome: link.outcome ?? null,
        failureCode: link.failureCode ?? null,
        sourcePages: [...link.sourcePages],
      }));
    } else {
      unknownCount += 1;
      findings.push(makeFinding(id, link.url, 'http-status-inconclusive', 'The response status does not establish a healthy or broken link.', 'warning', {
        url: link.url,
        responseUrl: link.responseUrl ?? null,
        status: status ?? null,
        outcome: link.outcome,
        sourcePages: [...link.sourcePages],
      }));
    }
    return {
      url: link.url,
      responseUrl: link.responseUrl ?? null,
      status: status ?? null,
      outcome: link.outcome ?? null,
      result,
      failureClassification,
      failureCode: link.failureCode ?? null,
      sourcePages: [...link.sourcePages],
    };
  });

  const verifiedCount = passingCount + failingCount;
  const score = verifiedCount === 0 ? null : (passingCount / verifiedCount) * 100;
  const crawlIncomplete = crawlReport?.status === 'partial';
  if (crawlIncomplete) {
    findings.push(makeFinding(id, crawlReport.auditedUrl ?? 'crawl', 'incomplete-crawl-coverage', 'The crawl was partial, so undiscovered internal links may remain.', 'warning', {
      crawlStatus: crawlReport.status,
      terminationReason: crawlReport.terminationReason ?? null,
    }));
  }
  const status = failingCount > 0
    ? 'fail'
    : crawlIncomplete || unknownCount + uncheckedCount > 0
      ? 'partial'
      : verifiedCount === 0
        ? 'unavailable'
        : 'pass';

  return {
    id,
    name: METRIC_NAMES[id],
    weight: SEO_METRIC_WEIGHTS[id],
    score,
    status,
    evaluatedItems: evidence.length,
    passingCount,
    failingCount,
    unknownCount,
    uncheckedCount,
    verifiedCount,
    evidence,
    findings,
    limitations: [
      'Only distinct normalised internal destinations linked from at least one analysed page are evaluated; the seed is excluded unless a page links to it.',
      'Only final HTTP 2xx responses are healthy and final HTTP 4xx/5xx responses are broken. Other statuses and non-response outcomes are inconclusive.',
      'HTTP 403, 429 and 5xx are verified failures but are distinguished from confirmed missing pages.',
    ],
  };
}

function metricH1(documents, unknownCount) {
  const id = SEO_METRIC_IDS.h1;
  let passingCount = 0;
  const findings = [];
  const evidence = documents.map(({ page, $ }) => {
    const headings = $('h1').toArray().map((element) => $(element).text().trim());
    const count = headings.length;
    const passed = count === 1 && headings[0] !== '';
    if (passed) {
      passingCount += 1;
    } else {
      const code = count === 0 ? 'h1-missing' : count > 1 ? 'h1-multiple' : 'h1-empty';
      findings.push(makeFinding(id, page.url, code, count === 0
        ? 'The page has no H1 heading.'
        : count > 1
          ? 'The page has multiple H1 headings.'
          : 'The page H1 contains no visible text.', 'error', {
        pageUrl: page.url,
        headingCount: count,
        headings,
      }));
    }
    return { pageUrl: page.url, passed, headingCount: count, headings };
  });
  return pageMetricBase(
    id,
    passingCount,
    evidence.length - passingCount,
    unknownCount,
    evidence,
    findings,
    ['Exactly one non-empty H1 is our content-quality heuristic, not a universal search-ranking rule.'],
  );
}

function hasNoindexDirective(value) {
  return /(?:^|[\s,;])(?:noindex|none)(?=$|[\s,;])/i.test(value);
}

// X-Robots-Tag directives that carry a value, so "name: value" is not a bot prefix.
const X_ROBOTS_VALUE_DIRECTIVES = new Set(['unavailable_after', 'max-snippet', 'max-image-preview', 'max-video-preview']);

// A leading "botname:" starts a scope that lasts until the next "botname:" prefix. Directives before
// any prefix are global. Only global and googlebot scopes are applied by our scoring policy.
// Limitation: repeated headers arrive comma-joined, so a global directive that follows another bot's
// scope (e.g. "otherbot: nofollow, noindex") cannot be told apart from that bot's own directive.
function xRobotsNoindex(value) {
  if (typeof value !== 'string') return false;
  let scope = 'global';
  for (const part of value.split(',')) {
    let directives = part;
    const prefix = part.match(/^\s*([a-z0-9_.-]+)\s*:(.*)$/i);
    if (prefix && !X_ROBOTS_VALUE_DIRECTIVES.has(prefix[1].toLowerCase())) {
      scope = prefix[1].toLowerCase();
      directives = prefix[2];
    }
    if ((scope === 'global' || scope === 'googlebot') && hasNoindexDirective(directives)) return true;
  }
  return false;
}

function resolveCanonical($, pageUrl) {
  const baseHref = $('head > base[href]').first().attr('href');
  const baseUrl = baseHref === undefined ? pageUrl : resolveLink(baseHref, pageUrl) ?? pageUrl;
  const canonicalElements = $('head > link[rel]').toArray().filter((element) =>
    String($(element).attr('rel') ?? '').toLowerCase().split(/\s+/).includes('canonical'),
  );
  const canonicals = canonicalElements.map((element) => {
    const href = $(element).attr('href');
    return {
      href: href ?? null,
      url: typeof href === 'string' ? resolveLink(href, baseUrl) : null,
    };
  });
  const anomalies = [];
  if (canonicals.length === 0) anomalies.push('canonical-missing');
  if (canonicals.length > 1) anomalies.push('canonical-duplicate');
  for (const canonical of canonicals) {
    if (canonical.url === null) anomalies.push('canonical-malformed');
    else if (canonical.url !== pageUrl) anomalies.push('canonical-non-self-referencing');
  }
  return { canonicals, anomalies: [...new Set(anomalies)] };
}

function metricIndexability(documents, unknownCount) {
  const id = SEO_METRIC_IDS.indexability;
  let passingCount = 0;
  const findings = [];
  const evidence = documents.map(({ page, $ }) => {
    const metaDirectives = $('meta').toArray()
      .filter((element) => ['robots', 'googlebot'].includes(String($(element).attr('name') ?? '').trim().toLowerCase()))
      .map((element) => ({
        name: String($(element).attr('name')).trim().toLowerCase(),
        content: String($(element).attr('content') ?? ''),
      }));
    const xRobotsHeader = page.headers?.['x-robots-tag'] ?? page.headers?.['X-Robots-Tag'] ?? null;
    const blockingMeta = metaDirectives.filter((directive) => hasNoindexDirective(directive.content));
    const blockingHeader = xRobotsNoindex(xRobotsHeader);
    const noindex = blockingMeta.length > 0 || blockingHeader;
    const canonical = resolveCanonical($, page.url);
    if (noindex) {
      findings.push(makeFinding(id, page.url, 'noindex-directive', 'An applicable robots directive contains noindex or none.', 'error', {
        pageUrl: page.url,
        metaDirectives: blockingMeta,
        xRobotsTag: blockingHeader ? xRobotsHeader : null,
      }));
    }
    for (const anomaly of canonical.anomalies) {
      findings.push(makeFinding(id, page.url, anomaly, `Canonical URL warning: ${anomaly.replaceAll('-', ' ')}.`, 'warning', {
        pageUrl: page.url,
        canonicals: canonical.canonicals,
      }));
    }
    if (!noindex) passingCount += 1;
    return {
      pageUrl: page.url,
      passed: !noindex,
      indexability: noindex ? 'noindex' : 'no-blocking-directive-found',
      metaDirectives,
      xRobotsTag: xRobotsHeader,
      canonical: canonical.canonicals,
      canonicalAnomalies: canonical.anomalies,
    };
  });

  const metric = pageMetricBase(
    id,
    passingCount,
    evidence.length - passingCount,
    unknownCount,
    evidence,
    findings,
    [
      'The scoring policy applies global robots directives and Googlebot-specific directives; other bot-specific directives are not treated as global.',
      'X-Robots-Tag scopes follow a "botname:" prefix until the next prefix. Repeated headers are joined by commas, so a global directive placed after another bot\'s directives in a joined value is ambiguous and may be missed.',
      'Canonical issues are warnings and do not change the score. A passing check does not establish that a search engine indexed the page.',
      'A noindex directive may be intentional and is not automatically a business problem.',
    ],
  );
  metric.policy = { applicableMetaNames: ['robots', 'googlebot'], applicableXRobotsTag: ['unqualified global directives', 'googlebot-specific directives'] };
  return metric;
}

// A simplified view of a JSON-LD @context. `vocab` means unqualified terms belong to Schema.org;
// `prefixes` are declared names that map to Schema.org (e.g. "schema"). Remote contexts are never
// fetched, so only the Schema.org context URLs and inline objects are understood.
const NO_SCHEMA_CONTEXT = Object.freeze({ vocab: false, prefixes: Object.freeze([]) });
const isSchemaUrl = (value) =>
  typeof value === 'string' && /^https?:\/\/schema\.org\/?(docs\/jsonldcontext\.json)?$/i.test(value.trim());

function applyContext(inherited, context) {
  if (Array.isArray(context)) return context.reduce(applyContext, inherited);
  if (isSchemaUrl(context)) return { ...inherited, vocab: true };
  if (!context || typeof context !== 'object') return inherited;

  let { vocab, prefixes } = inherited;
  if ('@vocab' in context) vocab = isSchemaUrl(context['@vocab']);
  for (const [name, value] of Object.entries(context)) {
    if (name.startsWith('@')) continue;
    // A prefix mapping alone never makes an unqualified term Schema.org; it only enables "name:Term".
    prefixes = isSchemaUrl(value) ? [...new Set([...prefixes, name])] : prefixes.filter((known) => known !== name);
  }
  return { vocab, prefixes };
}

function recognisedSchemaType(type, context) {
  if (typeof type !== 'string') return false;
  const schemaUrlType = type.match(/^https?:\/\/schema\.org\/([^/#]+)$/i)?.[1];
  if (schemaUrlType !== undefined) return RELEVANT_SCHEMA_TYPES.has(schemaUrlType);
  const prefixed = type.match(/^([^:/]+):([^:/]+)$/);
  if (prefixed) return context.prefixes.includes(prefixed[1]) && RELEVANT_SCHEMA_TYPES.has(prefixed[2]);
  return context.vocab && RELEVANT_SCHEMA_TYPES.has(type);
}

function collectJsonLdTypes(value, inheritedContext, discoveredTypes) {
  if (Array.isArray(value)) {
    for (const item of value) collectJsonLdTypes(item, inheritedContext, discoveredTypes);
    return;
  }
  if (!value || typeof value !== 'object') return;

  const context = value['@context'] === undefined ? inheritedContext : applyContext(inheritedContext, value['@context']);
  const types = Array.isArray(value['@type']) ? value['@type'] : value['@type'] === undefined ? [] : [value['@type']];
  for (const type of types) {
    if (typeof type !== 'string') continue;
    discoveredTypes.push({
      type,
      schemaOrgContext: context.vocab || context.prefixes.length > 0,
      recognised: recognisedSchemaType(type, context),
    });
  }
  if (value['@graph'] !== undefined) collectJsonLdTypes(value['@graph'], context, discoveredTypes);
}

function metricStructuredData(documents, unknownCount) {
  const id = SEO_METRIC_IDS.structuredData;
  let passingCount = 0;
  const findings = [];
  const evidence = documents.map(({ page, $ }) => {
    const scripts = $('script[type]').toArray().filter((element) =>
      String($(element).attr('type') ?? '').split(';')[0].trim().toLowerCase() === 'application/ld+json',
    );
    const malformedScripts = [];
    const discoveredTypes = [];
    scripts.forEach((element, index) => {
      const scriptText = $(element).text();
      try {
        collectJsonLdTypes(JSON.parse(scriptText), NO_SCHEMA_CONTEXT, discoveredTypes);
      } catch {
        malformedScripts.push(index + 1);
        findings.push(makeFinding(id, page.url, `malformed-jsonld-${index + 1}`, 'A JSON-LD script contains malformed JSON.', 'warning', {
          pageUrl: page.url,
          scriptIndex: index + 1,
        }));
      }
    });
    const recognisedTypes = [...new Set(discoveredTypes.filter((entry) => entry.recognised).map((entry) => entry.type))];
    const passed = recognisedTypes.length > 0;
    if (passed) {
      passingCount += 1;
    } else {
      findings.push(makeFinding(id, page.url, 'relevant-schema-missing', 'No valid JSON-LD entity with a recognised relevant Schema.org type was found.', 'error', {
        pageUrl: page.url,
        discoveredTypes,
      }));
    }
    return {
      pageUrl: page.url,
      passed,
      jsonLdScriptCount: scripts.length,
      malformedScripts,
      discoveredTypes,
      recognisedTypes,
    };
  });
  return pageMetricBase(
    id,
    passingCount,
    evidence.length - passingCount,
    unknownCount,
    evidence,
    findings,
    [
      `Recognised types: ${[...RELEVANT_SCHEMA_TYPES].join(', ')}.`,
      'This is limited JSON-LD readiness, not full Schema.org validation or rich-result eligibility.',
      'JSON-LD is parsed as data; scripts are never executed and remote contexts are never fetched.',
      'Types are recognised under a Schema.org context or @vocab, as explicit Schema.org URLs, or through a declared Schema.org prefix such as schema:Product. This is not a complete JSON-LD processor.',
    ],
  );
}

// Deterministic analysis only: this function does not fetch URLs or call an LLM.
export function analyzeSeo(crawlReport) {
  const documents = readPageDocuments(crawlReport);
  const unknownPageCount = getUnknownPageCount(crawlReport, documents.map(({ page }) => page));
  return [
    metricTitleAndDescription(documents, unknownPageCount),
    metricBrokenLinks(crawlReport),
    metricH1(documents, unknownPageCount),
    metricIndexability(documents, unknownPageCount),
    metricStructuredData(documents, unknownPageCount),
  ];
}
