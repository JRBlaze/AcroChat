import { test, expect } from 'vitest'
import { primary, title, shortcut, url, type State } from './control'
test('controls follow the gate and reserve last call', () => {
  const s = { public: { phase: 'review' }, canExtend: true, approved: 0 } as State
  const command = () => primary(s)?.[1].type
  expect(command()).toBe('extend')
  s.canExtend = false
  expect(command()).toBe('skip')
  s.approved = 1
  expect(command()).toBe('showcase')
  s.approved = 2
  expect(command()).toBe('publish')
  s.public.phase = 'writing'
  expect(command()).toBe('close')
  s.public.lastCall = true
  expect(primary(s)).toBeNull()
  s.public.paused = true
  expect(command()).toBe('resume')
  s.public.paused = false
  s.public.lastCall = false
  s.public.phase = 'recap'
  s.public.deadlineMs = null
  expect(command()).toBe('rematch')
  s.public.deadlineMs = 50
  expect(command()).toBe('stopRematch')
  s.public.phase = 'preview'
  expect(command()).toBe('open')
  s.public.phase = 'lobby'
  expect(command()).toBeUndefined()
  expect(title(s)).toBe('Show setup')
  s.public.phase = 'voting'
  s.public.finale = true
  expect(title(s)).toBe('Last Word')
  s.public.tiebreak = true
  expect(title(s)).toBe('Tiebreak')
  expect(url(8787)).toBe('http://127.0.0.1:8787/overlay')
})
test('ordinary typing never issues a command', () => {
  const key = (args: KeyboardEventInit, mac = false) => shortcut(new KeyboardEvent('keydown', args), mac)
  expect(key({ key: 'h' })).toBeUndefined()
  expect(key({ ctrlKey: true, shiftKey: true, code: 'KeyH' })).toBe('hide')
  expect(key({ metaKey: true, key: ',' }, true)).toBe('settings')
  expect(key({ ctrlKey: true, repeat: true })).toBeUndefined()
  expect(key({ ctrlKey: true, key: 'a' })).toBeUndefined()
})
