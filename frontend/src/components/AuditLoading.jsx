import { useEffect, useState } from 'react'
import { formatElapsed } from '../utils/format.js'
import { Card } from './common.jsx'

// The API only answers when the whole audit is done, so nothing is known about progress.
// Show an indeterminate spinner and elapsed time only; no percentages or stage names.
export default function AuditLoading() {
  const [seconds, setSeconds] = useState(0)

  useEffect(() => {
    const startedAt = Date.now()
    const timer = setInterval(() => setSeconds(Math.floor((Date.now() - startedAt) / 1000)), 1000)
    return () => clearInterval(timer)
  }, [])

  return (
    <Card className="flex items-start gap-4">
      <svg className="mt-1 h-6 w-6 shrink-0 animate-spin text-blue-700 motion-reduce:animate-none" viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <circle cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" className="opacity-25" />
        <path d="M22 12a10 10 0 0 0-10-10" stroke="currentColor" strokeWidth="4" strokeLinecap="round" />
      </svg>
      <div>
        <p role="status" className="font-semibold text-slate-900">
          Audit in progress…
        </p>
        <p className="mt-1 text-sm text-slate-600">
          Crawling a website and generating recommendations can take a few minutes. You can cancel at any time.
        </p>
        <p className="mt-2 text-sm text-slate-700">
          Elapsed time: <span className="font-mono">{formatElapsed(seconds)}</span>
        </p>
      </div>
    </Card>
  )
}
