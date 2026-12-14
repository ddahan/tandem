// When Vue loses track of the page (utils/render-failure), the window stops updating: blank
// content, clicks that do nothing. This says so in the console, naming the components it
// happened in (the cause is still being looked for), and offers a reload at the bottom of the
// window, once open notes are saved. The message is plain DOM, not Vue: Vue is what broke.
// Vue's errors come through Nuxt's `vue:error` hook; the rest (a failed update in a promise) as
// uncaught errors.
import {
  componentTrail,
  describeRenderFailure,
  isRenderFailure,
  type ComponentLike,
} from '~/utils/render-failure'
import { whenSaved } from '~/utils/app-update'

let shown = false

function showReload() {
  if (shown) return
  shown = true
  const box = document.createElement('div')
  box.setAttribute('role', 'alert')
  box.dataset.testid = 'render-failure'
  box.style.cssText = [
    'position:fixed',
    'bottom:16px',
    'left:50%',
    'transform:translateX(-50%)',
    'z-index:2147483647',
    'display:flex',
    'align-items:center',
    'gap:12px',
    'padding:10px 12px 10px 16px',
    'border:1px solid var(--ui-border-accented, #ccc)',
    'border-radius:calc(var(--ui-radius, 0.375rem) * 2)',
    'background:var(--ui-bg-elevated, #fff)',
    'color:var(--ui-text-highlighted, #111)',
    'font:14px/1.4 var(--font-sans, system-ui, sans-serif)',
    'box-shadow:0 8px 24px rgb(0 0 0 / 0.18)',
  ].join(';')
  const text = document.createElement('span')
  text.textContent = 'This window stopped updating. Your notes are saved.'
  const button = document.createElement('button')
  button.type = 'button'
  button.textContent = 'Reload'
  button.style.cssText = [
    'cursor:pointer',
    'padding:4px 10px',
    'border:0',
    'border-radius:var(--ui-radius, 0.375rem)',
    'background:var(--ui-primary, #f59e0b)',
    'color:var(--ui-bg, #fff)',
    'font:inherit',
    'font-weight:500',
  ].join(';')
  button.addEventListener('click', async () => {
    button.disabled = true
    button.textContent = 'Saving…'
    await whenSaved()
    location.reload()
  })
  box.append(text, button)
  document.body.append(box)
}

function report(error: unknown, instance?: ComponentLike | null, info?: string) {
  if (!isRenderFailure(error)) return
  // Every failure after the first is the same one going on: one message is enough.
  if (!shown) console.error(describeRenderFailure(componentTrail(instance), info), error)
  showReload()
}

export default defineNuxtPlugin((nuxtApp) => {
  nuxtApp.hook('vue:error', (error, instance, info) => {
    report(error, instance as ComponentLike | null, info)
  })
  window.addEventListener('error', (event) => report(event.error))
  window.addEventListener('unhandledrejection', (event) => report(event.reason))
})
