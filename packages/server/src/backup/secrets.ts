// Where backups' secrets are kept (the S3 credentials and the encryption key): never in the
// notes folder (it is synced, and backed up), never in the database, never sent to the web app
// (except the recovery kit, asked for on purpose).
//
// - On a Mac (the standalone app): the login Keychain, through Apple's `security` command, items
//   "Tandem backup" / <name>. Values go through its standard input (`security -i`), never its
//   arguments (which any process can list), base64-encoded (no quoting to get wrong).
// - In development and tests: a file readable only by its owner (no Keychain in Docker).
import { execFile, spawn } from 'node:child_process'
import { chmod, mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { promisify } from 'node:util'

export type SecretName = 's3-credentials' | 'encryption-key'

export interface SecretStore {
  /** What the store is, for Settings ("the Keychain"). */
  readonly label: string
  get(name: SecretName): Promise<string | null>
  set(name: SecretName, value: string): Promise<void>
  delete(name: SecretName): Promise<void>
}

export const KEYCHAIN_SERVICE = 'Tandem backup'

export function keychainStore(service = KEYCHAIN_SERVICE): SecretStore {
  const run = promisify(execFile)
  return {
    label: 'the macOS Keychain',
    async get(name) {
      try {
        const { stdout } = await run('security', [
          'find-generic-password',
          '-s',
          service,
          '-a',
          name,
          '-w',
        ])
        return Buffer.from(stdout.trim(), 'base64').toString('utf8')
      } catch (error) {
        // 44: no such item.
        if ((error as { code?: number }).code === 44) return null
        throw new Error(`Can't read the Keychain: ${(error as Error).message}`, { cause: error })
      }
    },
    async set(name, value) {
      const encoded = Buffer.from(value, 'utf8').toString('base64')
      await new Promise<void>((resolve, reject) => {
        const child = spawn('security', ['-i'], { stdio: ['pipe', 'ignore', 'pipe'] })
        let errors = ''
        child.stderr.on('data', (chunk: Buffer) => (errors += chunk.toString()))
        child.on('error', reject)
        child.on('close', (code) =>
          code === 0 && !errors.trim()
            ? resolve()
            : reject(new Error(`Can't write in the Keychain: ${errors.trim() || `exit ${code}`}`)),
        )
        child.stdin.end(`add-generic-password -U -s "${service}" -a ${name} -w ${encoded}\n`)
      })
    },
    async delete(name) {
      await run('security', ['delete-generic-password', '-s', service, '-a', name]).catch(() => {})
    },
  }
}

/** Secrets in a JSON file (mode 600): development and tests only. */
export function fileStore(path: string): SecretStore {
  const read = async (): Promise<Record<string, string>> => {
    try {
      return JSON.parse(await readFile(path, 'utf8')) as Record<string, string>
    } catch {
      return {}
    }
  }
  const write = async (values: Record<string, string>) => {
    await mkdir(dirname(path), { recursive: true })
    await writeFile(`${path}.tmp`, JSON.stringify(values), { mode: 0o600 })
    await chmod(`${path}.tmp`, 0o600)
    await rename(`${path}.tmp`, path)
  }
  return {
    label: 'a file (development)',
    async get(name) {
      return (await read())[name] ?? null
    },
    async set(name, value) {
      await write({ ...(await read()), [name]: value })
    },
    async delete(name) {
      const values = await read()
      delete values[name]
      await write(values)
    },
  }
}
