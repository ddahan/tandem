// Backups' rules that need no I/O: when one is due, which tier it goes to, its name in the
// bucket, and the notes folder's sync service. The bucket's own settings (lifecycle rules,
// access policy) are in shared/backup.ts: Docs › Backups shows them.
//
// One backup a day. Each goes to one tier (a folder in the bucket), the first of its year to
// `yearly/`, the first of its month to `monthly/`, the others to `daily/`. The app never
// deletes: the bucket's lifecycle rules expire each tier (BACKUP_RETENTION_DAYS), so the
// credentials the app holds don't need the right to delete, and malware using them can't.
import { homedir } from 'node:os'
import { join, relative, sep } from 'node:path'
import { backupTierPrefix, type BackupEntry, type BackupTier } from '@tandem/shared'

export const BACKUP_EXTENSION = '.tandem'
const TIERS: BackupTier[] = ['yearly', 'monthly', 'daily']

/** `2026-11-22T10-13-05Z`: a time in an object key (no colons: some tools dislike them). */
export function stamp(time: number): string {
  return new Date(time)
    .toISOString()
    .replace(/\.\d+Z$/, 'Z')
    .replace(/:/g, '-')
}

export function parseStamp(text: string): number | null {
  const match = /^(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})Z$/.exec(text)
  if (!match) return null
  const time = Date.parse(`${match[1]}T${match[2]}:${match[3]}:${match[4]}Z`)
  return Number.isNaN(time) ? null : time
}

export const tierPrefix = backupTierPrefix

/** A backup's key: `<prefix>/<tier>/<time>.tandem`. */
export function backupKey(prefix: string, tier: BackupTier, time: number): string {
  return `${tierPrefix(prefix, tier)}${stamp(time)}${BACKUP_EXTENSION}`
}

/** The backups among a listing's keys, newest first. */
export function backupEntries(
  prefix: string,
  objects: { key: string; size: number }[],
): BackupEntry[] {
  const entries: BackupEntry[] = []
  for (const object of objects) {
    for (const tier of TIERS) {
      const start = tierPrefix(prefix, tier)
      if (!object.key.startsWith(start) || !object.key.endsWith(BACKUP_EXTENSION)) continue
      const createdAt = parseStamp(object.key.slice(start.length, -BACKUP_EXTENSION.length))
      if (createdAt !== null) entries.push({ key: object.key, tier, createdAt, size: object.size })
    }
  }
  return entries.toSorted((a, b) => b.createdAt - a.createdAt)
}

/** The tier of a backup made at `time`, given the existing ones (UTC years and months). */
export function tierFor(time: number, existing: BackupEntry[]): BackupTier {
  const year = new Date(time).toISOString().slice(0, 4)
  const month = new Date(time).toISOString().slice(0, 7)
  const created = (tier: BackupTier, period: string) =>
    existing.some(
      (entry) => entry.tier === tier && new Date(entry.createdAt).toISOString().startsWith(period),
    )
  if (!created('yearly', year)) return 'yearly'
  if (!created('monthly', month) && !created('yearly', month)) return 'monthly'
  return 'daily'
}

/** One a day: due when the last success was on another (local) day, or never. */
export function backupDue(now: number, lastSuccess: number | null): boolean {
  if (lastSuccess === null) return true
  return new Date(now).toDateString() !== new Date(lastSuccess).toDateString()
}

/** When the next scheduled backup will run: the next day's start, or now if due. */
export function nextBackupAt(now: number, lastSuccess: number | null): number {
  if (backupDue(now, lastSuccess)) return now
  const next = new Date(lastSuccess!)
  next.setHours(24, 0, 0, 0)
  return next.getTime()
}

/** Sync services' folder names in ~/Library/CloudStorage (`GoogleDrive-<account>`…). */
const CLOUD_STORAGE: Record<string, string> = {
  GoogleDrive: 'Google Drive',
  OneDrive: 'OneDrive',
  Dropbox: 'Dropbox',
  Box: 'Box',
  pCloudDrive: 'pCloud',
}

/**
 * The service syncing `folder`, from where it is (null: none known). macOS puts iCloud Drive
 * in ~/Library/Mobile Documents and other services (File Provider) in ~/Library/CloudStorage.
 */
export function detectSync(folder: string, home = homedir()): string | null {
  const inside = (base: string) => {
    const rel = relative(base, folder)
    return rel && !rel.startsWith('..') && !rel.startsWith(sep) ? rel : null
  }
  if (inside(join(home, 'Library', 'Mobile Documents'))) return 'iCloud Drive'
  const cloud = inside(join(home, 'Library', 'CloudStorage'))
  if (cloud) {
    const name = cloud.split(sep)[0]!
    const service = name.split('-')[0]!
    return CLOUD_STORAGE[service] ?? name
  }
  if (inside(join(home, 'Dropbox'))) return 'Dropbox'
  return null
}
