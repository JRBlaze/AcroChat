// Run against an isolated packaged WebView2 host. This never invokes the installer.
import { isolated } from './isolated.mjs'
import { resolve } from 'node:path'
import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
const { root, boot } = isolated('updates')
const expected = process.argv[3]
assert.ok(['unavailable', 'current', 'available'].includes(expected))
await boot(async (page, click) => {
  const action = expected === 'available' ? 'Update available' : 'Updates'
  await page.getByRole('button', { name: action, exact: true }).waitFor({ timeout: 18000 })
  await click(action)
  const dialog = page.getByRole('dialog')
  const status =
    expected === 'current'
      ? /up to date/
      : expected === 'available'
        ? /is available\./
        : /Could not check/
  await dialog.getByText(status).waitFor({ timeout: 18000 })
  const inspect = async (name) => {
    await page.screenshot({ path: resolve(root, name + '.png') })
    assert.ok(await dialog.evaluate((d) => d.scrollWidth <= d.clientWidth + 1))
    await page.evaluate(readFileSync('node_modules/axe-core/axe.min.js', 'utf8'))
    assert.deepEqual(
      await page.evaluate(async () =>
        (
          await window.axe.run(document.querySelector('dialog'), {
            runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'],
          })
        ).violations.map((v) => v.id),
      ),
      [],
    )
  }
  await inspect(expected)
  await click('Check for updates')
  await dialog.getByText(status).waitFor({ timeout: 18000 })
  await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' })
  if (expected === 'available') {
    await click('Download update')
    await dialog.getByText(/downloaded and verified/).waitFor({ timeout: 190000 })
    await inspect('verified')
    await click('Later')
    await click('Rehearse offline')
    await click('Updates')
    assert.ok(await dialog.getByRole('button', { name: 'Install and restart' }).isDisabled())
    await inspect('deferred')
  } else {
    await inspect(expected + '-dark')
  }
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'hidden' })
  assert.equal(await page.evaluate(() => document.activeElement.innerText), 'Updates')
  const pageText = await (await fetch('http://127.0.0.1:8787/overlay')).text()
  assert.ok(!pageText.includes('latest.json'))
  console.log(
    'Passed automatic check, manual check, accessibility, layout, host isolation and Escape for',
    expected,
  )
})
