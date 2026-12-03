import { useRef } from 'react'
import { Card } from './common.jsx'
import InternalLinksTable from './InternalLinksTable.jsx'
import PageEvidence from './PageEvidence.jsx'

const LINKS_METRIC_ID = 'broken_internal_links'

// Accessible tabs: one tab per metric, arrow keys move between them.
export default function EvidenceSection({ report, activeMetricId, onSelectMetric }) {
  const tabRefs = useRef({})
  const metrics = report.metrics
  const active = metrics.find((metric) => metric.id === activeMetricId) ?? metrics[0]

  function handleKeyDown(event, index) {
    const offset = { ArrowRight: 1, ArrowLeft: -1 }[event.key]
    if (event.key === 'Home' || event.key === 'End') {
      event.preventDefault()
      const target = metrics[event.key === 'Home' ? 0 : metrics.length - 1]
      onSelectMetric(target.id)
      tabRefs.current[target.id]?.focus()
    } else if (offset) {
      event.preventDefault()
      const target = metrics[(index + offset + metrics.length) % metrics.length]
      onSelectMetric(target.id)
      tabRefs.current[target.id]?.focus()
    }
  }

  if (!active) return null

  return (
    <Card aria-labelledby="evidence-heading" id="evidence" tabIndex={-1} className="scroll-mt-4">
      <h2 id="evidence-heading" className="text-xl font-semibold text-slate-900">Detailed evidence</h2>
      <p className="mt-1 text-sm text-slate-600">The findings behind each score. Nothing here is recalculated in the browser.</p>

      <div role="tablist" aria-label="Metric evidence" className="mt-4 flex gap-1 overflow-x-auto border-b border-slate-200">
        {metrics.map((metric, index) => {
          const selected = metric.id === active.id
          return (
            <button
              key={metric.id}
              ref={(element) => { tabRefs.current[metric.id] = element }}
              id={`tab-${metric.id}`}
              type="button"
              role="tab"
              aria-selected={selected}
              aria-controls={`panel-${metric.id}`}
              tabIndex={selected ? 0 : -1}
              onClick={() => onSelectMetric(metric.id)}
              onKeyDown={(event) => handleKeyDown(event, index)}
              className={`shrink-0 border-b-2 px-3 py-2 text-sm font-semibold focus:outline-2 focus:outline-offset-[-2px] focus:outline-blue-600 ${selected ? 'border-blue-700 text-blue-800' : 'border-transparent text-slate-700 hover:text-slate-900'}`}
            >
              {metric.name}
            </button>
          )
        })}
      </div>

      <div role="tabpanel" id={`panel-${active.id}`} aria-labelledby={`tab-${active.id}`} className="pt-4">
        {active.id === LINKS_METRIC_ID
          ? <InternalLinksTable links={report.internalLinks} />
          : <PageEvidence key={active.id} metric={active} pages={report.pages} />}
      </div>
    </Card>
  )
}
