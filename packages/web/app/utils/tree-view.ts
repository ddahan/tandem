// What the pages' tree shows (pure, NoteTree uses it): which folders are open, and the folder it
// is focused on. Folders opened by hand stay open until closed by hand (or "Collapse all"); those
// the tree opens itself, to show the page open, close again once another page is opened from
// elsewhere (search, a link, a tab), so that the tree doesn't fill up with every page ever opened.
// With one folder open at a time (`single`, the treeOneOpen setting), opening a folder, or a page
// from elsewhere, closes every folder but those it is in.

export interface Expansion {
  /** The folders open. */
  expanded: string[]
  /** Those of them the tree opened itself, to show the page open. */
  revealed: string[]
}

/**
 * Opens the folders above the page open (`path`, its ancestors), noting those it opens. With
 * `tidy`, first closes those it had opened that the page isn't in (with `single`, all those it
 * isn't in): false while the tree has the focus, so that rows never move under the pointer or
 * the keys browsing them.
 */
export function reveal(state: Expansion, path: string[], tidy: boolean, single = false): Expansion {
  let { expanded, revealed } = state
  if (tidy) {
    const closing = new Set((single ? expanded : revealed).filter((id) => !path.includes(id)))
    if (closing.size) {
      expanded = expanded.filter((id) => !closing.has(id))
      revealed = revealed.filter((id) => !closing.has(id))
    }
  }
  const missing = path.filter((id) => !expanded.includes(id))
  if (!missing.length) return expanded === state.expanded ? state : { expanded, revealed }
  return { expanded: [...expanded, ...missing], revealed: [...revealed, ...missing] }
}

/**
 * Folders opened or closed by hand (the arrow, ← →): from now on they are the owner's. With
 * `single`, a folder opened closes the others but those it is in (`pathTo`: its ancestors).
 */
export function setByHand(
  state: Expansion,
  expanded: string[],
  single = false,
  pathTo: (id: string) => string[] = () => [],
): Expansion {
  const before = new Set(state.expanded)
  const after = new Set(expanded)
  const changed = (id: string) => before.has(id) !== after.has(id)
  const opened = expanded.filter((id) => !before.has(id))
  if (single && opened.length === 1) {
    const keep = new Set([...pathTo(opened[0]!), opened[0]!])
    expanded = expanded.filter((id) => keep.has(id))
  }
  const kept = new Set(expanded)
  return {
    expanded,
    revealed: state.revealed.filter((id) => !changed(id) && kept.has(id)),
  }
}

interface Item {
  id: string
  children?: Item[]
}

/**
 * The rows the tree shows: those inside the folder it is focused on, or all of them. Undefined
 * when that folder isn't in the tree (deleted, moved to the trash).
 */
export function focusedItems<T extends Item>(items: T[], focusId: string | null): T[] | undefined {
  if (!focusId) return items
  const find = (list: T[]): T | undefined => {
    for (const item of list) {
      if (item.id === focusId) return item
      const found = item.children && find(item.children as T[])
      if (found) return found
    }
  }
  const folder = find(items)
  return folder && ((folder.children as T[] | undefined) ?? [])
}
