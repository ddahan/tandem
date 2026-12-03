// What was copied or cut in the app, as Finder's pasteboard: pages of the tree, or files of a
// note (from its side panel's Files, or its file cards, chips and images in the editor). One
// thing at a time: copying replaces what was there. ⌘V pastes it where it fits (pages in the
// tree, files in a note or its Files). A cut is done by its paste (pages and files move), which
// empties the pasteboard; until then nothing moves, and what was cut shows dimmed. Kept in the
// browser's storage, so another window of the app pastes it too.
import { createSharedComposable, StorageSerializers, useLocalStorage } from '@vueuse/core'

export type PasteboardContent =
  | { kind: 'pages'; ids: string[]; cut: boolean }
  | { kind: 'files'; noteId: string; names: string[]; cut: boolean }

export const usePasteboard = createSharedComposable(() => {
  const content = useLocalStorage<PasteboardContent | null>('tandem-pasteboard', null, {
    serializer: StorageSerializers.object,
  })

  /** The pages cut, waiting for their paste (dimmed in the tree). */
  const cutPages = computed(
    () => new Set(content.value?.kind === 'pages' && content.value.cut ? content.value.ids : []),
  )

  /** The files of note `noteId` cut, waiting for their paste (dimmed in its Files). */
  function cutFiles(noteId: string): Set<string> {
    const files = content.value
    return new Set(
      files?.kind === 'files' && files.cut && files.noteId === noteId ? files.names : [],
    )
  }

  return {
    content,
    cutPages,
    cutFiles,
    setPages: (ids: string[], cut: boolean) => (content.value = { kind: 'pages', ids, cut }),
    setFiles: (noteId: string, names: string[], cut: boolean) =>
      (content.value = { kind: 'files', noteId, names, cut }),
    clear: () => (content.value = null),
  }
})
