import { Card } from './common.jsx'

// Crawl warnings (robots restrictions, limits, unchecked destinations) and the backend's
// own list of limitations. Both are shown in full.
export default function AuditWarnings({ warnings, limitations }) {
  const warningList = Array.isArray(warnings) ? warnings : []
  const limitationList = Array.isArray(limitations) ? limitations : []
  if (warningList.length === 0 && limitationList.length === 0) return null

  return (
    <Card aria-labelledby="warnings-heading">
      <h2 id="warnings-heading" className="text-xl font-semibold text-slate-900">Warnings and limitations</h2>

      {warningList.length > 0 && (
        <>
          <h3 className="mt-3 text-sm font-semibold text-slate-900">Crawl warnings</h3>
          <ul className="mt-1 space-y-2">
            {warningList.map((warning) => (
              <li key={`${warning.code}-${warning.message}`} className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950">
                {warning.message}
                <span className="ml-2 font-mono text-xs">{warning.code}</span>
              </li>
            ))}
          </ul>
        </>
      )}

      {limitationList.length > 0 && (
        <>
          <h3 className="mt-4 text-sm font-semibold text-slate-900">Limitations of this audit</h3>
          <ul className="mt-1 list-disc space-y-1 pl-5 text-sm text-slate-800">
            {limitationList.map((limitation) => (
              <li key={limitation}>{limitation}</li>
            ))}
          </ul>
        </>
      )}
    </Card>
  )
}
