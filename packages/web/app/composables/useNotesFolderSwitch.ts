// Switching the notes folder (Settings › General's picker, and opening a restored backup): the
// server restarts on the new folder; once it answers there, the app reloads on Home.
import { forgetTabs } from '~/composables/useTabs'

/** Switches to `path`; resolves never (the page reloads), throws if Tandem doesn't come back. */
export async function switchNotesFolder(path: string): Promise<void> {
  const api = useApi()
  await unwrap(api['notes-folder'].$put({ json: { path } }))
  for (let attempt = 0; attempt < 60; attempt++) {
    await new Promise((resolve) => setTimeout(resolve, 500))
    const now = await unwrap(api['notes-folder'].$get()).catch(() => null)
    if (now?.path === path) {
      // Its notes aren't the tabs' notes: Home, and no tabs.
      forgetTabs()
      window.location.href = '/'
      return
    }
  }
  throw new Error('Tandem took too long to restart. Reload the page in a moment.')
}
