import { render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import LiveTraceModal from './LiveTraceModal'

const span = { id: 'span-1', agent: 'coder', repo: 'owner/repo', kind: 'manual' }

function mockStream(...chunks: string[]) {
  const encoder = new TextEncoder()
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk))
      controller.close()
    },
  })
  vi.stubGlobal('fetch', vi.fn(async () => new Response(body)))
}

describe('LiveTraceModal stream termination', () => {
  afterEach(() => vi.unstubAllGlobals())

  it.each(['', 'event: end\ndata: done'])('reports a disconnected stream if the response closes before a complete end event (tail: %j)', async tail => {
    mockStream('data: {"kind":"thinking","input_summary":"working"}\n\n', tail)

    render(<LiveTraceModal span={span} onClose={vi.fn()} />)

    expect(await screen.findByText(/disconnected/)).toBeInTheDocument()
    expect(screen.getByText('working')).toBeInTheDocument()
    expect(screen.queryByText('Run completed.')).not.toBeInTheDocument()
  })

  it('keeps a completed run completed when the response closes after its final event', async () => {
    mockStream('data: {"kind":"thinking","input_summary":"done"}\n\n', 'event: end\ndata: done\n\n')

    render(<LiveTraceModal span={span} onClose={vi.fn()} />)

    expect(await screen.findByText(/run completed/)).toBeInTheDocument()
    expect(screen.queryByText(/disconnected/)).not.toBeInTheDocument()
  })
})
