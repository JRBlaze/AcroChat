import { test, expect } from 'vitest'
import { readFileSync } from 'node:fs'
test('desktop supports system colors, keyboard focus and small windows', () => {
  const css = readFileSync('src/host.css', 'utf8')
  for (const rule of [
    'light-dark(',
    'forced-colors',
    'prefers-reduced-motion',
    ':focus-visible',
    'aspect-ratio',
    'max-width',
  ])
    expect(css).toContain(rule)
  expect(readFileSync('src/overlay/stage.css', 'utf8')).toContain('forced-color-adjust: none')
  expect(css).toContain('640px')
  expect(css).not.toMatch(/monospace/)
})
