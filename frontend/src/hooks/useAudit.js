import { useCallback, useEffect, useRef, useState } from 'react'
import { CANCELLED_ERROR, requestAudit, toAuditError } from '../api/auditApi.js'

// Owns the audit request lifecycle. status is one of:
// 'idle' | 'loading' | 'success' | 'error' | 'cancelled'
export function useAudit() {
  const [state, setState] = useState({ status: 'idle', report: null, error: null })
  // The controller of the request in flight (or null). Being a ref, it blocks a second
  // submission immediately, before React has re-rendered the disabled button.
  const controllerRef = useRef(null)

  const start = useCallback(async (url) => {
    if (controllerRef.current) return

    const controller = new AbortController()
    controllerRef.current = controller
    setState({ status: 'loading', report: null, error: null })

    try {
      const report = await requestAudit(url, controller.signal)
      if (controllerRef.current !== controller) return
      setState({ status: 'success', report, error: null })
    } catch (err) {
      // A cancelled or obsolete request has already been replaced in the ref: ignore it.
      if (controllerRef.current !== controller) return
      setState({ status: 'error', report: null, error: toAuditError(err) })
    } finally {
      if (controllerRef.current === controller) controllerRef.current = null
    }
  }, [])

  const cancel = useCallback(() => {
    const controller = controllerRef.current
    if (!controller) return
    controllerRef.current = null
    controller.abort()
    setState({ status: 'cancelled', report: null, error: CANCELLED_ERROR })
  }, [])

  // Leaving the page cancels the request so the backend can stop crawling.
  useEffect(() => () => {
    controllerRef.current?.abort()
    controllerRef.current = null
  }, [])

  return { ...state, isLoading: state.status === 'loading', start, cancel }
}
