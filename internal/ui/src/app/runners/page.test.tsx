import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}))

import RunnersPage from './page'

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(r => { resolve = r })
  return { promise, resolve }
}

function ok(value: unknown): Response {
  return { ok: true, json: async () => value } as Response
}

function runner(repo: string, status: string = 'running') {
  return {
    id: repo === 'new/repo' ? 2 : 1,
    event_id: repo,
    kind: 'pull_request.opened',
    repo,
    number: 1,
    status,
    enqueued_at: '2026-08-10T00:00:00Z',
  }
}

function page(repo: string, status?: string) {
  return ok({ runners: [runner(repo, status)], total: 1, limit: 50, offset: 0 })
}

function mockRunners(getPage: (url: URL, init?: RequestInit) => Promise<Response>) {
  return vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), 'http://localhost')
    if (url.pathname === '/runners') return getPage(url, init)
    if (url.pathname === '/workspaces') return Promise.resolve(ok([
      { id: 'default', name: 'Default' }, { id: 'second', name: 'Second' },
    ]))
    if (url.pathname === '/repos') return Promise.resolve(ok([]))
    return Promise.reject(new Error('Unexpected request: ' + url))
  })
}

describe('<RunnersPage /> polling', () => {
  beforeEach(() => localStorage.clear())
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('does not replace the current workspace rows or emit a stale failure when an old request finishes', async () => {
    const old = deferred<Response>()
    vi.stubGlobal('fetch', mockRunners(url =>
      url.searchParams.get('workspace') === 'second'
        ? Promise.resolve(page('new/repo'))
        : old.promise,
    ))

    render(<RunnersPage />)
    await screen.findByRole('option', { name: 'Second' })
    fireEvent.change(screen.getByTitle('Workspace'), { target: { value: 'second' } })
    expect(await screen.findByText('new/repo')).toBeInTheDocument()

    // Deliberately complete an obsolete request even if fetch was aborted.
    await act(async () => old.resolve(page('old/repo', 'error')))

    expect(screen.getByText('new/repo')).toBeInTheDocument()
    expect(screen.queryByText('old/repo')).not.toBeInTheDocument()
    expect(screen.queryByText(/Runner failed:/)).not.toBeInTheDocument()
  })

  it('ignores a stale request failure after switching the status filter', async () => {
    const old = deferred<Response>()
    vi.stubGlobal('fetch', mockRunners(url =>
      url.searchParams.get('status') === 'running'
        ? Promise.resolve(page('new/repo'))
        : old.promise,
    ))

    render(<RunnersPage />)
    fireEvent.click(screen.getByRole('button', { name: 'running' }))
    expect(await screen.findByText('new/repo')).toBeInTheDocument()

    await act(async () => old.resolve({ ok: false, status: 503 } as Response))

    expect(screen.getByText('new/repo')).toBeInTheDocument()
    expect(screen.queryByText(/Error loading runners:/)).not.toBeInTheDocument()
  })

  it('keeps the new page size and rows when an earlier page request finishes last', async () => {
    const stalePage = deferred<Response>()
    const list = vi.fn()
      .mockResolvedValueOnce(ok({ runners: [runner('old/repo')], total: 100, limit: 50, offset: 0 }))
      .mockReturnValueOnce(stalePage.promise)
      .mockResolvedValueOnce(ok({ runners: [runner('new/repo')], total: 100, limit: 25, offset: 0 }))
    vi.stubGlobal('fetch', mockRunners(list))

    render(<RunnersPage />)
    expect(await screen.findByText('old/repo')).toBeInTheDocument()
    fireEvent.click(screen.getAllByRole('button', { name: 'Next' })[0])
    expect(list.mock.calls[1][0].searchParams.get('offset')).toBe('50')
    const pageSize = screen.getAllByRole('combobox').find(select => (select as HTMLSelectElement).value === '50')!
    fireEvent.change(pageSize, { target: { value: '25' } })
    expect(await screen.findByText('new/repo')).toBeInTheDocument()
    expect(list.mock.calls[2][0].searchParams.get('offset')).toBe('0')

    await act(async () => stalePage.resolve(ok({ runners: [runner('stale/repo')], total: 200, limit: 50, offset: 50 })))
    expect(screen.getByText('new/repo')).toBeInTheDocument()
    expect(screen.queryByText('stale/repo')).not.toBeInTheDocument()
    expect(screen.getAllByText('1-25 of 100')).toHaveLength(2)
  })

  it('lets slow polls finish and resumes polling without overlapping their requests', async () => {
    vi.useFakeTimers()
    const first = deferred<Response>()
    const next = deferred<Response>()
    const requests = vi.fn()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(next.promise)
    vi.stubGlobal('fetch', mockRunners(requests))

    render(<RunnersPage />)
    await act(async () => vi.advanceTimersByTimeAsync(6000))
    expect(requests).toHaveBeenCalledTimes(1)
    expect(screen.getByText('Loading...')).toBeInTheDocument()

    await act(async () => first.resolve(page('old/repo')))
    expect(screen.getByText('old/repo')).toBeInTheDocument()

    await act(async () => vi.advanceTimersByTimeAsync(2000))
    expect(requests).toHaveBeenCalledTimes(2)
    await act(async () => next.resolve(page('new/repo')))
    expect(screen.getByText('new/repo')).toBeInTheDocument()
    expect(screen.queryByText('old/repo')).not.toBeInTheDocument()
  })

  it('recovers from a poll that never settles without letting it overwrite a later response', async () => {
    vi.useFakeTimers()
    const hung = deferred<Response>()
    const list = vi.fn()
      .mockReturnValueOnce(hung.promise)
      .mockResolvedValue(page('new/repo'))
    vi.stubGlobal('fetch', mockRunners(list))

    render(<RunnersPage />)
    await act(async () => vi.advanceTimersByTimeAsync(29_000))
    expect(list).toHaveBeenCalledTimes(1)
    expect(screen.getByText('Loading...')).toBeInTheDocument()

    await act(async () => vi.advanceTimersByTimeAsync(2000))
    expect(list).toHaveBeenCalledTimes(2)
    expect(list.mock.calls[0][1].signal.aborted).toBe(true)
    expect(screen.getByText('new/repo')).toBeInTheDocument()
    expect(screen.queryByText(/Error loading runners:/)).not.toBeInTheDocument()

    await act(async () => hung.resolve(page('stale/repo')))
    expect(screen.getByText('new/repo')).toBeInTheDocument()
    expect(screen.queryByText('stale/repo')).not.toBeInTheDocument()
  })

  it('refreshes the currently selected workspace after a pending delete completes', async () => {
    const deleted = deferred<Response>()
    const stale = deferred<Response>()
    const list = vi.fn()
      .mockResolvedValueOnce(page('old/repo'))
      .mockReturnValueOnce(stale.promise)
      .mockResolvedValueOnce(page('new/repo'))
    const mock = mockRunners(list)
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) =>
      init?.method === 'DELETE' ? deleted.promise : mock(input, init),
    )
    vi.stubGlobal('fetch', fetchMock)

    render(<RunnersPage />)
    expect(await screen.findByText('old/repo')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }))
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Delete' }))
    expect(fetchMock).toHaveBeenCalledWith('/runners/1', { method: 'DELETE' })

    fireEvent.change(screen.getByTitle('Workspace'), { target: { value: 'second' } })
    expect(list).toHaveBeenCalledTimes(2)
    expect(screen.queryByText('old/repo')).not.toBeInTheDocument()

    await act(async () => deleted.resolve({ ok: true } as Response))
    expect(await screen.findByText('new/repo')).toBeInTheDocument()
    expect(list).toHaveBeenCalledTimes(3)
    expect(list.mock.calls[2][0].searchParams.get('workspace')).toBe('second')
    expect(list.mock.calls[1][1].signal.aborted).toBe(true)

    await act(async () => stale.resolve(page('stale/repo')))
    expect(screen.getByText('new/repo')).toBeInTheDocument()
    expect(screen.queryByText('stale/repo')).not.toBeInTheDocument()
  })

  it('aborts the pending request and stops polling on unmount', async () => {
    vi.useFakeTimers()
    const pending = deferred<Response>()
    const list = vi.fn().mockReturnValue(pending.promise)
    vi.stubGlobal('fetch', mockRunners(list))
    const { unmount } = render(<RunnersPage />)
    expect(list).toHaveBeenCalledTimes(1)
    const signal = list.mock.calls[0][1].signal as AbortSignal

    unmount()
    expect(signal.aborted).toBe(true)
    await act(async () => {
      pending.resolve(page('old/repo', 'error'))
      await vi.advanceTimersByTimeAsync(6000)
    })
    expect(list).toHaveBeenCalledTimes(1)
  })
})
