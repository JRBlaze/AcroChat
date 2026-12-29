import { useEffect, useState } from 'react'
import {
  Copy,
  Check as Tick,
  EyeOff,
  ShieldBan,
  Send,
  FastForward,
  Users,
  Play,
  SlidersHorizontal,
} from 'lucide-react'
import { Check, NumberBox, Select } from './Options'
import { url, records, presets, type Stats, type State, type Run, type Request } from './control'
export type Page =
  | 'Settings'
  | 'OBS setup'
  | 'Twitch'
  | 'Score history'
  | 'Show controls'
  | 'How to play'
  | 'Activity'
  | 'Updates'
export type Tools = {
  s: State
  run: Run
  open: (p: Page) => void
  ask: (action: Request, title: string, note: string) => void
}
export function Setup({ s, run, open }: Tools) {
  const ready = s.link.status === 'ready'
  return (
    <div className="setup">
      <h2>Start a show</h2>
      <p>Write a setup, vote on a favorite, then let someone else finish the joke.</p>
      <button className="primary full" onClick={() => run({ type: 'start', mode: 'demo' })}>
        <Play />
        Rehearse offline
      </button>
      <small>Guided show with scripted players and a two-player finale.</small>
      <hr />
      <h3>Custom show</h3>
      <Select
        label="Format"
        options={presets}
        value={s.settings.preset}
        on={(preset) => run({ type: 'configure', settings: { ...s.settings, preset } })}
      />
      <p>
        {
          {
            show: 'Three setups and three follow-ups. Prompts get longer each pair.',
            quick: 'One setup and one follow-up before Last Word.',
            openMic: 'Six independent rounds or the first to reach your target.',
          }[s.settings.preset]
        }
      </p>
      <div className="line wrap">
        <button className="grow" onClick={() => open('Settings')}>
          <SlidersHorizontal />
          Edit rules
        </button>
        <button className="grow" onClick={() => run({ type: 'start', mode: 'offline' })}>
          Play offline
        </button>
      </div>
      <button
        className={'full ' + (ready ? 'primary' : '')}
        onClick={() => (ready ? run({ type: 'start', mode: 'live' }) : open('Twitch'))}
      >
        {ready ? 'Start on #' + s.link.login : 'Connect Twitch'}
      </button>
      <small>
        Twitch shows messages and usernames publicly. Only the AcroChat ballot hides the writers.
      </small>
    </div>
  )
}
export function Rehearsal({ s, run }: Tools) {
  const [name, setName] = useState('Sam'),
    [text, setText] = useState('')
  const v = s.public
  const input = ['writing', 'voting', 'poll'].includes(v.phase)
  return (
    <section className="rehearsal">
      <div className="line wrap">
        <h3 className="grow">Simulated chat</h3>
        {input && (
          <button onClick={() => run({ type: 'script' })} disabled={v.paused}>
            <Users />
            {v.phase === 'writing' ? 'Add writers' : v.phase === 'voting' ? 'Add votes' : 'Add picks'}
          </button>
        )}
        {v.deadlineMs != null && !v.paused && (
          <button onClick={() => run({ type: 'advance' })}>
            <FastForward />
            Advance clock
          </button>
        )}
      </div>
      <form
        className="line"
        onSubmit={async (e) => {
          e.preventDefault()
          if (await run({ type: 'chat', name, text })) setText('')
        }}
      >
        <input
          aria-label="Viewer name"
          className="sender"
          placeholder="Viewer"
          maxLength={25}
          required
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        <input
          aria-label="Chat message"
          className="grow"
          placeholder={
            v.phase === 'poll'
              ? '!pick 1'
              : v.phase === 'voting'
                ? '!vote 2'
                : v.phase === 'writing'
                  ? '!acro  ' + v.letters.split('').join(' ')
                  : 'Type a command to test it'
          }
          required
          maxLength={500}
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
        <button type="submit">
          <Send />
          Send
        </button>
      </form>
    </section>
  )
}
export function Review({ s, run, ask }: Tools) {
  const [limit, setLimit] = useState(24)
  const v = s.public
  const vote = v.phase === 'voting'
  return (
    <div className="review">
      <div className="railhead">
        <h2>{vote ? 'Published ballot' : 'Entry review'}</h2>
        <p>
          {s.qualifying} qualified · {s.approved} approved · {s.featured} featured
        </p>
        {!vote && (
          <button
            className="full"
            onClick={() => run({ type: 'approveAll' })}
            disabled={!s.entries.some((e) => e.status === 'pending')}
          >
            <Tick />
            Approve all unflagged
          </button>
        )}
      </div>
      {s.entries.length === 0 && (
        <p>
          {s.mode === 'live'
            ? 'Waiting for !acro entries.'
            : 'Use Add writers or type a command in simulated chat.'}
        </p>
      )}
      {s.entries.slice(0, limit).map((e) => (
        <article key={e.id} className={'entry ' + e.status}>
          <div className="line">
            <b className="grow">
              {e.number ? '#' + e.number + ' · ' : ''}
              {e.name}
            </b>
            <small>
              {e.likely && !vote ? 'In draw · ' : ''}
              {e.status}
            </small>
          </div>
          <div className="phrase">{e.text}</div>
          <div className="line wrap">
            {!vote && e.status !== 'approved' && e.status !== 'rejected' && (
              <button onClick={() => run({ type: 'approve', id: e.id })}>
                <Tick />
                Approve
              </button>
            )}
            {e.status !== 'rejected' && (
              <button onClick={() => run({ type: 'reject', id: e.id })}>
                <EyeOff />
                {vote ? 'Remove' : 'Reject'}
              </button>
            )}
            <button
              className="flat"
              onClick={() =>
                ask(
                  { type: 'block', id: e.id },
                  'Block ' + e.name + '?',
                  'Remove this player from the session. This has no effect on their Twitch account.',
                )
              }
            >
              <ShieldBan />
              Block
            </button>
          </div>
        </article>
      ))}
      {limit < s.entries.length && <button onClick={() => setLimit(limit + 24)}>Show more</button>}
    </div>
  )
}
export function Scores({ s }: Pick<Tools, 's'>) {
  return (
    <>
      <h2>Match scores</h2>
      {s.scores.length === 0 ? (
        <p>{s.public.practice ? 'Practice is unscored.' : 'Standings appear after a scored round.'}</p>
      ) : (
        <table>
          <thead>
            <tr>
              <th>Writer</th>
              <th>Wins</th>
              <th>Votes</th>
              <th>Pts</th>
            </tr>
          </thead>
          <tbody>
            {s.scores.map((p) => (
              <tr key={p.id}>
                <th>
                  {p.name}
                  {p.champion ? ' · Champion' : ''}
                </th>
                <td>{p.wins}</td>
                <td>{p.votes}</td>
                <td>{p.points}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {s.recap.length > 0 && (
        <>
          <h3>Show recap</h3>
          {s.recap.map((pair, i) => (
            <article className="entry" key={i}>
              {pair.map((line, j) => (
                <p key={j}>
                  <b>{line.text}</b> · {line.name}
                </p>
              ))}
            </article>
          ))}
        </>
      )}
    </>
  )
}
export function Archive({ s, ask }: Tools) {
  const [period, choose] = useState('session'),
    [rows, setRows] = useState<Stats[]>(),
    [error, setError] = useState('')
  useEffect(() => {
    let active = true
    records(period).then(
      (r) => {
        if (active) setRows(r)
      },
      (e) => {
        if (active) setError(String(e))
      },
    )
    return () => {
      active = false
    }
  }, [period])
  return (
    <>
      <p>
        {s.mode === 'live' || (s.public.phase === 'lobby' && s.link.status === 'ready')
          ? 'This Twitch channel'
          : 'Offline rehearsal'}{' '}
        · Completed games only. Audience favorites have the most votes.
      </p>
      <Select
        label="Period"
        value={period}
        options={{ session: 'Session', month: 'This month', all: 'All time' }}
        on={(v) => {
          choose(v)
          setRows(undefined)
          setError('')
        }}
      />
      {error ? (
        <p role="alert">{error}</p>
      ) : !rows ? (
        <p>Loading…</p>
      ) : rows.length === 0 ? (
        <p>No records for this period.</p>
      ) : (
        <>
          <table>
            <thead>
              <tr>
                <th>Player</th>
                <th>Wins</th>
                <th>Best</th>
                <th>Votes</th>
                <th>Total</th>
                <th>Records</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((x) => (
                <tr key={x.id}>
                  <th>{x.name}</th>
                  <td>{x.wins}</td>
                  <td>{x.best}</td>
                  <td>{x.votes}</td>
                  <td>{x.points}</td>
                  <td>
                    <button
                      onClick={() =>
                        ask(
                          { type: 'erase', id: x.id },
                          'Clear ' + x.name + '?',
                          'Delete this player’s records across all periods here. This cannot be undone.',
                        )
                      }
                    >
                      Clear
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <button
            onClick={() =>
              ask(
                { type: 'erase' },
                'Reset history?',
                'Delete all periods for this channel or rehearsal. This cannot be undone.',
              )
            }
          >
            Reset history
          </button>
        </>
      )}
    </>
  )
}
export function Obs({ s, run, close }: Tools & { close: () => void }) {
  const [prefs, edit] = useState(s.prefs),
    [count, start] = useState<number>()
  const { display: d } = prefs
  return (
    <form
      onSubmit={async (e) => {
        e.preventDefault()
        if (await run({ type: 'preferences', prefs })) close()
      }}
    >
      <h3>1. Add a Browser Source</h3>
      <p>In OBS, add a Browser source. Leave Local file off and paste the saved address below.</p>
      <div className="line">
        <input aria-label="OBS URL" className="grow" readOnly value={url(s.prefs.port)} />
        <button type="button" onClick={() => run({ type: 'copy' })}>
          <Copy />
          Copy OBS URL
        </button>
      </div>
      <div className="grid">
        <NumberBox
          label="Port (except 3000)"
          min={1024}
          max={65535}
          value={prefs.port}
          on={(port) => edit({ ...prefs, port })}
        />
        <Check
          label="Compact over gameplay"
          value={d.compact}
          on={(compact) => edit({ ...prefs, display: { ...d, compact } })}
        />
      </div>
      <p>
        Use 1920 × 1080 or 1280 × 720 at 30 fps. Keep the default transparent CSS. Update the OBS URL
        after changing ports.
      </p>
      <h3>2. Route audio once</h3>
      <p>
        Enable Control audio via OBS and check the mixer. The desktop preview is silent. Use one active
        browser source for cues.
      </p>
      <div className="line">
        <Check
          label="Mute cues"
          value={d.muted}
          on={(muted) => edit({ ...prefs, display: { ...d, muted } })}
        />
        <label className="grow">
          Volume · {d.volume}%
          <input
            type="range"
            min={0}
            max={100}
            value={d.volume}
            onChange={(e) => edit({ ...prefs, display: { ...d, volume: +e.target.value } })}
          />
        </label>
      </div>
      <h3>3. Test source refresh</h3>
      <button type="button" onClick={() => start(s.visits)}>
        Start refresh test
      </button>
      <p role="status">
        {count === undefined
          ? s.viewers + (s.viewers === 1 ? ' browser source connected' : ' browser sources connected')
          : count < s.visits && s.viewers
            ? 'Fresh connection detected. Check that the current phase is visible.'
            : 'Click Refresh cache of current page in OBS. Waiting for a connection…'}
      </p>
      <footer>
        <button type="button" onClick={close}>
          Cancel
        </button>
        <button className="primary">Save changes</button>
      </footer>
    </form>
  )
}
export function Link({ s, run, ask }: Tools) {
  const l = s.link
  const [write, change] = useState(s.prefs.write)
  const pending = l.status === 'connecting' || l.status === 'lost'
  return (
    <>
      {l.status === 'ready' ? (
        <>
          <h3>
            Connected as {l.login} in #{l.login}
          </h3>
          <p>{l.write && s.prefs.write ? 'Chat replies enabled' : 'Read only'}</p>
        </>
      ) : l.status === 'lost' ? (
        <p>AcroChat retries automatically. You can leave this window closed while the game continues.</p>
      ) : (
        <>
          <p>
            Sign in as the broadcaster in your system browser. Confirm the account before starting a
            game. Read access is enough to play.
          </p>
          {!pending && (
            <Check
              value={write}
              on={change}
              label="Send instructions, results and requested replies as me"
            />
          )}
        </>
      )}
      {l.warnings.map((w, i) => (
        <p className="note" key={i}>
          {w}
        </p>
      ))}
      <p role="status">{l.message}</p>
      <p>
        Viewers can see Twitch chat and usernames. AcroChat hides authors only on its ballot. No Whispers
        are required.
      </p>
      <footer>
        {pending ? (
          <button onClick={() => run({ type: 'abort' })}>Cancel connection</button>
        ) : (
          <>
            <button
              onClick={() =>
                ask(
                  { type: 'disconnect' },
                  'Disconnect Twitch?',
                  'Remove saved credentials from this computer. The game clock will keep running.',
                )
              }
            >
              Disconnect and forget
            </button>
            {l.status !== 'ready' && (
              <button
                className="primary"
                onClick={async () => {
                  if (
                    write === s.prefs.write ||
                    (await run({ type: 'preferences', prefs: { ...s.prefs, write } }))
                  )
                    await run({ type: 'connect' })
                }}
              >
                Open Twitch sign-in
              </button>
            )}
          </>
        )}
      </footer>
    </>
  )
}
