# Decisions

## Key decisions

- **Exact-hostname crawl scope.** `www.example.com` and `example.com` are different hosts, and subdomains are excluded. If the start URL redirects, the final host becomes the audited host and a warning says so.

- **Sequential, bounded breadth-first crawl.** At most 20 analysed pages, 100 requests, depth 3 and 120 s, honouring `robots.txt` with at least 250 ms between requests. The cost is partial coverage on larger sites.

- **Destinations de-duplicated by normalised URL, keeping every source page.** Each destination is tracked once, and a broken link lists all pages that point to it. Network requests can still repeat when different redirecting URLs lead to the same final URL, and each host's `robots.txt` is fetched once.

- **Three extra metrics, chosen for different business value.** *H1 quality:* one clear H1 tells visitors and crawlers what a page is about. *Indexability:* an accidental `noindex` can keep a page out of search results unnoticed. *Structured data:* JSON-LD can help search engines understand the business and its content. The 25/30/15/20/10 weights are application-specific choices, not empirically calibrated against search rankings.

- **Quality is separate from coverage.** Pages not analysed and links not checked are never counted as failures. Partial crawls are labelled partial and their score provisional.

- **Deterministic score; Gemini only writes recommendations.** The score is final before Gemini is called, so an AI failure cannot change it.

- **Bounded, balanced evidence for the model.** At most 25 findings, errors first and round-robin across metrics. Output is validated with Zod, and recommendations citing unknown finding IDs are dropped.

- **Gemini instead of OpenAI**, because Gemini API credit was available.

- **No database.** Audits are computed on request; nothing needs to persist for this MVP.

## Worth revisiting with more time

1. **Static HTML versus controlled rendering.** Pages are parsed as served, so titles, links or JSON-LD added by JavaScript are missed. A headless browser would help but adds new safety questions.
2. **Structured-data recognition.** Only eight Schema.org types count, so valid types such as `BlogPosting` are reported as "no recognised type". In the Plausible audit, 17 of 20 pages fail on `BlogPosting` alone. A broader, type-aware check would be fairer.
3. **Sequential crawling and the request budget.** The Plausible crawl used 41 s of its 120 s deadline but all 100 requests, leaving 157 of 255 links unchecked. The budget, not speed, was the limit: concurrency would mainly cut waiting time, while more coverage needs a larger budget, weighed against load on the audited site.
