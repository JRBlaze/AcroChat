/** Rust acro-engine wire contract. Durations in Settings are seconds. */
export type Mode = 'demo' | 'offline' | 'live'
export type Phase = 'lobby' | 'poll' | 'preview' | 'reveal' | 'writing' | 'review' | 'voting' | 'results' | 'recap'
export type Triple = [string, string, string]
export interface Pack { name:string; enabled:boolean; pairs:Triple[] }
export interface Settings {
  preset:'show' | 'quick' | 'openMic'
  target:number // 0 = disabled
  autoPlay:boolean; randomPacks:boolean; bankVersion:number
  freeTopic:boolean; practice:boolean; autoRematch:boolean; previousWinner:boolean
  minLetters:number; maxLetters:number; difficulty:'easy' | 'normal' | 'hard'
  fixed:string // offline only, 3-7 letters or empty
  exclusions:string[]; blocked:string[]
  poll:number; reveal:number; write:number; finale:number; vote:number
  results:number; delay:number; extension:number; rematch:number
  preview:boolean // hold for host before revealing letters
  speed:boolean; prediction:boolean; perVote:boolean; handsFree:boolean
  packs:Pack[] // entire set including builtins
}
export interface Line { name:string; text:string }
export interface Standing { name:string; points:number; wins:number; votes:number; appearances:number }
export interface Outcome extends Line {
  number:number; winner:boolean; votes:number; points:number
  base:number; top:number; follow:number; speed:number; prediction:number
}
export interface Public {
  version:1; revision:number; phaseId:number; phase:Phase; paused:boolean
  nowMs:number; deadlineMs:number | null; remainingMs:number; durationMs:number; lastCall:boolean
  round:number; rounds:number; title:string; question:string; letters:string // unspaced uppercase
  category:string; practice:boolean; finale:boolean; tiebreak:boolean; finalists:string[]
  notice:string; previous:Line[]; choices:string[]; chooser:string // poll choices and optional previous winner
  entries:number; votes:number; ballotSize?:number; ballot:{number:number;text:string}[]
  results:Outcome[]; standings:Standing[]; champions:string[]; recap:Line[][]
}
export interface Entry extends Line {
  id:string; status:'pending'|'flagged'|'approved'|'rejected'; likely:boolean; number:number
}
export interface Host {
  public:Public; mode:Mode; settings:Settings; matchId:string
  entries:Entry[]; qualifying:number; featured:number; approved:number
  preview:string; log:string[]; canUndo:boolean; canExtend:boolean
  scores:(Standing & {id:string;champion:boolean})[]; recap:Line[][]
}
export type Action =
  | {type:'start'; mode:Mode}
  | {type:'configure'; settings:Settings}
  | {type:'approve'|'reject'|'block'; id:string}
  | {type:'choose'; number:number}
  | {type:'chat'; name:string; text:string}
  | {type:'pause'|'resume'|'extend'|'close'|'skip'|'reroll'|'open'|'cancel'|'undo'|'end'|'rematch'|'stopRematch'|'lobby'|'approveAll'|'publish'|'showcase'|'script'|'advance'|'clear'}
