import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { Public, Outcome } from '../../engine/types'
import Stage, { type Display } from './Stage'

const view: Public = {
  version: 1,
  revision: 1,
  phaseId: 1,
  phase: 'lobby',
  paused: false,
  nowMs: 0,
  deadlineMs: null,
  remainingMs: 0,
  durationMs: 0,
  lastCall: false,
  round: 1,
  rounds: 2,
  title: 'Setup',
  question: 'Why did the stream go offline?',
  letters: 'CAR',
  category: 'Stream trouble',
  practice: false,
  finale: false,
  tiebreak: false,
  finalists: [],
  notice: '',
  previous: [],
  choices: [],
  chooser: '',
  entries: 0,
  votes: 0,
  ballot: [],
  results: [],
  standings: [],
  champions: [],
  recap: [],
}
const display: Display = { compact: false, muted: true, hidden: false, volume: 40, reduced: false }
const winner: Outcome = {
  name: 'Mira',
  text: 'Cat Ate Router',
  number: 2,
  winner: true,
  votes: 1,
  points: 11,
  base: 6,
  top: 2,
  follow: 1,
  speed: 1,
  prediction: 1,
}
const other: Outcome = {
  name: 'Theo',
  text: 'Computer Ate RAM',
  number: 1,
  winner: false,
  votes: 0,
  points: 0,
  base: 0,
  top: 0,
  follow: 0,
  speed: 0,
  prediction: 0,
}
const timed = { durationMs: 60000, remainingMs: 60000 }
function draw(part: Partial<Public>, settings: Partial<Display> = {}) {
  return <Stage view={{ ...view, ...part }} display={{ ...display, ...settings }} />
}
beforeEach(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(private cb: () => void) {}
      observe() {
        this.cb()
      }
      disconnect() {}
    },
  )
  Object.defineProperty(document, 'fonts', { value: { ready: Promise.resolve() }, configurable: true })
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  Reflect.deleteProperty(document, 'fonts')
})
test('the lobby teaches the command with different words and gives no answer away', () => {
  const { container, rerender } = render(draw({}))
  expect(container.textContent).toContain('!acro Snacks On Standby')
  expect(container.textContent).toContain('!vote 2')
  expect(container.textContent).not.toContain('CAR')
  rerender(draw({ notice: 'Back to the lobby' }, { compact: true }))
  expect(container.textContent).toContain('Back to the lobby')
  expect(container.querySelector('.ac-night')).toBeNull()
  rerender(draw({}, { hidden: true }))
  expect(container.textContent).toBe('')
})
test('letters arrive only at reveal, then writing, warning, last call, pause and review', () => {
  const { container, rerender, getByRole } = render(draw({ phase: 'preview', letters: '' }))
  expect(container.textContent).toContain('Initials coming up')
  rerender(draw({ phase: 'reveal', ...timed }))
  expect(container.querySelector('.ac-intro')?.textContent).toBe('CAR')
  expect(getByRole('timer').textContent).toBe('1:00')
  rerender(draw({ phase: 'writing', ...timed, remainingMs: 9500, entries: 1 }))
  expect(container.textContent).toContain('Type !acro followed by three words starting with C A R')
  expect(container.textContent).toContain('1 entry')
  expect(getByRole('timer').textContent).toBe('0:10')
  expect(getByRole('status').textContent).toBe('Time running out')
  rerender(draw({ phase: 'writing', ...timed, lastCall: true, practice: true, entries: 20 }))
  expect(getByRole('status').textContent).toBe('Last call')
  expect(container.textContent).toContain('20 entries')
  rerender(draw({ phase: 'review', paused: true, entries: 20 }))
  expect(getByRole('status').textContent).toBe('Paused')
  expect(container.textContent).toContain('host is reviewing')
  rerender(draw({ phase: 'writing', paused: true, entries: 20 }))
  expect(container.textContent).toContain('wait for the clock')
  expect(container.textContent).not.toContain('!acro')
})
test('a category or Last Word poll shows the eligible selector and finalists', () => {
  const options = { choices: ['Pets', 'Food'] }
  const { container, rerender } = render(draw({ phase: 'poll', ...options }))
  expect(container.textContent).toContain('Type !pick 1 or !pick 2')
  expect(container.textContent).toContain('Pets')
  rerender(
    draw({
      phase: 'poll',
      ...options,
      chooser: 'Mira',
      finale: true,
      finalists: ['Mira', 'Theo'],
      notice: 'Seeded draw',
    }),
  )
  expect(container.textContent).toContain('Mira chooses')
  expect(container.textContent).toContain('Mira & Theo')
  expect(container.textContent).toContain('Seeded draw')
  rerender(
    draw(
      {
        phase: 'writing',
        finale: true,
        previous: [winner],
        letters: 'ECNF',
        finalists: ['Mira', 'Theo'],
      },
      { compact: true, reduced: true },
    ),
  )
  expect(container.textContent).toContain('Finalists only')
  expect(container.textContent).toContain('Cat Ate Router')
  expect(container.textContent).toContain('Mira & Theo')
})
test('the numbered ballot omits authors, preserves stable positions, renders plain text and expands from compact', () => {
  const entries = [other, winner, { number: 3, text: '<img alt="test"/>' }]
  const { container, rerender } = render(
    draw({ phase: 'voting', ballot: entries, votes: 1 }, { compact: true }),
  )
  expect(container.textContent).not.toContain('Mira')
  expect(container.querySelector('img')).toBeNull()
  expect(container.textContent).toContain('1 vote')
  expect(container.querySelector('.ac-plane')?.getAttribute('data-compact')).toBe('false')
  rerender(draw({ phase: 'voting', ballot: [winner, entries[2]], votes: 2, finale: true }))
  expect(container.querySelectorAll('.ac-slot')[0].textContent).toBe('1Removed')
  expect(container.querySelectorAll('.ac-slot')[1].textContent).toBe('2Cat Ate Router')
  expect(container.textContent).toContain('Finalists sit out')
  rerender(draw({ phase: 'voting', phaseId: 2, lastCall: true, ballotSize: 3, ballot: [other, winner] }))
  expect(container.querySelectorAll('.ac-slot')[2].textContent).toBe('3Removed')
  rerender(draw({ phase: 'review' }))
  rerender(
    draw({
      phase: 'voting',
      phaseId: 3,
      ballot: Array.from({ length: 8 }, (_, i) => ({ number: i + 1, text: 'W'.repeat(90) })),
    }),
  )
  expect(container.querySelectorAll('.ac-slot')).toHaveLength(8)
  rerender(draw({ phase: 'voting', phaseId: 4, ballotSize: 8, ballot: [winner, other] }))
  expect(container.querySelectorAll('.ac-slot')).toHaveLength(8)
  expect(container.querySelectorAll('.ac-slot')[7].textContent).toBe('8Removed')
})
test('all scoring components, the credited follow-up, unscored practice and finale', () => {
  const { container, rerender } = render(draw({ phase: 'results', results: [winner, other] }))
  expect(container.textContent).toContain(
    'Winner · Mira · 1 vote · +11 pts (6 base + 2 top + 1 follow-up + 1 first + 1 pick)',
  )
  expect(container.textContent).toContain('Theo · 0 votes')
  rerender(draw({ phase: 'results', results: [winner], practice: true }))
  expect(container.textContent).not.toContain('pts')
  rerender(draw({ phase: 'results', results: [{ ...other, points: 1 }] }))
  expect(container.textContent).toContain('+1 pt (')
  expect(container.querySelector('.ac-feature')).toBeNull()
  rerender(
    draw({
      phase: 'results',
      results: [winner, ...[3, 4, 5, 6].map((number) => ({ ...other, number }))],
      finale: true,
    }),
  )
  expect(container.textContent).not.toContain('pts')
  rerender(draw({ phase: 'results' }))
  expect(container.textContent).not.toContain('Mira')
})
test('recap includes champions, winning story and standings, and handles an empty show', () => {
  const { container, rerender } = render(draw({ phase: 'recap' }))
  expect(container.textContent).toContain('Show recap')
  rerender(
    draw({
      phase: 'recap',
      champions: ['Mira'],
      results: [winner, other],
      standings: [{ name: 'Mira', points: 8, wins: 1, votes: 2, appearances: 2 }],
    }),
  )
  expect(container.textContent).toContain('Champion')
  expect(container.textContent).toContain('Cat Ate Router')
  expect(container.textContent).toContain('Match standings')
  rerender(draw({ phase: 'recap', champions: ['Mira', 'Theo'], ...timed }))
  expect(container.textContent).toContain('Co-champions')
  expect(container.textContent).toContain('Another show starts soon')
  rerender(
    draw({
      phase: 'recap',
      standings: Array.from({ length: 9 }, (_, i) => ({
        name: String(i),
        points: i,
        wins: 1,
        votes: 2,
        appearances: 2,
      })),
    }),
  )
  expect(container.textContent).toContain('Top 8 by points')
})
test('compact expands when an unusually long story would become hard to read', () => {
  const { container } = render(
    draw({ phase: 'writing', previous: [{ text: 'W'.repeat(80), name: 'Mira' }] }, { compact: true }),
  )
  expect(container.querySelector('.ac-plane')?.getAttribute('data-compact')).toBe('false')
})
test('fits the largest legible size to both axes of a fixed slot', () => {
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(500)
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(100)
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (
    this: HTMLElement,
  ) {
    return parseInt(this.style.fontSize) * 2
  })
  vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockImplementation(function (this: HTMLElement) {
    return parseInt(this.style.fontSize) * 12
  })
  const { container } = render(draw({ phase: 'writing' }))
  expect((container.querySelector('.ac-question > div') as HTMLElement).style.fontSize).toBe('41px')
})
test('source entry mounts a public frame and clears it on page hide', async () => {
  let receive: (evt: { data: string }) => void
  const close = vi.fn()
  vi.stubGlobal(
    'EventSource',
    class {
      set onmessage(cb: typeof receive) {
        receive = cb
      }
      close = close
    },
  )
  document.body.innerHTML = '<div id="root"></div>'
  await act(async () => {
    await import('./main')
    receive({ data: JSON.stringify({ version: 1, revision: 1, view, display }) })
  })
  expect(document.body.textContent).toContain('Snacks On Standby')
  act(() => {
    window.dispatchEvent(new Event('pagehide'))
  })
  expect(close).toHaveBeenCalledOnce()
  expect(document.body.textContent).toBe('')
})
