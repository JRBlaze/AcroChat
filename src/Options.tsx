import { useState, type ReactNode } from 'react'
import type { Settings, Pack } from '../engine/types'
import { presets, transfer, type State, type Run } from './control'
import { ArrowDownToLine, ArrowUpFromLine, Plus, Trash2 } from 'lucide-react'

export function Check({
  label,
  on,
  value,
}: {
  label: string
  on: (v: boolean) => void
  value: boolean
}) {
  return (
    <label className="check">
      <input type="checkbox" checked={value} onChange={(e) => on(e.target.checked)} />
      {label}
    </label>
  )
}
export function Select<T extends string>({
  label,
  value,
  options,
  on,
}: {
  label: string
  value: T
  options: Record<T, string>
  on: (v: T) => void
}) {
  return (
    <label>
      {label}
      <select value={value} onChange={(e) => on(e.target.value as T)}>
        {Object.entries<string>(options).map(([k, v]) => (
          <option key={k} value={k}>
            {v}
          </option>
        ))}
      </select>
    </label>
  )
}
export function NumberBox({
  label,
  value,
  min = 1,
  max = 600,
  on,
}: {
  label: string
  value: number
  min?: number
  max?: number
  on: (v: number) => void
}) {
  return (
    <label>
      {label}
      <input
        type="number"
        min={min}
        max={max}
        required
        value={Number.isNaN(value) ? '' : value}
        onChange={(e) => on(e.target.valueAsNumber)}
      />
    </label>
  )
}
const durations = {
  poll: 'Audience pick',
  reveal: 'Reveal',
  write: 'Writing',
  finale: 'Final writing',
  vote: 'Voting',
  results: 'Results',
  delay: 'Last call',
  extension: 'Add time',
  rematch: 'Rematch',
}
const flags = {
  autoPlay: 'Automatic play',
  randomPacks: 'Choose a random enabled pack',
  practice: 'Practice without points',
  freeTopic: 'Free topic',
  previousWinner: 'Let the last winner choose',
  autoRematch: 'Count down to a rematch',
  preview: 'Hold letters for host preview',
  handsFree: 'Publish screened answers automatically',
  perVote: 'One base point per vote',
  speed: 'Bonus for fastest voted entry',
  prediction: 'Bonus for backing the sole winner',
}
const tabs = ['Game', 'Timing', 'Screening', 'Packs', 'Appearance'] as const
type Tab = (typeof tabs)[number]
export function Options({ s, run, close }: { s: State; run: Run; close: () => void }) {
  const [tab, setTab] = useState<Tab>('Game')
  const [cfg, set] = useState(s.settings)
  const [prefs, change] = useState(s.prefs)
  const [problem, warn] = useState('')
  const [pack, choose] = useState(0)
  const [search, filter] = useState('')
  const matching = (query: string) =>
    cfg.packs
      .map((p, i) => ({ p, i }))
      .filter(({ p }) => p.name.toLowerCase().includes(query.trim().toLowerCase()))
  const results = matching(search)
  const [row, select] = useState(0)
  const [raw, edit] = useState({
    blocked: cfg.blocked.join(', '),
    exclusions: cfg.exclusions.join(', '),
  })
  const locked = s.public.phase !== 'lobby'
  function field<K extends keyof Settings>(key: K) {
    return (v: Settings[K]) => set({ ...cfg, [key]: v })
  }
  function flag(k: keyof typeof flags) {
    return <Check key={k} label={flags[k]} value={cfg[k]} on={field(k)} />
  }
  function section(name: Tab, content: ReactNode) {
    return (
      <section key={name} hidden={tab !== name}>
        <fieldset disabled={locked && name !== 'Appearance'}>
          <legend>{name}</legend>
          {content}
        </fieldset>
      </section>
    )
  }
  const current = cfg.packs[pack]
  function replace(p: Pack) {
    if (p.name !== current.name) filter('')
    field('packs')(cfg.packs.map((x, i) => (i === pack ? p : x)))
  }
  function add(p: Pack) {
    filter('')
    field('packs')([...cfg.packs, p])
    choose(cfg.packs.length)
    select(0)
  }
  async function file(i: number | null) {
    warn('')
    try {
      const incoming = await transfer(cfg, i)
      if (incoming) add(incoming)
    } catch (e) {
      warn(String(e))
    }
  }
  const list = (x: string) =>
    x
      .split(',')
      .map((v) => v.trim())
      .filter(Boolean)
  return (
    <form
      className="options"
      onSubmit={async (e) => {
        e.preventDefault()
        const settings = { ...cfg, blocked: list(raw.blocked), exclusions: list(raw.exclusions) }
        if (await run(locked ? { type: 'preferences', prefs } : { type: 'save', prefs, settings }))
          close()
      }}
    >
      <nav aria-label="Settings">
        {tabs.map((t) => (
          <button type="button" key={t} aria-pressed={t === tab} onClick={() => setTab(t)}>
            {t}
          </button>
        ))}
      </nav>
      {locked && tab !== 'Appearance' && (
        <p className="note">Game rules are locked until the show ends.</p>
      )}
      <div
        onInvalid={(e) => {
          const t = (e.target as HTMLElement).closest('fieldset')?.querySelector('legend')
            ?.textContent as Tab
          setTab(t)
        }}
      >
        {section(
          'Game',
          <>
            {flag('autoPlay')}
            <p>
              Screened entries go straight to voting. Flagged entries stay private. Quiet rounds get one
              extension, then play continues until you end the match or cancel a rematch.
            </p>
            <div className="grid">
              <Select label="Format" options={presets} value={cfg.preset} on={field('preset')} />
              {cfg.preset === 'openMic' ? (
                <NumberBox
                  label="Target points (0 for six rounds)"
                  min={0}
                  max={10000}
                  on={field('target')}
                  value={cfg.target}
                />
              ) : (
                <span />
              )}
              <NumberBox
                label="Shortest prompt"
                min={3}
                max={7}
                on={field('minLetters')}
                value={cfg.minLetters}
              />
              <NumberBox
                label="Longest prompt"
                min={3}
                max={7}
                on={field('maxLetters')}
                value={cfg.maxLetters}
              />
              <Select
                label="Letters"
                options={{ easy: 'Easy', normal: 'Normal', hard: 'Hard' }}
                on={field('difficulty')}
                value={cfg.difficulty}
              />
              <label>
                Fixed letters for offline play
                <input
                  placeholder="Random"
                  pattern="[a-zA-Z]{3,7}"
                  maxLength={7}
                  value={cfg.fixed}
                  onChange={(e) => field('fixed')(e.target.value.toUpperCase())}
                />
              </label>
            </div>
            <div className="grid checks">
              {flag('practice')}
              {flag('freeTopic')}
              {!cfg.freeTopic && flag('randomPacks')}
              {flag('previousWinner')}
              {!cfg.autoPlay && flag('preview')}
              {!cfg.autoPlay && flag('autoRematch')}
            </div>
            {!cfg.freeTopic && cfg.randomPacks && (
              <p>
                Skip category polls. Play each eligible pack once before repeats, even across rematches.
                Chat still picks the finale.
              </p>
            )}
            <h3>Scoring</h3>
            <p>
              By default, split six points by vote share, rounding up. Leaders get two more, plus one on
              a follow-up.
            </p>
            {flag('perVote')}
            {flag('speed')}
            {flag('prediction')}
          </>,
        )}
        {section(
          'Timing',
          <>
            <p>
              Times are in seconds. Last call runs once after each input timer to allow for stream delay.
            </p>
            <div className="grid timing">
              {(Object.keys(durations) as (keyof typeof durations)[]).map((k) => (
                <NumberBox
                  key={k}
                  label={durations[k]}
                  value={cfg[k]}
                  on={field(k)}
                  min={k === 'delay' ? 0 : 1}
                  max={k === 'delay' ? 60 : 600}
                />
              ))}
            </div>
          </>,
        )}
        {section(
          'Screening',
          <>
            {cfg.autoPlay ? (
              <p className="note">
                Automatic play publishes screened entries. Turn it off in Game to choose manual review.
              </p>
            ) : (
              flag('handsFree')
            )}
            <p>
              Review is on by default. Flagged entries always need approval. Twitch messages and
              usernames stay public even when the ballot hides authors.
            </p>
            <label>
              Blocked words, separated by commas
              <textarea
                value={raw.blocked}
                onChange={(e) => edit({ ...raw, blocked: e.target.value })}
              />
            </label>
            <label>
              Excluded letter sequences, separated by commas
              <textarea
                value={raw.exclusions}
                onChange={(e) => edit({ ...raw, exclusions: e.target.value.toUpperCase() })}
              />
            </label>
          </>,
        )}
        {section(
          'Packs',
          <div className="pack-editor">
            <div className="line wrap">
              <label className="grow">
                Find a pack
                <input
                  type="search"
                  value={search}
                  onChange={(e) => {
                    const query = e.target.value
                    filter(query)
                    const hits = matching(query)
                    if (hits.length && !hits.some(({ i }) => i === pack)) {
                      choose(hits[0].i)
                      select(0)
                    }
                  }}
                />
              </label>
              <p>
                {cfg.packs.filter((p) => p.enabled).length} of {cfg.packs.length} packs enabled
              </p>
            </div>
            <div className="line wrap">
              <label className="grow">
                Question pack
                <select
                  disabled={!results.length}
                  value={pack}
                  onChange={(e) => {
                    choose(+e.target.value)
                    select(0)
                  }}
                >
                  {results.map(({ p, i }) => (
                    <option value={i} key={i}>
                      {p.name} ({p.pairs.length})
                    </option>
                  ))}
                </select>
              </label>
              <button
                type="button"
                onClick={() => add({ name: 'New pack', enabled: true, pairs: [['', '', '']] })}
              >
                <Plus />
                New
              </button>
              <button type="button" onClick={() => file(null)}>
                <ArrowDownToLine />
                Import
              </button>
              <button type="button" disabled={!results.length} onClick={() => file(pack)}>
                <ArrowUpFromLine />
                Export
              </button>
            </div>
            {!results.length ? (
              <p role="status">No matching packs. Try a different name or clear the search.</p>
            ) : (
              <>
                <div className="line">
                  <label className="grow">
                    Name
                    <input
                      value={current.name}
                      maxLength={32}
                      onChange={(e) => replace({ ...current, name: e.target.value })}
                    />
                  </label>
                  <Check
                    label="Enabled"
                    value={current.enabled}
                    on={(v) => replace({ ...current, enabled: v })}
                  />
                  <button
                    type="button"
                    disabled={cfg.packs.length < 2}
                    onClick={() => {
                      filter('')
                      field('packs')(cfg.packs.filter((_, i) => i !== pack))
                      choose(0)
                      select(0)
                    }}
                  >
                    <Trash2 />
                    Remove pack
                  </button>
                </div>
                <div className="line">
                  <label className="grow">
                    Preview
                    <select value={row} onChange={(e) => select(+e.target.value)}>
                      {current.pairs.map((t, i) => (
                        <option key={i} value={i}>
                          {i + 1}. {t[0]}
                        </option>
                      ))}
                    </select>
                  </label>
                  <button
                    type="button"
                    onClick={() => {
                      replace({ ...current, pairs: [...current.pairs, ['', '', '']] })
                      select(current.pairs.length)
                    }}
                  >
                    Add pair
                  </button>
                  <button
                    type="button"
                    disabled={current.pairs.length === 1}
                    onClick={() => {
                      replace({ ...current, pairs: current.pairs.filter((_, i) => i !== row) })
                      select(0)
                    }}
                  >
                    Remove pair
                  </button>
                </div>
                {['Setup', 'Follow-up', 'Finale'].map((label, i) => (
                  <label key={label}>
                    {label}
                    <input
                      maxLength={90}
                      value={current.pairs[row][i]}
                      onChange={(e) => {
                        const p = structuredClone(current)
                        p.pairs[row][i] = e.target.value
                        replace(p)
                      }}
                    />
                  </label>
                ))}
              </>
            )}
            <p>Import adds a JSON pack. Save changes to keep edits and removals.</p>
          </div>,
        )}
        {section(
          'Appearance',
          <>
            <Select
              label="Host theme"
              value={prefs.theme}
              options={{ system: 'System', light: 'Light', dark: 'Dark' }}
              on={(theme) => change({ ...prefs, theme })}
            />
            <Check
              label="Reduce motion on the broadcast"
              value={prefs.display.reduced}
              on={(reduced) => change({ ...prefs, display: { ...prefs.display, reduced } })}
            />
            <Check
              label="Keep monthly and all-time Twitch records on this computer"
              value={prefs.history}
              on={(history) => change({ ...prefs, history })}
            />
            <p>Otherwise, totals last for this session only. Offline games stay separate.</p>
          </>,
        )}
      </div>
      {problem && <p role="alert">{problem}</p>}
      <footer>
        <button type="button" onClick={close}>
          Cancel
        </button>
        <button className="primary" type="submit">
          Save changes
        </button>
      </footer>
    </form>
  )
}
