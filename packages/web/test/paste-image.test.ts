// @vitest-environment happy-dom
// An image copied from a web page: its file is taken, not its address; other HTML is left alone.
import { Editor } from '@tiptap/core'
import { Slice } from '@tiptap/pm/model'
import { StarterKit } from '@tiptap/starter-kit'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createExtensions, starterKitOptions } from '../app/editor/extensions'

let current: Editor | null = null
afterEach(() => current?.destroy())

const png = new File(['x'], 'image.png', { type: 'image/png' })

function paste(html: string, files: File[]) {
  const onFiles = vi.fn<(editor: Editor, files: File[], pos: number | null) => void>()
  const editor = new Editor({
    extensions: [StarterKit.configure(starterKitOptions), ...createExtensions({ onFiles })],
  })
  current = editor
  const event = {
    clipboardData: { files, getData: (type: string) => (type === 'text/html' ? html : '') },
    preventDefault: () => {},
    stopPropagation: () => {},
  } as unknown as ClipboardEvent
  const taken = !!editor.view.someProp('handlePaste', (handle) =>
    handle(editor.view, event, Slice.empty),
  )
  return { editor, onFiles, taken }
}

describe('pasting an image', () => {
  it('takes the file of an image copied from a web page, once', () => {
    const { editor, onFiles, taken } = paste(
      '<meta charset="utf-8"><img src="https://example.com/a.png" alt="a.png">',
      [png],
    )
    expect(taken).toBe(true)
    expect(onFiles.mock.calls).toEqual([[editor, [png], null]])
  })

  it('takes an image file alone, once', () => {
    const { onFiles, taken } = paste('', [png])
    expect(taken).toBe(true)
    expect(onFiles).toHaveBeenCalledTimes(1)
  })

  it('leaves a passage with an image, a table, and an image without its file', () => {
    const image = '<img src="https://example.com/a.png">'
    expect(paste(`<p>Text ${image}</p>`, [png]).onFiles).not.toHaveBeenCalled()
    expect(paste('<table><tr><td>1</td></tr></table>', [png]).onFiles).not.toHaveBeenCalled()
    expect(paste(image, []).onFiles).not.toHaveBeenCalled()
  })
})
