import { useState } from 'react'
import { Badge, SafeLink } from './common.jsx'

// Length rules from the backend metadata metric (see the Methodology section).
const TITLE_RANGE = [30, 60]
const DESCRIPTION_RANGE = [70, 160]

const CANONICAL_WARNINGS = {
  'canonical-missing': 'No canonical link found',
  'canonical-duplicate': 'More than one canonical link',
  'canonical-malformed': 'A canonical link could not be parsed as a URL',
  'canonical-non-self-referencing': 'Canonical points to a different URL than this page',
}

function Row({ label, children }) {
  return (
    <div className="sm:grid sm:grid-cols-[10rem_1fr] sm:gap-3">
      <dt className="text-sm font-medium text-slate-700">{label}</dt>
      <dd className="break-words text-sm text-slate-900">{children}</dd>
    </div>
  )
}

function LengthCheck({ field, range }) {
  const ok = field.present && field.hasText && field.lengthValid
  return (
    <>
      {field.hasText ? (
        <span>“{field.text}”</span>
      ) : (
        <em className="text-slate-700">{field.present ? 'Present but empty' : 'Missing'}</em>
      )}
      <span className="mt-1 flex flex-wrap items-center gap-2 text-slate-700">
        <span>Length: {field.length} characters (expected {range[0]}–{range[1]})</span>
        <Badge tone={ok ? 'success' : 'danger'}>{ok ? 'Pass' : 'Fail'}</Badge>
        {field.tagCount > 1 && <Badge tone="warning">{field.tagCount} tags found; only the first is evaluated</Badge>}
      </span>
    </>
  )
}

function MetadataDetails({ evidence }) {
  return (
    <dl className="space-y-2">
      <Row label="Title"><LengthCheck field={evidence.title} range={TITLE_RANGE} /></Row>
      <Row label="Meta description"><LengthCheck field={evidence.description} range={DESCRIPTION_RANGE} /></Row>
    </dl>
  )
}

function H1Details({ evidence }) {
  return (
    <dl className="space-y-2">
      <Row label="H1 count">{evidence.headingCount} (expected exactly one non-empty H1)</Row>
      <Row label="Headings">
        {evidence.headings.length === 0 ? (
          <em className="text-slate-700">None found</em>
        ) : (
          <ol className="list-decimal pl-5">
            {evidence.headings.map((heading, index) => (
              <li key={index}>{heading === '' ? <em className="text-slate-700">(empty)</em> : heading}</li>
            ))}
          </ol>
        )}
      </Row>
    </dl>
  )
}

function IndexabilityDetails({ evidence }) {
  return (
    <dl className="space-y-2">
      <Row label="Result">
        {evidence.indexability === 'noindex' ? 'A noindex directive applies to this page' : 'No blocking directive found'}
      </Row>
      <Row label="Robots meta tags">
        {evidence.metaDirectives.length === 0 ? (
          <em className="text-slate-700">None found</em>
        ) : (
          <ul>
            {evidence.metaDirectives.map((directive, index) => (
              <li key={index}><span className="font-mono">{directive.name}: {directive.content}</span></li>
            ))}
          </ul>
        )}
      </Row>
      <Row label="X-Robots-Tag header">
        {evidence.xRobotsTag ? <span className="font-mono">{evidence.xRobotsTag}</span> : <em className="text-slate-700">Not set</em>}
      </Row>
      <Row label="Canonical">
        {evidence.canonical.length === 0 ? (
          <em className="text-slate-700">No canonical link found</em>
        ) : (
          <ul>
            {evidence.canonical.map((canonical, index) => (
              <li key={index}>
                {canonical.url ? <SafeLink url={canonical.url} /> : <span className="font-mono">{canonical.href ?? '(no href)'}</span>}
              </li>
            ))}
          </ul>
        )}
      </Row>
      <Row label="Canonical warnings">
        {evidence.canonicalAnomalies.length === 0 ? (
          'None'
        ) : (
          <ul className="list-disc pl-5">
            {evidence.canonicalAnomalies.map((code) => (
              <li key={code}>{CANONICAL_WARNINGS[code] ?? code}</li>
            ))}
          </ul>
        )}
        <span className="block text-xs text-slate-600">Canonical warnings do not change the score.</span>
      </Row>
    </dl>
  )
}

function StructuredDataDetails({ evidence }) {
  const otherTypes = evidence.discoveredTypes.filter((entry) => !entry.recognised).map((entry) => entry.type)
  return (
    <dl className="space-y-2">
      <Row label="JSON-LD scripts">{evidence.jsonLdScriptCount}</Row>
      <Row label="Recognised types">
        {evidence.recognisedTypes.length === 0 ? (
          <em className="text-slate-700">None</em>
        ) : (
          <span className="flex flex-wrap gap-1">
            {evidence.recognisedTypes.map((type) => <Badge key={type} tone="info">{type}</Badge>)}
          </span>
        )}
      </Row>
      {otherTypes.length > 0 && <Row label="Not recognised">{otherTypes.join(', ')}</Row>}
      <Row label="Malformed scripts">
        {evidence.malformedScripts.length === 0
          ? 'None'
          : evidence.malformedScripts.map((index) => `Script #${index} contains malformed JSON`).join('; ')}
      </Row>
    </dl>
  )
}

// metric id -> where the page's evidence lives on each report.pages entry, and how to show it.
const PAGE_METRICS = {
  metadata: { field: 'metadata', Details: MetadataDetails },
  h1_quality: { field: 'h1', Details: H1Details },
  indexability_signals: { field: 'indexability', Details: IndexabilityDetails },
  structured_data: { field: 'structuredData', Details: StructuredDataDetails },
}

export default function PageEvidence({ metric, pages }) {
  const [filter, setFilter] = useState('all')
  const [query, setQuery] = useState('')
  const config = PAGE_METRICS[metric.id]
  if (!config) return null
  const { field, Details } = config

  const rows = pages.filter((page) => page[field]).map((page) => ({ url: page.url, evidence: page[field] }))
  const needle = query.trim().toLowerCase()
  const visible = rows.filter((row) =>
    (filter === 'all' || (filter === 'pass') === row.evidence.passed) && row.url.toLowerCase().includes(needle),
  )

  return (
    <div>
      <p className="text-sm text-slate-700">
        {rows.length} analysed page(s) evaluated.
        {metric.unknownCount > 0 && ` ${metric.unknownCount} further page(s) were discovered but not analysed, so there is no evidence for them.`}
      </p>
      <div className="mt-3 flex flex-col gap-3 sm:flex-row">
        <div className="flex-1">
          <label htmlFor={`${metric.id}-search`} className="sr-only">Search pages by URL</label>
          <input
            id={`${metric.id}-search`}
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search pages by URL"
            className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm placeholder:text-slate-500 focus:outline-2 focus:outline-offset-2 focus:outline-blue-600"
          />
        </div>
        <div>
          <label htmlFor={`${metric.id}-filter`} className="sr-only">Filter by result</label>
          <select
            id={`${metric.id}-filter`}
            value={filter}
            onChange={(event) => setFilter(event.target.value)}
            className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm focus:outline-2 focus:outline-offset-2 focus:outline-blue-600"
          >
            <option value="all">All results</option>
            <option value="fail">Failing only</option>
            <option value="pass">Passing only</option>
          </select>
        </div>
      </div>

      {visible.length === 0 ? (
        <p className="mt-4 text-sm text-slate-700">No pages match the current filter.</p>
      ) : (
        <ul className="mt-4 space-y-3">
          {visible.map((row) => (
            <li key={row.url} className="rounded-lg border border-slate-200 p-4">
              <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
                <SafeLink url={row.url} />
                <Badge tone={row.evidence.passed ? 'success' : 'danger'}>{row.evidence.passed ? 'Pass' : 'Fail'}</Badge>
              </div>
              <Details evidence={row.evidence} />
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
