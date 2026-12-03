import { describe, it, expect } from 'vitest';
import { calculateSeoScore } from '../src/services/scoring.service.js';
import { SEO_METRIC_IDS } from '../src/services/seo.service.js';

const ids = Object.values(SEO_METRIC_IDS);
const makeMetrics = (scores, statuses = {}) => ids.map((id, index) => ({
  id,
  name: id,
  score: scores[index],
  status: statuses[id] ?? (scores[index] === null ? 'unavailable' : 'pass'),
}));
const crawl = (extra = {}) => ({
  status: 'completed',
  failure: null,
  terminationReason: 'queue-exhausted',
  pages: [{ url: 'https://site.test/', status: 200, contentType: 'text/html', body: '<html></html>' }],
  links: [],
  counts: { analysedPages: 1, discoveredDestinations: 1, discoveredInternalLinks: 0, httpRequests: 2 },
  ...extra,
});

describe('calculateSeoScore', () => {
  it('calculates weighted contributions and the overall score from the fixed weights', () => {
    const metrics = makeMetrics([80, 50, 100, 75, 0]);
    const result = calculateSeoScore(metrics, crawl());

    expect(result).toMatchObject({
      score: 65,
      status: 'final',
      provisional: false,
      availableOriginalWeight: 100,
      totalOriginalWeight: 100,
      contributions: [
        { id: ids[0], weight: 25, weightedContribution: 20 },
        { id: ids[1], weight: 30, weightedContribution: 15 },
        { id: ids[2], weight: 15, weightedContribution: 15 },
        { id: ids[3], weight: 20, weightedContribution: 15 },
        { id: ids[4], weight: 10, weightedContribution: 0 },
      ],
      excludedMetrics: [],
    });
  });

  it('renormalises over available original weights and labels the result provisional', () => {
    const metrics = makeMetrics([80, 50, 100, null, 0]);
    const result = calculateSeoScore(metrics, crawl());

    // (80*25 + 50*30 + 100*15 + 0*10) / (25+30+15+10) = 62.5
    expect(result).toMatchObject({
      score: 62.5,
      status: 'provisional',
      provisional: true,
      availableOriginalWeight: 80,
      excludedMetrics: [{ id: ids[3], weight: 20, reason: 'metric-unavailable' }],
    });
  });

  it('rounds only the final displayed score to two decimal places', () => {
    const metrics = makeMetrics([80.12345, 50, 100, 75, 0]);
    const result = calculateSeoScore(metrics, crawl());

    expect(result.score).toBe(65.03);
    expect(result.contributions[0].weightedContribution).toBe(80.12345 * 25 / 100);
  });

  it('marks a complete set provisional when the crawl or an individual metric is partial', () => {
    const metrics = makeMetrics([80, 50, 100, 75, 0], { [ids[1]]: 'partial' });
    expect(calculateSeoScore(metrics, crawl()).status).toBe('provisional');
    expect(calculateSeoScore(makeMetrics([80, 50, 100, 75, 0]), crawl({ status: 'partial' }))).toMatchObject({
      status: 'provisional',
      provisional: true,
    });
  });

  it.each([NaN, Infinity, -1, 100.01, '90'])('excludes invalid metric score %j instead of producing an invalid overall score', (invalidScore) => {
    const metrics = makeMetrics([80, 50, 100, 75, 0]);
    metrics[0].score = invalidScore;
    const result = calculateSeoScore(metrics, crawl());

    expect(result.score).toBe(60); // remaining: (1500 + 1500 + 1500 + 0) / 75
    expect(result.availableOriginalWeight).toBe(75);
    expect(result.excludedMetrics[0]).toMatchObject({ id: ids[0], reason: 'invalid-metric-score' });
    expect(Number.isFinite(result.score)).toBe(true);
  });

  it('excludes metrics with invalid statuses and reports missing metrics', () => {
    const metrics = makeMetrics([80, 50, 100, 75, 0], { [ids[2]]: 'unknown' });
    metrics.pop();
    const result = calculateSeoScore(metrics, crawl());

    expect(result.excludedMetrics).toEqual([
      { id: ids[2], name: ids[2], weight: 15, reason: 'invalid-metric-status' },
      { id: ids[4], name: ids[4], weight: 10, reason: 'metric-missing' },
    ]);
    expect(result.availableOriginalWeight).toBe(75);
    expect(result.provisional).toBe(true);
  });

  it('returns a null score after an initial crawl failure or when there are no eligible HTML pages', () => {
    const metrics = makeMetrics([80, 50, 100, 75, 0]);
    expect(calculateSeoScore(metrics, crawl({ status: 'failed', failure: { code: 'DNS_LOOKUP_FAILED' } }))).toMatchObject({
      score: null,
      status: 'unavailable',
      provisional: false,
      availableOriginalWeight: 0,
    });
    expect(calculateSeoScore(metrics, crawl({ pages: [] }))).toMatchObject({
      score: null,
      status: 'unavailable',
      excludedMetrics: expect.arrayContaining([expect.objectContaining({ reason: 'no-eligible-html-pages' })]),
    });
  });

  it('keeps crawl coverage separate from the SEO score', () => {
    const metrics = makeMetrics([80, 50, 100, 75, 0]);
    const result = calculateSeoScore(metrics, crawl({
      counts: { analysedPages: 2, discoveredDestinations: 8, discoveredInternalLinks: 7, httpRequests: 10 },
    }));

    expect(result.score).toBe(65);
    expect(result.crawlCoverage).toEqual({
      status: 'completed',
      terminationReason: 'queue-exhausted',
      analysedPages: 2,
      trackedDestinations: 8,
      discoveredInternalLinks: 7,
      verifiedInternalLinks: 0,
      unknownInternalLinks: 0,
      uncheckedInternalLinks: 0,
      httpRequests: 10,
    });
  });
});
