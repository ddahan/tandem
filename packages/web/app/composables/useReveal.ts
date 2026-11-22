// "Open in Finder" (a note's ⋯): the server shows the note's file in Finder when it can (the
// standalone app on a Mac; not in Docker). Whether it can is asked once per app, not per page.
const available = ref(false)
let asked = false

export function useReveal() {
  const api = useApi()
  const showError = useApiErrorToast()
  if (!asked) {
    asked = true
    void unwrap(api.reveal.$get())
      .then((answer) => (available.value = answer.available))
      .catch(() => {})
  }
  return {
    available: readonly(available),
    async reveal(id: string) {
      await unwrap(api.nodes[':id'].reveal.$post({ param: { id } })).catch((error: unknown) =>
        showError(error, 'Could not open Finder'),
      )
    },
  }
}
