import { formatCount, formatDuration, STATUS_TONES, terminationLabel } from '../utils/format.js'
import { Badge } from './common.jsx'

function Stat({ label, children }) {
  return (
    <div className="rounded-lg bg-slate-50 p-3">
      <dt className="text-xs font-medium text-slate-600">{label}</dt>
      <dd className="mt-1 text-lg font-semibold text-slate-900">{children}</dd>
    </div>
  )
}

// Coverage says how much of the site was checked. It is separate from the SEO score.
export default function CrawlCoverage({ crawl }) {
  const coverage = crawl.coverage ?? {}
  return (
    <div>
      <h3 className="text-sm font-semibold text-slate-900">Crawl coverage</h3>
      <dl className="mt-2 grid grid-cols-2 gap-3 md:grid-cols-4">
        <Stat label="Crawl status">
          <Badge tone={STATUS_TONES[crawl.status]}>{crawl.status === 'partial' ? 'Partial' : crawl.status === 'completed' ? 'Completed' : String(crawl.status)}</Badge>
        </Stat>
        <Stat label="Duration">{formatDuration(crawl.durationMs)}</Stat>
        <Stat label="Termination reason">
          <span className="text-base">{terminationLabel(crawl.terminationReason)}</span>
        </Stat>
        <Stat label="Pages analysed">{formatCount(coverage.analysedPages ?? crawl.counts?.analysedPages)}</Stat>
        <Stat label="Internal-link destinations discovered">{formatCount(coverage.discoveredInternalLinks)}</Stat>
        <Stat label="Destinations verified">{formatCount(coverage.verifiedInternalLinks)}</Stat>
        <Stat label="Destinations unknown">{formatCount(coverage.unknownInternalLinks)}</Stat>
        <Stat label="Destinations unchecked">{formatCount(coverage.uncheckedInternalLinks)}</Stat>
      </dl>
      <p className="mt-2 text-sm text-slate-600">
        Verified destinations returned a final HTTP response. Unknown destinations had no conclusive outcome (for example robots.txt blocks, timeouts or redirects to another host). Unchecked destinations were discovered but never requested.
      </p>
    </div>
  )
}
