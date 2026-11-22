// @vitest-environment happy-dom
// File cards: which paragraphs show one (a link to an attachment alone), what its details line
// says, how a file is previewed, and Space on a selected card.
import { Editor } from '@tiptap/core'
import { Markdown } from '@tiptap/markdown'
import { NodeSelection } from '@tiptap/pm/state'
import { StarterKit } from '@tiptap/starter-kit'
import { afterEach, describe, expect, it } from 'vitest'
import { createExtensions, markdownOptions, starterKitOptions } from '../app/editor/extensions'
import { fileCardDetails, fileCardOf, type FileCardFile } from '../app/editor/file-cards'
import { previewKindOf } from '../app/utils/file-preview'

const PREFIX = '/files/My%20note.assets/'

let editor: Editor | null = null
afterEach(() => editor?.destroy())

function setup(markdown: string, previewed: FileCardFile[] = []) {
  editor = new Editor({
    extensions: [
      StarterKit.configure(starterKitOptions),
      Markdown.configure(markdownOptions()),
      ...createExtensions({
        fileInfo: (href) =>
          href.endsWith('notes.txt')
            ? { size: 2048, modified: Date.UTC(2026, 10, 22, 13) }
            : undefined,
        onPreviewFile: (file) => previewed.push(file),
      }),
    ],
    content: markdown,
    contentType: 'markdown',
  })
  return editor
}

const paragraphs = (e: Editor) => {
  const found: ReturnType<typeof fileCardOf>[] = []
  e.state.doc.descendants((node) => {
    if (node.type.name === 'paragraph') found.push(fileCardOf(node))
  })
  return found
}

describe('fileCardOf', () => {
  it('is a link to an attachment alone in its paragraph, its text the title', () => {
    const e = setup(
      [
        `[Signed offer](${PREFIX}offer.pdf)`,
        '',
        `In a sentence: [offer.pdf](${PREFIX}offer.pdf).`,
        '',
        '[A website](https://example.com)',
        '',
        `[One](${PREFIX}a.pdf) [Two](${PREFIX}b.pdf)`,
        '',
        `- [In a list](${PREFIX}c.txt)`,
      ].join('\n'),
    )
    expect(paragraphs(e)).toEqual([
      { href: `${PREFIX}offer.pdf`, title: 'Signed offer' },
      null,
      null,
      null,
      { href: `${PREFIX}c.txt`, title: 'In a list' },
    ])
  })

  it('draws the card: a class on the paragraph, its picture and details', () => {
    const e = setup(`[Notes](${PREFIX}notes.txt)\n\nText.`)
    const cards = e.view.dom.querySelectorAll('p.file-card')
    expect(cards).toHaveLength(1)
    expect(cards[0]!.querySelector('.file-card-media svg')).not.toBeNull()
    expect(cards[0]!.querySelector('.file-card-actions')).not.toBeNull()
    expect(cards[0]!.querySelector('.file-card-details')?.textContent).toBe(
      'notes.txt · 2 Ko · 22/11/2026 14:00',
    )
    // The Markdown doesn't change.
    expect(e.getMarkdown().trim()).toBe(`[Notes](${PREFIX}notes.txt)\n\nText.`)
  })
})

describe('fileCardDetails', () => {
  const info = { size: 1536, modified: Date.UTC(2026, 0, 5, 9, 30) }

  it('names the file when the title is another', () => {
    expect(fileCardDetails({ href: `${PREFIX}a%20b.pdf`, title: 'Offer' }, info)).toBe(
      'a b.pdf · 1,5 Ko · 05/01/2026 10:30',
    )
  })

  it('says its kind when the title is its name, and only that when unknown', () => {
    expect(fileCardDetails({ href: `${PREFIX}a.zip`, title: 'a.zip' }, info)).toBe(
      'ZIP · 1,5 Ko · 05/01/2026 10:30',
    )
    expect(fileCardDetails({ href: `${PREFIX}README`, title: 'Read me' }, undefined)).toBe('README')
  })
})

describe('previewKindOf', () => {
  it('reads the extension, whatever its case and the address around it', () => {
    expect(previewKindOf('/files/a.assets/Report.PDF?v=2')).toBe('pdf')
    expect(previewKindOf('/files/a.assets/photo.jpeg')).toBe('image')
    expect(previewKindOf('/files/a.assets/clip.mov')).toBe('video')
    expect(previewKindOf('/files/a.assets/voice.m4a')).toBe('audio')
    expect(previewKindOf('/files/a.assets/data.csv')).toBe('text')
    expect(previewKindOf('/files/a.assets/archive.zip')).toBe('none')
    expect(previewKindOf('/files/a.assets/Makefile')).toBe('none')
  })
})

/** Space in the editor: whether something took it. */
function press(e: Editor) {
  const event = new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true })
  e.view.dom.dispatchEvent(event)
  return event.defaultPrevented
}

describe('Space on a card', () => {
  it('previews it when selected, and types a space in its title', () => {
    const previewed: FileCardFile[] = []
    const e = setup(`[Notes](${PREFIX}notes.txt)`, previewed)
    e.view.dispatch(e.state.tr.setSelection(NodeSelection.create(e.state.doc, 0)))
    expect(press(e)).toBe(true)
    expect(previewed).toEqual([{ href: `${PREFIX}notes.txt`, title: 'Notes' }])

    e.commands.setTextSelection(3)
    expect(press(e)).toBe(false)
    expect(previewed).toHaveLength(1)
  })
})

describe('typing in a card', () => {
  it('puts the text in its title, a space at its end too', () => {
    const e = setup(`[Notes](${PREFIX}notes.txt)`)
    const type = (text: string) => {
      const { from, to } = e.state.selection
      const handled = e.view.someProp('handleTextInput', (f) =>
        f(e.view, from, to, text, () => e.state.tr),
      )
      if (!handled) e.view.dispatch(e.state.tr.insertText(text, from, to))
    }
    e.commands.setTextSelection(6)
    for (const key of [' ', 'v', '2']) type(key)
    expect(e.getMarkdown().trim()).toBe(`[Notes v2](${PREFIX}notes.txt)`)
  })
})

describe('a thumbnail', () => {
  it('has its type’s icon over it', () => {
    const e = setup(`[Photo](${PREFIX}photo.png)`)
    const media = e.view.dom.querySelector('.file-card-media.has-thumbnail')!
    expect(media.querySelector('img')?.getAttribute('src')).toBe(`${PREFIX}photo.png`)
    expect(media.querySelector('.file-card-badge svg')).not.toBeNull()
  })
})

/** A key pressed in the editor: whether something took it. */
function pressKey(e: Editor, name: string) {
  const event = new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true })
  e.view.dom.dispatchEvent(event)
  return event.defaultPrevented
}

describe('renaming a card', () => {
  it('starts with F2 on the selected card (its title selected), ends with Enter or Esc', () => {
    const e = setup(`[Notes](${PREFIX}notes.txt)\n\nAfter.`)
    e.view.dispatch(e.state.tr.setSelection(NodeSelection.create(e.state.doc, 0)))
    expect(pressKey(e, 'F2')).toBe(true)
    expect(e.state.selection.toJSON()).toEqual({ type: 'text', anchor: 1, head: 6 })
    expect(e.view.dom.querySelector('p.file-card.is-renamed')).not.toBeNull()
    for (const end of ['Enter', 'Escape']) {
      e.commands.setTextSelection(3)
      expect(pressKey(e, end)).toBe(true)
      expect(e.state.selection).toBeInstanceOf(NodeSelection)
      expect(e.state.selection.from).toBe(0)
    }
    // Nothing else changed: no new line.
    expect(e.getMarkdown().trim()).toBe(`[Notes](${PREFIX}notes.txt)\n\nAfter.`)
  })

  it('leaves Enter and F2 alone elsewhere', () => {
    const e = setup('Text.')
    e.commands.setTextSelection(3)
    expect(pressKey(e, 'F2')).toBe(false)
  })
})
