// Backups' encryption: a generated 256-bit key, written for people as a recovery key, and the
// encrypted file format.
//
// Format (v1), every backup file:
//   "TANDEMB1" (8 bytes) · key id (8) · nonce prefix (7, random)
//   then chunks of AES-256-GCM: 64 KiB of plaintext each (the last one shorter, maybe empty),
//   each followed by its 16-byte tag.
// A chunk's nonce is the prefix, its number (4 bytes, big-endian) and 1 on the last chunk
// (0 otherwise); the 23-byte header is every chunk's additional data. So a chunk can't be
// changed, moved, dropped or added, and a file cut short fails (its last chunk isn't marked
// last): the "STREAM" construction. The key id tells which key a file needs without trying it.
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto'

const MAGIC = Buffer.from('TANDEMB1')
const KEY_ID_LENGTH = 8
const PREFIX_LENGTH = 7
export const HEADER_LENGTH = MAGIC.length + KEY_ID_LENGTH + PREFIX_LENGTH
const CHUNK = 64 * 1024
const TAG = 16

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'

export class BackupKeyError extends Error {}

export function generateKey(): Buffer {
  return randomBytes(32)
}

function keyHash(key: Buffer): Buffer {
  return createHash('sha256').update('tandem-backup-key\0').update(key).digest()
}

/** Short, to compare keys by eye (Settings, the recovery kit): `ab12-cd34`. */
export function keyFingerprint(key: Buffer): string {
  const hex = keyHash(key).subarray(0, 4).toString('hex')
  return `${hex.slice(0, 4)}-${hex.slice(4)}`
}

function keyId(key: Buffer): Buffer {
  return keyHash(key).subarray(0, KEY_ID_LENGTH)
}

/**
 * The key as people write it: base32 of the key and a 2-byte checksum (typos are caught), in
 * 11 groups of 5 letters and digits.
 */
export function encodeRecoveryKey(key: Buffer): string {
  const bytes = Buffer.concat([key, createHash('sha256').update(key).digest().subarray(0, 2)])
  let bits = 0
  let value = 0
  let out = ''
  for (const byte of bytes) {
    value = (value << 8) | byte
    bits += 8
    while (bits >= 5) {
      out += ALPHABET[(value >>> (bits - 5)) & 31]
      bits -= 5
    }
  }
  if (bits > 0) out += ALPHABET[(value << (5 - bits)) & 31]
  return out.match(/.{1,5}/g)!.join('-')
}

/** Reads a recovery key (spaces, dashes and case don't matter). */
export function decodeRecoveryKey(text: string): Buffer {
  const clean = text.toUpperCase().replace(/[\s-]/g, '')
  if (clean.length !== 55 || [...clean].some((char) => !ALPHABET.includes(char))) {
    throw new BackupKeyError('This is not a recovery key: 55 letters and digits, in 11 groups.')
  }
  let bits = 0
  let value = 0
  const bytes: number[] = []
  for (const char of clean) {
    value = ((value << 5) | ALPHABET.indexOf(char)) & 0xffff
    bits += 5
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 255)
      bits -= 8
    }
  }
  const all = Buffer.from(bytes.slice(0, 34))
  const key = all.subarray(0, 32)
  const check = createHash('sha256').update(key).digest().subarray(0, 2)
  if (!timingSafeEqual(check, all.subarray(32, 34))) {
    throw new BackupKeyError('This recovery key has a typo: check it letter by letter.')
  }
  return Buffer.from(key)
}

function prefixOf(header: Buffer): Buffer {
  return header.subarray(MAGIC.length + KEY_ID_LENGTH)
}

function nonce(prefix: Buffer, index: number, last: boolean): Buffer {
  const value = Buffer.alloc(12)
  prefix.copy(value, 0)
  value.writeUInt32BE(index, PREFIX_LENGTH)
  value[11] = last ? 1 : 0
  return value
}

/** Re-chunks a byte stream into blocks of `size` (the last one shorter). */
async function* blocks(source: AsyncIterable<Uint8Array>, size: number) {
  let pending = Buffer.alloc(0)
  for await (const piece of source) {
    pending = pending.length ? Buffer.concat([pending, piece]) : Buffer.from(piece)
    while (pending.length >= size) {
      yield pending.subarray(0, size)
      pending = pending.subarray(size)
    }
  }
  yield pending
}

/** Encrypts a stream into the backup format. */
export async function* encrypt(
  source: AsyncIterable<Uint8Array>,
  key: Buffer,
): AsyncGenerator<Buffer> {
  const header = Buffer.concat([MAGIC, keyId(key), randomBytes(PREFIX_LENGTH)])
  const prefix = header.subarray(MAGIC.length + KEY_ID_LENGTH)
  yield header
  let index = 0
  // One block behind, to know which is the last.
  let previous: Buffer | null = null
  const seal = (plain: Buffer, last: boolean) => {
    const cipher = createCipheriv('aes-256-gcm', key, nonce(prefix, index++, last))
    cipher.setAAD(header)
    return Buffer.concat([cipher.update(plain), cipher.final(), cipher.getAuthTag()])
  }
  for await (const block of blocks(source, CHUNK)) {
    if (previous) yield seal(previous, false)
    previous = block
  }
  yield seal(previous ?? Buffer.alloc(0), true)
}

/** Whether these bytes start like a backup file, and the key they need matches `key`. */
export function inspectHeader(
  header: Buffer,
  key?: Buffer,
): { backup: boolean; keyMatches: boolean } {
  const backup = header.length >= HEADER_LENGTH && header.subarray(0, MAGIC.length).equals(MAGIC)
  const id = header.subarray(MAGIC.length, MAGIC.length + KEY_ID_LENGTH)
  return { backup, keyMatches: backup && !!key && id.equals(keyId(key)) }
}

/** Decrypts the backup format; throws on a wrong key or a changed or truncated file. */
export async function* decrypt(
  source: AsyncIterable<Uint8Array>,
  key: Buffer,
): AsyncGenerator<Buffer> {
  let header: Buffer | null = null
  let index = 0
  let previous: Buffer | null = null
  const open = (sealed: Buffer, last: boolean) => {
    if (sealed.length < TAG) throw new BackupKeyError('This backup file is incomplete.')
    const decipher = createDecipheriv('aes-256-gcm', key, nonce(prefixOf(header!), index++, last))
    decipher.setAAD(header!)
    decipher.setAuthTag(sealed.subarray(sealed.length - TAG))
    try {
      return Buffer.concat([
        decipher.update(sealed.subarray(0, sealed.length - TAG)),
        decipher.final(),
      ])
    } catch {
      throw new BackupKeyError('This backup file was changed or cut short: it fails its check.')
    }
  }
  for await (const block of blocks(
    headerFirst(source, (value) => (header = value)),
    CHUNK + TAG,
  )) {
    if (previous) yield open(previous, false)
    previous = block
  }
  yield open(previous ?? Buffer.alloc(0), true)

  async function* headerFirst(input: AsyncIterable<Uint8Array>, take: (value: Buffer) => void) {
    let pending = Buffer.alloc(0)
    let taken = false
    for await (const piece of input) {
      if (taken) {
        yield piece
        continue
      }
      pending = Buffer.concat([pending, piece])
      if (pending.length >= HEADER_LENGTH) {
        const value = Buffer.from(pending.subarray(0, HEADER_LENGTH))
        const { backup, keyMatches } = inspectHeader(value, key)
        if (!backup) throw new BackupKeyError('This is not a Tandem backup file.')
        if (!keyMatches) {
          throw new BackupKeyError('This backup was made with another encryption key.')
        }
        take(value)
        taken = true
        yield pending.subarray(HEADER_LENGTH)
      }
    }
    if (!taken) throw new BackupKeyError('This is not a Tandem backup file.')
  }
}
