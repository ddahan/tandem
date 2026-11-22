// A small client of S3-compatible storage (AWS S3, Cloudflare R2, Backblaze B2, MinIO…): only
// what backups need, signed with AWS Signature Version 4, on Node's fetch (no SDK: a large
// dependency for six requests). Amazon's endpoints take the bucket in the host name; others in
// the path, which they all accept.
import { createHash, createHmac } from 'node:crypto'
import { Readable } from 'node:stream'
import type { ReadableStream } from 'node:stream/web'
import type { BackupStorage } from '@tandem/shared'

export interface S3Credentials {
  accessKeyId: string
  secretAccessKey: string
}

export class S3Error extends Error {
  readonly status: number
  readonly code: string
  constructor(status: number, code: string, message: string) {
    super(message)
    this.status = status
    this.code = code
  }
}

const sha256 = (data: string | Buffer) => createHash('sha256').update(data).digest('hex')
const hmac = (key: string | Buffer, data: string) => createHmac('sha256', key).update(data).digest()

/** RFC 3986 encoding, as Signature V4 wants it (`/` kept in paths). */
function encode(value: string, keepSlash = false): string {
  return encodeURIComponent(value)
    .replace(/[!'()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`)
    .replace(/%2F/g, keepSlash ? '/' : '%2F')
}

export interface SignInput {
  method: string
  url: URL
  headers: Record<string, string>
  payloadHash: string
  region: string
  credentials: S3Credentials
  /** `YYYYMMDDTHHMMSSZ` */
  amzDate: string
}

/** The `Authorization` header of a request (its other headers must be sent as given). */
export function sign(input: SignInput): string {
  const { url, region, credentials, amzDate } = input
  const date = amzDate.slice(0, 8)
  const headers: Record<string, string> = {}
  for (const [name, value] of Object.entries(input.headers)) {
    headers[name.toLowerCase()] = value.trim().replace(/\s+/g, ' ')
  }
  headers.host = url.host
  const names = Object.keys(headers).toSorted()
  const query = [...url.searchParams.entries()]
    .map(([key, value]) => [encode(key), encode(value)] as const)
    .toSorted(([a, x], [b, y]) => (a === b ? (x < y ? -1 : 1) : a < b ? -1 : 1))
    .map(([key, value]) => `${key}=${value}`)
    .join('&')
  const canonical = [
    input.method,
    encode(decodeURIComponent(url.pathname), true),
    query,
    names.map((name) => `${name}:${headers[name]}\n`).join(''),
    names.join(';'),
    input.payloadHash,
  ].join('\n')
  const scope = `${date}/${region}/s3/aws4_request`
  const toSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256(canonical)].join('\n')
  let key = hmac(`AWS4${credentials.secretAccessKey}`, date)
  for (const part of [region, 's3', 'aws4_request']) key = hmac(key, part)
  const signature = createHmac('sha256', key).update(toSign).digest('hex')
  return `AWS4-HMAC-SHA256 Credential=${credentials.accessKeyId}/${scope}, SignedHeaders=${names.join(';')}, Signature=${signature}`
}

export interface S3Object {
  key: string
  size: number
}

/** XML's five entities. */
function unescape(text: string): string {
  return text
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&')
}

function tags(xml: string, name: string): string[] {
  return [...xml.matchAll(new RegExp(`<${name}>([\\s\\S]*?)</${name}>`, 'g'))].map((match) =>
    unescape(match[1]!),
  )
}

/** A lifecycle rule, as far as backups care: which keys it expires, after how long. */
export interface LifecycleRule {
  prefix: string
  enabled: boolean
  expirationDays: number | null
  noncurrentDays: number | null
}

export interface S3Client {
  put(key: string, body: Buffer, metadata?: Record<string, string>): Promise<void>
  /** The object's bytes, as they arrive, and its metadata. */
  get(key: string): Promise<{ body: AsyncIterable<Uint8Array>; metadata: Record<string, string> }>
  delete(key: string): Promise<void>
  list(prefix: string): Promise<S3Object[]>
  /** `Enabled`, `Suspended` or null (never turned on). */
  versioning(): Promise<string | null>
  objectLock(): Promise<boolean>
  /** The bucket's lifecycle rules ([] without any). */
  lifecycle(): Promise<LifecycleRule[]>
}

export function createS3Client(
  storage: BackupStorage,
  credentials: S3Credentials,
  options: { fetch?: typeof fetch; now?: () => number } = {},
): S3Client {
  const fetchFn = options.fetch ?? globalThis.fetch
  const now = options.now ?? Date.now
  const endpoint = new URL(storage.endpoint)
  const virtualHost = endpoint.hostname.endsWith('amazonaws.com')

  function urlOf(key: string, query: Record<string, string> = {}): URL {
    const path = key
      ? `/${key
          .split('/')
          .map((part) => encode(part))
          .join('/')}`
      : '/'
    const base = new URL(endpoint)
    if (virtualHost) {
      base.hostname = `${storage.bucket}.${endpoint.hostname}`
      base.pathname = path
    } else {
      base.pathname = `${endpoint.pathname.replace(/\/$/, '')}/${encode(storage.bucket)}${key ? path : ''}`
    }
    for (const [name, value] of Object.entries(query)) base.searchParams.set(name, value)
    return base
  }

  async function request(
    method: string,
    key: string,
    init: {
      query?: Record<string, string>
      body?: Buffer
      headers?: Record<string, string>
      timeoutMs?: number
    } = {},
  ): Promise<Response> {
    const url = urlOf(key, init.query)
    const amzDate = new Date(now()).toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '')
    const payloadHash = sha256(init.body ?? '')
    const headers: Record<string, string> = {
      ...init.headers,
      'x-amz-content-sha256': payloadHash,
      'x-amz-date': amzDate,
    }
    headers.authorization = sign({
      method,
      url,
      headers: { ...init.headers, 'x-amz-content-sha256': payloadHash, 'x-amz-date': amzDate },
      payloadHash,
      region: storage.region,
      credentials,
      amzDate,
    })
    let response: Response
    try {
      response = await fetchFn(url, {
        method,
        headers,
        body: init.body ? new Uint8Array(init.body) : undefined,
        signal: AbortSignal.timeout(init.timeoutMs ?? 30_000),
      })
    } catch (error) {
      const cause = error instanceof Error ? (error.cause as Error | undefined) : undefined
      throw new S3Error(
        0,
        'Network',
        `Can't reach ${endpoint.host}: ${cause?.message ?? (error as Error).message}`,
      )
    }
    if (!response.ok) {
      const text = method === 'HEAD' ? '' : await response.text().catch(() => '')
      const code = tags(text, 'Code')[0] ?? String(response.status)
      const message = tags(text, 'Message')[0] ?? response.statusText
      throw new S3Error(response.status, code, `${code}: ${message}`)
    }
    return response
  }

  /** A bucket setting that may be missing (404) or not readable with these credentials. */
  async function bucketSetting(name: string): Promise<string | null> {
    try {
      return await (await request('GET', '', { query: { [name]: '' } })).text()
    } catch (error) {
      if (error instanceof S3Error && error.status === 404) return null
      throw error
    }
  }

  return {
    async put(key, body, metadata = {}) {
      const headers: Record<string, string> = { 'content-type': 'application/octet-stream' }
      for (const [name, value] of Object.entries(metadata)) headers[`x-amz-meta-${name}`] = value
      await request('PUT', key, { body, headers, timeoutMs: 15 * 60_000 })
    },
    async get(key) {
      const response = await request('GET', key, { timeoutMs: 15 * 60_000 })
      const metadata: Record<string, string> = {}
      response.headers.forEach((value, name) => {
        if (name.startsWith('x-amz-meta-')) metadata[name.slice(11)] = value
      })
      const body = response.body
        ? (Readable.fromWeb(response.body as ReadableStream) as AsyncIterable<Uint8Array>)
        : (async function* () {})()
      return { body, metadata }
    },
    async delete(key) {
      await request('DELETE', key)
    },
    async list(prefix) {
      const objects: S3Object[] = []
      let token: string | undefined
      do {
        const query: Record<string, string> = { 'list-type': '2', prefix }
        if (token) query['continuation-token'] = token
        const xml = await (await request('GET', '', { query })).text()
        for (const contents of tags(xml, 'Contents')) {
          objects.push({
            key: tags(contents, 'Key')[0] ?? '',
            size: Number(tags(contents, 'Size')[0] ?? 0),
          })
        }
        token =
          tags(xml, 'IsTruncated')[0] === 'true' ? tags(xml, 'NextContinuationToken')[0] : undefined
      } while (token)
      return objects
    },
    async versioning() {
      const xml = await bucketSetting('versioning')
      return (xml && tags(xml, 'Status')[0]) || null
    },
    async objectLock() {
      const xml = await bucketSetting('object-lock').catch((error: unknown) => {
        // Not configured: some services say so with 404, others with this code.
        if (error instanceof S3Error && /ObjectLockConfigurationNotFound/.test(error.code))
          return null
        throw error
      })
      return !!xml && tags(xml, 'ObjectLockEnabled')[0] === 'Enabled'
    },
    async lifecycle() {
      const xml = await bucketSetting('lifecycle').catch((error: unknown) => {
        if (error instanceof S3Error && /NoSuchLifecycleConfiguration/.test(error.code)) return null
        throw error
      })
      if (!xml) return []
      return tags(xml, 'Rule').map((rule) => {
        const expiration = tags(rule, 'Expiration')[0]
        const noncurrent = tags(rule, 'NoncurrentVersionExpiration')[0]
        const days = (text: string | undefined, name: string) =>
          text && tags(text, name)[0] ? Number(tags(text, name)[0]) : null
        return {
          prefix: tags(rule, 'Prefix')[0] ?? '',
          enabled: tags(rule, 'Status')[0] === 'Enabled',
          expirationDays: days(expiration, 'Days'),
          noncurrentDays: days(noncurrent, 'NoncurrentDays'),
        }
      })
    },
  }
}
