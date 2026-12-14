import { describe, expect, it } from 'vitest'
import { cellMove, gridAction, type CellField, type GridKey } from '../app/utils/grid-keys'

const text = (start: number, length: number, multiline = false, end = start): CellField => ({
  kind: 'text',
  start,
  end,
  length,
  multiline,
})

describe('arrow keys between database cells', () => {
  it('moves up and down from a one-line field wherever its caret is', () => {
    expect(cellMove('ArrowUp', text(2, 5))).toBe('up')
    expect(cellMove('ArrowDown', text(2, 5))).toBe('down')
  })

  it('moves sideways only from the start or end of a text', () => {
    expect(cellMove('ArrowLeft', text(0, 5))).toBe('left')
    expect(cellMove('ArrowLeft', text(2, 5))).toBeNull()
    expect(cellMove('ArrowRight', text(5, 5))).toBe('right')
    expect(cellMove('ArrowRight', text(2, 5))).toBeNull()
    expect(cellMove('ArrowRight', text(0, 0))).toBe('right')
  })

  it('leaves a text of several lines only from its very start (up) or end (down)', () => {
    expect(cellMove('ArrowUp', text(3, 10, true))).toBeNull()
    expect(cellMove('ArrowUp', text(0, 10, true))).toBe('up')
    expect(cellMove('ArrowDown', text(3, 10, true))).toBeNull()
    expect(cellMove('ArrowDown', text(10, 10, true))).toBe('down')
  })

  it('leaves a selection to its field', () => {
    expect(cellMove('ArrowUp', text(0, 5, false, 5))).toBeNull()
    expect(cellMove('ArrowRight', text(0, 5, false, 5))).toBeNull()
  })

  it("keeps ↑ / ↓ for a date's parts, and leaves it sideways from its first or last", () => {
    const day: CellField = { kind: 'segment', first: true, last: false }
    const year: CellField = { kind: 'segment', first: false, last: true }
    expect(cellMove('ArrowUp', day)).toBeNull()
    expect(cellMove('ArrowDown', year)).toBeNull()
    expect(cellMove('ArrowLeft', day)).toBe('left')
    expect(cellMove('ArrowRight', day)).toBeNull()
    expect(cellMove('ArrowRight', year)).toBe('right')
  })

  it('moves every way from other controls, and ignores other keys', () => {
    for (const key of ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight']) {
      expect(cellMove(key, { kind: 'control' })).not.toBeNull()
    }
    expect(cellMove('Enter', { kind: 'control' })).toBeNull()
  })
})

const key = (k: string, modifiers: Partial<GridKey> = {}): GridKey => ({
  key: k,
  metaKey: false,
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
  ...modifiers,
})

describe('the keys of a grid’s cell (tables and databases alike)', () => {
  it('acts on rows with the block keys', () => {
    expect(gridAction(key('Enter', { metaKey: true }), true)).toBe('insertBelow')
    expect(gridAction(key('Enter', { metaKey: true, shiftKey: true }), true)).toBe('insertAbove')
    expect(gridAction(key('ArrowUp', { altKey: true }), true)).toBe('moveUp')
    expect(gridAction(key('ArrowDown', { altKey: true }), true)).toBe('moveDown')
    expect(gridAction(key('ArrowUp', { altKey: true, shiftKey: true }), true)).toBe('duplicateUp')
    expect(gridAction(key('ArrowDown', { altKey: true, shiftKey: true }), true)).toBe(
      'duplicateDown',
    )
    expect(gridAction(key('K', { metaKey: true, shiftKey: true }), true)).toBe('deleteRow')
  })

  it('uses Ctrl for ⌘ off a Mac, and leaves the other modifier alone', () => {
    expect(gridAction(key('Enter', { ctrlKey: true }), false)).toBe('insertBelow')
    expect(gridAction(key('Enter', { ctrlKey: true }), true)).toBeNull()
    expect(gridAction(key('Enter', { metaKey: true }), false)).toBeNull()
  })

  it('moves between cells: Tab, ⇧Tab, Enter; Esc goes back to the grid', () => {
    expect(gridAction(key('Tab'), true)).toBe('nextCell')
    expect(gridAction(key('Tab', { shiftKey: true }), true)).toBe('previousCell')
    expect(gridAction(key('Enter'), true)).toBe('cellBelow')
    expect(gridAction(key('Escape'), true)).toBe('selectGrid')
  })

  it('leaves the cell its own keys', () => {
    expect(gridAction(key('Enter', { shiftKey: true }), true)).toBeNull()
    expect(gridAction(key('Enter', { isComposing: true }), true)).toBeNull()
    expect(gridAction(key('ArrowUp'), true)).toBeNull()
    expect(gridAction(key('k', { metaKey: true }), true)).toBeNull()
    expect(gridAction(key('a'), true)).toBeNull()
  })
})
