// Whether a suggestion menu (`/`, `[[`, `:`) is open in the editor: its keys (Enter picks,
// Esc closes, arrows move) are the menu's, not the note's.
import type { EditorState } from '@tiptap/pm/state'

export function suggestionOpen(state: EditorState): boolean {
  return state.plugins.some(
    (plugin) => (plugin.getState(state) as { active?: unknown } | undefined)?.active === true,
  )
}
