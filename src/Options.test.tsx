import { afterEach, expect, test, vi } from 'vitest'
import { render, fireEvent, cleanup, screen, waitFor } from '@testing-library/react'
import { Options } from './Options'
import { type State } from './control'
vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi
    .fn()
    .mockResolvedValueOnce({ name: 'Local', pairs: [['A', 'B', 'C']], enabled: false })
    .mockRejectedValueOnce('Invalid pack'),
}))
afterEach(cleanup)
const s = {
  public: { phase: 'lobby' },
  settings: {
    preset: 'show',
    autoPlay: false,
    randomPacks: false,
    minLetters: 3,
    maxLetters: 5,
    fixed: '',
    difficulty: 'easy',
    packs: [{ name: 'Test', pairs: [['one', 'two', 'three']], enabled: true }],
    blocked: [],
    exclusions: [],
    poll: 15,
    reveal: 3,
    write: 60,
    finale: 45,
    vote: 30,
    results: 12,
    delay: 5,
    extension: 15,
    rematch: 15,
    target: 0,
  },
  prefs: { display: {}, theme: 'system' },
} as unknown as State
const click = (v: string) => fireEvent.click(screen.getByText(v, { selector: 'button' }))
const input = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } })
test('pack editing, file results, format and preferences remain drafts until saved', async () => {
  const run = vi.fn().mockResolvedValue(true),
    close = vi.fn()
  render(<Options s={s} run={run} close={close} />)
  input('Format', 'openMic')
  input('Target points (0 for six rounds)', '30')
  input('Fixed letters for offline play', 'cat')
  fireEvent.click(screen.getByLabelText('Free topic'))
  click('Timing')
  input('Last call', '0')
  click('Screening')
  input('Blocked words, separated by commas', 'apple, berry')
  input('Excluded letter sequences, separated by commas', 'bo')
  click('Packs')
  click('New')
  input('Name', 'Sketches')
  input('Setup', 'Why?')
  click('Add pair')
  input('Preview', '0')
  click('Remove pair')
  input('Question pack', '0')
  fireEvent.click(screen.getByLabelText('Enabled'))
  click('Import')
  await screen.findByDisplayValue('Local')
  click('Remove pack')
  click('Export')
  await screen.findByRole('alert')
  click('Appearance')
  input('Host theme', 'dark')
  fireEvent.click(screen.getByLabelText(/Reduce motion/))
  fireEvent.click(screen.getByLabelText(/Keep monthly/))
  click('Save changes')
  await waitFor(() => expect(close).toHaveBeenCalled())
  expect(run.mock.calls[0][0].settings).toMatchObject({
    fixed: 'CAT',
    blocked: ['apple', 'berry'],
    exclusions: ['BO'],
    delay: 0,
    target: 30,
  })
})
test('automation and random packs are independent, reversible preferences', async () => {
  const run = vi.fn().mockResolvedValue(true)
  render(<Options s={s} run={run} close={vi.fn()} />)
  fireEvent.click(screen.getByLabelText('Choose a random enabled pack'))
  expect(screen.getByText(/Skip category polls/)).toBeTruthy()
  fireEvent.click(screen.getByLabelText('Automatic play'))
  expect(screen.queryByLabelText(/Hold letters/)).toBeNull()
  click('Screening')
  expect(screen.getByText(/Automatic play publishes/)).toBeTruthy()
  click('Packs')
  expect(screen.getByText('1 of 1 packs enabled')).toBeTruthy()
  click('Game')
  fireEvent.click(screen.getByLabelText('Free topic'))
  expect(screen.queryByLabelText(/Choose a random/)).toBeNull()
  fireEvent.click(screen.getByLabelText('Free topic'))
  click('Save changes')
  await waitFor(() =>
    expect(run.mock.calls[0][0].settings).toMatchObject({
      autoPlay: true,
      randomPacks: true,
      freeTopic: false,
    }),
  )
})
test('active match settings save appearance alone', async () => {
  const run = vi.fn().mockResolvedValue(false)
  render(<Options s={{ ...s, public: { ...s.public, phase: 'review' } }} run={run} close={vi.fn()} />)
  click('Save changes')
  expect(run.mock.calls[0][0].type).toBe('preferences')
})
