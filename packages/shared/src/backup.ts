// Backups (Settings › Backup, standalone app only): the API's data, shared by the server, the
// web app and the CLI. How they work: docs/SPEC.md › Backups, docs/architecture.md › Backups.

/** Where backups go: an S3-compatible bucket (AWS S3, Cloudflare R2, Backblaze B2, MinIO…). */
export interface BackupStorage {
  /** e.g. https://s3.eu-west-3.amazonaws.com */
  endpoint: string
  /** e.g. eu-west-3 (`auto` for Cloudflare R2). */
  region: string
  bucket: string
  /** The folder in the bucket (no leading or trailing slash), e.g. `tandem`. */
  prefix: string
}

/** Backups' settings, without secrets (those stay in the Keychain). */
export interface BackupConfig {
  enabled: boolean
  storage: BackupStorage | null
  /**
   * Whether the notes folder is synced by a service (iCloud Drive, Dropbox…), as the owner
   * said; null: as detected from its path.
   */
  folderSynced: boolean | null
  /** When the owner said the recovery key is saved elsewhere (the Passwords app), or null. */
  keySavedAt: number | null
  /**
   * When the owner said the bucket's lifecycle rules are set, or null: for credentials that
   * can't read them (Cloudflare R2's tokens), the safety check takes their word.
   */
  rulesConfirmedAt: number | null
}

export type BackupTier = 'daily' | 'monthly' | 'yearly'

/** How long each tier is kept, in days: the bucket's rules expire them (the app never deletes). */
export const BACKUP_RETENTION_DAYS: Record<BackupTier, number> = {
  daily: 30,
  monthly: 365,
  yearly: 1096,
}

/** A tier's folder in the bucket: `<prefix>/<tier>/`. */
export function backupTierPrefix(prefix: string, tier: BackupTier): string {
  return `${prefix ? `${prefix}/` : ''}${tier}/`
}

/** The lifecycle rules the bucket needs (S3's JSON, as the AWS console and CLI take it). */
export function backupLifecycleRules(prefix: string) {
  return {
    Rules: (['daily', 'monthly', 'yearly'] as const).map((tier) => ({
      ID: `tandem-${tier}`,
      Status: 'Enabled',
      Filter: { Prefix: backupTierPrefix(prefix, tier) },
      Expiration: { Days: BACKUP_RETENTION_DAYS[tier] },
      // With versioning on, an expired or overwritten backup is kept a little longer.
      NoncurrentVersionExpiration: { NoncurrentDays: 30 },
    })),
  }
}

/** The least the app's credentials need (AWS IAM): write, read and list; no delete. */
export function backupAccessPolicy(bucket: string, prefix: string) {
  const objects = `arn:aws:s3:::${bucket}/${prefix ? `${prefix}/` : ''}*`
  return {
    Version: '2012-10-17',
    Statement: [
      { Effect: 'Allow', Action: ['s3:PutObject', 's3:GetObject'], Resource: objects },
      {
        Effect: 'Allow',
        Action: [
          's3:ListBucket',
          's3:GetBucketVersioning',
          's3:GetBucketObjectLockConfiguration',
          's3:GetLifecycleConfiguration',
        ],
        Resource: `arn:aws:s3:::${bucket}`,
      },
    ],
  }
}

export interface BackupEntry {
  /** The object's key in the bucket. */
  key: string
  tier: BackupTier
  /** When it was made (from its name), in ms. */
  createdAt: number
  size: number
}

export interface BackupStatus {
  /** False where backups aren't offered (Docker, development): `reason` says why. */
  available: boolean
  reason: string | null
  config: BackupConfig
  /** The access key's id, partly hidden (the secret is never sent), or null without one. */
  accessKeyHint: string | null
  /** The encryption key's fingerprint (shown next to it in Passwords), or null without one. */
  keyFingerprint: string | null
  /** The notes folder's sync service, detected from its path (null: none detected). */
  detectedSync: string | null
  lastBackup: { at: number; key: string; size: number } | null
  lastAttempt: { at: number; error: string | null } | null
  /** When the next scheduled backup is due (null: off or not set up). */
  nextBackupAt: number | null
  /** The last safety check's outcome, or null if never run. */
  lastCheck: { at: number; result: BackupCheckResult } | null
  /** True while a backup, check or restore runs. */
  busy: boolean
}

export type BackupStepStatus = 'pending' | 'running' | 'ok' | 'warning' | 'error' | 'skipped'

export type BackupCheckResult = 'ok' | 'warning' | 'error'

export interface BackupCheckStep {
  id: string
  title: string
  /** What the step tests and why it matters. */
  explanation: string
  status: BackupStepStatus
  /** What was found (or done). */
  detail: string | null
}

export interface BackupCheck {
  startedAt: number
  finishedAt: number | null
  /** Null while running. */
  result: BackupCheckResult | null
  steps: BackupCheckStep[]
}

/**
 * The recovery kit: what the owner keeps in a Passwords entry, enough to restore on another
 * computer (the key, and where the backups are with the credentials to read them).
 */
export interface RecoveryKit {
  recoveryKey: string
  fingerprint: string
  storage: BackupStorage | null
  accessKeyId: string | null
  secretAccessKey: string | null
}

export function recoveryKitText(kit: RecoveryKit): string {
  const { storage } = kit
  return [
    'Tandem backups',
    `Recovery key: ${kit.recoveryKey}`,
    `Key fingerprint: ${kit.fingerprint}`,
    `Endpoint: ${storage?.endpoint ?? '—'}`,
    `Region: ${storage?.region ?? '—'}`,
    `Bucket: ${storage?.bucket ?? '—'}`,
    `Folder: ${storage?.prefix ?? '—'}`,
    `Access key ID: ${kit.accessKeyId ?? '—'}`,
    `Secret access key: ${kit.secretAccessKey ?? '—'}`,
  ].join('\n')
}
