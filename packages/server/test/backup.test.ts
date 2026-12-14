import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.ts'
import { createClient } from '../src/client.ts'
import { createArchive, extractArchive } from '../src/backup/archive.ts'
import {
  decodeRecoveryKey,
  decrypt,
  encodeRecoveryKey,
  encrypt,
  generateKey,
  keyFingerprint,
} from '../src/backup/crypto.ts'
import {
  backupDue,
  backupEntries,
  backupKey,
  detectSync,
  nextBackupAt,
  tierFor,
} from '../src/backup/policy.ts'
import { createS3Client, sign } from '../src/backup/s3.ts'
import {
  backupAccessPolicy as accessPolicy,
  backupLifecycleRules as lifecycleRules,
} from '@tandem/shared'
import { fileStore } from '../src/backup/secrets.ts'
import { BackupService } from '../src/backup/service.ts'
import { createFakeS3, type FakeS3Options } from '../scripts/fake-s3.ts'
import { createTestVault } from './helpers.ts'

const temporary: string[] = []
afterEach(async () => {
  while (temporary.length) await rm(temporary.pop()!, { recursive: true, force: true })
})
async function tempDir(name = 'tandem-backup-test-') {
  const dir = await mkdtemp(join(tmpdir(), name))
  temporary.push(dir)
  return dir
}

async function collect(source: AsyncIterable<Uint8Array>) {
  const chunks: Buffer[] = []
  for await (const chunk of source) chunks.push(Buffer.from(chunk))
  return Buffer.concat(chunks)
}
async function* once(buffer: Buffer) {
  yield buffer
}

describe('backup encryption', () => {
  it('writes the key as a recovery key and reads it back, catching typos', () => {
    const key = generateKey()
    const text = encodeRecoveryKey(key)
    expect(text).toMatch(/^([A-Z2-7]{5}-){10}[A-Z2-7]{5}$/)
    expect(decodeRecoveryKey(text.toLowerCase().replace(/-/g, ' '))).toEqual(key)
    const typo = (text[0] === 'A' ? 'B' : 'A') + text.slice(1)
    expect(() => decodeRecoveryKey(typo)).toThrow(/typo/)
    expect(() => decodeRecoveryKey('nope')).toThrow(/not a recovery key/)
    expect(keyFingerprint(key)).toMatch(/^[0-9a-f]{4}-[0-9a-f]{4}$/)
  })

  it.each([0, 1, 65536, 65536 * 2 + 17])('round-trips %i bytes', async (size) => {
    const key = generateKey()
    const plain = Buffer.alloc(size, 7)
    const sealed = await collect(encrypt(once(plain), key))
    expect(sealed.includes(Buffer.alloc(Math.min(size, 64), 7)) && size >= 64).toBe(false)
    expect(await collect(decrypt(once(sealed), key))).toEqual(plain)
  })

  it('refuses a wrong key, a changed file and a cut one', async () => {
    const key = generateKey()
    const sealed = await collect(encrypt(once(Buffer.alloc(150_000, 1)), key))
    await expect(collect(decrypt(once(sealed), generateKey()))).rejects.toThrow(/another/)
    const changed = Buffer.from(sealed)
    changed[1000] = changed[1000]! ^ 1
    await expect(collect(decrypt(once(changed), key))).rejects.toThrow(/changed or cut/)
    // Cut at a chunk's end: the last one left isn't marked last.
    const cut = sealed.subarray(0, 23 + 65552)
    await expect(collect(decrypt(once(cut), key))).rejects.toThrow(/changed or cut|incomplete/)
    await expect(collect(decrypt(once(Buffer.from('hello')), key))).rejects.toThrow(/not a Tandem/)
  })
})

describe('S3 signing', () => {
  // Amazon's examples (S3 API Reference › Signature Version 4 › Examples).
  const credentials = {
    accessKeyId: 'AKIAIOSFODNN7EXAMPLE',
    secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
  }
  const empty = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'

  it('signs a GET Object as Amazon does', () => {
    const authorization = sign({
      method: 'GET',
      url: new URL('https://examplebucket.s3.amazonaws.com/test.txt'),
      headers: {
        range: 'bytes=0-9',
        'x-amz-content-sha256': empty,
        'x-amz-date': '20130524T000000Z',
      },
      payloadHash: empty,
      region: 'us-east-1',
      credentials,
      amzDate: '20130524T000000Z',
    })
    expect(authorization).toBe(
      'AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request, SignedHeaders=host;range;x-amz-content-sha256;x-amz-date, Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41',
    )
  })

  it('signs a listing (query string) as Amazon does', () => {
    const authorization = sign({
      method: 'GET',
      url: new URL('https://examplebucket.s3.amazonaws.com/?max-keys=2&prefix=J'),
      headers: { 'x-amz-content-sha256': empty, 'x-amz-date': '20130524T000000Z' },
      payloadHash: empty,
      region: 'us-east-1',
      credentials,
      amzDate: '20130524T000000Z',
    })
    expect(authorization).toContain(
      'Signature=34b48302e7b5fa45bde8084f4b7868a86f0a534bc59db6670ed5711ef69dc6f7',
    )
  })

  it('talks to a bucket: put, get, list in pages, settings', async () => {
    const fake = createFakeS3({ pageSize: 2, lifecycle: null, versioning: false })
    const client = createS3Client(
      { endpoint: 'http://localhost:9000', region: 'auto', bucket: 'tandem-test', prefix: '' },
      fake.options,
      { fetch: fake.fetch },
    )
    for (const name of ['a b.txt', 'c+d.txt', 'é/f.txt']) {
      await client.put(`x/${name}`, Buffer.from(name), { sha256: 'abc' })
    }
    expect((await client.list('x/')).map((object) => object.key)).toEqual([
      'x/a b.txt',
      'x/c+d.txt',
      'x/é/f.txt',
    ])
    const { body, metadata } = await client.get('x/a b.txt')
    expect((await collect(body)).toString()).toBe('a b.txt')
    expect(metadata.sha256).toBe('abc')
    expect(await client.versioning()).toBeNull()
    expect(await client.objectLock()).toBe(false)
    expect(await client.lifecycle()).toEqual([])
    await expect(client.delete('x/a b.txt')).rejects.toThrow(/AccessDenied/)
    await expect(client.get('missing')).rejects.toThrow(/NoSuchKey/)
    const wrong = createS3Client(
      { endpoint: 'http://localhost:9000', region: 'auto', bucket: 'tandem-test', prefix: '' },
      { accessKeyId: fake.options.accessKeyId, secretAccessKey: 'wrong' },
      { fetch: fake.fetch },
    )
    await expect(wrong.list('')).rejects.toThrow(/SignatureDoesNotMatch/)
  })

  it('puts the bucket in the host name on Amazon', async () => {
    const urls: string[] = []
    const client = createS3Client(
      {
        endpoint: 'https://s3.eu-west-3.amazonaws.com',
        region: 'eu-west-3',
        bucket: 'notes',
        prefix: '',
      },
      { accessKeyId: 'a', secretAccessKey: 'b' },
      {
        fetch: (async (url: URL) => {
          urls.push(String(url))
          return new Response('<ListBucketResult></ListBucketResult>')
        }) as unknown as typeof fetch,
      },
    )
    await client.list('tandem/')
    expect(urls[0]).toBe('https://notes.s3.eu-west-3.amazonaws.com/?list-type=2&prefix=tandem%2F')
  })
})

describe('backup archive', () => {
  it('holds the notes folder and a database copy, and restores them identical', async () => {
    const notes = await tempDir()
    await mkdir(join(notes, 'Projects', 'Empty'), { recursive: true })
    await mkdir(join(notes, '.tandem', 'history'), { recursive: true })
    const long = `${'Très long nom '.repeat(12)}.md`
    await writeFile(join(notes, 'Projects', long), '# Long')
    await writeFile(join(notes, 'Home.md'), '# Home')
    await writeFile(join(notes, '.tandem', 'history', 'v1.md'), 'old')
    await writeFile(join(notes, '.tandem', 'tandem.db'), 'live copy, left out')
    await writeFile(join(notes, '.DS_Store'), 'litter')
    const database = join(await tempDir(), 'snapshot.db')
    await writeFile(database, 'snapshot')

    let manifest: unknown
    const gzipped = await collect(createArchive(notes, database, 1, (value) => (manifest = value)))
    const target = await tempDir()
    const result = await extractArchive(once(gzipped), target)
    expect(result.mismatches).toEqual([])
    expect(result.manifest).toEqual(manifest)
    expect(result.manifest.pages).toBe(2)
    expect(await readFile(join(target, 'Projects', long), 'utf8')).toBe('# Long')
    expect(await readFile(join(target, '.tandem', 'tandem.db'), 'utf8')).toBe('snapshot')
    expect((await stat(join(target, 'Projects', 'Empty'))).isDirectory()).toBe(true)
    expect(await readdir(target)).not.toContain('.DS_Store')
  })
})

const day = (iso: string) => new Date(iso).getTime()

describe('backup policy', () => {
  it('puts the first backup of a year, then of a month, in their tiers', () => {
    expect(tierFor(day('2026-11-22T10:00:00Z'), [])).toBe('yearly')
    const yearly = {
      key: 'k',
      tier: 'yearly' as const,
      createdAt: day('2026-11-02T10:00:00Z'),
      size: 1,
    }
    expect(tierFor(day('2026-11-22T10:00:00Z'), [yearly])).toBe('daily')
    expect(tierFor(day('2026-12-01T10:00:00Z'), [yearly])).toBe('monthly')
  })

  it('names backups and reads the names back', () => {
    const key = backupKey('tandem', 'daily', day('2026-11-22T10:13:05Z'))
    expect(key).toBe('tandem/daily/2026-11-22T10-13-05Z.tandem')
    expect(
      backupEntries('tandem', [
        { key, size: 3 },
        { key: 'tandem/daily/probe.txt', size: 1 },
      ]),
    ).toEqual([{ key, tier: 'daily', createdAt: day('2026-11-22T10:13:05Z'), size: 3 }])
  })

  it('backs up once a day', () => {
    const now = new Date(2026, 10, 22, 15).getTime()
    expect(backupDue(now, null)).toBe(true)
    expect(backupDue(now, new Date(2026, 10, 22, 1).getTime())).toBe(false)
    expect(backupDue(now, new Date(2026, 10, 21, 23).getTime())).toBe(true)
    expect(nextBackupAt(now, new Date(2026, 10, 22, 1).getTime())).toBe(
      new Date(2026, 10, 23).getTime(),
    )
  })

  it('finds the sync service from the folder', () => {
    const home = homedir()
    expect(detectSync(join(home, 'Library/Mobile Documents/com~apple~CloudDocs/Notes'))).toBe(
      'iCloud Drive',
    )
    expect(detectSync(join(home, 'Library/CloudStorage/GoogleDrive-me@x.com/My Drive/Notes'))).toBe(
      'Google Drive',
    )
    expect(detectSync(join(home, 'Library/CloudStorage/Nextcloud-x/Notes'))).toBe('Nextcloud-x')
    expect(detectSync(join(home, 'Dropbox/Notes'))).toBe('Dropbox')
    expect(detectSync(join(home, 'Documents/Notes'))).toBeNull()
  })

  it('gives the bucket rules and the access policy', () => {
    expect(
      lifecycleRules('tandem').Rules.map((rule) => [rule.Filter.Prefix, rule.Expiration.Days]),
    ).toEqual([
      ['tandem/daily/', 30],
      ['tandem/monthly/', 365],
      ['tandem/yearly/', 1096],
    ])
    const actions = accessPolicy('b', 'tandem').Statement.flatMap((statement) => statement.Action)
    expect(actions).not.toContain('s3:DeleteObject')
  })
})

async function setup(s3: FakeS3Options = {}) {
  const test = await createTestVault()
  const fake = createFakeS3(s3)
  const stateDir = await tempDir()
  let now = new Date('2026-11-22T10:00:00Z').getTime()
  const service = new BackupService({
    dataDir: test.dataDir,
    stateDir,
    secrets: fileStore(join(stateDir, 'secrets.json')),
    snapshotDatabase: (target) => test.database.backup(target),
    now: () => now,
    fetch: fake.fetch,
    tmpDir: await tempDir(),
  })
  const configure = async () => {
    await service.updateConfig({
      enabled: true,
      storage: {
        endpoint: 'http://localhost:9000/',
        region: 'auto',
        bucket: 'tandem-test',
        prefix: '/tandem/',
      },
    })
    await service.setCredentials(fake.options)
    return service.setKey({})
  }
  return { ...test, fake, service, stateDir, configure, advance: (ms: number) => (now += ms) }
}

async function finished(service: BackupService) {
  for (let i = 0; i < 200; i++) {
    const check = await service.currentCheck()
    if (check?.result) return check
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  throw new Error('The check did not finish')
}

describe('backup service', () => {
  it('says what is missing before anything is set up', async () => {
    const { service } = await setup()
    await expect(service.backupNow()).rejects.toThrow(
      /the storage, its credentials, an encryption key/,
    )
    const status = await service.status()
    expect(status).toMatchObject({
      available: true,
      accessKeyHint: null,
      keyFingerprint: null,
      nextBackupAt: null,
    })
    expect(status.lastAttempt?.error).toMatch(/Backups need/)
  })

  it('refuses bad storage settings', async () => {
    const { service } = await setup()
    const storage = {
      endpoint: 'http://s3.example.com',
      region: '',
      bucket: 'ok-bucket',
      prefix: '',
    }
    await expect(service.updateConfig({ storage })).rejects.toThrow(/https/)
    await expect(
      service.updateConfig({ storage: { ...storage, endpoint: 'nope' } }),
    ).rejects.toThrow(/web address/)
    await expect(
      service.updateConfig({ storage: { ...storage, endpoint: 'https://x.com', bucket: 'A' } }),
    ).rejects.toThrow(/bucket/)
  })

  it('backs up the notes encrypted, and restores them next to the notes folder', async () => {
    const { vault, service, fake, configure, dataDir } = await setup()
    await vault.createPage({ title: 'Plans', content: '# Plans\n\nSecret plans', author: 'owner' })
    const { recoveryKey, fingerprint } = await configure()
    expect((await service.status()).keyFingerprint).toBe(fingerprint)
    await expect(service.setKey({})).rejects.toThrow(/already/)

    const entry = await service.backupNow()
    expect(entry).toMatchObject({
      key: 'tandem/yearly/2026-11-22T10-00-00Z.tandem',
      tier: 'yearly',
    })
    const stored = fake.objects.get(entry.key)!
    expect(stored.body.includes(Buffer.from('Secret plans'))).toBe(false)
    expect(stored.metadata.sha256).toMatch(/^[0-9a-f]{64}$/)
    expect(await service.list()).toEqual([entry])

    const restored = await service.restore(entry.key)
    temporary.push(restored.path)
    expect(restored.path).toBe(`${dataDir} restored 2026-11-22`)
    expect(await readFile(join(restored.path, 'Plans.md'), 'utf8')).toContain('Secret plans')
    expect(await readdir(join(restored.path, '.tandem'))).toContain('tandem.db')

    // The recovery kit has it all; the key typed in elsewhere opens the same backups.
    const kit = await service.recoveryKit()
    expect(kit).toMatchObject({
      recoveryKey,
      accessKeyId: fake.options.accessKeyId,
      storage: { prefix: 'tandem' },
    })
    await service.setKey({ replace: true })
    await expect(service.restore(entry.key)).rejects.toThrow(/another encryption key/)
    await service.setKey({ recoveryKey, replace: true })
    expect((await service.status()).config.keySavedAt).not.toBeNull()
    const again = await service.restore(entry.key)
    temporary.push(again.path)
    expect(again.path).toBe(`${dataDir} restored 2026-11-22 2`)
  })

  it('runs once a day when on, and retries an hour after a failure', async () => {
    const { service, configure, advance, fake } = await setup()
    expect(await service.scheduled()).toBe(false)
    await configure()
    expect(await service.scheduled()).toBe(true)
    expect(await service.scheduled()).toBe(false)
    advance(24 * 3600_000)
    fake.options.secretAccessKey = 'changed'
    await expect(service.scheduled()).rejects.toThrow(/SignatureDoesNotMatch/)
    advance(10 * 60_000)
    expect(await service.scheduled()).toBe(false)
    fake.options.secretAccessKey = 'test/secret+key'
    advance(3600_000)
    expect(await service.scheduled()).toBe(true)
    expect([...fake.objects.keys()].map((key) => key.split('/')[1])).toEqual(['yearly', 'daily'])
  })

  it('checks everything, step by step, and says what is right', async () => {
    const { service, configure } = await setup()
    await configure()
    await service.updateConfig({ keySaved: true, folderSynced: true })
    await service.startCheck()
    await expect(service.startCheck()).rejects.toThrow(/already running/)
    const check = await finished(service)
    expect(check.steps.map((step) => [step.id, step.status])).toEqual([
      ['setup', 'ok'],
      ['synced', 'ok'],
      ['key-saved', 'ok'],
      ['schedule', 'warning'],
      ['connect', 'ok'],
      ['upload', 'ok'],
      ['download', 'ok'],
      ['encrypted', 'ok'],
      ['restore', 'ok'],
      ['protection', 'ok'],
      ['retention', 'ok'],
    ])
    expect(check.result).toBe('warning')
    expect(check.steps.find((step) => step.id === 'restore')!.detail).toMatch(/identical/)
    expect((await service.status()).lastCheck).toMatchObject({ result: 'warning' })
  })

  it('warns about a bucket that keeps nothing and credentials that delete', async () => {
    const { service, configure } = await setup({
      canDelete: true,
      versioning: false,
      lifecycle: null,
    })
    await configure()
    await service.startCheck()
    const check = await finished(service)
    const status = (id: string) => check.steps.find((step) => step.id === id)
    expect(status('protection')).toMatchObject({
      status: 'warning',
      detail: expect.stringMatching(/can delete/),
    })
    expect(status('retention')).toMatchObject({
      status: 'warning',
      detail: expect.stringMatching(/forever/),
    })
    expect(status('key-saved')!.status).toBe('warning')
  })

  it('saves its state one change at a time, however many come at once', async () => {
    const { service, configure } = await setup()
    await configure()
    await Promise.all([
      service.updateConfig({ rulesConfirmed: true }),
      service.updateConfig({ rulesConfirmed: true }),
      service.updateConfig({ rulesConfirmed: true }),
    ])
    expect((await service.status()).config.rulesConfirmedAt).not.toBeNull()
  })

  it('trusts the owner for lifecycle rules that the credentials cannot read', async () => {
    const { service, configure } = await setup({ canReadSettings: false })
    await configure()
    await service.startCheck()
    let check = await finished(service)
    expect(check.steps.find((step) => step.id === 'retention')).toMatchObject({
      status: 'warning',
      detail: expect.stringMatching(/lifecycle rules are set/),
    })
    await service.updateConfig({ rulesConfirmed: true })
    expect((await service.status()).config.rulesConfirmedAt).not.toBeNull()
    await service.startCheck()
    check = await finished(service)
    expect(check.steps.find((step) => step.id === 'retention')).toMatchObject({
      status: 'ok',
      detail: expect.stringMatching(/you confirmed/),
    })
  })

  it('stops the check where the storage fails', async () => {
    const { service, configure, fake } = await setup()
    await configure()
    fake.options.bucket = 'other'
    await service.startCheck()
    const check = await finished(service)
    expect(check.result).toBe('error')
    expect(check.steps.find((step) => step.id === 'connect')!.status).toBe('error')
    expect(check.steps.find((step) => step.id === 'restore')!.status).toBe('skipped')
  })
})

describe('backup API', () => {
  it('says backups are not offered without a service', async () => {
    const { vault } = await createTestVault()
    const app = createApp(vault)
    const client = createClient('http://localhost', {
      fetch: ((...args: Parameters<typeof fetch>) => app.request(...args)) as typeof fetch,
    })
    const status = await (await client.backup.$get()).json()
    expect(status).toMatchObject({
      available: false,
      reason: expect.stringMatching(/installed app/),
    })
    const run = await client.backup.run.$post()
    expect(run.status).toBe(400)
  })

  it('sets up and backs up through the API, never sending secrets back', async () => {
    const test = await createTestVault()
    const fake = createFakeS3()
    const stateDir = await tempDir()
    const backups = new BackupService({
      dataDir: test.dataDir,
      stateDir,
      secrets: fileStore(join(stateDir, 'secrets.json')),
      snapshotDatabase: (target) => test.database.backup(target),
      fetch: fake.fetch,
    })
    const app = createApp(test.vault, { backups })
    const client = createClient('http://localhost', {
      fetch: ((...args: Parameters<typeof fetch>) => app.request(...args)) as typeof fetch,
    })
    await client.backup.$patch({
      json: {
        enabled: true,
        storage: {
          endpoint: 'http://localhost:9000',
          region: 'auto',
          bucket: 'tandem-test',
          prefix: 'tandem',
        },
      },
    })
    await client.backup.credentials.$put({ json: fake.options })
    const key = await (await client.backup.key.$post({ json: {} })).json()
    expect(key.recoveryKey).toMatch(/-/)
    const status = await (await client.backup.$get()).json()
    expect(JSON.stringify(status)).not.toContain(fake.options.secretAccessKey)
    expect(JSON.stringify(status)).not.toContain(key.recoveryKey)
    expect(status.accessKeyHint).toBe('TEST…0000')
    expect((await client.backup.run.$post()).status).toBe(200)
    const list = await (await client.backup.list.$get()).json()
    expect(list).toHaveLength(1)
    const kit = await (await client.backup['recovery-kit'].$post()).json()
    expect(kit.secretAccessKey).toBe(fake.options.secretAccessKey)
    const bad = await client.backup.key.$post({ json: { recoveryKey: 'AAAAA', replace: true } })
    expect(bad.status).toBe(400)
  })
})
