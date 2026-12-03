import { describe, it, expect } from 'vitest';
import { analyzeSeo, SEO_METRIC_IDS } from '../src/services/seo.service.js';

const ROOT = 'https://site.test/';
const page = (url, body, extra = {}) => ({
  url,
  requestedUrl: url,
  status: 200,
  contentType: 'text/html',
  headers: { 'content-type': 'text/html' },
  body,
  ...extra,
});
const report = (pages = [], links = [], extra = {}) => ({
  status: 'completed',
  failure: null,
  pages,
  links,
  counts: { analysedPages: pages.length, discoveredDestinations: links.length, httpRequests: 1 },
  ...extra,
});
const metric = (crawl, id) => analyzeSeo(crawl).find((entry) => entry.id === id);
const goodTitle = 'A'.repeat(30);
const goodDescription = 'D'.repeat(70);
const metadataHtml = (title = goodTitle, description = goodDescription) =>
  `<title>${title}</title><meta name="description" content="${description}"><h1>Heading</h1>`;

describe('analyzeSeo - common metric shape', () => {
  it('returns five deterministic metrics with stable IDs, weights and evidence', () => {
    const result = analyzeSeo(report([page(ROOT, metadataHtml())]));

    expect(result.map(({ id }) => id)).toEqual([
      SEO_METRIC_IDS.metadata,
      SEO_METRIC_IDS.brokenLinks,
      SEO_METRIC_IDS.h1,
      SEO_METRIC_IDS.indexability,
      SEO_METRIC_IDS.structuredData,
    ]);
    expect(result.map(({ weight }) => weight)).toEqual([25, 30, 15, 20, 10]);
    for (const entry of result) {
      expect(entry).toMatchObject({
        name: expect.any(String),
        status: expect.stringMatching(/^(pass|fail|partial|unavailable)$/),
        evaluatedItems: expect.any(Number),
        passingCount: expect.any(Number),
        failingCount: expect.any(Number),
        unknownCount: expect.any(Number),
        uncheckedCount: expect.any(Number),
        evidence: expect.any(Array),
        findings: expect.any(Array),
        limitations: expect.any(Array),
      });
    }
    expect(metric(report([page(ROOT, metadataHtml())]), SEO_METRIC_IDS.metadata).findings[0]?.id).toBeUndefined();
  });

  it('reports page metrics unavailable when no eligible HTML pages exist', () => {
    const result = analyzeSeo(report([
      page(ROOT, '   '),
      page('https://site.test/no-content', '<html></html>', { status: 204 }),
      page('https://site.test/image', '<html></html>', { contentType: 'image/png' }),
    ]));

    for (const entry of [result[0], result[2], result[3], result[4]]) {
      expect(entry).toMatchObject({ score: null, status: 'unavailable', evaluatedItems: 0 });
    }
  });
});

describe('title and description metric', () => {
  it('accepts inclusive boundary lengths after trimming', () => {
    const html = `<title>  ${'T'.repeat(60)}  </title><meta name="DESCRIPTION" content="  ${'D'.repeat(160)}  ">`;
    const result = metric(report([page(ROOT, html)]), SEO_METRIC_IDS.metadata);

    expect(result).toMatchObject({ score: 100, status: 'pass', passingCount: 1, failingCount: 0 });
    expect(result.evidence[0].title).toMatchObject({ text: 'T'.repeat(60), length: 60, lengthValid: true, present: true });
    expect(result.evidence[0].description).toMatchObject({ text: 'D'.repeat(160), length: 160, lengthValid: true, present: true });
  });

  it('accepts the lower inclusive boundary lengths', () => {
    const result = metric(report([page(ROOT, metadataHtml('T'.repeat(30), 'D'.repeat(70)))]), SEO_METRIC_IDS.metadata);
    expect(result).toMatchObject({ score: 100, status: 'pass', passingCount: 1, failingCount: 0 });
    expect(result.evidence[0].title.length).toBe(30);
    expect(result.evidence[0].description.length).toBe(70);
  });

  it.each([
    [29, 70],
    [61, 70],
    [30, 69],
    [30, 161],
  ])('fails lengths outside the inclusive bounds (title %i, description %i)', (titleLength, descriptionLength) => {
    const result = metric(report([page(ROOT, metadataHtml('T'.repeat(titleLength), 'D'.repeat(descriptionLength)))]), SEO_METRIC_IDS.metadata);
    expect(result).toMatchObject({ score: 0, status: 'fail', failingCount: 1 });
    expect(result.findings[0]).toMatchObject({ code: 'metadata-incomplete', pageUrl: ROOT });
  });

  it('counts Unicode code points consistently rather than UTF-16 code units', () => {
    const title = `${'T'.repeat(29)}😀`;
    const result = metric(report([page(ROOT, metadataHtml(title))]), SEO_METRIC_IDS.metadata);

    expect(title.length).toBe(31);
    expect(Array.from(title).length).toBe(30);
    expect(result.evidence[0].title).toMatchObject({ length: 30, lengthValid: true });
    expect(result.status).toBe('pass');
  });

  it('fails missing and whitespace-only metadata and reports presence separately from text', () => {
    const result = metric(report([
      page(ROOT, '<h1>Heading</h1>'),
      page('https://site.test/empty', '<title>  </title><meta name="description" content=" \n ">'),
    ]), SEO_METRIC_IDS.metadata);

    expect(result).toMatchObject({ evaluatedItems: 2, passingCount: 0, failingCount: 2, score: 0, status: 'fail' });
    expect(result.evidence[0].title).toMatchObject({ present: false, hasText: false, length: 0 });
    expect(result.evidence[1].title).toMatchObject({ present: true, hasText: false, length: 0 });
    expect(result.evidence[1].description).toMatchObject({ present: true, hasText: false, length: 0 });
  });

  it('warns about duplicate title and description tags without changing the mandatory result', () => {
    const html = `<title>${goodTitle}</title><title>ignored second title</title>
      <meta name="description" content="${goodDescription}"><meta NAME="DESCRIPTION" content="duplicate">`;
    const result = metric(report([page(ROOT, html)]), SEO_METRIC_IDS.metadata);

    expect(result).toMatchObject({ score: 100, status: 'pass', passingCount: 1, failingCount: 0 });
    expect(result.findings.map(({ code }) => code)).toEqual(['duplicate-title', 'duplicate-description']);
    expect(result.findings[0].id).toBe(`metadata:${encodeURIComponent(ROOT)}:duplicate-title`);
    expect(result.evidence[0].title.tagCount).toBe(2);
    expect(result.evidence[0].description.tagCount).toBe(2);
  });

  it('ignores SVG titles in the body and metadata outside the document head', () => {
    const html = `<html><head></head><body>
      <svg><title>Decorative icon title that looks like page metadata</title></svg>
      <meta name="description" content="${goodDescription}">
      <link rel="canonical" href="https://site.test/body-canonical">
    </body></html>`;
    const crawl = report([page(ROOT, html)]);
    const metadata = metric(crawl, SEO_METRIC_IDS.metadata);

    expect(metadata.evidence[0].title).toMatchObject({ present: false, tagCount: 0 });
    expect(metadata.evidence[0].description).toMatchObject({ present: false, tagCount: 0 });
    expect(metric(crawl, SEO_METRIC_IDS.indexability).evidence[0].canonicalAnomalies).toEqual(['canonical-missing']);

    const withRealTitle = metric(report([page(ROOT, `<html><head><title>${goodTitle}</title></head><body><svg><title>Icon</title></svg></body></html>`)]), SEO_METRIC_IDS.metadata);
    expect(withRealTitle.evidence[0].title).toMatchObject({ text: goodTitle, tagCount: 1 });
  });

  it('marks measurements partial when additional eligible pages were not analysed', () => {
    const result = metric(report(
      [page(ROOT, metadataHtml())],
      [{ url: 'https://site.test/deeper', sourcePages: [ROOT], analysis: 'depth-limit' }],
    ), SEO_METRIC_IDS.metadata);

    expect(result).toMatchObject({ score: 100, status: 'partial', evaluatedItems: 1, passingCount: 1, unknownCount: 1 });
  });

  it('scores passing pages over evaluated pages only; unknown pages affect coverage, not the score', () => {
    const goodPages = Array.from({ length: 20 }, (_, index) =>
      page(`https://site.test/p${index}`, index < 18 ? metadataHtml() : '<h1>No metadata</h1>'));
    const unanalysed = Array.from({ length: 77 }, (_, index) => ({
      url: `https://site.test/deep${index}`, sourcePages: [ROOT], analysis: 'page-limit',
    }));
    const result = metric(report(goodPages, unanalysed), SEO_METRIC_IDS.metadata);

    expect(result).toMatchObject({ score: 90, status: 'fail', evaluatedItems: 20, passingCount: 18, unknownCount: 77 });
  });
});

describe('broken internal links metric', () => {
  it('excludes the seed without a source, but includes it when a page links back to it', () => {
    const crawl = report([], [
      { url: ROOT, isStart: true, outcome: 'response', status: 200, sourcePages: [] },
      { url: 'https://site.test/a', outcome: 'response', status: 200, sourcePages: [ROOT] },
    ]);
    const result = metric(crawl, SEO_METRIC_IDS.brokenLinks);
    expect(result).toMatchObject({ evaluatedItems: 1, passingCount: 1, score: 100, status: 'pass' });
    expect(result.evidence.map(({ url }) => url)).toEqual(['https://site.test/a']);

    crawl.links[0].sourcePages = ['https://site.test/a'];
    const linkedSeed = metric(crawl, SEO_METRIC_IDS.brokenLinks);
    expect(linkedSeed).toMatchObject({ evaluatedItems: 2, passingCount: 2, score: 100 });
    expect(linkedSeed.evidence[0].sourcePages).toEqual(['https://site.test/a']);
  });

  it('counts each destination once and retains all distinct source pages', () => {
    const destination = 'https://site.test/gone';
    const result = metric(report([], [
      { url: destination, outcome: 'response', status: 404, responseUrl: destination, sourcePages: [ROOT] },
      { url: destination, outcome: 'response', status: 404, responseUrl: destination, sourcePages: ['https://site.test/a', ROOT] },
    ]), SEO_METRIC_IDS.brokenLinks);

    expect(result).toMatchObject({ evaluatedItems: 1, failingCount: 1, score: 0, status: 'fail' });
    expect(result.evidence[0].sourcePages).toEqual([ROOT, 'https://site.test/a']);
    expect(result.findings[0]).toMatchObject({ status: 404, failureClassification: 'confirmed-missing' });
  });

  it('scores only verified statuses and separates missing, restricted, rate-limited and server errors', () => {
    const links = [
      { url: 'https://site.test/ok', outcome: 'response', status: 204, sourcePages: [ROOT] },
      { url: 'https://site.test/gone', outcome: 'response', status: 410, sourcePages: [ROOT] },
      { url: 'https://site.test/private', outcome: 'response', status: 403, sourcePages: [ROOT] },
      { url: 'https://site.test/slow', outcome: 'response', status: 429, sourcePages: [ROOT] },
      { url: 'https://site.test/error', outcome: 'response', status: 503, sourcePages: [ROOT] },
      { url: 'https://site.test/timeout', outcome: 'unverified', status: null, failureCode: 'TIMEOUT', sourcePages: [ROOT] },
      { url: 'https://site.test/blocked', outcome: 'blocked', checked: false, status: null, sourcePages: [ROOT] },
      { url: 'https://site.test/unchecked', outcome: 'skipped', checked: false, status: null, sourcePages: [ROOT] },
    ];
    const result = metric(report([], links), SEO_METRIC_IDS.brokenLinks);

    expect(result).toMatchObject({
      score: 20,
      status: 'fail',
      evaluatedItems: 8,
      passingCount: 1,
      failingCount: 4,
      unknownCount: 2,
      uncheckedCount: 1,
      verifiedCount: 5,
    });
    expect(result.evidence.map(({ failureClassification }) => failureClassification).filter(Boolean)).toEqual([
      'confirmed-missing', 'access-restricted', 'rate-limited', 'server-error',
    ]);
  });

  it('returns null when no verifiable links exist and partial when crawl coverage is incomplete', () => {
    const onlyUnknown = metric(report([], [
      { url: 'https://site.test/timeout', outcome: 'unverified', status: null, sourcePages: [ROOT] },
    ]), SEO_METRIC_IDS.brokenLinks);
    expect(onlyUnknown).toMatchObject({ score: null, status: 'partial', unknownCount: 1 });

    expect(metric(report(), SEO_METRIC_IDS.brokenLinks)).toMatchObject({ score: null, status: 'unavailable' });

    const partial = metric(report([], [], { status: 'partial', terminationReason: 'page-limit' }), SEO_METRIC_IDS.brokenLinks);
    expect(partial).toMatchObject({ score: null, status: 'partial', evaluatedItems: 0 });
    expect(partial.findings[0]).toMatchObject({ code: 'incomplete-crawl-coverage' });
  });
});

describe('H1 quality metric', () => {
  it('passes exactly one non-empty H1 and reports missing, empty and multiple cases', () => {
    const result = metric(report([
      page(ROOT, '<h1> Main heading </h1>'),
      page('https://site.test/missing', '<p>No heading</p>'),
      page('https://site.test/empty', '<h1> \n </h1>'),
      page('https://site.test/multiple', '<h1>One</h1><h1>Two</h1>'),
    ]), SEO_METRIC_IDS.h1);

    expect(result).toMatchObject({ evaluatedItems: 4, passingCount: 1, failingCount: 3, score: 25, status: 'fail' });
    expect(result.findings.map(({ code }) => code)).toEqual(['h1-missing', 'h1-empty', 'h1-multiple']);
    expect(result.limitations[0]).toContain('not a universal search-ranking rule');
  });
});

describe('indexability metric', () => {
  it('detects global and Googlebot-specific noindex/none directives, but ignores unrelated bots and substrings', () => {
    const result = metric(report([
      page(ROOT, '<meta name="robots" content="INDEX, NOINDEX">'),
      page('https://site.test/googlebot', '<meta name="GoogleBot" content="none">'),
      page('https://site.test/bing', '<meta name="bingbot" content="noindex">'),
      page('https://site.test/word', '<meta name="robots" content="notnoindex, noindexable">'),
    ]), SEO_METRIC_IDS.indexability);

    expect(result).toMatchObject({ evaluatedItems: 4, passingCount: 2, failingCount: 2, score: 50, status: 'fail' });
    expect(result.evidence.map(({ passed }) => passed)).toEqual([false, false, true, true]);
    expect(result.findings.filter(({ code }) => code === 'noindex-directive')).toHaveLength(2);
    expect(result.limitations[0]).toContain('Googlebot-specific');
  });

  it('reads global and Googlebot-specific X-Robots-Tag directives without substring matching', () => {
    const result = metric(report([
      page(ROOT, '', { body: '<html><body></body></html>', headers: { 'x-robots-tag': 'Googlebot: noindex, nofollow' } }),
      page('https://site.test/bing', '<html/>', { headers: { 'x-robots-tag': 'bingbot: noindex' } }),
      page('https://site.test/global', '<html/>', { headers: { 'x-robots-tag': 'noindex, nofollow' } }),
      page('https://site.test/substring', '<html/>', { headers: { 'x-robots-tag': 'x-noindex, noindexable' } }),
    ]), SEO_METRIC_IDS.indexability);

    expect(result.evidence.map(({ passed }) => passed)).toEqual([false, true, false, true]);
    expect(result.findings.filter(({ code }) => code === 'noindex-directive')).toHaveLength(2);
  });

  it('does not treat another bot\'s comma-separated directives as global', () => {
    const noindexFor = (header) => metric(report([page(ROOT, '<html/>', { headers: { 'x-robots-tag': header } })]), SEO_METRIC_IDS.indexability)
      .evidence[0].passed;

    expect(noindexFor('bingbot: noindex, nofollow')).toBe(true);
    expect(noindexFor('bingbot: nofollow, noindex')).toBe(true);
    expect(noindexFor('bingbot: noindex, googlebot: nofollow')).toBe(true);
    expect(noindexFor('bingbot: nofollow, googlebot: noindex')).toBe(false);
    expect(noindexFor('nofollow, bingbot: noindex')).toBe(true);
    expect(noindexFor('noindex, bingbot: nofollow')).toBe(false);
    expect(noindexFor('googlebot: nofollow, noindex')).toBe(false);
    expect(noindexFor('unavailable_after: Wed, 25 Jun 2036 15:00:00 PST')).toBe(true);
  });

  it('resolves canonical URLs against the first usable HTML base and treats canonical anomalies as warnings', () => {
    const result = metric(report([
      page(ROOT, '<base href="/canonical/"><link rel="canonical" href="page">'),
      page('https://site.test/missing', '<html/>'),
      page('https://site.test/malformed', '<link rel="canonical" href="javascript:alert(1)">'),
      page('https://site.test/duplicates', '<link rel="canonical" href="/duplicates"><link rel="canonical" href="/other">'),
    ]), SEO_METRIC_IDS.indexability);

    expect(result).toMatchObject({ score: 100, status: 'pass', passingCount: 4, failingCount: 0 });
    expect(result.evidence[0].canonical[0].url).toBe('https://site.test/canonical/page');
    expect(result.evidence[0].canonicalAnomalies).toEqual(['canonical-non-self-referencing']);
    expect(result.evidence[1].canonicalAnomalies).toEqual(['canonical-missing']);
    expect(result.evidence[2].canonicalAnomalies).toEqual(['canonical-malformed']);
    expect(result.evidence[3].canonicalAnomalies).toEqual(['canonical-duplicate', 'canonical-non-self-referencing']);
    expect(result.findings.every(({ severity }) => severity === 'warning')).toBe(true);
  });
});

describe('structured data metric', () => {
  it('accepts a relevant Schema.org JSON-LD entity and reports discovered types', () => {
    const jsonLd = '<script type="application/ld+json">{"@context":"https://schema.org","@type":"Product"}</script>';
    const result = metric(report([page(ROOT, jsonLd)]), SEO_METRIC_IDS.structuredData);

    expect(result).toMatchObject({ score: 100, status: 'pass', passingCount: 1, failingCount: 0 });
    expect(result.evidence[0].discoveredTypes).toEqual([
      { type: 'Product', schemaOrgContext: true, recognised: true },
    ]);
  });

  it('supports JSON-LD arrays, inherited @graph context and array @type values', () => {
    const jsonLd = `<script type="application/ld+json">${JSON.stringify([
      { '@context': 'https://schema.org', '@graph': [{ '@type': ['Thing', 'SoftwareApplication'] }] },
      { '@context': 'https://schema.org', '@type': 'https://schema.org/Article' },
    ])}</script>`;
    const result = metric(report([page(ROOT, jsonLd)]), SEO_METRIC_IDS.structuredData);

    expect(result).toMatchObject({ score: 100, status: 'pass' });
    expect(result.evidence[0].recognisedTypes).toEqual(['SoftwareApplication', 'https://schema.org/Article']);
  });

  it('does not recognise custom JSON types without Schema.org context', () => {
    const jsonLd = '<script type="application/ld+json">{"@context":"https://custom.example/context","@type":"Product"}</script>';
    const result = metric(report([page(ROOT, jsonLd)]), SEO_METRIC_IDS.structuredData);

    expect(result).toMatchObject({ score: 0, status: 'fail', failingCount: 1 });
    expect(result.evidence[0].discoveredTypes[0]).toMatchObject({ type: 'Product', schemaOrgContext: false, recognised: false });
    expect(result.findings[0].code).toBe('relevant-schema-missing');
  });

  it('reports malformed JSON-LD safely and supports a Schema.org @vocab context', () => {
    const html = `<script type="application/ld+json">{bad json</script>
      <script type="application/ld+json">{"@context":{"@vocab":"https://schema.org/"},"@type":"Service"}</script>`;
    const result = metric(report([page(ROOT, html)]), SEO_METRIC_IDS.structuredData);

    expect(result).toMatchObject({ score: 100, status: 'pass' });
    expect(result.evidence[0].malformedScripts).toEqual([1]);
    expect(result.findings).toEqual([expect.objectContaining({ code: 'malformed-jsonld-1', severity: 'warning' })]);
  });

  it('recognises Schema.org types by context, explicit URL or declared prefix, but not by a prefix mapping alone', () => {
    const recognisedFor = (jsonLd) => metric(
      report([page(ROOT, `<script type="application/ld+json">${JSON.stringify(jsonLd)}</script>`)]),
      SEO_METRIC_IDS.structuredData,
    ).evidence[0].recognisedTypes;

    expect(recognisedFor({ '@context': 'http://schema.org/', '@type': 'Product' })).toEqual(['Product']);
    expect(recognisedFor({ '@context': ['https://schema.org', { '@language': 'en' }], '@type': 'Service' })).toEqual(['Service']);
    expect(recognisedFor({ '@type': 'https://schema.org/Organization' })).toEqual(['https://schema.org/Organization']);
    expect(recognisedFor({ '@context': { schema: 'https://schema.org/' }, '@type': 'schema:Product' })).toEqual(['schema:Product']);
    expect(recognisedFor({ '@context': { schema: 'https://schema.org/' }, '@type': 'Product' })).toEqual([]);
    expect(recognisedFor({ '@context': { s: 'https://schema.org/' }, '@type': 'schema:Product' })).toEqual([]);
    expect(recognisedFor({ '@context': { '@vocab': 'https://example.com/ns#' }, '@type': 'Product' })).toEqual([]);
    expect(recognisedFor({ '@context': 'https://schema.org', '@graph': [{ '@context': { '@vocab': 'https://example.com/ns#' }, '@type': 'Product' }] })).toEqual([]);
    expect(recognisedFor({ '@type': 'Product' })).toEqual([]);
  });

  it('documents the limited readiness scope and reports missing relevant entities', () => {
    const result = metric(report([page(ROOT, '<script type="application/ld+json">{"custom":"data"}</script>')]), SEO_METRIC_IDS.structuredData);

    expect(result.findings[0]).toMatchObject({ code: 'relevant-schema-missing', pageUrl: ROOT });
    expect(result.limitations.join(' ')).toContain('not full Schema.org validation');
    expect(result.limitations.join(' ')).toContain('never executed');
  });
});
