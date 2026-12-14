// The keys of grids (Markdown tables and databases: SPEC › Interaction patterns › Grids), decided
// once for both: what a key does in a cell (`gridAction`), and when an arrow leaves a cell's
// field for the next cell (`cellMove`). Tables run them in the editor (editor/table-keys.ts),
// databases in their view (DatabaseView.vue).
import { isMac } from './platform-keys'

/** What a key does in a grid's cell. A row is the grid's line: the block keys act on it. */
export type GridAction =
  /** ⌘↵ / ⌘⇧↵: a new row below or above, the cursor in its first cell. */
  | 'insertBelow'
  | 'insertAbove'
  /** ⌥↑ / ⌥↓: the row moves, the cursor staying in its cell. */
  | 'moveUp'
  | 'moveDown'
  /** ⇧⌥↑ / ⇧⌥↓: a copy of the row above or below, the cursor in it. */
  | 'duplicateUp'
  | 'duplicateDown'
  /** ⌘⇧K: the row goes. */
  | 'deleteRow'
  /** Tab / ⇧Tab: the next or previous cell (Tab in the last one adds a row). */
  | 'nextCell'
  | 'previousCell'
  /** ↵: done with the cell: the cell below, or out of the grid below its last row. */
  | 'cellBelow'
  /** Esc: back to the grid, selected as a block. */
  | 'selectGrid'

export interface GridKey {
  key: string
  metaKey: boolean
  ctrlKey: boolean
  altKey: boolean
  shiftKey: boolean
  isComposing?: boolean
}

/** The grid action of a key in a cell, or null: the key is the cell's (or the note's). */
export function gridAction(event: GridKey, mac = isMac()): GridAction | null {
  // An input method composing: its keys (Enter picks a word) are its own.
  if (event.isComposing) return null
  const { key, altKey: alt, shiftKey: shift } = event
  // ⌘ on a Mac, Ctrl elsewhere; the other one is no modifier of ours.
  const mod = mac ? event.metaKey : event.ctrlKey
  const other = mac ? event.ctrlKey : event.metaKey
  if (other) return null
  if (key === 'Enter') {
    if (alt) return null
    if (mod) return shift ? 'insertAbove' : 'insertBelow'
    // Shift+Enter is a new line in the cell.
    return shift ? null : 'cellBelow'
  }
  if (key === 'ArrowUp' || key === 'ArrowDown') {
    if (!alt || mod) return null
    const up = key === 'ArrowUp'
    if (shift) return up ? 'duplicateUp' : 'duplicateDown'
    return up ? 'moveUp' : 'moveDown'
  }
  if (key.toLowerCase() === 'k') return mod && shift && !alt ? 'deleteRow' : null
  if (key === 'Tab') return mod || alt ? null : shift ? 'previousCell' : 'nextCell'
  if (key === 'Escape') return mod || alt || shift ? null : 'selectGrid'
  return null
}

// Arrow keys between a database's cells, as in a spreadsheet. Cells are always fields, so an
// arrow first does what it does in its field (the caret in a text, a date's parts) and only
// moves to the next cell once the field has nothing left to do in that direction. (A table's
// cells are the editor's text: prosemirror-tables moves between them by the same rule.)

export type CellDirection = 'up' | 'down' | 'left' | 'right'

/** The field an arrow is pressed in, as far as moving out of it is concerned. */
export type CellField =
  /** A text or a number: where its caret is, and whether it shows more than one line. */
  | { kind: 'text'; start: number; end: number; length: number; multiline: boolean }
  /** A part of a date (day, month, year): ↑ / ↓ change it, ← / → go to the next part. */
  | { kind: 'segment'; first: boolean; last: boolean }
  /** Anything else (checkbox, choice, a date's calendar button): arrows only move. */
  | { kind: 'control' }

const DIRECTIONS: Record<string, CellDirection> = {
  ArrowUp: 'up',
  ArrowDown: 'down',
  ArrowLeft: 'left',
  ArrowRight: 'right',
}

/** The direction to move to another cell, or null: the key is the field's. */
export function cellMove(key: string, field: CellField): CellDirection | null {
  const direction = DIRECTIONS[key]
  if (!direction) return null
  if (field.kind === 'control') return direction
  if (field.kind === 'segment') {
    if (direction === 'left') return field.first ? direction : null
    if (direction === 'right') return field.last ? direction : null
    return null
  }
  // A selection is the field's (an arrow collapses it).
  if (field.start !== field.end) return null
  const atStart = field.start === 0
  const atEnd = field.end === field.length
  if (direction === 'left') return atStart ? direction : null
  if (direction === 'right') return atEnd ? direction : null
  // One line: nowhere to go up or down in it. Several: only from their very start or end.
  if (!field.multiline) return direction
  return (direction === 'up' ? atStart : atEnd) ? direction : null
}
