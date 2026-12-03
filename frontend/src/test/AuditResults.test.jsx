import { fireEvent, render, screen, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import AuditResults from '../components/AuditResults.jsx'
import { makeLinks, makePartialReport, makeReport, ROOT } from './fixtures.js'

describe('AuditResults', () => {
  it('renders a completed audit with the backend scores', () => {
    render(<AuditResults report={makeReport()} />)

    expect(screen.getByRole('img', { name: /Overall SEO score 69 out of 100, final/ })).toBeTruthy()
    expect(screen.getByText('Final score')).toBeTruthy()
    expect(screen.getByText('Crawl completed')).toBeTruthy()
    expect(screen.getByText('Weight: 30% of the overall score')).toBeTruthy()
    expect(screen.queryByText(/not a complete audit/)).toBeNull()
  })

  it('keeps a partial crawl visibly partial, even when the link score is 100', () => {
    render(<AuditResults report={makePartialReport()} />)

    expect(screen.getByText('Partial crawl')).toBeTruthy()
    expect(screen.getByText(/this is not a complete audit of the website/)).toBeTruthy()
    expect(screen.getByText('Provisional score')).toBeTruthy()
    expect(screen.getByText(/The limit of 100 HTTP requests was reached/)).toBeTruthy()

    const linkCard = screen.getByRole('article', { name: 'Broken internal links' })
    expect(within(linkCard).getByText('100')).toBeTruthy()
    expect(within(linkCard).getByText('Partial')).toBeTruthy()
  })

  it('shows N/A for null scores instead of zero', () => {
    const report = makeReport()
    report.overallScore = { ...report.overallScore, score: null, status: 'unavailable' }
    report.metrics[2] = { ...report.metrics[2], score: null, status: 'unavailable', evaluatedItems: 0, passingCount: 0 }
    render(<AuditResults report={report} />)

    expect(screen.getByRole('img', { name: 'Overall SEO score not available' })).toBeTruthy()
    const h1Card = screen.getByRole('article', { name: 'H1 heading quality' })
    expect(within(h1Card).getByText('N/A')).toBeTruthy()
    expect(within(h1Card).queryByRole('progressbar')).toBeNull()
  })

  it('still shows deterministic results when the AI failed', () => {
    const report = makeReport({
      aiRecommendations: { status: 'unavailable', code: 'AI_TIMEOUT', message: 'AI recommendations are unavailable because the Gemini request timed out.', validationIssues: [], recommendations: [] },
    })
    render(<AuditResults report={report} />)

    expect(screen.getByText('AI recommendations unavailable')).toBeTruthy()
    expect(screen.getByText(/the Gemini request timed out/)).toBeTruthy()
    expect(screen.getByText(/No substitute recommendations are generated/)).toBeTruthy()
    expect(screen.getByRole('img', { name: /Overall SEO score 69/ })).toBeTruthy()
    expect(screen.getAllByRole('article')).toHaveLength(5)
  })

  it('shows recommendations, their supporting evidence and discarded-output warnings', () => {
    const report = makeReport()
    report.aiRecommendations.validationIssues = [{ index: 1, code: 'UNKNOWN_FINDING_ID', message: 'The recommendation cited 1 finding ID(s) that were not supplied and was omitted.' }]
    render(<AuditResults report={report} />)

    expect(screen.getByText('Fix the broken link to /gone')).toBeTruthy()
    expect(screen.getByText('High priority')).toBeTruthy()
    expect(screen.getByText('Update or remove the link on the home page.')).toBeTruthy()
    expect(screen.getByText(/Some AI output was discarded/)).toBeTruthy()
    expect(screen.getByText(/was omitted\./)).toBeTruthy()
    expect(screen.getByText('The linked destination returned HTTP 404 (confirmed-missing).')).toBeTruthy()
  })

  it('renders website-derived HTML and unsafe URLs as plain text', () => {
    const attack = '<img src=x onerror="window.__xss = 1">'
    const report = makeReport()
    report.pages[0].metadata.title.text = attack
    report.pages[0].h1.headings = [attack]
    report.aiRecommendations.recommendations[0].title = attack
    report.internalLinks.push({
      url: 'javascript:alert(1)',
      responseUrl: null,
      status: null,
      outcome: null,
      result: 'unchecked',
      failureClassification: null,
      failureCode: null,
      sourcePages: ['data:text/html,<script>1</script>'],
    })
    const { container } = render(<AuditResults report={report} />)

    expect(container.querySelector('img')).toBeNull()
    expect(container.querySelector('script')).toBeNull()
    expect(screen.getAllByText(attack, { exact: false }).length).toBeGreaterThan(0)
    expect(window.__xss).toBeUndefined()
    expect([...container.querySelectorAll('a')].every((link) => /^https?:/.test(link.getAttribute('href')))).toBe(true)

    // Unsafe URLs render in the links table as text only.
    fireEvent.click(screen.getByRole('tab', { name: 'Broken internal links' }))
    expect(screen.getByText('javascript:alert(1)').closest('a')).toBeNull()
  })

  it('keeps a large internal-link table usable with paging, filtering and search', () => {
    const report = makeReport()
    report.internalLinks = [...makeLinks(300), ...makeReport().internalLinks.slice(2)]
    render(<AuditResults report={report} />)

    fireEvent.click(screen.getByRole('tab', { name: 'Broken internal links' }))
    const table = within(screen.getByRole('tabpanel')).getByRole('table')
    // 25 rows + the header row, with the broken link listed first.
    expect(within(table).getAllByRole('row')).toHaveLength(26)
    expect(within(within(table).getAllByRole('row')[1]).getByText('Broken')).toBeTruthy()
    expect(screen.getByText('Showing 1–25 of 301')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Next' }))
    expect(screen.getByText('Showing 26–50 of 301')).toBeTruthy()

    fireEvent.change(screen.getByLabelText('Filter by outcome'), { target: { value: 'broken' } })
    expect(screen.getByText('Showing 1–1 of 1')).toBeTruthy()
    expect(screen.getByText('2 source pages')).toBeTruthy()

    fireEvent.change(screen.getByLabelText('Filter by outcome'), { target: { value: 'all' } })
    fireEvent.change(screen.getByLabelText('Search destinations and source pages'), { target: { value: 'page-299' } })
    expect(screen.getByText('Showing 1–1 of 1')).toBeTruthy()
  })

  it('shows page evidence for the metadata metric with lengths and expected ranges', () => {
    render(<AuditResults report={makeReport()} />)

    fireEvent.click(screen.getByRole('tab', { name: 'Title and meta description' }))
    expect(screen.getByText(/Length: 5 characters \(expected 30–60\)/)).toBeTruthy()
    expect(screen.getByText(/Length: 80 characters \(expected 70–160\)/)).toBeTruthy()

    fireEvent.change(screen.getByLabelText('Filter by result'), { target: { value: 'fail' } })
    const panel = within(screen.getByRole('tabpanel'))
    expect(panel.queryByText(ROOT)).toBeNull()
    expect(panel.getByText('https://site.test/about')).toBeTruthy()
  })
})
