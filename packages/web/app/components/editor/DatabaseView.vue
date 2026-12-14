<script setup lang="ts">
// A database block: its title, its view (filters, sort: saved with the database), and the
// table, edited in place. The data is in SQLite (useDatabase); the note only names it.
import type { DropdownMenuItem } from '@nuxt/ui'
import { NodeViewWrapper, nodeViewProps } from '@tiptap/vue-3'
import {
  COLUMN_TYPES,
  COLUMN_WIDTH,
  viewRows,
  hasChoices,
  withCents,
  type CellValue,
  type ColumnType,
  type DatabaseColumn,
} from '@tandem/shared'
import type { ColumnChange } from '~/composables/useDatabase'
import DatabaseCell from '~/components/editor/DatabaseCell.vue'
import DatabaseChoices from '~/components/editor/DatabaseChoices.vue'
import DatabaseFilters from '~/components/editor/DatabaseFilters.vue'
import { BLOCK_WIDTHS } from '~/utils/block-widths'
import { NodeSelection, Selection, type Transaction } from '@tiptap/pm/state'
import { leaveBelow } from '~/editor/table-keys'
import { focusCellField, isText } from '~/utils/database-cells'
import { cellMove, gridAction, type CellDirection, type CellField } from '~/utils/grid-keys'
import { keysText } from '~/utils/platform-keys'

const props = defineProps(nodeViewProps)

const id = computed(() => String(props.node.attrs.id ?? ''))
const {
  database,
  missing,
  setTitle,
  setColumns,
  setSort,
  setFilters,
  addRow,
  duplicateRow,
  setCell,
  moveRow,
  deleteRow,
} = useDatabase(id)
const toast = useToast()
const table = ref<HTMLTableElement | null>(null)

const readonly = computed(() => !props.editor.isEditable)

// The frame shows the block selected as a whole (keyboard, handle). Working inside it (a date
// part, the calendar button) also selects it for the editor: no frame then, until it is no
// longer selected.
const touched = ref(false)
watch(
  () => props.selected,
  (selected) => {
    if (!selected) touched.value = false
  },
)
// Not merely because the note starts with it (useBlockSelected).
const selected = useBlockSelected(props.editor, () => props.selected)
const framed = computed(() => selected.value && !touched.value)
const rows = computed(() => (database.value ? viewRows(database.value) : []))
// Money columns showing cents: decided on every row, not only those the filters show.
const cents = computed(
  () =>
    new Set(
      (database.value?.columns ?? [])
        .filter((column) => withCents(column, database.value!.rows))
        .map((column) => column.id),
    ),
)

const TYPES: Record<ColumnType, { label: string; icon: string }> = {
  text: { label: 'Text', icon: 'i-lucide-type' },
  number: { label: 'Number', icon: 'i-lucide-hash' },
  money: { label: 'Money (€)', icon: 'i-lucide-euro' },
  date: { label: 'Date', icon: 'i-lucide-calendar' },
  checkbox: { label: 'Checkbox', icon: 'i-lucide-square-check' },
  select: { label: 'Choice', icon: 'i-lucide-circle-chevron-down' },
  multiselect: { label: 'Multiple choices', icon: 'i-lucide-list-checks' },
}

/** The columns as the API takes them, with `change` applied to column `columnId`. */
function columnsWith(
  columnId: string | null,
  change: (column: ColumnChange) => ColumnChange | null,
) {
  const result: ColumnChange[] = []
  for (const column of database.value?.columns ?? []) {
    const changed = column.id === columnId ? change({ ...column }) : { ...column }
    if (changed) result.push(changed)
  }
  return result
}

// --- Title -----------------------------------------------------------------------------------

// While typed in, the title keeps what is typed (the database reloads with every change).
const titleDraft = ref('')
const editingTitle = ref(false)
watch(
  () => database.value?.title,
  (title, old) => {
    if (!editingTitle.value || titleDraft.value === (old ?? '')) titleDraft.value = title ?? ''
  },
  { immediate: true },
)

function saveTitle() {
  editingTitle.value = false
  const title = titleDraft.value.trim()
  if (database.value && title !== database.value.title) void setTitle(title)
}

// --- Columns ---------------------------------------------------------------------------------

const renaming = ref<string | null>(null)
const nameDraft = ref('')
watch(renaming, (columnId) => {
  nameDraft.value = database.value?.columns.find((c) => c.id === columnId)?.name ?? ''
})

async function rename(column: DatabaseColumn) {
  if (renaming.value !== column.id) return
  const name = nameDraft.value.trim()
  renaming.value = null
  if (name && name !== column.name)
    await setColumns(
      columnsWith(column.id, (c) => ({ ...c, name })),
      'Rename a column',
    )
}

/** The name field, once shown: focused, its text selected. */
function focusRename(element: unknown) {
  if (element instanceof HTMLInputElement && document.activeElement !== element) {
    element.focus()
    element.select()
  }
}

function onRenameKey(event: KeyboardEvent) {
  const input = event.target as HTMLInputElement
  if (event.key === 'Enter') input.blur()
  else if (event.key === 'Escape') {
    renaming.value = null
  }
}

async function addColumn() {
  const names = new Set(database.value?.columns.map((c) => c.name.toLowerCase()))
  let name = 'Column'
  for (let n = 2; names.has(name.toLowerCase()); n++) name = `Column ${n}`
  const ok = await setColumns(
    [...columnsWith(null, (c) => c), { name, type: 'text' }],
    'Add a column',
  )
  if (ok) renaming.value = database.value?.columns.at(-1)?.id ?? null
}

function move(column: DatabaseColumn, by: -1 | 1) {
  const columns = columnsWith(null, (c) => c)
  const index = columns.findIndex((c) => c.id === column.id)
  const target = index + by
  if (target < 0 || target >= columns.length) return
  ;[columns[index], columns[target]] = [columns[target]!, columns[index]!]
  void setColumns(columns, 'Move a column')
}

/** Deletes a column and its values, without asking: ⌘Z brings them back. */
async function removeColumn(column: DatabaseColumn) {
  await setColumns(
    columnsWith(column.id, () => null),
    'Delete a column',
  )
}

/** A choice typed in a cell's menu, added at the end of its column's (false: refused). */
async function addChoice(column: DatabaseColumn, name: string) {
  return setColumns(
    columnsWith(column.id, (c) => ({ ...c, options: [...(c.options ?? []), name] })),
    'Add a choice',
  )
}

// Choices of a choice column, in DatabaseChoices.
const choicesOf = ref<DatabaseColumn | null>(null)
function editChoices(column: DatabaseColumn) {
  choicesOf.value = column
}
async function saveChoices(change: Pick<DatabaseColumn, 'options' | 'colors' | 'allowEmpty'>) {
  const column = choicesOf.value
  if (!column) return
  choicesOf.value = null
  await setColumns(
    columnsWith(column.id, (c) => ({ ...c, ...change })),
    'Edit the choices',
  )
}

const filtersOpen = ref(false)
// "Filter" in a column's menu: the condition is added, and the filters open, once the menu has
// closed (opened sooner, the popover closes again as the menu gives the focus back).
let filterOn: DatabaseColumn | null = null
function onMenuClosed(event: Event) {
  if (!filterOn || !database.value) return
  event.preventDefault()
  const column = filterOn
  filterOn = null
  void setFilters([...database.value.filters, defaultFilter(column)])
  filtersOpen.value = true
}

function columnMenu(column: DatabaseColumn): DropdownMenuItem[][] {
  const sort = database.value?.sort
  const first = database.value?.columns[0]?.id === column.id
  const last = database.value?.columns.at(-1)?.id === column.id
  return [
    [
      { label: 'Rename', icon: 'i-lucide-pencil', onSelect: () => (renaming.value = column.id) },
      {
        label: 'Type',
        icon: TYPES[column.type].icon,
        children: COLUMN_TYPES.map((type) => ({
          label: TYPES[type].label,
          icon: TYPES[type].icon,
          type: 'checkbox' as const,
          checked: column.type === type,
          onSelect: () => {
            if (type !== column.type) {
              void setColumns(
                // Between one choice and several, the choices stay.
                columnsWith(column.id, (c) =>
                  hasChoices(c) && hasChoices({ type })
                    ? { ...c, type }
                    : { ...c, type, options: undefined, colors: undefined },
                ),
                'Change a column’s type',
              )
            }
          },
        })),
      },
      ...(hasChoices(column)
        ? [{ label: 'Edit choices…', icon: 'i-lucide-list', onSelect: () => editChoices(column) }]
        : []),
    ],
    [
      {
        label: 'Sort ascending',
        icon: 'i-lucide-arrow-up-narrow-wide',
        type: 'checkbox' as const,
        checked: sort?.column === column.id && sort.direction === 'asc',
        onSelect: () => void setSort({ column: column.id, direction: 'asc' }),
      },
      {
        label: 'Sort descending',
        icon: 'i-lucide-arrow-down-wide-narrow',
        type: 'checkbox' as const,
        checked: sort?.column === column.id && sort.direction === 'desc',
        onSelect: () => void setSort({ column: column.id, direction: 'desc' }),
      },
      {
        label: 'Filter',
        icon: 'i-lucide-list-filter',
        onSelect: () => (filterOn = column),
      },
    ],
    [
      ...(first
        ? []
        : [{ label: 'Move left', icon: 'i-lucide-arrow-left', onSelect: () => move(column, -1) }]),
      ...(last
        ? []
        : [{ label: 'Move right', icon: 'i-lucide-arrow-right', onSelect: () => move(column, 1) }]),
      ...((database.value?.columns.length ?? 0) > 1
        ? [
            {
              label: 'Delete',
              icon: 'i-lucide-trash-2',
              color: 'error' as const,
              onSelect: () => void removeColumn(column),
            },
          ]
        : []),
    ],
  ]
}

// --- Widths ----------------------------------------------------------------------------------

// Columns have a width (a default for their type until resized): the table is as wide as its
// columns (no column filling what is left), scrolling when the page is narrower.
const DEFAULT_WIDTHS: Record<ColumnType, number> = {
  text: 200,
  number: 110,
  money: 130,
  date: 160,
  checkbox: 90,
  select: 160,
  multiselect: 220,
}
/** The first column usually names the row: more room. */
const FIRST_WIDTH = 260
/** The "Add a column" button, after the table. */
const ADD_COLUMN_WIDTH = 32

/** While a column is resized: its width, not saved yet. */
const resizing = ref<{ id: string; width: number } | null>(null)

function widthOf(column: DatabaseColumn) {
  if (resizing.value?.id === column.id) return resizing.value.width
  if (column.width) return column.width
  return database.value?.columns[0]?.id === column.id ? FIRST_WIDTH : DEFAULT_WIDTHS[column.type]
}

const tableWidth = computed(() =>
  (database.value?.columns ?? []).reduce((sum, c) => sum + widthOf(c), 0),
)

/** Drags the edge of a column's heading; the width is saved when it is let go. */
function startResize(event: PointerEvent, column: DatabaseColumn) {
  if (readonly.value || event.button !== 0) return
  event.preventDefault()
  const handle = event.currentTarget as HTMLElement
  handle.setPointerCapture(event.pointerId)
  const startX = event.clientX
  const start = widthOf(column)
  resizing.value = { id: column.id, width: start }
  const onMove = (pointer: PointerEvent) => {
    const width = Math.round(start + pointer.clientX - startX)
    resizing.value = {
      id: column.id,
      width: Math.min(COLUMN_WIDTH.max, Math.max(COLUMN_WIDTH.min, width)),
    }
  }
  const onUp = async () => {
    handle.removeEventListener('pointermove', onMove)
    handle.removeEventListener('pointerup', onUp)
    handle.removeEventListener('pointercancel', onUp)
    const width = resizing.value?.width ?? start
    // Kept until saved: the column doesn't jump back to its old width meanwhile.
    if (width !== start) {
      await setColumns(
        columnsWith(column.id, (c) => ({ ...c, width })),
        'Resize a column',
      )
    }
    resizing.value = null
  }
  handle.addEventListener('pointermove', onMove)
  handle.addEventListener('pointerup', onUp)
  handle.addEventListener('pointercancel', onUp)
}

/** A double-click on the edge: back to the default width. */
function resetWidth(column: DatabaseColumn) {
  if (readonly.value || column.width === undefined) return
  void setColumns(
    columnsWith(column.id, (c) => ({ ...c, width: undefined })),
    'Resize a column',
  )
}

// The note's page goes full width while a table is wider than its text (see notes/[id].vue).
const blockWidths = inject(BLOCK_WIDTHS, null)
const widthKey = Symbol('database')
watch(
  () => (database.value ? tableWidth.value + ADD_COLUMN_WIDTH : 0),
  (width) => blockWidths?.set(widthKey, width),
  { immediate: true },
)
onBeforeUnmount(() => blockWidths?.delete(widthKey))

const sortedBy = computed(() => {
  const sort = database.value?.sort
  const column = sort && database.value?.columns.find((c) => c.id === sort.column)
  return column ? { name: column.name, direction: sort!.direction } : null
})

// --- Rows ------------------------------------------------------------------------------------

/** The position of a row among those shown. */
const shownIndex = (rowId: string) => rows.value.findIndex((row) => row.id === rowId)

/** Puts the cursor in a row's cell (its column's position), once the table shows it. */
async function focusCell(rowId: string, column: number, at: 'start' | 'end' = 'start') {
  await nextTick()
  const row = table.value?.querySelector(`tr[data-row-id="${CSS.escape(rowId)}"]`)
  const cell = row?.children[column]
  if (cell) focusCellField(cell, at)
}

/** The field of a cell an arrow is pressed in (see cellMove). */
function fieldOf(target: HTMLElement, cell: HTMLElement): CellField {
  if (isText(target)) {
    let multiline = false
    if (target instanceof HTMLTextAreaElement) {
      // Taller than one line: a line break, or a text wrapped at the column's width.
      const style = getComputedStyle(target)
      const line = parseFloat(style.lineHeight)
      const padding = parseFloat(style.paddingTop) + parseFloat(style.paddingBottom)
      multiline = target.value.includes('\n') || !(target.scrollHeight <= line + padding + 1)
    }
    return {
      kind: 'text',
      start: target.selectionStart ?? 0,
      end: target.selectionEnd ?? 0,
      length: target.value.length,
      multiline,
    }
  }
  if (target.getAttribute('role') === 'spinbutton') {
    const parts = [...cell.querySelectorAll('[role="spinbutton"]')]
    return { kind: 'segment', first: parts[0] === target, last: parts.at(-1) === target }
  }
  return { kind: 'control' }
}

/** The cell an arrow goes to from row `rowId`'s column `column`, among the rows shown. */
function cellTowards(rowId: string, column: number, direction: CellDirection) {
  const index = shownIndex(rowId)
  const columns = database.value?.columns.length ?? 0
  if (direction === 'left' || direction === 'right') {
    const target = column + (direction === 'left' ? -1 : 1)
    return target >= 0 && target < columns ? { rowId, column: target } : null
  }
  const row = rows.value[index + (direction === 'up' ? -1 : 1)]
  return row ? { rowId: row.id, column } : null
}

/**
 * Puts the note's selection where `select` says, the focus back in the note at once (TipTap's
 * focus command waits a frame: what is typed meanwhile went to the cell left).
 */
function backToNote(select: (tr: Transaction, pos: number) => void) {
  const pos = props.getPos()
  if (typeof pos !== 'number') return
  const { view } = props.editor
  const tr = view.state.tr
  select(tr, pos)
  view.dispatch(tr.scrollIntoView())
  view.focus()
}

/** The database selected as a block in the note (framed), the focus back in the note. */
function selectBlock() {
  touched.value = false
  backToNote((tr, pos) => tr.setSelection(NodeSelection.create(tr.doc, pos)))
}

/**
 * Out of the database into the note, above or below it (as an arrow past a table's first or
 * last row): above, the nearest text (or the database selected, first in the note); below, the
 * line after it, made when there is none (as from a table: leaveBelow).
 */
function leave(direction: 'up' | 'down') {
  backToNote((tr, pos) => {
    // The node's size from the document: through the prop's reactive proxy, an atom's reads 2.
    if (direction === 'down') return void leaveBelow(tr, pos + tr.doc.nodeAt(pos)!.nodeSize)
    const target = Selection.findFrom(tr.doc.resolve(pos), -1, true)
    tr.setSelection(target ?? NodeSelection.create(tr.doc, pos))
    if (!target) touched.value = false
  })
}

/** Adds a row (`add`), then puts the cursor in it: in column `column`. */
async function addAndFocus(add: () => Promise<boolean>, column = 0) {
  const before = new Set(database.value?.rows.map((row) => row.id))
  if (!(await add())) return
  const added = database.value?.rows.find((row) => !before.has(row.id))
  if (added) await focusCell(added.id, column)
}

/** Adds a row right below another, the cursor in its first cell. */
const insertBelow = (rowId: string) => addAndFocus(() => addRow({ after: rowId }))

/**
 * Moves a row one place up or down among the rows shown: before the one above it, after the
 * one below (rows hidden by the filters in between keep their place). The cursor stays in its
 * cell. A sorted table has no order of its own to change.
 */
async function moveRowBy(rowId: string, by: -1 | 1, column: number) {
  const current = database.value
  if (!current) return
  if (current.sort) {
    toast.add({
      title: 'The table is sorted',
      description: 'Stop sorting it to move rows.',
      icon: 'i-lucide-arrow-down-up',
      color: 'neutral',
    })
    return void focusCell(rowId, column)
  }
  const shown = rows.value
  const neighbour = shown[shownIndex(rowId) + by]
  if (!neighbour) return void focusCell(rowId, column)
  const others = current.rows.map((row) => row.id).filter((other) => other !== rowId)
  const after = by === 1 ? neighbour.id : (others[others.indexOf(neighbour.id) - 1] ?? null)
  if (await moveRow(rowId, after)) await focusCell(rowId, column)
}

/** Deletes a row, without asking (⌘Z brings it back); with `column`, the cursor goes on. */
async function removeRow(rowId: string, column?: number) {
  const index = shownIndex(rowId)
  if (!(await deleteRow(rowId)) || column === undefined) return
  const next = rows.value[Math.min(index, rows.value.length - 1)]
  if (next) await focusCell(next.id, column)
  else selectBlock()
}

/** Tab / ⇧Tab: the next or previous cell, row after row; Tab in the last one adds a row. */
function tabTo(rowId: string, column: number, by: -1 | 1) {
  const columns = database.value?.columns.length ?? 0
  const index = shownIndex(rowId) * columns + column + by
  const row = rows.value[Math.floor(index / columns)]
  if (index >= 0 && row) return void focusCell(row.id, index % columns, by === 1 ? 'start' : 'end')
  if (by === 1 && !readonly.value) void insertBelow(rowId)
}

/**
 * A cell's keys, caught before its field sees them (a choice opens its menu on ↑ / ↓, a date's
 * part moves on Tab): arrows from cell to cell once their field has nothing left to do (see
 * cellMove), out of the database past its first or last row; then the grid's keys (see
 * gridAction). The cell left saves its value as it loses the focus, before a row changes
 * (useDatabase runs changes in order).
 */
function onCellKey(event: KeyboardEvent, rowId: string) {
  const target = event.target as HTMLElement
  const cell = target.closest('td')
  if (!cell) return
  const column = [...cell.parentElement!.children].indexOf(cell)
  const plain = !(event.altKey || event.metaKey || event.ctrlKey || event.shiftKey)
  const direction = plain && !event.isComposing ? cellMove(event.key, fieldOf(target, cell)) : null
  const action = direction ? null : gridAction(event)
  // Esc: the cell puts its value back first (DatabaseCell), then onRowKey selects the block.
  if (!direction && (!action || action === 'selectGrid')) return
  // Enter is a text's, a date part's or a checkbox's to end; a menu's (choices, the calendar)
  // opens it.
  if (action === 'cellBelow') {
    const kind = fieldOf(target, cell).kind
    if (kind === 'control' && !(target instanceof HTMLInputElement)) return
  }
  const changes = action !== 'nextCell' && action !== 'previousCell' && action !== 'cellBelow'
  if (direction === null && changes && readonly.value) return
  event.preventDefault()
  event.stopPropagation()
  if (direction) {
    const next = cellTowards(rowId, column, direction)
    // Coming from below or the right, the caret lands at the end: further arrows keep going.
    if (next) {
      void focusCell(
        next.rowId,
        next.column,
        direction === 'up' || direction === 'left' ? 'end' : 'start',
      )
    } else if (direction === 'up' || direction === 'down') leave(direction)
    return
  }
  if (changes) target.blur()
  switch (action) {
    case 'nextCell':
    case 'previousCell':
      return tabTo(rowId, column, action === 'nextCell' ? 1 : -1)
    case 'cellBelow': {
      const below = rows.value[shownIndex(rowId) + 1]
      if (below) void focusCell(below.id, column)
      else leave('down')
      return
    }
    case 'insertBelow':
      return void insertBelow(rowId)
    case 'insertAbove':
      return void addAndFocus(() => addRow({ before: rowId }))
    case 'moveUp':
    case 'moveDown':
      return void moveRowBy(rowId, action === 'moveUp' ? -1 : 1, column)
    case 'duplicateUp':
    case 'duplicateDown':
      return void addAndFocus(
        () => duplicateRow(rowId, action === 'duplicateUp' ? 'above' : 'below'),
        column,
      )
    case 'deleteRow':
      return void removeRow(rowId, column)
  }
}

/** Esc in a cell, once the cell has put its value back: the database selected as a block. */
function onRowKey(event: KeyboardEvent) {
  if (!event.defaultPrevented && gridAction(event) === 'selectGrid') selectBlock()
}

const hidden = computed(() => (database.value?.rows.length ?? 0) - rows.value.length)
</script>

<template>
  <NodeViewWrapper
    class="database-block my-4"
    :class="framed && 'is-selected'"
    :data-database-id="id"
    contenteditable="false"
    @pointerdown="touched = true"
    @focusin="touched = true"
    data-testid="database"
  >
    <div
      v-if="missing"
      class="flex items-center gap-2 rounded-md border border-dashed border-default px-3 py-2 text-sm text-muted"
    >
      <UIcon name="i-lucide-database" class="size-4" />
      This database doesn't exist anymore.
    </div>
    <!-- Not loaded yet (shown for the first time): its room kept, a placeholder if it takes long. -->
    <div v-else-if="!database" class="database-placeholder space-y-2" aria-hidden="true">
      <USkeleton class="h-5 w-40" />
      <USkeleton class="h-28 w-full" />
    </div>
    <template v-else>
      <div class="mb-1.5 flex items-center gap-2">
        <UIcon name="i-lucide-database" class="size-4 shrink-0 text-dimmed" />
        <input
          :value="titleDraft"
          placeholder="Untitled database"
          aria-label="Database title"
          class="min-w-0 flex-1 bg-transparent font-semibold text-highlighted outline-none placeholder:text-dimmed"
          :readonly="readonly"
          @focus="editingTitle = true"
          @input="titleDraft = ($event.target as HTMLInputElement).value"
          @blur="saveTitle"
          @keydown.enter="($event.target as HTMLInputElement).blur()"
        />
        <UButton
          v-if="sortedBy"
          :icon="
            sortedBy.direction === 'asc'
              ? 'i-lucide-arrow-up-narrow-wide'
              : 'i-lucide-arrow-down-wide-narrow'
          "
          :label="sortedBy.name"
          trailing-icon="i-lucide-x"
          size="xs"
          color="primary"
          variant="soft"
          :aria-label="`Sorted by ${sortedBy.name}: stop sorting`"
          :disabled="readonly"
          @click="setSort(null)"
        />
        <DatabaseFilters
          v-model:open="filtersOpen"
          :columns="database.columns"
          :filters="database.filters"
          :readonly="readonly"
          @update="setFilters"
        />
      </div>

      <!-- The rows' buttons are on their start side: in the page's margin from sm up, room is
           kept for them below. -->
      <div class="database-scroll overflow-x-auto ps-11 sm:-ms-11">
        <div class="flex w-max items-start">
          <div class="grid-frame">
            <table
              ref="table"
              class="database-table grid-table"
              :style="{ width: `${tableWidth}px` }"
            >
              <colgroup>
                <col
                  v-for="column in database.columns"
                  :key="column.id"
                  :style="{ width: `${widthOf(column)}px` }"
                />
              </colgroup>
              <thead>
                <tr>
                  <th v-for="column in database.columns" :key="column.id" scope="col">
                    <input
                      v-if="renaming === column.id"
                      :ref="focusRename"
                      :value="nameDraft"
                      class="database-input font-medium"
                      aria-label="Column name"
                      @input="nameDraft = ($event.target as HTMLInputElement).value"
                      @blur="rename(column)"
                      @keydown="onRenameKey"
                    />
                    <UDropdownMenu
                      v-else
                      :items="columnMenu(column)"
                      :disabled="readonly"
                      :content="{ align: 'start', onCloseAutoFocus: onMenuClosed }"
                    >
                      <button type="button" class="database-heading">
                        <UIcon
                          :name="TYPES[column.type].icon"
                          class="size-3.5 shrink-0 text-dimmed"
                        />
                        <span class="truncate">{{ column.name }}</span>
                        <UIcon
                          v-if="database.sort?.column === column.id"
                          :name="
                            database.sort.direction === 'asc'
                              ? 'i-lucide-arrow-up'
                              : 'i-lucide-arrow-down'
                          "
                          class="size-3.5 shrink-0 text-primary"
                        />
                      </button>
                    </UDropdownMenu>
                    <div
                      v-if="!readonly"
                      class="database-resize"
                      :class="resizing?.id === column.id && 'is-resizing'"
                      role="separator"
                      aria-orientation="vertical"
                      :aria-label="`Resize ${column.name}`"
                      title="Drag to resize, double-click for the default width"
                      @pointerdown="startResize($event, column)"
                      @dblclick="resetWidth(column)"
                    />
                  </th>
                </tr>
              </thead>
              <tbody>
                <tr
                  v-for="row in rows"
                  :key="row.id"
                  :data-row-id="row.id"
                  data-testid="database-row"
                  @keydown.capture="onCellKey($event, row.id)"
                  @keydown="onRowKey"
                >
                  <td v-for="(column, index) in database.columns" :key="column.id">
                    <DatabaseCell
                      :column="column"
                      :value="row.cells[column.id]"
                      :cents="cents.has(column.id)"
                      :readonly="readonly"
                      :save="(value: CellValue) => setCell(row.id, column.id, value)"
                      :add-choice="readonly ? undefined : (name: string) => addChoice(column, name)"
                    />
                    <!-- After the cell's field: the first thing to focus in the cell is the field. -->
                    <div v-if="index === 0 && !readonly" class="database-row-actions">
                      <UButton
                        icon="i-lucide-plus"
                        size="xs"
                        color="neutral"
                        variant="ghost"
                        class="p-0.5"
                        tabindex="-1"
                        aria-label="Insert a row below"
                        :title="`Insert a row below (${keysText('⌘↵')})`"
                        @click="insertBelow(row.id)"
                      />
                      <UButton
                        icon="i-lucide-x"
                        size="xs"
                        color="neutral"
                        variant="ghost"
                        class="p-0.5"
                        tabindex="-1"
                        aria-label="Delete the row"
                        :title="`Delete the row (${keysText('⌘⇧K')})`"
                        @click="removeRow(row.id)"
                      />
                    </div>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
          <UButton
            v-if="!readonly"
            icon="i-lucide-plus"
            size="xs"
            color="neutral"
            variant="ghost"
            class="ms-1 mt-1"
            aria-label="Add a column"
            @click="addColumn"
          />
        </div>
      </div>
      <div class="mt-1 flex items-center gap-2 text-xs text-dimmed">
        <UButton
          v-if="!readonly"
          icon="i-lucide-plus"
          label="New row"
          size="xs"
          color="neutral"
          variant="ghost"
          @click="addRow()"
        />
        <span v-if="hidden" class="ms-auto">{{ hidden }} hidden by the filters</span>
      </div>

      <DatabaseChoices :column="choicesOf" @close="choicesOf = null" @save="saveChoices" />
    </template>
  </NodeViewWrapper>
</template>
