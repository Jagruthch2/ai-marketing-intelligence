import { useState } from 'react'
import { validateUrl } from '../utils/validateUrl.js'

export default function AuditForm({ onSubmit, onCancel, isLoading }) {
  const [url, setUrl] = useState('')
  const [error, setError] = useState(null)

  function handleSubmit(event) {
    event.preventDefault()
    if (isLoading) return
    const result = validateUrl(url)
    if (result.error) {
      setError(result.error)
      return
    }
    setError(null)
    onSubmit(result.url)
  }

  return (
    <form onSubmit={handleSubmit} noValidate className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm sm:p-6">
      <label htmlFor="audit-url" className="block text-sm font-semibold text-slate-900">
        Website URL
      </label>
      <div className="mt-2 flex flex-col gap-3 sm:flex-row">
        <input
          id="audit-url"
          name="url"
          type="text"
          inputMode="url"
          autoComplete="url"
          spellCheck={false}
          placeholder="https://example.com/"
          value={url}
          disabled={isLoading}
          onChange={(event) => {
            setUrl(event.target.value)
            if (error) setError(null)
          }}
          aria-invalid={error ? 'true' : 'false'}
          aria-describedby={error ? 'audit-url-error audit-url-help' : 'audit-url-help'}
          className={`min-w-0 flex-1 rounded-lg border px-3 py-2.5 text-slate-900 placeholder:text-slate-500 focus:outline-2 focus:outline-offset-2 focus:outline-blue-600 disabled:bg-slate-100 disabled:text-slate-600 ${error ? 'border-red-500' : 'border-slate-300'}`}
        />
        <div className="flex gap-3">
          <button
            type="submit"
            disabled={isLoading}
            className="rounded-lg bg-blue-700 px-5 py-2.5 font-semibold text-white hover:bg-blue-800 focus:outline-2 focus:outline-offset-2 focus:outline-blue-600 disabled:cursor-not-allowed disabled:bg-slate-400"
          >
            {isLoading ? 'Running audit…' : 'Run Audit'}
          </button>
          {isLoading && (
            <button
              type="button"
              onClick={onCancel}
              className="rounded-lg border border-slate-300 bg-white px-5 py-2.5 font-semibold text-slate-800 hover:bg-slate-50 focus:outline-2 focus:outline-offset-2 focus:outline-blue-600"
            >
              Cancel
            </button>
          )}
        </div>
      </div>
      {error && (
        <p id="audit-url-error" role="alert" className="mt-2 text-sm font-medium text-red-700">
          {error}
        </p>
      )}
      <p id="audit-url-help" className="mt-2 text-sm text-slate-600">
        Enter a full public http(s) address, starting with https:// or http://. Private and local addresses are blocked for safety.
      </p>
    </form>
  )
}
