# AI Usage

## Tools

- **ChatGPT:** planning, architecture, prompts, source reviews, debugging guidance and learning.
- **GitHub Copilot:** main implementation, automated tests and debugging.
- **Claude Code:** final documentation and repository verification.
- **Google Gemini:** not a development tool; the application's runtime provider for recommendations. It never calculates scores.

## Where the AI was wrong

**1. URL validation.** AI-written `isInternalUrl` compared only hostnames, so an unsupported protocol could count as internal, and `assertPublicDestination` bypassed the existing URL validation. A ChatGPT-assisted source review identified both problems. Copilot added regression tests and moved both functions onto the shared `normalizeUrl` check.

**2. Scoring denominator.** AI-generated page-metric scoring included unknown (unanalysed) pages in the denominator, contradicting the intended measurement. A ChatGPT-assisted source review identified it, and Copilot implemented the fix and tests, so quality over analysed pages is now separate from coverage.

**3. Evidence sent to Gemini.** The first selection filled its budget with metadata findings and left structured-data findings out. Running it offline against the real Plausible report exposed the imbalance; round-robin selection across metrics, errors first, fixed it.

**4. Two separate Gemini incidents.**

- *Incident A.* The earlier Plausible audit returned `AI_REQUEST_REJECTED` (saved unmodified as `results/plausible-ai-unavailable-audit.json`). Later diagnostic requests with the saved evidence received HTTP 402 `RESOURCE_EXHAUSTED`: prepaid credits were depleted. The classifier now maps 402 to `AI_QUOTA_EXCEEDED`, with a regression test. The original run's raw provider response was not retained.
- *Incident B.* After credits were purchased, an audit returned `AI_OUTPUT_REJECTED`: both recommendations failed local Zod format validation. It could not be reproduced later, so **its root cause was not established**. Gaps between the Gemini provider schema and the local Zod limits were found, so shared limits, provider array constraints, clearer prompt instructions and field-level validation diagnostics were added; later live generations succeeded. No specific cause is claimed.

A Books to Scrape recommendation also called meta descriptions missing when the evidence showed tags present but empty. Valid schema and finding IDs do not guarantee a correct reading, so recommendations need human review. (That report is not saved here.)

## Work done without AI

I personally inspected the HTML source of three pages without AI assistance: `https://plausible.io/`, `https://plausible.io/eu-hosted-web-analytics` and `https://plausible.io/simple-web-analytics`. I checked the character lengths of their titles and meta descriptions and compared them with the detailed evidence shown by my application. The measurements matched the application's results for all three pages. I did this to confirm independently that the application followed its intended measurement rules, rather than rely solely on AI-generated implementation and tests.

## With one more day

These are future improvements, not implemented functionality.

1. Broaden structured-data recognition so legitimate Schema.org types such as `BlogPosting` are not penalised.
2. Improve crawl coverage through configurable safe budgets and carefully bounded concurrency, while respecting website restrictions.
3. Strengthen semantic checks of AI recommendations against the underlying evidence, including distinctions such as missing versus empty metadata.
