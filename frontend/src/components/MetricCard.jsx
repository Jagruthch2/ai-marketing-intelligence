import { capitalise, formatCount, formatScore, STATUS_TONES } from '../utils/format.js'
import { Badge, Card } from './common.jsx'

const BAR_COLOURS = {
  pass: 'bg-emerald-600',
  fail: 'bg-red-600',
  partial: 'bg-amber-500',
  unavailable: 'bg-slate-400',
}

const LINKS_METRIC_ID = 'broken_internal_links'

function Count({ label, value }) {
  return (
    <div>
      <dt className="text-xs text-slate-600">{label}</dt>
      <dd className="font-semibold text-slate-900">{formatCount(value)}</dd>
    </div>
  )
}

// Shows the metric exactly as the backend computed it. Nothing is recalculated here.
export default function MetricCard({ metric, onViewEvidence }) {
  const isLinks = metric.id === LINKS_METRIC_ID
  const hasScore = typeof metric.score === 'number' && Number.isFinite(metric.score)
  const showUnknown = isLinks || metric.unknownCount > 0
  const showUnchecked = isLinks || metric.uncheckedCount > 0

  return (
    <Card as="article" aria-labelledby={`metric-${metric.id}`} className="flex flex-col">
      <div className="flex items-start justify-between gap-3">
        <h3 id={`metric-${metric.id}`} className="font-semibold text-slate-900">
          {metric.name}
        </h3>
        <Badge tone={STATUS_TONES[metric.status]}>{capitalise(metric.status)}</Badge>
      </div>

      <p className="mt-3 text-3xl font-bold text-slate-900">
        {formatScore(metric.score)}
        {hasScore && <span className="text-base font-medium text-slate-600"> / 100</span>}
      </p>
      <p className="text-sm text-slate-600">Weight: {metric.weight}% of the overall score</p>

      <div className="mt-3 h-2 overflow-hidden rounded-full bg-slate-200">
        {hasScore && (
          <div
            role="progressbar"
            aria-label={`${metric.name} score`}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={metric.score}
            className={`h-full rounded-full ${BAR_COLOURS[metric.status] ?? BAR_COLOURS.unavailable}`}
            style={{ width: `${Math.min(Math.max(metric.score, 0), 100)}%` }}
          />
        )}
      </div>

      <dl className="mt-4 grid grid-cols-3 gap-3 text-sm">
        <Count label={isLinks ? 'Destinations evaluated' : 'Pages evaluated'} value={metric.evaluatedItems} />
        <Count label="Passing" value={metric.passingCount} />
        <Count label="Failing" value={metric.failingCount} />
        {showUnknown && <Count label="Unknown" value={metric.unknownCount} />}
        {showUnchecked && <Count label="Unchecked" value={metric.uncheckedCount} />}
        {isLinks && <Count label="Verified" value={metric.verifiedCount} />}
      </dl>

      <p className="mt-3 text-xs text-slate-600">
        {isLinks
          ? 'Score = healthy destinations out of verified ones. Unknown and unchecked destinations are not scored.'
          : 'Score = passing pages out of analysed pages. Unknown pages were discovered but not analysed and are not scored.'}
      </p>
      {metric.status === 'partial' && (
        <p className="mt-2 text-sm font-medium text-amber-900">
          Partial coverage: the score reflects only the items that could be evaluated.
        </p>
      )}

      <button
        type="button"
        onClick={() => onViewEvidence(metric.id)}
        className="mt-4 self-start text-sm font-semibold text-blue-700 underline underline-offset-2 hover:text-blue-900 focus:outline-2 focus:outline-offset-2 focus:outline-blue-600"
      >
        View evidence
      </button>
    </Card>
  )
}
