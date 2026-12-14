// Databases in a note: a block naming a database whose data lives in SQLite (see
// @tandem/shared's databases.ts). In Markdown, a fenced block with only the id:
//
//   ```database
//   id: Kx3fq9P2mZ0a
//   ```
//
// One unit in the text (an atom: selected, moved, deleted whole); its table is drawn by
// `DatabaseView.vue`, added by the editor component. As a Markdown table (SPEC › Interaction
// patterns › Grids), it is entered from the note with the keyboard: ↓ / ↑ from the text next
// to it go to its first or last row, Enter on it (selected) to its first cell. Its cells are
// fields, out of the editor's text: they take the focus.
import { Node, mergeAttributes } from '@tiptap/core'
import type { ResolvedPos } from '@tiptap/pm/model'
import { NodeSelection, Plugin, PluginKey, TextSelection } from '@tiptap/pm/state'
import type { EditorView } from '@tiptap/pm/view'
import { databaseBlock } from '@tandem/shared'
import { enterDatabase } from '../utils/database-cells'

/** The position of a database right below (or above) the text block of `$pos`, or null. */
function databaseNext($pos: ResolvedPos, down: boolean): number | null {
  for (let depth = $pos.depth; depth > 0; depth--) {
    const at = down ? $pos.after(depth) : $pos.before(depth)
    const $at = $pos.doc.resolve(at)
    const node = down ? $at.nodeAfter : $at.nodeBefore
    // The last (or first) block of its parent: what is next is its parent's neighbour.
    if (!node) continue
    if (node.type.name !== 'database') return null
    return down ? at : at - node.nodeSize
  }
  return null
}

function enter(view: EditorView, pos: number, row: 'first' | 'last'): boolean {
  return enterDatabase(view.nodeDOM(pos) as Element | null, row)
}

const BLOCK = /^```database[ \t]*\n([\s\S]*?)\n```[ \t]*(?:\n|$)/

export const Database = Node.create({
  name: 'database',
  group: 'block',
  atom: true,
  selectable: true,
  draggable: true,

  addAttributes() {
    return {
      id: {
        default: '',
        parseHTML: (element) => element.getAttribute('data-database-id') ?? '',
        renderHTML: (attributes) => ({ 'data-database-id': attributes.id as string }),
      },
    }
  },

  parseHTML() {
    return [{ tag: 'div[data-database-id]' }]
  },

  renderHTML({ HTMLAttributes }) {
    return ['div', mergeAttributes(HTMLAttributes, { class: 'database' })]
  },

  addProseMirrorPlugins() {
    return [
      new Plugin({
        key: new PluginKey('databaseKeys'),
        props: {
          handleKeyDown(view, event) {
            if (event.isComposing || event.altKey || event.metaKey || event.ctrlKey) return false
            if (event.shiftKey) return false
            const { selection } = view.state
            if (event.key === 'Enter') {
              return (
                selection instanceof NodeSelection &&
                selection.node.type.name === 'database' &&
                enter(view, selection.from, 'first')
              )
            }
            const down = event.key === 'ArrowDown'
            if (!down && event.key !== 'ArrowUp') return false
            if (!(selection instanceof TextSelection) || !selection.empty) return false
            if (!view.endOfTextblock(down ? 'down' : 'up')) return false
            const pos = databaseNext(selection.$from, down)
            // A database without rows is selected, as before.
            return pos !== null && enter(view, pos, down ? 'first' : 'last')
          },
        },
      }),
    ]
  },

  markdownTokenizer: {
    name: 'database',
    level: 'block',
    start: (src: string) => {
      const match = /^```database[ \t]*$/m.exec(src)
      return match ? match.index : -1
    },
    tokenize(src: string) {
      const block = BLOCK.exec(src)
      const id = block && /^id:[ \t]*(\S+)[ \t]*$/m.exec(block[1] ?? '')?.[1]
      if (!block || !id) return undefined
      return { type: 'database', raw: block[0], databaseId: id }
    },
  },

  parseMarkdown(token, helpers) {
    return helpers.createNode('database', { id: token.databaseId as string })
  },

  renderMarkdown(node) {
    return databaseBlock(String(node.attrs?.id ?? ''))
  },
})
