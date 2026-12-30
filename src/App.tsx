import { useEffect, useRef, useState } from 'react'
import {
  CircleHelp,
  Copy,
  Eye,
  EyeOff,
  Pause,
  Play,
  Timer,
  Settings2,
  Monitor,
  History,
  Radio,
  Ellipsis,
  X,
  RefreshCw,
  MessagesSquare,
} from 'lucide-react'
import {
  phases,
  primary,
  read,
  send,
  shortcut,
  title,
  type Snapshot,
  type State,
  type Request,
  type Run,
} from './control'
import { Options } from './Options'
import { Archive, Link, Obs, Review, Setup, Scores, Rehearsal, type Tools, type Page } from './Panels'
import Stage from './overlay/Stage'
import Wordmark from './brand'
import { UpdatePanel, useUpdates } from './Updates'

function Extra({ s, run, ask, open }: Tools) {
  const phase = s.public.phase
  return (
    <div className="extras">
      <button onClick={() => open('Score history')}>Score history</button>
      <button onClick={() => open('Activity')}>Private activity</button>
      {!s.public.paused && !['results', 'recap'].includes(phase) && (
        <button
          onClick={() =>
            ask({ type: 'skip' }, 'Skip round?', 'Discard this round without points and move on.')
          }
        >
          Skip round
        </button>
      )}
      {['reveal', 'writing', 'review', 'voting'].includes(phase) && (
        <button
          onClick={() =>
            ask(
              { type: 'cancel' },
              'Cancel round?',
              'Discard all entries and votes and restart this round.',
            )
          }
        >
          Cancel round
        </button>
      )}
      {s.canUndo && (
        <button
          onClick={() =>
            ask(
              { type: 'undo' },
              'Undo last score?',
              'Remove the last score and reopen its prompt behind a pause. Later entries will be lost.',
            )
          }
        >
          Undo last score
        </button>
      )}
      {phase !== 'recap' && (
        <>
          {s.mode !== 'live' && (
            <>
              <button onClick={() => run({ type: 'loss' })}>Simulate lost connection</button>
              <button
                onClick={() =>
                  ask(
                    { type: 'clear' },
                    'Simulate channel clear?',
                    'Remove user text and hide the overlay for review.',
                  )
                }
              >
                Simulate channel clear
              </button>
            </>
          )}
          <button
            className="danger"
            onClick={() =>
              ask({ type: 'end' }, 'End match?', 'Use the current standings and go to the recap.')
            }
          >
            End match
          </button>
        </>
      )}
    </div>
  )
}
function Deck(t: Tools) {
  const { s, run, open } = t,
    v = s.public
  const act = primary(s)
  const lobby = v.phase === 'lobby',
    recap = v.phase === 'recap'
  const paused = v.paused
  const name =
    s.mode === 'live'
      ? s.link.login
        ? 'Live · ' + s.link.login
        : 'Live show'
      : s.mode === 'demo'
        ? 'Guided rehearsal'
        : 'Offline'
  return (
    <div className="deck">
      <div className="line stagehead">
        <h2 className="grow">
          {lobby
            ? 'Audience preview'
            : title(s) + '  /  ' + (v.lastCall ? 'Last call' : phases[v.phase])}
        </h2>
        {paused && <strong>Paused</strong>}
        {v.deadlineMs !== null && <b className="time">{Math.ceil(v.remainingMs / 1000)} s</b>}
        <span className="mode">
          {lobby ? 'Lobby' : name}
          {!lobby && s.mode !== 'demo' && s.settings.autoPlay && ' · Auto'}
        </span>
      </div>
      <div className="sr" role="status">
        {v.title} {phases[v.phase]} {v.question} {v.letters} {v.notice}
      </div>
      <div className="preview">
        {s.prefs.display.hidden ? (
          <div className="blank">
            <EyeOff />
            Overlay hidden
            <span>
              {v.question} {v.letters}
            </span>
          </div>
        ) : (
          <Stage view={v} display={s.prefs.display} preview />
        )}
      </div>
      {lobby ? (
        <div className="line wrap actions">
          <button onClick={() => run({ type: 'copy' })}>
            <Copy />
            Copy OBS URL
          </button>
          <button onClick={() => open('OBS setup')}>
            <Monitor />
            OBS setup
          </button>
          <span className="grow" />
          <button className="flat" onClick={() => open('How to play')}>
            <CircleHelp />
            How to play
          </button>
        </div>
      ) : (
        <>
          <div className="line wrap actions">
            {act && (
              <button className="primary" onClick={() => run(act[1])}>
                <Play />
                {act[0]}
              </button>
            )}
            {!paused && !recap && (
              <button onClick={() => run({ type: 'pause' })}>
                <Pause />
                {v.phase === 'results' ? 'Hold results' : 'Pause'}
              </button>
            )}
            {s.canExtend && v.phase !== 'review' && (
              <button onClick={() => run({ type: 'extend' })}>
                <Timer />+{s.settings.extension} s
              </button>
            )}
            {['preview', 'reveal'].includes(v.phase) && (
              <button onClick={() => run({ type: 'reroll' })}>
                <RefreshCw />
                Reroll
              </button>
            )}
            {recap && <button onClick={() => run({ type: 'lobby' })}>Back to lobby</button>}
            <span className="grow" />
            <button onClick={() => open('Show controls')}>
              <Ellipsis />
              More
            </button>
          </div>
          {s.mode !== 'live' && !recap && <Rehearsal {...t} />}
          {s.link.outgoing && s.mode === 'live' && <p>Chat preview · {s.link.outgoing}</p>}
        </>
      )}
    </div>
  )
}
function Rail(t: Tools) {
  const { s, run } = t,
    v = s.public
  if (v.phase === 'lobby') return <Setup {...t} />
  if (['writing', 'review', 'voting'].includes(v.phase)) return <Review {...t} />
  return (
    <>
      {v.phase === 'poll' && (
        <>
          <h2>Override the pick</h2>
          <p>Open a category or select an exchange now.</p>
          {v.choices.map((text, i) => (
            <button
              className="full"
              disabled={v.paused}
              key={i}
              onClick={() => run({ type: 'choose', number: i + 1 })}
            >
              {i + 1}. {text}
            </button>
          ))}
          <hr />
        </>
      )}
      {['preview', 'reveal'].includes(v.phase) && (
        <>
          <h2>{v.category || v.title}</h2>
          <p>{v.question}</p>
          <div className="initials">{s.preview.split('').join(' ')}</div>
          <hr />
        </>
      )}
      {v.phase === 'results' && v.results.length > 0 && (
        <>
          <h2>Round results</h2>
          {v.results.map((r) => (
            <article key={r.number} className="entry">
              <b>
                {r.name} · {r.votes} {r.votes === 1 ? 'vote' : 'votes'} · +{r.points}
              </b>
              <p>{r.text}</p>
              {!v.finale && (
                <small>
                  {r.base} base · {r.top} lead · {r.follow} follow-up
                  {s.settings.speed && ' · ' + r.speed + ' speed'}
                  {s.settings.prediction && ' · ' + r.prediction + ' prediction'}
                </small>
              )}
            </article>
          ))}
          <hr />
        </>
      )}
      <Scores {...t} />
    </>
  )
}
function How() {
  return (
    <>
      <h3>Write a line</h3>
      <p>
        Type !acro or !a and one word per letter, in order. For B A T try !acro Bears Avoid Traffic. Send
        a new line to replace yours, or !withdraw before writing closes.
      </p>
      <h3>Pick and vote</h3>
      <p>
        Choose a category or exchange with !pick 1 or !pick 2. Vote for a different writer with !vote 2
        or !v 2. Your last valid choice counts through Last call. Spectators can vote too.
      </p>
      <p>
        Twitch displays names and messages publicly. Only the game ballot hides authors. With chat
        replies enabled, try !acrohelp, !letters, !score or !top.
      </p>
      <h3>Run a rehearsal</h3>
      <p>
        Add writers, close writing and advance through Last call. Approve entries, publish, add votes and
        close voting. Advance the clock to move on. The two highest scorers play Last Word. Ties for a
        place use round wins, votes, then a seeded draw.
      </p>
    </>
  )
}
type Confirmation = { action: Request; title: string; note: string }
export function Workspace({
  s,
  doRun,
  error,
  reset,
}: {
  s: State
  doRun: Run
  error: string
  reset: () => void
}) {
  const [page, show] = useState<Page | Confirmation>()
  const updates = useUpdates()
  const idle = s.public.phase === 'lobby' && s.link.status !== 'connecting'
  const installing = updates.phase === 'installing'
  const offer = idle && (updates.phase === 'available' || updates.phase === 'ready')
  const [feedback, notify] = useState('')
  const dlg = useRef<HTMLDialogElement>(null)
  const mac = s.platform === 'macos',
    hidden = s.prefs.display.hidden
  const flash = feedback === 'overlay' ? (hidden ? 'Overlay hidden' : 'Overlay visible') : feedback
  const close = () => {
    show(undefined)
    reset()
  }
  const open = (p: Page) => {
    show(p)
    reset()
  }
  const ask: Tools['ask'] = (action, title, note) => show({ action, title, note })
  const run: Run = async (a) => {
    const ok = await doRun(a)
    if (ok) {
      if (a.type === 'copy') notify('OBS URL copied')
      if (a.type === 'hide') notify('overlay')
      if (!['hide', 'preferences', 'copy', 'connect', 'abort'].includes(a.type)) show(undefined)
    }
    return ok
  }
  useEffect(() => {
    if (flash) {
      const timer = setTimeout(() => notify(''), 2600)
      return () => clearTimeout(timer)
    }
  }, [flash])
  useEffect(() => {
    const d = dlg.current!
    if (page) {
      if (!d.open) d.showModal()
      d.scrollTop = 0
    } else if (d.open) d.close()
  }, [page])
  useEffect(() => {
    const listener = (e: KeyboardEvent) => {
      const a = shortcut(e, mac)
      if (a) {
        e.preventDefault()
        if (a === 'hide') void run({ type: 'hide' })
        else if (!page) open('Settings')
      }
    }
    window.addEventListener('keydown', listener)
    return () => window.removeEventListener('keydown', listener)
  })
  const t = { s, run, ask, open }
  const problem = error && (
    <div role="alert" className="line">
      <span className="grow">{error}</span>
      <button onClick={reset}>Dismiss</button>
    </div>
  )
  return (
    <div className="shell" data-theme={s.prefs.theme} data-platform={s.platform}>
      <header className="line toolbar">
        <Wordmark className="brand" />
        <span className="divider" />
        <button className="flat" onClick={() => open('Twitch')}>
          <Radio />
          {s.link.status === 'ready'
            ? '#' + s.link.login
            : 'Twitch · ' + (s.link.status === 'lost' ? 'retrying' : s.link.status)}
        </button>
        <button className="flat" onClick={() => open('OBS setup')}>
          <Monitor />
          {s.viewers ? 'OBS · ' + s.viewers + ' connected' : 'OBS · waiting'}
        </button>
        <span className="grow" />
        <button
          className="flat"
          onClick={() => open('Score history')}
          title="Score history"
          aria-label="Score history"
        >
          <History />
        </button>
        <button className="flat" onClick={() => open('Settings')} title="Settings" aria-label="Settings">
          <Settings2 />
        </button>
        <button className={hidden ? 'primary' : 'panic'} onClick={() => run({ type: 'hide' })}>
          {hidden ? <Eye /> : <EyeOff />}
          {hidden ? 'Show' : 'Hide'} overlay <span className="key">{mac ? '⇧⌘H' : 'Ctrl Shift H'}</span>
        </button>
      </header>
      {s.issue && (
        <div className="line notice" role="alert">
          {s.issue}
          <button onClick={() => run({ type: 'retry' })}>Retry</button>
          <button onClick={() => open('OBS setup')}>OBS setup</button>
        </div>
      )}
      {(s.link.status === 'lost' ||
        s.link.warnings.length > 0 ||
        (s.link.message && s.mode === 'live')) && (
        <div className="notice line">
          <span className="grow" role="status">
            {s.link.message} {s.link.warnings.join(' ')}
          </span>
          <button onClick={() => open('Twitch')}>Twitch</button>
        </div>
      )}
      {!page && problem}
      <main>
        <Deck {...t} />
        <aside aria-label="Show desk" key={s.public.phase}>
          <Rail {...t} />
        </aside>
      </main>
      <div className="line status">
        <button className="flat" onClick={() => open('Activity')}>
          <MessagesSquare />
          Activity
        </button>
        <span className="grow" role="status">
          {flash || s.log[0] || 'No chat activity'}
        </span>
        <button
          className={offer ? 'flat update-offer' : 'flat'}
          onClick={() => open('Updates')}
          aria-live="polite"
        >
          {offer ? (updates.phase === 'ready' ? 'Update ready' : 'Update available') : 'Updates'}
        </button>
        <button className="flat" onClick={() => open('How to play')}>
          Help
        </button>
      </div>
      <dialog
        ref={dlg}
        aria-labelledby="pageTitle"
        onCancel={(e) => (installing ? e.preventDefault() : close())}
      >
        {page && (
          <>
            <div className="line heading">
              <h2 className="grow" id="pageTitle">
                {typeof page === 'string' ? page : page.title}
              </h2>
              <button className="flat" aria-label="Close dialog" disabled={installing} onClick={close}>
                <X />
              </button>
            </div>
            {problem}
            {flash && <p role="status">{flash}</p>}
            {typeof page === 'object' ? (
              <>
                <p>{page.note}</p>
                <footer>
                  <button onClick={close}>Cancel</button>
                  <button className="destructive" onClick={() => run(page.action)}>
                    Confirm
                  </button>
                </footer>
              </>
            ) : page === 'Updates' ? (
              <UpdatePanel status={updates} idle={idle} platform={s.platform} close={close} />
            ) : page === 'Settings' ? (
              <Options {...t} close={close} />
            ) : page === 'OBS setup' ? (
              <Obs {...t} close={close} />
            ) : page === 'Twitch' ? (
              <Link {...t} />
            ) : page === 'How to play' ? (
              <How />
            ) : page === 'Score history' ? (
              <Archive {...t} />
            ) : page === 'Show controls' ? (
              <Extra {...t} />
            ) : s.log.length ? (
              s.log.map((line, i) => <p key={i}>{line}</p>)
            ) : (
              <p>No activity yet.</p>
            )}
          </>
        )}
      </dialog>
    </div>
  )
}
export default function App() {
  const [state, set] = useState<State>(),
    [error, warn] = useState(''),
    [network, lost] = useState(false)
  const current = useRef(0),
    busy = useRef(false)
  function accept(s: Snapshot | null) {
    if (s && s.serial >= current.current) {
      current.current = s.serial
      // The first read (serial zero) and every settings change carry the full library.
      set((previous) => ({ ...s, settings: s.settings ?? previous!.settings }))
    }
  }
  useEffect(() => {
    let stopped = false,
      timer: number
    async function poll() {
      try {
        const s = await read(current.current)
        if (!stopped) {
          accept(s)
          lost(false)
        }
      } catch {
        lost(true)
      }
      if (!stopped) timer = window.setTimeout(poll, 200)
    }
    void poll()
    return () => {
      stopped = true
      window.clearTimeout(timer)
    }
  }, [])
  if (!state)
    return (
      <div className="loading" role="status">
        {network ? 'Waiting for the desktop engine. Reconnecting…' : 'Opening AcroChat…'}
      </div>
    )
  const run: Run = async (a) => {
    if (busy.current && a.type !== 'hide') return false
    busy.current = true
    warn('')
    try {
      accept(await send(a, state.public.phaseId))
      return true
    } catch (e) {
      warn(String(e))
      return false
    } finally {
      busy.current = false
    }
  }
  return (
    <Workspace
      s={state}
      doRun={run}
      error={network ? 'Desktop connection interrupted. Retrying…' : error}
      reset={() => warn('')}
    />
  )
}
