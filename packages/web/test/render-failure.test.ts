// Telling Vue's lost-page errors (the window stops updating) from others, and naming where.
import { describe, expect, it } from 'vitest'
import {
  componentTrail,
  describeRenderFailure,
  isRenderFailure,
  type ComponentLike,
} from '../app/utils/render-failure'

/** A DOMException as the browser throws it (`name` set). */
function domError(name: string, message: string) {
  return Object.assign(new Error(message), { name })
}

describe('render failures', () => {
  it('recognizes Vue losing track of the page, and nothing else', () => {
    expect(
      isRenderFailure(
        domError(
          'NotFoundError',
          "Failed to execute 'insertBefore' on 'Node': The node before which the new node is to be inserted is not a child of this node.",
        ),
      ),
    ).toBe(true)
    expect(
      isRenderFailure(new TypeError("Cannot read properties of null (reading 'parentNode')")),
    ).toBe(true)
    expect(
      isRenderFailure(new TypeError("Cannot read properties of null (reading 'nextSibling')")),
    ).toBe(true)
    expect(
      isRenderFailure(new TypeError("Cannot destructure property 'bum' of 'e' as it is null.")),
    ).toBe(true)
    // Other errors: no reload offered.
    expect(isRenderFailure(new TypeError("Cannot read properties of null (reading 'title')"))).toBe(
      false,
    )
    expect(isRenderFailure(new Error('Could not reach the Tandem server'))).toBe(false)
    expect(isRenderFailure('parentNode')).toBe(false)
    expect(isRenderFailure(null)).toBe(false)
  })

  it('names the components it happened in, innermost first', () => {
    const root: ComponentLike = { $: { type: { name: 'App' } }, $parent: null }
    const editor: ComponentLike = { $: { type: { __name: 'NoteEditor' } }, $parent: root }
    const anonymous: ComponentLike = { $: { type: {} }, $parent: editor }
    const view: ComponentLike = { $options: { __name: 'DatabaseView' }, $parent: anonymous }
    expect(componentTrail(view)).toBe('DatabaseView ‹ NoteEditor ‹ App')
    expect(componentTrail(view, 2)).toBe('DatabaseView ‹ NoteEditor')
    expect(componentTrail(null)).toBe('')
    expect(describeRenderFailure('DatabaseView ‹ NoteEditor', 'render function')).toBe(
      'Tandem: this window stopped updating in DatabaseView ‹ NoteEditor (during render function). Reloading brings it back; please keep this message.',
    )
    expect(describeRenderFailure('')).toBe(
      'Tandem: this window stopped updating. Reloading brings it back; please keep this message.',
    )
  })
})
