// Run all three custom formats with independent Chrome rendering the public source.
import { chromium } from 'playwright'
import { isolated } from './isolated.mjs'
import { resolve } from 'node:path'
import { setTimeout as pause } from 'node:timers/promises'
import assert from 'node:assert/strict'
const { root, boot } = isolated('modes')

await boot(async (page, click) => {
  const browser = await chromium.launch({ channel: 'chrome' })
  try {
    const obs = await browser.newPage({ viewport: { width: 1280, height: 720 } })
    await obs.goto('http://127.0.0.1:8787/overlay')
    await obs.waitForSelector('.ac-stage')
    const capture = async (n) => {
      await pause(230)
      await page.screenshot({ path: resolve(root, n + '.png') })
      await obs.screenshot({ path: resolve(root, n + '-obs.png') })
    }
    const has = async (name) => await page.getByRole('button', { name, exact: true }).count()
    const many = async (...list) => {
      for (const name of list) await click(name)
    }
    await click('OBS setup')
    await click('Start refresh test')
    await obs.reload()
    await page.getByText(/Fresh connection detected/).waitFor()
    await click('Cancel')
    for (const mode of ['show', 'openMic', 'quick']) {
      if (mode !== 'show') {
        await page.getByLabel('Format').selectOption(mode)
        await pause(220)
        await click('Edit rules')
        await page.getByLabel('Hold letters for host preview').check()
        if (mode === 'quick') {
          await page.getByLabel('Practice without points').check()
          await page.getByLabel('Free topic').check()
          await page.getByLabel('Count down to a rematch').check()
          await page.getByLabel('Fixed letters for offline play').fill('BICYCLE')
        }
        await click('Screening')
        await page.getByLabel('Publish screened answers automatically').check()
        await click('Save changes')
      }
      await click('Play offline')
      const total = mode === 'quick' ? 2 : 7
      for (let i = 1; i <= total; i++) {
        if (await has('Add picks')) {
          if (i === 7) await capture(mode + '-choice')
          await many('Add picks', 'Close poll', 'Advance clock')
        }
        if (await has('Reveal letters')) {
          if (i === 1 && mode === 'openMic') {
            await click('Reroll')
            await capture(mode + '-preview')
          }
          await click('Reveal letters')
        }
        await many('Open writing', 'Add writers')
        if (i === total || i === 1 || i === 5) await capture(mode + '-write' + i)
        if (mode === 'quick')
          assert.equal(
            await page.getByLabel('Chat message').getAttribute('placeholder'),
            '!acro  B I C Y C L E',
          )
        await many('Close writing', 'Advance clock')
        if (mode === 'show') {
          await many('Approve all unflagged', 'Publish ballot')
        }
        if (mode === 'quick')
          assert((await page.getByLabel('Chat message').getAttribute('placeholder')).includes('vote'))
        if (i === 1 && mode === 'show') {
          await click('Remove')
          assert.equal(await page.getByRole('button', { name: 'Remove', exact: true }).count(), 2)
          await capture('removed')
        }
        await many('Add votes', 'Close voting', 'Advance clock')
        if (i === 2 || i === 7) {
          await pause(1100)
          await capture(mode + '-results' + i)
        }
        await click('Continue')
        console.log(mode, i)
      }
      if (mode === 'quick') await click('Cancel rematch')
      await capture(mode + '-recap')
      await page.getByRole('button', { name: 'Rematch', exact: true }).waitFor()
      if (mode !== 'quick') assert((await obs.locator('body').innerText()).includes('Champion'))
      await click('Back to lobby')
    }
    console.log('Full three pairs, Open Mic and seven-letter free-topic practice passed.')
  } finally {
    await browser.close()
  }
})
