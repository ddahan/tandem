// @vitest-environment happy-dom
// A Markdown table's keys (editor/table-keys.ts), as a database's: rows inserted, moved,
// duplicated and deleted with the block keys, Enter to the cell below, Esc to the table.
import { Editor } from '@tiptap/core'
import { Markdown } from '@tiptap/markdown'
import { StarterKit } from '@tiptap/starter-kit'
import { NodeSelection } from '@tiptap/pm/state'
import { afterEach, describe, expect, it } from 'vitest'
import { createExtensions, markdownOptions, starterKitOptions } from '../app/editor/extensions'
import { findOccurrences } from '../app/editor/occurrences'
import { normalizeMarkdown } from '../app/utils/markdown-paths'
import { isMac } from '../app/utils/platform-keys'

let editor: Editor | null = null
afterEach(() => editor?.destroy())

const TABLE = '| Team | Seats |\n| --- | --- |\n| Design | 4 |\n| Sales | 12 |'

function setup(markdown = `Intro\n\n${TABLE}\n\nAfter`) {
  editor = new Editor({
    extensions: [
      StarterKit.configure(starterKitOptions),
      Markdown.configure(markdownOptions()),
      ...createExtensions(),
    ],
    content: markdown,
    contentType: 'markdown',
  })
  return editor
}

function cursorAt(e: Editor, text: string, offset = 0) {
  const [range] = findOccurrences(e.state.doc, text)
  if (!range) throw new Error(`"${text}" not found`)
  e.commands.setTextSelection(range.from + offset)
}

const mod = (): KeyboardEventInit => (isMac() ? { metaKey: true } : { ctrlKey: true })

function press(e: Editor, key: string, modifiers: KeyboardEventInit = {}) {
  const event = new KeyboardEvent('keydown', { key, ...modifiers })
  return e.view.someProp('handleKeyDown', (f) => f(e.view, event)) ?? false
}

function typeText(e: Editor, text: string) {
  e.view.dispatch(e.state.tr.insertText(text))
}

const markdown = (e: Editor) => normalizeMarkdown(e.getMarkdown()).trim()
/** The text of the cursor's block. */
const here = (e: Editor) => e.state.selection.$from.parent.textContent
/** The table's rows, as their cells' texts. */
function rows(e: Editor): string[][] {
  const result: string[][] = []
  e.state.doc.descendants((node) => {
    if (node.type.name === 'tableRow') {
      const cells: string[] = []
      node.forEach((cell) => cells.push(cell.textContent))
      result.push(cells)
      return false
    }
    return true
  })
  return result
}

describe('row keys in a table', () => {
  it('⌘↵ inserts a row below, the cursor in its first cell (not a line in the cell)', () => {
    const e = setup()
    cursorAt(e, 'Design', 6)
    expect(press(e, 'Enter', mod())).toBe(true)
    typeText(e, 'New')
    expect(rows(e)).toEqual([
      ['Team', 'Seats'],
      ['Design', '4'],
      ['New', ''],
      ['Sales', '12'],
    ])
    expect(markdown(e)).not.toContain('<br>')
  })

  it('⌘⇧↵ inserts a row above; never above the header', () => {
    const e = setup()
    cursorAt(e, 'Sales')
    press(e, 'Enter', { ...mod(), shiftKey: true })
    typeText(e, 'New')
    expect(rows(e).map((row) => row[0])).toEqual(['Team', 'Design', 'New', 'Sales'])
    cursorAt(e, 'Team')
    expect(press(e, 'Enter', { ...mod(), shiftKey: true })).toBe(true)
    expect(rows(e)).toHaveLength(4)
  })

  it('⌥↑ / ⌥↓ move the row, the cursor staying in its cell; the header stays first', () => {
    const e = setup()
    cursorAt(e, 'Sales', 2)
    press(e, 'ArrowUp', { altKey: true })
    expect(rows(e).map((row) => row[0])).toEqual(['Team', 'Sales', 'Design'])
    expect(here(e)).toBe('Sales')
    expect(e.state.selection.$from.parentOffset).toBe(2)
    // Not above the header, and the header doesn't move.
    expect(press(e, 'ArrowUp', { altKey: true })).toBe(true)
    expect(rows(e).map((row) => row[0])).toEqual(['Team', 'Sales', 'Design'])
    cursorAt(e, 'Team')
    press(e, 'ArrowDown', { altKey: true })
    expect(rows(e).map((row) => row[0])).toEqual(['Team', 'Sales', 'Design'])
    cursorAt(e, 'Sales')
    press(e, 'ArrowDown', { altKey: true })
    expect(markdown(e)).toContain('| Design | 4     |\n| Sales  | 12    |')
  })

  it('⇧⌥↓ / ⇧⌥↑ duplicate the row, the cursor in the copy', () => {
    const e = setup()
    cursorAt(e, 'Design')
    press(e, 'ArrowDown', { altKey: true, shiftKey: true })
    expect(rows(e).map((row) => row[0])).toEqual(['Team', 'Design', 'Design', 'Sales'])
    typeText(e, 'Copy ')
    expect(rows(e).map((row) => row[0])).toEqual(['Team', 'Design', 'Copy Design', 'Sales'])
    cursorAt(e, 'Sales')
    press(e, 'ArrowUp', { altKey: true, shiftKey: true })
    typeText(e, 'Copy ')
    expect(rows(e).map((row) => row[0])).toEqual([
      'Team',
      'Design',
      'Copy Design',
      'Copy Sales',
      'Sales',
    ])
  })

  it('⌘⇧K deletes the row (not the cell’s text), the cursor in the same column', () => {
    const e = setup()
    cursorAt(e, '4')
    press(e, 'k', { ...mod(), shiftKey: true })
    expect(rows(e)).toEqual([
      ['Team', 'Seats'],
      ['Sales', '12'],
    ])
    expect(here(e)).toBe('12')
    // The header stays.
    cursorAt(e, 'Team')
    expect(press(e, 'k', { ...mod(), shiftKey: true })).toBe(true)
    expect(rows(e)).toHaveLength(2)
  })

  it('a table left with its header only is still a table', () => {
    const e = setup(TABLE)
    cursorAt(e, 'Design')
    press(e, 'k', { ...mod(), shiftKey: true })
    press(e, 'k', { ...mod(), shiftKey: true })
    expect(rows(e)).toEqual([['Team', 'Seats']])
    expect(markdown(e)).toBe('| Team | Seats |\n| ---- | ----- |')
  })
})

describe('Enter and Esc in a table', () => {
  it('Enter goes to the cell below; below the last row, to the line after the table', () => {
    const e = setup()
    cursorAt(e, 'Seats')
    press(e, 'Enter')
    expect(here(e)).toBe('4')
    press(e, 'Enter')
    expect(here(e)).toBe('12')
    press(e, 'Enter')
    expect(here(e)).toBe('After')
    expect(rows(e)).toHaveLength(3)
  })

  it('Enter below a final table makes a line to type in', () => {
    const e = setup(`Intro\n\n${TABLE}`)
    cursorAt(e, 'Sales')
    press(e, 'Enter')
    typeText(e, 'Below')
    expect(markdown(e).endsWith('\n\nBelow')).toBe(true)
  })

  it('Shift+Enter is a line in the cell', () => {
    const e = setup()
    cursorAt(e, 'Design', 6)
    press(e, 'Enter', { shiftKey: true })
    typeText(e, 'Team')
    expect(rows(e)).toHaveLength(3)
    expect(markdown(e)).toContain('| Design<br>Team |')
  })

  it('Esc selects the table; Enter goes back to its first cell; ⌫ then removes it', () => {
    const e = setup()
    cursorAt(e, 'Sales')
    press(e, 'Escape')
    const { selection } = e.state
    expect(selection instanceof NodeSelection && selection.node.type.name).toBe('table')
    press(e, 'Enter')
    expect(here(e)).toBe('Team')
    press(e, 'Escape')
    e.commands.deleteSelection()
    expect(markdown(e)).toBe('Intro\n\nAfter')
  })

  it('⇧Tab in the first cell stays in it', () => {
    const e = setup()
    cursorAt(e, 'Team')
    expect(press(e, 'Tab', { shiftKey: true })).toBe(true)
    expect(here(e)).toBe('Team')
    cursorAt(e, 'Seats')
    press(e, 'Tab', { shiftKey: true })
    expect(here(e)).toBe('Team')
  })
})
