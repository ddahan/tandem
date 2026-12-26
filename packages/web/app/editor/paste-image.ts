// An image copied from a web page ("Copy image") comes as its file and as HTML pointing to its
// address on the site. The file is what gets pasted, kept with the note: the address may need
// the site's session, refuse other sites, or go away, and would show as a broken image.
import { Extension, type Editor } from '@tiptap/core'
import { Plugin, PluginKey } from '@tiptap/pm/state'

export interface PasteImageOptions {
  onFiles: (editor: Editor, files: File[]) => void
}

/** Whether pasted HTML is one image and nothing else (not a passage of a page with images). */
export function isImageAlone(html: string): boolean {
  const { body } = new DOMParser().parseFromString(html, 'text/html')
  return body.querySelectorAll('img').length === 1 && !body.textContent?.trim()
}

export const PasteImage = Extension.create<PasteImageOptions>({
  name: 'pasteImage',
  // Before the file handler, which leaves any paste with HTML to the editor.
  priority: 1100,

  addOptions() {
    return { onFiles: () => {} }
  },

  addProseMirrorPlugins() {
    const { onFiles } = this.options
    const editor = this.editor
    return [
      new Plugin({
        key: new PluginKey('pasteImage'),
        props: {
          handlePaste(_view, event) {
            const data = event.clipboardData
            const files = [...(data?.files ?? [])].filter((file) => file.type.startsWith('image/'))
            if (files.length !== 1 || !isImageAlone(data!.getData('text/html'))) return false
            onFiles(editor, files)
            return true
          },
        },
      }),
    ]
  },
})
