import { useCallback, useLayoutEffect, useRef, type ReactNode } from 'react'
import type { Line, Outcome, Public } from '../../engine/types'
import Wordmark from '../brand'
import type { Display } from './broadcast'
import './stage.css'

export type { Display } from './broadcast'
interface Props {
  view: Public
  display: Display
  preview?: boolean
}

// Work at the design resolution even in a small host preview. The same words
// then break in precisely the same places in the host and in a 720p source.
function useStageSize() {
  const root = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const stage = root.current!
    function scale() {
      const zoom = Math.min(stage.clientWidth / 1920, stage.clientHeight / 1080)
      stage.style.setProperty('--ac-zoom', String(zoom))
    }
    scale()
    const observer = new ResizeObserver(scale)
    observer.observe(stage)
    return () => observer.disconnect()
  }, [])
  return root
}

interface FitProps {
  max: number
  children: ReactNode
  className?: string
}

// Measure rendered glyphs, including long names and unbroken wide words.
// Binary search runs only on text/slot changes and after the local font loads.
function Fit({ max, children, className = '' }: FitProps) {
  const box = useRef<HTMLDivElement>(null)
  const last = useRef('')
  const measure = useCallback(() => {
    const area = box.current!
    const text = area.firstElementChild as HTMLElement
    let low = 1,
      high = max
    text.style.fontSize = max + 'px'
    if (text.offsetHeight <= area.clientHeight && text.scrollWidth <= area.clientWidth) return
    while (low < high) {
      const size = Math.ceil((low + high) / 2)
      text.style.fontSize = size + 'px'
      if (text.offsetHeight <= area.clientHeight && text.scrollWidth <= area.clientWidth) low = size
      else high = size - 1
    }
    text.style.fontSize = low + 'px'
  }, [max])
  useLayoutEffect(() => {
    const label = box.current!.textContent
    if (label !== last.current) {
      last.current = label
      measure()
    }
  })
  useLayoutEffect(() => {
    const area = box.current!
    const observer = new ResizeObserver(measure)
    observer.observe(area)
    void document.fonts.ready.then(() => {
      if (area.isConnected) measure()
    })
    return () => observer.disconnect()
  }, [measure])
  return (
    <div className={'ac-fit ' + className} ref={box}>
      <div>{children}</div>
    </div>
  )
}

function Night() {
  return (
    <svg className="ac-night" viewBox="0 0 1920 1080" aria-hidden="true">
      <path d="M175 95a87 87 0 1 0 105 105A104 104 0 0 1 175 95" fill="var(--ac-paper)" />
      <path
        d="m370 215 12 42 42 12-42 12-12 42-12-42-42-12 42-12Zm1210 150 16 52 52 16-52 16-16 52-16-52-52-16 52-16Z"
        fill="var(--ac-orange)"
      />
      <path
        d="M0 460h120v167h46V493h120v149h73v91h53v-65h83v154h108v92h72v35h210v-63h67v87h114v-50h120v-52h175v-27h108V702h62V600h96v113h72V440h100v123h17V395h94v685H0Z"
        fill="#1b2740"
      />
      <path
        d="M0 626h68v40h30v38h20v160h32V755h71v42h83v122h60v-63h76v64h114v55h105v-42h126v107h110v-68h124v25h201v-74h90v-52h100v-49h66v102h72V789h95v48h80V692h129v73h68v315H0Z"
        fill="#253552"
      />
      <path
        d="M42 763h24m119 74h29m187 97h24m192-44h21m755 13h34m141-69h21m184-197h26m0 38h26m13 77h40m-40 39h40m-40 39h40"
        stroke="var(--ac-paper)"
        strokeWidth="12"
      />
      <path
        d="M43 522h16m14 0h16m-46 36h16m142 14h15m14 0h15m-15 31h15m0 31h15m47 68h17m-17 32h17m1216-56h16m14 0h16m-16 33h16m122-183h21m15 0h21m-57 34h21m-24 176h19m-19 37h19M130 943h26m702 24h33m455-25h18"
        stroke="#8192ab"
        strokeWidth="11"
      />
      <path
        d="M0 965h214v58h260v-63h64v45h106v56h610v-50h72v16h175v-96h82v79h77v-62h148v-97h112v229H0Z"
        fill="var(--ac-ink)"
      />
      <g fill="none" stroke="var(--ac-mint)" strokeWidth="10" strokeLinecap="round">
        <path d="M1748 440V216m-37 224 37-167 35 167m-68-58h63" />
        <path d="M1703 250a60 60 0 0 1 0-88m-31-31a103 103 0 0 0 0 150m121-31a60 60 0 0 0 0-88m31-31a103 103 0 0 1 0 150" />
      </g>
      <circle cx="1748" cy="206" r="23" fill="var(--ac-orange)" />
    </svg>
  )
}

function Lobby({ compact, view }: { compact: boolean; view: Public }) {
  return (
    <div className="ac-lobby">
      {!compact && <Night />}
      <Wordmark className="ac-logo" />
      <div className="ac-example">S O S</div>
      <div className="ac-invite">
        Type <b>!acro</b> Snacks On Standby
      </div>
      <Fit max={44} className="ac-explain">
        {view.notice || 'Match each initial in Twitch chat. Then vote with '}{' '}
        {!view.notice && <b>!vote 2</b>}
      </Fit>
    </div>
  )
}

const phaseLabels = {
  lobby: 'Lobby',
  poll: 'Pick',
  preview: 'Up next',
  reveal: 'Get ready',
  writing: 'Write',
  review: 'In review',
  voting: 'Vote',
  results: 'Results',
  recap: 'Rematch',
}
function Header({ view }: { view: Public }) {
  const seconds = Math.ceil(view.remainingMs / 1000)
  const timed = view.durationMs > 0
  const warn = timed && seconds <= 10 && ['poll', 'writing', 'voting'].includes(view.phase)
  return (
    <div className="ac-top" data-warn={warn || view.lastCall}>
      <Wordmark className="ac-logo" />
      <Fit className="ac-round" max={40}>
        {view.practice && <b>Practice · </b>}
        {view.finale || view.phase === 'recap'
          ? 'Show finale'
          : 'Round ' + view.round + ' of ' + view.rounds}
        {view.phase !== 'recap' && <b> / {view.title}</b>}
      </Fit>
      <div className="ac-status" role="status">
        {view.paused
          ? 'Paused'
          : view.lastCall
            ? 'Last call'
            : warn
              ? 'Time running out'
              : view.phase === 'recap' && !timed
                ? 'Recap'
                : phaseLabels[view.phase]}
      </div>
      {timed && (
        <div className="ac-clock" role="timer">
          {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, '0')}
        </div>
      )}
    </div>
  )
}

function Story({ lines }: { lines: Line[] }) {
  return (
    <>
      {lines.map((line, i) => (
        <Fit className="ac-history" key={i} max={46}>
          {line.text} <span>— {line.name}</span>
        </Fit>
      ))}
    </>
  )
}

function Question({ view }: { view: Public }) {
  return (
    <div className="ac-writing">
      <div className="ac-copy">
        <Story lines={view.previous} />
        {view.finale && (
          <Fit className="ac-finalists" max={42}>
            Finalists · {view.finalists.join(' & ')}
          </Fit>
        )}
        <Fit className="ac-question" max={92}>
          {view.question}
        </Fit>
      </div>
      <Fit
        className={'ac-letters ' + (view.phase === 'reveal' ? 'ac-intro' : '')}
        max={view.letters ? 340 : 80}
      >
        {view.letters
          ? [...view.letters].map((letter, i) => (
              <span key={i} style={{ animationDelay: i * 120 + 'ms' }}>
                {letter}
              </span>
            ))
          : 'Initials coming up'}
      </Fit>
    </div>
  )
}

function Ballot({ view }: { view: Public }) {
  // The original size survives a refresh, a removal and the Last call window.
  const slots = view.ballotSize ?? Math.max(1, ...view.ballot.map((row) => row.number))
  return (
    <div className="ac-ballot">
      <Fit max={62} className="ac-stem">
        {view.question} <span>{[...view.letters].join(' ')}</span>
      </Fit>
      <div
        className="ac-options"
        style={{
          gridTemplateRows: 'repeat(' + (slots > 4 ? Math.ceil(slots / 2) : slots) + ', minmax(0, 1fr))',
        }}
      >
        {Array.from({ length: slots }, (_, i) => {
          const row = view.ballot.find((item) => item.number === i + 1)
          return (
            <div key={i} className="ac-slot" data-removed={!row}>
              <span className="ac-number">{i + 1}</span>
              <Fit max={slots > 4 ? 48 : 62}>{row?.text ?? 'Removed'}</Fit>
            </div>
          )
        })}
      </div>
    </div>
  )
}

function Poll({ view }: { view: Public }) {
  return (
    <div className="ac-poll">
      {view.finale && (
        <Fit className="ac-finalists" max={48}>
          Finalists · {view.finalists.join(' & ')}
        </Fit>
      )}
      <Fit max={80} className="ac-stem">
        {view.finale ? 'Which joke gets the Last Word?' : 'Pick the next category'}
      </Fit>
      {view.choices.map((choice, i) => (
        <div className="ac-slot" key={i}>
          <span className="ac-number">{i + 1}</span>
          <Fit max={84}>{choice}</Fit>
        </div>
      ))}
    </div>
  )
}

function Credit({ row, view }: { row: Outcome; view: Public }) {
  return (
    <span className="ac-credit">
      {row.winner && <b>Winner · </b>}
      {row.name} · {row.votes} {row.votes === 1 ? 'vote' : 'votes'}
      {!view.finale && !view.practice && (
        <>
          {' '}
          ·{' '}
          <b>
            +{row.points} {row.points === 1 ? 'pt' : 'pts'}
          </b>{' '}
          ({row.base} base{row.top > 0 && ' + ' + row.top + ' top'}
          {row.follow > 0 && ' + 1 follow-up'}
          {row.speed > 0 && ' + 1 first'}
          {row.prediction > 0 && ' + 1 pick'})
        </>
      )}
    </span>
  )
}

function Results({ view }: { view: Public }) {
  const first = view.results[0]?.winner ? view.results[0] : null
  const rest = first ? view.results.slice(1) : view.results
  return (
    <div className="ac-results">
      <Story lines={view.previous} />
      {first && (
        <div className="ac-feature">
          <Fit className="ac-winner" max={112}>
            {first.text}
          </Fit>
          <Fit className="ac-reveal" max={46}>
            <Credit row={first} view={view} />
          </Fit>
        </div>
      )}
      {!view.results.length && (
        <Fit max={62} className="ac-winner">
          No entries remain on screen.
        </Fit>
      )}
      {rest.length > 0 && (
        <div
          className={first ? 'ac-others ac-reveal' : 'ac-others'}
          style={{ gridTemplateColumns: rest.length > 3 ? '1fr 1fr' : '1fr' }}
        >
          {rest.map((row) => (
            <Fit key={row.number} max={42}>
              {row.text} <Credit row={row} view={view} />
            </Fit>
          ))}
        </div>
      )}
    </div>
  )
}

function Recap({ view }: { view: Public }) {
  const winners = view.results.filter((row) => row.winner)
  return (
    <div className="ac-recap">
      <div className="ac-finish">
        <Fit max={90} className="ac-champs">
          {view.champions.length ? (
            <>
              <span>{view.champions.length === 1 ? 'Champion' : 'Co-champions'}</span>
              {view.champions.join(' & ')}
            </>
          ) : (
            'Show recap'
          )}
        </Fit>
        <Story lines={view.previous} />
        {winners.map((row) => (
          <Fit className="ac-last" key={row.number} max={68}>
            {row.text} <span>— {row.name}</span>
          </Fit>
        ))}
      </div>
      {view.standings.length > 0 && (
        <div className="ac-scores">
          <div className="ac-board-title">
            {view.standings.length > 8 ? 'Top 8 by points' : 'Match standings'}
          </div>
          {view.standings.slice(0, 8).map((row, i) => (
            <div key={i} className="ac-score">
              <Fit max={42}>{row.name}</Fit>
              <b>{row.points}</b>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

function Content({ view }: { view: Public }) {
  switch (view.phase) {
    case 'poll':
      return <Poll view={view} />
    case 'voting':
      return <Ballot view={view} />
    case 'results':
      return <Results view={view} />
    case 'recap':
      return <Recap view={view} />
    default:
      return <Question view={view} />
  }
}

const counts = ['', '', '', 'three', 'four', 'five', 'six', 'seven']
function Command({ view }: { view: Public }) {
  if (view.paused && ['writing', 'voting', 'poll'].includes(view.phase))
    return <>Please wait for the clock to resume before playing.</>
  switch (view.phase) {
    case 'poll':
      return (
        <>
          {view.chooser ? view.chooser + ' chooses with ' : 'Type '}
          <b>!pick 1</b> or <b>!pick 2</b>
        </>
      )
    case 'writing':
      return (
        <>
          {view.finale && 'Finalists only · '}Type <b>!acro</b> followed by {counts[view.letters.length]}{' '}
          words starting with <b>{[...view.letters].join(' ')}</b>
        </>
      )
    case 'voting':
      return (
        <>
          Type <b>!vote</b> and a number in chat
          {view.finale ? ' · Finalists sit out' : ' · No self-votes'}
        </>
      )
    case 'review':
      return <>Entries closed · The host is reviewing answers</>
    case 'results':
      return (
        <>
          {view.question} <b>{[...view.letters].join(' ')}</b>
        </>
      )
    case 'recap':
      return <>{view.durationMs > 0 ? 'Another show starts soon' : 'Thanks for playing'}</>
    default:
      return (
        <>
          Get ready to type <b>!acro</b> and one word per initial
        </>
      )
  }
}

function Footer({ view }: { view: Public }) {
  const voting = view.phase === 'voting' || view.phase === 'poll'
  const writing = view.phase === 'writing' || view.phase === 'review'
  return (
    <div className="ac-bottom">
      <Fit max={52} className="ac-command">
        <Command view={view} />
      </Fit>
      {voting && (
        <div className="ac-count">
          {view.votes} {view.votes === 1 ? 'vote' : 'votes'}
        </div>
      )}
      {writing && (
        <div className="ac-count">
          {view.entries} {view.entries === 1 ? 'entry' : 'entries'}
        </div>
      )}
      {view.durationMs > 0 && (
        <div className="ac-progress" data-warning={view.remainingMs <= 10000}>
          <div style={{ width: Math.min(100, (view.remainingMs / view.durationMs) * 100) + '%' }} />
        </div>
      )}
    </div>
  )
}

export default function Stage({ view, display, preview = false }: Props) {
  const root = useStageSize()
  const compact =
    display.compact &&
    ['lobby', 'writing', 'reveal', 'preview', 'review'].includes(view.phase) &&
    view.previous.every((line) => line.name.length + line.text.length <= 56)
  return (
    <div ref={root} className="ac-stage" aria-hidden={preview} data-phase-id={view.phaseId}>
      {!display.hidden && (
        <div className="ac-plane" data-reduced={display.reduced} data-compact={compact}>
          <div className="ac-sheet">
            {view.phase === 'lobby' ? (
              <Lobby view={view} compact={compact} />
            ) : (
              <>
                <Header view={view} />
                <Content key={view.phaseId} view={view} />
                {view.notice && (
                  <Fit max={40} className="ac-notice">
                    {view.notice}
                  </Fit>
                )}
                <Footer view={view} />
              </>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
