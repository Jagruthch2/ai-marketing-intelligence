import { safeHttpUrl } from '../utils/format.js'

const TONES = {
  neutral: 'bg-slate-100 text-slate-700 ring-slate-300',
  success: 'bg-emerald-50 text-emerald-800 ring-emerald-300',
  danger: 'bg-red-50 text-red-800 ring-red-300',
  warning: 'bg-amber-50 text-amber-900 ring-amber-300',
  info: 'bg-blue-50 text-blue-800 ring-blue-300',
}

export function Badge({ tone = 'neutral', children }) {
  return (
    <span className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-semibold ring-1 ring-inset ${TONES[tone] ?? TONES.neutral}`}>
      {children}
    </span>
  )
}

// Website-derived URLs are only clickable when they are http(s). Anything else stays plain text.
export function SafeLink({ url, children }) {
  const href = safeHttpUrl(url)
  const label = children ?? url
  if (!href) return <span className="break-all">{label}</span>
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className="break-all text-blue-700 underline underline-offset-2 hover:text-blue-900"
    >
      {label}
    </a>
  )
}

export function Card({ as: Tag = 'section', className = '', children, ...rest }) {
  return (
    <Tag className={`rounded-xl border border-slate-200 bg-white p-5 shadow-sm sm:p-6 ${className}`} {...rest}>
      {children}
    </Tag>
  )
}
