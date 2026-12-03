// What was copied or cut in the app, as Finder's pasteboard: pages of the tree, or files of a
// note (from its side panel's Files, or its file cards, chips and images in the editor). One
// thing at a time: copying replaces what was there. ⌘V pastes it where it fits (pages in the
// tree, files in a note or its Files). A cut is done by its paste (pages and files move), which
// empties the pasteboard; until then nothing moves, and what was cut shows dimmed. Kept in the
// browser's storage, so another window of the app pastes it too.
//
// Files go from note to note (or folder) through `transferFiles` (a paste, or a drop on a page of
// the tree), which links them at the end of the note that takes them: through the note's page
// when it is open in this window (`onAttach`: its editor adds them, as it does picked files), on
// the server otherwise. A folder keeps files as Finder does: nothing links them.
import { attachmentMarkdown, type Attachment } from '@tandem/shared'
import { createSharedComposable, StorageSerializers, useLocalStorage } from '@vueuse/core'
import { announce } from '~/composables/useServerEvents'

/** Files dragged from a note's Files (`{ noteId, names }`, JSON): dropped on a page, they go there. */
export const FILES_DRAG_TYPE = 'application/x-tandem-files'

export type PasteboardContent =
  | { kind: 'pages'; ids: string[]; cut: boolean }
  | { kind: 'files'; noteId: string; names: string[]; cut: boolean }

export const usePasteboard = createSharedComposable(() => {
  const content = useLocalStorage<PasteboardContent | null>('tandem-pasteboard', null, {
    serializer: StorageSerializers.object,
  })
  const tree = useTree()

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

  const api = useApi()
  /** The open notes' pages (in this window) that add links themselves, by note id. */
  const attachers = new Map<string, (markdown: string) => void>()

  /** While a note's page is open: links to files given to it go through `append`. */
  function onAttach(noteId: string, append: (markdown: string) => void) {
    attachers.set(noteId, append)
    return () => {
      if (attachers.get(noteId) === append) attachers.delete(noteId)
    }
  }

  /**
   * Copies (or moves) files of note `fromId` into note `toId`, linked at its end. A move takes
   * them, and their links, out of their note (read again if it's open). The files given, or
   * null when it failed (the error is the caller's to show).
   */
  async function transferFiles(
    toId: string,
    fromId: string,
    names: string[],
    move: boolean,
  ): Promise<Attachment[]> {
    const files = await unwrap(
      api.notes[':id'].attachments.transfer.$post({
        param: { id: toId },
        json: { fromId, names, move },
      }),
    )
    if (move && fromId !== toId) announce({ type: 'cards-changed', id: fromId })
    if (tree.byId.value.get(toId)?.kind === 'folder') return files
    const markdown = files.map(attachmentMarkdown).join('\n\n')
    const attach = attachers.get(toId)
    if (attach) attach(markdown)
    else if (files.length && !(move && fromId === toId)) {
      await unwrap(
        api.notes[':id'].append.$post({ param: { id: toId }, json: { content: markdown } }),
      )
    }
    return files
  }

  /** Pastes the files on the pasteboard into note (or folder) `toId`; a cut is done (the pasteboard empties). */
  async function pasteFiles(toId: string): Promise<Attachment[]> {
    const files = content.value
    if (files?.kind !== 'files') return []
    const pasted = await transferFiles(toId, files.noteId, files.names, files.cut)
    if (files.cut) content.value = null
    return pasted
  }

  return {
    onAttach,
    transferFiles,
    pasteFiles,
    content,
    cutPages,
    cutFiles,
    setPages: (ids: string[], cut: boolean) => (content.value = { kind: 'pages', ids, cut }),
    setFiles: (noteId: string, names: string[], cut: boolean) =>
      (content.value = { kind: 'files', noteId, names, cut }),
    clear: () => (content.value = null),
  }
})
