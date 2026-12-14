// Every keyboard shortcut and typing rule of the app, for the Shortcuts page. Keep it in sync
// with the code that defines them (editor extensions, defineShortcuts calls): this list is the
// reference users read. Keys are UKbd values (`meta` is ⌘ on macOS, Ctrl elsewhere).
// A browser keeps some keys for itself (⌘N, ⌘T, ⌘W, ⌘⇧T, ⌥⌘← ⌥⌘→): those are `appKeys`, shown
// only in the installed app's window (useAppWindow), where they reach Tandem.

export interface Shortcut {
  /** Alternatives, each a key combination: [['meta', 'z']] or [['tab'], ['shift', 'tab']]. */
  keys?: string[][]
  /** Alternatives that work only in the installed app (shown first, there only). */
  appKeys?: string[][]
  /** Or text to type (Markdown rules). */
  typed?: string
  label: string
  description?: string
}

export interface ShortcutGroup {
  id: string
  title: string
  description: string
  icon: string
  shortcuts: Shortcut[]
}

export const SHORTCUT_GROUPS: ShortcutGroup[] = [
  {
    id: 'app',
    title: 'App',
    description: 'Anywhere in Tandem.',
    icon: 'i-lucide-app-window',
    shortcuts: [
      {
        keys: [['meta', 'shift', 'f']],
        label: 'Search in all notes',
        description:
          'Notes, text and attachment names, and actions; starts from the selected text, if any.',
      },
      {
        appKeys: [['meta', 'n']],
        keys: [['meta', 'alt', 'n']],
        label: 'New page',
        description: 'Next to the open page (the same parent, right after it), or at the top.',
      },
      {
        appKeys: [['meta', 't']],
        label: 'Today’s note',
        description: 'With daily notes on (Settings › Features); a new page otherwise.',
      },
      {
        keys: [
          ['meta', 'b'],
          ['meta', 'alt', 'b'],
        ],
        label: 'Show or hide the sidebar',
        description: '⌘B when you aren’t typing (in a note, it’s Bold); ⌥⌘B anywhere.',
      },
      { keys: [['meta', '/']], label: 'Keyboard shortcuts', description: 'This page.' },
      {
        keys: [['meta', '\\']],
        label: 'Show or hide the side panel',
        description: 'In a note: headings, links, history, files, databases.',
      },
      {
        keys: [['meta', 'shift', 'e']],
        label: 'Markdown source',
        description: 'In a note: switch between the editor and the raw Markdown.',
      },
      {
        keys: [['meta', 's']],
        label: 'Save now',
        description: 'Notes save by themselves; this saves without waiting.',
      },
      {
        keys: [['shift', 'meta', '.']],
        label: 'Show hidden folders',
        description: 'In the notes folder picker (Settings), as in Finder.',
      },
    ],
  },
  {
    id: 'tabs',
    title: 'Tabs',
    description:
      'A click in the pages tree previews a page (in italics: replaced by the next one, closed once you leave it); a double click, or editing it, keeps it open.',
    icon: 'i-lucide-panels-top-left',
    shortcuts: [
      {
        appKeys: [['meta', 'w']],
        label: 'Close the tab',
        description:
          'Or its ×, or a middle click on it. The tab used before it shows. With no tab open, closes Tandem, asking first.',
      },
      { appKeys: [['meta', 'shift', 't']], label: 'Reopen the closed tab' },
      {
        keys: [
          ['ctrl', 'meta', 'arrowright'],
          ['ctrl', 'meta', 'arrowleft'],
        ],
        label: 'Next or previous tab',
        description: 'Anywhere, even on a day’s note. On a Mac (elsewhere, ⌃1…⌃9).',
      },
      {
        appKeys: [
          ['meta', 'alt', 'arrowright'],
          ['meta', 'alt', 'arrowleft'],
        ],
        label: 'Next or previous tab, or day',
        description:
          'On a day’s note, the next or previous day (in the same tab); elsewhere, the next or previous tab.',
      },
      {
        keys: [
          ['ctrl', 'alt', 'arrowright'],
          ['ctrl', 'alt', 'arrowleft'],
        ],
        label: 'The next or previous day',
        description:
          'On a day’s note (daily notes), in the same tab. Where ⌥⌘← ⌥⌘→ don’t reach Tandem (a browser tab, Safari’s Add to Dock).',
      },
      {
        appKeys: [
          ['meta', 'alt', 'arrowdown'],
          ['meta', 'alt', 'arrowup'],
        ],
        keys: [
          ['ctrl', 'alt', 'arrowdown'],
          ['ctrl', 'alt', 'arrowup'],
        ],
        label: 'A week later or earlier',
        description: 'On a day’s note (daily notes), in the same tab.',
      },
      {
        keys: [
          ['ctrl', '1'],
          ['ctrl', '9'],
        ],
        label: 'Go to tab 1 to 8, or the last one',
        description: '⌃1 to ⌃8, and ⌃9 for the last one.',
      },
    ],
  },
  {
    id: 'find',
    title: 'Find in the note',
    description: 'As in VS Code: the matches are highlighted, the current one selected.',
    icon: 'i-lucide-text-search',
    shortcuts: [
      { keys: [['meta', 'f']], label: 'Find', description: 'Starts from the selected text.' },
      { keys: [['meta', 'alt', 'f']], label: 'Find and replace' },
      { keys: [['enter'], ['shift', 'enter']], label: 'Next or previous match' },
      {
        keys: [['meta', 'enter']],
        label: 'Replace all',
        description: 'In the replace field; ↵ replaces the current match.',
      },
      {
        keys: [['escape']],
        label: 'Close',
        description: 'Back to the note, on the current match.',
      },
    ],
  },
  {
    id: 'tree',
    title: 'Pages tree',
    description: 'On the page or folder focused in the sidebar (click it, or Tab to the tree).',
    icon: 'i-lucide-list-tree',
    shortcuts: [
      {
        keys: [['arrowup'], ['arrowdown']],
        label: 'Previous or next item',
        description: 'Previews it, as a click does, once you stop on it.',
      },
      {
        keys: [['arrowright'], ['arrowleft']],
        label: 'Expand or collapse',
        description: 'Or, as in Finder, to the first page inside, or to the folder above.',
      },
      {
        keys: [['alt', 'arrowright']],
        label: 'Show only its pages',
        description: 'Focuses the tree on the folder: a breadcrumb above leads back up.',
      },
      { keys: [['alt', 'arrowleft']], label: 'Up one level (focused on a folder)' },
      {
        keys: [['enter']],
        label: 'Open in its own tab',
        description: 'As a double click: the preview is kept open.',
      },
      { keys: [['F2']], label: 'Rename' },
      {
        keys: [
          ['meta', 'x'],
          ['meta', 'c'],
        ],
        label: 'Cut or copy',
        description:
          'The page with its pages and files (or the pages selected); a cut page is dimmed until it’s pasted.',
      },
      {
        keys: [['meta', 'v']],
        label: 'Paste',
        description:
          'Inside the folder (or page with pages) focused, otherwise right after the page: a copy, or the pages cut moved there. Files on the pasteboard go into the page, linked at its end.',
      },
      {
        keys: [['meta', 'd']],
        label: 'Duplicate',
        description: 'A copy right after it, “… copy”. ⌘Z takes it back.',
      },
      {
        keys: [
          ['alt', 'arrowup'],
          ['alt', 'arrowdown'],
        ],
        label: 'Move up or down',
      },
      {
        keys: [['meta', 'backspace'], ['delete']],
        label: 'Move to the trash',
        description:
          'Undo from the message that appears. With the trash off (Settings), asks, then deletes forever.',
      },
      {
        keys: [['meta'], ['shift']],
        label: 'Select several (with a click)',
        description:
          '⌘-click adds or removes a row, ⇧-click selects a range. ⌘⌫, dragging and the menu then act on all of them; Esc lets go.',
      },
    ],
  },
  {
    id: 'files',
    title: 'Files',
    description:
      'On a file focused in the side panel’s Files, or on a folder’s page (click it, or Tab to it).',
    icon: 'i-lucide-paperclip',
    shortcuts: [
      {
        keys: [['arrowup'], ['arrowdown']],
        label: 'Previous or next file',
        description: 'On a folder’s page, ← → too, as laid out; with ⇧, added to the selection.',
      },
      { keys: [['space']], label: 'Preview', description: 'Full screen, as Quick Look.' },
      {
        keys: [['enter'], ['F2']],
        label: 'Rename',
        description: 'The file itself (as in Finder): the note’s links follow it.',
      },
      {
        keys: [
          ['meta', 'x'],
          ['meta', 'c'],
        ],
        label: 'Cut or copy',
        description:
          'The file (or those selected), to paste in another note’s Files or text; a cut file is dimmed until it’s pasted.',
      },
      {
        keys: [['meta', 'v']],
        label: 'Paste',
        description:
          'The files copied (copies) or cut (moved, their links leaving their note), linked at the end of the note.',
      },
      { keys: [['meta', 'a']], label: 'Select all' },
      {
        keys: [['meta', 'backspace'], ['delete']],
        label: 'Delete',
        description: 'For good, once confirmed: their links and images leave the note.',
      },
      {
        keys: [['meta'], ['shift']],
        label: 'Select several (with a click)',
        description:
          '⌘-click adds or removes a file, ⇧-click selects a range. The keys and the menu then act on all of them; Esc lets go.',
      },
    ],
  },
  {
    id: 'favorites',
    title: 'Favorites',
    description:
      'On a favorite focused in the sidebar (with favorites on, in Settings › Features).',
    icon: 'i-lucide-star',
    shortcuts: [
      { keys: [['arrowup'], ['arrowdown']], label: 'Previous or next favorite' },
      {
        keys: [['enter']],
        label: 'Open in its own tab',
        description: 'As a double click. A click previews it, as in the tree.',
      },
      {
        keys: [
          ['alt', 'arrowup'],
          ['alt', 'arrowdown'],
        ],
        label: 'Move up or down',
      },
      {
        keys: [['meta', 'backspace'], ['delete']],
        label: 'Remove from favorites',
        description: 'The page itself stays where it is.',
      },
    ],
  },
  {
    id: 'blocks',
    title: 'Lines and blocks',
    description:
      'As in VS Code, for the paragraph, heading or list item holding the cursor (or every block of the selection).',
    icon: 'i-lucide-rows-3',
    shortcuts: [
      {
        keys: [
          ['alt', 'arrowup'],
          ['alt', 'arrowdown'],
        ],
        label: 'Move up or down',
        description: 'List items move within their list; in a table or a database, the row.',
      },
      {
        keys: [
          ['shift', 'alt', 'arrowup'],
          ['shift', 'alt', 'arrowdown'],
        ],
        label: 'Duplicate above or below',
      },
      { keys: [['meta', 'shift', 'k']], label: 'Delete the block' },
      {
        keys: [['meta', 'enter']],
        label: 'Insert a line below',
        description: 'A new item, in a list.',
      },
      { keys: [['meta', 'shift', 'enter']], label: 'Insert a line above' },
      {
        keys: [['tab'], ['shift', 'tab']],
        label: 'Indent or outdent a list item',
        description:
          'One level, taking that level’s kind. Tab moves the line alone (its sub-items stay where they are); Shift+Tab takes the items after it as its sub-items. Enter in an empty item and Backspace at its start outdent too.',
      },
      {
        keys: [['backspace']],
        label: 'Remove an empty first line',
        description: 'In the note’s first line, when it is empty.',
      },
      {
        keys: [['shift', 'enter']],
        label: 'Line break',
        description: 'A new line in the same paragraph.',
      },
      {
        keys: [['space']],
        label: 'Preview a file',
        description:
          'On a file card selected with a click, as Quick Look. Space again or Esc closes it; a double click on the card previews it too.',
      },
      {
        keys: [['F2']],
        label: 'Rename a file card',
        description: 'On a selected file card: its title, edited in place. Enter or Esc ends it.',
      },
    ],
  },
  {
    id: 'grids',
    title: 'Tables and databases',
    description:
      'In a cell of a Markdown table or a database: the same keys. A row is the grid’s line: the line keys act on it.',
    icon: 'i-lucide-table',
    shortcuts: [
      {
        keys: [['tab'], ['shift', 'tab']],
        label: 'Next or previous cell',
        description: 'Tab in the last cell adds a row.',
      },
      {
        keys: [['enter']],
        label: 'The cell below',
        description:
          'Below the last row, the line after the grid. In a database, the value is saved (leaving the cell does too).',
      },
      {
        keys: [['shift', 'enter']],
        label: 'New line in the cell',
        description: 'A database’s text cells grow with their lines.',
      },
      {
        keys: [['arrowup'], ['arrowdown'], ['arrowleft'], ['arrowright']],
        label: 'Go to the next cell',
        description:
          'Once the caret is at the start or end of the text (a text of several lines: its very start or end); past the first or last row, out of the grid. In a date, ↑ / ↓ change the part.',
      },
      {
        keys: [['escape']],
        label: 'Select the grid',
        description:
          'In a database, the saved value is put back first. Enter on a selected grid goes back to its first cell; ⌫ removes it.',
      },
      {
        keys: [
          ['meta', 'enter'],
          ['meta', 'shift', 'enter'],
        ],
        label: 'Insert a row below or above',
        description: 'The cursor goes to its first cell (a database saves the value first).',
      },
      {
        keys: [
          ['alt', 'arrowup'],
          ['alt', 'arrowdown'],
        ],
        label: 'Move the row up or down',
        description: 'A table’s header row stays first; a sorted database doesn’t move rows.',
      },
      {
        keys: [
          ['shift', 'alt', 'arrowup'],
          ['shift', 'alt', 'arrowdown'],
        ],
        label: 'Duplicate the row above or below',
        description: 'The cursor goes to the copy.',
      },
      {
        keys: [['meta', 'shift', 'k']],
        label: 'Delete the row',
        description: 'Not a table’s header.',
      },
      {
        keys: [['enter']],
        label: 'Add the next choice',
        description: 'In a choice of a database’s choices editor (a column’s Edit choices…).',
      },
    ],
  },
  {
    id: 'events',
    title: 'Day’s events',
    description: 'In the events above a daily note (Settings › Features › Daily notes).',
    icon: 'i-lucide-calendar-check',
    shortcuts: [
      {
        typed: '14h ',
        label: 'Event at a time',
        description:
          'At the start of a new event: the time becomes its label (14h30, 9:30, 13:30 - 14:30 for a range). Its title alone: all day.',
      },
      {
        keys: [['tab']],
        label: 'Time typed: make it the label',
        description: 'Backspace at the start of the title puts it back to edit.',
      },
      {
        keys: [['enter']],
        label: 'Save, and on to a new event',
        description: 'In a new event’s line or an event’s title; leaving a title saves it too.',
      },
      {
        keys: [['backspace']],
        label: 'Delete the event',
        description: 'In an emptied title (Undo brings it back); in an empty new line, it goes.',
      },
      {
        keys: [['arrowup'], ['arrowdown']],
        label: 'Line above or below',
        description: 'Below the last one: the note’s text.',
      },
      { keys: [['escape']], label: 'Put the title back, or close the new line' },
    ],
  },
  {
    id: 'selections',
    title: 'Multiple selections',
    description: 'Edit every occurrence of a word at once, as with ⌘D in VS Code.',
    icon: 'i-lucide-text-cursor-input',
    shortcuts: [
      {
        keys: [['meta', 'd']],
        label: 'Select the word, then the next occurrence',
        description: 'Press again to add more.',
      },
      { keys: [['meta', 'shift', 'l']], label: 'Select all occurrences' },
      {
        keys: [['arrows']],
        label: 'Move every cursor',
        description:
          'Typing, ⌫ and Delete then apply at each one. ⇧ selects as they move; by word, and to the line’s start or end, as with one cursor.',
      },
      {
        keys: [['escape']],
        label: 'Back to a single selection',
        description: 'A click in the note does too.',
      },
    ],
  },
  {
    id: 'formatting',
    title: 'Formatting',
    description: 'On the selection, or on what you type next.',
    icon: 'i-lucide-bold',
    shortcuts: [
      { keys: [['meta', 'b']], label: 'Bold' },
      { keys: [['meta', 'i']], label: 'Italic' },
      { keys: [['meta', 'u']], label: 'Underline' },
      { keys: [['meta', 'shift', 's']], label: 'Strikethrough' },
      { keys: [['meta', 'e']], label: 'Inline code' },
      {
        keys: [
          ['meta', 'alt', '1'],
          ['meta', 'alt', '2'],
          ['meta', 'alt', '3'],
        ],
        label: 'Heading 1, 2, 3',
      },
      { keys: [['meta', 'alt', '0']], label: 'Paragraph' },
      { keys: [['meta', 'shift', '8']], label: 'Bullet list' },
      { keys: [['meta', 'shift', '7']], label: 'Numbered list' },
      { keys: [['meta', 'shift', '9']], label: 'To-do list' },
      { keys: [['meta', 'shift', 'b']], label: 'Quote' },
      { keys: [['meta', 'alt', 'c']], label: 'Code block' },
      {
        keys: [['meta', 'shift', 'v']],
        label: 'Paste an address as a link',
        description: 'With bookmarks on, ⌘V shows its bookmark’s card instead.',
      },
      {
        keys: [
          ['meta', 'z'],
          ['meta', 'shift', 'z'],
        ],
        label: 'Undo, redo',
        description:
          'Anywhere in the app, in the order things were done: text, databases, pages, bookmarks. A field being typed in undoes its typing first.',
      },
    ],
  },
  {
    id: 'typing',
    title: 'While typing',
    description: 'Markdown you type turns into formatting.',
    icon: 'i-lucide-keyboard',
    shortcuts: [
      {
        typed: '/',
        label: 'Block menu',
        description: 'Headings, lists, tables, databases, callouts, diagrams, files…',
      },
      { typed: '[[', label: 'Link to a note' },
      { typed: ':smile', label: 'Emoji' },
      { typed: '# ', label: 'Heading', description: '## and ### for smaller ones.' },
      { typed: '- ', label: 'Bullet list' },
      { typed: '1. ', label: 'Numbered list' },
      {
        typed: '[ ] ',
        label: 'To-do',
        description:
          'Or [] . At the start of a list item, - 1. and [ ] change its level’s kind: any kind at any level.',
      },
      { typed: '> ', label: 'Quote' },
      { typed: '``` ', label: 'Code block', description: 'Or ```ts and a space, for a language.' },
      { typed: '---', label: 'Divider' },
      { typed: '**bold**', label: 'Bold' },
      { typed: '*italic*', label: 'Italic' },
      { typed: '`code`', label: 'Inline code' },
      {
        typed: '`',
        label: 'Leave inline code',
        description:
          'At its end: what you type next is plain text (⌘E too). Enter never takes it to the next line.',
      },
      { typed: '~~strike~~', label: 'Strikethrough' },
    ],
  },
]

/** A key combination as this computer reads it: `meta` is Ctrl outside macOS. */
const comboKey = (combo: string[], mac: boolean) =>
  combo
    .map((key) => (!mac && key === 'meta' ? 'ctrl' : key))
    .toSorted()
    .join('+')

/** The shortcut's keys that work here (in the app's window or a browser tab), each once: outside
 * macOS, ⌃⌥→ and ⌥⌘→ are both Ctrl+Alt+→. */
export function keysHere(shortcut: Shortcut, appWindow: boolean, mac: boolean): string[][] {
  const all = [...(appWindow ? (shortcut.appKeys ?? []) : []), ...(shortcut.keys ?? [])]
  const seen = new Set<string>()
  return all.filter((combo) => {
    const key = comboKey(combo, mac)
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}
