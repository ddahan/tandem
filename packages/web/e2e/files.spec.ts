// Managing pages and files as in Finder: cut, copy and paste pages in the tree (⌘X ⌘C ⌘V),
// duplicate (⌘D), new folders; a note's files selected, renamed, cut, copied and pasted between
// notes from the side panel's Files, and file cards pasted from another note's text; a folder's
// own files, shown on its page as Finder shows them.
import { expect, test, type Page } from '@playwright/test'
import { api, createNote, noteContent, openNote, waitSaved } from './helpers'

interface Node {
  id: string
  parentId: string | null
  title: string
  kind: string
}

const meta = { modifiers: ['ControlOrMeta' as const] }
const tree = (page: Page) => page.request.get('/api/tree').then((r) => r.json() as Promise<Node[]>)

async function attach(page: Page, noteId: string, name: string, text: string) {
  const response = await page.request.post(`/api/notes/${noteId}/attachments`, {
    multipart: { file: { name, mimeType: 'text/plain', buffer: Buffer.from(text) } },
  })
  expect(response.ok()).toBe(true)
}

const files = (page: Page, noteId: string) =>
  api<{ name: string }[]>(page.request, 'GET', `/notes/${noteId}/attachments`).then((list) =>
    list.map((file) => file.name),
  )

test('pages: cut, copied, pasted and duplicated in the tree; new folders', async ({ page }) => {
  const box = await createNote(page.request, 'Fm box')
  await createNote(page.request, 'Fm in box', 'Inside.', 'owner', box.id)
  const one = await createNote(page.request, 'Fm one', 'One.')
  await createNote(page.request, 'Fm two', 'Two.')
  await page.goto('/')
  const row = (title: string) => page.getByTestId(`tree-${title}`)

  // ⌘D: a copy right after it, named as Finder names one.
  await row('Fm one').click()
  await row('Fm one').focus()
  await page.keyboard.press('ControlOrMeta+d')
  await expect(row('Fm one copy')).toBeVisible()
  await expect(page).toHaveURL(/\/notes\//)
  expect(await noteContent(page.request, 'Fm one copy')).toBe('One.')

  // ⌘C then ⌘V on a folder: a copy inside it, keeping its title; the original stays.
  await row('Fm two').focus()
  await page.keyboard.press('ControlOrMeta+c')
  await row('Fm box').focus()
  await page.keyboard.press('ControlOrMeta+v')
  await expect
    .poll(async () => (await tree(page)).filter((n) => n.parentId === box.id).map((n) => n.title))
    .toEqual(expect.arrayContaining(['Fm in box', 'Fm two']))
  await expect(row('Fm two')).toHaveCount(2)

  // ⌘X dims the page until it's pasted; ⌘V moves it, and the pasteboard empties.
  await row('Fm one').first().focus()
  await page.keyboard.press('ControlOrMeta+x')
  await expect(row('Fm one')).toHaveAttribute('data-cut', 'true')
  await row('Fm box').click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Move page here inside' }).click()
  await expect
    .poll(async () => (await tree(page)).find((n) => n.id === one.id)?.parentId)
    .toBe(box.id)
  await row('Fm box').click({ button: 'right' })
  await expect(page.getByRole('menuitem', { name: /Paste|Move page/ })).toHaveCount(0)
  await page.keyboard.press('Escape')

  // ⌘Z takes a copy back (to the trash).
  await row('Fm one copy').focus()
  await page.keyboard.press('ControlOrMeta+d')
  await expect(row('Fm one copy 2')).toBeVisible()
  await row('Fm one copy').focus()
  await page.keyboard.press('ControlOrMeta+z')
  await expect(row('Fm one copy 2')).toHaveCount(0)

  // New folder: made empty (a folder's icon), its name edited in place.
  await page.getByRole('button', { name: 'New folder' }).click()
  const name = page.getByRole('textbox', { name: 'New title' })
  await expect(name).toBeFocused()
  await page.keyboard.type('Fm new folder')
  await page.keyboard.press('Enter')
  await expect(row('Fm new folder')).toBeVisible()
  const made = (await tree(page)).find((n) => n.title === 'Fm new folder')
  expect(made?.kind).toBe('folder')
})

test('files: selected, renamed, cut, copied and pasted between notes from the Files panel', async ({
  page,
}) => {
  const from = await createNote(
    page.request,
    'Fm files from',
    'See [a.txt](Fm%20files%20from.assets/a.txt) and [b.txt](Fm%20files%20from.assets/b.txt).',
  )
  const to = await createNote(page.request, 'Fm files to', 'Here.')
  await attach(page, from.id, 'a.txt', 'A')
  await attach(page, from.id, 'b.txt', 'B')
  await attach(page, from.id, 'c.txt', 'C')
  await openNote(page, from.id)
  await page.getByRole('tab', { name: 'Items' }).click()
  const panel = page.getByTestId('side-files')
  const file = (name: string) => panel.locator(`[data-name="${name}"]`)

  // F2 renames: the file, and the note's links to it.
  await file('a.txt').getByRole('link').focus()
  await page.keyboard.press('F2')
  const input = panel.getByRole('textbox', { name: 'New name' })
  await expect(input).toBeFocused()
  await page.keyboard.type('alpha')
  await page.keyboard.press('Enter')
  await expect(file('alpha.txt')).toBeVisible()
  await expect
    .poll(() => noteContent(page.request, from.id))
    .toContain('[alpha.txt](Fm%20files%20from.assets/alpha.txt)')

  // ⌘-click selects without opening; the menu acts on all of them.
  await file('alpha.txt').getByRole('link').click(meta)
  await file('b.txt').getByRole('link').click(meta)
  await expect(file('alpha.txt')).toHaveAttribute('data-selected', 'true')
  await expect(file('b.txt')).toHaveAttribute('data-selected', 'true')
  await expect(page.getByRole('dialog')).toBeHidden()
  await file('b.txt').click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Cut 2 files' }).click()
  await expect(file('alpha.txt')).toHaveAttribute('data-cut', 'true')

  // Pasted in another note: moved, linked at its end, their links gone from the first one.
  await openNote(page, to.id)
  await page.getByRole('tab', { name: 'Items' }).click()
  await page.getByRole('button', { name: 'Move 2 files here' }).click()
  await expect.poll(() => files(page, to.id)).toEqual(['alpha.txt', 'b.txt'])
  await expect.poll(() => files(page, from.id)).toEqual(['c.txt'])
  await waitSaved(page)
  await expect
    .poll(() => noteContent(page.request, to.id))
    .toContain('[b.txt](Fm%20files%20to.assets/b.txt)')
  expect(await noteContent(page.request, from.id)).not.toContain('.txt')

  // ⌘C and ⌘V: a copy, the original staying.
  await openNote(page, from.id)
  await page.getByRole('tab', { name: 'Items' }).click()
  await file('c.txt').getByRole('link').focus()
  await page.keyboard.press('ControlOrMeta+c')
  await openNote(page, to.id)
  await page.getByRole('tab', { name: 'Items' }).click()
  await file('b.txt').getByRole('link').focus()
  await page.keyboard.press('ControlOrMeta+v')
  await expect.poll(() => files(page, to.id)).toEqual(['alpha.txt', 'b.txt', 'c.txt'])
  expect(await files(page, from.id)).toEqual(['c.txt'])

  // The files pasted are selected (as in Finder); Esc lets go.
  await expect(file('c.txt')).toHaveAttribute('data-selected', 'true')
  await page.keyboard.press('Escape')
  await expect(file('c.txt')).not.toHaveAttribute('data-selected')

  // Several deleted at once, asked once.
  await file('alpha.txt').getByRole('link').click(meta)
  await file('b.txt').getByRole('link').click(meta)
  await file('b.txt').getByRole('link').focus()
  await page.keyboard.press('ControlOrMeta+Backspace')
  const dialog = page.getByRole('dialog')
  await expect(dialog).toContainText('Delete 2 files?')
  await dialog.getByRole('button', { name: 'Delete 2 files' }).click()
  await expect.poll(() => files(page, to.id)).toEqual(['c.txt'])
})

test('a file card pasted from another note is copied into this one', async ({ page }) => {
  const from = await createNote(
    page.request,
    'Fm card from',
    '[d.txt](Fm%20card%20from.assets/d.txt)',
  )
  const to = await createNote(page.request, 'Fm card to', 'Here.')
  await attach(page, from.id, 'd.txt', 'D')
  await openNote(page, to.id)
  // What copying the card in the other note puts on the clipboard: its link, at that note's files.
  await page.locator('.ProseMirror p').first().click()
  await page.keyboard.press('End')
  await page.evaluate(() => {
    const data = new DataTransfer()
    data.setData('text/html', '<p><a href="/files/Fm%20card%20from.assets/d.txt">d.txt</a></p>')
    const editor = document.querySelector('.ProseMirror')!
    editor.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true }))
  })
  await expect.poll(() => files(page, to.id)).toEqual(['d.txt'])
  await waitSaved(page)
  await expect
    .poll(() => noteContent(page.request, to.id))
    .toContain('[d.txt](Fm%20card%20to.assets/d.txt)')
  // A copy: the other note keeps its file.
  expect(await files(page, from.id)).toEqual(['d.txt'])
})

test('an image copied from a web page is kept with the note', async ({ page }) => {
  const note = await createNote(page.request, 'Fm web image', 'Here.')
  await openNote(page, note.id)
  await page.locator('.ProseMirror p').first().click()
  await page.keyboard.press('End')
  // What the browser's Copy image puts on the clipboard: the image, and HTML with its address.
  await page.evaluate(async () => {
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = 8
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve))
    const data = new DataTransfer()
    data.items.add(new File([blob!], 'image.png', { type: 'image/png' }))
    data.setData(
      'text/html',
      '<meta charset="utf-8"><img src="https://site.invalid/a" alt="a.png">',
    )
    const editor = document.querySelector('.ProseMirror')!
    editor.dispatchEvent(
      new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }),
    )
  })
  await expect.poll(() => files(page, note.id)).toEqual(['image.png'])
  const image = page.locator('.ProseMirror img')
  await expect(image).toHaveCount(1)
  await expect.poll(() => image.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(8)
  await waitSaved(page)
  const content = await noteContent(page.request, note.id)
  expect(content).toContain('Fm%20web%20image.assets/image.png')
  expect(content).not.toContain('site.invalid')
})

test('an image pasted after another was deleted with its file shows itself, not the old one', async ({
  page,
}) => {
  const note = await createNote(page.request, 'Fm image again', 'Here.')
  await openNote(page, note.id)
  const image = page.locator('.ProseMirror img')
  const width = () => image.evaluate((img: HTMLImageElement) => img.naturalWidth)
  // A pasted image is always named image.png by the browser.
  const paste = async (size: number) => {
    await page.locator('.ProseMirror p').first().click()
    await page.keyboard.press('End')
    await page.evaluate(async (side) => {
      const canvas = document.createElement('canvas')
      canvas.width = canvas.height = side
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve))
      const data = new DataTransfer()
      data.items.add(new File([blob!], 'image.png', { type: 'image/png' }))
      document
        .querySelector('.ProseMirror')!
        .dispatchEvent(
          new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }),
        )
    }, size)
    await expect(image).toHaveCount(1)
  }
  await paste(40)
  await expect.poll(width).toBe(40)
  await image.click()
  await page.keyboard.press('Backspace')
  await page.getByRole('button', { name: 'Delete the file' }).click()
  await expect.poll(() => files(page, note.id)).toEqual([])
  await paste(60)
  await expect.poll(width).toBe(60)
  await waitSaved(page)
  expect(await noteContent(page.request, note.id)).toContain(
    '(Fm%20image%20again.assets/image.png)',
  )
})

test('files: pasted on a page of the tree, or dragged onto one', async ({ page }) => {
  const from = await createNote(
    page.request,
    'Fm drag from',
    '[e.txt](Fm%20drag%20from.assets/e.txt) [f.txt](Fm%20drag%20from.assets/f.txt)',
  )
  const to = await createNote(page.request, 'Fm drag to', 'There.')
  const open = await createNote(page.request, 'Fm drag open', 'Open.')
  await attach(page, from.id, 'e.txt', 'E')
  await attach(page, from.id, 'f.txt', 'F')
  await openNote(page, from.id)
  await page.getByRole('tab', { name: 'Items' }).click()
  const panel = page.getByTestId('side-files')
  const file = (name: string) => panel.locator(`[data-name="${name}"]`)
  const row = (title: string) => page.getByTestId(`tree-${title}`)

  // Copied, then pasted on a page of the tree: a copy there, linked at its end.
  await file('e.txt').getByRole('link').focus()
  await page.keyboard.press('ControlOrMeta+c')
  await row('Fm drag to').click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Paste file into “Fm drag to”' }).click()
  await expect.poll(() => files(page, to.id)).toEqual(['e.txt'])
  await expect
    .poll(() => noteContent(page.request, to.id))
    .toBe('There.\n\n[e.txt](Fm%20drag%20to.assets/e.txt)\n')
  expect(await files(page, from.id)).toEqual(['e.txt', 'f.txt'])

  // Dragged onto a page: moved there, its link leaving this note.
  await file('f.txt').dragTo(row('Fm drag to'))
  await expect.poll(() => files(page, to.id)).toEqual(['e.txt', 'f.txt'])
  await expect.poll(() => files(page, from.id)).toEqual(['e.txt'])
  await expect.poll(() => noteContent(page.request, from.id)).not.toContain('f.txt')
  await expect(file('f.txt')).toHaveCount(0)

  // Onto the note open: its editor adds the link, as it does picked files.
  await openNote(page, open.id)
  await page.getByRole('tab', { name: 'Items' }).click()
  await page.evaluate(
    ({ fromId }) => {
      const data = new DataTransfer()
      data.setData(
        'application/x-tandem-files',
        JSON.stringify({ noteId: fromId, names: ['e.txt'] }),
      )
      const target = document.querySelector('[data-testid="tree-Fm drag open"]')!
      target.dispatchEvent(
        new DragEvent('dragover', { dataTransfer: data, bubbles: true, cancelable: true }),
      )
      target.dispatchEvent(
        new DragEvent('drop', { dataTransfer: data, bubbles: true, cancelable: true }),
      )
    },
    { fromId: from.id },
  )
  await expect(page.locator('.ProseMirror')).toContainText('e.txt')
  await expect(file('e.txt')).toBeVisible()
  await waitSaved(page)
  await expect
    .poll(() => noteContent(page.request, open.id))
    .toContain('[e.txt](Fm%20drag%20open.assets/e.txt)')
  expect(await files(page, from.id)).toEqual([])
})

test("a folder's files: shown as Finder shows them, kept without a note", async ({ page }) => {
  const box = await api<Node>(page.request, 'POST', '/notes', { title: 'Fm folder', folder: true })
  const note = await createNote(
    page.request,
    'Fm folder note',
    '[n.txt](Fm%20folder%20note.assets/n.txt)',
  )
  await attach(page, note.id, 'n.txt', 'N')
  await page.goto(`/notes/${box.id}`)
  const view = page.getByTestId('folder-files')
  const file = (name: string) => view.locator(`[data-name="${name}"]`)

  // Empty, it offers a place to drop them; added, they stay the folder's (no note made).
  await expect(page.getByTestId('folder-files-empty')).toBeVisible()
  await view.locator('input[type="file"]').setInputFiles([
    { name: 'big.txt', mimeType: 'text/plain', buffer: Buffer.from('a'.repeat(300)) },
    { name: 'small.txt', mimeType: 'text/plain', buffer: Buffer.from('b') },
  ])
  await expect(file('big.txt')).toBeVisible()
  await expect(file('small.txt')).toHaveAttribute('data-selected', 'true')
  await expect(page.locator('.ProseMirror')).toHaveCount(0)
  expect((await tree(page)).find((n) => n.id === box.id)?.kind).toBe('folder')
  await expect(page.getByTestId('side-files')).toHaveCount(0)

  // A click selects (nothing opens), ⌘-click adds; a click outside them lets go.
  await file('big.txt').click()
  await expect(file('big.txt')).toHaveAttribute('data-selected', 'true')
  await expect(file('small.txt')).not.toHaveAttribute('data-selected')
  await expect(page.getByRole('dialog')).toBeHidden()
  await file('small.txt').click(meta)
  await page
    .getByRole('heading')
    .or(page.getByLabel('Title', { exact: true }))
    .first()
    .click()
  await expect(view.locator('[data-selected]')).toHaveCount(0)

  // An image shows as a thumbnail, its kind's icon on its corner.
  await view.locator('input[type="file"]').setInputFiles({
    name: 'dot.png',
    mimeType: 'image/png',
    buffer: Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
      'base64',
    ),
  })
  await expect(file('dot.png').locator('img')).toBeVisible()
  await expect(file('dot.png').getByTestId('thumbnail-kind')).toBeVisible()
  await expect(file('big.txt').getByTestId('thumbnail-kind')).toHaveCount(0)
  await file('dot.png').locator('[data-file-focus]').focus()
  await page.keyboard.press('ControlOrMeta+Backspace')
  await page.getByRole('dialog').getByRole('button', { name: 'Delete the file' }).click()
  await expect(file('dot.png')).toHaveCount(0)

  // As a list, sorted by size (largest first), then by name again.
  await page.getByRole('radio', { name: 'As a list' }).click()
  await view.getByRole('button', { name: 'Size' }).click()
  await expect(view.locator('[data-name]')).toHaveText([/big\.txt/, /small\.txt/])
  await view.getByRole('button', { name: 'Size' }).click()
  await expect(view.locator('[data-name]')).toHaveText([/small\.txt/, /big\.txt/])
  await view.getByRole('button', { name: 'Name' }).click()

  // Enter (or F2) renames the file itself, as in Finder.
  await file('small.txt').locator('[data-file-focus]').focus()
  await page.keyboard.press('Enter')
  await expect(view.getByRole('textbox', { name: 'New name' })).toBeFocused()
  await page.keyboard.type('tiny')
  await page.keyboard.press('Enter')
  await expect(file('tiny.txt')).toBeVisible()
  expect(await files(page, box.id)).toEqual(['big.txt', 'tiny.txt'])

  // Copied, then pasted in a note: a copy there, linked at its end.
  await file('tiny.txt').locator('[data-file-focus]').focus()
  await page.keyboard.press('ControlOrMeta+c')
  await page.getByTestId('tree-Fm folder note').click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Paste file into “Fm folder note”' }).click()
  await expect.poll(() => files(page, note.id)).toEqual(['n.txt', 'tiny.txt'])
  await expect
    .poll(() => noteContent(page.request, note.id))
    .toContain('[tiny.txt](Fm%20folder%20note.assets/tiny.txt)')

  // A note's file dragged onto the folder moves there, unlinked: the folder stays one.
  await openNote(page, note.id)
  await page.getByRole('tab', { name: 'Items' }).click()
  await page
    .getByTestId('side-files')
    .locator('[data-name="n.txt"]')
    .dragTo(page.getByTestId('tree-Fm folder'))
  await expect.poll(() => files(page, box.id)).toEqual(['big.txt', 'n.txt', 'tiny.txt'])
  await expect.poll(() => noteContent(page.request, note.id)).not.toContain('n.txt')
  expect((await tree(page)).find((n) => n.id === box.id)?.kind).toBe('folder')

  // ⌘⌫ deletes them, asked once.
  await page.goto(`/notes/${box.id}`)
  await file('big.txt').click()
  await file('n.txt').click(meta)
  await file('n.txt').locator('[data-file-focus]').focus()
  await page.keyboard.press('ControlOrMeta+Backspace')
  await page.getByRole('dialog').getByRole('button', { name: 'Delete 2 files' }).click()
  await expect.poll(() => files(page, box.id)).toEqual(['tiny.txt'])
})
