// File cards: a link to an attachment alone in its paragraph is drawn as a card (its thumbnail
// or its file type's icon, big; the link's text as the title; the file's name, size and last
// change under it). The Markdown stays a plain link (`[Signed offer](Note.assets/offer.pdf)`):
// the card is decorations on the paragraph, so nothing changes in the document, its parsing or
// its round-trip, and the title is the link's text, edited in place. A link among other text
// stays a chip (file-chips.ts).
//
// Text typed in a card goes in its title (the link), spaces too. A click on the card's picture
// previews the file, a click elsewhere on it (not its title) selects it, as any block (⌫
// deletes it); Space on a selected card, or a double click, previews it too (`onPreview`), as
// Quick Look does.
import { Extension } from '@tiptap/core'
import type { Mark, Node as ProseMirrorNode } from '@tiptap/pm/model'
import { NodeSelection, Plugin, PluginKey, type EditorState } from '@tiptap/pm/state'
import { Decoration, DecorationSet, type EditorView } from '@tiptap/pm/view'
import { formatDateTime, formatSize, isImageFile } from '@tandem/shared'
import { isAttachmentHref } from './file-chips'
import { fileIconSvg } from '../utils/file-icons'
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
  media.title = 'Preview'
  const name = fileNameOf(file.href)
  const icon = () => {
    media.classList.remove('has-thumbnail')
    media.innerHTML = fileIconSvg(name)
  }
  if (isImageFile(name)) {
    const image = document.createElement('img')
    image.src = file.href
    image.alt = ''
    image.loading = 'lazy'
    image.decoding = 'async'
    image.addEventListener('error', icon, { once: true })
    media.classList.add('has-thumbnail')
    media.append(image)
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
        media.classList.add('has-thumbnail')
        media.replaceChildren(image)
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
    )
    return false
  })
  return DecorationSet.create(doc, decorations)
}

/** The card a DOM event happened in, outside its title: its paragraph's position. */
function cardAt(view: EditorView, target: EventTarget | null): number | null {
  const element = target instanceof Element ? target : null
  const card = element?.closest('.file-card')
  if (!card || element?.closest('.file-card a')) return null
  const pos = view.posAtDOM(card, 0) - 1
  const node = pos >= 0 ? view.state.doc.nodeAt(pos) : null
  return node && fileCardOf(node) ? pos : null
}

/** The card selected (as a block), if any. */
function selectedCard(state: EditorState): FileCardFile | null {
  const { selection } = state
  return selection instanceof NodeSelection ? fileCardOf(selection.node) : null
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
    }
  },

  addOptions() {
    return { info: () => undefined, onPreview: null }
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
          decorations: (state) => fileCardsKey.getState(state),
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
              if (event.button !== 0 || event.detail > 1) return false
              const pos = cardAt(view, event.target)
              if (pos === null) return false
              event.preventDefault()
              const onPicture = (event.target as Element).closest('.file-card-media')
              if (onPicture || !view.editable) preview(view, pos)
              else {
                view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, pos)))
                view.focus()
              }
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
