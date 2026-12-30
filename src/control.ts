import type { Action, Host, Settings, Pack } from '../engine/types'
import type { Display } from './overlay/broadcast'
import { invoke } from '@tauri-apps/api/core'
export type Preferences = {
  display: Display
  theme: 'system' | 'light' | 'dark'
  port: number
  history: boolean
  write: boolean
}
export interface Stats {
  id: string
  name: string
  points: number
  votes: number
  wins: number
  best: number
}
export interface State extends Host {
  serial: number
  prefs: Preferences
  viewers: number
  visits: number
  platform: string
  issue: string
  link: {
    status: 'offline' | 'connecting' | 'ready' | 'lost'
    login: string
    warnings: string[]
    message: string
    outgoing: string
    write: boolean
  }
}
export type Request =
  | Action
  | { type: 'save'; prefs: Preferences; settings: Settings }
  | { type: 'preferences'; prefs: Preferences }
  | { type: 'erase'; id?: string }
  | { type: 'hide' | 'connect' | 'disconnect' | 'abort' | 'retry' | 'copy' | 'loss' | 'forget' }
export type Run = (action: Request) => Promise<boolean>
export const url = (port: number) => 'http://127.0.0.1:' + port + '/overlay'
export const send = (action: Request, phaseId: number) => invoke<State>('act', { action, phaseId })
export type Snapshot = Omit<State, 'settings'> & { settings: Settings | null }
export const read = (serial: number) => invoke<Snapshot | null>('snapshot', { serial })
export const records = (period: string) => invoke<Stats[]>('records', { period })
export const transfer = (settings: Settings, index: number | null) =>
  invoke<Pack | null>('pack_file', { settings, index })
export function shortcut(e: KeyboardEvent, mac: boolean) {
  if (e.repeat || e.altKey || !(mac ? e.metaKey : e.ctrlKey)) return
  if (e.shiftKey && e.code === 'KeyH') return 'hide'
  if (!e.shiftKey && e.key === ',') return 'settings'
}
export const presets = { show: 'Three pairs', quick: 'Quick pair', openMic: 'Open Mic' }
export const phases = {
  lobby: 'Lobby',
  poll: 'Audience pick',
  preview: 'Preview',
  reveal: 'Reveal',
  writing: 'Writing',
  review: 'Review',
  voting: 'Voting',
  results: 'Results',
  recap: 'Show recap',
}
export function primary(s: State): [string, Request] | null {
  const v = s.public
  if (v.paused) return ['Resume', { type: 'resume' }]
  if (v.phase === 'preview') return ['Reveal letters', { type: 'open' }]
  if (v.phase === 'review') {
    if (s.approved >= 2) return ['Publish ballot', { type: 'publish' }]
    if (s.canExtend) return ['Reopen writing', { type: 'extend' }]
    if (s.approved === 1 && !v.finale) return ['Showcase', { type: 'showcase' }]
    return [v.finale ? 'Use standings' : 'Skip round', { type: 'skip' }]
  }
  if (v.phase === 'recap')
    return v.deadlineMs === null
      ? ['Rematch', { type: 'rematch' }]
      : ['Cancel rematch', { type: 'stopRematch' }]
  if (v.phase === 'lobby' || v.lastCall) return null
  return [
    v.phase === 'results'
      ? 'Continue'
      : v.phase === 'reveal'
        ? 'Open writing'
        : 'Close ' + (v.phase === 'poll' ? 'poll' : v.phase),
    { type: 'close' },
  ]
}
export function title(s: State) {
  const v = s.public
  if (v.phase === 'lobby') return 'Show setup'
  if (v.phase === 'recap') return 'Final standings'
  if (v.finale) return v.tiebreak ? 'Tiebreak' : 'Last Word'
  return 'Round ' + v.round + ' of ' + v.rounds
}
