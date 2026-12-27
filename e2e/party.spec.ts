import { devices, expect, test } from '@playwright/test'

test('a phone queues a song and the screen plays it', async ({ browser }) => {
  const screen = await (await browser.newContext()).newPage()
  const phone = await (await browser.newContext(devices['Pixel 7'])).newPage()
  const errors: Error[] = []
  for (const page of [screen, phone]) page.on('pageerror', (e) => errors.push(e))

  await screen.goto('/')
  await screen.getByRole('button', { name: 'Create a room' }).click()
  await screen.waitForURL('/r/*')
  const room = screen.url()
  await screen.getByRole('link', { name: 'The karaoke screen' }).click()
  await screen.getByRole('button', { name: 'Start windowed' }).click()

  await phone.goto(room)
  await phone.getByRole('link', { name: 'A remote' }).click()
  await phone.getByRole('button', { name: 'Demo Song' }).click()
  await phone.getByRole('button', { name: 'Add to queue' }).click()
  await expect(phone.getByRole('region', { name: 'Now playing' })).toContainText('Demo Song')

  // The lyrics follow the sound, so this also proves that the song really plays.
  const first = screen.locator('.line', { hasText: 'This is the demo song' })
  const second = screen.locator('.line', { hasText: 'Each syllable lights up in time' })
  await expect(first).toContainClass('current')
  await expect(second).toContainClass('future')
  await expect(second).toContainClass('current')
  await expect(first).toContainClass('past')

  expect(errors).toEqual([])
})
