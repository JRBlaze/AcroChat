import type { Public } from '../../engine/types'

export interface Display {
  compact: boolean
  hidden: boolean
  muted: boolean
  volume: number
  reduced: boolean
}
export interface Frame {
  version: 1
  revision: number
  view: Public
  display: Display
}

// Short percussive sweeps. No samples, music, recurring timers or network assets.
const sounds = {
  open: [220, 850, 0.19],
  vote: [1040, 360, 0.22],
  warning: [340, 95, 0.13],
  victory: [260, 1450, 0.42],
} as const

class Cues {
  private audio?: AudioContext
  private last?: Public
  private warned = false

  private stop() {
    void this.audio?.close()
    this.audio = undefined
  }

  private play(cue: keyof typeof sounds, volume: number) {
    // In a browser with autoplay disabled, never queue stale audio for later.
    try {
      const ctx = (this.audio ??= new AudioContext())
      if (ctx.state === 'suspended') return this.stop()
      const [start, end, duration] = sounds[cue]
      const t = ctx.currentTime + (cue === 'victory' ? 0.8 : 0)
      const osc = ctx.createOscillator()
      const gain = ctx.createGain()
      osc.type = cue === 'warning' ? 'triangle' : 'sine'
      osc.frequency.setValueAtTime(start, t)
      osc.frequency.exponentialRampToValueAtTime(end, t + duration)
      gain.gain.setValueAtTime(0, t)
      gain.gain.linearRampToValueAtTime((0.19 * Math.min(volume, 100)) / 100, t + 0.009)
      gain.gain.exponentialRampToValueAtTime(0.0001, t + duration)
      osc.connect(gain)
      gain.connect(ctx.destination)
      osc.start(t)
      osc.stop(t + duration)
    } catch {
      this.stop()
    }
  }

  update(frame: Frame | null) {
    const last = this.last
    this.last = frame?.view
    if (!frame) return this.stop()
    const { view, display } = frame
    const changed = last?.phaseId !== view.phaseId
    if (changed) this.warned = false
    if (view.paused || display.muted || display.volume <= 0) return this.stop()
    // The delay gets a fresh backend phase ID but belongs to the same window.
    // Reconnects, unhiding and last call must never replay opening sounds.
    if (!last || view.lastCall) return
    if (changed) {
      if (view.phase === 'writing') this.play('open', display.volume)
      if (view.phase === 'voting') this.play('vote', display.volume)
      if (view.phase === 'results' && view.results.some((row) => row.winner))
        this.play('victory', display.volume)
    } else if (
      !this.warned &&
      last.remainingMs > 10000 &&
      view.remainingMs <= 10000 &&
      ['poll', 'writing', 'voting'].includes(view.phase)
    ) {
      this.warned = true
      this.play('warning', display.volume)
    }
  }
}

// Only the OBS entry imports this client. The embedded host preview never
// creates an EventSource or AudioContext. Any transport failure clears text.
export function connect(paint: (frame: Frame | null) => void) {
  const cues = new Cues()
  let timer: number
  let source: EventSource
  function clear() {
    source.onmessage = source.onerror = null
    source.close()
    window.clearTimeout(timer)
    cues.update(null)
    paint(null)
  }
  function retry() {
    clear()
    timer = window.setTimeout(open, 1500)
  }
  function heartbeat() {
    window.clearTimeout(timer)
    timer = window.setTimeout(retry, 12000)
  }
  function open() {
    let revision = -1
    source = new EventSource('/events')
    source.onerror = retry
    source.onmessage = ({ data }) => {
      let next: Frame
      try {
        next = JSON.parse(data)
        if (
          next.version !== 1 ||
          next.view.version !== 1 ||
          !Number.isSafeInteger(next.revision) ||
          typeof next.display.hidden !== 'boolean'
        )
          return retry()
      } catch {
        return retry()
      }
      heartbeat()
      if (next.revision < revision) return
      revision = next.revision
      const visible = next.display.hidden ? null : next
      cues.update(visible)
      paint(visible)
    }
    heartbeat()
  }
  open()
  return clear
}
