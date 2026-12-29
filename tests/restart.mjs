// Relaunch the same isolated profile after a score commit and an interrupted write.
import { createServer } from 'node:net'
import { isolated } from './isolated.mjs'
import { resolve } from 'node:path'
import { setTimeout as pause } from 'node:timers/promises'
import assert from 'node:assert/strict'
const { root, boot } = isolated('recovery')
const scratch = createServer()
await new Promise((ok, bad) => scratch.on('error', bad).listen(0, '127.0.0.1', ok))
const port = scratch.address().port
await new Promise((ok) => scratch.close(ok))
const hold = createServer()
await new Promise((ok, bad) => hold.on('error', bad).listen(8787, '127.0.0.1', ok))
try {
  await boot(async (page, click) => {
    await page.getByText(/Port 8787 is unavailable/).waitFor()
    await page.screenshot({ path: resolve(root, 'occupied.png') })
    await click('OBS setup')
    await page.getByLabel('Port (except 3000)').fill('3000')
    await click('Save changes')
    await page
      .getByText(/reserved for Twitch/)
      .first()
      .waitFor()
    await page.getByLabel('Port (except 3000)').fill(String(port))
    await click('Save changes')
    assert.equal((await fetch('http://127.0.0.1:' + port + '/overlay')).status, 200)
    await page.keyboard.press('Control+,')
    await click('Appearance')
    await page.getByLabel('Host theme').selectOption('dark')
    await click('Save changes')
    await click('Rehearse offline')
    await click('Open writing')
    for (const name of [
      'Add writers',
      'Close writing',
      'Advance clock',
      'Approve all unflagged',
      'Publish ballot',
      'Add votes',
      'Close voting',
      'Advance clock',
      'Continue',
      'Open writing',
      'Add writers',
    ])
      await click(name)
    await page.screenshot({ path: resolve(root, 'interrupted.png') })
  })
  await boot(async (page, click) => {
    await page.getByRole('button', { name: 'Resume', exact: true }).waitFor()
    assert.equal(await page.locator('.shell').getAttribute('data-theme'), 'dark')
    assert.equal((await fetch('http://127.0.0.1:' + port + '/overlay')).status, 200)
    const row = page.getByRole('row').filter({ hasText: 'Mira' })
    assert((await row.innerText()).includes('8'))
    await page.screenshot({ path: resolve(root, 'recovered.png') })
    for (const name of ['Resume', 'Reveal letters', 'Open writing']) await click(name)
    assert.equal(await page.locator('.entry').count(), 0)
    console.log(
      'Passed port conflict and retry, persisted port and theme, paused restart, eight points retained and clean reopening.',
    )
  })
} finally {
  hold.close()
}
