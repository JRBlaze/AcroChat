// Offline visual regression test. Run from the project root with
// node src/overlay/inspect.mjs. Only an ephemeral loopback port is used.
import { strict as assert } from 'node:assert'
import { mkdir, writeFile } from 'node:fs/promises'
import { build, preview } from 'vite'
import { chromium } from 'playwright'

const directory = 'evidence/overlay'
const first = {
  number: 2,
  name: 'Mira',
  text: 'Cat Ate Router',
  winner: true,
  votes: 4,
  points: 5,
  base: 3,
  top: 2,
  follow: 0,
  speed: 0,
  prediction: 0,
}
const second = {
  ...first,
  number: 1,
  name: 'Theo',
  text: 'Restart The Cat',
  votes: 3,
  points: 7,
  base: 4,
  follow: 1,
}
const third = { ...first, number: 2, name: 'Mira', text: 'Error. Cat Not Found.' }
const rest = [
  {
    ...first,
    number: 1,
    name: 'Kumo',
    text: 'Chat Accidentally Rebooted',
    winner: false,
    votes: 3,
    points: 3,
    base: 3,
    top: 0,
  },
  {
    ...first,
    number: 3,
    name: 'Theo',
    text: 'Computer Ate RAM',
    winner: false,
    votes: 1,
    points: 1,
    base: 1,
    top: 0,
  },
]
const voters = [rest[0], first, rest[1]]
const long = Array.from({ length: 8 }, (_, index) => ({
  ...first,
  number: index + 1,
  name: 'W'.repeat(24) + (index + 1),
  text: 'W'.repeat(23) + ' ' + 'W'.repeat(21) + ' ' + 'W'.repeat(20) + ' ' + 'W'.repeat(23),
  winner: index === 0,
  points: 14 - index,
  speed: 1,
  prediction: 1,
}))
const wide = {
  letters: 'WWWWWWW',
  question: 'Why would we want wider windows whenever weather warnings worsen without warning?',
}
const queue = [
  'Worried Wanderers Wrote Warnings While Windows Whistled',
  'Wonderful Waterfront Woodpeckers Wore Waterproof Woolly Waistcoats',
  'Western Weatherforecasters Whispered Warnings With Wobbly Whistles',
  'Windshield Washers Wanted Weatherproof Windows With Windmills',
  'Wild Watermelons Wandered Where Woodworking Workshops Were',
  'Well-meaning Watchmakers Wrapped Watches With Waterproof Wallpaper',
  'Well-wishers Welcomed Waddling Walruses Wearing Wedding Wreaths',
  'Warehouse Workers Witnessed Whirlwinds Wrecking Wonderful Waterparks',
].map((text, i) => ({ text, number: i + 1 }))
const lobby = {
  version: 1,
  revision: 1,
  phaseId: 1,
  phase: 'lobby',
  paused: false,
  nowMs: 0,
  deadlineMs: null,
  remainingMs: 0,
  durationMs: 0,
  lastCall: false,
  round: 1,
  rounds: 2,
  title: 'Setup',
  question: 'Why did the stream go offline?',
  letters: 'CAR',
  category: 'Stream trouble',
  practice: false,
  finale: false,
  tiebreak: false,
  finalists: [],
  notice: '',
  previous: [],
  choices: [],
  chooser: '',
  entries: 0,
  votes: 0,
  ballot: [],
  results: [],
  standings: [],
  champions: [],
  recap: [],
}
const timed = { durationMs: 60000, remainingMs: 47000 }
const writing = { phase: 'writing', ...timed, entries: 3 }
const voting = {
  phase: 'voting',
  ...timed,
  durationMs: 30000,
  remainingMs: 24000,
  votes: 8,
  ballot: voters,
}
const last = {
  ...writing,
  finale: true,
  round: 2,
  question: 'What appeared on the error screen?',
  letters: 'ECNF',
  previous: [first, second],
  finalists: ['Mira', 'Theo'],
  entries: 1,
  title: 'Last Word',
  durationMs: 45000,
  remainingMs: 31000,
}
const results = {
  phase: 'results',
  ...timed,
  remainingMs: 11000,
  durationMs: 12000,
  results: [first, ...rest],
}
const recap = {
  ...last,
  phase: 'recap',
  durationMs: 0,
  remainingMs: 0,
  results: [third],
  standings: [
    { name: 'Theo', points: 7 },
    { name: 'Mira', points: 5 },
    { name: 'Kumo', points: 3 },
  ],
  champions: ['Mira'],
}
const scenes = {
  lobby,
  pick: {
    phase: 'poll',
    durationMs: 15000,
    remainingMs: 12000,
    choices: ['Weird local news', 'Questionable inventions'],
  },
  preview: { phase: 'preview', letters: '' },
  reveal: { ...writing, phase: 'reveal', durationMs: 3000, remainingMs: 3000, entries: 0 },
  writing,
  busy: { ...writing, entries: 500, ...wide, remainingMs: 9000 },
  paused: { ...writing, paused: true },
  interrupted: {
    ...results,
    notice: 'Voting interrupted. No winner this round.',
    results: results.results.map((o) => ({ ...o, winner: false, points: 0, base: 0, top: 0 })),
  },
  review: { phase: 'review', entries: 3 },
  voting,
  eight: { ...voting, ...wide, ballot: queue, votes: 2000 },
  wide: { ...voting, ...wide, letters: 'WWWW', ballot: long, votes: 2000 },
  removed: { ...voting, ballotSize: 8, ballot: queue.slice(1, 7), ...wide },
  lastCall: { ...voting, lastCall: true, durationMs: 5000, remainingMs: 4000 },
  results,
  follow: {
    ...writing,
    question: 'What did tech support suggest?',
    letters: 'RTC',
    round: 2,
    title: 'Follow-up',
    previous: [first],
  },
  panel: {
    ...results,
    results: long,
    previous: [long[2]],
    notice: 'Tied winners. A seeded draw selected the next line.',
  },
  last,
  showdown: {
    ...last,
    phase: 'poll',
    choices: ['Cat Ate Router / Restart The Cat', 'Dinner Ate Mom / Call Dad Back'],
  },
  stretched: {
    ...last,
    previous: long.slice(0, 2),
    finalists: long.slice(0, 2).map((line) => line.name),
    notice: 'Top scores tied. A seeded draw selected finalists.',
  },
  recap,
  tie: {
    ...recap,
    champions: long.slice(0, 2).map((line) => line.name),
    previous: long.slice(0, 2),
    results: long.slice(0, 2).map((v) => ({ ...v, winner: true })),
    standings: long,
  },
}
const packets = new Set()
let frame
function publish(view, compact = false, hidden = false, animate = false) {
  frame =
    'data: ' +
    JSON.stringify({
      version: 1,
      revision: view.phaseId,
      view: hidden ? { version: 1 } : view,
      display: { muted: !animate, volume: 25, hidden, reduced: !animate, compact },
    }) +
    '\n\n'
  for (const res of packets) res.write(frame)
}
const options = {
  outDir: directory + '/app',
  emptyOutDir: true,
  rollupOptions: { input: 'overlay.html' },
}
await build({ configFile: false, logLevel: 'error', build: options })
const server = await preview({
  configFile: false,
  build: options,
  preview: { port: 0, host: '127.0.0.1' },
  plugins: [
    {
      name: 'local-fixtures',
      configurePreviewServer(app) {
        app.middlewares.use('/events', (_req, res) => {
          res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' })
          packets.add(res)
          res.on('close', () => packets.delete(res))
          if (frame) res.write(frame)
        })
      },
    },
  ],
})
const browser = await chromium.launch({
  channel: 'chrome',
  args: ['--autoplay-policy=no-user-gesture-required', '--mute-audio'],
})
const heartbeat = setInterval(() => {
  if (frame) for (const res of packets) res.write(frame)
}, 2500)
const evidence = []
const failures = []
try {
  const page = await browser.newPage({ reducedMotion: 'reduce' })
  page.on('pageerror', (err) => failures.push(String(err)))
  await page.addInitScript(() => {
    window.starts = []
    const start = OscillatorNode.prototype.start
    OscillatorNode.prototype.start = function (time) {
      window.starts.push(this.type)
      return start.call(this, time)
    }
  })
  let phaseId = 1
  publish({ ...lobby, phaseId })
  await page.goto(server.resolvedUrls.local[0] + 'overlay.html')
  await page.waitForSelector('.ac-example')
  for (const [width, height, compact] of [
    [1920, 1080, false],
    [1280, 720, false],
    [1280, 720, true],
    [384, 216, false],
  ]) {
    await page.setViewportSize({ width, height })
    const dest = directory + '/' + width + (compact ? '-compact' : '')
    await mkdir(dest, { recursive: true })
    for (const [name, scene] of Object.entries(scenes)) {
      publish({ ...lobby, ...scene, phaseId: ++phaseId }, compact)
      await page.waitForSelector('[data-phase-id="' + phaseId + '"]')
      if (scene.phase === 'voting') {
        assert.equal(await page.locator('.ac-slot').count(), scene.ballotSize ?? scene.ballot.length)
        const content = await page.locator('.ac-options').textContent()
        for (const row of scene.ballot) assert.ok(content.includes(row.text))
      }
      const measurements = await page.evaluate(async () => {
        await document.fonts.ready
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
        const problems = []
        const fonts =
          [500, 700, 800].every((weight) =>
            document.fonts.check(weight + ' 44px "Atkinson Hyperlegible Next"'),
          ) &&
          [...document.fonts].some(
            (f) => f.status === 'loaded' && f.family.includes('Atkinson Hyperlegible Next'),
          )
        const plane = document.querySelector('.ac-plane').getBoundingClientRect()
        const scale = plane.width / 1920
        for (const element of document.querySelectorAll(
          '.ac-fit > div,.ac-count,.ac-clock,.ac-status,.ac-logo,.ac-invite,.ac-explain,.ac-example,.ac-number',
        )) {
          const rect = element.getBoundingClientRect()
          if (!rect.width) continue
          if (!getComputedStyle(element).fontFamily.includes('Atkinson Hyperlegible Next'))
            problems.push('font mismatch')
          const x = (rect.left - plane.x) / scale,
            y = (rect.top - plane.y) / scale
          if (x < 95 || y < 53 || x + rect.width / scale > 1825 || y + rect.height / scale > 1027)
            problems.push([
              element.className + ' outside',
              x,
              y,
              rect.width / scale,
              rect.height / scale,
            ])
          if (
            element.parentElement.classList.contains('ac-fit') &&
            (element.offsetHeight > element.parentElement.clientHeight + 1 ||
              element.scrollWidth > element.parentElement.clientWidth + 1)
          )
            problems.push([
              element.parentElement.className + ' overflow',
              element.offsetHeight,
              element.parentElement.clientHeight,
            ])
        }
        const sizes = [...document.querySelectorAll('.ac-fit > div')].map((el) => [
          el.parentElement.className,
          parseInt(el.style.fontSize),
        ])
        return { fonts, sizes, problems }
      })
      if (!measurements.fonts || measurements.problems.length)
        failures.push([dest, name, measurements.problems, measurements.fonts])
      evidence.push({ dest, name, ...measurements })
      await page.screenshot({ path: dest + '/' + name + '.png', omitBackground: true })
    }
    console.log(dest + ' snapshots rendered')
  }
  await page.reload()
  await page.waitForSelector('.ac-champs')
  assert.deepEqual(await page.evaluate(() => window.starts), [])
  for (const res of packets) res.end()
  await page.waitForSelector('.ac-stage', { state: 'detached', timeout: 1200 })
  await page.waitForSelector('.ac-champs')
  await page.setViewportSize({ width: 1280, height: 720 })
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  for (const scene of [scenes.reveal, writing, scenes.review, voting, results]) {
    publish({ ...lobby, ...scene, phaseId: ++phaseId }, false, false, true)
    await page.waitForSelector('[data-phase-id="' + phaseId + '"]')
    if (scene === scenes.reveal) {
      const delays = await page
        .locator('.ac-intro span')
        .evaluateAll((nodes) => nodes.map((n) => getComputedStyle(n).animationDelay))
      assert.deepEqual(delays, ['0s', '0.12s', '0.24s'])
    }
    if (scene === writing) {
      publish({ ...lobby, ...scene, phaseId, remainingMs: 10000 }, false, false, true)
      await page.waitForSelector('[data-warn=true]')
    }
    if (scene === results) {
      const credit = page.locator('.ac-feature .ac-reveal')
      assert.equal(await credit.evaluate((el) => getComputedStyle(el).opacity), '0')
      await page.screenshot({ path: directory + '/1280/winner-first.png' })
      await page.waitForFunction(
        () => getComputedStyle(document.querySelector('.ac-feature .ac-reveal')).opacity === '1',
      )
    }
  }
  assert.deepEqual(await page.evaluate(() => window.starts), ['sine', 'triangle', 'sine', 'sine'])
  publish({ ...lobby, phaseId: ++phaseId }, false, true)
  await page.waitForSelector('.ac-stage', { state: 'detached' })
  const network = await page.evaluate(() => performance.getEntriesByType('resource').map((r) => r.name))
  assert.ok(network.every((url) => url.startsWith('http://127.0.0.1:')))
  await writeFile(directory + '/inspection.json', JSON.stringify(evidence, null, 2))
  assert.deepEqual(failures, [])
  console.log(evidence.length + ' local snapshots, refresh, fonts and hide verified')
} finally {
  clearInterval(heartbeat)
  await browser.close()
  await server.close()
}
