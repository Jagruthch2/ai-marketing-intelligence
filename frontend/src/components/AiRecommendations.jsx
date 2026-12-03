import { capitalise } from '../utils/format.js'
import { Badge, Card, SafeLink } from './common.jsx'

const STATUS_VIEW = {
  generated: { title: 'AI recommendations', tone: 'info' },
  unavailable: { title: 'AI recommendations unavailable', tone: 'warning' },
  failed: { title: 'AI recommendations could not be used', tone: 'warning' },
  skipped: { title: 'AI recommendations not requested', tone: 'neutral' },
}
const PRIORITY_TONES = { high: 'danger', medium: 'warning', low: 'info' }

function SupportingFindings({ ids, findingsById, metricNames, onViewEvidence }) {
  return (
    <details className="mt-4 rounded-lg bg-slate-50 p-3">
      <summary className="cursor-pointer text-sm font-semibold text-blue-800">
        Supporting findings ({ids.length})
      </summary>
      <ul className="mt-2 space-y-3 text-sm">
        {ids.map((id) => {
          const finding = findingsById.get(id)
          if (!finding) {
            return <li key={id} className="text-slate-700">Finding not included in this report: <span className="break-all font-mono text-xs">{id}</span></li>
          }
          return (
            <li key={id}>
              <div className="flex flex-wrap items-center gap-2">
                <Badge tone={finding.severity === 'error' ? 'danger' : 'warning'}>{capitalise(finding.severity)}</Badge>
                <span className="font-medium text-slate-800">{metricNames.get(finding.metricId) ?? finding.metricId}</span>
              </div>
              <p className="mt-1 text-slate-800">{finding.message}</p>
              <p className="text-slate-700">Subject: <SafeLink url={finding.subject} /></p>
              <button
                type="button"
                onClick={() => onViewEvidence(finding.metricId)}
                className="mt-1 font-semibold text-blue-700 underline underline-offset-2 hover:text-blue-900"
              >
                View {metricNames.get(finding.metricId) ?? 'metric'} evidence
              </button>
            </li>
          )
        })}
      </ul>
    </details>
  )
}

export default function AiRecommendations({ ai, findings, metrics, onViewEvidence }) {
  const view = STATUS_VIEW[ai.status] ?? { title: 'AI recommendations', tone: 'neutral' }
  const findingsById = new Map(findings.map((finding) => [finding.id, finding]))
  const metricNames = new Map(metrics.map((metric) => [metric.id, metric.name]))
  const recommendations = Array.isArray(ai.recommendations) ? ai.recommendations : []
  const issues = Array.isArray(ai.validationIssues) ? ai.validationIssues : []
  const isGenerated = ai.status === 'generated'

  return (
    <Card aria-labelledby="ai-heading">
      <div className="flex flex-wrap items-center gap-3">
        <h2 id="ai-heading" className="text-xl font-semibold text-slate-900">{view.title}</h2>
        <Badge tone={view.tone}>{capitalise(ai.status)}</Badge>
      </div>

      {isGenerated ? (
        <p className="mt-1 text-sm text-slate-600">
          Written by an AI model from the deterministic findings only. It does not calculate or change any score. Review suggestions before acting; they do not guarantee ranking improvements.
        </p>
      ) : (
        <div role="note" className="mt-3 rounded-lg border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950">
          <p>{ai.message}</p>
          <p className="mt-1">The deterministic audit results on this page are not affected. No substitute recommendations are generated.</p>
          {ai.code && <p className="mt-1 text-xs">Reason code: <span className="font-mono">{ai.code}</span></p>}
        </div>
      )}

      {isGenerated && recommendations.length === 0 && ai.message && (
        <p className="mt-3 text-sm text-slate-800">{ai.message}</p>
      )}

      {issues.length > 0 && (
        <div role="note" className="mt-4 rounded-lg border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950">
          <p className="font-semibold">Some AI output was discarded during validation:</p>
          <ul className="mt-1 list-disc pl-5">
            {issues.map((issue, index) => (
              <li key={index}>{issue.message}</li>
            ))}
          </ul>
        </div>
      )}

      {recommendations.length > 0 && (
        <ol className="mt-4 space-y-4">
          {recommendations.map((rec, index) => (
            <li key={index} className="rounded-lg border border-slate-200 p-4">
              <div className="flex flex-wrap items-center gap-2">
                <Badge tone={PRIORITY_TONES[rec.priority] ?? 'neutral'}>{capitalise(rec.priority)} priority</Badge>
                <h3 className="font-semibold text-slate-900">{rec.title}</h3>
              </div>
              <p className="mt-2 text-sm text-slate-800">{rec.explanation}</p>
              <h4 className="mt-3 text-sm font-semibold text-slate-900">Actions</h4>
              <ol className="mt-1 list-decimal pl-5 text-sm text-slate-800">
                {rec.actionableSteps.map((step, stepIndex) => (
                  <li key={stepIndex}>{step}</li>
                ))}
              </ol>
              <dl className="mt-3 grid gap-2 text-sm sm:grid-cols-2">
                <div>
                  <dt className="font-semibold text-slate-900">Expected benefit</dt>
                  <dd className="text-slate-800">{rec.expectedBenefit}</dd>
                </div>
                <div>
                  <dt className="font-semibold text-slate-900">Estimated effort</dt>
                  <dd className="text-slate-800">{capitalise(rec.estimatedEffort)}</dd>
                </div>
              </dl>
              <SupportingFindings ids={rec.findingIds} findingsById={findingsById} metricNames={metricNames} onViewEvidence={onViewEvidence} />
            </li>
          ))}
        </ol>
      )}
    </Card>
  )
}
