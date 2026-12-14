// Backups (Settings › Backup): settings and state, the daily schedule, making a backup, the
// safety check, and restoring. Only the standalone app turns it on (server.ts's `backup`
// option): it has the Keychain. How it works for people: docs/SPEC.md › Backups.
//
// Settings (no secrets) and the last outcomes are in `backup.json` in the app's folder, not in
// the notes folder: they belong to this computer. Secrets are in a SecretStore (secrets.ts).
// One operation at a time (backup, check, restore): a scheduled backup waits for the next hour
// when one runs.
import { createHash, randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import {
  BACKUP_RETENTION_DAYS,
  formatDateTime,
  formatSize,
  type BackupCheck,
  type BackupCheckStep,
  type BackupConfig,
  type BackupEntry,
  type BackupStatus,
  type BackupStorage,
  type BackupTier,
  type RecoveryKit,
} from '@tandem/shared'
import { ValidationError } from '../vault/errors.ts'
import { createArchive, extractArchive, MANIFEST, type Manifest } from './archive.ts'
import {
  BackupKeyError,
  decodeRecoveryKey,
  decrypt,
  encodeRecoveryKey,
  encrypt,
  generateKey,
  inspectHeader,
  keyFingerprint,
} from './crypto.ts'
import {
  backupDue,
  backupEntries,
  backupKey,
  detectSync,
  nextBackupAt,
  tierFor,
  tierPrefix,
} from './policy.ts'
import { createS3Client, S3Error, type S3Client, type S3Credentials } from './s3.ts'
import type { SecretStore } from './secrets.ts'

export interface BackupServiceOptions {
  /** The notes folder. */
  dataDir: string
  /** Where `backup.json` is (the app's own folder). */
  stateDir: string
  secrets: SecretStore
  /** Writes a consistent copy of the database to a file. */
  snapshotDatabase(target: string): void
  now?: () => number
  fetch?: typeof fetch
  /** Where temporary files go (default: the system's). */
  tmpDir?: string
}

interface State {
  config: BackupConfig
  lastBackup: BackupStatus['lastBackup']
  lastAttempt: BackupStatus['lastAttempt']
  lastCheck: BackupCheck | null
}

const DEFAULT_CONFIG: BackupConfig = {
  enabled: false,
  storage: null,
  folderSynced: null,
  keySavedAt: null,
  rulesConfirmedAt: null,
}

const HOUR = 3600_000

/** Steps of the safety check, in order: what each tests and why it matters. */
const STEPS: Omit<BackupCheckStep, 'status' | 'detail'>[] = [
  {
    id: 'setup',
    title: 'Backups are set up',
    explanation:
      'The storage, its credentials and the encryption key are all in place: without one of them, no backup can be made.',
  },
  {
    id: 'synced',
    title: 'The notes folder is synced',
    explanation:
      'A sync service (iCloud Drive, Dropbox, Google Drive, OneDrive…) keeps a live copy of your notes away from this Mac, so losing it loses nothing written since the last backup. Sync is not a backup: a deleted or damaged note is synced too, hence the backups.',
  },
  {
    id: 'key-saved',
    title: 'The recovery key is saved elsewhere',
    explanation:
      "Backups are encrypted with a key kept in this Mac's Keychain. If this Mac is lost, only a copy of it (in the Passwords app) can open them.",
  },
  {
    id: 'schedule',
    title: 'Backups run every day',
    explanation: `One backup a day, kept ${BACKUP_RETENTION_DAYS.daily} days; the first of each month is kept a year, the first of each year 3 years.`,
  },
  {
    id: 'connect',
    title: 'The storage answers',
    explanation:
      'Tandem reaches the bucket with its credentials and lists the backups. The bucket is away from this Mac: a lost, stolen or broken Mac leaves it untouched.',
  },
  {
    id: 'upload',
    title: 'A new backup uploads',
    explanation:
      'A complete backup is made now (the notes folder with its history, and a copy of the database), encrypted and sent to the bucket: what the daily backup does.',
  },
  {
    id: 'download',
    title: 'The backup downloads whole',
    explanation:
      'The backup just sent is downloaded again and its fingerprint (SHA-256) compared with what was sent. A backup that exists but cannot be downloaded is no backup.',
  },
  {
    id: 'encrypted',
    title: 'The backup is encrypted',
    explanation:
      'The downloaded file is checked to be encrypted (AES-256-GCM) with your key: without it, nothing in it can be read, and any change to it is detected. A wrong key is tried too, and must fail.',
  },
  {
    id: 'restore',
    title: 'The backup restores',
    explanation:
      'The backup is decrypted and unpacked into a temporary folder; every file is compared with the list made while backing up, and the database copy is checked. Your notes are not touched.',
  },
  {
    id: 'protection',
    title: "Backups can't be deleted or overwritten",
    explanation:
      "Whoever takes control of this Mac holds Tandem's credentials. With versioning (or Object Lock) on the bucket and credentials that can't delete, they still can't destroy the backups.",
  },
  {
    id: 'retention',
    title: 'Old backups expire',
    explanation: `The bucket's lifecycle rules remove backups past their keeping time (daily ${BACKUP_RETENTION_DAYS.daily} days, monthly 1 year (${BACKUP_RETENTION_DAYS.monthly} days), yearly 3 years (${BACKUP_RETENTION_DAYS.yearly} days)), so the bucket doesn't grow forever. Tandem itself never deletes a backup.`,
  },
]

/** A check step's outcome; thrown, it ends the step as an error. */
class StepOutcome {
  readonly status: 'ok' | 'warning' | 'error' | 'skipped'
  readonly detail: string
  constructor(status: StepOutcome['status'], detail: string) {
    this.status = status
    this.detail = detail
  }
}
const ok = (detail: string) => new StepOutcome('ok', detail)
const warning = (detail: string) => new StepOutcome('warning', detail)
const failure = (detail: string) => new StepOutcome('error', detail)

async function collect(source: AsyncIterable<Uint8Array>): Promise<Buffer> {
  const chunks: Buffer[] = []
  for await (const chunk of source) chunks.push(Buffer.from(chunk))
  return Buffer.concat(chunks)
}

async function* bytes(buffer: Buffer) {
  yield buffer
}

const sha256 = (data: Buffer) => createHash('sha256').update(data).digest('hex')

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** Cleans what people type: an endpoint URL, a folder without slashes around. */
function cleanStorage(storage: BackupStorage): BackupStorage {
  const endpoint = storage.endpoint.trim().replace(/\/+$/, '')
  let url: URL
  try {
    url = new URL(endpoint)
  } catch {
    throw new ValidationError(
      'The endpoint must be a web address, like https://s3.eu-west-3.amazonaws.com.',
    )
  }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) {
    throw new ValidationError('The endpoint must use https.')
  }
  const bucket = storage.bucket.trim()
  if (!/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(bucket)) {
    throw new ValidationError(
      'Invalid bucket name: 3 to 63 lowercase letters, digits, dots and dashes.',
    )
  }
  const prefix = storage.prefix.trim().replace(/^\/+|\/+$/g, '')
  if (prefix.split('/').some((part) => part === '..' || part === '.')) {
    throw new ValidationError('Invalid folder.')
  }
  return { endpoint, region: storage.region.trim() || 'us-east-1', bucket, prefix }
}

export class BackupService {
  readonly dataDir: string
  private readonly options: BackupServiceOptions
  private readonly now: () => number
  private readonly statePath: string
  private state: State | null = null
  private running: Promise<unknown> | null = null
  private check: BackupCheck | null = null
  private timers: NodeJS.Timeout[] = []

  constructor(options: BackupServiceOptions) {
    this.options = options
    this.dataDir = options.dataDir
    this.now = options.now ?? Date.now
    this.statePath = join(options.stateDir, 'backup.json')
  }

  // --- State ------------------------------------------------------------------------------

  private async load(): Promise<State> {
    if (this.state) return this.state
    let saved: Partial<State> = {}
    try {
      saved = JSON.parse(await readFile(this.statePath, 'utf8')) as Partial<State>
    } catch {
      // None yet.
    }
    this.state = {
      config: { ...DEFAULT_CONFIG, ...saved.config },
      lastBackup: saved.lastBackup ?? null,
      lastAttempt: saved.lastAttempt ?? null,
      lastCheck: saved.lastCheck ?? null,
    }
    return this.state
  }

  /** The save under way: saves wait for each other (a check's and a settings change's). */
  private saving: Promise<void> = Promise.resolve()

  /**
   * Writes the state. One at a time: two at once would share the temporary file, and the second
   * rename would find it gone.
   */
  private save(): Promise<void> {
    const next = this.saving.then(async () => {
      const state = await this.load()
      await mkdir(dirname(this.statePath), { recursive: true })
      await writeFile(`${this.statePath}.tmp`, `${JSON.stringify(state, null, 2)}\n`)
      await rename(`${this.statePath}.tmp`, this.statePath)
    })
    // A failed save doesn't stop the next one.
    this.saving = next.catch(() => {})
    return next
  }

  private async credentials(): Promise<S3Credentials | null> {
    const value = await this.options.secrets.get('s3-credentials')
    return value ? (JSON.parse(value) as S3Credentials) : null
  }

  private async key(): Promise<Buffer | null> {
    const value = await this.options.secrets.get('encryption-key')
    return value ? decodeRecoveryKey(value) : null
  }

  async status(): Promise<BackupStatus> {
    const state = await this.load()
    const credentials = await this.credentials()
    const key = await this.key()
    const { config } = state
    const ready = config.enabled && !!config.storage && !!credentials && !!key
    const id = credentials?.accessKeyId
    return {
      available: true,
      reason: null,
      config,
      accessKeyHint: id ? `${id.slice(0, 4)}…${id.slice(-4)}` : null,
      keyFingerprint: key ? keyFingerprint(key) : null,
      detectedSync: detectSync(this.dataDir),
      lastBackup: state.lastBackup,
      lastAttempt: state.lastAttempt,
      nextBackupAt: ready ? nextBackupAt(this.now(), state.lastBackup?.at ?? null) : null,
      lastCheck: state.lastCheck?.result
        ? {
            at: state.lastCheck.finishedAt ?? state.lastCheck.startedAt,
            result: state.lastCheck.result,
          }
        : null,
      busy: this.running !== null,
    }
  }

  async updateConfig(patch: {
    enabled?: boolean
    storage?: BackupStorage | null
    folderSynced?: boolean | null
    keySaved?: boolean
    rulesConfirmed?: boolean
  }): Promise<BackupStatus> {
    const state = await this.load()
    const config = { ...state.config }
    if (patch.enabled !== undefined) config.enabled = patch.enabled
    if (patch.storage !== undefined) config.storage = patch.storage && cleanStorage(patch.storage)
    if (patch.folderSynced !== undefined) config.folderSynced = patch.folderSynced
    if (patch.keySaved !== undefined) config.keySavedAt = patch.keySaved ? this.now() : null
    if (patch.rulesConfirmed !== undefined) {
      config.rulesConfirmedAt = patch.rulesConfirmed ? this.now() : null
    }
    state.config = config
    await this.save()
    return this.status()
  }

  async setCredentials(credentials: S3Credentials): Promise<BackupStatus> {
    const accessKeyId = credentials.accessKeyId.trim()
    const secretAccessKey = credentials.secretAccessKey.trim()
    if (!accessKeyId || !secretAccessKey) {
      throw new ValidationError('Both the access key ID and the secret access key are needed.')
    }
    await this.options.secrets.set(
      's3-credentials',
      JSON.stringify({ accessKeyId, secretAccessKey }),
    )
    return this.status()
  }

  /**
   * Sets the encryption key: a new one (`recoveryKey` absent) or one written down before (to
   * read backups made elsewhere). Replacing a key needs `replace`: backups made with the old
   * one then need the old one to restore. Returns the recovery key, to show once.
   */
  async setKey(input: {
    recoveryKey?: string
    replace?: boolean
  }): Promise<{ recoveryKey: string; fingerprint: string }> {
    const current = await this.key()
    if (current && !input.replace) {
      throw new ValidationError('There is already an encryption key: replace it on purpose.')
    }
    let key: Buffer
    try {
      key = input.recoveryKey ? decodeRecoveryKey(input.recoveryKey) : generateKey()
    } catch (error) {
      throw new ValidationError(messageOf(error))
    }
    const recoveryKey = encodeRecoveryKey(key)
    await this.options.secrets.set('encryption-key', recoveryKey)
    const state = await this.load()
    // A key typed in was saved elsewhere already; a new one isn't yet.
    state.config.keySavedAt = input.recoveryKey ? this.now() : null
    await this.save()
    return { recoveryKey, fingerprint: keyFingerprint(key) }
  }

  /** Everything to restore elsewhere, for a Passwords entry (asked for on purpose). */
  async recoveryKit(): Promise<RecoveryKit> {
    const key = await this.key()
    if (!key) throw new ValidationError('There is no encryption key yet.')
    const credentials = await this.credentials()
    return {
      recoveryKey: encodeRecoveryKey(key),
      fingerprint: keyFingerprint(key),
      storage: (await this.load()).config.storage,
      accessKeyId: credentials?.accessKeyId ?? null,
      secretAccessKey: credentials?.secretAccessKey ?? null,
    }
  }

  // --- Running one thing at a time -------------------------------------------------------------

  private exclusive<T>(task: () => Promise<T>): Promise<T> {
    if (this.running) throw new ValidationError('A backup, check or restore is already running.')
    const promise = task().finally(() => {
      this.running = null
    })
    this.running = promise
    return promise
  }

  private async setup(): Promise<{ client: S3Client; key: Buffer; storage: BackupStorage }> {
    const { config } = await this.load()
    const credentials = await this.credentials()
    const key = await this.key()
    const missing = [
      !config.storage && 'the storage',
      !credentials && 'its credentials',
      !key && 'an encryption key',
    ].filter(Boolean)
    if (missing.length || !config.storage || !credentials || !key) {
      throw new ValidationError(`Backups need ${missing.join(', ')} (Settings › Backup).`)
    }
    const client = createS3Client(config.storage, credentials, {
      fetch: this.options.fetch,
      now: this.now,
    })
    return { client, key, storage: config.storage }
  }

  async list(): Promise<BackupEntry[]> {
    const { client, storage } = await this.setup()
    return backupEntries(
      storage.prefix,
      await client.list(storage.prefix ? `${storage.prefix}/` : ''),
    )
  }

  /** Makes a backup and uploads it. */
  backupNow(): Promise<BackupEntry> {
    return this.exclusive(async () => (await this.makeBackup()).entry)
  }

  private async makeBackup(): Promise<{ entry: BackupEntry; sha256: string; manifest: Manifest }> {
    const state = await this.load()
    const at = this.now()
    try {
      const { client, key, storage } = await this.setup()
      const temporary = await mkdtemp(join(this.options.tmpDir ?? tmpdir(), 'tandem-backup-'))
      try {
        const database = join(temporary, 'tandem.db')
        this.options.snapshotDatabase(database)
        let manifest: Manifest | null = null
        const archive = createArchive(this.dataDir, database, at, (value) => (manifest = value))
        const file = await collect(encrypt(archive, key))
        const hash = sha256(file)
        const existing = backupEntries(
          storage.prefix,
          await client.list(storage.prefix ? `${storage.prefix}/` : ''),
        )
        const tier: BackupTier = tierFor(at, existing)
        const objectKey = backupKey(storage.prefix, tier, at)
        await client.put(objectKey, file, { sha256: hash })
        state.lastBackup = { at, key: objectKey, size: file.length }
        state.lastAttempt = { at, error: null }
        await this.save()
        return {
          entry: { key: objectKey, tier, createdAt: at, size: file.length },
          sha256: hash,
          manifest: manifest!,
        }
      } finally {
        await rm(temporary, { recursive: true, force: true })
      }
    } catch (error) {
      state.lastAttempt = { at, error: messageOf(error) }
      await this.save()
      throw error
    }
  }

  // --- Schedule ------------------------------------------------------------------------------

  /** Checks every hour (and a minute after starting) whether the day's backup is due. */
  start(): void {
    const tick = () =>
      void this.scheduled().catch((error: unknown) =>
        console.error('Backup failed:', messageOf(error)),
      )
    this.timers.push(setTimeout(tick, 60_000), setInterval(tick, HOUR))
  }

  stop(): void {
    for (const timer of this.timers) clearTimeout(timer)
    this.timers = []
  }

  /** The scheduled backup, when on, set up, due and nothing else runs. True if it ran. */
  async scheduled(): Promise<boolean> {
    const state = await this.load()
    if (!state.config.enabled || this.running) return false
    if (!backupDue(this.now(), state.lastBackup?.at ?? null)) return false
    // After a failure, the next try waits an hour (the next tick).
    if (state.lastAttempt?.error && this.now() - state.lastAttempt.at < HOUR - 60_000) return false
    await this.backupNow()
    return true
  }

  // --- Safety check ---------------------------------------------------------------------------

  /** The check running, or the last one. */
  async currentCheck(): Promise<BackupCheck | null> {
    return this.check ?? (await this.load()).lastCheck
  }

  /** Starts the safety check (it runs in the background: follow it with currentCheck). */
  async startCheck(): Promise<BackupCheck> {
    const check: BackupCheck = {
      startedAt: this.now(),
      finishedAt: null,
      result: null,
      steps: STEPS.map(({ id, title, explanation }) => ({
        id,
        title,
        explanation,
        status: 'pending',
        detail: null,
      })),
    }
    void this.exclusive(async () => {
      this.check = check
      try {
        await this.runCheck(check)
      } finally {
        check.finishedAt = this.now()
        const statuses = new Set(check.steps.map((step) => step.status))
        check.result = statuses.has('error') ? 'error' : statuses.has('warning') ? 'warning' : 'ok'
        const state = await this.load()
        state.lastCheck = check
        await this.save()
        this.check = null
      }
    }).catch((error: unknown) => console.error('Backup check failed:', messageOf(error)))
    return check
  }

  private async runCheck(check: BackupCheck): Promise<void> {
    const step = async (id: string, run: () => Promise<StepOutcome>) => {
      const current = check.steps.find((item) => item.id === id)!
      current.status = 'running'
      try {
        const outcome = await run()
        current.status = outcome.status
        current.detail = outcome.detail
      } catch (error) {
        current.status = 'error'
        current.detail = error instanceof StepOutcome ? error.detail : messageOf(error)
      }
      return current.status
    }
    const skipRest = (from: string, reason: string) => {
      let after = false
      for (const item of check.steps) {
        if (item.id === from) after = true
        if (after && item.status === 'pending') {
          item.status = 'skipped'
          item.detail = reason
        }
      }
    }

    const state = await this.load()
    const { config } = state
    let context: Awaited<ReturnType<BackupService['setup']>> | null = null

    await step('setup', async () => {
      context = await this.setup().catch((error: unknown) => {
        throw failure(messageOf(error))
      })
      const where = this.options.secrets.label
      return config.enabled
        ? ok(
            `Storage: ${config.storage!.bucket} at ${new URL(config.storage!.endpoint).host}. Credentials and key in ${where}.`,
          )
        : warning(
            `Set up, but daily backups are off: turn them on above. Credentials and key in ${where}.`,
          )
    })

    await step('synced', async () => {
      const detected = detectSync(this.dataDir)
      if (config.folderSynced === false) return warning('You said the notes folder is not synced.')
      if (detected) return ok(`In ${detected} (${this.dataDir}).`)
      if (config.folderSynced) return ok('You said the notes folder is synced by a service.')
      return warning(
        `No sync service found for ${this.dataDir}. If one syncs it, say so in Settings › Backup.`,
      )
    })

    await step('key-saved', async () => {
      const at = (await this.load()).config.keySavedAt
      return at
        ? ok(`You confirmed it on ${formatDateTime(at)}.`)
        : warning('Not confirmed yet: save the recovery kit in the Passwords app, then confirm.')
    })

    await step('schedule', async () => {
      if (!config.enabled) return warning('Daily backups are off.')
      const last = (await this.load()).lastBackup
      if (!last) return warning('No backup yet: this check makes the first one.')
      const age = this.now() - last.at
      const detail = `Last backup: ${formatDateTime(last.at)}.`
      return age > 48 * HOUR
        ? warning(`${detail} More than two days ago: is this Mac often off?`)
        : ok(detail)
    })

    if (!context) {
      skipRest('connect', 'Needs the set-up above.')
      return
    }
    const { client, key, storage } = context as Awaited<ReturnType<BackupService['setup']>>

    const connected = await step('connect', async () => {
      const entries = backupEntries(
        storage.prefix,
        await client.list(storage.prefix ? `${storage.prefix}/` : ''),
      )
      const count = (tier: BackupTier) => entries.filter((entry) => entry.tier === tier).length
      return ok(
        entries.length
          ? `${entries.length} backups in the bucket (${count('daily')} daily, ${count('monthly')} monthly, ${count('yearly')} yearly).`
          : 'Reached the bucket: no backup in it yet.',
      )
    })
    if (connected === 'error') {
      skipRest('upload', 'Needs the storage to answer.')
      return
    }

    let made: Awaited<ReturnType<BackupService['makeBackup']>> | null = null
    await step('upload', async () => {
      made = await this.makeBackup()
      return ok(
        `${made.entry.key}: ${formatSize(made.entry.size)}, ${made.manifest.pages} pages and ${made.manifest.files.length} files in all (${made.entry.tier}).`,
      )
    })
    if (!made) {
      skipRest('download', 'Needs a backup in the bucket.')
      return
    }
    const backup = made as Awaited<ReturnType<BackupService['makeBackup']>>

    let file: Buffer | null = null
    await step('download', async () => {
      const { body, metadata } = await client.get(backup.entry.key)
      const downloaded = await collect(body)
      const hash = sha256(downloaded)
      if (hash !== backup.sha256) {
        throw failure(
          `The downloaded file differs from the one sent (${formatSize(downloaded.length)}).`,
        )
      }
      file = downloaded
      const stored = metadata.sha256 === hash ? ' The bucket holds the same fingerprint.' : ''
      return ok(
        `${formatSize(downloaded.length)}, SHA-256 ${hash.slice(0, 12)}…, identical to what was sent.${stored}`,
      )
    })
    if (!file) {
      skipRest('encrypted', 'Needs the downloaded backup.')
      return
    }
    const downloaded = file as Buffer

    await step('encrypted', async () => {
      const { backup: isBackup, keyMatches } = inspectHeader(downloaded, key)
      if (!isBackup) throw failure('The file is not in the encrypted format.')
      if (!keyMatches) throw failure('The file needs another key than this one.')
      if (downloaded.includes(Buffer.from(MANIFEST)))
        throw failure('Readable text found in the file.')
      const wrongKey = await collect(decrypt(bytes(downloaded), randomBytes(32))).then(
        () => true,
        () => false,
      )
      if (wrongKey) throw failure('Another key opened it.')
      return ok(
        'AES-256-GCM, with your key (fingerprint ' +
          keyFingerprint(key) +
          '). No readable content; a wrong key fails.',
      )
    })

    await step('restore', async () => {
      const temporary = await mkdtemp(
        join(this.options.tmpDir ?? tmpdir(), 'tandem-restore-check-'),
      )
      try {
        const { manifest, mismatches } = await extractArchive(
          decrypt(bytes(downloaded), key),
          temporary,
        )
        if (mismatches.length) {
          throw failure(
            `${mismatches.length} files differ from the backup's list, e.g. ${mismatches[0]}.`,
          )
        }
        const integrity = databaseIntegrity(join(temporary, '.tandem', 'tandem.db'))
        if (integrity.error) throw failure(`The database copy is damaged: ${integrity.error}`)
        return ok(
          `${manifest.files.length} files restored and identical (${manifest.pages} pages); the database copy is sound (${integrity.nodes} pages and folders).`,
        )
      } finally {
        await rm(temporary, { recursive: true, force: true })
      }
    })

    await step('protection', async () => {
      const versioning = await client.versioning().catch(() => undefined)
      const locked = await client.objectLock().catch(() => undefined)
      const probe = `${tierPrefix(storage.prefix, 'daily')}probe-${randomBytes(4).toString('hex')}.txt`
      let canDelete: boolean | undefined
      try {
        await client.put(probe, Buffer.from('Tandem checks whether it can delete.'))
        await client.delete(probe)
        canDelete = true
      } catch (error) {
        if (error instanceof S3Error && (error.status === 403 || error.code === 'AccessDenied'))
          canDelete = false
      }
      const kept = versioning === 'Enabled' || locked === true
      const keptText = locked
        ? 'Object Lock is on'
        : versioning === 'Enabled'
          ? 'versioning is on'
          : null
      if (canDelete === false && kept) {
        return ok(
          `These credentials can't delete, and ${keptText}: an overwritten backup keeps its earlier version.`,
        )
      }
      if (canDelete === false) {
        return warning(
          `These credentials can't delete, but versioning is ${versioning === undefined ? "unknown (they can't read it)" : 'off'}: they could still overwrite a backup. Turn on versioning on the bucket.`,
        )
      }
      if (kept) {
        return warning(
          `${keptText![0]!.toUpperCase()}${keptText!.slice(1)}, so a deleted backup can be recovered, but these credentials can delete: give Tandem credentials without delete.`,
        )
      }
      return warning(
        'These credentials can delete backups and nothing keeps deleted ones: whoever controls this Mac could erase them all. Turn on versioning and give Tandem credentials without delete (Docs › Backups).',
      )
    })

    await step('retention', async () => {
      let rules: Awaited<ReturnType<S3Client['lifecycle']>>
      try {
        rules = await client.lifecycle()
      } catch {
        // Unreadable with these credentials (R2's tokens): the owner's word, if given.
        const confirmed = (await this.load()).config.rulesConfirmedAt
        return confirmed
          ? ok(
              `These credentials can't read the bucket's lifecycle rules; you confirmed they are set on ${formatDateTime(confirmed)}.`,
            )
          : warning(
              "These credentials can't read the bucket's lifecycle rules, so Tandem can't see them. Check them in your provider's console, then tick “The bucket's lifecycle rules are set” in Settings › Backup.",
            )
      }
      const problems: string[] = []
      const found: string[] = []
      for (const tier of ['daily', 'monthly', 'yearly'] as const) {
        const path = tierPrefix(storage.prefix, tier)
        const rule = rules.find(
          (item) => item.enabled && item.expirationDays && path.startsWith(item.prefix),
        )
        if (!rule) problems.push(`${tier} backups are kept forever`)
        else if (rule.expirationDays! < BACKUP_RETENTION_DAYS[tier]) {
          problems.push(
            `${tier} backups expire after ${rule.expirationDays} days, sooner than ${BACKUP_RETENTION_DAYS[tier]}`,
          )
        } else found.push(`${tier} ${rule.expirationDays} days`)
      }
      return problems.length
        ? warning(`${problems.join('; ')}. Add the lifecycle rules of Docs › Backups.`)
        : ok(`Expire: ${found.join(', ')}.`)
    })
  }

  // --- Restore ---------------------------------------------------------------------------------

  /**
   * Restores a backup into a new folder next to the notes folder (never over it), checked
   * against its manifest. Switching to it is the notes folder's change (Settings › General).
   */
  restore(objectKey: string): Promise<{ path: string; pages: number; files: number }> {
    return this.exclusive(async () => {
      const { client, key, storage } = await this.setup()
      const entry = backupEntries(storage.prefix, [{ key: objectKey, size: 0 }])[0]
      if (!entry) throw new ValidationError('Not a backup of this bucket.')
      const day = new Date(entry.createdAt).toISOString().slice(0, 10)
      const base = join(dirname(this.dataDir), `${basename(this.dataDir)} restored ${day}`)
      let path = base
      for (let index = 2; existsSync(path); index++) path = `${base} ${index}`
      const { body } = await client.get(objectKey)
      const downloaded = await collect(body)
      try {
        const { manifest, mismatches } = await extractArchive(decrypt(bytes(downloaded), key), path)
        if (mismatches.length) {
          throw new ValidationError(
            `${mismatches.length} files didn't restore identical, e.g. ${mismatches[0]}.`,
          )
        }
        return { path, pages: manifest.pages, files: manifest.files.length }
      } catch (error) {
        await rm(path, { recursive: true, force: true })
        if (error instanceof BackupKeyError) throw new ValidationError(error.message)
        throw error
      }
    })
  }
}

/** `PRAGMA integrity_check` of a database file, and its count of pages and folders. */
function databaseIntegrity(path: string): { error: string | null; nodes: number } {
  if (!existsSync(path)) return { error: 'missing', nodes: 0 }
  const database = new DatabaseSync(path, { readOnly: true })
  try {
    const result = database.prepare('PRAGMA integrity_check').get() as Record<string, string>
    const value = Object.values(result)[0]
    const nodes = (
      database.prepare('SELECT count(*) AS count FROM nodes').get() as { count: number }
    ).count
    return { error: value === 'ok' ? null : (value ?? 'unknown'), nodes }
  } catch (error) {
    return { error: messageOf(error), nodes: 0 }
  } finally {
    database.close()
  }
}
