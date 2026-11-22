// A small S3-compatible server, in memory, for backups' tests (server tests use its `fetch`; the
// end-to-end tests run it: `node scripts/fake-s3.ts <port>`). Path-style requests only. It
// checks every request's signature as S3 does (recomputed from what it received), so the
// client's signing is tested on what goes over the wire.
//
// Options mimic a bucket's settings: versioning, lifecycle rules, credentials that can delete.
import { serve } from '@hono/node-server'
import { createHash } from 'node:crypto'
import { Hono, type Context } from 'hono'
import { sign } from '../src/backup/s3.ts'

export interface FakeS3Options {
  accessKeyId?: string
  secretAccessKey?: string
  bucket?: string
  canDelete?: boolean
  versioning?: boolean
  /** Lifecycle rules: prefix → days before expiry. */
  lifecycle?: Record<string, number> | null
  /** False: the bucket's settings are refused, as with Cloudflare R2's object tokens. */
  canReadSettings?: boolean
  /** Keys per listing page (to test continuation). */
  pageSize?: number
}

export interface FakeS3 {
  fetch: typeof fetch
  objects: Map<string, { body: Buffer; metadata: Record<string, string> }>
  options: Required<FakeS3Options>
}

const xmlError = (c: Context, status: 403 | 404 | 400, code: string, message: string) =>
  c.body(
    `<?xml version="1.0" encoding="UTF-8"?><Error><Code>${code}</Code><Message>${message}</Message></Error>`,
    status,
    { 'content-type': 'application/xml' },
  )

const escape = (text: string) =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

/** An object's key: the path after the bucket. */
const keyOf = (c: Context) =>
  decodeURIComponent(new URL(c.req.url).pathname).split('/').slice(2).join('/')

export function createFakeS3(input: FakeS3Options = {}): FakeS3 {
  const options: Required<FakeS3Options> = {
    accessKeyId: 'TESTKEYID0000000',
    secretAccessKey: 'test/secret+key',
    bucket: 'tandem-test',
    canDelete: false,
    versioning: true,
    canReadSettings: true,
    lifecycle: { 'tandem/daily/': 30, 'tandem/monthly/': 365, 'tandem/yearly/': 1096 },
    pageSize: 1000,
    ...input,
  }
  const objects: FakeS3['objects'] = new Map()

  const app = new Hono()
  app.use('*', async (c, next) => {
    const authorization = c.req.header('authorization') ?? ''
    const match =
      /^AWS4-HMAC-SHA256 Credential=([^/]+)\/(\d{8})\/([^/]+)\/s3\/aws4_request, SignedHeaders=([^,]+), Signature=([0-9a-f]+)$/.exec(
        authorization,
      )
    if (!match || match[1] !== options.accessKeyId) {
      return xmlError(c, 403, 'InvalidAccessKeyId', 'Unknown access key.')
    }
    const [, , , region, signed] = match
    const headers: Record<string, string> = {}
    for (const name of signed!.split(';')) {
      if (name !== 'host') headers[name] = c.req.header(name) ?? ''
    }
    const body = Buffer.from(await c.req.arrayBuffer())
    const payloadHash = c.req.header('x-amz-content-sha256') ?? ''
    if (payloadHash !== createHash('sha256').update(body).digest('hex')) {
      return xmlError(c, 400, 'XAmzContentSHA256Mismatch', 'The content hash differs.')
    }
    const expected = sign({
      method: c.req.method,
      url: new URL(c.req.url),
      headers,
      payloadHash,
      region: region!,
      credentials: options,
      amzDate: c.req.header('x-amz-date') ?? '',
    })
    if (expected !== authorization) {
      return xmlError(c, 403, 'SignatureDoesNotMatch', 'The signature differs.')
    }
    c.set('body' as never, body as never)
    await next()
  })

  app.get('/:bucket', (c) => {
    if (c.req.param('bucket') !== options.bucket)
      return xmlError(c, 404, 'NoSuchBucket', 'No such bucket.')
    const query = c.req.query()
    const setting = ['versioning', 'object-lock', 'lifecycle'].some((name) => name in query)
    if (setting && !options.canReadSettings)
      return xmlError(c, 403, 'AccessDenied', 'Access Denied')
    if ('versioning' in query) {
      return c.body(
        `<VersioningConfiguration>${options.versioning ? '<Status>Enabled</Status>' : ''}</VersioningConfiguration>`,
      )
    }
    if ('object-lock' in query) {
      return xmlError(c, 404, 'ObjectLockConfigurationNotFoundError', 'No Object Lock.')
    }
    if ('lifecycle' in query) {
      if (!options.lifecycle) return xmlError(c, 404, 'NoSuchLifecycleConfiguration', 'None.')
      const rules = Object.entries(options.lifecycle)
        .map(
          ([prefix, days]) =>
            `<Rule><ID>${prefix}</ID><Filter><Prefix>${escape(prefix)}</Prefix></Filter><Status>Enabled</Status><Expiration><Days>${days}</Days></Expiration></Rule>`,
        )
        .join('')
      return c.body(`<LifecycleConfiguration>${rules}</LifecycleConfiguration>`)
    }
    const prefix = query.prefix ?? ''
    const keys = [...objects.keys()].filter((key) => key.startsWith(prefix)).toSorted()
    const start = query['continuation-token'] ? Number(query['continuation-token']) : 0
    const page = keys.slice(start, start + options.pageSize)
    const truncated = start + options.pageSize < keys.length
    const contents = page
      .map(
        (key) =>
          `<Contents><Key>${escape(key)}</Key><Size>${objects.get(key)!.body.length}</Size></Contents>`,
      )
      .join('')
    return c.body(
      `<ListBucketResult><IsTruncated>${truncated}</IsTruncated>${truncated ? `<NextContinuationToken>${start + options.pageSize}</NextContinuationToken>` : ''}${contents}</ListBucketResult>`,
    )
  })

  app.put('/:bucket/*', (c) => {
    const metadata: Record<string, string> = {}
    for (const [name, value] of Object.entries(c.req.header())) {
      if (name.startsWith('x-amz-meta-')) metadata[name.slice(11)] = value
    }
    objects.set(keyOf(c), { body: c.get('body' as never) as Buffer, metadata })
    return c.body(null, 200)
  })
  app.get('/:bucket/*', (c) => {
    const object = objects.get(keyOf(c))
    if (!object) return xmlError(c, 404, 'NoSuchKey', 'No such key.')
    const headers: Record<string, string> = { 'content-type': 'application/octet-stream' }
    for (const [name, value] of Object.entries(object.metadata))
      headers[`x-amz-meta-${name}`] = value
    return c.body(new Uint8Array(object.body), 200, headers)
  })
  app.delete('/:bucket/*', (c) => {
    if (!options.canDelete) return xmlError(c, 403, 'AccessDenied', 'Access Denied')
    objects.delete(keyOf(c))
    return c.body(null, 204)
  })

  return {
    objects,
    options,
    fetch: (async (url: string | URL | Request, init?: RequestInit) =>
      app.fetch(new Request(url, init))) as typeof fetch,
  }
}

// Run directly: serve one on a port (end-to-end tests).
if (import.meta.url === `file://${process.argv[1]}`) {
  const port = Number(process.argv[2] ?? 3022)
  const fake = createFakeS3()
  serve({ fetch: (request) => fake.fetch(request), port, hostname: '127.0.0.1' })
  console.log(`Fake S3 on http://127.0.0.1:${port}, bucket ${fake.options.bucket}`)
}
