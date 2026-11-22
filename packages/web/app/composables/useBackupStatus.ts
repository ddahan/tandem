// The backups' state (GET /api/backup), shared: Settings › Features turns backups on and off,
// the Settings tabs show Backup only when they are on, and Settings › Backup sets them up.
import type { BackupStatus } from '@tandem/shared'

const status = ref<BackupStatus | null>(null)

export function useBackupStatus() {
  const api = useApi()
  const showError = useApiErrorToast()

  async function refresh() {
    status.value = await unwrap(api.backup.$get()).catch((error: unknown) => {
      showError(error, "Can't read the backup settings")
      return status.value
    })
  }

  /** Turns backups on or off (their settings, credentials and key are kept). */
  async function setEnabled(enabled: boolean) {
    try {
      status.value = await unwrap(api.backup.$patch({ json: { enabled } }))
    } catch (error) {
      showError(error, "Can't change backups")
    }
  }

  return { status, refresh, setEnabled }
}
