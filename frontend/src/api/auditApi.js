import axios from 'axios'

// Worst case on the backend is a 120 s crawl followed by a 30 s Gemini request.
// The extra 30 s is a margin for DNS, analysis and network time.
export const AUDIT_TIMEOUT_MS = 180_000

export class InvalidAuditResponseError extends Error {}

// A light shape check, so an unexpected 200 response (for example an HTML page from a
// misconfigured proxy) shows a clear error instead of crashing the dashboard.
export function isAuditReport(data) {
  return (
    data !== null &&
    typeof data === 'object' &&
    typeof data.status === 'string' &&
    data.crawl !== null && typeof data.crawl === 'object' &&
    data.overallScore !== null && typeof data.overallScore === 'object' &&
    data.aiRecommendations !== null && typeof data.aiRecommendations === 'object' &&
    Array.isArray(data.metrics) &&
    Array.isArray(data.pages) &&
    Array.isArray(data.internalLinks) &&
    Array.isArray(data.findings)
  )
}

// Only the URL is sent. Crawl limits, prompts and model settings are backend-only.
export async function requestAudit(url, signal) {
  const response = await axios.post('/api/audit', { url }, { signal, timeout: AUDIT_TIMEOUT_MS })
  if (!isAuditReport(response.data)) throw new InvalidAuditResponseError('Unexpected audit response')
  return response.data
}

export const CANCELLED_ERROR = {
  kind: 'cancelled',
  title: 'Audit cancelled',
  message: 'You cancelled the audit, so no results were produced. You can start a new audit at any time.',
  details: [],
  code: null,
}

// Backend codes for a destination that is not allowed to be audited (HTTP 400).
const UNSAFE_DESTINATION_CODES = new Set(['BLOCKED_HOST', 'UNSUPPORTED_PORT'])

function build(kind, title, message, extra = {}) {
  return { kind, title, message, details: [], code: null, ...extra }
}

// Turns any failure of requestAudit into one display object: { kind, title, message, details, code }.
export function toAuditError(err) {
  if (axios.isCancel(err)) return CANCELLED_ERROR
  if (err instanceof InvalidAuditResponseError) {
    return build('invalid-response', 'Unexpected response', 'The server answered, but not with an audit report. Check that the backend is running and try again.')
  }
  if (!axios.isAxiosError(err)) {
    return build('unexpected', 'Something went wrong', 'An unexpected error occurred while running the audit. Please try again.')
  }
  if (err.code === 'ECONNABORTED' || err.code === 'ETIMEDOUT') {
    return build('timeout', 'The audit timed out', `The audit did not finish within ${AUDIT_TIMEOUT_MS / 1000} seconds. The website may be very slow. Try again, or audit a different page.`)
  }

  const response = err.response
  const body = response?.data
  // Backend errors are always JSON with an "error" string. A missing or non-JSON body
  // (e.g. the dev proxy failing to reach the backend) means the backend is unavailable.
  const isApiError = body !== null && typeof body === 'object' && typeof body.error === 'string'
  if (!response || !isApiError) {
    return build('unavailable', 'The backend is unavailable', 'The audit service could not be reached. Make sure the backend is running on port 5000, then try again.')
  }

  const code = typeof body.code === 'string' ? body.code : null
  const details = Array.isArray(body.details)
    ? body.details.map((item) => item?.message).filter((message) => typeof message === 'string')
    : []

  if (response.status === 429) {
    const retryAfter = Number.parseInt(response.headers?.['retry-after'], 10)
    const wait = Number.isFinite(retryAfter) ? ` Please try again in about ${retryAfter} seconds.` : ' Please try again shortly.'
    return build('busy', 'The audit service is busy', `Another audit is already running.${wait}`, { code })
  }
  if (response.status === 400 && code === 'INVALID_REQUEST') {
    return build('validation', 'Invalid URL', body.error, { details, code })
  }
  if (response.status === 400 && UNSAFE_DESTINATION_CODES.has(code)) {
    return build('unsafe', 'This destination cannot be audited', body.error, { code })
  }
  if (response.status === 400) {
    return build('validation', 'Invalid URL', body.error, { code })
  }
  if (response.status === 502 || response.status === 504) {
    const title = response.status === 504 ? 'The website timed out' : 'The website could not be audited'
    return build('website', title, body.error, { code })
  }
  return build('server', 'The audit service had a problem', 'The server could not complete the audit. Please try again later.', { code })
}
