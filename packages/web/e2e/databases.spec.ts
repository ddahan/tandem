// Databases: inserted from the slash menu, edited in place, sorted and filtered, listed in the
// side panel; their data in Tandem, only their block in the note.
import { expect, test } from '@playwright/test'
import type { Editor } from '@tiptap/core'
import { api, createNote, noteContent, openNote, waitSaved } from './helpers'

interface Database {
  id: string
  columns: { id: string; name: string; type: string; width?: number; options?: string[] }[]
  sort: { column: string; direction: string } | null
  filters: unknown[]
  rows: { id: string; cells: Record<string, unknown> }[]
}

test('inserts a database, edits it in place, and saves only its block in the note', async ({
  page,
  request,
}) => {
  const note = await createNote(request, 'Books', 'My books.')
  await openNote(page, note.id)
  // At the end of the text. Right after the note opens, the editor can miss a click (the
  // page shows the cursor, the editor keeps its own): check the editor's.
  await expect(async () => {
    await page.locator('.ProseMirror p', { hasText: 'My books.' }).click()
    await page.keyboard.press('ControlOrMeta+End')
    const at = await page.evaluate(() => {
      const { state } = (document.querySelector('.ProseMirror') as unknown as { editor: Editor })
        .editor
      return state.selection.from === state.doc.content.size - 1
    })
    expect(at).toBe(true)
  }).toPass()
  await page.keyboard.press('Enter')
  await page.keyboard.type('/database')
  await expect(page.getByText('Rows you can sort and filter')).toBeVisible()
  await page.keyboard.press('Enter')
  const block = page.getByTestId('database')
  await expect(block).toBeVisible()
  // The cursor goes on after it.
  await page.keyboard.type('After.')
  await waitSaved(page)
  const content = await noteContent(request, note.id)
  const id = /```database\nid: (\S+)\n```/.exec(content)?.[1] ?? ''
  expect(content).toBe(`My books.\n\n\`\`\`database\nid: ${id}\n\`\`\`\n\nAfter.\n`)

  // A title, a value, a new column (named right away), a new row.
  await block.getByLabel('Database title').fill('Reading list')
  await block.getByLabel('Database title').press('Enter')
  await block.getByRole('textbox', { name: 'Name' }).fill('Dune')
  await block.getByRole('textbox', { name: 'Name' }).press('Enter')
  await block.getByRole('button', { name: 'Add a column' }).click()
  await block.getByLabel('Column name').fill('Pages')
  await block.getByLabel('Column name').press('Enter')
  await block.getByRole('button', { name: 'New row' }).click()
  await expect(block.getByTestId('database-row')).toHaveCount(2)
  await block.getByRole('textbox', { name: 'Name' }).nth(1).fill('Solaris')
  await block.getByRole('textbox', { name: 'Name' }).nth(1).press('Enter')

  // Pages becomes a number column.
  await block.getByRole('button', { name: 'Pages' }).click()
  await page.getByRole('menuitem', { name: 'Type' }).hover()
  await page.getByRole('menuitemcheckbox', { name: 'Number' }).click()
  await block.getByRole('textbox', { name: 'Pages' }).first().fill('412')
  await block.getByRole('textbox', { name: 'Pages' }).first().press('Enter')
  await block.getByRole('textbox', { name: 'Pages' }).nth(1).fill('204')
  await block.getByRole('textbox', { name: 'Pages' }).nth(1).press('Enter')

  await expect
    .poll(async () => {
      const database = await api<Database>(request, 'GET', `/databases/${id}`)
      const [name, pages] = database.columns
      return {
        columns: database.columns.map((c) => `${c.name}:${c.type}`),
        rows: database.rows.map((row) => [row.cells[name!.id], row.cells[pages!.id]]),
      }
    })
    .toEqual({
      columns: ['Name:text', 'Pages:number'],
      rows: [
        ['Dune', 412],
        ['Solaris', 204],
      ],
    })
  // The note itself didn't change.
  expect(await noteContent(request, note.id)).toBe(content)

  // Sorted from the column's menu, then filtered: saved with the database.
  await block.getByRole('button', { name: 'Pages' }).click()
  await page.getByRole('menuitemcheckbox', { name: 'Sort ascending' }).click()
  await expect(block.getByRole('textbox', { name: 'Name' }).first()).toHaveValue('Solaris')
  await block.getByRole('button', { name: 'Filter' }).click()
  await page.getByRole('button', { name: 'Add a filter' }).click()
  const value = page.getByTestId('database-filters').getByRole('textbox', { name: 'Value' })
  await value.fill('dun')
  await value.press('Enter')
  await page.keyboard.press('Escape')
  await expect(block.getByTestId('database-row')).toHaveCount(1)
  await expect(block.getByText('1 hidden by the filters')).toBeVisible()
  await page.reload()
  await expect(page.getByTestId('database').getByTestId('database-row')).toHaveCount(1)

  // Listed in the side panel.
  await page.getByRole('tab', { name: 'Items' }).click()
  await expect(page.getByRole('button', { name: /Reading list\s*2 rows/ })).toBeVisible()
})

test('shows changes made by agents at once', async ({ page, request }) => {
  const note = await createNote(request, 'Agent table', 'Intro')
  const database = await api<Database>(request, 'POST', `/notes/${note.id}/databases`, {
    title: 'Tasks',
    columns: [
      { name: 'Task', type: 'text' },
      { name: 'Done', type: 'checkbox' },
    ],
  })
  await api(request, 'POST', `/notes/${note.id}/append`, {
    content: `\`\`\`database\nid: ${database.id}\n\`\`\``,
  })
  await openNote(page, note.id)
  const block = page.getByTestId('database')
  await expect(block.getByTestId('database-row')).toHaveCount(1)
  const [task, done] = database.columns
  await api(
    request,
    'POST',
    `/databases/${database.id}/rows`,
    { cells: { [task!.id]: 'Write the report', [done!.id]: true } },
    'claude',
  )
  await expect(block.getByTestId('database-row')).toHaveCount(2)
  await expect(block.getByRole('textbox', { name: 'Task' }).nth(1)).toHaveValue('Write the report')
  await expect(block.getByRole('checkbox', { name: 'Done' }).nth(1)).toBeChecked()

  // Typing in a cell while an agent changes the table: what is typed stays.
  const cell = block.getByRole('textbox', { name: 'Task' }).first()
  await cell.click()
  await page.keyboard.type('Call ')
  await api(request, 'POST', `/databases/${database.id}/rows`, {}, 'claude')
  await expect(block.getByTestId('database-row')).toHaveCount(3)
  await page.keyboard.type('the bank')
  await expect(cell).toHaveValue('Call the bank')
  await page.keyboard.press('Enter')
  await expect
    .poll(async () => {
      const latest = await api<Database>(request, 'GET', `/databases/${database.id}`)
      return latest.rows[0]!.cells[task!.id]
    })
    .toBe('Call the bank')
})

test('a database shown again draws at once as last seen, then updates', async ({
  page,
  request,
}) => {
  const note = await createNote(request, 'Reopened', 'Intro')
  const database = await api<Database>(request, 'POST', `/notes/${note.id}/databases`, {
    columns: [{ name: 'Task', type: 'text' }],
  })
  const [task] = database.columns
  await api(request, 'PATCH', `/databases/${database.id}/rows/${database.rows[0]!.id}`, {
    cells: { [task!.id]: 'Write' },
  })
  await api(request, 'POST', `/notes/${note.id}/append`, {
    content: `\`\`\`database\nid: ${database.id}\n\`\`\``,
  })
  await openNote(page, note.id)
  const cell = page.getByTestId('database').getByRole('textbox', { name: 'Task' })
  await expect(cell).toHaveValue('Write')

  // Away (in the app), the database changes; its answer is held back when the note comes back.
  await page.getByRole('link', { name: 'Trash', exact: true }).click()
  await expect(page).toHaveURL(/\/trash/)
  await api(request, 'PATCH', `/databases/${database.id}/rows/${database.rows[0]!.id}`, {
    cells: { [task!.id]: 'Ship' },
  })
  let release: (() => void) | undefined
  const held = new Promise<void>((resolve) => (release = resolve))
  await page.route(`**/api/databases/${database.id}`, async (route) => {
    await held
    await route.continue()
  })
  await page.goBack()
  // As it was last seen, without waiting for the server…
  await expect(cell).toHaveValue('Write')
  // …then as the server has it.
  release?.()
  await expect(cell).toHaveValue('Ship')
})

test('a note that starts with a database does not show it selected', async ({ page, request }) => {
  const note = await createNote(request, 'Subscriptions', 'Intro')
  const database = await api<Database>(request, 'POST', `/notes/${note.id}/databases`, {
    columns: [{ name: 'Name', type: 'text' }],
  })
  await api(request, 'PUT', `/notes/${note.id}/content`, {
    content: `\`\`\`database\nid: ${database.id}\n\`\`\`\n\nAfter`,
  })
  await openNote(page, note.id)
  const block = page.locator('.database-block')
  await expect(block.getByRole('textbox', { name: 'Name' })).toBeVisible()
  await expect(block).not.toHaveClass(/is-selected/)

  // Entering the note from its title (Enter) goes to its start, the database: framed then.
  await page.getByLabel('Title', { exact: true }).click()
  await page.keyboard.press('Enter')
  await expect(block).toHaveClass(/is-selected/)
})

test('says when a database no longer exists', async ({ page, request }) => {
  const note = await createNote(request, 'Lost table', '```database\nid: nothing-here\n```')
  await openNote(page, note.id)
  await expect(page.getByText("This database doesn't exist anymore.")).toBeVisible()
})

test('picks dates with a calendar or types them, and filters on them', async ({
  page,
  request,
}) => {
  const note = await createNote(request, 'Dated table', 'Intro')
  const database = await api<Database>(request, 'POST', `/notes/${note.id}/databases`, {
    columns: [
      { name: 'Task', type: 'text' },
      { name: 'Due', type: 'date' },
    ],
  })
  const [task, due] = database.columns
  await api(request, 'PATCH', `/databases/${database.id}/rows/${database.rows[0]!.id}`, {
    cells: { [task!.id]: 'Report', [due!.id]: '2026-10-12' },
  })
  await api(request, 'POST', `/databases/${database.id}/rows`, {
    cells: { [task!.id]: 'Taxes' },
  })
  await api(request, 'POST', `/notes/${note.id}/append`, {
    content: `\`\`\`database\nid: ${database.id}\n\`\`\``,
  })
  await openNote(page, note.id)
  const block = page.getByTestId('database')
  const dueOf = async () => {
    const latest = await api<Database>(request, 'GET', `/databases/${database.id}`)
    return latest.rows.map((row) => row.cells[due!.id] ?? null)
  }

  // Shown day first; a day picked in the calendar (it opens on the cell's month).
  await expect(block.getByTestId('database-row').first()).toContainText('12/10/2026')
  await block.getByRole('button', { name: 'Pick a date: Due' }).first().click()
  await page.getByRole('button', { name: /14 October 2026/ }).click()
  await expect.poll(dueOf).toEqual(['2026-10-14', null])
  // Working inside the block doesn't frame it (the frame is for selecting it whole).
  await expect(block).not.toHaveClass(/is-selected/)

  // Typed: day, month, year.
  const second = block.getByTestId('database-row').nth(1)
  await second.getByRole('spinbutton', { name: 'day' }).click()
  await page.keyboard.type('03112026')
  await expect.poll(dueOf).toEqual(['2026-10-14', '2026-11-03'])

  // A filter on dates: before 01/11/2026.
  await block.getByRole('button', { name: 'Filter' }).click()
  await page.getByRole('button', { name: 'Add a filter' }).click()
  const filters = page.getByTestId('database-filters')
  await filters.getByRole('combobox', { name: 'Column' }).click()
  await page.getByRole('option', { name: 'Due' }).click()
  await filters.getByRole('combobox', { name: 'Condition' }).click()
  await page.getByRole('option', { name: 'is before' }).click()
  await filters.getByRole('spinbutton', { name: 'day' }).click()
  await page.keyboard.type('01112026')
  await page.keyboard.press('Escape')
  await expect(block.getByTestId('database-row')).toHaveCount(1)
  await expect(block.getByRole('textbox', { name: 'Task' })).toHaveValue('Report')
})

test('a choice column can require a value: the first choice by default', async ({
  page,
  request,
}) => {
  const note = await createNote(request, 'Statuses', 'Intro')
  const database = await api<Database>(request, 'POST', `/notes/${note.id}/databases`, {
    columns: [
      { name: 'Task', type: 'text' },
      { name: 'Status', type: 'select', options: ['To do', 'Done'] },
    ],
  })
  await api(request, 'POST', `/notes/${note.id}/append`, {
    content: `\`\`\`database\nid: ${database.id}\n\`\`\``,
  })
  await openNote(page, note.id)
  const block = page.getByTestId('database')
  const status = block.getByRole('combobox', { name: 'Status' }).first()
  await expect(status).toHaveText('—')

  await block.getByRole('button', { name: 'Status' }).click()
  await page.getByRole('menuitem', { name: 'Edit choices…' }).click()
  const dialog = page.getByRole('dialog')
  const allowEmpty = dialog.getByRole('checkbox', { name: 'Allow empty' })
  await expect(allowEmpty).toBeChecked()
  await allowEmpty.click()
  await expect(dialog).toContainText('new rows start with the first one')
  await dialog.getByRole('button', { name: 'Save' }).click()

  // The empty cell took the first choice, which can't be emptied any more; new rows start with it.
  await expect(status).toHaveText('To do')
  await status.click()
  await expect(page.getByRole('option')).toHaveText(['To do', 'Done'])
  await page.getByRole('option', { name: 'Done' }).click()
  await expect(status).toHaveText('Done')
  await block.getByRole('button', { name: 'New row' }).click()
  await expect(block.getByRole('combobox', { name: 'Status' }).nth(1)).toHaveText('To do')
})

test('choices are edited one per line, each with a color (none by default)', async ({
  page,
  request,
}) => {
  const note = await createNote(request, 'Colors', 'Intro')
  const database = await api<Database>(request, 'POST', `/notes/${note.id}/databases`, {
    columns: [{ name: 'Status', type: 'select', options: ['To do', 'Done'] }],
  })
  await api(request, 'POST', `/notes/${note.id}/append`, {
    content: `\`\`\`database\nid: ${database.id}\n\`\`\``,
  })
  await openNote(page, note.id)
  const block = page.getByTestId('database')

  await block.getByRole('button', { name: 'Status' }).click()
  await page.getByRole('menuitem', { name: 'Edit choices…' }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByRole('textbox', { name: 'Choice 1' })).toHaveValue('To do')
  await expect(dialog.getByRole('button', { name: 'Color of Done: none' })).toBeVisible()
  await dialog.getByRole('button', { name: 'Color of Done: none' }).click()
  await page.getByRole('option', { name: 'Green' }).click()
  // Enter adds a choice after the one typed in; a renamed choice keeps its color.
  await dialog.getByRole('textbox', { name: 'Choice 2' }).fill('Finished')
  await dialog.getByRole('textbox', { name: 'Choice 2' }).press('Enter')
  await expect(dialog.getByRole('textbox', { name: 'Choice 3' })).toBeFocused()
  await page.keyboard.type('Dropped')
  await dialog.getByRole('button', { name: 'Move Dropped up' }).click()
  await dialog.getByRole('button', { name: 'Save' }).click()

  await expect
    .poll(async () => (await api<Database>(request, 'GET', `/databases/${database.id}`)).columns[0])
    .toMatchObject({ options: ['To do', 'Dropped', 'Finished'], colors: { Finished: 'green' } })
  const status = block.getByRole('combobox', { name: 'Status' }).first()
  await status.click()
  await page.getByRole('option', { name: 'Finished' }).click()
  await expect(status.locator('span.bg-green-100')).toHaveText('Finished')
})

test('text cells take several lines: Shift+Enter starts one, Enter saves', async ({
  page,
  request,
}) => {
  const note = await createNote(request, 'Long texts', 'Intro')
  const database = await api<Database>(request, 'POST', `/notes/${note.id}/databases`, {
    columns: [{ name: 'Task', type: 'text' }],
  })
  await api(request, 'POST', `/notes/${note.id}/append`, {
    content: `\`\`\`database\nid: ${database.id}\n\`\`\``,
  })
  await openNote(page, note.id)
  const cell = page.getByTestId('database').getByRole('textbox', { name: 'Task' })
  const before = (await cell.boundingBox())!.height
  await cell.click()
  await page.keyboard.type('Call the bank')
  await page.keyboard.press('Shift+Enter')
  await page.keyboard.type('before noon')
  // The cell grows with its lines.
  expect((await cell.boundingBox())!.height).toBeGreaterThan(before * 1.5)
  await page.keyboard.press('Enter')
  await expect(cell).not.toBeFocused()
  await expect
    .poll(async () => {
      const latest = await api<Database>(request, 'GET', `/databases/${database.id}`)
      return latest.rows[0]!.cells[database.columns[0]!.id]
    })
    .toBe('Call the bank\nbefore noon')
})

test('multiple choices: picked in a menu, saved when it closes; a new one is typed in it', async ({
  page,
  request,
}) => {
  const note = await createNote(request, 'Tags', 'Intro')
  const database = await api<Database>(request, 'POST', `/notes/${note.id}/databases`, {
    columns: [
      { name: 'Task', type: 'text' },
      {
        name: 'Tags',
        type: 'multiselect',
        options: ['Design', 'Backend'],
        colors: { Design: 'purple' },
      },
    ],
  })
  await api(request, 'POST', `/notes/${note.id}/append`, {
    content: `\`\`\`database\nid: ${database.id}\n\`\`\``,
  })
  await openNote(page, note.id)
  const block = page.getByTestId('database')
  // The menu's trigger is a button (the column's heading too, in the header).
  const tags = block.locator('tbody').getByRole('button', { name: 'Tags' })
  await expect(tags).toHaveText('—')

  await tags.click()
  await page.getByRole('option', { name: 'Backend' }).click()
  await page.getByRole('option', { name: 'Design' }).click()
  await page.getByPlaceholder('Search or add a choice…').fill('Urgent')
  await page.getByRole('option', { name: 'Create "Urgent"' }).click()
  // The search is cleared: every choice shows again, the new one picked.
  await expect(page.getByRole('option')).toHaveText(['Design', 'Backend', 'Urgent'])
  await page.keyboard.press('Escape')

  // In the column's order, the new choice added to it.
  await expect(tags).toHaveText('DesignBackendUrgent')
  await expect(tags.locator('span.bg-purple-100')).toHaveText('Design')
  await expect
    .poll(async () => {
      const saved = await api<Database>(request, 'GET', `/databases/${database.id}`)
      return [saved.columns[1]!.options, saved.rows[0]!.cells[saved.columns[1]!.id]]
    })
    .toEqual([
      ['Design', 'Backend', 'Urgent'],
      ['Design', 'Backend', 'Urgent'],
    ])
})

test('money columns show euros, with cents on every row once one amount has some', async ({
  page,
  request,
}) => {
  const note = await createNote(request, 'Budget', 'Intro')
  const database = await api<Database>(request, 'POST', `/notes/${note.id}/databases`, {
    columns: [{ name: 'Price', type: 'money' }],
  })
  await api(request, 'POST', `/databases/${database.id}/rows`, {})
  await api(request, 'POST', `/notes/${note.id}/append`, {
    content: `\`\`\`database\nid: ${database.id}\n\`\`\``,
  })
  await openNote(page, note.id)
  const cells = page.getByTestId('database').getByRole('textbox', { name: 'Price' })
  const nb = '\u202f'
  await cells.first().click()
  await page.keyboard.type('1234')
  await page.keyboard.press('Enter')
  await expect(cells.first()).toHaveValue(`1${nb}234\u00a0€`)

  // An amount with cents: every amount of the column shows them.
  await cells.nth(1).click()
  await page.keyboard.type('9,5')
  await page.keyboard.press('Enter')
  await expect(cells.nth(1)).toHaveValue('9,50\u00a0€')
  await expect(cells.first()).toHaveValue(`1${nb}234,00\u00a0€`)

  // None left: whole euros again.
  await cells.nth(1).fill('10')
  await page.keyboard.press('Enter')
  await expect(cells.first()).toHaveValue(`1${nb}234\u00a0€`)
  await expect(cells.nth(1)).toHaveValue('10\u00a0€')
})

test('columns are resized from their edge; a wide database makes the page full width', async ({
  page,
  request,
}) => {
  const note = await createNote(request, 'Wide table', 'Intro')
  const database = await api<Database>(request, 'POST', `/notes/${note.id}/databases`, {
    columns: [
      { name: 'Task', type: 'text' },
      { name: 'Points', type: 'number' },
    ],
  })
  await api(request, 'POST', `/notes/${note.id}/append`, {
    content: `\`\`\`database\nid: ${database.id}\n\`\`\``,
  })
  await page.setViewportSize({ width: 1600, height: 900 })
  await openNote(page, note.id)
  const block = page.getByTestId('database')
  const notePage = block.locator('xpath=ancestor::div[contains(@class, "mx-auto")][1]')
  const widthOf = async () => {
    const latest = await api<Database>(request, 'GET', `/databases/${database.id}`)
    return latest.columns[0]!.width ?? null
  }

  // Two columns fit in the text.
  await expect(notePage).not.toHaveAttribute('style', /max-width: 100%/)

  // Dragged wider: saved, and wider than the text, so the page goes full width.
  const edge = block.getByRole('separator', { name: 'Resize Task' })
  const box = (await edge.boundingBox())!
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.mouse.down()
  await page.mouse.move(box.x + 700, box.y + box.height / 2, { steps: 5 })
  await page.mouse.up()
  await expect.poll(widthOf).toBeGreaterThan(900)
  await expect(notePage).toHaveAttribute('style', /max-width: 100%/)

  // A double-click on the edge: back to the default width, and to the text's width.
  await edge.dblclick()
  await expect.poll(widthOf).toBeNull()
  await expect(notePage).not.toHaveAttribute('style', /max-width: 100%/)
})

test("filters from a column's menu: the filters open on a new condition for it", async ({
  page,
  request,
}) => {
  const note = await createNote(request, 'Column filter', 'Intro')
  const database = await api<Database>(request, 'POST', `/notes/${note.id}/databases`, {
    columns: [
      { name: 'Task', type: 'text' },
      { name: 'Points', type: 'number' },
    ],
  })
  const [task, points] = database.columns
  await api(request, 'PATCH', `/databases/${database.id}/rows/${database.rows[0]!.id}`, {
    cells: { [task!.id]: 'Small', [points!.id]: 1 },
  })
  await api(request, 'POST', `/databases/${database.id}/rows`, {
    cells: { [task!.id]: 'Big', [points!.id]: 8 },
  })
  await api(request, 'POST', `/notes/${note.id}/append`, {
    content: `\`\`\`database\nid: ${database.id}\n\`\`\``,
  })
  await openNote(page, note.id)
  const block = page.getByTestId('database')
  await block.getByRole('button', { name: 'Points' }).click()
  await page.getByRole('menuitem', { name: 'Filter' }).click()

  const filters = page.getByTestId('database-filters')
  await expect(filters).toBeVisible()
  await expect(filters.getByRole('combobox', { name: 'Column' })).toContainText('Points')
  // Still open a moment later, and no row hidden while the condition has no value.
  await page.waitForTimeout(500)
  await expect(filters).toBeVisible()
  await expect(block.getByTestId('database-row')).toHaveCount(2)
  await filters.getByRole('combobox', { name: 'Condition' }).click()
  await page.getByRole('option', { name: '>' }).click()
  const value = filters.getByRole('textbox', { name: 'Value' })
  await value.fill('5')
  await value.press('Enter')
  await expect(block.getByTestId('database-row')).toHaveCount(1)
  await expect(block.getByRole('textbox', { name: 'Task' })).toHaveValue('Big')
})

test('inserts rows below another (its + or ⌘Enter) and moves them with ⌥↑ / ⌥↓', async ({
  page,
  request,
}) => {
  const note = await createNote(request, 'Ordered table', 'Intro')
  const database = await api<Database>(request, 'POST', `/notes/${note.id}/databases`, {
    columns: [{ name: 'Task', type: 'text' }],
  })
  const [task] = database.columns
  await api(request, 'PATCH', `/databases/${database.id}/rows/${database.rows[0]!.id}`, {
    cells: { [task!.id]: 'A' },
  })
  for (const name of ['B', 'C']) {
    await api(request, 'POST', `/databases/${database.id}/rows`, { cells: { [task!.id]: name } })
  }
  await api(request, 'POST', `/notes/${note.id}/append`, {
    content: `\`\`\`database\nid: ${database.id}\n\`\`\``,
  })
  await openNote(page, note.id)
  const block = page.getByTestId('database')
  const cells = block.getByRole('textbox', { name: 'Task' })
  const order = async () => {
    const latest = await api<Database>(request, 'GET', `/databases/${database.id}`)
    return latest.rows.map((row) => row.cells[task!.id] ?? null)
  }
  await expect(cells).toHaveCount(3)

  // The row's +: a row right below it, the cursor in it.
  await block.getByTestId('database-row').first().hover()
  await block.getByRole('button', { name: 'Insert a row below' }).first().click()
  await expect(cells.nth(1)).toBeFocused()
  await page.keyboard.type('A2')
  // ⌘Enter: the value is saved, and another row comes below.
  await page.keyboard.press('ControlOrMeta+Enter')
  await expect(cells.nth(2)).toBeFocused()
  await page.keyboard.type('A3')
  await page.keyboard.press('Enter')
  await expect.poll(order).toEqual(['A', 'A2', 'A3', 'B', 'C'])

  // ⌥↑ / ⌥↓ move the row; the cursor stays in it.
  await cells.nth(4).click()
  await page.keyboard.press('Alt+ArrowUp')
  await expect(cells.nth(3)).toBeFocused()
  await page.keyboard.press('Alt+ArrowUp')
  await expect(cells.nth(2)).toBeFocused()
  await expect(cells.nth(2)).toHaveValue('C')
  await page.keyboard.press('Alt+ArrowDown')
  await expect(cells.nth(3)).toBeFocused()
  await expect.poll(order).toEqual(['A', 'A2', 'A3', 'C', 'B'])

  // A sorted table has no order to change: it says so.
  await api(request, 'PATCH', `/databases/${database.id}`, {
    sort: { column: task!.id, direction: 'desc' },
  })
  await expect(cells.first()).toHaveValue('C')
  await cells.first().click()
  await page.keyboard.press('Alt+ArrowDown')
  await expect(page.getByText('The table is sorted', { exact: true })).toBeVisible()
  await expect.poll(order).toEqual(['A', 'A2', 'A3', 'C', 'B'])
})

test('arrows go from cell to cell once the caret is at the edge of the text', async ({
  page,
  request,
}) => {
  const note = await createNote(request, 'Arrow table', 'Intro')
  const database = await api<Database>(request, 'POST', `/notes/${note.id}/databases`, {
    columns: [
      { name: 'Task', type: 'text' },
      { name: 'Done', type: 'checkbox' },
      { name: 'Due', type: 'date' },
      { name: 'Count', type: 'number' },
    ],
  })
  const [task, , , count] = database.columns
  await api(request, 'PATCH', `/databases/${database.id}/rows/${database.rows[0]!.id}`, {
    cells: { [task!.id]: 'First', [count!.id]: 1 },
  })
  await api(request, 'POST', `/databases/${database.id}/rows`, {
    cells: { [task!.id]: 'Two\nlines', [count!.id]: 2 },
  })
  await api(request, 'POST', `/notes/${note.id}/append`, {
    content: `\`\`\`database\nid: ${database.id}\n\`\`\``,
  })
  await openNote(page, note.id)
  const block = page.getByTestId('database')
  const tasks = block.getByRole('textbox', { name: 'Task' })
  const counts = block.getByRole('textbox', { name: 'Count' })
  const done = block.getByRole('checkbox', { name: 'Done' })
  await expect(tasks).toHaveCount(2)

  // ↓ from a one-line text, wherever its caret is; a text of several lines keeps the arrows
  // until its very start or end.
  await tasks.first().click()
  await page.keyboard.press('ArrowDown')
  await expect(tasks.nth(1)).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await expect(tasks.nth(1)).toBeFocused()
  await page.keyboard.press('ArrowUp')
  await expect(tasks.nth(1)).toBeFocused()
  await page.keyboard.press('ArrowUp')
  await expect(tasks.first()).toBeFocused()

  // → only from the end of the text; then through a checkbox and a date's parts.
  await page.keyboard.press('Home')
  await page.keyboard.press('ArrowRight')
  await expect(tasks.first()).toBeFocused()
  await page.keyboard.press('End')
  await page.keyboard.press('ArrowRight')
  await expect(done.first()).toBeFocused()
  await page.keyboard.press('ArrowRight')
  const day = block.getByRole('spinbutton').first()
  await expect(day).toBeFocused()
  await page.keyboard.press('ArrowLeft')
  await expect(done.first()).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await expect(done.nth(1)).toBeFocused()

  // A value typed is saved when the cursor leaves its cell.
  await counts.first().click()
  await page.keyboard.press('End')
  await page.keyboard.type('0')
  await page.keyboard.press('ArrowDown')
  await expect(counts.nth(1)).toBeFocused()
  await expect
    .poll(async () => {
      const latest = await api<Database>(request, 'GET', `/databases/${database.id}`)
      return latest.rows[0]!.cells[count!.id]
    })
    .toBe(10)
})

test('a database’s keys are a table’s: Tab, Enter, Esc, in and out, and the row keys', async ({
  page,
  request,
}) => {
  const note = await createNote(request, 'Grid keys', 'Intro')
  const database = await api<Database>(request, 'POST', `/notes/${note.id}/databases`, {
    columns: [
      { name: 'Task', type: 'text' },
      { name: 'Count', type: 'number' },
    ],
  })
  const [task, count] = database.columns
  await api(request, 'PATCH', `/databases/${database.id}/rows/${database.rows[0]!.id}`, {
    cells: { [task!.id]: 'A', [count!.id]: 1 },
  })
  await api(request, 'POST', `/databases/${database.id}/rows`, {
    cells: { [task!.id]: 'B', [count!.id]: 2 },
  })
  await api(request, 'POST', `/notes/${note.id}/append`, {
    content: `\`\`\`database\nid: ${database.id}\n\`\`\``,
  })
  await openNote(page, note.id)
  const block = page.getByTestId('database')
  const tasks = block.getByRole('textbox', { name: 'Task' })
  const counts = block.getByRole('textbox', { name: 'Count' })
  const order = async () => {
    const latest = await api<Database>(request, 'GET', `/databases/${database.id}`)
    return latest.rows.map((row) => [row.cells[task!.id] ?? null, row.cells[count!.id] ?? null])
  }
  await expect(tasks).toHaveCount(2)

  // ↓ from the text above: its first cell. Tab goes cell to cell (not to the row's buttons).
  await page.locator('.ProseMirror p', { hasText: 'Intro' }).click()
  await page.keyboard.press('End')
  await page.keyboard.press('ArrowDown')
  await expect(tasks.first()).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(counts.first()).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(tasks.nth(1)).toBeFocused()
  await page.keyboard.press('Shift+Tab')
  await expect(counts.first()).toBeFocused()
  // Enter: saved, the cell below.
  await page.keyboard.press('End')
  await page.keyboard.type('0')
  await page.keyboard.press('Enter')
  await expect(counts.nth(1)).toBeFocused()
  await expect.poll(order).toEqual([
    ['A', 10],
    ['B', 2],
  ])

  // Tab in the last cell: a new row, the cursor in its first cell.
  await page.keyboard.press('Tab')
  await expect(tasks).toHaveCount(3)
  await expect(tasks.nth(2)).toBeFocused()
  await page.keyboard.type('C')
  // ⌘⇧↵: a row above; ⇧⌥↑: a copy of C above it; ⌘⇧K deletes it; ⌥↑ moves C up.
  await page.keyboard.press('ControlOrMeta+Shift+Enter')
  await expect(tasks).toHaveCount(4)
  await expect(tasks.nth(2)).toBeFocused()
  await page.keyboard.type('Above')
  await tasks.nth(3).click()
  await page.keyboard.press('Shift+Alt+ArrowUp')
  await expect(tasks).toHaveCount(5)
  await expect(tasks.nth(3)).toBeFocused()
  await expect(tasks.nth(3)).toHaveValue('C')
  await page.keyboard.press('ControlOrMeta+Shift+K')
  await expect(tasks).toHaveCount(4)
  await expect(tasks.nth(3)).toBeFocused()
  await page.keyboard.press('Alt+ArrowUp')
  await expect(tasks.nth(2)).toBeFocused()
  await expect.poll(order).toEqual([
    ['A', 10],
    ['B', 2],
    ['C', null],
    ['Above', null],
  ])

  // Esc: the value put back, the database selected (framed); Enter: its first cell.
  await page.keyboard.type('typed')
  await page.keyboard.press('Escape')
  await expect(tasks.nth(2)).toHaveValue('C')
  await expect(block).toHaveClass(/is-selected/)
  await page.keyboard.press('Enter')
  await expect(tasks.first()).toBeFocused()
  await expect(block).not.toHaveClass(/is-selected/)
  // ↑ from the first row: the text above. Enter in the last row: a line below the database.
  await page.keyboard.press('ArrowUp')
  await page.keyboard.type('!')
  await tasks.nth(3).click()
  await page.keyboard.press('Enter')
  await page.keyboard.type('Below.')
  await waitSaved(page)
  await expect
    .poll(() => noteContent(request, note.id))
    .toBe(`Intro!\n\n\`\`\`database\nid: ${database.id}\n\`\`\`\n\nBelow.\n`)
})
