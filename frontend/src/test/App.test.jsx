import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import App from '../App.jsx'
import { requestAudit } from '../api/auditApi.js'
import { makeReport } from './fixtures.js'

// Only the network call is replaced; error mapping stays real.
vi.mock('../api/auditApi.js', async (importOriginal) => ({
  ...(await importOriginal()),
  requestAudit: vi.fn(),
}))

const enterUrl = (value) => fireEvent.change(screen.getByLabelText('Website URL'), { target: { value } })
const submit = () => fireEvent.submit(screen.getByRole('button', { name: /Run Audit|Running audit/ }).closest('form'))

describe('App', () => {
  beforeEach(() => {
    requestAudit.mockReset()
  })

  it('shows the empty state first', () => {
    render(<App />)
    expect(screen.getByText('Audit a website in one step')).toBeTruthy()
  })

  it('rejects invalid URLs without calling the API', () => {
    render(<App />)

    submit()
    expect(screen.getByRole('alert').textContent).toMatch(/Enter a website URL/)

    enterUrl('example.com')
    submit()
    expect(screen.getByRole('alert').textContent).toMatch(/full URL including https/)

    enterUrl('ftp://example.com')
    submit()
    expect(screen.getByRole('alert').textContent).toMatch(/Only http and https/)

    expect(requestAudit).not.toHaveBeenCalled()
  })

  it('sends only the trimmed URL and renders the report', async () => {
    requestAudit.mockResolvedValue(makeReport())
    render(<App />)

    enterUrl('  https://site.test  ')
    submit()

    expect(await screen.findByText('Audit results')).toBeTruthy()
    expect(requestAudit).toHaveBeenCalledTimes(1)
    expect(requestAudit.mock.calls[0][0]).toBe('https://site.test')
  })

  it('prevents duplicate submissions while an audit is running', async () => {
    requestAudit.mockReturnValue(new Promise(() => {}))
    render(<App />)

    enterUrl('https://site.test')
    submit()
    submit()
    submit()

    expect(requestAudit).toHaveBeenCalledTimes(1)
    expect(await screen.findByText('Audit in progress…')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Running audit…' }).disabled).toBe(true)
  })

  it('cancels the request, ignores its late result and allows a new audit', async () => {
    let signal
    let resolveFirst
    requestAudit.mockImplementationOnce((url, abortSignal) => {
      signal = abortSignal
      return new Promise((resolve) => { resolveFirst = resolve })
    })
    render(<App />)

    enterUrl('https://site.test')
    submit()
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }))

    expect(signal.aborted).toBe(true)
    expect(screen.getByText('Audit cancelled')).toBeTruthy()

    await act(async () => resolveFirst(makeReport()))
    expect(screen.queryByText('Audit results')).toBeNull()

    requestAudit.mockResolvedValueOnce(makeReport())
    submit()
    await waitFor(() => expect(screen.getByText('Audit results')).toBeTruthy())
  })

  it('shows an API failure as an error and keeps the form usable', async () => {
    requestAudit.mockRejectedValue(new Error('boom'))
    render(<App />)

    enterUrl('https://site.test')
    submit()

    expect((await screen.findByRole('alert')).textContent).toMatch(/Something went wrong/)
    expect(screen.getByRole('button', { name: 'Run Audit' }).disabled).toBe(false)
  })
})
