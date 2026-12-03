import { useEffect, useRef, useState } from 'react'
import AiRecommendations from './AiRecommendations.jsx'
import AuditSummary from './AuditSummary.jsx'
import AuditWarnings from './AuditWarnings.jsx'
import EvidenceSection from './EvidenceSection.jsx'
import MetricCard from './MetricCard.jsx'
import Methodology from './Methodology.jsx'

// Lays out a successful audit report. It owns only which evidence tab is open.
export default function AuditResults({ report }) {
  const [activeMetricId, setActiveMetricId] = useState(report.metrics[0]?.id)
  const headingRef = useRef(null)

  // Move keyboard and screen-reader focus to the results when they appear.
  useEffect(() => {
    headingRef.current?.focus()
  }, [])

  function viewEvidence(metricId) {
    setActiveMetricId(metricId)
    document.getElementById('evidence')?.scrollIntoView?.({ behavior: 'smooth', block: 'start' })
  }

  return (
    <div className="space-y-6">
      <h2 ref={headingRef} tabIndex={-1} className="text-2xl font-bold text-slate-900 focus:outline-none">
        Audit results
      </h2>
      <AuditSummary report={report} />
      <AuditWarnings warnings={report.warnings} limitations={report.limitations} />

      <section aria-labelledby="metrics-heading">
        <h2 id="metrics-heading" className="mb-3 text-xl font-semibold text-slate-900">SEO metrics</h2>
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {report.metrics.map((metric) => (
            <MetricCard key={metric.id} metric={metric} onViewEvidence={viewEvidence} />
          ))}
        </div>
      </section>

      <AiRecommendations
        ai={report.aiRecommendations}
        findings={report.findings}
        metrics={report.metrics}
        onViewEvidence={viewEvidence}
      />
      <EvidenceSection report={report} activeMetricId={activeMetricId} onSelectMetric={setActiveMetricId} />
      <Methodology metrics={report.metrics} overallScore={report.overallScore} />
    </div>
  )
}
