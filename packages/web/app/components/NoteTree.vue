<script setup lang="ts">
// The sidebar tree of pages (a page without content but with child pages shows as a folder),
// with drag and drop (before, after or inside a node), several selected with ⌘- and ⇧-click
// (utils/tree-selection.ts), inline renaming, cut, copy and paste as in Finder (usePasteboard)
// and a menu on each row (its ⋯ button, or a right-click). It can be focused on one folder, showing only what is inside (a breadcrumb above
// leads back up), and closes the folders it opened itself (utils/tree-view.ts). Its rows are
// NoteTreeRow.
import type { DropdownMenuItem } from '@nuxt/ui'
import { useLocalStorage } from '@vueuse/core'
import type { TreeNode } from '@tandem/shared'
import { DELETE_FOREVER, DELETE_MANY_FOREVER, type TreeItem } from '~/composables/useTree'
import { TREE_ROW, type DropZone } from '~/utils/tree-row'
import { actedOn, clickRow, emptySelection, shownIds } from '~/utils/tree-selection'
import { focusedItems, reveal, setByHand } from '~/utils/tree-view'
import { BOOKMARK_DRAG_TYPE, BOOKMARK_FROM_TYPE } from '~/editor/bookmark'
import { NODES_DRAG_TYPE } from '~/composables/useFavorites'
import { FILES_DRAG_TYPE } from '~/composables/usePasteboard'
import { NODE_ICONS } from '~/composables/useTree'

const tree = useTree()
const bookmarks = useBookmarks()
const route = useRoute()
const showError = useApiErrorToast()
const { settings } = useSettings()
const confirm = useConfirm()
const toast = useToast()
const favorites = useFavorites()
const pasteboard = usePasteboard()
// ⌘N in the installed app, ⌥⌘N in a browser tab (where ⌘N is the browser's).
const appWindow = useAppWindow()
const newPageKeys = computed(() => (appWindow.value ? ['meta', 'n'] : ['meta', 'alt', 'n']))

const expanded = useLocalStorage<string[]>('tandem-tree-expanded', [])
// The folders of `expanded` the tree opened itself (to show the page open): see utils/tree-view.
const revealed = useLocalStorage<string[]>('tandem-tree-revealed', [])
// The Pages section folds, as Favorites and Unsorted (remembered); making a page unfolds it.
const sectionOpen = useLocalStorage('tandem-pages-open', true)
const currentId = computed(() => (route.name === 'notes-id' ? String(route.params.id) : null))
/** The tree's area: while the focus is in it, the folders it opened stay open. */
const treeArea = useTemplateRef<HTMLElement>('treeArea')

function setExpansion(next: { expanded: string[]; revealed: string[] }) {
  if (next.expanded !== expanded.value) expanded.value = next.expanded
  if (next.revealed !== revealed.value) revealed.value = next.revealed
}

// Keep the current note visible: expand its ancestors, and close those opened for the one before
// when another page opens (not when the tree changes, nor on load: folders opened by hand since
// then would close).
watch(
  [currentId, () => tree.nodes.value.length],
  ([id], [before]) => {
    if (!currentId.value) return
    const path = pathTo(currentId.value)
    const tidy =
      before !== undefined && id !== before && !treeArea.value?.contains(document.activeElement)
    const state = { expanded: expanded.value, revealed: revealed.value }
    setExpansion(reveal(state, path, tidy, settings.value.treeOneOpen))
  },
  { immediate: true },
)

/**
 * Folders opened or closed by hand (UTree's arrows and keys, the chevron, a drop inside). With one
 * folder open at a time (Settings › General), opening one closes the others but those it is in.
 */
function expandByHand(next: string[]) {
  const state = { expanded: expanded.value, revealed: revealed.value }
  setExpansion(setByHand(state, next, settings.value.treeOneOpen, pathTo))
}
function pathTo(id: string) {
  return tree
    .ancestors(id)
    .slice(0, -1)
    .map((n) => n.id)
}
function openByHand(id: string) {
  if (!expanded.value.includes(id)) expandByHand([...expanded.value, id])
}

/** Whether a folder shows open (for "Collapse all"). */
const anyExpanded = computed(() =>
  expanded.value.some((id) => tree.childrenOf.value.get(id)?.length),
)
function collapseAll() {
  setExpansion({ expanded: [], revealed: [] })
}

// --- Focus on a folder -------------------------------------------------------------------------

// The tree can show only what is inside one folder (or page with pages): its breadcrumb above
// leads back up. Remembered, as the folders open; dropped once that folder is gone.
const focusId = useLocalStorage<string | null>('tandem-tree-focus', null, {
  serializer: { read: (v) => v || null, write: (v) => v ?? '' },
})
const shownItems = computed(() => focusedItems(tree.items.value, focusId.value) ?? tree.items.value)
watch(
  () => tree.loaded.value && !!focusId.value && !tree.byId.value.has(focusId.value),
  (gone) => gone && (focusId.value = null),
  { immediate: true },
)
/** The folder focused on and those above it, top first. */
const focusPath = computed(() => (focusId.value ? tree.ancestors(focusId.value) : []))
const focusNode = computed(() => focusPath.value.at(-1))

/** Shows only what is inside `id` (null: all the pages), the focus on `row` or the first row. */
async function focusOn(id: string | null, row?: string) {
  focusId.value = id
  sectionOpen.value = true
  clearSelection()
  await nextTick()
  const rows = treeArea.value?.querySelectorAll<HTMLElement>('[data-node-id]')
  const target = row ? treeArea.value?.querySelector<HTMLElement>(`[data-node-id="${row}"]`) : null
  ;(target ?? rows?.[0])?.focus()
}

/** One level up: the folder above, its row focused (the one left). */
function focusUp() {
  const node = focusNode.value
  if (node) void focusOn(node.parentId, node.id)
}

/** A row that can be focused on: it holds pages (a folder, or a page with pages). */
function canFocus(item: TreeItem) {
  return !!item.children?.length || tree.kindOf(item.node) === 'folder'
}

// Every row opens its page (a folder too: writing in it makes it a note) in the preview tab, as
// VS Code's explorer: a double click opens it in a tab of its own (useTabs). The arrow expands.
const tabs = useTabs()
function open(item: TreeItem) {
  void tabs.preview(`/notes/${item.id}`)
}
function openForGood(item: TreeItem) {
  void tabs.open(`/notes/${item.id}`)
}

// --- Selecting several ------------------------------------------------------------------------

const selection = ref(emptySelection())

/** A click on a row: ⌘ or ⇧ selects (and opens nothing), a plain click opens it. */
function onRowClick(event: MouseEvent, item: TreeItem) {
  const shown = shownIds(shownItems.value, expanded.value)
  const result = clickRow(selection.value, event, item.id, shown, currentId.value)
  selection.value = result.selection
  if (!result.selecting) open(item)
}

/** The tree's own choosing (a click, ↵ or space): opens the row, unless ⌘ or ⇧ selects it. */
function onSelect(event: Event, item: TreeItem) {
  event.preventDefault()
  const original = (event as CustomEvent<{ originalEvent?: MouseEvent }>).detail?.originalEvent
  if (!original?.metaKey && !original?.ctrlKey && !original?.shiftKey) open(item)
}

function clearSelection() {
  selection.value = emptySelection()
}

/** What an action on `item` acts on: the selection when it's in it, otherwise itself. */
function actedOnFrom(item: TreeItem) {
  return actedOn(selection.value, item.id, tree.isWithin)
}

function toggle(id: string) {
  expandByHand(
    expanded.value.includes(id) ? expanded.value.filter((x) => x !== id) : [...expanded.value, id],
  )
}

// --- Renaming ------------------------------------------------------------------------------

const renamingId = ref<string | null>(null)
const renameValue = ref('')

function startRename(item: TreeItem) {
  renamingId.value = item.id
  renameValue.value = item.label
}

async function commitRename() {
  const id = renamingId.value
  renamingId.value = null
  const title = renameValue.value.trim()
  if (id && title && title !== tree.byId.value.get(id)?.title) await tree.rename(id, title)
}

// --- Deleting and keyboard ---------------------------------------------------------------------

/** The node whose icon is being changed (picker dialog). */
const iconFor = ref<TreeItem | null>(null)

// To the trash at once (Undo in the toast); with the trash off, deleted for good once confirmed,
// unless there's nothing to lose (a page just made, an empty folder: `isBlank`).
async function trash(item: TreeItem) {
  const ids = actedOnFrom(item)
  if (ids.length > 1) return trashMany(ids)
  // Its tab, and those of its pages, close by themselves (default.vue): the one used before shows.
  if (settings.value.trash) await tree.moveToTrash(item.id)
  else if (
    (await tree.isBlank(item.id)) ||
    (await confirm({
      title: `Delete “${item.node.title}” forever?`,
      description: DELETE_FOREVER,
      confirmLabel: 'Delete forever',
      confirmColor: 'error',
      icon: 'i-lucide-trash-2',
    }))
  )
    await tree.deleteForever(item.id)
}

/** A selection to the trash, or deleted for good with the trash off (asked once, if anything). */
async function trashMany(ids: string[]) {
  selection.value = emptySelection()
  if (settings.value.trash) {
    await tree.moveManyToTrash(ids)
    return
  }
  const blank = (await Promise.all(ids.map((id) => tree.isBlank(id)))).every(Boolean)
  const asked =
    blank ||
    (await confirm({
      title: `Delete ${ids.length} pages forever?`,
      description: DELETE_MANY_FOREVER,
      confirmLabel: 'Delete forever',
      confirmColor: 'error',
      icon: 'i-lucide-trash-2',
    }))
  if (asked) for (const id of ids) await tree.deleteForever(id)
}

/** Moves a node up or down among its siblings, and keeps the focus on it. */
async function moveSibling(item: TreeItem, step: -1 | 1) {
  const siblings = tree.childrenOf.value.get(item.node.parentId) ?? []
  const index = siblings.findIndex((n) => n.id === item.id) + step
  if (index < 0 || index >= siblings.length) return
  await tree.move(item.id, item.node.parentId, index)
  await nextTick()
  document.querySelector<HTMLElement>(`[data-node-id="${item.id}"]`)?.focus()
}

/**
 * Keys on a focused row (arrows, → ← are the tree's own: Finder's, open or close, or to the first
 * page inside or the one above): ↵ opens the page in a tab of its own (a double click), ⌘⌫ (or
 * Delete) to the trash, F2 to rename, ⌘X ⌘C ⌘V to cut, copy and paste, ⌘D to duplicate, ⌥↑/⌥↓
 * to reorder, ⌥→ focuses the tree on the row's folder and ⌥← goes up a level. Listed on the
 * Shortcuts page and in the row's menu.
 */
function onRowKeydown(event: KeyboardEvent, item: TreeItem) {
  if (renamingId.value) return
  const handle = (action: () => unknown) => {
    event.preventDefault()
    // Before the tree's own arrow handling (which would move the focus).
    event.stopImmediatePropagation()
    void action()
  }
  const plain = !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey
  if (event.key === 'Enter' && plain) {
    handle(() => openForGood(item))
  } else if (
    (event.key === 'Backspace' && (event.metaKey || event.ctrlKey)) ||
    event.key === 'Delete'
  ) {
    handle(() => trash(item))
  } else if (event.key === 'F2') {
    handle(() => startRename(item))
  } else if (commandOnly(event) && ['c', 'x', 'v', 'd'].includes(event.key.toLowerCase())) {
    const key = event.key.toLowerCase()
    if (key === 'c' || key === 'x') handle(() => putOnPasteboard(item, key === 'x'))
    else if (key === 'v') handle(() => paste(item))
    else handle(() => duplicate(item))
  } else if (event.altKey && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
    handle(() => moveSibling(item, event.key === 'ArrowUp' ? -1 : 1))
  } else if (event.altKey && event.key === 'ArrowRight' && canFocus(item)) {
    handle(() => focusOn(item.id))
  } else if (event.altKey && event.key === 'ArrowLeft' && focusId.value) {
    handle(focusUp)
  }
}

/** ⌘ (Ctrl elsewhere) alone, no other modifier. */
function commandOnly(event: KeyboardEvent) {
  return (event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey
}

// --- Cut, copy and paste (usePasteboard) ------------------------------------------------------

/** Cut or copied: the row, or the selection it's in. Nothing moves until the paste. */
function putOnPasteboard(item: TreeItem, cut: boolean) {
  const ids = actedOnFrom(item)
  pasteboard.setPages(ids, cut)
  toast.add({
    title: `${ids.length > 1 ? `${ids.length} pages` : `“${item.label}”`} ${cut ? 'cut' : 'copied'}`,
    description: cut ? 'Paste (⌘V) where they go to move them.' : undefined,
    icon: cut ? 'i-lucide-scissors' : 'i-lucide-copy',
    duration: 2000,
  })
}

/** Pages on the pasteboard, still in the tree. */
const pastable = computed(() => {
  const content = pasteboard.content.value
  return content?.kind === 'pages' ? content.ids.filter((id) => tree.byId.value.has(id)) : []
})

/**
 * Where a paste on `item` goes, as in Finder: inside it when it holds pages (a folder), right
 * after it otherwise; with no row, at the top (or in the folder focused on), last.
 */
function pasteTarget(item: TreeItem | null): { parentId: string | null; index?: number } {
  if (!item) return { parentId: focusId.value }
  if (canFocus(item)) return { parentId: item.id }
  const siblings = tree.childrenOf.value.get(item.node.parentId) ?? []
  return {
    parentId: item.node.parentId,
    index: siblings.findIndex((n) => n.id === item.id) + 1,
  }
}

/** Files on the pasteboard that page `item` can take (not cut from it). */
function pastableFiles(item: TreeItem | null) {
  const content = pasteboard.content.value
  if (!item || content?.kind !== 'files' || !tree.byId.value.has(content.noteId)) return 0
  return content.cut && content.noteId === item.id ? 0 : content.names.length
}

/** Files pasted on a page of the tree: copied (or moved, cut) into it, linked at its end. */
async function pasteFilesInto(item: TreeItem) {
  const cut = pasteboard.content.value?.cut
  try {
    const files = await pasteboard.pasteFiles(item.id)
    announceFiles(files.length, item, !!cut)
  } catch (error) {
    showError(error, 'Couldn’t paste')
  }
}

function announceFiles(count: number, item: TreeItem, moved: boolean) {
  toast.add({
    title: `${count > 1 ? `${count} files` : 'File'} ${moved ? 'moved' : 'copied'} to “${item.label}”`,
    icon: 'i-lucide-paperclip',
    duration: 2500,
  })
}

/**
 * Pastes the pages copied (copies) or cut (they move, and the pasteboard empties); files, into
 * the page itself.
 */
async function paste(item: TreeItem | null) {
  if (item && pastableFiles(item)) return pasteFilesInto(item)
  const ids = pastable.value
  const cut = pasteboard.content.value?.cut ?? false
  if (!ids.length) return
  const { parentId, index } = pasteTarget(item)
  if (parentId && ids.some((id) => tree.isWithin(parentId, id))) {
    toast.add({
      title: 'A page can’t go inside itself',
      icon: 'i-lucide-circle-alert',
      color: 'error',
    })
    return
  }
  clearSelection()
  if (parentId) openByHand(parentId)
  if (cut) {
    pasteboard.clear()
    // Those moving from before the place it goes don't count in its index any more.
    const siblings = tree.childrenOf.value.get(parentId) ?? []
    const at =
      index === undefined
        ? undefined
        : index - siblings.slice(0, index).filter((n) => ids.includes(n.id)).length
    if (ids.length > 1) await tree.moveMany(ids, parentId, at)
    else await tree.move(ids[0]!, parentId, at)
    return
  }
  const copies = await tree.copyMany(
    ids.map((id, i) => ({ id, parentId, index: index === undefined ? undefined : index + i })),
  )
  showPasted(copies)
}

/** Copies the row (or the selection it's in) right after itself, as Finder's Duplicate. */
async function duplicate(item: TreeItem) {
  clearSelection()
  const copies = await tree.copyMany(
    actedOnFrom(item).map((id) => {
      const node = tree.byId.value.get(id)!
      const siblings = tree.childrenOf.value.get(node.parentId) ?? []
      return { id, parentId: node.parentId, index: siblings.findIndex((n) => n.id === id) + 1 }
    }),
  )
  showPasted(copies)
}

/** The copies made: one opens (previewed), several are selected. */
function showPasted(copies: TreeNode[]) {
  const [first] = copies
  if (copies.length > 1) selection.value = { ids: copies.map((c) => c.id), anchor: first!.id }
  else if (first) void tabs.preview(`/notes/${first.id}`)
}

/** An empty folder in `parentId` (null: the top, or the folder focused on), its name edited. */
async function newFolder(parentId: string | null = focusId.value) {
  focusWillMove()
  sectionOpen.value = true
  if (parentId) openByHand(parentId)
  const node = await tree.createFolder(parentId)
  if (!node) return
  await nextTick()
  const item = findItem(tree.items.value, node.id)
  if (item) startRename(item)
}

// Browsing with the arrows previews the page reached, as a click does (VS Code's explorer), once
// the keys pause: holding ↓ doesn't open every page on the way. → and ← too, when they move to
// another row (into a folder, up to its parent) rather than open or close one.
const BROWSE_KEYS = new Set([
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
  'Home',
  'End',
  'PageUp',
  'PageDown',
])
let browsing = false
let browseTimer: ReturnType<typeof setTimeout> | undefined
onBeforeUnmount(() => clearTimeout(browseTimer))
function onTreeKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape' && selection.value.ids.length) selection.value = emptySelection()
  browsing = BROWSE_KEYS.has(event.key) && !event.altKey && !event.metaKey && !event.ctrlKey
}
function onTreeFocusin(event: FocusEvent) {
  if (!browsing || renamingId.value) return
  browsing = false
  const target = event.target as HTMLElement
  const row = target.closest('[data-node-id]') ?? target.querySelector('[data-node-id]')
  const id = row?.getAttribute('data-node-id')
  if (!id) return
  clearTimeout(browseTimer)
  browseTimer = setTimeout(() => void tabs.preview(`/notes/${id}`), 150)
}

// --- Menu ------------------------------------------------------------------------------------

async function createInside(item: TreeItem | null) {
  // Its title takes the focus once the page shows: the menu must not take it back meanwhile.
  focusWillMove()
  sectionOpen.value = true
  if (item) openByHand(item.id)
  await tree.createPage(item?.id ?? null)
}

/** The "+" above the tree (and its menu): a page at the top, or in the folder focused on. */
async function createHere() {
  focusWillMove()
  sectionOpen.value = true
  await tree.createPage(focusId.value)
}

function menu(item: TreeItem): DropdownMenuItem[][] {
  const ids = actedOnFrom(item)
  if (ids.length > 1) return selectionMenu(item, ids)
  return [
    [
      {
        label: 'Open in new window',
        icon: 'i-lucide-app-window',
        onSelect: () => openNoteWindow(item.id),
      },
      {
        label: 'New page inside',
        icon: 'i-lucide-file-plus',
        onSelect: () => void createInside(item),
      },
      {
        label: 'New folder inside',
        icon: 'i-lucide-folder-plus',
        onSelect: () => void newFolder(item.id),
      },
      ...favoriteItems([item.id]),
      ...(canFocus(item) && item.id !== focusId.value
        ? [
            {
              label: 'Show only its pages',
              icon: 'i-lucide-focus',
              kbds: ['alt', 'arrowright'],
              onSelect: () => void focusOn(item.id),
            },
          ]
        : []),
    ],
    editItems(item),
    [
      { label: 'Rename', icon: 'i-lucide-pencil', kbds: ['F2'], onSelect: () => startRename(item) },
      {
        label: 'Move up',
        icon: 'i-lucide-arrow-up',
        kbds: ['alt', 'arrowup'],
        onSelect: () => void moveSibling(item, -1),
      },
      {
        label: 'Move down',
        icon: 'i-lucide-arrow-down',
        kbds: ['alt', 'arrowdown'],
        onSelect: () => void moveSibling(item, 1),
      },
      {
        label: 'Change icon…',
        icon: 'i-lucide-smile-plus',
        onSelect: () => (iconFor.value = item),
      },
      {
        label: 'Copy link',
        icon: 'i-lucide-link',
        onSelect: () =>
          void navigator.clipboard.writeText(`[[${item.node.path.replace(/\.md$/, '')}]]`),
      },
      // Its bookmarks (and its pages'), as a file Chrome imports: the pages are its folders.
      ...(settings.value.bookmarks
        ? [
            {
              label: 'Export bookmarks for Chrome',
              icon: 'i-lucide-download',
              onSelect: () => exportBookmarks(item.id),
            },
          ]
        : []),
    ],
    [
      {
        label: settings.value.trash ? 'Move to trash' : 'Delete',
        icon: 'i-lucide-trash-2',
        color: 'error' as const,
        kbds: ['meta', 'backspace'],
        onSelect: () => void trash(item),
      },
    ],
  ]
}

/** Cut, Copy, Paste (pages on the pasteboard) and Duplicate, for a row or its selection. */
function editItems(item: TreeItem): DropdownMenuItem[] {
  const count = actedOnFrom(item).length
  const many = count > 1 ? ` ${count} pages` : ''
  return [
    {
      label: `Cut${many}`,
      icon: 'i-lucide-scissors',
      kbds: ['meta', 'x'],
      onSelect: () => putOnPasteboard(item, true),
    },
    {
      label: `Copy${many}`,
      icon: 'i-lucide-copy',
      kbds: ['meta', 'c'],
      onSelect: () => putOnPasteboard(item, false),
    },
    ...pasteItems(item),
    {
      label: `Duplicate${many}`,
      icon: 'i-lucide-copy-plus',
      kbds: ['meta', 'd'],
      onSelect: () => void duplicate(item),
    },
  ]
}

/** Paste, when pages are on the pasteboard: saying how many, and whether they move. */
function pasteItems(item: TreeItem | null): DropdownMenuItem[] {
  const files = pastableFiles(item)
  if (item && files) {
    const what = files > 1 ? `${files} files` : 'file'
    return [
      {
        label: `${pasteboard.content.value?.cut ? 'Move' : 'Paste'} ${what} into “${item.label}”`,
        icon: 'i-lucide-clipboard-paste',
        kbds: ['meta', 'v'],
        onSelect: () => void pasteFilesInto(item),
      },
    ]
  }
  const count = pastable.value.length
  if (!count) return []
  const what = count > 1 ? `${count} pages` : 'page'
  const into = item && canFocus(item) ? ' inside' : ''
  return [
    {
      label: pasteboard.content.value?.cut ? `Move ${what} here${into}` : `Paste ${what}${into}`,
      icon: 'i-lucide-clipboard-paste',
      kbds: ['meta', 'v'],
      onSelect: () => void paste(item),
    },
  ]
}

/** With favorites on: adds the pages to them, or removes one already there. */
function favoriteItems(ids: string[]): DropdownMenuItem[] {
  if (!favorites.enabled.value) return []
  const [first] = ids
  if (ids.length === 1 && first && favorites.isFavorite(first))
    return [
      {
        label: 'Remove from favorites',
        icon: 'i-lucide-star-off',
        onSelect: () => void favorites.remove(first),
      },
    ]
  const added = ids.filter((id) => !favorites.isFavorite(id))
  if (!added.length) return []
  return [
    {
      label: ids.length > 1 ? `Add ${added.length} to favorites` : 'Add to favorites',
      icon: 'i-lucide-star',
      onSelect: () => {
        clearSelection()
        void favorites.place(added)
      },
    },
  ]
}

/** Downloads a bookmarks file of the page and what is under it (the server writes it). */
function exportBookmarks(id: string) {
  const link = document.createElement('a')
  link.href = `/api/bookmarks/export?note=${encodeURIComponent(id)}`
  link.download = ''
  link.click()
}

/** The menu of a selected row: for all of them. */
function selectionMenu(item: TreeItem, ids: string[]): DropdownMenuItem[][] {
  return [
    [
      {
        label: `Open ${ids.length} in tabs`,
        icon: 'i-lucide-panel-top',
        onSelect: async () => {
          clearSelection()
          for (const id of ids) await tabs.open(`/notes/${id}`)
        },
      },
      { label: 'Move to', icon: 'i-lucide-folder-input', children: moveTargets(ids) },
      ...favoriteItems(ids),
    ],
    editItems(item),
    [
      {
        label: settings.value.trash ? `Move ${ids.length} to the trash` : `Delete ${ids.length}…`,
        icon: 'i-lucide-trash-2',
        color: 'error' as const,
        kbds: ['meta', 'backspace'],
        onSelect: () => void trashMany(ids),
      },
    ],
  ]
}

/**
 * Where a selection can go: the top, or a folder or page holding pages, as the tree shows them
 * (not one of the selection, nor inside one).
 */
function moveTargets(ids: string[]): DropdownMenuItem[] {
  const go = (parentId: string | null) => {
    clearSelection()
    void tree.moveMany(ids, parentId)
  }
  const targets: DropdownMenuItem[] = []
  const walk = (items: TreeItem[], path: string[]) => {
    for (const item of items) {
      if (ids.some((id) => tree.isWithin(item.id, id))) continue
      const label = [...path, item.label]
      if (item.children || tree.kindOf(item.node) === 'folder') {
        targets.push({
          label: label.join(' / '),
          icon: NODE_ICONS[tree.iconKindOf(item.node)],
          onSelect: () => go(item.id),
        })
      }
      if (item.children) walk(item.children, label)
    }
  }
  walk(tree.items.value, [])
  return [{ label: 'Top level', icon: 'i-lucide-list-tree', onSelect: () => go(null) }, ...targets]
}

const rootMenu = computed<DropdownMenuItem[]>(() => [
  {
    label: 'New page',
    icon: 'i-lucide-file-plus',
    kbds: newPageKeys.value,
    onSelect: () => void createHere(),
  },
  { label: 'New folder', icon: 'i-lucide-folder-plus', onSelect: () => void newFolder() },
  ...pasteItems(null),
  ...(focusId.value
    ? [
        {
          label: 'Show all pages',
          icon: 'i-lucide-list-tree',
          onSelect: () => void focusOn(null),
        },
      ]
    : []),
])

// A right-click opens the menu of the row under the pointer (the root menu elsewhere), or the
// browser's own in the rename field. One menu for the whole tree: UTree gives each row's root
// element its focus and keys, which a menu wrapping the row would take.
const contextItem = ref<TreeItem | null>(null)
const contextItems = computed(() => (contextItem.value ? menu(contextItem.value) : rootMenu.value))

function onContextMenu(event: MouseEvent) {
  const target = event.target as HTMLElement
  if (target.closest('input')) {
    // Before the menu's own handler (inside): the browser's menu shows.
    event.stopPropagation()
    return
  }
  const id = target.closest<HTMLElement>('[data-node-id]')?.dataset.nodeId
  contextItem.value = (id && findItem(tree.items.value, id)) || null
}

function findItem(items: TreeItem[], id: string): TreeItem | undefined {
  for (const item of items) {
    const found = item.id === id ? item : item.children && findItem(item.children, id)
    if (found) return found
  }
}

// --- Drag and drop ---------------------------------------------------------------------------

/** What is dragged: a row, or the selection it's in. */
const dragged = ref<string[]>([])
const dropTarget = ref<{ id: string | null; zone: DropZone } | null>(null)

function onDragStart(event: DragEvent, item: TreeItem) {
  dragged.value = actedOnFrom(item)
  event.dataTransfer?.setData('application/x-tandem-node', item.id)
  // All of them, for the Favorites section (a drop there adds them, leaving them here).
  event.dataTransfer?.setData(NODES_DRAG_TYPE, dragged.value.join('\n'))
  if (event.dataTransfer) event.dataTransfer.effectAllowed = 'linkMove'
}

function zoneOf(event: DragEvent): DropZone {
  const rect = (event.currentTarget as HTMLElement).getBoundingClientRect()
  const ratio = (event.clientY - rect.top) / rect.height
  return ratio < 0.25 ? 'before' : ratio > 0.75 ? 'after' : 'inside'
}

function canDrop(targetId: string): boolean {
  return dragged.value.length > 0 && !dragged.value.some((id) => tree.isWithin(targetId, id))
}

/** A bookmark dragged from Unsorted (or a side panel): dropped on a page, its card goes there. */
function draggingBookmark(event: DragEvent) {
  return !!event.dataTransfer?.types.includes(BOOKMARK_DRAG_TYPE)
}

/** Files dragged from a note's Files: dropped on a page, they move there (⌥: copied). */
function draggingFiles(event: DragEvent) {
  return !!event.dataTransfer?.types.includes(FILES_DRAG_TYPE)
}

async function dropFiles(event: DragEvent, item: TreeItem) {
  const data = event.dataTransfer?.getData(FILES_DRAG_TYPE)
  if (!data) return
  const { noteId, names } = JSON.parse(data) as { noteId: string; names: string[] }
  if (noteId === item.id || !names.length) return
  const move = !event.altKey
  try {
    const files = await pasteboard.transferFiles(item.id, noteId, names, move)
    announceFiles(files.length, item, move)
  } catch (error) {
    showError(error, move ? 'Couldn’t move the files' : 'Couldn’t copy the files')
  }
}

function onDragOver(event: DragEvent, item: TreeItem) {
  if (draggingFiles(event)) {
    event.preventDefault()
    if (event.dataTransfer) event.dataTransfer.dropEffect = event.altKey ? 'copy' : 'move'
    dropTarget.value = { id: item.id, zone: 'inside' }
    return
  }
  if (draggingBookmark(event)) {
    event.preventDefault()
    dropTarget.value = { id: item.id, zone: 'inside' }
    return
  }
  if (!canDrop(item.id)) return
  event.preventDefault()
  dropTarget.value = { id: item.id, zone: zoneOf(event) }
}

async function onDrop(event: DragEvent, item: TreeItem) {
  event.preventDefault()
  if (draggingFiles(event)) {
    reset()
    await dropFiles(event, item)
    return
  }
  if (draggingBookmark(event)) {
    reset()
    const id = event.dataTransfer!.getData(BOOKMARK_DRAG_TYPE)
    const from = event.dataTransfer!.getData(BOOKMARK_FROM_TYPE) || null
    await bookmarks.moveCard(id, from, item.id).catch(showError)
    return
  }
  const ids = dragged.value
  const zone = zoneOf(event)
  const allowed = canDrop(item.id)
  reset()
  if (!ids.length || !allowed) return
  if (ids.length > 1) selection.value = emptySelection()
  const moveTo = (parentId: string | null, index?: number) =>
    ids.length > 1 ? tree.moveMany(ids, parentId, index) : tree.move(ids[0]!, parentId, index)
  if (zone === 'inside') {
    openByHand(item.id)
    await moveTo(item.id)
    return
  }
  const parentId = item.node.parentId
  const siblings = (tree.childrenOf.value.get(parentId) ?? []).filter((n) => !ids.includes(n.id))
  const index = siblings.findIndex((n) => n.id === item.id) + (zone === 'after' ? 1 : 0)
  await moveTo(parentId, index)
}

/** Dropped below the rows: to the top, or into the folder focused on. */
function onDropOnRoot(event: DragEvent) {
  dropInto(event, focusId.value)
}

/** Dropped on the breadcrumb: into that folder (null: the top). */
function dropInto(event: DragEvent, parentId: string | null) {
  event.preventDefault()
  const ids = dragged.value
  reset()
  if (!ids.length || (parentId && ids.some((id) => tree.isWithin(parentId, id)))) return
  if (ids.length > 1) {
    selection.value = emptySelection()
    void tree.moveMany(ids, parentId)
  } else if (ids[0]) void tree.move(ids[0], parentId).catch(showError)
}

/** A breadcrumb a drag is over: rows dragged from the tree can go there. */
const crumbOver = ref<string | null>(null)
function onCrumbDragOver(event: DragEvent, key: string) {
  if (!dragged.value.length) return
  event.preventDefault()
  crumbOver.value = key
}

function reset() {
  dragged.value = []
  dropTarget.value = null
  crumbOver.value = null
}

// Each row reads what concerns it (NoteTreeRow): this component's own template names none of
// it, so opening a page redraws two rows, not the tree.
provide(TREE_ROW, {
  currentId,
  selection,
  cutIds: pasteboard.cutPages,
  dragged,
  dropTarget,
  renamingId,
  renameValue,
  menu,
  toggle,
  click: onRowClick,
  openForGood,
  keydown: onRowKeydown,
  createInside,
  commitRename,
  dragStart: onDragStart,
  dragOver: onDragOver,
  drop: onDrop,
  dragEnd: reset,
})
</script>

<template>
  <div class="flex min-h-0 flex-col">
    <div class="flex items-center justify-between ps-1 pe-2.5 pb-1">
      <button
        type="button"
        class="flex items-center gap-1 rounded text-xs font-medium text-muted hover:text-default"
        :aria-expanded="sectionOpen"
        data-testid="pages-toggle"
        @click="sectionOpen = !sectionOpen"
      >
        <span class="grid size-5 place-items-center">
          <UIcon
            name="i-lucide-chevron-right"
            class="size-3.5 transition-transform"
            :class="sectionOpen && 'rotate-90'"
          />
        </span>
        Pages
      </button>
      <div class="flex items-center">
        <UTooltip v-if="sectionOpen && anyExpanded" text="Collapse all">
          <UButton
            icon="i-lucide-chevrons-down-up"
            size="xs"
            color="neutral"
            variant="ghost"
            aria-label="Collapse all"
            @click="collapseAll"
          />
        </UTooltip>
        <UTooltip :text="focusNode ? `New folder in “${focusNode.title}”` : 'New folder'">
          <UButton
            icon="i-lucide-folder-plus"
            size="xs"
            color="neutral"
            variant="ghost"
            aria-label="New folder"
            @click="newFolder()"
          />
        </UTooltip>
        <UTooltip
          :text="focusNode ? `New page in “${focusNode.title}”` : 'New page'"
          :kbds="focusNode ? undefined : newPageKeys"
        >
          <UButton
            icon="i-lucide-plus"
            size="xs"
            color="neutral"
            variant="ghost"
            aria-label="New page"
            @click="createHere"
          />
        </UTooltip>
      </div>
    </div>

    <!-- Focused on a folder: the way back up. Rows dragged onto a crumb go into it. -->
    <nav
      v-if="sectionOpen && focusNode"
      class="flex min-w-0 items-center gap-0.5 ps-1 pe-2.5 pb-1 text-xs text-muted"
      aria-label="Focused folder"
      data-testid="tree-focus"
    >
      <UTooltip text="Up one level" :kbds="['alt', 'arrowleft']">
        <UButton
          icon="i-lucide-arrow-up"
          size="xs"
          color="neutral"
          variant="ghost"
          aria-label="Up one level"
          :class="crumbOver === 'up' && 'ring-2 ring-primary ring-inset'"
          @click="focusUp"
          @dragover="onCrumbDragOver($event, 'up')"
          @dragleave="crumbOver = null"
          @drop="dropInto($event, focusNode.parentId)"
        />
      </UTooltip>
      <template v-for="node in focusPath.slice(0, -1)" :key="node.id">
        <button
          type="button"
          class="min-w-0 shrink truncate rounded px-0.5 hover:text-default"
          :class="crumbOver === node.id && 'ring-2 ring-primary ring-inset'"
          @click="focusOn(node.id, focusNode.id)"
          @dragover="onCrumbDragOver($event, node.id)"
          @dragleave="crumbOver = null"
          @drop="dropInto($event, node.id)"
        >
          {{ node.title }}
        </button>
        <UIcon name="i-lucide-chevron-right" class="size-3 shrink-0" />
      </template>
      <button
        type="button"
        class="flex min-w-0 shrink-[0.5] items-center gap-1 rounded px-0.5 font-medium text-highlighted hover:underline"
        :title="`Open “${focusNode.title}”`"
        data-testid="tree-focus-current"
        @click="tabs.preview(`/notes/${focusNode.id}`)"
      >
        <NodeIcon :icon="focusNode.icon" :kind="tree.iconKindOf(focusNode)" />
        <span class="truncate">{{ focusNode.title }}</span>
      </button>
      <UTooltip text="Show all pages">
        <UButton
          icon="i-lucide-x"
          size="xs"
          color="neutral"
          variant="ghost"
          aria-label="Show all pages"
          class="ms-auto"
          @click="focusOn(null, focusNode.id)"
        />
      </UTooltip>
    </nav>

    <div
      v-if="sectionOpen"
      class="min-h-0 flex-1 overflow-y-auto px-1"
      @dragover.prevent
      @drop="onDropOnRoot"
      @dragend="reset"
      @contextmenu.capture="onContextMenu"
    >
      <UContextMenu :items="contextItems" :content="keepMovedFocus">
        <div
          ref="treeArea"
          class="min-h-full pb-6"
          data-testid="tree-menu-area"
          @keydown.capture="onTreeKeydown"
          @focusin="onTreeFocusin"
        >
          <UTree
            :expanded="expanded"
            :items="shownItems"
            :get-key="(item: TreeItem) => item.id"
            :on-select="onSelect"
            :ui="{ listWithChildren: 'ms-3 border-s border-default ps-1' }"
            size="sm"
            @update:expanded="expandByHand"
          >
            <template #item-wrapper="{ item, expanded: isExpanded }">
              <NoteTreeRow :item="item" :expanded="isExpanded" />
            </template>
          </UTree>

          <UEmpty
            v-if="focusNode && !shownItems.length"
            icon="i-lucide-folder-open"
            :title="`Nothing in “${focusNode.title}”`"
            :actions="[
              { label: 'New page', icon: 'i-lucide-plus', onClick: () => void createHere() },
            ]"
            size="sm"
            variant="naked"
          />
          <UEmpty
            v-else-if="tree.loaded.value && !tree.items.value.length"
            icon="i-lucide-notebook-pen"
            title="No pages yet"
            description="Create your first page."
            :actions="[
              { label: 'New page', icon: 'i-lucide-plus', onClick: () => void tree.createPage() },
            ]"
            size="sm"
            variant="naked"
          />
        </div>
      </UContextMenu>
    </div>

    <UModal
      :open="!!iconFor"
      :title="iconFor ? `Icon of “${iconFor.label}”` : ''"
      :ui="{ content: 'max-w-fit', body: 'p-0 sm:p-0' }"
      @update:open="(open) => !open && (iconFor = null)"
    >
      <template #body>
        <LazyIconPicker
          v-if="iconFor"
          :node-id="iconFor.id"
          :has-icon="!!iconFor.node.icon"
          @done="iconFor = null"
        />
      </template>
    </UModal>
  </div>
</template>
