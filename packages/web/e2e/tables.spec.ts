// Markdown tables: the keys of a grid (SPEC › Interaction patterns › Grids), as a database's,
// written to the note's Markdown.
import { expect, test } from '@playwright/test'
import { createNote, noteContent, openNote, waitSaved } from './helpers'

const TABLE = '| Team | Seats |\n| --- | --- |\n| Design | 4 |\n| Sales | 12 |'

test('rows are inserted, moved, duplicated and deleted with the block keys', async ({
  page,
  request,
}) => {
  const note = await createNote(request, 'Table rows', `Intro\n\n${TABLE}\n\nAfter\n`)
  await openNote(page, note.id)
  const cells = page.locator('.ProseMirror td')

  // ⌘↵: a row below, the cursor in its first cell (not a line in the cell).
  await page.locator('.ProseMirror td', { hasText: 'Design' }).click()
  await page.keyboard.press('End')
  await page.keyboard.press('ControlOrMeta+Enter')
  await page.keyboard.type('Ops')
  await page.keyboard.press('Tab')
  await page.keyboard.type('2')
  // ⌥↑ moves it above Design, ⇧⌥↓ duplicates it below, ⌘⇧K deletes the copy.
  await page.keyboard.press('Alt+ArrowUp')
  await page.keyboard.press('Shift+Alt+ArrowDown')
  await page.keyboard.type('0')
  await expect(cells.nth(3)).toHaveText('20')
  await page.keyboard.press('ControlOrMeta+Shift+K')
  // ⌘⇧↵: a row above Sales.
  await page.locator('.ProseMirror td', { hasText: 'Sales' }).click()
  await page.keyboard.press('ControlOrMeta+Shift+Enter')
  await page.keyboard.type('Legal')
  await waitSaved(page)
  await expect
    .poll(() => noteContent(request, note.id))
    .toBe(
      'Intro\n\n' +
        '| Team   | Seats |\n| ------ | ----- |\n| Ops    | 2     |\n| Design | 4     |\n' +
        '| Legal  |       |\n| Sales  | 12    |\n\nAfter\n',
    )
})

test('Enter goes down, Esc selects the table, Enter goes back in', async ({ page, request }) => {
  const note = await createNote(request, 'Table keys', `Intro\n\n${TABLE}\n`)
  await openNote(page, note.id)
  await page.locator('.ProseMirror th', { hasText: 'Seats' }).click()
  await page.keyboard.press('Enter')
  await page.keyboard.press('Enter')
  await page.keyboard.press('End')
  await page.keyboard.type('0')
  // Below the last row: a line after the table.
  await page.keyboard.press('Enter')
  await page.keyboard.type('Below')
  // Esc in a cell: the table selected (framed); Enter: its first cell.
  await page.locator('.ProseMirror td', { hasText: 'Design' }).click()
  await page.keyboard.press('Escape')
  await expect(page.locator('.ProseMirror .tableWrapper')).toHaveClass(/ProseMirror-selectednode/)
  await page.keyboard.press('Enter')
  await page.keyboard.type('The ')
  await waitSaved(page)
  await expect
    .poll(() => noteContent(request, note.id))
    .toBe(
      'Intro\n\n| The Team | Seats |\n| -------- | ----- |\n| Design   | 4     |\n' +
        '| Sales    | 120   |\n\nBelow\n',
    )
  // Selected, ⌫ removes it; ⌘Z brings it back.
  await page.locator('.ProseMirror td', { hasText: 'Design' }).click()
  await page.keyboard.press('Escape')
  await page.keyboard.press('Backspace')
  await expect(page.locator('.ProseMirror table')).toHaveCount(0)
  await page.keyboard.press('ControlOrMeta+z')
  await expect(page.locator('.ProseMirror table')).toHaveCount(1)
})
