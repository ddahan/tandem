// File cards: a link to an attachment alone in its paragraph is drawn as a card (its thumbnail
// or its file type's icon, big; the link's text as the title; the file's name, size and last
// change under it). The Markdown stays a plain link (`[Signed offer](Note.assets/offer.pdf)`):
// the card is decorations on the paragraph, so nothing changes in the document, its parsing or
// its round-trip, and the title is the link's text, edited in place. A link among other text
// stays a chip (file-chips.ts).
//
// A card behaves as a bookmark card (BookmarkView): a click anywhere on it selects it, framed,
// and opens its menu (`onMenu`: preview, open, download, rename, remove); a double click or
// Space previews it (`onPreview`), as Quick Look does; ⌫ removes it. Its title is edited after
// Rename or F2, as a page in the tree (the cursor in it: clicks then place the cursor there);
// Enter or Esc ends it, the card selected again. Text typed in a card goes in its title (the link), spaces too.
import { Extension } from '@tiptap/core'
import type { Mark, Node as ProseMirrorNode } from '@tiptap/pm/model'
import { NodeSelection, Plugin, PluginKey, TextSelection, type EditorState } from '@tiptap/pm/state'
import { Decoration, DecorationSet, type EditorView } from '@tiptap/pm/view'
import { formatDateTime, formatSize, isImageFile } from '@tandem/shared'
import { isAttachmentHref } from './file-chips'
import { fileIconSvg } from '../utils/file-icons'
import { shownAddress } from '../utils/file-versions'
import { pdfThumbnail } from '../utils/pdf-thumbnail'

/** What a card shows of its file, when the note knows it (one of its own attachments). */
export interface FileCardInfo {
  size: number
  /** Last change (ms). */
  modified: number
}

/** A card's file: its editor address and title (the link's text). */
export interface FileCardFile {
  href: string
  title: string
}

export interface FileCardsOptions {
  /** The file at that editor address, if the note knows it. */
  info: (href: string) => FileCardInfo | undefined
  /** A card's file to preview (nothing without). */
  onPreview: ((file: FileCardFile) => void) | null
  /** A card clicked: its menu, next to its ⋯ button (`anchor`). */
  onMenu: ((card: FileCardMenu) => void) | null
}

/** A card whose menu opens. */
export interface FileCardMenu {
  file: FileCardFile
  /** Its paragraph's position. */
  pos: number
  /** What the menu opens next to: the card's ⋯ button. */
  anchor: HTMLElement
}

/** The file's name, from its address. */
export function fileNameOf(href: string): string {
  const last = href.split(/[?#]/)[0]!.split('/').pop() ?? ''
  try {
    return decodeURIComponent(last)
  } catch {
    return last
  }
}

/**
 * The file a paragraph shows as a card: one link to an attachment and nothing else (spaces
 * aside). Null for any other paragraph.
 */
export function fileCardOf(paragraph: ProseMirrorNode): FileCardFile | null {
  if (paragraph.type.name !== 'paragraph' || !paragraph.childCount) return null
  let href: string | null = null
  let title = ''
  let ok = true
  paragraph.forEach((child) => {
    if (!ok) return
    if (!child.isText) {
      ok = false
      return
    }
    const link = child.marks.find((mark) => mark.type.name === 'link')
    const target = link?.attrs.href as string | undefined
    if (!target) {
      // Spaces around the link don't count.
      if (child.text?.trim()) ok = false
      return
    }
    if (href !== null && target !== href) ok = false
    href = target
    title += child.text ?? ''
  })
  if (!ok || href === null || !isAttachmentHref(href) || !title.trim()) return null
  return { href, title: title.trim() }
}

/** `PDF`, `ZIP`: the file's kind, from its extension. */
function kindOf(name: string): string {
  const dot = name.lastIndexOf('.')
  return dot > 0 ? name.slice(dot + 1).toUpperCase() : 'File'
}

/** The line under the title: the file's name (or its kind, when the title is its name), size and last change. */
export function fileCardDetails(file: FileCardFile, info: FileCardInfo | undefined): string {
  const name = fileNameOf(file.href)
  const parts = [name === file.title ? kindOf(name) : name]
  if (info) parts.push(formatSize(info.size), formatDateTime(info.modified))
  return parts.join(' · ')
}

const isPdf = (name: string) => /\.pdf$/i.test(name)

/** The card's picture: the image itself, a PDF's first page once drawn, or the type's icon. */
function mediaElement(file: FileCardFile, info: FileCardInfo | undefined): HTMLElement {
  const media = document.createElement('span')
  media.className = 'file-card-media'
  media.contentEditable = 'false'
  const name = fileNameOf(file.href)
  const icon = () => {
    media.classList.remove('has-thumbnail')
    media.innerHTML = fileIconSvg(name)
  }
  // Over a thumbnail, its type's icon, small, in its bottom right corner.
  const thumbnail = (image: HTMLImageElement) => {
    const badge = document.createElement('span')
    badge.className = 'file-card-badge'
    badge.innerHTML = fileIconSvg(name)
    media.classList.add('has-thumbnail')
    media.replaceChildren(image, badge)
  }
  if (isImageFile(name)) {
    const image = document.createElement('img')
    image.src = shownAddress(file.href)
    image.alt = ''
    image.loading = 'lazy'
    image.decoding = 'async'
    image.addEventListener('error', icon, { once: true })
    thumbnail(image)
    return media
  }
  icon()
  if (isPdf(name)) {
    // Drawn later, out of the page's opening (pdf.js is loaded the first time).
    pdfThumbnail(file.href, info?.modified ?? 0).then(
      (url) => {
        if (!url) return
        const image = document.createElement('img')
        image.src = url
        image.alt = ''
        thumbnail(image)
      },
      () => {},
    )
  }
  return media
}

function detailsElement(file: FileCardFile, info: FileCardInfo | undefined): HTMLElement {
  const details = document.createElement('span')
  details.className = 'file-card-details'
  details.contentEditable = 'false'
  details.textContent = fileCardDetails(file, info)
  return details
}

/** The ⋯ button, at its right (shown on hover, or selected): a click opens its menu, as any. */
function actionsElement(): HTMLElement {
  const button = document.createElement('span')
  button.className = 'file-card-actions'
  button.contentEditable = 'false'
  button.setAttribute('role', 'button')
  button.setAttribute('aria-label', 'File actions')
  button.innerHTML =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/><circle cx="5" cy="12" r="1"/></svg>'
  return button
}

export const fileCardsKey = new PluginKey<DecorationSet>('fileCards')
/** A transaction's meta: the note's files changed (sizes, dates), cards are drawn again. */
export const FILE_CARDS_REFRESH = 'fileCardsRefresh'

function decorate(doc: ProseMirrorNode, info: FileCardsOptions['info']): DecorationSet {
  const decorations: Decoration[] = []
  doc.descendants((node, pos) => {
    if (node.type.name !== 'paragraph') return !node.isTextblock
    const file = fileCardOf(node)
    if (!file) return false
    const known = info(file.href)
    // Its key changes with what it shows: the same card keeps its picture (no new thumbnail).
    const key = `${file.href}|${known?.size ?? ''}|${known?.modified ?? ''}`
    decorations.push(
      Decoration.node(pos, pos + node.nodeSize, { class: 'file-card' }),
      Decoration.widget(pos + 1, () => mediaElement(file, known), {
        side: -2,
        key: `media|${key}`,
        ignoreSelection: true,
      }),
      Decoration.widget(pos + 1, () => detailsElement(file, known), {
        side: -1,
        key: `details|${key}|${file.title}`,
        ignoreSelection: true,
      }),
      Decoration.widget(pos + 1, actionsElement, {
        side: -3,
        key: 'actions',
        ignoreSelection: true,
      }),
    )
    return false
  })
  return DecorationSet.create(doc, decorations)
}

/** The paragraph position of the card holding the text cursor (its title being edited). */
function renamedCard(state: EditorState): number | null {
  const { selection } = state
  if (!(selection instanceof TextSelection)) return null
  const { $from, $to } = selection
  if ($from.parent !== $to.parent || !fileCardOf($from.parent)) return null
  return $from.before()
}

/**
 * The card a DOM event happened in: its paragraph's position. Not in the title of the card
 * being renamed (clicks there place the cursor).
 */
function cardAt(view: EditorView, target: EventTarget | null): number | null {
  const element = target instanceof Element ? target : null
  const card = element?.closest('.file-card')
  if (!card) return null
  const pos = view.posAtDOM(card, 0) - 1
  const node = pos >= 0 ? view.state.doc.nodeAt(pos) : null
  if (!node || !fileCardOf(node)) return null
  if (element?.closest('.file-card a') && renamedCard(view.state) === pos) return null
  return pos
}

/** Renames a card: its title selected, to type another. */
export function renameFileCard(view: EditorView, pos: number): void {
  const node = view.state.doc.nodeAt(pos)
  if (!node || !fileCardOf(node)) return
  const selection = TextSelection.create(view.state.doc, pos + 1, pos + node.nodeSize - 1)
  view.dispatch(view.state.tr.setSelection(selection).scrollIntoView())
  view.focus()
}

/** The card selected (as a block), if any. */
function selectedCard(state: EditorState): FileCardFile | null {
  const { selection } = state
  return selection instanceof NodeSelection ? fileCardOf(selection.node) : null
}

/** Renaming ends: the card selected again (not a new line, nor the page's Esc). */
function endRename({ editor }: { editor: { state: EditorState; view: EditorView } }): boolean {
  const pos = renamedCard(editor.state)
  if (pos === null) return false
  const { view } = editor
  view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, pos)))
  return true
}

export const FileCards = Extension.create<FileCardsOptions>({
  name: 'fileCards',
  // Before other keys (Space on a selected block would otherwise replace it).
  priority: 1000,

  addKeyboardShortcuts() {
    return {
      Space: ({ editor }) => {
        const file = selectedCard(editor.state)
        if (!file || !this.options.onPreview) return false
        this.options.onPreview(file)
        return true
      },
      // F2 renames a selected card, as a page in the tree.
      F2: ({ editor }) => {
        const { selection } = editor.state
        if (!(selection instanceof NodeSelection) || !fileCardOf(selection.node)) return false
        renameFileCard(editor.view, selection.from)
        return true
      },
      Enter: endRename,
      Escape: endRename,
    }
  },

  addOptions() {
    return { info: () => undefined, onPreview: null, onMenu: null }
  },

  addProseMirrorPlugins() {
    const options = this.options
    const preview = (view: EditorView, pos: number) => {
      const node = view.state.doc.nodeAt(pos)
      const file = node && fileCardOf(node)
      if (file && options.onPreview) options.onPreview(file)
    }
    return [
      new Plugin<DecorationSet>({
        key: fileCardsKey,
        state: {
          init: (_, state) => decorate(state.doc, (href) => options.info(href)),
          apply(tr, set) {
            if (tr.docChanged || tr.getMeta(FILE_CARDS_REFRESH)) {
              return decorate(tr.doc, (href) => options.info(href))
            }
            return set
          },
        },
        props: {
          decorations(state) {
            const set = fileCardsKey.getState(state)
            const pos = renamedCard(state)
            const node = pos === null ? null : state.doc.nodeAt(pos)
            if (!set || pos === null || !node) return set
            // The card being renamed: a text cursor over it.
            return set.add(state.doc, [
              Decoration.node(pos, pos + node.nodeSize, { class: 'is-renamed' }),
            ])
          },
          // Text typed in a card is its title's: a space at its end too (the link extension
          // would end the link there, leaving the rest of the title out of it).
          handleTextInput(view, from, to, text) {
            const $from = view.state.doc.resolve(from)
            if ($from.parent !== view.state.doc.resolve(to).parent) return false
            if (!fileCardOf($from.parent)) return false
            let link: Mark | undefined
            $from.parent.forEach((child) => {
              link ??= child.marks.find((mark) => mark.type.name === 'link')
            })
            if (!link) return false
            const tr = view.state.tr.insertText(text, from, to)
            tr.addMark(from, from + text.length, link).setMeta('preventAutolink', true)
            view.dispatch(tr)
            return true
          },
          handleDOMEvents: {
            mousedown(view, event) {
              if (event.button !== 0) return false
              const pos = cardAt(view, event.target)
              if (pos === null) return false
              event.preventDefault()
              // The second click of a double click: the preview (dblclick), no menu again.
              if (event.detail > 1) return true
              if (view.editable) {
                view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, pos)))
                view.focus()
              }
              const node = view.state.doc.nodeAt(pos)
              const file = node && fileCardOf(node)
              const card = (event.target as Element).closest<HTMLElement>('.file-card')!
              const anchor = card.querySelector<HTMLElement>('.file-card-actions') ?? card
              if (file) options.onMenu?.({ file, pos, anchor })
              return true
            },
            dblclick(view, event) {
              const pos = cardAt(view, event.target)
              if (pos === null) return false
              event.preventDefault()
              preview(view, pos)
              return true
            },
          },
        },
      }),
    ]
  },
})
