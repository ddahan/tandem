<script setup lang="ts">
// A file previewed full screen, as Quick Look does: an image as large as the window lets it be
// (not cropped or stretched), a PDF in the browser's viewer (its pages scrolled, zoomed,
// searched), a video or a sound with its player, a text file as text. Other files say they
// can't be previewed. From a double click on an image, a file card (Space, a click on its
// picture), or a click in the side panel's Files. Esc, Space, the close button or a click
// around an image closes it; other buttons open the file in a new tab, or download it.
import { useEventListener } from '@vueuse/core'
import { fileIconSvg } from '~/utils/file-icons'
import { previewKindOf } from '~/utils/file-preview'

const props = defineProps<{
  /** Its address (`/files/…`, or any image's). Null: nothing shown. */
  src: string | null
  /** Its name, the viewer's title (a card's title). */
  name: string
  /** Under the name (its file's name, size). */
  description?: string
}>()
const open = defineModel<boolean>('open', { required: true })

const kind = computed(() => (props.src ? previewKindOf(props.src) : 'none'))

// A text file's text, read when shown (the first 1 MB: enough to read, not to stall the page).
const TEXT_LIMIT = 1024 * 1024
const text = ref<string | null>(null)
const textCut = ref(false)
watch(
  [() => props.src, open],
  async ([src, isOpen]) => {
    if (!isOpen || !src || kind.value !== 'text') return
    text.value = null
    try {
      const response = await fetch(src)
      const body = await response.text()
      if (props.src !== src) return
      textCut.value = body.length > TEXT_LIMIT
      text.value = body.slice(0, TEXT_LIMIT)
    } catch {
      text.value = ''
    }
  },
  { immediate: true },
)

// The viewer takes the focus itself, not its first button: that button's tooltip would show.
function focusViewer(event: Event) {
  event.preventDefault()
  ;(event.target as HTMLElement).focus()
}

// A click around the image (not on it) closes, as a click outside a window would.
function closeOutside(event: MouseEvent) {
  if (event.target === event.currentTarget) open.value = false
}

// Space closes it, as it opened it (Quick Look). Not in a player or a PDF (their own keys), nor
// for the press that opened it (it reaches the document once the viewer is open), nor held.
let openedAt = 0
watch(open, (isOpen) => {
  if (isOpen) openedAt = performance.now()
})
useEventListener(document, 'keydown', (event: KeyboardEvent) => {
  if (!open.value || event.key !== ' ' || event.metaKey || event.ctrlKey || event.altKey) return
  if (event.repeat || event.timeStamp <= openedAt) return
  const target = event.target as HTMLElement
  if (target.closest('video, audio, iframe, button, a, input, textarea')) return
  event.preventDefault()
  open.value = false
})

const label = computed(() => props.name || 'File')
const fileName = computed(() => {
  const last = props.src?.split(/[?#]/)[0]?.split('/').pop() ?? ''
  try {
    return decodeURIComponent(last)
  } catch {
    return last
  }
})
</script>

<template>
  <UModal
    v-model:open="open"
    fullscreen
    :title="label"
    :description="description"
    :content="{ onOpenAutoFocus: focusViewer }"
    :ui="{
      header: 'min-h-0 py-2.5 sm:py-2.5',
      body: 'flex min-h-0 p-0 sm:p-0',
      close: 'static',
    }"
    data-testid="file-viewer"
  >
    <!-- Its close button in the header's row, after these: all centered on it. -->
    <template #actions>
      <UTooltip v-if="src" text="Download">
        <UButton
          :to="src"
          external
          :download="fileName"
          icon="i-lucide-download"
          color="neutral"
          variant="ghost"
          aria-label="Download"
          class="ms-auto"
        />
      </UTooltip>
      <UTooltip v-if="src" text="Open in a new tab">
        <UButton
          :to="src"
          external
          target="_blank"
          icon="i-lucide-external-link"
          color="neutral"
          variant="ghost"
          aria-label="Open in a new tab"
        />
      </UTooltip>
    </template>
    <template #body>
      <div
        v-if="kind === 'image'"
        class="flex size-full items-center justify-center p-3 sm:p-6"
        @click="closeOutside"
      >
        <img
          v-if="src"
          :src="src"
          :alt="label"
          class="max-h-full max-w-full object-contain"
          data-testid="image-preview"
        />
      </div>
      <iframe
        v-else-if="kind === 'pdf' && src"
        :src="src"
        :title="label"
        class="size-full border-0 bg-elevated"
        data-testid="pdf-preview"
      />
      <div
        v-else-if="kind === 'video' && src"
        class="flex size-full items-center justify-center bg-black p-3 sm:p-6"
        @click="closeOutside"
      >
        <video :src="src" controls autoplay class="max-h-full max-w-full" />
      </div>
      <div
        v-else-if="kind === 'audio' && src"
        class="flex size-full items-center justify-center p-6"
        @click="closeOutside"
      >
        <audio :src="src" controls autoplay class="w-full max-w-xl" />
      </div>
      <div v-else-if="kind === 'text'" class="size-full overflow-auto" data-testid="text-preview">
        <pre
          v-if="text !== null"
          class="min-h-full p-4 font-mono text-sm whitespace-pre-wrap text-default sm:p-6">{{ text }}<template v-if="textCut">
…</template></pre>
      </div>
      <div
        v-else
        class="flex size-full flex-col items-center justify-center gap-3 p-6 text-center text-muted"
        data-testid="no-preview"
      >
        <!-- eslint-disable-next-line vue/no-v-html -- bundled icon SVG (file-icons.generated.ts) -->
        <span class="size-20 [&_svg]:size-full" v-html="fileIconSvg(fileName)" />
        <p class="text-sm">This file can't be previewed here.</p>
        <div class="flex gap-2">
          <UButton
            v-if="src"
            :to="src"
            external
            :download="fileName"
            label="Download"
            icon="i-lucide-download"
            color="neutral"
            variant="outline"
          />
        </div>
      </div>
    </template>
  </UModal>
</template>
