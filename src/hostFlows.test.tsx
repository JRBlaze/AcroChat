import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { invoke } from '@tauri-apps/api/core'
import App, { Workspace } from './App'
import { Archive, Link, Obs, Rehearsal, Review, Scores, type Tools } from './Panels'
import { Options } from './Options'
import type { State } from './control'

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }))

vi.mock('./updateBridge', () => ({ update: () => new Promise(() => {}) }))

function fixture(): State {
  return {
    public: {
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
      category: 'Stream mishaps',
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
    },
    settings: {
      preset: 'show',
      target: 0,
      freeTopic: false,
      practice: false,
      autoRematch: false,
      previousWinner: false,
      minLetters: 3,
      maxLetters: 5,
      difficulty: 'normal',
      fixed: '',
      exclusions: [],
      blocked: [],
      poll: 15,
      reveal: 3,
      write: 60,
      finale: 45,
      vote: 30,
      results: 12,
      delay: 5,
      extension: 15,
      rematch: 15,
      preview: true,
      speed: false,
      prediction: false,
      perVote: false,
      handsFree: false,
      autoPlay: false,
      randomPacks: false,
      bankVersion: 3,
      packs: [{ name: 'Pets', enabled: true, pairs: [['Why?', 'When?', 'How?']] }],
    },
    mode: 'offline',
    matchId: 'local',
    entries: [],
    qualifying: 0,
    featured: 0,
    approved: 0,
    preview: 'CAR',
    log: [],
    canUndo: false,
    canExtend: false,
    scores: [],
    recap: [],
    serial: 1,
    prefs: {
      display: { compact: false, muted: true, volume: 50, reduced: false, hidden: false },
      theme: 'system',
      port: 8787,
      history: false,
      write: false,
    },
    viewers: 0,
    visits: 0,
    platform: 'windows',
    issue: '',
    link: { status: 'offline', login: '', warnings: [], message: '', outgoing: '', write: false },
  }
}

function tools(): Tools {
  return { s: fixture(), run: vi.fn().mockResolvedValue(true), open: vi.fn(), ask: vi.fn() }
}

test('chat interruptions keep live controls available and never ask for a resume', () => {
  const p = tools()
  const { s, run } = p
  s.public.phase = 'writing'
  s.mode = 'live'
  s.settings.autoPlay = true
  s.link.status = 'lost'
  s.link.message = 'Reconnecting to Twitch chat.'
  const host = render(<Workspace s={s} doRun={run} error="" reset={vi.fn()} />)
  expect(screen.getByText('Live show · Auto')).toBeTruthy()
  expect(button('Pause')).toBeTruthy()
  expect(screen.queryByText('Resume')).toBeNull()
  click('Twitch · retrying')
  expect(screen.getByText(/retries automatically/)).toBeTruthy()
  expect(button('Cancel connection')).toBeTruthy()
  s.link.status = 'ready'
  host.rerender(<Link {...p} />)
  click('Disconnect and forget')
  expect(p.ask).toHaveBeenCalledWith(
    { type: 'disconnect' },
    'Disconnect Twitch?',
    expect.stringContaining('clock will keep running'),
  )
})

test('automatic mode is labeled only for custom shows', () => {
  const { s, run } = tools()
  s.public.phase = 'writing'
  s.settings.autoPlay = true
  const view = () => <Workspace s={s} doRun={run} error="" reset={vi.fn()} />
  const host = render(view())
  expect(screen.getByText('Offline · Auto')).toBeTruthy()
  s.mode = 'demo'
  host.rerender(view())
  expect(screen.queryByText(/· Auto/)).toBeNull()
})

function pending<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: string) => void
  const promise = new Promise<T>((accept, fail) => {
    resolve = accept
    reject = fail
  })
  return { promise, resolve, reject }
}

const button = (name: string | RegExp) => screen.getByRole('button', { name })
const click = (name: string | RegExp) => fireEvent.click(button(name))
const press = async (name: string | RegExp) => {
  await act(async () => {
    click(name)
  })
}

beforeEach(() => {
  vi.mocked(invoke).mockReset()
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true
  }
  HTMLDialogElement.prototype.close = function () {
    this.open = false
  }
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  )
  Object.defineProperty(document, 'fonts', { value: { ready: Promise.resolve() }, configurable: true })
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  Reflect.deleteProperty(document, 'fonts')
})

test('the packaged host entry mounts App in its root', async () => {
  const mount = document.createElement('div')
  mount.id = 'root'
  document.body.appendChild(mount)
  const paint = vi.fn()
  const createRoot = vi.fn(() => ({ render: paint }))
  vi.doMock('react-dom/client', () => ({ createRoot }))
  try {
    await import('./main')
    expect(createRoot).toHaveBeenCalledWith(mount)
    expect(paint.mock.calls[0][0].type).toBe(App)
  } finally {
    mount.remove()
    vi.doUnmock('react-dom/client')
  }
})

test('double submissions are blocked, emergency hide still works, and late responses never roll back the view', async () => {
  vi.useFakeTimers()
  const start = fixture(),
    hidden = fixture()
  hidden.serial = 10
  hidden.prefs.display.hidden = true
  const command = pending<State>(),
    closing = pending<State>()
  vi.mocked(invoke)
    .mockResolvedValueOnce(start)
    .mockReturnValueOnce(command.promise)
    .mockResolvedValueOnce(hidden)
    .mockRejectedValueOnce('Offline')
    .mockReturnValueOnce(closing.promise)
  const host = render(<App />)
  await act(async () => {})
  click('Rehearse offline')
  click('Rehearse offline')
  await act(async () => {
    fireEvent.keyDown(window, { ctrlKey: true, shiftKey: true, code: 'KeyH' })
  })
  expect(invoke).toHaveBeenCalledTimes(3)
  expect(invoke).toHaveBeenLastCalledWith('act', { action: { type: 'hide' }, phaseId: 1 })
  await act(async () => {
    command.resolve(start)
  })
  expect(button(/Show overlay/)).toBeTruthy()
  await act(async () => {
    await vi.advanceTimersByTimeAsync(200)
  })
  expect(screen.getByRole('alert').textContent).toContain('interrupted')
  await act(async () => {
    await vi.advanceTimersByTimeAsync(200)
  })
  expect(invoke).toHaveBeenLastCalledWith('snapshot', { serial: 10 })
  host.unmount()
  await act(async () => {
    closing.resolve(start)
    await vi.advanceTimersByTimeAsync(1000)
  })
  expect(invoke).toHaveBeenCalledTimes(5)
})

test('keyboard, recoverable setup failures, and private history stay in the workspace', async () => {
  vi.useFakeTimers()
  vi.mocked(invoke).mockResolvedValue([])
  const s = fixture(),
    doRun = vi.fn().mockResolvedValue(true)
  s.issue = 'Port unavailable'
  s.viewers = 2
  s.platform = 'macos'
  s.prefs.display.hidden = true
  const view = () => <Workspace s={s} doRun={doRun} error="" reset={vi.fn()} />
  const host = render(view())
  await press('Retry')
  expect(doRun).toHaveBeenCalledWith({ type: 'retry' })
  fireEvent.click(within(screen.getByRole('alert')).getByRole('button', { name: 'OBS setup' }))
  expect(screen.getByLabelText('OBS URL')).toBeTruthy()
  click('Close dialog')
  await press(/Show overlay/)
  s.prefs.display.hidden = false
  host.rerender(view())
  expect(screen.getByText('Overlay visible')).toBeTruthy()
  await press(/Hide overlay/)
  s.prefs.display.hidden = true
  host.rerender(view())
  expect(document.querySelector('.status [role=status]')?.textContent).toContain('Overlay hidden')
  await act(async () => {
    await vi.advanceTimersByTimeAsync(2700)
  })
  expect(screen.queryByText('Overlay visible')).toBeNull()
  expect(document.querySelector('.status [role=status]')?.textContent).not.toContain('Overlay hidden')
  fireEvent.keyDown(window, { key: 'a' })
  expect(screen.queryByRole('dialog')).toBeNull()
  fireEvent.keyDown(window, { metaKey: true, key: ',' })
  expect(screen.getByRole('dialog', { name: 'Settings' })).toBeTruthy()
  fireEvent.keyDown(window, { metaKey: true, key: ',' })
  click('Close dialog')
  for (const [label, page] of [
    ['Twitch · offline', 'Twitch'],
    ['OBS · 2 connected', 'OBS setup'],
    ['Settings', 'Settings'],
    ['Score history', 'Score history'],
    ['Help', 'How to play'],
    ['Activity', 'Activity'],
  ]) {
    await press(label)
    expect(screen.getByRole('dialog', { name: page })).toBeTruthy()
    if (page === 'Activity') expect(screen.getByText('No activity yet.')).toBeTruthy()
    click('Close dialog')
  }
  s.mode = 'live'
  Object.assign(s.link, {
    status: 'ready',
    login: 'test_channel',
    message: 'Check settings',
    outgoing: 'Vote now',
  })
  s.public.phase = 'writing'
  s.public.lastCall = true
  s.public.paused = true
  s.public.deadlineMs = 10000
  s.public.remainingMs = 10000
  s.log = ['Writing paused']
  host.rerender(view())
  expect(button('#test_channel')).toBeTruthy()
  expect(screen.getByText(/Chat preview/).textContent).toContain('Vote now')
  expect(
    screen
      .getAllByRole('status')
      .some((el) => el.textContent?.includes('Why did the stream go offline? CAR')),
  ).toBe(true)
  expect(screen.getByText('Paused')).toBeTruthy()
  expect(screen.queryByText('Simulated chat')).toBeNull()
  click('Twitch')
  expect(screen.getByText(/Connected as/)).toBeTruthy()
  click('Close dialog')
  click('Activity')
  expect(within(screen.getByRole('dialog')).getByText('Writing paused')).toBeTruthy()
})

test('phase controls, confirmations, outcome breakdown and the one-finalist fallback', async () => {
  vi.mocked(invoke).mockResolvedValue([])
  const s = fixture(),
    doRun = vi.fn().mockResolvedValue(true)
  s.public.phase = 'preview'
  s.canUndo = true
  s.canExtend = true
  const view = () => <Workspace s={s} doRun={doRun} error="" reset={vi.fn()} />
  const host = render(view())
  await press('Reroll')
  expect(doRun).toHaveBeenLastCalledWith({ type: 'reroll' })
  await press('+15 s')
  expect(doRun).toHaveBeenLastCalledWith({ type: 'extend' })
  for (const [label, action] of [
    ['Skip round', 'skip'],
    ['Undo last score', 'undo'],
    ['Simulate channel clear', 'clear'],
    ['End match', 'end'],
  ]) {
    click('More')
    click(label)
    if (action === 'clear') expect(screen.getByText(/hide the overlay for review/)).toBeTruthy()
    const before = doRun.mock.calls.length
    click('Cancel')
    expect(doRun).toHaveBeenCalledTimes(before)
    click('More')
    click(label)
    await press('Confirm')
    expect(doRun).toHaveBeenLastCalledWith({ type: action })
  }
  click('More')
  await press('Simulate lost connection')
  expect(doRun).toHaveBeenLastCalledWith({ type: 'loss' })
  click('More')
  await act(async () => {
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Score history' }))
  })
  expect(screen.getByText(/No records/)).toBeTruthy()
  click('Close dialog')
  click('More')
  click('Private activity')
  expect(screen.getByText('No activity yet.')).toBeTruthy()
  click('Close dialog')
  s.public.phase = 'results'
  s.public.results = [
    {
      number: 2,
      name: 'Jess',
      text: 'Cat Ate Router',
      votes: 4,
      points: 5,
      winner: true,
      base: 3,
      top: 2,
      follow: 0,
      speed: 0,
      prediction: 0,
    },
  ]
  host.rerender(view())
  expect(screen.getByText(/3 base · 2 lead/)).toBeTruthy()
  s.settings.speed = true
  s.settings.prediction = true
  Object.assign(s.public.results[0], { votes: 1, base: 6, points: 9, speed: 1 })
  host.rerender(view())
  const desk = within(screen.getByRole('complementary', { name: 'Show desk' }))
  expect(desk.getByText(/Jess · 1 vote · \+9/)).toBeTruthy()
  expect(desk.getByText(/1 speed · 0 prediction/)).toBeTruthy()
  s.public.finale = true
  host.rerender(view())
  expect(screen.queryByText(/3 base · 2 lead/)).toBeNull()
  s.public.phase = 'review'
  s.approved = 1
  s.canExtend = false
  host.rerender(view())
  await press('Use standings')
  expect(doRun).toHaveBeenLastCalledWith({ type: 'skip' })
})

test('pack search retains the original index, recovers from no results and clears on edits', () => {
  const { s, run } = tools()
  s.settings.packs.push({
    name: 'Midnight moon market',
    enabled: false,
    pairs: [['Moon?', 'Why?', 'How?']],
  })
  render(<Options s={s} run={run} close={vi.fn()} />)
  click('Packs')
  const query = (value: string) =>
    fireEvent.change(screen.getByLabelText('Find a pack'), { target: { value } })
  query('  MooN ')
  expect(screen.getByLabelText('Question pack')).toHaveProperty('value', '1')
  expect(screen.getByLabelText('Setup')).toHaveProperty('value', 'Moon?')
  query('no results')
  expect(screen.getByText(/No matching packs/)).toBeTruthy()
  expect(button('Export')).toHaveProperty('disabled', true)
  expect(screen.queryByLabelText('Setup')).toBeNull()
  query('')
  expect(screen.getByLabelText('Name')).toHaveProperty('value', 'Midnight moon market')
  query('moon')
  fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'A new name' } })
  expect(screen.getByLabelText('Find a pack')).toHaveProperty('value', '')
  query('pets')
  expect(screen.getByLabelText('Setup')).toHaveProperty('value', 'Why?')
  query('absent')
  click('New')
  expect(screen.getByLabelText('Name')).toHaveProperty('value', 'New pack')
  expect(run).not.toHaveBeenCalled()
})

test('the first invalid field brings back its settings tab, and canceling import preserves the pack', async () => {
  vi.mocked(invoke).mockResolvedValue(null)
  const { s, run } = tools()
  render(<Options s={s} run={run} close={vi.fn()} />)
  expect(screen.getByText(/play continues until you end the match/)).toBeTruthy()
  const length = screen.getByLabelText('Shortest prompt') as HTMLInputElement
  fireEvent.change(length, { target: { value: '' } })
  expect(length.value).toBe('')
  click('Packs')
  await press('Import')
  expect(screen.getByLabelText('Name')).toHaveProperty('value', 'Pets')
  fireEvent.invalid(length)
  expect(button('Game').getAttribute('aria-pressed')).toBe('true')
  expect(run).not.toHaveBeenCalled()
})

test('pagination, live empty state, practice, regular scores and a failed rehearsal send', async () => {
  const p = tools()
  p.s.mode = 'live'
  p.s.public.phase = 'writing'
  const host = render(<Review {...p} />)
  expect(screen.getByText(/Waiting for !acro/)).toBeTruthy()
  p.s.entries = Array.from({ length: 25 }, (_, i) => ({
    id: String(i),
    name: 'Writer ' + i,
    text: 'Example ' + i,
    status: 'flagged',
    likely: false,
    number: 0,
  }))
  host.rerender(<Review {...p} />)
  expect(screen.queryByText('Writer 24')).toBeNull()
  click('Show more')
  expect(screen.getByText('Writer 24')).toBeTruthy()
  p.s.public.practice = true
  host.rerender(<Scores {...p} />)
  expect(screen.getByText('Practice is unscored.')).toBeTruthy()
  p.s.public.practice = false
  p.s.scores = [{ id: '1', name: 'Mira', appearances: 1, wins: 1, votes: 1, points: 8, champion: false }]
  host.rerender(<Scores {...p} />)
  expect(screen.getByText('Mira')).toBeTruthy()
  p.s.mode = 'offline'
  p.run = vi.fn().mockResolvedValue(false)
  host.rerender(<Rehearsal {...p} />)
  const message = screen.getByLabelText('Chat message')
  fireEvent.change(message, { target: { value: '!acro Cat Ate Router' } })
  await press('Send')
  expect(message).toHaveProperty('value', '!acro Cat Ate Router')
})

test('a late result or failure from another archive period cannot replace the current records', async () => {
  const old = pending<never[]>(),
    failed = pending<never[]>()
  vi.mocked(invoke)
    .mockReturnValueOnce(old.promise)
    .mockReturnValueOnce(failed.promise)
    .mockResolvedValueOnce([{ id: '1', name: 'Mira', wins: 3, points: 11, best: 6, votes: 8 }])
  const p = tools()
  p.s.mode = 'live'
  render(<Archive {...p} />)
  expect(screen.getByText(/This Twitch channel/)).toBeTruthy()
  const period = screen.getByLabelText('Period')
  fireEvent.change(period, { target: { value: 'month' } })
  await act(async () => {
    fireEvent.change(period, { target: { value: 'all' } })
  })
  await act(async () => {
    old.resolve([])
    failed.reject('No database')
  })
  expect(screen.getByText('Mira')).toBeTruthy()
  expect(screen.queryByRole('alert')).toBeNull()
})

test('lobby records follow the active channel while an offline game keeps its own table', async () => {
  const p = tools()
  p.s.link.status = 'ready'
  vi.mocked(invoke).mockResolvedValue([])
  const host = render(<Archive {...p} />)
  expect(screen.getByText(/This Twitch channel/)).toBeTruthy()
  await screen.findByText('No records for this period.')
  p.s.public.phase = 'writing'
  host.rerender(<Archive {...p} />)
  expect(screen.getByText(/Offline rehearsal/)).toBeTruthy()
})

test('failed preference saves keep OBS open and prevent a sign-in with unintended scopes', async () => {
  const p = tools(),
    close = vi.fn()
  p.run = vi.fn().mockResolvedValue(false)
  const host = render(<Obs {...p} close={close} />)
  await press('Save changes')
  expect(close).not.toHaveBeenCalled()
  host.rerender(<Link {...p} />)
  fireEvent.click(screen.getByLabelText(/Send instructions/))
  await press('Open Twitch sign-in')
  expect(p.run).not.toHaveBeenCalledWith({ type: 'connect' })
  p.s.link.status = 'ready'
  p.s.link.write = true
  host.rerender(<Link {...p} />)
  expect(screen.getByText('Read only')).toBeTruthy()
  p.s.prefs.write = true
  host.rerender(<Link {...p} />)
  expect(screen.getByText('Chat replies enabled')).toBeTruthy()
})
