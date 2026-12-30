// Exercise an isolated Windows build, never a user profile or a Twitch service.
import { chromium } from 'playwright'
import { spawn, execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { setTimeout as pause } from 'node:timers/promises'
import assert from 'node:assert/strict'
import { createServer } from 'node:net'
const dir = resolve('evidence', process.argv[2] || 'baseline')
const profile = resolve(dir, 'session-' + Date.now())
mkdirSync(profile, { recursive: true })
const check = createServer()
await new Promise((ok, bad) => check.on('error', bad).listen(0, '127.0.0.1', ok))
const audiencePort = check.address().port
await new Promise((ok) => check.close(ok))
const started = Date.now()
const child = spawn(resolve(process.argv[3] || 'src-tauri/target/debug/acrochat.exe'), [], {
  windowsHide: true,
  env: {
    ...process.env,
    ACROCHAT_DATA_DIR: profile,
    WEBVIEW2_USER_DATA_FOLDER: resolve(profile, 'webview'),
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:
      '--remote-debugging-port=19981 --remote-debugging-address=127.0.0.1',
  },
})
child.stderr.on('data', (d) => console.error(String(d).slice(0, 240)))
const native = (action, file = '') =>
  execFileSync(
    'powershell.exe',
    [
      '-NoProfile',
      '-ExecutionPolicy',
      'Bypass',
      '-File',
      resolve('tests/native.ps1'),
      String(child.pid),
      action,
      file,
    ],
    { windowsHide: true, timeout: 12000, encoding: 'utf8' },
  )
const audit = async (p, name) => {
  await p.evaluate(readFileSync('node_modules/axe-core/axe.min.js', 'utf8'))
  const result = await p.evaluate(async () =>
    (await window.axe.run({ runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'] })).violations.map(
      (v) => [v.id, v.nodes.map((n) => n.target)],
    ),
  )
  console.log(name, 'axe findings', JSON.stringify(result).slice(0, 480))
  writeFileSync(resolve(dir, name + '.json'), JSON.stringify(result))
}
let browser, source, page
try {
  for (let i = 0; i < 80 && !browser; i++) {
    await pause(200)
    try {
      browser = await chromium.connectOverCDP('http://127.0.0.1:19981', { timeout: 1500 })
    } catch {}
  }
  assert(browser, 'Could not attach to test WebView2')
  const context = browser.contexts()[0]
  page = context.pages()[0] || (await context.waitForEvent('page', { timeout: 6000 }))
  page.setDefaultTimeout(4500)
  page.on('pageerror', (e) => console.log('Host error', e.message))
  await page.waitForSelector('.shell')
  console.log('Host ready in', Date.now() - started, 'ms', page.url(), browser.version())
  source = await chromium.launch({ channel: 'chrome', headless: true })
  const obs = await source.newPage({ viewport: { width: 1280, height: 720 } })
  obs.on('pageerror', (e) => console.log('Source error', e.message))
  obs.setDefaultTimeout(4000)
  // Use a separate audience endpoint even if the broadcaster is already running.
  await page.getByRole('button', { name: 'OBS setup', exact: true }).last().click()
  await page.getByLabel('Port (except 3000)').fill(String(audiencePort))
  await page.getByRole('button', { name: 'Save changes' }).click()
  await page.locator('dialog').waitFor({ state: 'hidden' })
  await obs.goto('http://127.0.0.1:' + audiencePort + '/overlay')
  await obs.waitForSelector('.ac-stage')
  const checkFont = async (p) =>
    assert(
      await p.evaluate(async () => {
        await document.fonts.ready
        return [...document.fonts].some(
          (f) => f.status === 'loaded' && f.family.includes('Atkinson Hyperlegible Next'),
        )
      }),
    )
  await checkFont(page)
  await checkFont(obs)
  const click = async (name) => {
    await page.getByRole('button', { name, exact: true }).first().click()
    await pause(80)
  }
  const capture = async (name, both = true) => {
    await pause(260)
    await page.screenshot({ path: resolve(dir, name + '.png') })
    if (both) await obs.screenshot({ path: resolve(dir, name + '-obs.png') })
    console.log(name)
  }
  await capture('lobby')
  console.log(native('perf'))
  await audit(page, 'host-lobby')
  await audit(obs, 'source-lobby')
  await page.keyboard.press('Control+,')
  await click('Packs')
  const pack = resolve(profile, 'test-pack.json')
  await click('Export')
  native('choose', pack)
  // A native picker can close before the validated export reaches disk.
  let custom
  for (let i = 0; i < 100 && !custom; i++) {
    await pause(100)
    try {
      custom = JSON.parse(readFileSync(pack, 'utf8'))
    } catch (error) {
      if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error
    }
  }
  assert(custom, 'The pack export did not finish')
  assert.equal(custom.pairs.length, 8)
  writeFileSync(
    pack,
    JSON.stringify({
      name: 'Rehearsal test',
      enabled: true,
      pairs: [['Who knocked?', 'What did they want?', 'Who came next?']],
    }),
  )
  await click('Import')
  native('choose', pack)
  await page.locator('input[value="Rehearsal test"]').waitFor()
  await click('Cancel')
  await page.keyboard.press('Control+,')
  await click('Appearance')
  await page.getByLabel('Host theme').selectOption('dark')
  await click('Save changes')
  await capture('dark', false)
  await page.emulateMedia({ reducedMotion: 'reduce', forcedColors: 'active' })
  await capture('contrast', false)
  await page.emulateMedia({ reducedMotion: 'no-preference', forcedColors: 'none' })
  await page.keyboard.press('Control+,')
  await click('Appearance')
  await page.getByLabel('Host theme').selectOption('light')
  await click('Save changes')
  await click('Rehearse offline')
  for (const [i, line] of ['Cat Ate Router', 'Restart The Cat', 'Error. Cat Not Found.'].entries()) {
    await capture('reveal' + i)
    if (await page.getByText('Open writing', { exact: true }).count()) await click('Open writing')
    await click('Add writers')
    if (!i) {
      await capture('writing')
      await audit(page, 'host-writing')
      await audit(obs, 'source-writing')
      native('resize', '840x600')
      await capture('small', false)
      native('resize', '1600x1000')
      await capture('large', false)
      native('resize', '1256x859')
      await page.getByLabel('Chat message').fill('!acro Cat Ate Router')
      await click('Send')
      await page
        .getByText(/Someone already entered/)
        .first()
        .waitFor()
      await click('More')
      const beforeLoss = await obs.locator('.ac-stage').getAttribute('data-phase-id')
      await click('Simulate lost connection')
      await page
        .getByText(/Simulated chat interruption/)
        .first()
        .waitFor()
      const clock = await obs.locator('.ac-clock').innerText()
      await capture('loss')
      await page.getByRole('button', { name: 'Pause', exact: true }).waitFor()
      await obs.waitForFunction((old) => document.querySelector('.ac-clock')?.innerText !== old, clock)
      assert.equal(await obs.locator('.ac-stage').getAttribute('data-phase-id'), beforeLoss)
      assert.equal(await obs.locator('.ac-status').innerText(), 'Write')
      await click('Pause')
      await click('Resume')
      await page.keyboard.press('Control+Shift+h')
      await obs.waitForSelector('.ac-stage', { state: 'detached' })
      await page.keyboard.press('Control+Shift+h')
      await obs.waitForSelector('.ac-stage')
    }
    await click('Close writing')
    if (!i) await capture('delay')
    await click('Advance clock')
    await click('Approve all unflagged')
    await capture('review' + i)
    await click('Publish ballot')
    await obs.getByText(line, { exact: true }).first().waitFor()
    if (!i) {
      const before = await obs.locator('.ac-stage').getAttribute('data-phase-id')
      await obs.reload()
      await obs.waitForSelector('.ac-stage')
      assert.equal(await obs.locator('.ac-stage').getAttribute('data-phase-id'), before)
      assert(!(await obs.locator('body').innerText()).includes('Mira'))
    }
    await capture('ballot' + i)
    if (!i) {
      await page.getByLabel('Chat message').fill('!vote 2')
      await click('Send')
    } else await click('Add votes')
    await click('Close voting')
    await click('Advance clock')
    await pause(1450)
    await capture('results' + i)
    assert((await obs.locator('body').innerText()).includes(line))
    await click('Continue')
  }
  await capture('recap')
  await click('Back to lobby')
  for (const name of [
    'OBS setup',
    'Settings',
    'Score history',
    'Twitch · offline',
    'How to play',
    'Activity',
  ]) {
    await click(name)
    await capture(name, false)
    if (name === 'Settings')
      for (const tab of ['Timing', 'Screening', 'Packs', 'Appearance']) {
        await click(tab)
        await capture(tab, false)
      }
    await page.keyboard.press('Escape')
  }
  await click('Play offline')
  await capture('poll')
  await click('More')
  await capture('controls', false)
  await click('End match')
  await capture('confirm', false)
  await click('Confirm')
  await click('Back to lobby')
  await click('Settings')
  await page.getByLabel('Automatic play').check()
  await page.getByLabel('Choose a random enabled pack').check()
  await page.locator('dialog').getByLabel('Format').selectOption('quick')
  await capture('automatic', false)
  await click('Screening')
  await capture('auto-screening', false)
  await click('Packs')
  await page.getByText('558 of 558 packs enabled').waitFor()
  const search = page.getByLabel('Find a pack')
  await search.fill('No such theme')
  await page.getByText(/No matching packs/).waitFor()
  assert(await page.getByRole('button', { name: 'Export' }).isDisabled())
  await search.fill('midnight moon')
  assert.equal(await page.getByLabel('Question pack').inputValue(), '557')
  await search.clear()
  await page.getByLabel('Question pack').selectOption('557')
  await capture('new-pack', false)
  assert(await page.getByLabel('Finale', { exact: true }).evaluate((field) =>
    field.getBoundingClientRect().bottom <= document.querySelector('dialog footer').getBoundingClientRect().top
  ))
  await audit(page, 'host-packs')
  await click('Timing')
  for (const [name, value] of Object.entries({
    Reveal: 1,
    Writing: 3,
    'Final writing': 3,
    Voting: 3,
    'Last call': 0,
    Results: 2,
    Rematch: 5,
    'Add time': 1,
  }))
    await page.getByLabel(name, { exact: true }).fill(String(value))
  await click('Save changes')
  await click('Play offline')
  page.setDefaultTimeout(10000)
  // Only simulate the audience. All phases progress on real backend deadlines.
  for (let i = 0; i < 3; i++) {
    await click('Add writers')
    await page.getByText('Offline · Auto').waitFor()
    await capture('auto-writing-' + i)
    await click('Add votes')
    await capture('auto-ballot-' + i)
    assert(!(await page.getByRole('button', { name: 'Publish ballot' }).count()))
  }
  await page.getByRole('button', { name: 'Cancel rematch', exact: true }).waitFor()
  await capture('auto-recap')
  // Leave the next two rounds entirely empty and wait for another timed rematch.
  const rematch = page.getByRole('button', { name: 'Cancel rematch', exact: true })
  await rematch.waitFor({ state: 'hidden' })
  await page.getByRole('button', { name: 'Add writers', exact: true }).waitFor()
  await rematch.waitFor({ timeout: 18000 })
  await capture('quiet-recap')
  await rematch.waitFor({ state: 'hidden' })
  await page.getByRole('button', { name: 'Add writers', exact: true }).waitFor()
  await capture('quiet-rematch')
  await rematch.waitFor({ timeout: 18000 })
  await click('Cancel rematch')
  await page.getByRole('button', { name: 'Rematch', exact: true }).waitFor()
  console.log('Passed standalone host and browser rehearsal including timed automatic play')
} catch (e) {
  if (page) {
    console.log((await page.locator('body').innerText({ timeout: 1000 })).slice(0, 1200))
    await page.screenshot({ path: resolve(dir, 'failure.png') }).catch(() => {})
  }
  throw e
} finally {
  await source?.close()
  await browser?.close()
  if (child.exitCode == null) {
    try {
      native('close')
    } catch (e) {
      child.kill()
      console.error(e.message)
    }
  }
}
