import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { render, screen, fireEvent, cleanup, act } from '@testing-library/react'
import { invoke } from '@tauri-apps/api/core'
import { Workspace } from './App'
import type { State } from './control'

vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(),
  Channel: class {
    constructor(public onmessage?: (n: number) => void) {}
  },
}))
vi.mock('./overlay/Stage', () => ({ default: () => <div>Audience</div> }))

beforeEach(() => {
  vi.mocked(invoke).mockReset()
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true
  }
  HTMLDialogElement.prototype.close = function () {
    this.open = false
  }
})
afterEach(cleanup)
function host(platform = 'windows', connecting = false) {
  const s = {
    public: { phase: 'lobby', phaseId: 1, deadlineMs: null, results: [], choices: [], letters: 'CAR' },
    prefs: { port: 8787, display: {}, theme: 'system' },
    mode: 'demo',
    platform,
    link: { status: connecting ? 'connecting' : 'offline', warnings: [] },
    settings: { preset: 'show' },
    serial: 1,
    entries: [],
    scores: [],
    recap: [],
    log: [],
    preview: 'CAR',
  } as unknown as State
  return <Workspace s={s} doRun={vi.fn()} reset={vi.fn()} error="" />
}
const btn = (name: string) => screen.getByRole('button', { name })
const click = (name: string) => fireEvent.click(btn(name))
function pending() {
  let finish!: (v: string | null) => void
  const promise = new Promise<string | null>((resolve) => {
    finish = resolve
  })
  vi.mocked(invoke).mockReturnValueOnce(promise)
  return finish
}
test('startup is nonblocking and silent on error, manual refresh checks again', async () => {
  vi.mocked(invoke).mockRejectedValueOnce('private detail').mockResolvedValueOnce(null)
  const view = render(host())
  expect(invoke).toHaveBeenCalledWith('update', expect.objectContaining({ request: { type: 'check' } }))
  expect(btn('Rehearse offline')).toBeTruthy()
  click('Updates')
  expect(screen.getByText(/Checking GitHub/)).toBeTruthy()
  await screen.findByText(/Could not check/)
  expect(screen.queryByText(/private detail/)).toBeNull()
  click('Check for updates')
  await screen.findByText(/up to date/)
  fireEvent(screen.getByRole('dialog'), new Event('cancel', { cancelable: true }))
  view.rerender(host())
  expect(invoke).toHaveBeenCalledTimes(2)
})
test('updates can be postponed, cancelled, retried and installed only by explicit choice', async () => {
  vi.mocked(invoke).mockResolvedValueOnce('1.3.0')
  const view = render(host())
  await screen.findByText('Update available')
  expect(screen.queryByRole('dialog')).toBeNull()
  click('Update available')
  expect(screen.getByText(/1.3.0 is available/)).toBeTruthy()
  click('Later')
  view.rerender(host('linux', true))
  click('Updates')
  expect(btn('Download update').hasAttribute('disabled')).toBe(true)
  view.rerender(host('linux'))
  let done = pending()
  click('Download update')
  expect(screen.getByRole('progressbar').hasAttribute('value')).toBe(false)
  const channel = (vi.mocked(invoke).mock.calls[1][1] as { channel: { onmessage: (n: number) => void } })
    .channel
  act(() => channel.onmessage(42))
  screen.getByText(/42%/)
  act(() => channel.onmessage(100))
  screen.getByText(/Verifying/)
  vi.mocked(invoke).mockRejectedValueOnce('lost').mockResolvedValueOnce(null)
  click('Cancel download')
  await screen.findByText(/Could not stop/)
  click('Cancel download')
  await act(async () => done(null))
  vi.mocked(invoke).mockRejectedValueOnce('bad signature').mockResolvedValueOnce('1.3.0')
  click('Download update')
  await screen.findByText(/signature check failed/)
  expect(screen.queryByText('Install and restart')).toBeNull()
  click('Download update')
  await screen.findByText(/downloaded and verified/)
  screen.getByText(/administrator approval/)
  click('Later')
  view.rerender(host())
  click('Update ready')
  screen.getByText(/portable copy/)
  vi.mocked(invoke).mockRejectedValueOnce('failed')
  click('Install and restart')
  await screen.findByText(/Installation did not finish/)
  vi.mocked(invoke).mockResolvedValueOnce('1.3.0')
  click('Download update')
  await screen.findByText(/downloaded and verified/)
  done = pending()
  click('Install and restart')
  expect(invoke).toHaveBeenLastCalledWith(
    'update',
    expect.objectContaining({ request: { type: 'install', version: '1.3.0' } }),
  )
  fireEvent(screen.getByRole('dialog'), new Event('cancel', { cancelable: true }))
  screen.getByText(/Installing the update/)
  await act(async () => done(null))
})
