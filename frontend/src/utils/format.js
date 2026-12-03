// Returns the normalised URL only for http(s) URLs. Everything else (javascript:, data:, garbage)
// is treated as plain text and never becomes a link.
export function safeHttpUrl(value) {
  if (typeof value !== 'string') return null
  try {
    const url = new URL(value)
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : null
  } catch {
    return null
  }
}

// null or non-numeric scores are "not available", never zero.
export function formatScore(score) {
  return typeof score === 'number' && Number.isFinite(score) ? String(Math.round(score * 10) / 10) : 'N/A'
}

export function formatCount(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value.toLocaleString('en-US') : 'N/A'
}

export function formatDuration(ms) {
  if (typeof ms !== 'number' || !Number.isFinite(ms)) return 'N/A'
  if (ms < 1000) return `${Math.round(ms)} ms`
  const seconds = ms / 1000
  if (seconds < 60) return `${seconds.toFixed(1)} s`
  return `${Math.floor(seconds / 60)} min ${Math.round(seconds % 60)} s`
}

export function formatElapsed(totalSeconds) {
  const minutes = Math.floor(totalSeconds / 60)
  const seconds = String(totalSeconds % 60).padStart(2, '0')
  return `${minutes}:${seconds}`
}

// Unknown values fall back to the raw backend string.
const TERMINATION_REASONS = {
  'queue-exhausted': 'All discovered pages processed',
  deadline: 'Crawl time limit reached',
  'request-budget': 'HTTP request limit reached',
  'rate-limited': 'Website rate-limited the crawler',
  cancelled: 'Cancelled',
}
export const terminationLabel = (reason) => TERMINATION_REASONS[reason] ?? reason ?? 'N/A'

const EXCLUSION_REASONS = {
  'initial-crawl-failed': 'the initial crawl failed',
  'no-eligible-html-pages': 'no analysable HTML pages were found',
  'metric-missing': 'the metric was not produced',
  'invalid-metric-status': 'the metric status was invalid',
  'metric-unavailable': 'the metric has no score',
  'invalid-metric-score': 'the metric score was invalid',
}
export const exclusionLabel = (reason) => EXCLUSION_REASONS[reason] ?? reason

export const capitalise = (text) => (typeof text === 'string' && text ? text[0].toUpperCase() + text.slice(1) : '')

// Badge tone for every status word the backend sends (metric, overall score and crawl statuses).
export const STATUS_TONES = {
  pass: 'success',
  fail: 'danger',
  partial: 'warning',
  unavailable: 'neutral',
  final: 'success',
  provisional: 'warning',
  completed: 'success',
}
