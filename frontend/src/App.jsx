import AuditForm from './components/AuditForm.jsx'
import AuditLoading from './components/AuditLoading.jsx'
import AuditResults from './components/AuditResults.jsx'
import ErrorMessage from './components/ErrorMessage.jsx'
import { Card } from './components/common.jsx'
import { useAudit } from './hooks/useAudit.js'

function EmptyState() {
  return (
    <Card aria-labelledby="empty-heading">
      <h2 id="empty-heading" className="text-lg font-semibold text-slate-900">Audit a website in one step</h2>
      <p className="mt-1 text-sm text-slate-700">
        Enter a public website address. The assistant crawls a limited number of pages, measures five SEO metrics with fixed rules, then asks an AI model to suggest prioritised fixes based on what was found.
      </p>
      <ul className="mt-3 grid gap-1 text-sm text-slate-800 sm:grid-cols-2">
        <li>Title and meta description</li>
        <li>Broken internal links</li>
        <li>H1 heading quality</li>
        <li>Indexability signals</li>
        <li>Structured data readiness</li>
      </ul>
    </Card>
  )
}

function App() {
  const { status, report, error, isLoading, start, cancel } = useAudit()

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900">
      <header className="border-b border-slate-200 bg-white">
        <div className="mx-auto max-w-5xl px-4 py-5 sm:px-6">
          <h1 className="text-2xl font-bold">AI Marketing Intelligence Assistant</h1>
          <p className="mt-1 text-sm text-slate-600">SEO audit with prioritised, evidence-based marketing recommendations.</p>
        </div>
      </header>

      <main className="mx-auto max-w-5xl space-y-6 px-4 py-6 sm:px-6">
        <AuditForm onSubmit={start} onCancel={cancel} isLoading={isLoading} />

        {status === 'idle' && <EmptyState />}
        {status === 'loading' && <AuditLoading />}
        {(status === 'error' || status === 'cancelled') && <ErrorMessage error={error} />}
        {status === 'success' && <AuditResults report={report} />}
      </main>
    </div>
  )
}

export default App
