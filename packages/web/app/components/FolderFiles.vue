<script setup lang="ts">
// A folder's own files (on disk, directly in it), shown on its page as Finder shows a folder: as
// icons (images and PDFs as thumbnails) or as a list (name, date, size, kind), sorted by name,
// kind, date or size (both remembered). Managed as the side panel's Files is (useFileList):
// select (a click; ⌘-click, ⇧-click, ⌘A), preview (Space, or a double click), rename (Enter or F2), cut,
// copy, paste, download, delete, drag onto a page of the tree; the arrows move as laid out. Files
// dropped from the computer (or another note's Files) go in the folder, as does Add files.
// Nothing links them: a folder holds files, a note links its own.
import { formatDateTime, formatSize, type Attachment } from '@tandem/shared'
import { useLocalStorage } from '@vueuse/core'
import { fileIconSvg } from '~/utils/file-icons'
import { keepMovedFocus } from '~/utils/menu-focus'
import { pdfThumbnail } from '~/utils/pdf-thumbnail'
import { previewKindOf } from '~/utils/file-preview'
import { FILES_DRAG_TYPE } from '~/composables/usePasteboard'

const props = defineProps<{ folderId: string; folderPath: string; title: string }>()

const showError = useApiErrorToast()
const toast = useToast()
const pasteboard = usePasteboard()

// --- Order and layout ----------------------------------------------------------------------------

type SortKey = 'name' | 'kind' | 'modified' | 'size'
const view = useLocalStorage<'icons' | 'list'>('tandem-folder-view', 'icons')
const sort = useLocalStorage<{ key: SortKey; descending: boolean }>('tandem-folder-sort', {
  key: 'name',
  descending: false,
})

const SORTS: { key: SortKey; label: string }[] = [
  { key: 'name', label: 'Name' },
  { key: 'kind', label: 'Kind' },
  { key: 'modified', label: 'Date modified' },
  { key: 'size', label: 'Size' },
]
/** The list's columns, as Finder's. */
const COLUMNS = (['name', 'modified', 'size', 'kind'] as const).map((key) =>
  SORTS.find((s) => s.key === key)!,
)

/** `PDF`, `PNG`: the file's kind, from its extension. */
function kindOf(name: string): string {
  const dot = name.lastIndexOf('.')
  return dot > 0 ? name.slice(dot + 1).toUpperCase() : 'File'
}

const byName = (a: Attachment, b: Attachment) =>
  a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' })

const COMPARE: Record<SortKey, (a: Attachment, b: Attachment) => number> = {
  name: byName,
  kind: (a, b) => kindOf(a.name).localeCompare(kindOf(b.name)) || byName(a, b),
  modified: (a, b) => a.modified - b.modified || byName(a, b),
  size: (a, b) => a.size - b.size || byName(a, b),
}

/** Clicking the column sorted by turns its order around; another one sorts by it. */
function sortBy(key: SortKey) {
  sort.value =
    sort.value.key === key
      ? { key, descending: !sort.value.descending }
      : // Newest and largest first, as Finder does.
        { key, descending: key === 'modified' || key === 'size' }
}

const root = useTemplateRef<HTMLElement>('root')
const sorted = computed(() => {
  const list = files.value.toSorted(COMPARE[sort.value.key])
  return sort.value.descending ? list.toReversed() : list
})

/** The file an arrow key goes to: in the grid, the one beside, above or below. */
function neighbour(name: string, key: string): string | undefined {
  const list = sorted.value
  const index = list.findIndex((f) => f.name === name)
  let step = 0
  if (view.value === 'list' || key === 'arrowleft' || key === 'arrowright') {
    if (view.value === 'list' && (key === 'arrowleft' || key === 'arrowright')) return undefined
    step = key === 'arrowleft' || key === 'arrowup' ? -1 : 1
  } else {
    // As many columns as tiles on the first row (read only on a key press).
    const tiles = [...(root.value?.querySelectorAll<HTMLElement>('[data-name]') ?? [])]
    const top = tiles[0]?.offsetTop
    const columns = Math.max(1, tiles.filter((tile) => tile.offsetTop === top).length)
    step = key === 'arrowup' ? -columns : columns
  }
  return list[index + step]?.name
}

const list = useFileList({
  nodeId: () => props.folderId,
  nodePath: () => props.folderPath,
  folder: true,
  root: () => root.value,
  shown: () => sorted.value,
  neighbour,
})
const {
  files,
  loaded,
  selected,
  cut,
  renaming,
  renameValue,
  active,
  menuOpen,
  viewed,
  viewing,
  contextItems,
  pastable,
} = list

const total = computed(() => files.value.reduce((sum, f) => sum + f.size, 0))

const sortItems = computed(() => [
  SORTS.map((option) => ({
    label: option.label,
    type: 'checkbox' as const,
    checked: sort.value.key === option.key,
    onUpdateChecked: () => (sort.value = { ...sort.value, key: option.key }),
    onSelect: (event: Event) => event.preventDefault(),
  })),
  [
    {
      label: 'Ascending',
      type: 'checkbox' as const,
      checked: !sort.value.descending,
      onUpdateChecked: () => (sort.value = { ...sort.value, descending: false }),
      onSelect: (event: Event) => event.preventDefault(),
    },
    {
      label: 'Descending',
      type: 'checkbox' as const,
      checked: sort.value.descending,
      onUpdateChecked: () => (sort.value = { ...sort.value, descending: true }),
      onSelect: (event: Event) => event.preventDefault(),
    },
  ],
])

// --- Clicks --------------------------------------------------------------------------------------

// As in Finder: a click selects the file (⌘ and ⇧ add to the selection), a double click opens it
// (previewed, or in a new tab when the browser can't show it), a click beside the files lets go.
function onClick(event: MouseEvent, file: Attachment) {
  event.stopPropagation()
  if (!list.select(event, file)) list.selectOnly([file.name])
}

function onBackgroundClick(event: MouseEvent) {
  const target = event.target as HTMLElement
  // The toolbar (sorting, the view) keeps the selection, as Finder's does.
  if (!target.closest('[data-name], [data-folder-toolbar]')) list.clearSelection()
}

// --- Thumbnails ------------------------------------------------------------------------------------

// A PDF's first page, drawn when the browser is idle (pdf-thumbnail.ts); images show themselves.
const thumbnails = reactive(new Map<string, string | null>())
watch(
  [files, view],
  ([current]) => {
    if (view.value !== 'icons') return
    for (const file of current) {
      const key = `${file.path}@${file.modified}`
      if (previewKindOf(file.name) !== 'pdf' || thumbnails.has(key)) continue
      thumbnails.set(key, null)
      void pdfThumbnail(list.url(file), file.modified).then((src) => thumbnails.set(key, src))
    }
  },
  { immediate: true },
)
const thumbnailOf = (file: Attachment) =>
  file.isImage ? list.url(file) : (thumbnails.get(`${file.path}@${file.modified}`) ?? null)

// --- Adding ----------------------------------------------------------------------------------------

const picker = useTemplateRef<HTMLInputElement>('picker')
function picked(event: Event) {
  const input = event.target as HTMLInputElement
  const chosen = [...(input.files ?? [])]
  input.value = ''
  void list.upload(chosen)
}

// Files from the computer, or another note's (or folder's) Files: dropped here, they go in the
// folder (those of a note move, ⌥ copies them, as onto a page of the tree).
const dropping = ref(false)
function accepts(event: DragEvent) {
  const types = event.dataTransfer?.types ?? []
  return types.includes('Files') || types.includes(FILES_DRAG_TYPE)
}
function onDragOver(event: DragEvent) {
  if (!accepts(event)) return
  event.preventDefault()
  event.stopPropagation()
  if (event.dataTransfer)
    event.dataTransfer.dropEffect =
      event.dataTransfer.types.includes(FILES_DRAG_TYPE) && !event.altKey ? 'move' : 'copy'
  dropping.value = true
}
function onDragLeave(event: DragEvent) {
  if (!root.value?.contains(event.relatedTarget as Node | null)) dropping.value = false
}
async function onDrop(event: DragEvent) {
  if (!accepts(event)) return
  event.preventDefault()
  event.stopPropagation()
  dropping.value = false
  const data = event.dataTransfer?.getData(FILES_DRAG_TYPE)
  if (data) {
    const { noteId, names } = JSON.parse(data) as { noteId: string; names: string[] }
    if (noteId === props.folderId || !names.length) return
    const move = !event.altKey
    try {
      const moved = await pasteboard.transferFiles(props.folderId, noteId, names, move)
      await list.load()
      list.selectOnly(moved.map((f) => f.name))
      toast.add({
        title: `${moved.length > 1 ? `${moved.length} files` : 'File'} ${move ? 'moved' : 'copied'} to “${props.title}”`,
        icon: 'i-lucide-paperclip',
        duration: 2500,
      })
    } catch (error) {
      showError(error, move ? 'Couldn’t move the files' : 'Couldn’t copy the files')
    }
    return
  }
  void list.upload([...(event.dataTransfer?.files ?? [])])
}

// ⌘V with nothing focused in the page (focus on the folder's own space) pastes here too.
function onRootKeydown(event: KeyboardEvent) {
  const key = event.key.toLowerCase()
  if ((event.metaKey || event.ctrlKey) && key === 'v' && pastable.value) {
    event.preventDefault()
    void list.paste()
  } else if ((event.metaKey || event.ctrlKey) && key === 'a' && files.value.length) {
    event.preventDefault()
    list.selectOnly(sorted.value.map((f) => f.name))
  }
}

defineExpose({ pick: () => picker.value?.click() })
</script>

<template>
  <section
    ref="root"
    aria-label="Files in this folder"
    class="mt-6 rounded-lg outline-2 outline-offset-4 transition-[outline-color]"
    :class="dropping ? 'outline-primary' : 'outline-transparent'"
    data-testid="folder-files"
    tabindex="-1"
    @dragover="onDragOver"
    @dragleave="onDragLeave"
    @drop="onDrop"
    @keydown="onRootKeydown"
    @click="onBackgroundClick"
  >
    <input ref="picker" type="file" multiple class="hidden" @change="picked" />

    <div class="mb-3 flex items-center gap-1" data-folder-toolbar>
      <p class="me-auto text-xs text-muted" data-testid="folder-files-summary">
        <template v-if="files.length">
          {{ files.length }} {{ files.length > 1 ? 'files' : 'file' }} ·
          {{ formatSize(total) }}
        </template>
        <template v-else>Files</template>
      </p>
      <template v-if="files.length">
        <UDropdownMenu :items="sortItems" :content="{ align: 'end' }">
          <UButton
            :label="`By ${SORTS.find((s) => s.key === sort.key)?.label.toLowerCase()}`"
            :icon="
              sort.descending ? 'i-lucide-arrow-down-wide-narrow' : 'i-lucide-arrow-up-narrow-wide'
            "
            size="xs"
            color="neutral"
            variant="ghost"
            aria-label="Sort"
          />
        </UDropdownMenu>
        <div role="radiogroup" aria-label="View" class="flex">
          <UTooltip text="As icons">
            <UButton
              role="radio"
              :aria-checked="view === 'icons'"
              icon="i-lucide-layout-grid"
              size="xs"
              color="neutral"
              :variant="view === 'icons' ? 'soft' : 'ghost'"
              aria-label="As icons"
              @click="view = 'icons'"
            />
          </UTooltip>
          <UTooltip text="As a list">
            <UButton
              role="radio"
              :aria-checked="view === 'list'"
              icon="i-lucide-list"
              size="xs"
              color="neutral"
              :variant="view === 'list' ? 'soft' : 'ghost'"
              aria-label="As a list"
              @click="view = 'list'"
            />
          </UTooltip>
        </div>
      </template>
      <UTooltip v-if="pastable" :text="pastable">
        <UButton
          icon="i-lucide-clipboard-paste"
          size="xs"
          color="neutral"
          variant="ghost"
          :aria-label="pastable"
          @click="list.paste()"
        />
      </UTooltip>
      <UButton
        icon="i-lucide-plus"
        label="Add files"
        size="xs"
        color="neutral"
        variant="ghost"
        @click="picker?.click()"
      />
    </div>

    <button
      v-if="loaded && !files.length"
      type="button"
      class="flex w-full flex-col items-center gap-1 rounded-lg border border-dashed border-default px-4 py-6 text-sm text-muted transition-colors hover:bg-elevated/50"
      data-testid="folder-files-empty"
      @click="picker?.click()"
    >
      <UIcon name="i-lucide-files" class="size-5 text-dimmed" />
      Drop files here, or click to add them: they stay in this folder, as in Finder.
    </button>

    <UContextMenu v-else-if="files.length" :items="contextItems" :content="keepMovedFocus">
      <!-- As icons: thumbnails in a grid. -->
      <ul
        v-if="view === 'icons'"
        class="grid grid-cols-[repeat(auto-fill,minmax(7.5rem,1fr))] gap-1"
        @contextmenu.capture="list.onContextMenu"
        @keydown="list.onKeydown"
      >
        <li
          v-for="file in sorted"
          :key="file.path"
          :data-name="file.name"
          :data-selected="selected.has(file.name) || undefined"
          :data-cut="cut.has(file.name) || undefined"
          class="group relative flex flex-col items-center gap-1.5 rounded-lg p-2 select-none"
          :class="[
            selected.has(file.name) ? 'bg-primary/15' : 'hover:bg-elevated/70',
            cut.has(file.name) && 'opacity-50',
          ]"
          draggable="true"
          @dragstart="list.onDragStart($event, file)"
          @click="onClick($event, file)"
          @dblclick="list.open(file)"
          @pointerenter="active = file.name"
          @pointerleave="active = null"
          @focusin="active = file.name"
        >
          <div
            data-file-focus
            tabindex="0"
            role="button"
            :aria-label="file.name"
            class="flex h-20 w-full items-center justify-center rounded-md focus-visible:outline-2 focus-visible:outline-primary"
          >
            <!-- A thumbnail, its kind's icon on its corner (as Finder's). -->
            <span v-if="thumbnailOf(file)" class="relative inline-flex max-h-full max-w-full">
              <img
                :src="thumbnailOf(file)!"
                alt=""
                loading="lazy"
                draggable="false"
                class="max-h-20 max-w-full rounded-sm object-contain shadow-sm ring-1 ring-default"
              />
              <!-- eslint-disable-next-line vue/no-v-html -- bundled icon SVG (file-icons.generated.ts) -->
              <span
                class="absolute -bottom-1 -left-1 size-5 drop-shadow-sm [&_svg]:size-full"
                data-testid="thumbnail-kind"
                v-html="fileIconSvg(file.name)"
              />
            </span>
            <!-- eslint-disable-next-line vue/no-v-html -- bundled icon SVG (file-icons.generated.ts) -->
            <span v-else class="size-12 [&_svg]:size-full" v-html="fileIconSvg(file.name)" />
          </div>
          <UInput
            v-if="renaming === file.name"
            v-model="renameValue"
            size="xs"
            aria-label="New name"
            class="w-full"
            data-testid="file-rename"
            @click.stop
            @keydown.enter.prevent="list.commitRename"
            @keydown.esc.prevent.stop="list.cancelRename"
            @blur="list.commitRename"
          />
          <span
            v-else
            class="line-clamp-2 max-w-full rounded px-1 text-center text-xs break-all"
            :class="selected.has(file.name) ? 'bg-primary text-inverted' : 'text-default'"
            :title="`${file.name} · ${formatSize(file.size)} · ${formatDateTime(file.modified)}`"
            >{{ file.name }}</span
          >
          <UDropdownMenu
            v-if="renaming !== file.name && (active === file.name || menuOpen === file.name)"
            :open="menuOpen === file.name"
            :items="list.menu(file)"
            :content="{ align: 'end', ...keepMovedFocus }"
            @update:open="(open) => (menuOpen = open ? file.name : null)"
          >
            <UButton
              icon="i-lucide-ellipsis"
              size="xs"
              color="neutral"
              variant="soft"
              class="absolute end-1 top-1 opacity-0 group-hover:opacity-100 group-has-focus-visible:opacity-100 focus-visible:opacity-100"
              :class="menuOpen === file.name && 'opacity-100'"
              :aria-label="`Actions on ${file.name}`"
              @click.stop
            />
          </UDropdownMenu>
        </li>
      </ul>

      <!-- As a list: a row per file, its columns sorting it. -->
      <div v-else class="overflow-hidden rounded-lg border border-default">
        <div
          class="grid grid-cols-[minmax(0,1fr)_9.5rem_5rem_4.5rem] gap-3 border-b border-default bg-elevated/40 px-3 py-1.5 text-xs text-muted"
          role="row"
        >
          <button
            v-for="column in COLUMNS"
            :key="column.key"
            type="button"
            class="flex items-center gap-1 text-start hover:text-default"
            :class="[
              sort.key === column.key && 'font-medium text-default',
              column.key === 'size' && 'justify-end',
            ]"
            @click="sortBy(column.key)"
          >
            {{ column.label }}
            <UIcon
              v-if="sort.key === column.key"
              :name="sort.descending ? 'i-lucide-chevron-down' : 'i-lucide-chevron-up'"
              class="size-3"
            />
          </button>
        </div>
        <ul
          class="divide-y divide-default/60"
          @contextmenu.capture="list.onContextMenu"
          @keydown="list.onKeydown"
        >
          <li
            v-for="file in sorted"
            :key="file.path"
            :data-name="file.name"
            :data-selected="selected.has(file.name) || undefined"
            :data-cut="cut.has(file.name) || undefined"
            class="group relative grid h-8 grid-cols-[minmax(0,1fr)_9.5rem_5rem_4.5rem] items-center gap-3 px-3 text-sm select-none"
            :class="[
              selected.has(file.name) ? 'bg-primary/15' : 'hover:bg-elevated/60',
              cut.has(file.name) && 'opacity-50',
            ]"
            draggable="true"
            @dragstart="list.onDragStart($event, file)"
            @click="onClick($event, file)"
            @dblclick="list.open(file)"
            @pointerenter="active = file.name"
            @pointerleave="active = null"
            @focusin="active = file.name"
          >
            <div
              data-file-focus
              tabindex="0"
              role="button"
              :aria-label="file.name"
              class="flex min-w-0 items-center gap-2 rounded focus-visible:outline-2 focus-visible:outline-primary"
            >
              <!-- eslint-disable-next-line vue/no-v-html -- bundled icon SVG (file-icons.generated.ts) -->
              <span class="size-4 shrink-0 [&_svg]:size-full" v-html="fileIconSvg(file.name)" />
              <UInput
                v-if="renaming === file.name"
                v-model="renameValue"
                size="xs"
                aria-label="New name"
                class="min-w-0 flex-1"
                data-testid="file-rename"
                @click.stop
                @keydown.enter.prevent="list.commitRename"
                @keydown.esc.prevent.stop="list.cancelRename"
                @blur="list.commitRename"
              />
              <span v-else class="truncate text-default">{{ file.name }}</span>
            </div>
            <span class="truncate text-xs text-muted">{{ formatDateTime(file.modified) }}</span>
            <span class="text-end text-xs text-muted">{{ formatSize(file.size) }}</span>
            <span class="truncate text-xs text-muted">{{ kindOf(file.name) }}</span>
            <UDropdownMenu
              v-if="renaming !== file.name && (active === file.name || menuOpen === file.name)"
              :open="menuOpen === file.name"
              :items="list.menu(file)"
              :content="{ align: 'end', ...keepMovedFocus }"
              @update:open="(open) => (menuOpen = open ? file.name : null)"
            >
              <UButton
                icon="i-lucide-ellipsis"
                size="xs"
                color="neutral"
                variant="soft"
                class="absolute end-1 opacity-0 group-hover:opacity-100 group-has-focus-visible:opacity-100 focus-visible:opacity-100"
                :class="menuOpen === file.name && 'opacity-100'"
                :aria-label="`Actions on ${file.name}`"
                @click.stop
              />
            </UDropdownMenu>
          </li>
        </ul>
      </div>
    </UContextMenu>

    <FileViewer
      v-model:open="viewing"
      :src="viewed && list.url(viewed)"
      :name="viewed?.name ?? ''"
      :description="
        viewed ? `${formatSize(viewed.size)} · ${formatDateTime(viewed.modified)}` : undefined
      "
    />
  </section>
</template>
