// A backup's content: the notes folder (with its .tandem folder: history, trash, icons) and a
// fresh copy of the database, as a tar archive (POSIX, PAX for long names), gzipped. A standard
// format: once decrypted, any tar opens it. Its last entry is a manifest with every file's size
// and SHA-256, written as the files are read, so a restore can prove it got everything back.
//
// Inside: `notes/<path in the notes folder>` and `tandem-backup.json` (the manifest).
import { createHash } from 'node:crypto'
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join, relative, sep } from 'node:path'
import { pipeline, Readable } from 'node:stream'
import { createGunzip, createGzip } from 'node:zlib'

export const MANIFEST = 'tandem-backup.json'
const NOTES = 'notes/'

export interface ManifestFile {
  path: string
  size: number
  sha256: string
}

export interface Manifest {
  format: 1
  createdAt: number
  /** Pages: Markdown files outside .tandem. */
  pages: number
  files: ManifestFile[]
}

/** Files of the notes folder never backed up: the live database copy (a fresh one is), litter. */
function skipped(path: string): boolean {
  const name = path.split('/').at(-1)!
  return (
    name === '.DS_Store' ||
    /^\.tandem\/tandem\.db(-wal|-shm)?$/.test(path) ||
    (path.startsWith('.tandem/') && name.endsWith('.tmp'))
  )
}

/** The notes folder's directories and files, relative, sorted (symbolic links aside). */
async function walk(root: string): Promise<{ dirs: string[]; files: string[] }> {
  const dirs: string[] = []
  const files: string[] = []
  const visit = async (folder: string) => {
    const entries = await readdir(folder, { withFileTypes: true })
    for (const item of entries.toSorted((a, b) => a.name.localeCompare(b.name))) {
      const path = join(folder, item.name)
      const rel = relative(root, path).split(sep).join('/')
      if (item.isDirectory()) {
        dirs.push(rel)
        await visit(path)
      } else if (item.isFile() && !skipped(rel)) {
        files.push(rel)
      }
    }
  }
  await visit(root)
  return { dirs, files }
}

// --- tar --------------------------------------------------------------------------------------

const BLOCK = 512

function octal(value: number, length: number): string {
  return `${value.toString(8).padStart(length - 1, '0')}\0`
}

function header(name: string, size: number, type: '0' | '5' | 'x', mtime: number): Buffer {
  const block = Buffer.alloc(BLOCK)
  block.write(name.slice(0, 99), 0, 'utf8')
  block.write(octal(type === '5' ? 0o755 : 0o644, 8), 100)
  block.write(octal(0, 8), 108)
  block.write(octal(0, 8), 116)
  block.write(octal(size, 12), 124)
  block.write(octal(Math.floor(mtime / 1000), 12), 136)
  block.write('        ', 148)
  block.write(type, 156)
  block.write('ustar\0', 257)
  block.write('00', 263)
  let sum = 0
  for (const byte of block) sum += byte
  block.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148)
  return block
}

function padding(size: number): Buffer {
  return Buffer.alloc((BLOCK - (size % BLOCK)) % BLOCK)
}

/** A PAX record, "<length> path=<value>\n", its length counting itself. */
function paxRecord(key: string, value: string): string {
  const body = ` ${key}=${value}\n`
  let length = Buffer.byteLength(body)
  while (Buffer.byteLength(`${length}${body}`) !== length)
    length = Buffer.byteLength(`${length}${body}`)
  return `${length}${body}`
}

function* entry(path: string, type: '0' | '5', data: Buffer, mtime: number): Generator<Buffer> {
  // Long or non-ASCII names: in a PAX header before the entry (ustar alone keeps 99 bytes).
  if (Buffer.byteLength(path) > 99 || /[^\x20-\x7e]/.test(path)) {
    const pax = Buffer.from(paxRecord('path', path))
    yield header('PaxHeader', pax.length, 'x', mtime)
    yield pax
    yield padding(pax.length)
  }
  yield header(path.replace(/[^\x20-\x7e]/g, '_'), data.length, type, mtime)
  if (data.length) {
    yield data
    yield padding(data.length)
  }
}

/**
 * The backup's archive, gzipped: `notesDir`'s content, with `databaseCopy` as
 * `.tandem/tandem.db`, then the manifest (`onManifest` gets it too).
 */
export function createArchive(
  notesDir: string,
  databaseCopy: string,
  now: number,
  onManifest?: (manifest: Manifest) => void,
): AsyncIterable<Buffer> {
  async function* tar(): AsyncGenerator<Buffer> {
    const { dirs, files } = await walk(notesDir)
    const manifest: Manifest = { format: 1, createdAt: now, pages: 0, files: [] }
    for (const dir of dirs) yield* entry(`${NOTES}${dir}/`, '5', Buffer.alloc(0), now)
    const all = files.map((path) => ({ path, from: join(notesDir, path) }))
    all.push({ path: '.tandem/tandem.db', from: databaseCopy })
    for (const { path, from } of all) {
      // Gone since the listing (deleted meanwhile): left out.
      const data = await readFile(from).catch(() => null)
      if (!data) continue
      manifest.files.push({
        path,
        size: data.length,
        sha256: createHash('sha256').update(data).digest('hex'),
      })
      if (path.endsWith('.md') && !path.startsWith('.tandem/')) manifest.pages++
      yield* entry(`${NOTES}${path}`, '0', data, now)
    }
    yield* entry(MANIFEST, '0', Buffer.from(JSON.stringify(manifest, null, 2)), now)
    yield Buffer.alloc(BLOCK * 2)
    onManifest?.(manifest)
  }
  // pipeline, not pipe: an error reading the folder must reach whoever reads the archive.
  return pipeline(Readable.from(tar()), createGzip(), () => {})
}

/** A safe relative path inside the archive's notes, or null. */
function safePath(path: string): string | null {
  if (!path.startsWith(NOTES)) return null
  const rel = path.slice(NOTES.length).replace(/\/$/, '')
  if (!rel || rel.startsWith('/') || rel.split('/').some((part) => part === '..' || part === '')) {
    return null
  }
  return rel
}

export class ArchiveError extends Error {}

export interface ExtractResult {
  manifest: Manifest
  /** Files whose content doesn't match the manifest, or that are missing. */
  mismatches: string[]
}

/**
 * Extracts a gzipped backup archive into `target` (the notes folder's content), and checks every
 * file against the manifest.
 */
export async function extractArchive(
  gzipped: AsyncIterable<Uint8Array>,
  target: string,
): Promise<ExtractResult> {
  const gunzip = pipeline(Readable.from(gzipped), createGunzip(), () => {})
  let pending = Buffer.alloc(0)
  let manifest: Manifest | null = null
  const written = new Map<string, string>()
  let paxPath: string | null = null
  let ended = false

  const iterator = gunzip[Symbol.asyncIterator]() as AsyncIterator<Buffer>
  const need = async (length: number) => {
    while (pending.length < length) {
      const next = await iterator.next()
      if (next.done) throw new ArchiveError('The archive is incomplete.')
      pending = Buffer.concat([pending, next.value])
    }
  }
  const take = async (length: number) => {
    await need(length)
    const value = pending.subarray(0, length)
    pending = pending.subarray(length)
    return Buffer.from(value)
  }

  await mkdir(target, { recursive: true })
  while (!ended) {
    const block = await take(BLOCK)
    if (block.every((byte) => byte === 0)) {
      ended = true
      break
    }
    const size = Number.parseInt(
      block.toString('latin1', 124, 136).replace(/\0.*$/, '').trim() || '0',
      8,
    )
    const type = String.fromCharCode(block[156]!)
    const rawName = block.toString('utf8', 0, 100).replace(/\0.*$/s, '')
    const data = await take(size)
    await take((BLOCK - (size % BLOCK)) % BLOCK)
    if (type === 'x') {
      const match = /\d+ path=(.*)\n/.exec(data.toString('utf8'))
      paxPath = match?.[1] ?? null
      continue
    }
    const name = paxPath ?? rawName
    paxPath = null
    if (name === MANIFEST) {
      manifest = JSON.parse(data.toString('utf8')) as Manifest
      continue
    }
    const rel = safePath(name)
    if (!rel) throw new ArchiveError(`Unexpected path in the archive: ${name}`)
    const path = join(target, ...rel.split('/'))
    if (type === '5') {
      await mkdir(path, { recursive: true })
    } else if (type === '0' || type === '\0') {
      await mkdir(dirname(path), { recursive: true })
      await writeFile(path, data)
      written.set(rel, createHash('sha256').update(data).digest('hex'))
    }
  }
  if (!manifest) throw new ArchiveError('The archive has no manifest: it is incomplete.')
  const mismatches = manifest.files
    .filter((file) => written.get(file.path) !== file.sha256)
    .map((file) => file.path)
  return { manifest, mismatches }
}
