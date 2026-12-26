// A list of a node's files, managed as in Finder: the side panel's Files (a note's attachments,
// SideAttachments) and a folder's own files (FolderFiles). Both select files alike (⌘-click,
// ⇧-click, ⌘A: utils/tree-selection), preview them, rename one in place (F2), cut, copy and
// paste them between notes and folders (usePasteboard), download, delete them (for good) and
// drag them onto a page of the tree; each file has a menu (⋯ or a right-click) listing its
// actions with their keys. What differs is the caller's: how files are laid out (the order
// shown, the file next to one for the arrow keys) and what a note does with its links (added on
// upload, taken out on delete, following a rename).
import type { DropdownMenuItem } from '@nuxt/ui'
import { attachmentMarkdown, type Attachment } from '@tandem/shared'
import { onClickOutside } from '@vueuse/core'
import type { MaybeRefOrGetter } from 'vue'
import { previewKindOf } from '~/utils/file-preview'
import { noteFileVersions, shownAddress } from '~/utils/file-versions'
import { filesPrefix } from '~/utils/markdown-paths'
import { clickRow, emptySelection } from '~/utils/tree-selection'
import { FILES_DRAG_TYPE } from '~/composables/usePasteboard'

export interface FileListOptions {
  /** The note or folder the files are of. */
  nodeId: MaybeRefOrGetter<string>
  /** Its path (`Projects/Foo.md`, or `Projects/Box` for a folder): for links to its files. */
  nodePath: MaybeRefOrGetter<string>
  /** A folder's files: nothing links to them, and uploads aren't linked anywhere. */
  folder?: boolean
  /** The element holding the files' rows (`[data-name]`), for focusing one. */
  root: () => HTMLElement | null | undefined
  /** The files in the order shown (default: by name, as read). */
  shown?: () => Attachment[]
  /** The file an arrow key goes to from `name`, as laid out (default: the previous or next one). */
  neighbour?: (name: string, key: string) => string | undefined
  /** A note's: a file added (its Markdown, for the note to link it), deleted, renamed. */
  onInsert?: (markdown: string) => void
  onDeleted?: (attachment: Attachment) => void
  onRenamed?: (from: Attachment, to: Attachment) => void
}

export function useFileList(options: FileListOptions) {
  const api = useApi()
  const showError = useApiErrorToast()
  const confirm = useConfirm()
  const toast = useToast()
  const pasteboard = usePasteboard()
  const tree = useTree()
  const nodeId = () => toValue(options.nodeId)

  const files = ref<Attachment[]>([])
  const loaded = ref(false)
  const shown = () => options.shown?.() ?? files.value

  async function load() {
    const list = await unwrap(api.notes[':id'].attachments.$get({ param: { id: nodeId() } })).catch(
      () => [],
    )
    noteFileVersions(list)
    files.value = list
    loaded.value = true
    const names = new Set(files.value.map((a) => a.name))
    if (selection.value.ids.some((name) => !names.has(name)))
      selection.value = { ...selection.value, ids: selection.value.ids.filter((n) => names.has(n)) }
  }
  onMounted(load)
  useServerEvents((event) => {
    if ((event.type === 'note' && event.id === nodeId()) || event.type === 'resync') void load()
  })

  // --- Selecting -------------------------------------------------------------------------------

  // As in the pages' tree, by name: ⌘-click adds a file or takes it out, ⇧-click selects from the
  // last one clicked, ⌘A all of them; a plain click or Esc lets go.
  const selection = ref(emptySelection())
  const selected = computed(() => new Set(selection.value.ids))
  const cut = computed(() => pasteboard.cutFiles(nodeId()))

  /** What an action on `file` acts on: the selection when it's in it, otherwise itself. */
  function actedOn(file: Attachment): Attachment[] {
    if (!selected.value.has(file.name)) return [file]
    return shown().filter((a) => selected.value.has(a.name))
  }

  /** A click on a file: selects it (and with ⌘ or ⇧, others); whether ⌘ or ⇧ was held. */
  function select(event: MouseEvent, file: Attachment): boolean {
    const result = clickRow(
      selection.value,
      event,
      file.name,
      shown().map((a) => a.name),
      null,
    )
    selection.value = result.selection
    return result.selecting
  }

  function selectOnly(names: string[]) {
    selection.value = { ids: names, anchor: names[0] ?? null }
  }

  function clearSelection() {
    selection.value = emptySelection()
  }

  // A click outside the files lets go of them, as in Finder; not one in a menu or dialog they
  // opened (outside them in the page), nor on the preview.
  onClickOutside(() => options.root(), clearSelection, {
    ignore: ['[role="dialog"]', '[role="menu"]', '[data-reka-popper-content-wrapper]'],
  })

  // --- Previewing, downloading, dragging ----------------------------------------------------------

  // Full screen (FileViewer), when the browser can show the file. `viewed` outlives `viewing` so
  // the viewer keeps its file while it closes.
  const viewed = ref<Attachment | null>(null)
  const viewing = ref(false)
  function preview(file: Attachment) {
    viewed.value = file
    viewing.value = true
  }

  /** Previews the file, or opens it in a new tab when the browser can't show it. */
  function open(file: Attachment) {
    if (previewable(file)) preview(file)
    else window.open(url(file), '_blank', 'noopener')
  }

  function download(list: Attachment[]) {
    for (const file of list) {
      const link = document.createElement('a')
      link.href = url(file)
      link.download = file.name
      link.click()
    }
  }

  // Dragged onto a page of the tree, the file (or those selected) goes there (NoteTree).
  function onDragStart(event: DragEvent, file: Attachment) {
    if (!event.dataTransfer) return
    const names = actedOn(file).map((a) => a.name)
    event.dataTransfer.setData(FILES_DRAG_TYPE, JSON.stringify({ noteId: nodeId(), names }))
    event.dataTransfer.effectAllowed = 'copyMove'
  }

  // --- Renaming ----------------------------------------------------------------------------------

  const renaming = ref<string | null>(null)
  const renameValue = ref('')

  function startRename(file: Attachment) {
    renaming.value = file.name
    renameValue.value = file.name
    // As Finder: the name selected without its extension.
    void nextTick(() => {
      const input = options
        .root()
        ?.querySelector<HTMLInputElement>('input[data-testid="file-rename"]')
      const dot = file.name.lastIndexOf('.')
      input?.focus()
      input?.setSelectionRange(0, dot > 0 ? dot : file.name.length)
    })
  }

  async function commitRename() {
    const name = renaming.value
    renaming.value = null
    const next = renameValue.value.trim()
    const file = files.value.find((a) => a.name === name)
    if (!file || !next || next === name) return
    try {
      const renamed = await unwrap(
        api.notes[':id'].attachments[':name'].$patch({
          param: { id: nodeId(), name: file.name },
          json: { name: next },
        }),
      )
      selection.value = emptySelection()
      options.onRenamed?.(file, renamed)
    } catch (error) {
      showError(error, `Couldn't rename ${file.name}`)
    }
    await load()
    focusFile(next)
  }

  function cancelRename() {
    const name = renaming.value
    renaming.value = null
    if (name) focusFile(name)
  }

  // --- Cut, copy and paste -----------------------------------------------------------------------

  /**
   * Cut or copied: on the pasteboard (for another note's or folder's files), and as links on the
   * clipboard (for a note's text: pasted there, they are copied into that note, or moved when cut).
   */
  function putOnPasteboard(list: Attachment[], isCut: boolean) {
    pasteboard.setFiles(
      nodeId(),
      list.map((f) => f.name),
      isCut,
    )
    void writeClipboard(list)
    toast.add({
      title: `${list.length > 1 ? `${list.length} files` : list[0]!.name} ${isCut ? 'cut' : 'copied'}`,
      description: isCut
        ? 'Paste (⌘V) in another note or folder, or a note’s text, to move them.'
        : 'Paste (⌘V) in a note or folder, or a note’s text.',
      icon: isCut ? 'i-lucide-scissors' : 'i-lucide-copy',
      duration: 2000,
    })
  }

  async function writeClipboard(list: Attachment[]) {
    const prefix = filesPrefix(toValue(options.nodePath))
    const html = list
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
          'text/plain': new Blob([list.map(attachmentMarkdown).join('\n\n')], {
            type: 'text/plain',
          }),
        }),
      ])
    } catch {
      // The browser refused: the pasteboard still pastes them in a note or folder.
    }
  }

  /** Files on the pasteboard this note or folder can take: what pasting does, or '' (none). */
  const pastable = computed(() => {
    const content = pasteboard.content.value
    if (content?.kind !== 'files' || !content.names.length) return ''
    if (content.cut && content.noteId === nodeId()) return ''
    if (!tree.byId.value.has(content.noteId)) return ''
    const what = content.names.length > 1 ? `${content.names.length} files` : content.names[0]!
    return content.cut ? `Move ${what} here` : `Paste ${what}`
  })

  /**
   * Pastes the files copied (copies) or cut (they move, their links leaving their note, and the
   * pasteboard empties); in a note, linked at its end (usePasteboard). They are selected.
   */
  async function paste() {
    if (!pastable.value) return
    try {
      const pasted = await pasteboard.pasteFiles(nodeId())
      selectOnly(pasted.map((f) => f.name))
    } catch (error) {
      showError(error, 'Couldn’t paste')
    }
    await load()
  }

  // --- Deleting ----------------------------------------------------------------------------------

  async function remove(list: Attachment[]) {
    const one = list.length === 1
    const links = options.folder
      ? ''
      : `, and ${one ? 'its' : 'their'} links and images leave the note`
    const confirmed = await confirm({
      title: one ? `Delete ${list[0]!.name}?` : `Delete ${list.length} files?`,
      description: `${one ? 'The file is' : 'The files are'} deleted for good${links}. Deleting is definitive: undo won’t bring ${one ? 'it' : 'them'} back.`,
      confirmLabel: one ? 'Delete the file' : `Delete ${list.length} files`,
      confirmColor: 'error',
      icon: 'i-lucide-trash-2',
    })
    if (!confirmed) return
    selection.value = emptySelection()
    for (const file of list) {
      // The file first: its links leave the note only once it is gone (a failed delete keeps them).
      try {
        await unwrap(
          api.notes[':id'].attachments[':name'].$delete({
            param: { id: nodeId(), name: file.name },
          }),
        )
        options.onDeleted?.(file)
      } catch (error) {
        showError(error, `Couldn't delete ${file.name}`)
      }
    }
    await load()
  }

  // --- Adding --------------------------------------------------------------------------------------

  /** Uploads files from the computer (picked, or dropped); a note links them (`onInsert`). */
  async function upload(chosen: File[] | null | undefined) {
    if (!chosen?.length) return
    const added: string[] = []
    for (const file of chosen) {
      if (
        file.size > 10 * 1024 * 1024 &&
        !(await confirm({
          title: 'Large file',
          description: `${file.name} is over 10 MB. Large files make your data folder (and its sync) heavier.`,
          confirmLabel: options.folder ? 'Add anyway' : 'Attach anyway',
          icon: 'i-lucide-paperclip',
        }))
      ) {
        continue
      }
      try {
        const attachment = await unwrap(
          api.notes[':id'].attachments.$post({ param: { id: nodeId() }, form: { file } }),
        )
        added.push(attachment.name)
        options.onInsert?.(attachmentMarkdown(attachment))
      } catch (error) {
        showError(error, 'Upload failed')
      }
    }
    await load()
    if (options.folder && added.length) selectOnly(added)
  }

  // --- Menu and keys -------------------------------------------------------------------------------

  function menu(file: Attachment): DropdownMenuItem[][] {
    const list = actedOn(file)
    const many = list.length > 1 ? ` ${list.length} files` : ''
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
      list.length > 1
        ? [{ label: `Download${many}`, icon: 'i-lucide-download', onSelect: () => download(list) }]
        : [
            ...(previewable(file)
              ? [
                  {
                    label: 'Preview',
                    icon: 'i-lucide-eye',
                    kbds: ['space'],
                    onSelect: () => preview(file),
                  },
                ]
              : []),
            {
              label: 'Open in a new tab',
              icon: 'i-lucide-external-link',
              onSelect: () => void window.open(url(file), '_blank', 'noopener'),
            },
            { label: 'Download', icon: 'i-lucide-download', onSelect: () => download(list) },
            {
              label: 'Rename',
              icon: 'i-lucide-pencil',
              kbds: ['enter'],
              onSelect: () => startRename(file),
            },
          ],
      [
        {
          label: `Cut${many}`,
          icon: 'i-lucide-scissors',
          kbds: ['meta', 'x'],
          onSelect: () => putOnPasteboard(list, true),
        },
        {
          label: `Copy${many}`,
          icon: 'i-lucide-copy',
          kbds: ['meta', 'c'],
          onSelect: () => putOnPasteboard(list, false),
        },
        ...pasteItem,
      ],
      [
        {
          label: `Delete${many}`,
          icon: 'i-lucide-trash-2',
          color: 'error' as const,
          kbds: ['meta', 'backspace'],
          onSelect: () => void remove(list),
        },
      ],
    ]
  }

  // A right-click opens the menu of the file under the pointer. One menu for the list.
  const contextFile = ref<Attachment | null>(null)
  const contextItems = computed(() => (contextFile.value ? menu(contextFile.value) : []))
  function onContextMenu(event: MouseEvent) {
    const name = (event.target as HTMLElement).closest<HTMLElement>('[data-name]')?.dataset.name
    contextFile.value = files.value.find((a) => a.name === name) ?? null
    if (!contextFile.value) event.stopPropagation()
    // A right-click on a file outside the selection acts on it alone, as in Finder.
    else if (!selected.value.has(contextFile.value.name)) selectOnly([contextFile.value.name])
  }

  /** The file whose ⋯ button shows: under the pointer, focused, or its menu open. */
  const active = ref<string | null>(null)
  const menuOpen = ref<string | null>(null)

  function focusFile(name: string) {
    void nextTick(() =>
      options
        .root()
        ?.querySelector<HTMLElement>(`[data-name="${CSS.escape(name)}"] [data-file-focus]`)
        ?.focus(),
    )
  }

  /**
   * Keys on a focused file, as in Finder: Space previews, Enter (or F2) renames, ⌘X ⌘C ⌘V cut, copy and
   * paste, ⌘A selects all, ⌘⌫ (or Delete) deletes, the arrows go from file to file (⇧ adding to
   * the selection), Esc lets go of the selection. Listed on the Shortcuts page and in the menu.
   */
  function onKeydown(event: KeyboardEvent) {
    // The rename field's own keys (its Enter, which renames, bubbles here once it's gone).
    if (renaming.value || (event.target as HTMLElement).closest('input')) return
    const name = (event.target as HTMLElement).closest<HTMLElement>('[data-name]')?.dataset.name
    const file = files.value.find((a) => a.name === name)
    if (!file) return
    const command = (event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey
    const plain = !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey
    const key = event.key.toLowerCase()
    const handle = (action: () => unknown) => {
      event.preventDefault()
      event.stopPropagation()
      void action()
    }
    if (key === ' ' && plain && previewable(file)) {
      handle(() => preview(file))
    } else if (key === 'f2' || (key === 'enter' && plain)) {
      handle(() => startRename(file))
    } else if (command && (key === 'c' || key === 'x')) {
      handle(() => putOnPasteboard(actedOn(file), key === 'x'))
    } else if (command && key === 'v') {
      handle(paste)
    } else if (command && key === 'a') {
      handle(() => {
        selection.value = { ids: shown().map((a) => a.name), anchor: file.name }
      })
    } else if ((key === 'backspace' && command) || key === 'delete') {
      handle(() => remove(actedOn(file)))
    } else if (key.startsWith('arrow') && !event.metaKey && !event.ctrlKey && !event.altKey) {
      const next = options.neighbour
        ? options.neighbour(file.name, key)
        : arrowNeighbour(shown(), file.name, key)
      if (!next) return
      handle(() => {
        if (event.shiftKey) {
          const ids = new Set(selection.value.ids.length ? selection.value.ids : [file.name])
          ids.add(next)
          selection.value = { ids: [...ids], anchor: selection.value.anchor ?? file.name }
        }
        focusFile(next)
      })
    } else if (key === 'escape' && selection.value.ids.length) {
      handle(() => (selection.value = emptySelection()))
    }
  }

  return {
    files,
    loaded,
    load,
    url,
    selection,
    selected,
    cut,
    actedOn,
    select,
    selectOnly,
    clearSelection,
    viewed,
    viewing,
    previewable,
    preview,
    open,
    download,
    onDragStart,
    renaming,
    renameValue,
    startRename,
    commitRename,
    cancelRename,
    putOnPasteboard,
    pastable,
    paste,
    remove,
    upload,
    menu,
    contextItems,
    onContextMenu,
    active,
    menuOpen,
    focusFile,
    onKeydown,
  }
}

/** ↑ ↓ in a list: the file before or after. */
function arrowNeighbour(list: Attachment[], name: string, key: string): string | undefined {
  if (key !== 'arrowup' && key !== 'arrowdown') return undefined
  const index = list.findIndex((a) => a.name === name) + (key === 'arrowdown' ? 1 : -1)
  return list[index]?.name
}

function escapeHtml(text: string) {
  return text.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;')
}

const url = (file: Attachment) =>
  shownAddress(`/files/${file.path.split('/').map(encodeURIComponent).join('/')}`)

const previewable = (file: Attachment) => previewKindOf(file.name) !== 'none'
