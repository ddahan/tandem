<script setup lang="ts">
// Files attached to the note (its `.assets` folder), in the Items tab's Files, managed as in
// Finder (useFileList: select, preview, rename, cut, copy, paste, download, delete, drag onto a
// page of the tree). A plain click previews a file (FileViewer), when the browser can show it;
// other files open in a new tab (the link). Files are added with the computer's file picker
// (`pick`: the section's + and empty line; dropping them on the note works too), and linked in
// the note (`insert`); deleted ones' links leave the note (`deleted`), a rename's follow
// (`renamed`). Reports how many.
import { formatSize, type Attachment } from '@tandem/shared'
import { fileIconSvg } from '~/utils/file-icons'
import { keepMovedFocus } from '~/utils/menu-focus'

const props = defineProps<{ noteId: string; notePath: string }>()
const emit = defineEmits<{
  insert: [markdown: string]
  /** Deleted for good: its links leave the note, and undo can't bring them back. */
  deleted: [attachment: Attachment]
  /** Renamed: its links follow. */
  renamed: [from: Attachment, to: Attachment]
  count: [count: number]
}>()

const root = useTemplateRef<HTMLElement>('root')
const list = useFileList({
  nodeId: () => props.noteId,
  nodePath: () => props.notePath,
  root: () => root.value,
  onInsert: (markdown) => emit('insert', markdown),
  onDeleted: (attachment) => emit('deleted', attachment),
  onRenamed: (from, to) => emit('renamed', from, to),
})
const {
  files: attachments,
  selected,
  cut,
  renaming,
  renameValue,
  active,
  menuOpen,
  viewed,
  viewing,
  contextItems,
} = list
watch(
  () => attachments.value.length,
  (count) => emit('count', count),
)
watch(list.loaded, () => emit('count', attachments.value.length))

// ⌘ (or Ctrl) and ⇧ select; a plain click previews (⌥-click opens the link).
function onClick(event: MouseEvent, attachment: Attachment) {
  if (list.select(event, attachment)) {
    event.preventDefault()
    return
  }
  if (!list.previewable(attachment) || event.altKey) return
  event.preventDefault()
  list.preview(attachment)
}

// "Click here": the computer's file picker (dropping files on the note is the other way).
const picker = useTemplateRef<HTMLInputElement>('picker')
function picked(event: Event) {
  const input = event.target as HTMLInputElement
  const chosen = [...(input.files ?? [])]
  input.value = ''
  void list.upload(chosen)
}

defineExpose({ pick: () => picker.value?.click(), paste: list.paste, pastable: list.pastable })
</script>

<template>
  <div ref="root" data-testid="side-files">
    <input
      ref="picker"
      type="file"
      multiple
      class="hidden"
      data-testid="attach-input"
      @change="picked"
    />
    <UContextMenu v-if="attachments.length" :items="contextItems" :content="keepMovedFocus">
      <ul class="space-y-0.5" @contextmenu.capture="list.onContextMenu" @keydown="list.onKeydown">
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
          draggable="true"
          @dragstart="list.onDragStart($event, attachment)"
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
            @keydown.enter.prevent="list.commitRename"
            @keydown.esc.prevent.stop="list.cancelRename"
            @blur="list.commitRename"
          />
          <a
            v-else
            :href="list.url(attachment)"
            data-file-focus
            target="_blank"
            rel="noopener"
            draggable="false"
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
            :items="list.menu(attachment)"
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
      :src="viewed && list.url(viewed)"
      :name="viewed?.name ?? ''"
      :description="viewed ? formatSize(viewed.size) : undefined"
    />
  </div>
</template>
