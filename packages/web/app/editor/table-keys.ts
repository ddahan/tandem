// A Markdown table's keys, as a database's (utils/grid-keys.ts, SPEC › Interaction patterns ›
// Grids): a row is the table's line, so the block keys act on it (⌘↵ / ⌘⇧↵ insert one, ⌥↑ / ⌥↓
// move it, ⇧⌥↑ / ⇧⌥↓ duplicate it, ⌘⇧K deletes it); Enter goes to the cell below (out of the
// table below its last row), Esc selects the table, and Enter on a selected table goes back to
// its first cell. Before BlockKeys, which acted on the cell's paragraph (⌘↵ wrote a `<br>`).
// Tab is TipTap's (the next cell, a new row after the last); ⇧Tab in the first cell stays.
//
// GFM tables have no merged cells, so rows are handled as plain nodes. Their header row (cells
// of `tableHeader`) is the table's columns: it doesn't move, isn't duplicated or deleted, and no
// row goes above it (as a database's header).
import { Extension } from '@tiptap/core'
import { Fragment, type Node as ProseMirrorNode } from '@tiptap/pm/model'
import {
  NodeSelection,
  Plugin,
  PluginKey,
  Selection,
  TextSelection,
  type EditorState,
  type Transaction,
} from '@tiptap/pm/state'
import { goToNextCell } from '@tiptap/pm/tables'
import { Decoration, DecorationSet } from '@tiptap/pm/view'
import { gridAction, type GridAction } from '../utils/grid-keys'
import { suggestionOpen } from './suggestions'

/** Where the selection is in a table: the table, and the row and column of its cell. */
export interface TablePlace {
  table: ProseMirrorNode
  /** The position before the table. */
  pos: number
  row: number
  column: number
}

export function tablePlace(state: EditorState): TablePlace | null {
  const { $from } = state.selection
  for (let depth = $from.depth; depth > 0; depth--) {
    if ($from.node(depth).type.name !== 'table') continue
    // In a cell (a text cursor), or before one (a cell selection).
    if ($from.depth < depth + 1) return null
    return {
      table: $from.node(depth),
      pos: $from.before(depth),
      row: $from.index(depth),
      column: $from.index(depth + 1),
    }
  }
  return null
}

const isHeader = (row: ProseMirrorNode) => row.firstChild?.type.name === 'tableHeader'

/** The position before row `index` of the table at `pos`. */
function rowPos(table: ProseMirrorNode, pos: number, index: number) {
  let at = pos + 1
  for (let i = 0; i < index; i++) at += table.child(i).nodeSize
  return at
}

/** The position before cell `column` of the row at `at`. */
function cellPos(row: ProseMirrorNode, at: number, column: number) {
  let cell = at + 1
  for (let i = 0; i < Math.min(column, row.childCount - 1); i++) cell += row.child(i).nodeSize
  return cell
}

/** A text cursor at the start (or end) of a cell. */
function inCell(tr: Transaction, cell: number, at: 'start' | 'end' = 'start') {
  const node = tr.doc.nodeAt(cell)
  return at === 'start' || !node
    ? Selection.near(tr.doc.resolve(cell + 1))
    : Selection.near(tr.doc.resolve(cell + node.nodeSize - 1), -1)
}

/** An empty body row with the columns of `template` (their alignment kept). */
function emptyRow(state: EditorState, template: ProseMirrorNode): ProseMirrorNode {
  const { tableRow, tableCell } = state.schema.nodes
  const cells: ProseMirrorNode[] = []
  template.forEach((cell) => cells.push(tableCell!.createAndFill({ align: cell.attrs.align })!))
  return tableRow!.create(null, cells)
}

/**
 * The selection moved by `offset` (the row moved, or a copy put before it). A text selection
 * keeps its place in the row; a cell selection becomes the cursor in its first cell.
 */
function shifted(tr: Transaction, selection: Selection, offset: number): Selection {
  if (selection instanceof TextSelection) {
    return TextSelection.create(tr.doc, selection.anchor + offset, selection.head + offset)
  }
  return Selection.near(tr.doc.resolve(selection.from + offset + 1))
}

/**
 * The transaction for `action` in a table, null when it has nothing to do there (the key is
 * then still the table's: a header row can't move, ⌘⇧K doesn't delete a cell's text).
 */
export function tableAction(state: EditorState, action: GridAction): Transaction | null {
  const place = tablePlace(state)
  if (!place) return null
  const { table, pos, row: index, column } = place
  const row = table.child(index)
  const at = rowPos(table, pos, index)
  const end = at + row.nodeSize
  const header = isHeader(row)
  // The first row that is not the header: no row goes above it.
  const first = isHeader(table.child(0)) ? 1 : 0
  const last = table.childCount - 1
  const tr = state.tr

  switch (action) {
    case 'insertBelow':
    case 'insertAbove': {
      if (action === 'insertAbove' && header) return null
      const into = action === 'insertBelow' ? end : at
      tr.insert(into, emptyRow(state, row))
      return tr.setSelection(inCell(tr, into + 1)).scrollIntoView()
    }
    case 'moveUp': {
      if (header || index - 1 < first) return null
      const previous = table.child(index - 1)
      tr.replaceWith(at - previous.nodeSize, end, Fragment.from([row, previous]))
      return tr.setSelection(shifted(tr, state.selection, -previous.nodeSize)).scrollIntoView()
    }
    case 'moveDown': {
      if (header || index === last) return null
      const next = table.child(index + 1)
      tr.replaceWith(at, end + next.nodeSize, Fragment.from([next, row]))
      return tr.setSelection(shifted(tr, state.selection, next.nodeSize)).scrollIntoView()
    }
    case 'duplicateUp':
    case 'duplicateDown': {
      if (header) return null
      // Down: the copy below, the cursor in it. Up: the copy above takes the cursor's
      // positions (as a duplicated block's).
      const down = action === 'duplicateDown'
      tr.insert(down ? end : at, row.copy(row.content))
      return tr.setSelection(shifted(tr, state.selection, down ? row.nodeSize : 0)).scrollIntoView()
    }
    case 'deleteRow': {
      // The header, or a table's only row: the table would have no columns left.
      if (header || table.childCount === 1) return null
      tr.delete(at, end)
      // The same column of the row that took its place, or of the one above.
      const target = Math.min(index, table.childCount - 2)
      const remaining = tr.doc.nodeAt(pos)!
      const targetAt = rowPos(remaining, pos, target)
      return tr
        .setSelection(inCell(tr, cellPos(remaining.child(target), targetAt, column)))
        .scrollIntoView()
    }
    case 'cellBelow': {
      if (index < last) {
        const below = table.child(index + 1)
        return tr.setSelection(inCell(tr, cellPos(below, end, column))).scrollIntoView()
      }
      return leaveBelow(tr, pos + table.nodeSize)
    }
    case 'selectGrid':
      return tr.setSelection(NodeSelection.create(state.doc, pos))
    case 'previousCell':
    case 'nextCell':
      // Moved by the plugin (TipTap's commands).
      return null
  }
  return null
}

/** Out of a grid below it (`after`: the position after it): the line after it, made if needed. */
export function leaveBelow(tr: Transaction, after: number): Transaction {
  const next = tr.doc.resolve(after).nodeAfter
  if (!next?.isTextblock) tr.insert(after, tr.doc.type.schema.nodes.paragraph!.create())
  return tr.setSelection(TextSelection.create(tr.doc, after + 1)).scrollIntoView()
}

export const TableKeys = Extension.create({
  name: 'tableKeys',
  // Before BlockKeys (1000) and TipTap's table keys.
  priority: 1100,

  addProseMirrorPlugins() {
    return [
      new Plugin({
        key: new PluginKey('tableKeys'),
        props: {
          // The cell being edited, marked as a database's field is (its focus ring).
          decorations(state) {
            const { $from } = state.selection
            if (!(state.selection instanceof TextSelection)) return null
            for (let depth = $from.depth; depth > 0; depth--) {
              const name = $from.node(depth).type.name
              if (name !== 'tableCell' && name !== 'tableHeader') continue
              const at = $from.before(depth)
              return DecorationSet.create(state.doc, [
                Decoration.node(at, at + $from.node(depth).nodeSize, { class: 'is-current-cell' }),
              ])
            }
            return null
          },
          handleKeyDown(view, event) {
            if (!view.editable || suggestionOpen(view.state)) return false
            const action = gridAction(event)
            if (!action) return false
            const { state } = view
            const { selection } = state
            // Enter on a selected table: back into its first cell.
            if (selection instanceof NodeSelection) {
              if (action !== 'cellBelow' || selection.node.type.name !== 'table') return false
              view.dispatch(
                state.tr.setSelection(Selection.near(state.doc.resolve(selection.from + 1))),
              )
              return true
            }
            if (!tablePlace(state)) return false
            // Tab: TipTap's (the next cell, a row added after the last). ⇧Tab: the previous
            // cell; in the first one it stays (it would otherwise leave the editor).
            if (action === 'nextCell') return false
            if (action === 'previousCell') {
              goToNextCell(-1)(state, view.dispatch)
              return true
            }
            const tr = tableAction(state, action)
            if (tr) view.dispatch(tr)
            // In a table, these keys are the table's even when they have nothing to do.
            return true
          },
        },
      }),
    ]
  },
})
