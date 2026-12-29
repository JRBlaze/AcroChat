// Only use the keyboard between native launch and teardown.
import { isolated } from './isolated.mjs'
import { resolve } from 'node:path'
import { setTimeout as pause } from 'node:timers/promises'
import assert from 'node:assert/strict'
const { root, boot } = isolated('keyboard')

await boot(async (page) => {
  const cap = async (name) => {
    await pause(240)
    await page.screenshot({ path: resolve(root, name + '.png') })
  }
  const active = async () =>
    page.evaluate(
      () =>
        document.activeElement.getAttribute('aria-label') ||
        document.activeElement.innerText?.replace(/\s+/g, ' ').trim(),
    )
  const seek = async (name) => {
    for (let k = 0; k < 55; k++) {
      if ((await active()) === name) return
      await page.keyboard.press('Tab')
    }
    throw new Error('Tab did not find ' + name + ' current ' + (await active()))
  }
  const press = async (name) => {
    await seek(name)
    await page.keyboard.press('Enter')
    await pause(120)
    console.log('Enter ' + name)
  }
  const assertFlow = async (n) => {
    const results = await page.evaluate(() =>
      [...document.querySelectorAll('.shell,main,aside,.deck,dialog[open]')]
        .filter((el) => el.scrollWidth > el.clientWidth + 2)
        .map((el) => [el.tagName, el.scrollWidth, el.clientWidth]),
    )
    console.log(n, 'overflow', JSON.stringify(results))
    assert.deepEqual(results, [])
  }
  await page.emulateMedia({ colorScheme: 'light' })
  const before = await page.locator('.shell').evaluate((el) => getComputedStyle(el).backgroundColor)
  await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' })
  assert.notEqual(
    before,
    await page.locator('.shell').evaluate((el) => getComputedStyle(el).backgroundColor),
  )
  await press('Settings')
  await page.keyboard.press('Escape')
  await pause(140)
  console.log('Settings focus returned to', await active())
  assert.equal(await active(), 'Settings')
  await seek('Rehearse offline')
  await cap('focus')
  await press('Rehearse offline')
  await press('Open writing')
  await press('Add writers')
  await press('Pause')
  const cdp = await page.context().newCDPSession(page)
  for (let s of [1.25, 1.5, 2]) {
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: Math.floor(1240 / s),
      height: Math.floor(820 / s),
      deviceScaleFactor: s,
      mobile: false,
    })
    await cap('scale-' + s)
    await assertFlow(s)
  }
  await cdp.send('Emulation.clearDeviceMetricsOverride')
  await press('Resume')
  for (const step of [
    'Close writing',
    'Advance clock',
    'Approve all unflagged',
    'Publish ballot',
    'Add votes',
    'Close voting',
    'Advance clock',
    'Continue',
  ])
    await press(step)
  for (let i = 1; i < 3; i++) {
    if (await page.getByRole('button', { name: 'Open writing', exact: true }).count())
      await press('Open writing')
    for (const step of [
      'Add writers',
      'Close writing',
      'Advance clock',
      'Approve all unflagged',
      'Publish ballot',
      'Add votes',
      'Close voting',
      'Advance clock',
      'Continue',
    ])
      await press(step)
  }
  assert((await page.locator('body').innerText()).includes('Error. Cat Not Found.'))
  await cap('keyboard-recap')
  await press('Rematch')
  await press('More')
  await press('Simulate channel clear')
  await press('Confirm')
  await cap('clear')
  await page.getByText('Overlay hidden', { exact: false }).first().waitFor()
  await page.keyboard.press('Control+Shift+h')
  await press('Resume')
  await cap('restore')
  console.log('Keyboard rehearsal, focus, scaling, rematch and channel clear passed')
})
