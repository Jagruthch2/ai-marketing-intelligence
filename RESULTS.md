# Audit Results: plausible.io

All numbers below come from one real audit, saved unmodified as [results/plausible-final-audit.json](results/plausible-final-audit.json) (the response body of `POST /api/audit` for `https://plausible.io/`). Nothing here is mocked. Counts and percentages were checked against that file.

**Read this first:** the crawl was **partial**, so the score is **provisional** and describes the 20 pages that were analysed, not the whole website.

## 1. Website audited

| | |
|---|---|
| Requested and audited URL | https://plausible.io/ (no redirect to another host) |
| Why this site | Plausible Analytics is a real SaaS analytics product relevant to marketing teams. Its product, comparison, documentation and blog pages make it suitable for a bounded technical SEO audit. Its pages also carry titles, descriptions, H1s and JSON-LD in the served HTML, and the crawl was not blocked by `robots.txt`. |
| Crawl result | `partial`, termination reason `request-budget` |
| Crawl duration | 40.7 s (40,736 ms, crawl only; the Gemini request is not included) |
| Pages analysed | 20 (1 at depth 0, 19 at depth 1), all HTTP 200 |
| HTTP requests | 100 (the budget), of which 1 was `robots.txt` |
| Internal destinations discovered | 255 |

The 20-page limit was reached at depth 1, and the 100-request budget ran out before all discovered links were checked.

## 2. Overall score

**69 / 100, provisional.** All five metrics could be scored, so no weight was excluded (100 of 100 weight points used). It is provisional because the crawl was partial.

| Metric | Weight | Score | Weighted contribution |
|--------|-------:|------:|----------------------:|
| Title and meta description | 25 | 10 | 2.5 |
| Broken internal links | 30 | 100 | 30.0 |
| H1 heading quality | 15 | 100 | 15.0 |
| Indexability signals | 20 | 100 | 20.0 |
| Structured data readiness | 10 | 15 | 1.5 |
| **Total** | **100** | | **69.0** |

Calculation: overall = Σ(score × weight) ÷ Σ(weights) = (10×25 + 100×30 + 100×15 + 100×20 + 15×10) ÷ 100 = (250 + 3000 + 1500 + 2000 + 150) ÷ 100 = 6900 ÷ 100 = 69. Equivalently, the weighted contributions sum to 2.5 + 30 + 15 + 20 + 1.5 = 69.

**How much to trust the 69.** The 30 points from broken links rest on 97 verified destinations out of 255 (see section 4). The other four metrics rest on 20 pages; 77 further HTML pages were seen but not analysed. A different crawl budget could move the score either way.

## 3. Counts per metric

| Metric | Evaluated | Passing | Failing | Unknown | Unchecked |
|--------|----------:|--------:|--------:|--------:|----------:|
| Title and meta description | 20 | 2 | 18 | 77 | 0 |
| Broken internal links | 255 | 97 | 0 | 1 | 157 |
| H1 heading quality | 20 | 20 | 0 | 77 | 0 |
| Indexability signals | 20 | 20 | 0 | 77 | 0 |
| Structured data readiness | 20 | 3 | 17 | 77 | 0 |

- For page metrics, **evaluated** is analysed pages. **Unknown (77)** is HTML pages that returned HTTP 200 but were not analysed because of the 20-page limit (warning `PAGE_LIMIT_REACHED`). Unknown pages are not counted as failures and are outside the score. Scores: 2 ÷ 20 × 100 = 10 and 3 ÷ 20 × 100 = 15.
- For broken links, **evaluated** is all discovered internal destinations (255).

## 4. Link verification coverage

| Destinations | Count | Share of 255 |
|--------------|------:|-------------:|
| Verified (final HTTP 200) | 97 | 38.0% |
| Never requested (`REQUEST_BUDGET_EXHAUSTED`) | 157 | 61.6% |
| Inconclusive | 1 | 0.4% |

(97 + 157 + 1 = 255.) The 97 verified destinations are all HTML pages, which equals the 20 analysed pages plus the 77 checked-but-not-analysed pages. The one inconclusive destination, `https://plausible.io/status`, answered 301 and redirects to another host, so it was recorded as out of scope; it is linked from all 20 analysed pages.

**No broken link was found among the 97 verified destinations.** That is not evidence that the whole site has no broken links: 61.6% of the discovered destinations were never checked.

## 5. Page-level findings

All 20 analysed pages have both a title and a meta description. The 18 metadata failures are all about **length**, not missing tags. (The finding code is named `metadata-incomplete`, which covers length failures too.)

- Titles outside 30–60 characters: **17 of 20**, all too long (range 40 to 100 characters across all pages; the 17 failures are 62 to 100).
- Descriptions outside 70–160 characters: **10 of 20**, all too long (range 126 to 223).
- Both fail on 9 pages, only the title on 8, only the description on 1. Only `/blog` and `/tools` pass.

| Page | Title length | Description length |
|------|-------------:|-------------------:|
| https://plausible.io/ | 75 (too long) | 151 (ok) |
| https://plausible.io/simple-web-analytics | 79 (too long) | 169 (too long) |
| https://plausible.io/privacy-focused-web-analytics | 100 (too long) | 165 (too long) |
| https://plausible.io/for-ecommerce | 88 (too long) | 201 (too long) |
| https://plausible.io/for-public-sector | 71 (too long) | 222 (too long) |
| https://plausible.io/docs | 50 (ok) | 162 (too long) |
| https://plausible.io/blog | 40 (ok) | 126 (ok) |

The home page title is "Plausible Analytics | Simple, privacy-friendly Google Analytics alternative".

**Other metrics**

- **H1:** all 20 pages have exactly one non-empty H1.
- **Indexability:** no applicable `noindex` directive on any of the 20 pages. One warning, which does not affect the score: `/docs` declares the canonical `https://plausible.io/docs/` (trailing slash), which differs from the page URL. This only shows that no blocking directive was found; it does not show that the pages are indexed.
- **Structured data:** 3 pages pass (the home page with `WebSite` and `Organization`, `/docs` with `BreadcrumbList`, `/blog` with `WebPage`). The other 17 pages **do contain JSON-LD** (`BlogPosting`; one also has `FAQPage`). Those are valid Schema.org types that are outside this tool's recognised list (`Organization`, `WebSite`, `WebPage`, `Product`, `SoftwareApplication`, `Service`, `Article`, `BreadcrumbList`), so they are reported as "no recognised relevant type". That is a limit of the tool's rule. It does not mean the markup is invalid or absent, and the 15 for this metric should be read with that in mind.

## 6. Gemini recommendations (AI-generated, not deterministic)

Status `generated`, 2 recommendations, 0 validation issues. Each title and each block-quoted explanation below is a verbatim quotation of Gemini's output. The "Steps" and "Expected benefit" lines are my summaries of the returned fields, not quotations. Both recommendations cite real finding IDs that were sent to the model, and the scores above were computed before Gemini was called.

**1. Fix page title and meta description lengths across affected pages** (priority high, effort medium)
> The audit identified 18 failing pages out of 20 evaluated pages where title and description lengths do not meet requirements. For example, pages like https://plausible.io/, https://plausible.io/simple-web-analytics, and https://plausible.io/lightweight-web-analytics have incomplete metadata lengths. Adjusting these elements helps ensure proper display in search results.

Steps (summary): review titles and descriptions on affected URLs such as the home page and `/simple-web-analytics`; shorten or expand them to fit the recommended limits; re-test to verify the `metadata-incomplete` findings are resolved. Expected benefit (summary): titles and descriptions display fully and correctly in search results. Cited: 3 `metadata-incomplete` findings.

**2. Add recognised relevant Schema.org structured data types** (priority medium, effort medium)
> Structured data readiness failed across 17 evaluated pages out of 20 because the discovered JSON-LD entities contained unrecognized types like BlogPosting (e.g., on https://plausible.io/simple-web-analytics, https://plausible.io/lightweight-web-analytics, and https://plausible.io/privacy-focused-web-analytics). Implementing valid and recognized schema types will improve semantic clarity for search engines.

Steps (summary): update the JSON-LD blocks on pages such as `/simple-web-analytics`; replace or supplement unrecognized types with recognised relevant types; validate the updated JSON-LD with testing tools. Expected benefit (summary): better search-engine understanding of page content. Cited: 3 `relevant-schema-missing` findings.

**Assessment of the AI output**

- Recommendation 1 matches the deterministic evidence (18 of 20 pages, real URLs). Its wording "incomplete metadata lengths" repeats the finding-code name; no page was missing a tag. Its expected benefit is overstated: meeting the length ranges does not guarantee that a search engine will display a title or description in full, because engines may truncate by display width or rewrite snippets.
- Recommendation 2's counts and URLs are correct, but its advice to "replace" unrecognised types is too strong. `BlogPosting` is a valid Schema.org type that this tool simply does not count, so a person should decide whether any change is worthwhile.
- Gemini did not recommend anything about the unchecked links or the partial crawl, even though they are the main limit of this audit. The warnings and limitations lists cover that.

## 7. Business implications

- **Titles and descriptions are the clear, actionable issue.** Most pages exceed the length guideline. Search engines may truncate or rewrite long titles and descriptions, which can weaken how the pages appear in results. The 30–60 and 70–160 character ranges are common guidelines, not ranking rules, and a brand suffix such as "| Plausible Analytics" accounts for part of several long titles. Editing is low-risk and can be done in bulk.
- **Structured data is a smaller, optional item.** Adding a recognised type is only worth doing if it serves a specific goal such as rich results, which this tool does not check.
- **No blocking or H1 problem was found on the pages checked.** That is reassuring only for those 20 pages.
- **Link health is unproven for most of the site.** A site-wide link audit would need a larger request budget or a dedicated link checker.

## 8. Limitations of this result

- One site, one crawl, 20 of at least 97 known HTML pages. The 157 unchecked destinations may include more pages and files whose type is unknown.
- Static HTML only; content rendered by JavaScript is not seen.
- Indexability means "no blocking directive found", not "indexed".
- Structured data uses a short allow-list, not full Schema.org validation.
- Recommendations are AI-written and unverified beyond the finding-ID check.
- The saved JSON carries no timestamp. A repeat crawl may differ because the site changes and because the crawl is time- and budget-bound.
- **Earlier report.** [results/plausible-ai-unavailable-audit.json](results/plausible-ai-unavailable-audit.json) is an earlier run of the same crawl with identical deterministic results (the only difference in the crawl section is its duration, 63.4 s). Its AI step returned status `unavailable` with code `AI_REQUEST_REJECTED`, and the audit and score were unaffected, which shows the graceful-failure path. The file is unmodified apart from removing a byte-order mark.
- **What was learned afterwards.** Later diagnostic requests using the saved evidence received HTTP 402 `RESOURCE_EXHAUSTED` from Gemini, with the provider stating that prepaid credits were depleted. The error classifier was then corrected to map HTTP 402 to `AI_QUOTA_EXCEEDED`. The raw provider response for the original run was not retained, so the saved `AI_REQUEST_REJECTED` code is what that run actually recorded, and the billing explanation comes from the later diagnosis.
- **Final report.** It shows the successful flow, with AI status `generated`. A separate incident, an `AI_OUTPUT_REJECTED` result after credits were purchased, is described in [AI_USAGE.md](AI_USAGE.md); that report is not saved in this repository.
