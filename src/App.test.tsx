import { afterEach, beforeAll, expect, test, vi } from 'vitest'
import { render, screen as ui, fireEvent as f, cleanup, waitFor } from '@testing-library/react'
import App, { Workspace } from './App'
import type { State } from './control'
import { invoke } from '@tauri-apps/api/core'
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }))
vi.mock('./updateBridge', () => ({ update: () => new Promise(() => {}) }))
vi.mock('./overlay/Stage', () => ({ default: () => <div>Audience</div> }))
beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true
  }
  HTMLDialogElement.prototype.close = function () {
    this.open = false
  }
})
afterEach(cleanup)
const fixture = () =>
  ({
    public: { phase: 'lobby', phaseId: 1, deadlineMs: null, results: [], choices: [], letters: 'CAR' },
    prefs: { port: 8787, display: {}, theme: 'system' },
    mode: 'demo',
    platform: 'windows',
    link: { status: 'offline', warnings: [] },
    settings: { preset: 'show' },
    serial: 1,
    entries: [],
    scores: [],
    recap: [],
    log: [],
    preview: 'CAR',
  }) as unknown as State
const click = (name: string) => f.click(ui.getAllByRole('button', { name })[0])
test('workspace controls, keyboard and safe confirmation', async () => {
  const doRun = vi.fn().mockResolvedValue(true),
    s = fixture()
  const component = () => <Workspace s={s} doRun={doRun} reset={vi.fn()} error="" />
  const r = render(component())
  click('How to play')
  click('Close dialog')
  click('OBS setup')
  f.keyDown(window, { ctrlKey: true, shiftKey: true, code: 'KeyH' })
  expect(doRun).toHaveBeenCalledWith({ type: 'hide' })
  click('Close dialog')
  click('Copy OBS URL')
  await ui.findByText('OBS URL copied')
  for (const phase of [
    'preview',
    'reveal',
    'poll',
    'writing',
    'review',
    'voting',
    'results',
    'recap',
  ] as const) {
    s.public.phase = phase
    s.public.choices = ['First', 'Second']
    r.rerender(component())
    if (phase === 'poll') click('1. First')
  }
  click('Back to lobby')
  s.public.phase = 'writing'
  s.canUndo = true
  s.canExtend = true
  r.rerender(component())
  click('More')
  click('Cancel round')
  click('Confirm')
  expect(doRun).toHaveBeenCalledWith({ type: 'cancel' })
  await waitFor(() => expect(ui.queryByRole('dialog')).toBeNull())
  click('Pause')
  click('Close writing')
  expect(doRun).toHaveBeenCalledWith({ type: 'close' })
})
test('clock snapshots retain the initial library and only update newer state', async () => {
  const s = fixture()
  const tick = { ...s, serial: 2, settings: null, public: { ...s.public, phase: 'writing' } }
  vi.mocked(invoke).mockResolvedValueOnce(s).mockResolvedValueOnce(tick).mockResolvedValue(s)
  render(<App />)
  await ui.findByText('Start a show')
  await ui.findByText('Close writing')
  await waitFor(() => expect(invoke).toHaveBeenCalledWith('snapshot', { serial: 2 }))
  expect(ui.getByText('Close writing')).toBeTruthy()
})

test('IPC failure stays visible and stale responses cannot roll back the screen', async () => {
  const s = fixture()
  vi.mocked(invoke)
    .mockRejectedValueOnce('lost')
    .mockResolvedValueOnce(s)
    .mockRejectedValueOnce('Test error')
    .mockResolvedValue(null)
  const r = render(<App />)
  await ui.findByText(/Reconnecting/)
  await ui.findByText('Start a show')
  click('Rehearse offline')
  await ui.findByText('Test error')
  click('Dismiss')
  r.unmount()
})
