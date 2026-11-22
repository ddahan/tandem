import { describe, expect, it } from 'vitest'
import { focusedItems, reveal, setByHand } from '../app/utils/tree-view'

describe('folders the tree opens', () => {
  it('opens the folders above the page open, noting those it opened', () => {
    const state = reveal({ expanded: ['mine'], revealed: [] }, ['a', 'b'], true)
    expect(state).toEqual({ expanded: ['mine', 'a', 'b'], revealed: ['a', 'b'] })
    // Already open: nothing changes (the same object, no redraw).
    expect(reveal(state, ['a', 'b'], true)).toBe(state)
  })

  it('closes those it opened for another page, never those opened by hand', () => {
    const state = { expanded: ['mine', 'a', 'b'], revealed: ['a', 'b'] }
    expect(reveal(state, ['a', 'c'], true)).toEqual({
      expanded: ['mine', 'a', 'c'],
      revealed: ['a', 'c'],
    })
    expect(reveal(state, [], true)).toEqual({ expanded: ['mine'], revealed: [] })
  })

  it('leaves them open while the tree has the focus', () => {
    const state = { expanded: ['a', 'b'], revealed: ['a', 'b'] }
    expect(reveal(state, ['c'], false)).toEqual({
      expanded: ['a', 'b', 'c'],
      revealed: ['a', 'b', 'c'],
    })
  })

  it('gives a folder opened or closed by hand to the owner', () => {
    const state = { expanded: ['a', 'b'], revealed: ['a', 'b'] }
    // b closed, then opened again by hand: no longer the tree's to close.
    const closed = setByHand(state, ['a'])
    expect(closed).toEqual({ expanded: ['a'], revealed: ['a'] })
    expect(setByHand(closed, ['a', 'b'])).toEqual({ expanded: ['a', 'b'], revealed: ['a'] })
  })
})

describe('one folder open at a time', () => {
  const parents: Record<string, string[]> = { a1: ['a'], a1x: ['a', 'a1'] }
  const pathTo = (id: string) => parents[id] ?? []

  it('closes the other folders when one is opened, not those it is in', () => {
    const state = { expanded: ['a', 'b'], revealed: ['b'] }
    expect(setByHand(state, ['a', 'b', 'a1'], true, pathTo)).toEqual({
      expanded: ['a', 'a1'],
      revealed: [],
    })
    expect(setByHand(state, ['a', 'b', 'c'], true, pathTo)).toEqual({
      expanded: ['c'],
      revealed: [],
    })
    // Closing one closes only that one.
    expect(setByHand(state, ['b'], true, pathTo)).toEqual({ expanded: ['b'], revealed: ['b'] })
  })

  it('keeps only the folders of a page opened from elsewhere', () => {
    const state = { expanded: ['mine', 'b'], revealed: ['b'] }
    expect(reveal(state, ['a', 'a1'], true, true)).toEqual({
      expanded: ['a', 'a1'],
      revealed: ['a', 'a1'],
    })
    // Not while the tree has the focus.
    expect(reveal(state, ['a'], false, true).expanded).toEqual(['mine', 'b', 'a'])
  })
})

describe('focusing the tree on a folder', () => {
  const items = [
    { id: 'a', children: [{ id: 'a1', children: [{ id: 'a1x' }] }, { id: 'a2' }] },
    { id: 'b' },
  ]

  it('shows what is inside the folder, at any depth', () => {
    expect(focusedItems(items, null)).toBe(items)
    expect(focusedItems(items, 'a')?.map((i) => i.id)).toEqual(['a1', 'a2'])
    expect(focusedItems(items, 'a1')?.map((i) => i.id)).toEqual(['a1x'])
    expect(focusedItems(items, 'b')).toEqual([])
  })

  it('says when the folder is no longer there', () => {
    expect(focusedItems(items, 'gone')).toBeUndefined()
  })
})
