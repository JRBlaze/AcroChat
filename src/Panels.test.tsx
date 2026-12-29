import { afterEach, expect, test, vi } from 'vitest'
import { render, fireEvent as f, cleanup, screen as ui } from '@testing-library/react'
import { Review, Setup, Rehearsal, Scores, Link, Obs, Archive } from './Panels'
import type { State } from './control'
vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi
    .fn()
    .mockResolvedValueOnce([{ id: 'x', name: 'Jess' }])
    .mockResolvedValueOnce([])
    .mockRejectedValueOnce('Database busy'),
}))
afterEach(cleanup)
const props = () => ({
  run: vi.fn().mockResolvedValue(true),
  ask: vi.fn(),
  open: vi.fn(),
  s: {
    public: { phase: 'writing', deadlineMs: 3, letters: 'CAT' },
    settings: { preset: 'show' },
    mode: 'demo',
    entries: [],
    scores: [],
    recap: [],
    link: { status: 'offline', warnings: [] },
    prefs: { port: 8787, display: { volume: 50 }, write: false },
    visits: 0,
    viewers: 1,
  } as unknown as State,
})
const click = (label: string) => f.click(ui.getByText(label, { exact: false, selector: 'button' }))
const change = (l: string, v: string) => f.change(ui.getByLabelText(l), { target: { value: v } })
test('lobby has guided, configured and connected routes', () => {
  const p = props(),
    r = render(<Setup {...p} />)
  click('Rehearse')
  click('Edit rules')
  click('Play offline')
  click('Connect')
  change('Format', 'quick')
  p.s.link.status = 'ready'
  r.rerender(<Setup {...p} />)
  click('Start on')
  expect(p.run).toHaveBeenCalledWith({ type: 'start', mode: 'live' })
})
test('manual chat, clock and script', async () => {
  const p = props(),
    r = render(<Rehearsal {...p} />)
  click('Add writers')
  click('Advance')
  change('Viewer name', 'Jo')
  change('Chat message', '!a C A T')
  click('Send')
  await ui.findByDisplayValue('')
  expect(p.run).toHaveBeenCalledWith({ type: 'chat', name: 'Jo', text: '!a C A T' })
  for (const phase of ['poll', 'voting', 'results'] as const) {
    p.s.public.phase = phase
    r.rerender(<Rehearsal {...p} />)
  }
})
test('review and score history', () => {
  const p = props(),
    r = render(<Review {...p} />)
  p.s.entries = [
    { id: 'x', text: 'Cat Ate Router', name: 'Jess', number: 0, status: 'pending', likely: true },
  ]
  r.rerender(<Review {...p} />)
  click('Approve all')
  click('Reject')
  click('Block')
  f.click(ui.getByText('Approve'))
  expect(p.ask).toHaveBeenCalled()
  p.s.public.phase = 'voting'
  p.s.entries[0].number = 2
  r.rerender(<Review {...p} />)
  click('Remove')
  r.rerender(<Scores {...p} />)
  p.s.scores = [{ id: 'x', name: 'Jess', champion: true, points: 6, votes: 1, wins: 1, appearances: 1 }]
  p.s.recap = [p.s.entries]
  r.rerender(<Scores {...p} />)
  expect(ui.getByText(/Champion/)).toBeTruthy()
})
test('history has empty and failure states', async () => {
  const p = props()
  render(<Archive {...p} />)
  await ui.findByText('Jess')
  click('Clear')
  click('Reset')
  expect(p.ask).toHaveBeenCalledTimes(2)
  change('Period', 'month')
  await ui.findByText(/No records/)
  change('Period', 'all')
  await ui.findByRole('alert')
})
test('OBS address and refresh', async () => {
  const p = props(),
    close = vi.fn(),
    r = render(<Obs {...p} close={close} />)
  click('Copy')
  click('Start refresh')
  p.s.visits = 1
  r.rerender(<Obs {...p} close={close} />)
  expect(ui.getByText(/Fresh connection/)).toBeTruthy()
  change('Port (except 3000)', '8888')
  f.click(ui.getByLabelText(/Compact/))
  f.click(ui.getByLabelText(/Mute/))
  f.change(ui.getByRole('slider'), { target: { value: 80 } })
  click('Save')
  expect(p.run.mock.calls[1][0].prefs.port).toBe(8888)
})
test('Twitch consent is explicit and cancellable', async () => {
  const p = props(),
    r = render(<Link {...p} />)
  f.click(ui.getByLabelText(/Send instructions/))
  click('Open Twitch')
  await vi.waitFor(() => expect(p.run).toHaveBeenCalledWith({ type: 'connect' }))
  p.s.link.status = 'connecting'
  r.rerender(<Link {...p} />)
  click('Cancel')
  p.s.link.status = 'ready'
  p.s.link.warnings = ['Slow mode']
  r.rerender(<Link {...p} />)
  click('Disconnect')
  expect(p.ask).toHaveBeenCalled()
})
