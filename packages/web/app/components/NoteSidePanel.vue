<script setup lang="ts">
// The note's side panel: its headings, its items (files, bookmarks when on, databases and page
// links, with its sub-pages': SideItems), and the calendar when daily notes are on (shown by
// itself on a day's note). Beside the note in a large window; over it in a narrower one
// (`over`), where Esc or a click outside closes it. What it shows is made once the note is
// drawn: the note comes first.
import type { Attachment, SubtreeItems } from '@tandem/shared'
import { onClickOutside, onKeyStroke, useDebounceFn, useLocalStorage } from '@vueuse/core'
import type { Outline } from '~/components/NoteEditor.vue'

const props = defineProps<{
  noteId: string
  /** The day of a daily note (null for any other note). */
  calendarDate: string | null
  notePath: string
  /** The note's headings and the one the reader is in: read by the Headings tab alone. */
  outline: Outline
  content: string
  /** Over the note (a narrow window), not beside it. */
  over?: boolean
}>()
const emit = defineEmits<{
  goToHeading: [pos: number]
  goToDatabase: [id: string]
  attach: [markdown: string]
  deleted: [attachment: Attachment]
  renamed: [from: Attachment, to: Attachment]
  close: []
}>()

const saved = useLocalStorage('tandem-side-tab', 'headings')
// Its old name.
if (saved.value === 'outline') saved.value = 'headings'
// History is a view of the note now (next to Authorship), not a tab.
if (saved.value === 'history') saved.value = 'headings'
// Links, Bookmarks, Files and Databases are the Items tab's sections now.
if (['links', 'bookmarks', 'files', 'databases'].includes(saved.value)) saved.value = 'items'
const { settings } = useSettings()
// On a day's note the calendar shows, without changing the tab other notes open on; a tab
// picked here is remembered as usual. (The panel is shown again for each note.)
const picked = ref(false)
const tab = computed({
  get: () => {
    if (!settings.value.daily && saved.value === 'calendar') return 'headings'
    return props.calendarDate && settings.value.daily && !picked.value ? 'calendar' : saved.value
  },
  set: (value: string) => {
    picked.value = true
    saved.value = value
  },
})

// --- The note first ---------------------------------------------------------------------------
// The panel is made with the note page, on every switch: its contents (and what they read from
// the server) wait for the frame that shows the note, then the next task.
const ready = ref(false)
onMounted(() => requestAnimationFrame(() => setTimeout(() => (ready.value = true))))

// --- Sub-pages ---------------------------------------------------------------------------------
// On a page with sub-pages, the Items tab shows theirs too (SideSubtree). Read only while it
// shows (the panel is open), again on changes.
const tree = useTree()
const api = useApi()
const hasChildren = computed(() => !!tree.childrenOf.value.get(props.noteId)?.length)
const wanted = computed(() => ready.value && hasChildren.value && tab.value === 'items')
const subtree = ref<SubtreeItems | null>(null)
let loading = 0
async function loadSubtree() {
  if (!wanted.value) return
  const request = ++loading
  const items = await unwrap(api.notes[':id'].subtree.$get({ param: { id: props.noteId } })).catch(
    () => null,
  )
  if (request === loading) subtree.value = items
}
watch(
  () => [props.noteId, wanted.value] as const,
  ([, on], previous) => {
    if (previous && previous[0] !== props.noteId) subtree.value = null
    if (on) void loadSubtree()
  },
  { immediate: true },
)
const reloadSubtree = useDebounceFn(loadSubtree, 500)
useServerEvents((event) => {
  if (['note', 'tree', 'database', 'bookmarks', 'resync'].includes(event.type)) {
    void reloadSubtree()
  }
})
/** What SideItems shows: null without sub-pages (the page's own alone). */
const subtreeShown = computed(() => (hasChildren.value ? subtree.value : null))
/** Sub-pages whose items aren't read yet: no counts nor empty lines until they are. */
const subtreePending = computed(() => hasChildren.value && !subtree.value)

// --- Width -----------------------------------------------------------------------------------
// Resizable from its left edge, as the sidebar is from its right one. Nuxt UI's resizable panel
// puts its handle on the right, which for this panel is the window's edge: the handle is Nuxt
// UI's, the dragging ours. In rem, remembered; double-click goes back to the default.
const MIN_WIDTH = 16
const MAX_WIDTH = 34
const DEFAULT_WIDTH = 21
const width = useLocalStorage('tandem-side-width', () => {
  // The width Nuxt UI's panel kept before.
  const previous = Number(globalThis.localStorage?.getItem('tandem-panels-panel-note-side'))
  return previous >= MIN_WIDTH && previous <= MAX_WIDTH ? previous : DEFAULT_WIDTH
})
const dragging = ref(false)

function startResize(event: PointerEvent) {
  if (event.button !== 0) return
  event.preventDefault()
  const handle = event.currentTarget as HTMLElement
  handle.setPointerCapture(event.pointerId)
  const rem = Number.parseFloat(getComputedStyle(document.documentElement).fontSize) || 16
  const startX = event.clientX
  const startWidth = width.value
  dragging.value = true
  const move = (moved: PointerEvent) => {
    const next = startWidth + (startX - moved.clientX) / rem
    width.value = Math.round(Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, next)) * 100) / 100
  }
  const end = () => {
    dragging.value = false
    handle.removeEventListener('pointermove', move)
    handle.removeEventListener('pointerup', end)
    handle.removeEventListener('pointercancel', end)
  }
  handle.addEventListener('pointermove', move)
  handle.addEventListener('pointerup', end)
  handle.addEventListener('pointercancel', end)
}

// Over the note: closed by Esc or a click outside it (not on its own button, which toggles it,
// nor in a dialog or menu it opened, outside it in the page).
const panel = useTemplateRef('panel')
onClickOutside(panel, () => props.over && emit('close'), {
  ignore: [
    '[data-side-panel-toggle]',
    '[role="dialog"]',
    '[role="menu"]',
    '[data-reka-popper-content-wrapper]',
  ],
})
onKeyStroke('Escape', (event) => {
  if (!props.over || event.defaultPrevented || document.querySelector('[role="dialog"]')) return
  emit('close')
})

const tabs = computed(() => [
  ...(settings.value.daily
    ? [{ label: 'Calendar', value: 'calendar', icon: 'i-lucide-calendar-days' }]
    : []),
  { label: 'Headings', value: 'headings', icon: 'i-lucide-list-tree' },
  { label: 'Items', value: 'items', icon: 'i-lucide-layers' },
])
</script>

<template>
  <UDashboardResizeHandle
    v-if="!over"
    aria-label="Resize the side panel"
    aria-controls="tandem-panels-panel-note-side"
    :aria-valuenow="width"
    :aria-valuemin="MIN_WIDTH"
    :aria-valuemax="MAX_WIDTH"
    data-testid="side-panel-resize"
    @pointerdown="startResize"
    @dblclick="width = DEFAULT_WIDTH"
  />
  <UDashboardPanel
    id="note-side"
    ref="panel"
    data-testid="side-panel"
    :data-dragging="dragging || undefined"
    :data-over="over || undefined"
    :style="{ '--side-width': `${width}rem` }"
    :ui="{
      root: over
        ? 'fixed inset-y-0 end-0 z-40 min-h-0 w-(--side-width) max-w-full border-s border-default bg-default shadow-xl'
        : 'w-(--side-width) flex-none',
      body: 'gap-2 p-3 sm:p-3',
    }"
  >
    <template #header>
      <div
        class="flex h-(--ui-header-height) shrink-0 items-center gap-1 border-b border-default px-2"
      >
        <!-- Icons only, named by their tooltip, as the note's mode buttons. -->
        <div
          role="tablist"
          aria-label="Side panel"
          class="flex min-w-0 flex-1 items-center gap-0.5"
        >
          <UTooltip v-for="item in tabs" :key="item.value" :text="item.label">
            <UButton
              role="tab"
              :aria-selected="tab === item.value"
              :aria-label="item.label"
              :icon="item.icon"
              color="neutral"
              :variant="tab === item.value ? 'soft' : 'ghost'"
              size="sm"
              @click="tab = item.value"
            />
          </UTooltip>
        </div>
        <UButton
          icon="i-lucide-x"
          color="neutral"
          variant="ghost"
          size="xs"
          aria-label="Close panel"
          @click="emit('close')"
        />
      </div>
    </template>

    <template #body>
      <template v-if="ready">
        <SideCalendar v-if="tab === 'calendar'" :date="calendarDate" />
        <SideHeadings
          v-else-if="tab === 'headings'"
          :outline="outline"
          @go="(pos) => emit('goToHeading', pos)"
        />
        <SideItems
          v-else
          :note-id="noteId"
          :note-path="notePath"
          :content="content"
          :items="subtreeShown"
          :pending="subtreePending"
          @go-to-database="(id) => emit('goToDatabase', id)"
          @attach="(md) => emit('attach', md)"
          @deleted="(attachment) => emit('deleted', attachment)"
          @renamed="(from, to) => emit('renamed', from, to)"
        />
      </template>
    </template>
  </UDashboardPanel>
</template>
