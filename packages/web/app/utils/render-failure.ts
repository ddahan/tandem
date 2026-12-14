// When Vue loses track of the page: an update meets an element that something else moved or
// removed (the browser says `insertBefore … not a child`, or a null `parentNode` /
// `nextSibling`). From then on every update of that part fails, and the window shows stale or
// blank content and ignores clicks: only a reload brings it back. These rules tell such an error
// apart from others, and name the components it happened in, for the console (the
// render-guard plugin shows the way out).

/** What Vue gives about the component an error happened in (its public instance). */
export interface ComponentLike {
  $?: { type?: { __name?: string; name?: string } }
  $options?: { __name?: string; name?: string }
  $parent?: ComponentLike | null
}

const DOM_LOST =
  /reading '(?:parentNode|nextSibling|insertBefore)'|destructure property '(?:bum|um|subTree)'|is not a child of this node/

/** Whether an error is Vue failing to update the page (see above), not any other error. */
export function isRenderFailure(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false
  const { name, message } = error as { name?: unknown; message?: unknown }
  if (typeof message !== 'string') return false
  if (name === 'NotFoundError' || name === 'HierarchyRequestError') return true
  return name === 'TypeError' && DOM_LOST.test(message)
}

/** The components it happened in, innermost first: `DatabaseView ‹ NoteEditor ‹ …`. */
export function componentTrail(instance: ComponentLike | null | undefined, max = 6): string {
  const names: string[] = []
  for (let current = instance; current && names.length < max; current = current.$parent) {
    const type = current.$?.type ?? current.$options
    // oxlint-disable-next-line no-underscore-dangle -- Vue's name for a <script setup> component
    const name = type?.__name ?? type?.name
    if (name) names.push(name)
  }
  return names.join(' ‹ ')
}

/** The console's line: what happened, where (when known), and during what. */
export function describeRenderFailure(trail: string, info?: string): string {
  const where = trail ? ` in ${trail}` : ''
  const during = info ? ` (during ${info})` : ''
  return `Tandem: this window stopped updating${where}${during}. Reloading brings it back; please keep this message.`
}
