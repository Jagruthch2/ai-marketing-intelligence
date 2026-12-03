import { formatScore } from '../utils/format.js'
import { Card } from './common.jsx'

// Plain-language rules, written from the backend's metric implementation.
// Metric names and weights come from the report itself, so they cannot drift from the backend.
const METRIC_RULES = {
  metadata: 'A page passes when it has both a title of 30–60 characters and a meta description of 70–160 characters. Score = passing pages out of analysed pages.',
  broken_internal_links: 'Each distinct internal destination linked from an analysed page is requested. A final HTTP 2xx response is healthy, 4xx/5xx is broken, anything else is unknown, and destinations never requested are unchecked. Score = healthy out of verified (healthy + broken).',
  h1_quality: 'A page passes when it has exactly one non-empty H1 heading. This is a chosen content-quality heuristic, not a universal ranking rule.',
  indexability_signals: 'A page passes when no applicable noindex directive is found in robots or googlebot meta tags or in the X-Robots-Tag header. Canonical problems are shown as warnings and do not change the score.',
  structured_data: 'A page passes when it has valid JSON-LD containing at least one recognised Schema.org type (Organization, WebSite, WebPage, Product, SoftwareApplication, Service, Article or BreadcrumbList).',
}

export default function Methodology({ metrics, overallScore }) {
  return (
    <Card aria-labelledby="method-heading">
      <h2 id="method-heading" className="text-xl font-semibold text-slate-900">Methodology</h2>
      <p className="mt-1 text-sm text-slate-700">
        All metrics and the overall score are calculated by fixed rules on the server. The AI model only writes recommendations from those results; it never calculates or changes a score. The overall score is the weighted average of the available metric scores. A metric without a score is left out and the remaining weights are used, which makes the score provisional.
      </p>

      <ul className="mt-4 divide-y divide-slate-200">
        {metrics.map((metric) => (
          <li key={metric.id} className="py-3">
            <p className="font-semibold text-slate-900">
              {metric.name} <span className="font-normal text-slate-600">· weight {metric.weight}%</span>
            </p>
            <p className="mt-1 text-sm text-slate-700">{METRIC_RULES[metric.id] ?? ''}</p>
          </li>
        ))}
      </ul>

      {overallScore.contributions?.length > 0 && (
        <div className="mt-2 overflow-x-auto">
          <table className="w-full min-w-[28rem] text-left text-sm">
            <caption className="py-2 text-left text-sm font-semibold text-slate-900">How this score was composed</caption>
            <thead className="bg-slate-50 text-xs uppercase text-slate-600">
              <tr>
                <th scope="col" className="px-3 py-2">Metric</th>
                <th scope="col" className="px-3 py-2">Score</th>
                <th scope="col" className="px-3 py-2">Weight</th>
                <th scope="col" className="px-3 py-2">Points contributed</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200">
              {overallScore.contributions.map((item) => (
                <tr key={item.id}>
                  <th scope="row" className="px-3 py-2 font-medium text-slate-900">{item.name}</th>
                  <td className="px-3 py-2">{formatScore(item.score)}</td>
                  <td className="px-3 py-2">{item.weight}%</td>
                  <td className="px-3 py-2">{formatScore(item.weightedContribution)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <h3 className="mt-5 text-sm font-semibold text-slate-900">What this audit cannot tell you</h3>
      <ul className="mt-1 list-disc space-y-1 pl-5 text-sm text-slate-700">
        <li>Pages are read as static HTML. Content added by JavaScript in the browser is not seen.</li>
        <li>The crawler respects robots.txt, stays on the website&apos;s own host and stops at fixed limits, so large sites are usually only partly covered.</li>
        <li>Indexability signals only show whether a blocking directive was found. They do not prove that a search engine has indexed or will index a page.</li>
        <li>The structured data check looks for recognised JSON-LD types. It is not a complete Schema.org validation and does not confirm rich-result eligibility.</li>
        <li>The H1 rule is a chosen heuristic; pages with several H1 headings can be perfectly valid.</li>
        <li>SEO quality and crawl coverage are separate: a good score covers only what was checked.</li>
      </ul>
    </Card>
  )
}
