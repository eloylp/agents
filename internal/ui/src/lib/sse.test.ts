import { afterEach, describe, expect, it, vi } from 'vitest'
import { dispatchSSEBlockForTest, openAuthenticatedSSE } from './sse'

describe('dispatchSSEBlockForTest', () => {
  it('dispatches message data blocks', () => {
    const onMessage = vi.fn()

    dispatchSSEBlockForTest('data: {"ok":true}', { onMessage })

    expect(onMessage).toHaveBeenCalledWith('{"ok":true}')
  })

  it('dispatches named events separately from normal messages', () => {
    const onMessage = vi.fn()
    const onEvent = vi.fn()

    dispatchSSEBlockForTest('event: end\ndata: done', { onMessage, onEvent })

    expect(onMessage).not.toHaveBeenCalled()
    expect(onEvent).toHaveBeenCalledWith('end', 'done')
  })

  it('joins multiline data payloads', () => {
    const onMessage = vi.fn()

    dispatchSSEBlockForTest('data: first\ndata: second', { onMessage })

    expect(onMessage).toHaveBeenCalledWith('first\nsecond')
  })
})

describe('openAuthenticatedSSE', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('dispatches complete frames across chunks, drops an incomplete tail, and notifies on EOF', async () => {
    const encoder = new TextEncoder()
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode('data: one\n'))
        controller.enqueue(encoder.encode('\nevent: end\ndata: incomplete'))
        controller.close()
      },
    })
    vi.stubGlobal('fetch', vi.fn(async () => new Response(body)))
    const onMessage = vi.fn()
    const onEvent = vi.fn()
    const onError = vi.fn()
    const onClose = vi.fn()
    await new Promise<void>(resolve => {
      openAuthenticatedSSE('/trace', {
        onMessage,
        onEvent,
        onError,
        onClose: () => { onClose(); resolve() },
      })
    })

    expect(onMessage).toHaveBeenCalledExactlyOnceWith('one')
    expect(onEvent).not.toHaveBeenCalled()
    expect(onError).not.toHaveBeenCalled()
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('does not emit a close or error notification after the caller closes the connection', async () => {
    let finishRead!: (result: ReadableStreamReadResult<Uint8Array>) => void
    const pendingRead = new Promise<ReadableStreamReadResult<Uint8Array>>(resolve => { finishRead = resolve })
    const read = vi.fn(() => pendingRead)
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true,
      body: { getReader: () => ({ read }) },
    })))
    const onClose = vi.fn()
    const onError = vi.fn()
    const connection = openAuthenticatedSSE('/trace', { onClose, onError })
    await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(1))

    connection.close()
    finishRead({ done: true, value: undefined })
    await pendingRead
    await Promise.resolve()

    expect(onClose).not.toHaveBeenCalled()
    expect(onError).not.toHaveBeenCalled()
  })

})
