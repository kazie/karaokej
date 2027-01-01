import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { devices, expect, test, type Browser, type Page, type Route } from '@playwright/test'
import { songId } from '../server/indexer'
import { makeDemoKfn } from '../src/demo/demoSong'
import { LIBRARY_WAIT_MESSAGE } from '../src/format'
import type { NewRoom, SongPage } from '../src/shared/protocol'

async function queueSongs(phone: Page, ...songs: string[]) {
  for (const song of songs) {
    await phone.getByRole('button', { name: song }).click()
    await phone.getByRole('button', { name: 'Add to queue' }).click()
  }
}

const pressStart = (screen: Page) => screen.getByRole('button', { name: 'Start windowed' }).click()

/** A room with a screen, and a phone that has queued `song`. `errors` collects both pages' errors. */
async function startParty(browser: Browser, song = 'Demo Song', prepare?: (screen: Page) => Promise<void>) {
  const screen = await (await browser.newContext()).newPage()
  const phone = await (await browser.newContext(devices['Pixel 7'])).newPage()
  const errors: Error[] = []
  for (const page of [screen, phone]) page.on('pageerror', (e) => errors.push(e))

  await prepare?.(screen)
  await screen.goto('/')
  await screen.getByRole('button', { name: 'Create a room' }).click()
  await screen.waitForURL('/r/*')
  const room = screen.url()
  await screen.getByRole('link', { name: 'The karaoke screen' }).click()
  await pressStart(screen)

  await phone.goto(room)
  await phone.getByRole('link', { name: 'A remote' }).click()
  await queueSongs(phone, song)
  return { screen, phone, errors }
}

test('a phone queues a song and the screen plays it', async ({ browser }) => {
  const { screen, phone, errors } = await startParty(browser)
  await expect(phone.getByRole('region', { name: 'Now playing' })).toContainText('Demo Song')

  // The lyrics follow the sound, so this also proves that the song really plays.
  const first = screen.locator('.line', { hasText: 'This is the demo song' })
  const second = screen.locator('.line', { hasText: 'Each syllable lights up in time' })
  await expect(first).toContainClass('current')
  await expect(second).toContainClass('future')
  await expect(second).toContainClass('current')
  await expect(first).toContainClass('past')
  // Sung lines are dimmed, and fade away completely before they are gone.
  await expect(first).toHaveCSS('opacity', '0.35')
  await screen.waitForFunction(
    () =>
      [...document.querySelectorAll('.line.past.hidden')].some((el) => getComputedStyle(el).opacity === '0'),
    null,
    { timeout: 10_000 },
  )

  expect(errors).toEqual([])
})

test('a phone changes how the background picture fits the screen', async ({ browser }) => {
  const { screen, phone, errors } = await startParty(browser)
  const picture = screen.locator('.picture').first()
  /** Only the whole picture is drawn as a copy on top; one that fills the screen is the element's own background. */
  const fit = () => picture.evaluate((el) => getComputedStyle(el, '::after').backgroundSize)

  await expect.poll(fit).toBe('contain')
  await phone.getByRole('button', { name: 'Settings' }).click()
  await phone.getByLabel('Background picture').selectOption('Fill screen')
  await expect.poll(fit).not.toBe('contain')

  expect(errors).toEqual([])
})

test('lyrics glide, or move line by line when a phone asks for it', async ({ browser }) => {
  const { screen, phone, errors } = await startParty(browser)
  /** Whether the lyrics keep moving for most of a second; line by line, they stand still in between. */
  const gliding = () =>
    screen.locator('.scroller').evaluate(async (el) => {
      const tops = new Set<number>()
      for (let i = 0; i < 8; i++) {
        tops.add(el.getBoundingClientRect().top)
        await new Promise((resolve) => setTimeout(resolve, 100))
      }
      return tops.size === 8
    })

  await expect.poll(gliding).toBe(true)
  await phone.getByRole('button', { name: 'Settings' }).click()
  await phone.getByLabel('Scrolling').selectOption('Line by line')
  await expect.poll(gliding).toBe(false)

  expect(errors).toEqual([])
})

test('a line is colored while it is sung, also the first one after a long intro', async ({ browser }) => {
  const { screen, errors } = await startParty(browser, 'Duet Demo')
  const first = screen.locator('.line', { hasText: 'Singer one sings the first verse' })
  await expect(first).toContainClass('current', { timeout: 15_000 })
  await expect(first.locator('.ball')).toBeVisible()
  await expect
    .poll(() => first.evaluate((el) => el.style.getPropertyValue('--sung-until')))
    .toMatch(/^\d.*px$/)

  expect(errors).toEqual([])
})

test('words fly towards the viewer from where they are, in lines that scroll and lines that circle', async ({
  browser,
}) => {
  const { screen, errors } = await startParty(browser, 'Flying Demo')
  for (const [text, atLeast] of [
    ['These words zoom past', 2],
    ['This line runs in circles', 1.1],
  ] as const) {
    const line = screen.locator('.line', { hasText: text })
    await expect(line).toContainClass('current')
    // The unsung copy of a flying word stays in its place. Closer to the viewer, the word is
    // larger, and as many times as far from the middle of the screen.
    const { largest, off } = await line.evaluate(async (el, atLeast) => {
      const boxes = (layer: string) =>
        [...el.querySelectorAll(`${layer} .text .syl`)].map((syl) => syl.getBoundingClientRect())
      const middle = { x: innerWidth / 2, y: innerHeight / 2 }
      let largest = 0
      let off = 0
      for (const end = Date.now() + 10_000; Date.now() < end && largest < atLeast;) {
        const flying = boxes('.fill')
        boxes('.base').forEach((home, i) => {
          const { x, y, width, height } = flying[i]!
          const scale = width / home.width
          const away = (at: number, size: number, center: number) => at + size / 2 - center
          largest = Math.max(largest, scale)
          off = Math.max(
            off,
            Math.abs(away(x, width, middle.x) - scale * away(home.x, home.width, middle.x)),
            Math.abs(away(y, height, middle.y) - scale * away(home.y, home.height, middle.y)),
          )
        })
        await new Promise(requestAnimationFrame)
      }
      return { largest, off }
    }, atLeast)
    expect(largest).toBeGreaterThanOrEqual(atLeast)
    expect(off).toBeLessThan(2) // px
  }

  expect(errors).toEqual([])
})

test('one tap on a phone makes songs look like KaraFun, and another one brings our own look back', async ({
  browser,
}) => {
  const { screen, phone, errors } = await startParty(browser)
  const picture = screen.locator('.picture').first()
  const mafia = phone.getByRole('button', { name: 'Mafia defaults' })
  const ours = phone.getByRole('button', { name: 'Karaokej defaults' })

  await phone.getByRole('button', { name: 'Settings' }).click()
  await expect(ours).toHaveAttribute('aria-pressed', 'true')
  await phone.getByLabel('Show the QR code during songs').check()
  await phone.getByLabel('Scrolling').selectOption('Line by line')
  await expect(ours).toHaveAttribute('aria-pressed', 'false')

  await mafia.click()
  await expect(mafia).toHaveAttribute('aria-pressed', 'true')
  await expect(picture).toHaveCSS('background-size', '100% 100%')
  await expect(phone.getByLabel('Scrolling')).toHaveValue('smooth')
  // A sung line keeps its color, also once any fade is over.
  const sung = screen.locator('.line.past:not(.hidden)').first()
  await expect(sung).toBeAttached({ timeout: 15_000 })
  const opacity = await sung.evaluate(async (el) => {
    await Promise.all(el.getAnimations().map((a) => a.finished))
    return getComputedStyle(el).opacity
  })
  expect(opacity).toBe('1')

  await ours.click()
  await expect(ours).toHaveAttribute('aria-pressed', 'true')
  await expect(picture).not.toHaveCSS('background-size', '100% 100%')
  await expect(phone.getByLabel('Show the QR code during songs')).toBeChecked()

  expect(errors).toEqual([])
})

test('a phone chooses how long a pause must be to show the progress bar', async ({ browser }) => {
  const { screen, phone, errors } = await startParty(browser, 'Duet Demo')
  const bar = screen.locator('.interlude .bar')
  await expect(bar).toBeVisible()
  await phone.getByRole('button', { name: 'Pause' }).click() // stay in the intro
  await phone.getByRole('button', { name: 'Settings' }).click()
  const shortest = phone.getByLabel('Show a progress bar in pauses')
  await expect(shortest).toHaveValue('6')

  await shortest.fill('3') // too short for a bar and a countdown
  await shortest.press('Tab')
  await expect(shortest).toHaveValue('5')
  // Wait for the server's answer: it would overwrite what is typed next.
  await expect(phone.getByRole('button', { name: 'Karaokej defaults' })).toHaveAttribute(
    'aria-pressed',
    'false',
  )
  await shortest.fill('0')
  await shortest.press('Tab')
  await expect(bar).toHaveCount(0)

  await phone.getByRole('button', { name: 'Mafia defaults' }).click()
  await expect(shortest).toHaveValue('10')
  await expect(bar).toBeVisible() // the intro has one even when it is shorter than that

  expect(errors).toEqual([])
})

test('a song waits while the library cannot be reached, and the queue stays', async ({ browser }) => {
  const { screen, phone, errors } = await startParty(browser)
  await queueSongs(phone, 'Duet Demo', 'Flying Demo')
  const playing = phone.getByRole('region', { name: 'Now playing' })
  await expect(screen.locator('.line', { hasText: 'This is the demo song' })).toBeAttached()

  const files = '**/api/songs/*/file'
  await screen.route(files, (route) => route.fulfill({ status: 503 }))
  await phone.getByRole('button', { name: 'Skip' }).click()
  await expect(screen.getByText(LIBRARY_WAIT_MESSAGE)).toBeVisible()
  await expect(playing.getByText(LIBRARY_WAIT_MESSAGE)).toBeInViewport({ ratio: 1 })
  await expect(playing).toContainText('Duet Demo')
  await expect(phone.getByRole('tab', { name: 'Queue' })).toContainText('1')

  await screen.unroute(files)
  await expect(screen.locator('.line', { hasText: 'Singer one sings the first verse' })).toBeAttached({
    timeout: 15_000,
  })
  await expect(phone.getByText(LIBRARY_WAIT_MESSAGE)).toHaveCount(0)
  await expect(phone.getByRole('tab', { name: 'Queue' })).toContainText('1')

  expect(errors).toEqual([])
})

test('a screen that is reloaded while the library is away says why it does not play', async ({ browser }) => {
  const { screen, errors } = await startParty(browser)
  await expect(screen.locator('.line', { hasText: 'This is the demo song' })).toBeAttached()

  await screen.route('**/api/songs/*/file', (route) => route.fulfill({ status: 503 }))
  await screen.reload()
  await pressStart(screen)
  await expect(screen.getByText(LIBRARY_WAIT_MESSAGE)).toBeVisible()

  expect(errors).toEqual([])
})

test('a song that moves while it loads is downloaded from its new place', async ({ browser }) => {
  // All tests share one library, so nothing is moved: the screen is only told that the song has a new id.
  let ids: [from: string, to: string] | undefined
  const [demo, duet] = [songId('demo.kfn'), songId('duet.kfn')]
  let downloads = 0
  const { screen, phone, errors } = await startParty(browser, 'Demo Song', async (page) => {
    await page.routeWebSocket(/\/ws/, (ws) => {
      const server = ws.connectToServer()
      server.onMessage((message) => ws.send(ids ? String(message).replaceAll(...ids) : message))
    })
    await page.route('**/api/songs/*/file', (route) => {
      downloads++
      return route.request().url().includes(demo) ? route.fulfill({ status: 503 }) : route.continue()
    })
  })
  await expect(screen.getByText(LIBRARY_WAIT_MESSAGE)).toBeVisible()

  ids = [demo, duet]
  await queueSongs(phone, 'Flying Demo') // any change makes the server send the state
  await expect(screen.locator('.line', { hasText: 'Singer one sings the first verse' })).toBeAttached()

  // A song that plays is not downloaded again when it moves.
  const before = downloads
  ids = [demo, songId('flying.kfn')]
  await queueSongs(phone, 'Duet Demo')
  await expect(phone.getByRole('tab', { name: 'Queue' })).toContainText('2')
  await screen.waitForTimeout(500)
  expect(downloads).toBe(before)

  expect(errors).toEqual([])
})

test('a damaged song plays on the same screen once its file is replaced', async ({ browser }) => {
  const file = join(process.env.E2E_LIBRARY!, 'repair.kfn')
  writeFileSync(file, 'damaged')
  const { screen, phone, errors } = await startParty(browser, 'Repair Demo')
  await expect(screen.getByRole('status')).toContainText('Could not play “Repair Demo”')

  writeFileSync(file, makeDemoKfn())
  await queueSongs(phone, 'Repair Demo')
  await expect(screen.locator('.line', { hasText: 'This is the demo song' })).toBeAttached()

  expect(errors).toEqual([])
})

test('a song that browsers cannot play says why, and the next one starts', async ({ browser }) => {
  const { screen, phone, errors } = await startParty(browser)
  const why = /old Windows format \(AVI\).*convert it to MP3 or FLAC/
  const old = phone.getByRole('button', { name: 'Old Format Demo' })
  await expect(old).toContainText('Can’t be played')
  await expect(phone.getByRole('button', { name: 'Duet Demo' })).not.toContainText('Can’t be played')
  await old.click()
  const dialog = phone.getByRole('dialog')
  await expect(dialog).toContainText(why)
  await expect(dialog.getByRole('button', { name: 'Add to queue' })).toHaveCount(0)
  await dialog.getByRole('button', { name: 'Close' }).click()

  // It can still get into the queue, e.g. before the library has been read again after an update.
  await phone.route('**/api/songs?*', async (route) => {
    const response = await route.fetch()
    const page = (await response.json()) as SongPage
    await route.fulfill({
      response,
      json: { ...page, songs: page.songs.map((song) => ({ ...song, unplayable: undefined })) },
    })
  })
  await phone.reload()
  await queueSongs(phone, 'Old Format Demo', 'Duet Demo')
  await phone.getByRole('button', { name: 'Skip' }).click()
  await expect(screen.getByRole('status')).toContainText('Could not play “Old Format Demo”')
  await expect(screen.getByRole('status')).toContainText(why)
  await expect(screen.locator('.line', { hasText: 'Singer one sings the first verse' })).toBeAttached()
  await expect(phone.getByRole('region', { name: 'Now playing' })).toContainText('Duet Demo')
  await expect(phone.getByText('Could not play “Old Format Demo”')).toContainText(why)

  expect(errors).toEqual([])
})

/** Where the screen's music is, in seconds; -1 while it has none. */
const musicAt = (screen: Page) => screen.evaluate(() => document.querySelector('audio')?.currentTime ?? -1)

/**
 * A party in the middle of its 30 second song.
 *
 * If a reload test fails because the song started from zero: this was seen once, on 2027-01-01, in two tests
 * of the same run (`--repeat-each 5`, 4 workers). The reloaded screen read 0.03 s, and the paused one stayed
 * at 0. Over 300 later test runs, some with 8 workers, didn't show it again, so the cause was never proved.
 * The guess: the test reloaded within milliseconds of the jump below, before the server had heard the new
 * position, and the new screen got one from the song's first seconds. Waiting for the phone is against that.
 * If it happens anyway, record the states the server sends (the phone's WebSocket frames), and log `status`
 * and `positionMs` where `ScreenView.vue` sets `startMs`.
 */
async function startMidSong(browser: Browser) {
  const party = await startParty(browser)
  await expect.poll(() => musicAt(party.screen)).toBeGreaterThan(0)
  await party.phone.getByRole('button', { name: 'Forward 10 seconds' }).click()
  await expect.poll(() => musicAt(party.screen)).toBeGreaterThan(10)
  const playing = party.phone.getByRole('region', { name: 'Now playing' })
  // Not until the server has the new position, which is what a reloaded screen is given.
  await expect(playing).toContainText(/0:1\d \//)
  return { ...party, playing }
}

test('a reloaded screen goes on with the song, a few seconds earlier', async ({ browser }) => {
  const { screen, playing, errors } = await startMidSong(browser)
  const before = await musicAt(screen)
  await screen.reload()
  await pressStart(screen)
  // The first position it has: a song that starts over would get to the old one too, in time.
  await expect.poll(() => musicAt(screen)).toBeGreaterThan(0)
  const resumed = await musicAt(screen)
  // The server's position can be a second old, and the screen goes 3 seconds back from it.
  expect(resumed).toBeGreaterThan(before - 4.5)
  expect(resumed).toBeLessThan(before)
  await expect(playing).toContainText(/0:(0[7-9]|1\d) \//)
  expect(errors).toEqual([])
})

test('a paused song stays paused at its place when the screen is reloaded', async ({ browser }) => {
  const { screen, phone, playing, errors } = await startMidSong(browser)
  await phone.getByRole('button', { name: 'Pause' }).click()
  await expect(screen.getByText('Paused')).toBeVisible()
  const before = await musicAt(screen)
  await screen.reload()
  await pressStart(screen)
  await expect.poll(() => musicAt(screen)).toBeGreaterThan(0)
  await screen.waitForTimeout(500)
  const resumed = await musicAt(screen)
  expect(resumed).toBeCloseTo(before - 3, 0)
  await expect(screen.getByText('Paused')).toBeVisible()
  await expect(playing).toContainText(/0:(0[7-9]|1\d) \//)

  await phone.getByRole('button', { name: 'Resume' }).click()
  await expect.poll(() => musicAt(screen)).toBeGreaterThan(resumed + 1)
  expect(errors).toEqual([])
})

test('Restart goes to the beginning after a reload, and so does the next song', async ({ browser }) => {
  const { screen, phone, playing, errors } = await startMidSong(browser)
  await queueSongs(phone, 'Duet Demo')
  await screen.reload()
  await pressStart(screen)
  await expect.poll(() => musicAt(screen)).toBeGreaterThan(4)
  await phone.getByRole('button', { name: 'Restart' }).click()
  await expect.poll(() => musicAt(screen)).toBeLessThan(3)

  await phone.getByRole('button', { name: 'Skip', exact: true }).click()
  await expect(playing).toContainText('Duet Demo')
  await expect.poll(() => musicAt(screen)).toBeGreaterThan(0)
  expect(await musicAt(screen)).toBeLessThan(3)
  expect(errors).toEqual([])
})

test('Restart is not lost while a reloaded screen is still getting the song', async ({ browser }) => {
  const { screen, phone, playing, errors } = await startMidSong(browser)
  await screen.reload()
  let held: Route | undefined
  await screen.route('**/api/songs/*/file', (route) => void (held = route), { times: 1 })
  await pressStart(screen)
  await expect.poll(() => held).toBeDefined()
  await phone.getByRole('button', { name: 'Restart' }).click()
  await expect(playing).toContainText(/0:0[0-2] \//)
  await held!.continue()
  await expect.poll(() => musicAt(screen)).toBeGreaterThan(0)
  expect(await musicAt(screen)).toBeLessThan(3)
  expect(errors).toEqual([])
})

/** How many songs a phone loads at a time, and how many e2e/server.ts has. */
const [PAGE, ALL] = [50, 65]
const SEARCHES = '**/api/songs?*'
const NOT_LOADED = 'Could not load more songs.'

/** What `phone` asks for in searches from now on. */
function recordSearches(phone: Page): string[] {
  const searches: string[] = []
  phone.on('request', (r) => {
    const url = new URL(r.url())
    if (url.pathname === '/api/songs') searches.push(url.search)
  })
  return searches
}

async function createRoomAndOpenRemote(phone: Page) {
  const response = await phone.request.post('/api/rooms', { data: {} })
  const { room } = (await response.json()) as NewRoom
  await phone.goto(`/r/${room}/remote`)
}

/** A phone that shows the first page of the songs. `searches` collects what it asks for after that. */
async function startBrowsing(browser: Browser, prepare?: (phone: Page) => Promise<void>) {
  const context = await browser.newContext(devices['Pixel 7'])
  const phone = await context.newPage()
  const errors: Error[] = []
  phone.on('pageerror', (e) => errors.push(e))
  await prepare?.(phone)
  await createRoomAndOpenRemote(phone)
  const songs = phone.locator('.song')
  await expect(songs).toHaveCount(PAGE)
  const searches = recordSearches(phone)
  const toEnd = () => phone.evaluate(() => window.scrollTo(0, document.body.scrollHeight))
  return { context, phone, songs, searches, errors, toEnd }
}

test('a song list that cannot load more asks once, and again when told to', async ({ browser }) => {
  const { phone, songs, searches, errors, toEnd } = await startBrowsing(browser)
  await phone.route(SEARCHES, (route) => route.abort())
  await toEnd()
  await expect(phone.getByText(NOT_LOADED)).toBeVisible()
  await phone.waitForTimeout(1000)
  expect(searches).toHaveLength(1)
  await expect(phone.getByText('Search failed')).toHaveCount(0)

  await phone.unroute(SEARCHES)
  await phone.getByRole('button', { name: 'Try again' }).click()
  await expect(songs).toHaveCount(ALL)
  await expect(phone.getByText(NOT_LOADED)).toHaveCount(0)
  expect(errors).toEqual([])
})

test('a song list goes on by itself after the phone was offline', async ({ browser }) => {
  const { context, phone, songs, errors, toEnd } = await startBrowsing(browser)
  await context.setOffline(true)
  await toEnd()
  await expect(phone.getByText(NOT_LOADED)).toBeVisible()

  await context.setOffline(false)
  await expect(songs).toHaveCount(ALL)
  expect(errors).toEqual([])
})

test('a song list tries again if the phone reconnected while it was still loading', async ({ browser }) => {
  const { phone, songs, errors, toEnd } = await startBrowsing(browser)
  let held: Route | undefined
  await phone.route(SEARCHES, (route) => void (held = route), { times: 1 })
  await toEnd()
  await expect.poll(() => held).toBeDefined()

  const reconnected = phone.waitForEvent('websocket').then((socket) => socket.waitForEvent('framereceived'))
  await phone.evaluate(() => window.dispatchEvent(new Event('online')))
  await reconnected
  await held!.abort()
  await expect(songs).toHaveCount(ALL)
  expect(errors).toEqual([])
})

test('a new search that fails shows no songs of the old one', async ({ browser }) => {
  const { phone, songs, errors } = await startBrowsing(browser)
  await phone.route(SEARCHES, (route) => route.abort())
  await phone.getByRole('searchbox').fill('Filler')
  await expect(phone.getByText(NOT_LOADED)).toBeVisible()
  await expect(songs).toHaveCount(0)
  await expect(phone.getByText('No songs found.')).toHaveCount(0)
  await expect(phone.getByText('0 songs', { exact: true })).toHaveCount(0)

  await phone.unroute(SEARCHES)
  await phone.getByRole('button', { name: 'Try again' }).click()
  await expect(songs).toHaveCount(PAGE)
  await expect(songs.filter({ hasText: 'Filler' })).toHaveCount(PAGE)
  expect(errors).toEqual([])
})

test('a list does not load more of a search that has not started yet', async ({ browser }) => {
  const { phone, searches, errors, toEnd } = await startBrowsing(browser, (page) => page.clock.install())
  // With the timers stopped, the new search waits for as long as the test likes.
  await phone.clock.pauseAt((await phone.evaluate(() => Date.now())) + 500)
  await phone.getByRole('searchbox').fill('Filler')
  await toEnd()
  await phone.waitForTimeout(500)
  expect(searches).toEqual([])

  await phone.clock.runFor(250)
  await expect.poll(() => searches[0]).toBe('?q=Filler')
  expect(errors).toEqual([])
})

// However the end of the list comes into view after the tab is shown again, the rest is loaded then.
for (const [how, tall] of [
  ['when scrolled to its end', false],
  ['when it is shown with its end on screen', true],
] as const) {
  test(`a song list behind the Queue tab waits, and loads the rest ${how}`, async ({ browser }) => {
    const phone = await (await browser.newContext(devices['Pixel 7'])).newPage()
    const errors: Error[] = []
    phone.on('pageerror', (e) => errors.push(e))
    const searches = recordSearches(phone)
    let held: Route | undefined
    await phone.route(SEARCHES, (route) => void (held = route), { times: 1 })
    await createRoomAndOpenRemote(phone)
    await expect.poll(() => held).toBeDefined()
    await phone.getByRole('tab', { name: 'Queue' }).click()
    await held!.continue()
    await expect(phone.locator('.song')).toHaveCount(PAGE)
    await phone.waitForTimeout(1000)
    expect(searches).toHaveLength(1)

    if (tall) await phone.setViewportSize({ width: 412, height: 8000 })
    await phone.getByRole('tab', { name: 'Songs' }).click()
    if (!tall) await phone.evaluate(() => window.scrollTo(0, document.body.scrollHeight))
    await expect(phone.locator('.song')).toHaveCount(ALL)
    expect(errors).toEqual([])
  })
}

test('the addresses of a screen and a remote without a room lead to the start page', async ({ page }) => {
  for (const path of ['/screen', '/remote']) {
    await page.goto(path)
    await expect(page).toHaveURL('/')
    await expect(page.getByRole('button', { name: 'Create a room' })).toBeVisible()
  }
})

test('the start page and the settings on a remote show which build is running', async ({ page }) => {
  const build = /^Built \d{4}-\d\d-\d\d · \S+/
  await page.goto('/')
  await expect(page.getByText(build)).toBeVisible()

  await page.getByRole('button', { name: 'Create a room' }).click()
  await page.getByRole('link', { name: 'A remote' }).click()
  await page.getByRole('button', { name: 'Settings' }).click()
  await expect(page.getByRole('region', { name: 'Settings' }).getByText(build)).toBeVisible()
})
