import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { devices, expect, test, type Browser, type Page } from '@playwright/test'
import { songId } from '../server/indexer'
import { makeDemoKfn } from '../src/demo/demoSong'
import type { SongPage } from '../src/shared/protocol'

async function queueSongs(phone: Page, ...songs: string[]) {
  for (const song of songs) {
    await phone.getByRole('button', { name: song }).click()
    await phone.getByRole('button', { name: 'Add to queue' }).click()
  }
}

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
  await screen.getByRole('button', { name: 'Start windowed' }).click()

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
  const why = 'The song library can’t be reached. The song starts when it is back.'
  await expect(screen.getByText(why)).toBeVisible()
  await expect(playing.getByText(why)).toBeInViewport({ ratio: 1 })
  await expect(playing).toContainText('Duet Demo')
  await expect(phone.getByRole('tab', { name: 'Queue' })).toContainText('1')

  await screen.unroute(files)
  await expect(screen.locator('.line', { hasText: 'Singer one sings the first verse' })).toBeAttached({
    timeout: 15_000,
  })
  await expect(phone.getByText(why)).toHaveCount(0)
  await expect(phone.getByRole('tab', { name: 'Queue' })).toContainText('1')

  expect(errors).toEqual([])
})

test('a screen that is reloaded while the library is away says why it does not play', async ({ browser }) => {
  const { screen, errors } = await startParty(browser)
  await expect(screen.locator('.line', { hasText: 'This is the demo song' })).toBeAttached()

  await screen.route('**/api/songs/*/file', (route) => route.fulfill({ status: 503 }))
  await screen.reload()
  await screen.getByRole('button', { name: 'Start windowed' }).click()
  await expect(screen.getByText('The song library can’t be reached.')).toBeVisible()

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
  await expect(screen.getByText('The song library can’t be reached.')).toBeVisible()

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

test('the start page and the settings on a remote show which build is running', async ({ page }) => {
  const build = /^Built \d{4}-\d\d-\d\d · \S+/
  await page.goto('/')
  await expect(page.getByText(build)).toBeVisible()

  await page.getByRole('button', { name: 'Create a room' }).click()
  await page.getByRole('link', { name: 'A remote' }).click()
  await page.getByRole('button', { name: 'Settings' }).click()
  await expect(page.getByRole('region', { name: 'Settings' }).getByText(build)).toBeVisible()
})
