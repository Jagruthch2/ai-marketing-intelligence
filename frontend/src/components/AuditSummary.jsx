import { exclusionLabel, formatScore, STATUS_TONES, terminationLabel } from '../utils/format.js'
import { Badge, Card, SafeLink } from './common.jsx'
import CrawlCoverage from './CrawlCoverage.jsx'

const RADIUS = 52
const CIRCUMFERENCE = 2 * Math.PI * RADIUS

// Plain SVG ring. The score is drawn exactly as supplied by the backend.
function ScoreRing({ score, status }) {
  const hasScore = typeof score === 'number' && Number.isFinite(score)
  const filled = hasScore ? (Math.min(Math.max(score, 0), 100) / 100) * CIRCUMFERENCE : 0
  const label = hasScore
    ? `Overall SEO score ${formatScore(score)} out of 100, ${status}`
    : 'Overall SEO score not available'

  return (
    <svg viewBox="0 0 120 120" className="h-36 w-36 shrink-0" role="img" aria-label={label}>
      <circle cx="60" cy="60" r={RADIUS} fill="none" stroke="#e2e8f0" strokeWidth="10" />
      <circle
        cx="60"
        cy="60"
        r={RADIUS}
        fill="none"
        stroke="#1d4ed8"
        strokeWidth="10"
        strokeLinecap="round"
        strokeDasharray={`${filled} ${CIRCUMFERENCE}`}
        transform="rotate(-90 60 60)"
      />
      <text x="60" y={hasScore ? 62 : 66} textAnchor="middle" fontSize={hasScore ? 32 : 24} fontWeight="700" fill="#0f172a">
        {formatScore(score)}
      </text>
      {hasScore && (
        <text x="60" y="80" textAnchor="middle" fontSize="12" fill="#475569">
          out of 100
        </text>
      )}
    </svg>
  )
}

export default function AuditSummary({ report }) {
  const { overallScore, crawl } = report
  const isPartial = crawl.status !== 'completed'
  const sameUrl = report.requestedUrl === report.auditedUrl

  return (
    <Card aria-labelledby="summary-heading">
      <div className="flex flex-col gap-6 sm:flex-row sm:items-center">
        <ScoreRing score={overallScore.score} status={overallScore.status} />
        <div className="min-w-0">
          <h2 id="summary-heading" className="text-xl font-semibold text-slate-900">
            Overall SEO score
          </h2>
          <div className="mt-2 flex flex-wrap gap-2">
            <Badge tone={STATUS_TONES[overallScore.status]}>
              {overallScore.status === 'provisional' ? 'Provisional score' : overallScore.status === 'final' ? 'Final score' : 'Score unavailable'}
            </Badge>
            <Badge tone={STATUS_TONES[crawl.status]}>{isPartial ? 'Partial crawl' : 'Crawl completed'}</Badge>
          </div>
          <dl className="mt-3 space-y-1 text-sm">
            <div>
              <dt className="inline font-medium text-slate-700">Requested URL: </dt>
              <dd className="inline"><SafeLink url={report.requestedUrl} /></dd>
            </div>
            <div>
              <dt className="inline font-medium text-slate-700">Audited URL: </dt>
              <dd className="inline">
                <SafeLink url={report.auditedUrl} />
                {!sameUrl && <span className="text-slate-600"> (after redirects)</span>}
              </dd>
            </div>
          </dl>
        </div>
      </div>

      {isPartial && (
        <div role="note" className="mt-5 rounded-lg border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950">
          <p className="font-semibold">Partial crawl: this is not a complete audit of the website.</p>
          <p className="mt-1">
            Stopped because: {terminationLabel(crawl.terminationReason)}. Results describe only the pages that were analysed and the links that were verified. Pages and links beyond that are unknown.
          </p>
        </div>
      )}

      {overallScore.provisional && (
        <p className="mt-4 text-sm text-slate-700">
          <span className="font-semibold">Provisional:</span> some metrics were unavailable, partial or based on incomplete coverage, so the score may change if more of the site were checked. It is based on {overallScore.availableOriginalWeight} of {overallScore.totalOriginalWeight} weight points.
        </p>
      )}
      {overallScore.excludedMetrics?.length > 0 && (
        <ul className="mt-2 list-disc pl-5 text-sm text-slate-700">
          {overallScore.excludedMetrics.map((metric) => (
            <li key={metric.id}>
              {metric.name} (weight {metric.weight}%) is excluded from the score: {exclusionLabel(metric.reason)}.
            </li>
          ))}
        </ul>
      )}

      <p className="mt-4 rounded-lg bg-blue-50 p-3 text-sm text-blue-950">
        <span className="font-semibold">Quality and coverage are separate.</span> The score measures how well the checked pages and links meet the SEO rules. Crawl coverage shows how much of the website was checked. A high score on low coverage says little about the rest of the site.
      </p>

      <div className="mt-5">
        <CrawlCoverage crawl={crawl} />
      </div>
    </Card>
  )
}
