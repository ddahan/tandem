// When Vue loses track of the page (the window stops updating), a message offers to reload,
// once the open note is saved; other errors don't show it.
import { expect, test, type Page } from '@playwright/test'
import { createNote, focusEnd, noteContent, openNote } from './helpers'

/** An error thrown outside the app's code, as the browser reports a failed update. */
function throwLater(page: Page, message: string) {
  return page.evaluate((text) => {
    setTimeout(() => {
      throw new TypeError(text)
    })
  }, message)
}

test('offers a reload when the window stops updating, keeping what was typed', async ({
  page,
  request,
}) => {
  const note = await createNote(request, 'Still typing', 'Start')
  await openNote(page, note.id)
  const message = page.getByTestId('render-failure')

  // Another error: nothing.
  await throwLater(page, "Cannot read properties of null (reading 'title')")
  await page.waitForTimeout(300)
  await expect(message).toHaveCount(0)

  // Vue losing track of the page: the message, named in the console.
  const logged = page.waitForEvent('console', (entry) =>
    entry.text().startsWith('Tandem: this window stopped updating'),
  )
  await throwLater(page, "Cannot read properties of null (reading 'parentNode')")
  await expect(message).toContainText('This window stopped updating')
  await logged
  // Once only, however many follow.
  await throwLater(page, "Cannot read properties of null (reading 'nextSibling')")
  await page.waitForTimeout(300)
  await expect(message).toHaveCount(1)

  // Typed just before: saved, then the window reloads.
  await focusEnd(page)
  await page.keyboard.type(' and more')
  await message.getByRole('button', { name: 'Reload' }).click()
  await expect(message).toHaveCount(0)
  await expect(page.locator('.ProseMirror')).toContainText('Start and more')
  expect(await noteContent(request, note.id)).toBe('Start and more\n')
})
