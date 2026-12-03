import { useMemo, useState } from 'react'
import { Badge, SafeLink } from './common.jsx'

const PAGE_SIZE = 25

const RESULTS = {
  broken: { label: 'Broken', tone: 'danger', order: 0 },
  unknown: { label: 'Unknown', tone: 'warning', order: 1 },
  unchecked: { label: 'Unchecked', tone: 'neutral', order: 2 },
  healthy: { label: 'Healthy', tone: 'success', order: 3 },
}
const orderOf = (link) => RESULTS[link.result]?.order ?? 4

const CLASSIFICATIONS = {
  'confirmed-missing': 'Confirmed missing (404/410)',
  'access-restricted': 'Access restricted (401/403); may be intentional or bot-blocking',
  'rate-limited': 'Rate limited (429); may be temporary',
  'server-error': 'Server error (5xx); may be temporary',
  'client-error': 'Client error (4xx)',
}

// Every discovered internal destination, with problems listed first. Filtering and paging
// only change what is visible at once; nothing is dropped from the evidence.
export default function InternalLinksTable({ links }) {
  const [filter, setFilter] = useState('all')
  const [query, setQuery] = useState('')
  const [page, setPage] = useState(0)

  const counts = useMemo(() => {
    const result = { all: links.length }
    for (const link of links) result[link.result] = (result[link.result] ?? 0) + 1
    return result
  }, [links])

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase()
    return links
      .filter((link) => filter === 'all' || link.result === filter)
      .filter((link) =>
        needle === '' ||
        link.url.toLowerCase().includes(needle) ||
        (link.responseUrl ?? '').toLowerCase().includes(needle) ||
        link.sourcePages.some((source) => source.toLowerCase().includes(needle)),
      )
      .map((link, index) => ({ link, index }))
      .sort((a, b) => orderOf(a.link) - orderOf(b.link) || a.index - b.index)
      .map((item) => item.link)
  }, [links, filter, query])

  const pageCount = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE))
  const currentPage = Math.min(page, pageCount - 1)
  const start = currentPage * PAGE_SIZE
  const visible = filtered.slice(start, start + PAGE_SIZE)

  return (
    <div>
      <p className="text-sm text-slate-700">
        <strong>Broken</strong>: final HTTP 4xx/5xx. <strong>Healthy</strong>: final HTTP 2xx. <strong>Unknown</strong>: no conclusive HTTP outcome (blocked, timed out, other redirect or status). <strong>Unchecked</strong>: discovered but never requested.
      </p>

      <div className="mt-3 flex flex-col gap-3 sm:flex-row">
        <div className="flex-1">
          <label htmlFor="links-search" className="sr-only">Search destinations and source pages</label>
          <input
            id="links-search"
            type="search"
            value={query}
            onChange={(event) => { setQuery(event.target.value); setPage(0) }}
            placeholder="Search destinations or source pages"
            className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm placeholder:text-slate-500 focus:outline-2 focus:outline-offset-2 focus:outline-blue-600"
          />
        </div>
        <div>
          <label htmlFor="links-filter" className="sr-only">Filter by outcome</label>
          <select
            id="links-filter"
            value={filter}
            onChange={(event) => { setFilter(event.target.value); setPage(0) }}
            className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm focus:outline-2 focus:outline-offset-2 focus:outline-blue-600"
          >
            <option value="all">All outcomes ({counts.all})</option>
            {Object.entries(RESULTS).map(([key, { label }]) => (
              <option key={key} value={key}>{label} ({counts[key] ?? 0})</option>
            ))}
          </select>
        </div>
      </div>

      {filtered.length === 0 ? (
        <p className="mt-4 text-sm text-slate-700">No destinations match the current filter.</p>
      ) : (
        <>
          {/* tabIndex makes the scrollable region reachable by keyboard */}
          <div className="mt-4 overflow-x-auto rounded-lg border border-slate-200" tabIndex={0} role="region" aria-label="Internal link destinations table">
            <table className="w-full min-w-[44rem] text-left text-sm">
              <caption className="sr-only">Internal link destinations, with problems listed first</caption>
              <thead className="bg-slate-50 text-xs uppercase text-slate-600">
                <tr>
                  <th scope="col" className="px-3 py-2">Destination</th>
                  <th scope="col" className="px-3 py-2">Outcome</th>
                  <th scope="col" className="px-3 py-2">HTTP status</th>
                  <th scope="col" className="px-3 py-2">Details</th>
                  <th scope="col" className="px-3 py-2">Source pages</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {visible.map((link) => {
                  const meta = RESULTS[link.result] ?? { label: String(link.result), tone: 'neutral' }
                  return (
                    <tr key={link.url} className="align-top">
                      <td className="max-w-xs px-3 py-3"><SafeLink url={link.url} /></td>
                      <td className="px-3 py-3"><Badge tone={meta.tone}>{meta.label}</Badge></td>
                      <td className="px-3 py-3 font-mono">{link.status ?? '—'}</td>
                      <td className="max-w-xs px-3 py-3 text-slate-700">
                        {link.failureClassification && <p>{CLASSIFICATIONS[link.failureClassification] ?? link.failureClassification}</p>}
                        {link.result !== 'healthy' && link.result !== 'broken' && (
                          <p>Outcome: {link.outcome ?? 'not requested'}{link.failureCode ? ` (${link.failureCode})` : ''}</p>
                        )}
                        {link.responseUrl && link.responseUrl !== link.url && (
                          <p>Response URL: <SafeLink url={link.responseUrl} /></p>
                        )}
                      </td>
                      <td className="max-w-xs px-3 py-3">
                        <details open={link.result === 'broken' && link.sourcePages.length <= 5}>
                          <summary className="cursor-pointer text-blue-700">
                            {link.sourcePages.length} source page{link.sourcePages.length === 1 ? '' : 's'}
                          </summary>
                          <ul className="mt-1 space-y-1">
                            {link.sourcePages.map((source) => (
                              <li key={source}><SafeLink url={source} /></li>
                            ))}
                          </ul>
                        </details>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>

          <div className="mt-3 flex flex-wrap items-center justify-between gap-3 text-sm text-slate-700">
            <p aria-live="polite">
              Showing {start + 1}–{start + visible.length} of {filtered.length}
            </p>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setPage(currentPage - 1)}
                disabled={currentPage === 0}
                className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 font-medium disabled:cursor-not-allowed disabled:text-slate-500"
              >
                Previous
              </button>
              <span>Page {currentPage + 1} of {pageCount}</span>
              <button
                type="button"
                onClick={() => setPage(currentPage + 1)}
                disabled={currentPage >= pageCount - 1}
                className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 font-medium disabled:cursor-not-allowed disabled:text-slate-500"
              >
                Next
              </button>
            </div>
          </div>
        </>
      )}
    </div>
  )
}
