import { test, expect } from 'vitest'
import { render } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import Wordmark from './brand'
test('provides an accessible mark, local proportional variable type and license', () => {
  const { getByRole } = render(<Wordmark className="logo" />)
  expect(getByRole('img', { name: 'AcroChat' }).getAttribute('class')).toBe('logo')
  expect(readFileSync('src/AtkinsonHyperlegibleNext.ttf').length).toBeGreaterThan(40000)
  expect(readFileSync('src/OFL.txt', 'utf8')).toContain('SIL OPEN FONT LICENSE')
  expect(readFileSync('src/font.css', 'utf8')).toContain('200 800')
})
