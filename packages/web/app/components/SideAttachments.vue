<script setup lang="ts">
// Files attached to the note (its `.assets` folder), in the Items tab's Files, managed as in
// Finder: open them, view images, add more (`pick`: the computer's file picker, from the
// section's + and empty line; dropping them on the note works too), select several (⌘-click,
// ⇧-click, ⌘A: utils/tree-selection), rename one in place (F2), cut, copy and paste them between
// notes (usePasteboard: pasted files are added at the end of the note), download, and delete them
// (for good, their links and images leaving the note: the note page takes them out, on
// `deleted`; a rename's links follow, on `renamed`). Each row has a menu (⋯ or a right-click).
// Reports how many.
import type { DropdownMenuItem } from '@nuxt/ui'
import { formatSize, type Attachment } from '@tandem/shared'
import { announce } from '~/composables/useServerEvents'
import { fileIconSvg } from '~/utils/file-icons'
import { previewKindOf } from '~/utils/file-preview'
import { filesPrefix } from '~/utils/markdown-paths'
import { keepMovedFocus } from '~/utils/menu-focus'
import { clickRow, emptySelection } from '~/utils/tree-selection'

const props = defineProps<{ noteId: string; notePath: string }>()
const emit = defineEmits<{
  insert: [markdown: string]
  /** Deleted for good: its links leave the note, and undo can't bring them back. */
  deleted: [attachment: Attachment]
  /** Renamed: its links follow. */
  renamed: [from: Attachment, to: Attachment]
  count: [count: number]
}>()
const api = useApi()
const showError = useApiErrorToast()
const confirm = useConfirm()
const toast = useToast()
const pasteboard = usePasteboard()
const tree = useTree()

const attachments = ref<Attachment[]>([])
const load = async () => {
  attachments.value = await unwrap(
    api.notes[':id'].attachments.$get({ param: { id: props.noteId } }),
  ).catch(() => [])
  const names = new Set(attachments.value.map((a) => a.name))
  if (selection.value.ids.some((name) => !names.has(name)))
    selection.value = { ...selection.value, ids: selection.value.ids.filter((n) => names.has(n)) }
  emit('count', attachments.value.length)
}
onMounted(load)
useServerEvents((event) => {
  if ((event.type === 'note' && event.id === props.noteId) || event.type === 'resync') void load()
})

const url = (attachment: Attachment) =>
  `/files/${attachment.path.split('/').map(encodeURIComponent).join('/')}`
const markdownOf = (a: Attachment) =>
  a.isImage ? `![${a.name}](${a.markdownPath})` : `[${a.name}](${a.markdownPath})`

// --- Selecting ---------------------------------------------------------------------------------

// As in the pages' tree, by name: ⌘-click adds a file or takes it out, ⇧-click selects from the
// last one clicked, ⌘A all of them; a plain click or Esc lets go. One file selected counts here
// (no file is "the open one" to start from).
const selection = ref(emptySelection())
const selected = computed(() => new Set(selection.value.ids))
const cut = computed(() => pasteboard.cutFiles(props.noteId))

/** What an action on `attachment` acts on: the selection when it's in it, otherwise itself. */
function actedOn(attachment: Attachment): Attachment[] {
  if (!selected.value.has(attachment.name)) return [attachment]
  return attachments.value.filter((a) => selected.value.has(a.name))
}

// A plain click previews the file full screen (FileViewer, as a file card or a double click on
// an image in the note), when the browser can show it; other files open in a new tab (the link).
// ⌘ (or Ctrl) and ⇧ select. `viewed` outlives `viewing` so the viewer keeps its file while it
// closes.
const viewed = ref<Attachment | null>(null)
const viewing = ref(false)
function onClick(event: MouseEvent, attachment: Attachment) {
  const shown = attachments.value.map((a) => a.name)
  const result = clickRow(selection.value, event, attachment.name, shown, null)
  selection.value = result.selection
  if (result.selecting) {
    event.preventDefault()
    return
  }
  if (previewKindOf(attachment.name) === 'none' || event.altKey) return
  event.preventDefault()
  preview(attachment)
}

function preview(attachment: Attachment) {
  viewed.value = attachment
  viewing.value = true
}

function download(files: Attachment[]) {
  for (const file of files) {
    const link = document.createElement('a')
    link.href = url(file)
    link.download = file.name
    link.click()
  }
}

// --- Renaming ------------------------------------------------------------------------------

const renaming = ref<string | null>(null)
const renameValue = ref('')

function startRename(attachment: Attachment) {
  renaming.value = attachment.name
  renameValue.value = attachment.name
  // As Finder: the name selected without its extension.
  void nextTick(() => {
    const input = document.querySelector<HTMLInputElement>('input[data-testid="file-rename"]')
    const dot = attachment.name.lastIndexOf('.')
    input?.focus()
    input?.setSelectionRange(0, dot > 0 ? dot : attachment.name.length)
  })
}

async function commitRename() {
  const name = renaming.value
  renaming.value = null
  const next = renameValue.value.trim()
  const attachment = attachments.value.find((a) => a.name === name)
  if (!attachment || !next || next === name) return
  try {
    const renamed = await unwrap(
      api.notes[':id'].attachments[':name'].$patch({
        param: { id: props.noteId, name: attachment.name },
        json: { name: next },
      }),
    )
    selection.value = emptySelection()
    emit('renamed', attachment, renamed)
  } catch (error) {
    showError(error, `Couldn't rename ${attachment.name}`)
  }
  await load()
  focusRow(next)
}

function cancelRename() {
  const name = renaming.value
  renaming.value = null
  if (name) focusRow(name)
}

// --- Cut, copy and paste -------------------------------------------------------------------

/**
 * Cut or copied: on the pasteboard (for another note's Files), and as links on the clipboard
 * (for a note's text: pasted there, they are copied into that note, or moved when cut).
 */
function putOnPasteboard(files: Attachment[], isCut: boolean) {
  pasteboard.setFiles(
    props.noteId,
    files.map((f) => f.name),
    isCut,
  )
  void writeClipboard(files)
  toast.add({
    title: `${files.length > 1 ? `${files.length} files` : files[0]!.name} ${isCut ? 'cut' : 'copied'}`,
    description: isCut
      ? 'Paste (⌘V) in another note’s Files or text to move them.'
      : 'Paste (⌘V) in a note’s Files or text.',
    icon: isCut ? 'i-lucide-scissors' : 'i-lucide-copy',
    duration: 2000,
  })
}

function escapeHtml(text: string) {
  return text.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;')
}

async function writeClipboard(files: Attachment[]) {
  const prefix = filesPrefix(props.notePath)
  const html = files
    .map((f) => {
      const src = escapeHtml(`${prefix}${f.markdownPath}`)
      return f.isImage
        ? `<p><img src="${src}" alt="${escapeHtml(f.name)}"></p>`
        : `<p><a href="${src}">${escapeHtml(f.name)}</a></p>`
    })
    .join('')
  try {
    await navigator.clipboard.write([
      new ClipboardItem({
        'text/html': new Blob([html], { type: 'text/html' }),
        'text/plain': new Blob([files.map(markdownOf).join('\n\n')], { type: 'text/plain' }),
      }),
    ])
  } catch {
    // The browser refused: the pasteboard still pastes them in a note's Files.
  }
}

/** Files on the pasteboard this note can take: what pasting does, or '' (none). */
const pastable = computed(() => {
  const content = pasteboard.content.value
  if (content?.kind !== 'files' || !content.names.length) return ''
  if (content.cut && content.noteId === props.noteId) return ''
  if (!tree.byId.value.has(content.noteId)) return ''
  const what = content.names.length > 1 ? `${content.names.length} files` : content.names[0]!
  return content.cut ? `Move ${what} here` : `Paste ${what}`
})

/**
 * Pastes the files copied (copies) or cut (they move, their links leaving their note, and the
 * pasteboard empties): added at the end of the note, as picked files are.
 */
async function paste() {
  const content = pasteboard.content.value
  if (!pastable.value || content?.kind !== 'files') return
  try {
    const files = await unwrap(
      api.notes[':id'].attachments.transfer.$post({
        param: { id: props.noteId },
        json: { fromId: content.noteId, names: content.names, move: content.cut },
      }),
    )
    if (content.cut) {
      pasteboard.clear()
      // That note's text changed on the server (its links left it): read it again if it's open.
      announce({ type: 'cards-changed', id: content.noteId })
    }
    emit('insert', files.map(markdownOf).join('\n\n'))
    selection.value = { ids: files.map((f) => f.name), anchor: files[0]?.name ?? null }
  } catch (error) {
    showError(error, 'Couldn’t paste')
  }
  await load()
}

defineExpose({ pick: () => picker.value?.click(), paste, pastable })

// --- Deleting ------------------------------------------------------------------------------

async function remove(files: Attachment[]) {
  const one = files.length === 1
  const confirmed = await confirm({
    title: one ? `Delete ${files[0]!.name}?` : `Delete ${files.length} files?`,
    description: `${one ? 'The file is' : 'The files are'} deleted for good, and ${one ? 'its' : 'their'} links and images leave the note. Deleting is definitive: undo won’t bring ${one ? 'it' : 'them'} back.`,
    confirmLabel: one ? 'Delete the file' : `Delete ${files.length} files`,
    confirmColor: 'error',
    icon: 'i-lucide-trash-2',
  })
  if (!confirmed) return
  selection.value = emptySelection()
  for (const attachment of files) {
    // The file first: its links leave the note only once it is gone (a failed delete keeps them).
    try {
      await unwrap(
        api.notes[':id'].attachments[':name'].$delete({
          param: { id: props.noteId, name: attachment.name },
        }),
      )
      emit('deleted', attachment)
    } catch (error) {
      showError(error, `Couldn't delete ${attachment.name}`)
    }
  }
  await load()
}

// --- Menu and keys -------------------------------------------------------------------------

function menu(attachment: Attachment): DropdownMenuItem[][] {
  const files = actedOn(attachment)
  const many = files.length > 1 ? ` ${files.length} files` : ''
  const pasteItem: DropdownMenuItem[] = pastable.value
    ? [
        {
          label: pastable.value,
          icon: 'i-lucide-clipboard-paste',
          kbds: ['meta', 'v'],
          onSelect: paste,
        },
      ]
    : []
  return [
    files.length > 1
      ? [{ label: `Download${many}`, icon: 'i-lucide-download', onSelect: () => download(files) }]
      : [
          ...(previewKindOf(attachment.name) === 'none'
            ? []
            : [
                {
                  label: 'Preview',
                  icon: 'i-lucide-eye',
                  kbds: ['space'],
                  onSelect: () => preview(attachment),
                },
              ]),
          {
            label: 'Open in a new tab',
            icon: 'i-lucide-external-link',
            onSelect: () => void window.open(url(attachment), '_blank', 'noopener'),
          },
          { label: 'Download', icon: 'i-lucide-download', onSelect: () => download(files) },
          {
            label: 'Rename',
            icon: 'i-lucide-pencil',
            kbds: ['F2'],
            onSelect: () => startRename(attachment),
          },
        ],
    [
      {
        label: `Cut${many}`,
        icon: 'i-lucide-scissors',
        kbds: ['meta', 'x'],
        onSelect: () => putOnPasteboard(files, true),
      },
      {
        label: `Copy${many}`,
        icon: 'i-lucide-copy',
        kbds: ['meta', 'c'],
        onSelect: () => putOnPasteboard(files, false),
      },
      ...pasteItem,
    ],
    [
      {
        label: `Delete${many}`,
        icon: 'i-lucide-trash-2',
        color: 'error' as const,
        kbds: ['meta', 'backspace'],
        onSelect: () => void remove(files),
      },
    ],
  ]
}

// A right-click opens the menu of the file under the pointer. One menu for the list.
const contextFile = ref<Attachment | null>(null)
const contextItems = computed(() => (contextFile.value ? menu(contextFile.value) : []))
function onContextMenu(event: MouseEvent) {
  const name = (event.target as HTMLElement).closest<HTMLElement>('[data-name]')?.dataset.name
  contextFile.value = attachments.value.find((a) => a.name === name) ?? null
  if (!contextFile.value) event.stopPropagation()
}

/** The row whose ⋯ button shows: under the pointer, focused, or its menu open. */
const active = ref<string | null>(null)
const menuOpen = ref<string | null>(null)

function focusRow(name: string) {
  void nextTick(() =>
    document
      .querySelector<HTMLElement>(`[data-testid="side-files"] [data-name="${CSS.escape(name)}"] a`)
      ?.focus(),
  )
}

/**
 * Keys on a focused file, as in Finder: Space previews, F2 renames, ⌘X ⌘C ⌘V cut, copy and
 * paste, ⌘A selects all, ⌘⌫ (or Delete) deletes, ↑ ↓ go from file to file, Esc lets go of the
 * selection. Listed on the Shortcuts page and in the row's menu.
 */
function onKeydown(event: KeyboardEvent) {
  if (renaming.value) return
  const name = (event.target as HTMLElement).closest<HTMLElement>('[data-name]')?.dataset.name
  const attachment = attachments.value.find((a) => a.name === name)
  if (!attachment) return
  const command = (event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey
  const plain = !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey
  const key = event.key.toLowerCase()
  const handle = (action: () => unknown) => {
    event.preventDefault()
    event.stopPropagation()
    void action()
  }
  if (key === ' ' && plain && previewKindOf(attachment.name) !== 'none') {
    handle(() => preview(attachment))
  } else if (key === 'f2') {
    handle(() => startRename(attachment))
  } else if (command && (key === 'c' || key === 'x')) {
    handle(() => putOnPasteboard(actedOn(attachment), key === 'x'))
  } else if (command && key === 'v') {
    handle(paste)
  } else if (command && key === 'a') {
    handle(() => {
      selection.value = { ids: attachments.value.map((a) => a.name), anchor: attachment.name }
    })
  } else if ((key === 'backspace' && command) || key === 'delete') {
    handle(() => remove(actedOn(attachment)))
  } else if ((key === 'arrowdown' || key === 'arrowup') && plain) {
    const index = attachments.value.indexOf(attachment) + (key === 'arrowdown' ? 1 : -1)
    const next = attachments.value[index]
    if (next) handle(() => focusRow(next.name))
  } else if (key === 'escape' && selection.value.ids.length) {
    handle(() => (selection.value = emptySelection()))
  }
}

// --- Adding ------------------------------------------------------------------------------------

// "Click here": the computer's file picker (dropping files on the note is the other way).
const picker = useTemplateRef<HTMLInputElement>('picker')
function picked(event: Event) {
  const input = event.target as HTMLInputElement
  const chosen = [...(input.files ?? [])]
  input.value = ''
  void upload(chosen)
}

async function upload(chosen: File[] | null | undefined) {
  if (!chosen?.length) return
  for (const file of chosen) {
    if (
      file.size > 10 * 1024 * 1024 &&
      !(await confirm({
        title: 'Large file',
        description: `${file.name} is over 10 MB. Large files make your data folder (and its sync) heavier.`,
        confirmLabel: 'Attach anyway',
        icon: 'i-lucide-paperclip',
      }))
    ) {
      continue
    }
    try {
      const attachment = await unwrap(
        api.notes[':id'].attachments.$post({ param: { id: props.noteId }, form: { file } }),
      )
      emit('insert', markdownOf(attachment))
    } catch (error) {
      showError(error, 'Upload failed')
    }
  }
  await load()
}
</script>

<template>
  <div data-testid="side-files">
    <input
      ref="picker"
      type="file"
      multiple
      class="hidden"
      data-testid="attach-input"
      @change="picked"
    />
    <UContextMenu v-if="attachments.length" :items="contextItems" :content="keepMovedFocus">
      <ul class="space-y-0.5" @contextmenu.capture="onContextMenu" @keydown="onKeydown">
        <li
          v-for="attachment in attachments"
          :key="attachment.path"
          :data-name="attachment.name"
          :data-selected="selected.has(attachment.name) || undefined"
          :data-cut="cut.has(attachment.name) || undefined"
          class="group relative flex h-7 items-center gap-2 rounded-md px-2 transition-colors duration-[120ms]"
          :class="[
            selected.has(attachment.name) ? 'bg-primary/20 text-highlighted' : 'hover:bg-accented',
            cut.has(attachment.name) && 'opacity-50',
          ]"
          @pointerenter="active = attachment.name"
          @pointerleave="active = null"
          @focusin="active = attachment.name"
        >
          <!-- eslint-disable-next-line vue/no-v-html -- bundled icon SVG (file-icons.generated.ts) -->
          <span
            class="size-4 shrink-0 [&_svg]:size-full"
            data-testid="file-icon"
            v-html="fileIconSvg(attachment.name)"
          />
          <UInput
            v-if="renaming === attachment.name"
            v-model="renameValue"
            size="xs"
            aria-label="New name"
            class="min-w-0 flex-1"
            data-testid="file-rename"
            @keydown.enter.prevent="commitRename"
            @keydown.esc.prevent.stop="cancelRename"
            @blur="commitRename"
          />
          <a
            v-else
            :href="url(attachment)"
            target="_blank"
            rel="noopener"
            class="min-w-0 flex-1 truncate text-sm text-default select-none focus-visible:outline-none"
            @click="(event) => onClick(event, attachment)"
            >{{ attachment.name }}</a
          >
          <span
            class="shrink-0 text-xs text-dimmed group-hover:opacity-0 group-has-focus-visible:opacity-0"
            >{{ formatSize(attachment.size) }}</span
          >
          <!-- On hover (or focus), in the size's place: made only then. -->
          <UDropdownMenu
            v-if="
              renaming !== attachment.name &&
              (active === attachment.name || menuOpen === attachment.name)
            "
            :open="menuOpen === attachment.name"
            :items="menu(attachment)"
            :content="{ align: 'end', ...keepMovedFocus }"
            @update:open="(open) => (menuOpen = open ? attachment.name : null)"
          >
            <UButton
              icon="i-lucide-ellipsis"
              size="xs"
              color="neutral"
              variant="ghost"
              class="absolute end-1 opacity-0 group-hover:opacity-100 group-has-focus-visible:opacity-100 focus-visible:opacity-100"
              :class="menuOpen === attachment.name && 'opacity-100'"
              :aria-label="`Actions on ${attachment.name}`"
            />
          </UDropdownMenu>
        </li>
      </ul>
    </UContextMenu>

    <FileViewer
      v-model:open="viewing"
      :src="viewed && url(viewed)"
      :name="viewed?.name ?? ''"
      :description="viewed ? formatSize(viewed.size) : undefined"
    />
  </div>
</template>
