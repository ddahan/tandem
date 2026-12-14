// Focusing a database's cell (DatabaseView, and the editor's keys entering a database: its
// cells are fields, out of the editor's text): at the start of its field, or at its end (a
// text's caret, a date's last part).

function isText(element: unknown): element is HTMLInputElement | HTMLTextAreaElement {
  return (
    element instanceof HTMLTextAreaElement ||
    (element instanceof HTMLInputElement && element.type === 'text')
  )
}

/** Puts the cursor in a cell's field; false when the cell has none. */
export function focusCellField(cell: Element, at: 'start' | 'end' = 'start'): boolean {
  // A date's part (day or year), not its calendar button.
  const parts = cell.querySelectorAll<HTMLElement>('[role="spinbutton"]')
  const field =
    (at === 'end' ? parts[parts.length - 1] : parts[0]) ??
    cell.querySelector<HTMLElement>('textarea, input, button')
  if (!field) return false
  field.focus()
  if (isText(field)) {
    const caret = at === 'end' ? field.value.length : 0
    field.setSelectionRange(caret, caret)
  }
  return true
}

/** Enters a database block (its element): the first cell of its first or last row. */
export function enterDatabase(block: Element | null, row: 'first' | 'last'): boolean {
  const rows = block?.querySelectorAll('tbody tr')
  const target = rows?.[row === 'first' ? 0 : rows.length - 1]
  return Boolean(target?.firstElementChild && focusCellField(target.firstElementChild))
}

export { isText }
