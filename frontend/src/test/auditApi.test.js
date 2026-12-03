import { AxiosError, CanceledError } from 'axios'
import { describe, expect, it } from 'vitest'
import { AUDIT_TIMEOUT_MS, isAuditReport, toAuditError } from '../api/auditApi.js'
import { makeReport } from './fixtures.js'

function httpError(status, data, headers = {}) {
  const response = { status, data, headers, statusText: '', config: {} }
  return new AxiosError('failed', 'ERR_BAD_RESPONSE', {}, {}, response)
}

describe('toAuditError', () => {
  it('maps API validation errors and lists their details', () => {
    const error = toAuditError(httpError(400, { error: 'Invalid request.', code: 'INVALID_REQUEST', details: [{ field: 'url', message: 'URL must be absolute.' }] }))
    expect(error.kind).toBe('validation')
    expect(error.details).toEqual(['URL must be absolute.'])
  })

  it('maps blocked destinations', () => {
    const error = toAuditError(httpError(400, { error: 'This host is not a public internet address and cannot be audited.', code: 'BLOCKED_HOST' }))
    expect(error.kind).toBe('unsafe')
    expect(error.message).toMatch(/not a public internet address/)
  })

  it('maps initial website failures', () => {
    expect(toAuditError(httpError(502, { error: 'Could not resolve hostname.', code: 'DNS_LOOKUP_FAILED' })).kind).toBe('website')
    expect(toAuditError(httpError(504, { error: 'Timed out.', code: 'TIMEOUT' })).title).toBe('The website timed out')
  })

  it('maps HTTP 429 and reads Retry-After', () => {
    const error = toAuditError(httpError(429, { error: 'busy', code: 'AUDIT_BUSY' }, { 'retry-after': '30' }))
    expect(error.kind).toBe('busy')
    expect(error.message).toMatch(/about 30 seconds/)
  })

  it('maps request timeouts', () => {
    const error = toAuditError(new AxiosError('timeout of 180000ms exceeded', 'ECONNABORTED'))
    expect(error.kind).toBe('timeout')
    expect(error.message).toContain(String(AUDIT_TIMEOUT_MS / 1000))
  })

  it('treats network errors and bodyless proxy failures as backend unavailable', () => {
    expect(toAuditError(new AxiosError('Network Error', 'ERR_NETWORK')).kind).toBe('unavailable')
    expect(toAuditError(httpError(500, '')).kind).toBe('unavailable')
  })

  it('keeps a backend 500 as a server error without exposing details', () => {
    const error = toAuditError(httpError(500, { error: 'Internal server error' }))
    expect(error.kind).toBe('server')
  })

  it('recognises cancellation', () => {
    expect(toAuditError(new CanceledError('canceled')).kind).toBe('cancelled')
  })
})

describe('isAuditReport', () => {
  it('accepts a report and rejects other payloads', () => {
    expect(isAuditReport(makeReport())).toBe(true)
    expect(isAuditReport('<html></html>')).toBe(false)
    expect(isAuditReport({ status: 'ok' })).toBe(false)
  })
})
