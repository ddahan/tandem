// /api/backup: Settings › Backup and `tandem backup`. Secrets are written here and never read
// back, except the recovery kit (POST, so a page elsewhere can't even try a simple GET; the
// guard refuses other sites' requests anyway). Without a backup service (Docker, development),
// the status says why and the rest refuses.
import { Hono } from 'hono'
import { z } from 'zod'
import type { BackupStatus } from '@tandem/shared'
import { zValidator } from '../api/validator.ts'
import { ValidationError } from '../vault/errors.ts'
import type { BackupService } from './service.ts'

export const UNAVAILABLE_REASON =
  'Backups are part of the installed app (Docs › Install): it keeps their secrets in the macOS Keychain.'

const storage = z.object({
  endpoint: z.string().min(1),
  region: z.string(),
  bucket: z.string().min(1),
  prefix: z.string(),
})

export function createBackupRoutes(service: BackupService | undefined) {
  const need = () => {
    if (!service) throw new ValidationError(UNAVAILABLE_REASON)
    return service
  }
  return (
    new Hono()
      .get('/', async (c) => {
        if (service) return c.json(await service.status())
        const status: BackupStatus = {
          available: false,
          reason: UNAVAILABLE_REASON,
          config: {
            enabled: false,
            storage: null,
            folderSynced: null,
            keySavedAt: null,
            rulesConfirmedAt: null,
          },
          accessKeyHint: null,
          keyFingerprint: null,
          detectedSync: null,
          lastBackup: null,
          lastAttempt: null,
          nextBackupAt: null,
          lastCheck: null,
          busy: false,
        }
        return c.json(status)
      })
      .patch(
        '/',
        zValidator(
          'json',
          z.object({
            enabled: z.boolean().optional(),
            storage: storage.nullable().optional(),
            folderSynced: z.boolean().nullable().optional(),
            keySaved: z.boolean().optional(),
            rulesConfirmed: z.boolean().optional(),
          }),
        ),
        async (c) => c.json(await need().updateConfig(c.req.valid('json'))),
      )
      .put(
        '/credentials',
        zValidator('json', z.object({ accessKeyId: z.string(), secretAccessKey: z.string() })),
        async (c) => c.json(await need().setCredentials(c.req.valid('json'))),
      )
      // A new key (no recoveryKey) or one written down before; the recovery key comes back once.
      .post(
        '/key',
        zValidator(
          'json',
          z.object({ recoveryKey: z.string().optional(), replace: z.boolean().optional() }),
        ),
        async (c) => c.json(await need().setKey(c.req.valid('json'))),
      )
      .post('/recovery-kit', async (c) => c.json(await need().recoveryKit()))
      .get('/list', async (c) => c.json(await need().list()))
      .post('/run', async (c) => c.json(await need().backupNow()))
      .post('/check', async (c) => c.json(await need().startCheck()))
      .get('/check', async (c) => c.json(await need().currentCheck()))
      .post('/restore', zValidator('json', z.object({ key: z.string().min(1) })), async (c) =>
        c.json(await need().restore(c.req.valid('json').key)),
      )
  )
}
