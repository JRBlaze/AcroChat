import { afterEach, expect, test, vi } from 'vitest'
import { connect, type Display } from './broadcast'
import type { Public } from '../../engine/types'

class Stream {
  static recent: Stream
  constructor(readonly url: string) {
    Stream.recent = this
  }
  onmessage?: (e: { data: string }) => void
  onerror?: () => void
  close = vi.fn()
}
const start = vi.fn()
const close = vi.fn()
const param = {
  setValueAtTime: vi.fn(),
  linearRampToValueAtTime: vi.fn(),
  exponentialRampToValueAtTime: vi.fn(),
}
class Context {
  static state = 'running'
  state = Context.state
  currentTime = 1
  close = close
  createOscillator() {
    return { start, stop: vi.fn(), connect: vi.fn(), frequency: param }
  }
  createGain() {
    return { gain: param, connect: vi.fn() }
  }
}

function setup() {
  vi.useFakeTimers()
  vi.stubGlobal('AudioContext', Context)
  vi.stubGlobal('EventSource', Stream)
  const paint = vi.fn()
  const stop = connect(paint)
  return { paint, stop }
}

function push(
  phaseId: number,
  phase: Public['phase'],
  remainingMs = 30000,
  options: Partial<Display> = {},
  view: Partial<Public> = {},
) {
  Stream.recent.onmessage?.({
    data: JSON.stringify({
      version: 1,
      revision: phaseId,
      display: { hidden: false, volume: 50, ...options },
      view: { version: 1, phase, phaseId, remainingMs, results: [], ...view },
    }),
  })
}
afterEach(() => {
  vi.clearAllMocks()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  Context.state = 'running'
})
test('a heartbeat preserves the scene, stale messages cannot rewind, silent loss blanks and reconnects', () => {
  const { paint, stop } = setup()
  const first = Stream.recent
  expect(first.url).toBe('/events')
  push(3, 'writing')
  vi.advanceTimersByTime(9000)
  push(3, 'writing', 21000)
  push(2, 'reveal')
  vi.advanceTimersByTime(6000)
  expect(paint).toHaveBeenCalledTimes(2)
  vi.advanceTimersByTime(6000)
  expect(paint).toHaveBeenLastCalledWith(null)
  expect(first.close).toHaveBeenCalledOnce()
  vi.advanceTimersByTime(1500)
  expect(first).not.toBe(Stream.recent)
  push(1, 'voting')
  expect(paint).toHaveBeenLastCalledWith(expect.objectContaining({ revision: 1 }))
  expect(start).not.toHaveBeenCalled()
  Stream.recent.onerror?.()
  expect(paint).toHaveBeenLastCalledWith(null)
  stop()
  expect(vi.getTimerCount()).toBe(0)
})
test.each([
  'bad json',
  '{}',
  '{"version":1,"view":{}}',
  '{"version":1,"view":{"version":1}}',
  '{"version":1,"revision":1,"view":{"version":1},"display":{}}',
])('invalid frame fails closed and retries, %s', (data) => {
  const { paint, stop } = setup()
  Stream.recent.onmessage?.({ data })
  expect(paint).toHaveBeenCalledWith(null)
  vi.advanceTimersByTime(1500)
  push(1, 'lobby')
  expect(paint).toHaveBeenCalledTimes(2)
  stop()
})
test('one short effect per opening, warning, vote and winning reveal, even through extensions', () => {
  const { paint, stop } = setup()
  push(1, 'lobby')
  push(2, 'writing')
  push(2, 'writing', 10000)
  push(2, 'writing', 20000)
  push(2, 'writing', 9500)
  push(3, 'review')
  push(4, 'voting')
  push(4, 'voting', 2000, {}, { lastCall: true })
  push(5, 'results', 12000, {}, { results: [{ winner: true }] as Public['results'] })
  push(5, 'results', 9800)
  push(6, 'results')
  expect(start.mock.calls).toEqual([[1], [1], [1], [1.8]])
  expect(param.linearRampToValueAtTime).toHaveBeenLastCalledWith(0.095, 1.809)
  push(7, 'writing', 60000, { hidden: true })
  expect(paint).toHaveBeenLastCalledWith(null)
  expect(close).toHaveBeenCalledOnce()
  push(8, 'voting', 30000, { muted: true })
  push(9, 'writing', 30000, { volume: 0 })
  push(10, 'writing', 30000, {}, { paused: true })
  expect(start).toHaveBeenCalledTimes(4)
  stop()
})
test('audio denial never blocks the picture or queues a stale cue', () => {
  const { paint, stop } = setup()
  Context.state = 'suspended'
  push(1, 'reveal')
  push(2, 'writing')
  expect(close).toHaveBeenCalledOnce()
  vi.stubGlobal('AudioContext', undefined)
  push(3, 'voting')
  expect(start).not.toHaveBeenCalled()
  expect(paint).toHaveBeenCalledTimes(3)
  stop()
})
test('the delay gets a new ID without a second vote cue, and a redacted frame silences immediately', () => {
  const { paint, stop } = setup()
  push(2, 'review')
  push(3, 'voting')
  push(4, 'voting', 5000, {}, { lastCall: true })
  expect(start).toHaveBeenCalledOnce()
  Stream.recent.onmessage?.({
    data: JSON.stringify({ version: 1, revision: 5, display: { hidden: true }, view: { version: 1 } }),
  })
  expect(close).toHaveBeenCalledOnce()
  expect(paint).toHaveBeenLastCalledWith(null)
  push(6, 'writing')
  expect(start).toHaveBeenCalledOnce()
  stop()
})
