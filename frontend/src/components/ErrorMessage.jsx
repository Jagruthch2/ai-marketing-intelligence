// kind 'cancelled' and 'busy' are notices rather than failures, so they use a calmer style.
const NOTICE_KINDS = new Set(['cancelled', 'busy'])

export default function ErrorMessage({ error }) {
  const isNotice = NOTICE_KINDS.has(error.kind)
  const style = isNotice ? 'border-amber-300 bg-amber-50 text-amber-950' : 'border-red-300 bg-red-50 text-red-950'

  return (
    <div role={error.kind === 'cancelled' ? 'status' : 'alert'} className={`rounded-xl border p-5 ${style}`}>
      <h2 className="text-lg font-semibold">{error.title}</h2>
      <p className="mt-1">{error.message}</p>
      {error.details.length > 0 && (
        <ul className="mt-2 list-disc pl-5 text-sm">
          {error.details.map((detail) => (
            <li key={detail}>{detail}</li>
          ))}
        </ul>
      )}
      {error.code && <p className="mt-2 text-xs">Error code: <span className="font-mono">{error.code}</span></p>}
    </div>
  )
}
