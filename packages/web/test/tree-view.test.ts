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
