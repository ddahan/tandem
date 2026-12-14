// The internal HTTP API, used by the web app and the CLI (through the typed client in
// `../client.ts`). It is not a public API: routes change with the app's needs.
//
// Who is writing comes from the `X-Tandem-Author` header: the web app sends `owner`, the CLI
// the agent's name; without it, writes are credited to a generic `agent`.
import { createReadStream, existsSync } from 'node:fs'
import { stat } from 'node:fs/promises'
import { dirname, join, normalize } from 'node:path'
import { Readable } from 'node:stream'
import { Hono, type Context, type MiddlewareHandler } from 'hono'
import { streamSSE } from 'hono/streaming'
import { getMimeType } from 'hono/utils/mime'
import { z } from 'zod'
import {
  BOOKMARKS_OFF,
  EVENT_TITLE_MAX,
  REPEATS,
  BOOKMARK_IMPORT_MAX,
  BOOKMARK_DESCRIPTION_MAX,
  BOOKMARK_TITLE_MAX,
  BOOKMARK_URL_MAX,
  CODE_THEMES,
  CHOICE_COLORS,
  COLUMN_TYPES,
  DEFAULT_AGENT,
  EXTENSION_ORIGIN,
  FILTER_OPERATORS,
  formatNumber,
  isoDate,
  normalizeAuthor,
  webUrl,
  type BookmarkImportNode,
  type ServerEvent,
} from '@tandem/shared'
import {
  createFolder,
  DEFAULT_READ_ONLY_REASON,
  folderProblem,
  listFolder,
  type NotesFolderControl,
} from '../folders.ts'
import {
  ConflictError,
  DuplicateBookmarkError,
  NotFoundError,
  ValidationError,
} from '../vault/errors.ts'
import { createBackupRoutes } from '../backup/routes.ts'
import type { BackupService } from '../backup/service.ts'
import type { ImportNode } from '../vault/vault.ts'
import { zValidator } from './validator.ts'
import type { Vault } from '../vault/vault.ts'
import { ICON_TYPES, type Favicon } from '../vault/web-pages.ts'

export const AUTHOR_HEADER = 'x-tandem-author'

function authorOf(c: Context): string {
  return normalizeAuthor(c.req.header(AUTHOR_HEADER), DEFAULT_AGENT)
}

const idParam = z.object({ id: z.string().min(1) })

const settingsPatch = z
  .object({
    workspaceName: z.string().trim().min(1).max(40),
    displayName: z.string().max(60),
    primaryColor: z.string().regex(/^[a-z]+$/),
    neutralColor: z.string().regex(/^[a-z]+$/),
    radius: z.number().min(0).max(1),
    editorFont: z.enum(['sans', 'serif', 'mono', 'system']),
    editorWidth: z.enum(['narrow', 'medium', 'wide', 'full']),
    editorFontSize: z.enum(['small', 'medium', 'large', 'xlarge']),
    backgroundTone: z.enum(['white', 'paper', 'sepia', 'cool']),
    codeTheme: z.enum(CODE_THEMES),
    spellcheck: z.boolean(),
    tags: z.boolean(),
    trash: z.boolean(),
    todos: z.boolean(),
    bookmarks: z.boolean(),
    bookmarkInbox: z.string().max(64).nullable(),
    daily: z.boolean(),
    favorites: z.boolean(),
    favoriteIds: z.array(z.string().min(1).max(64)).max(1000),
    homeRecent: z.boolean(),
    treeOneOpen: z.boolean(),
    shortcutHints: z.boolean(),
  })
  .partial()

const cellValue = z.union([
  z.string().max(10_000),
  z.number(),
  z.boolean(),
  z.array(z.string().max(80)).max(100),
  z.null(),
])
const cells = z.record(z.string(), cellValue)
const columnInput = z.object({
  id: z.string().optional(),
  name: z.string().max(80),
  type: z.enum(COLUMN_TYPES),
  options: z.array(z.string().max(80)).max(100).optional(),
  colors: z.record(z.string().max(80), z.enum(CHOICE_COLORS)).optional(),
  allowEmpty: z.boolean().optional(),
  width: z.number().finite().optional(),
})
const databaseInput = z.object({
  title: z.string().max(200).optional(),
  columns: z.array(columnInput).max(50).optional(),
})
const databasePatch = databaseInput.extend({
  sort: z
    .object({ column: z.string(), direction: z.enum(['asc', 'desc']) })
    .nullable()
    .optional(),
  filters: z
    .array(
      z.object({
        column: z.string(),
        operator: z.enum(FILTER_OPERATORS),
        value: cellValue.optional(),
      }),
    )
    .max(20)
    .optional(),
})
const databaseRestore = z.object({
  title: z.string().max(200).optional(),
  columns: z
    .array(columnInput.extend({ id: z.string().regex(/^[A-Za-z0-9]{1,64}$/) }))
    .max(50)
    .optional(),
  sort: databasePatch.shape.sort,
  filters: databasePatch.shape.filters,
  deleteRows: z.array(z.string()).max(100_000).optional(),
  rows: z
    .array(
      z.object({
        // Ids are typed in commands: letters and digits only (see vault/databases.ts).
        id: z.string().regex(/^[A-Za-z0-9]{1,64}$/),
        cells: cells.optional(),
        after: z.string().nullable().optional(),
        createdAt: z.number().optional(),
      }),
    )
    .max(100_000)
    .optional(),
})
const rowParam = z.object({ id: z.string().min(1), rowId: z.string().min(1) })

const isoDay = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'a day, YYYY-MM-DD')
const time = z.string().regex(/^\d{2}:\d{2}$/, 'a time, HH:MM')
const eventFields = {
  title: z.string().max(EVENT_TITLE_MAX * 2),
  date: isoDay,
  start: time.nullable().optional(),
  end: time.nullable().optional(),
  repeat: z.enum(REPEATS).nullable().optional(),
  until: isoDay.nullable().optional(),
}
const eventScope = {
  /** The day the change is made on, for `one`. */
  on: isoDay.optional(),
  scope: z.enum(['one', 'all']).optional(),
}
const agendaEvent = z.object({
  id: z.string().regex(/^[A-Za-z0-9]{1,64}$/),
  ...eventFields,
  start: time.nullable(),
  end: time.nullable(),
  repeat: z.enum(REPEATS).nullable(),
  until: isoDay.nullable(),
  skipped: z.array(isoDay).max(10_000),
  seriesId: z.string().max(64).nullable(),
  createdAt: z.number(),
  updatedAt: z.number(),
})
const feedFields = {
  name: z.string().max(400),
  url: z.string().max(4000),
  color: z.enum(CHOICE_COLORS),
}

// A favicon sent along (the extension has it): a `data:` URL, small.
const iconDataUrl = z
  .string()
  .max(700_000)
  .regex(/^data:image\/[\w.+-]+;base64,[A-Za-z0-9+/=]+$/, 'not an image data URL')
const bookmarkFields = {
  title: z
    .string()
    .max(BOOKMARK_TITLE_MAX * 2)
    .optional(),
  url: z.string().max(BOOKMARK_URL_MAX).optional(),
  description: z
    .string()
    .max(BOOKMARK_DESCRIPTION_MAX * 2)
    .optional(),
  iconDataUrl: iconDataUrl.optional(),
}
// A browser's tree (the extension sends Chrome's): folders with children, bookmarks with a URL.
const importNode: z.ZodType<BookmarkImportNode> = z.lazy(() =>
  z.object({
    title: z.string().max(BOOKMARK_TITLE_MAX * 2),
    url: z.string().max(BOOKMARK_URL_MAX).optional(),
    iconDataUrl: iconDataUrl.optional(),
    children: z.array(importNode).optional(),
  }),
)
const bookmarkImport = z.object({ children: z.array(importNode) })

/** The nodes of an import, with their favicons read (an unreadable one: none). */
function importNodes(nodes: BookmarkImportNode[]): ImportNode<Favicon>[] {
  return nodes.map(({ iconDataUrl: icon, children, ...node }) => ({
    ...node,
    ...(children ? { children: importNodes(children) } : {}),
    ...(iconOf(icon) ? { extra: iconOf(icon)! } : {}),
  }))
}

const countNodes = (nodes: BookmarkImportNode[]): number =>
  nodes.reduce((sum, node) => sum + 1 + countNodes(node.children ?? []), 0)

const bookmarkInput = z.object({
  ...bookmarkFields,
  /** Its card at the end of the inbox note (the extension's) or of a note. */
  inbox: z.boolean().optional(),
  noteId: z.string().optional(),
})

/**
 * Bookmarks off, the extension is told so (a 409 with a code); the app hides them, and agents
 * can still use them, as any feature's data.
 */
function bookmarksOn(vault: Vault): MiddlewareHandler {
  return async (c, next) => {
    const fromExtension = c.req.header('origin') === EXTENSION_ORIGIN
    if (fromExtension && !(await vault.getSettings()).bookmarks) {
      return c.json({ error: 'Bookmarks are off in Tandem', code: BOOKMARKS_OFF }, 409)
    }
    await next()
  }
}

/** A `data:` URL's image, when its type is one a favicon may have. */
function iconOf(dataUrl: string | undefined) {
  if (!dataUrl) return undefined
  const [head = '', base64 = ''] = dataUrl.split(',')
  const extension = ICON_TYPES[head.slice(5).split(';')[0]!.toLowerCase()]
  return extension ? { data: new Uint8Array(Buffer.from(base64, 'base64')), extension } : null
}

export interface ApiOptions {
  /** How the notes folder can change (default: it can't, from the app). */
  notesFolder?: NotesFolderControl
  /** Folders that can't be the notes folder (the app's own). */
  forbiddenFolders?: string[]
  /** The Chrome extension's folder, to load it from (the standalone app's; none in Docker). */
  extensionDir?: string
  /** Backups (the standalone app's; none in Docker). */
  backups?: BackupService
  /**
   * Shows a file or folder (absolute path) in the computer's file manager: Finder, for the
   * standalone app on a Mac. None in Docker (the container has no Finder).
   */
  reveal?: (path: string) => Promise<void>
}

export function createApi(vault: Vault, options: ApiOptions = {}) {
  const notesFolder = options.notesFolder ?? {
    readOnlyReason: DEFAULT_READ_ONLY_REASON,
    change: () => Promise.reject(new ValidationError(DEFAULT_READ_ONLY_REASON)),
  }
  const forbidden = options.forbiddenFolders ?? []
  const extensionFolder = () =>
    options.extensionDir && existsSync(join(options.extensionDir, 'manifest.json'))
      ? options.extensionDir
      : null
  const api = new Hono()
    .onError((error, c) => {
      if (error instanceof NotFoundError) return c.json({ error: error.message }, 404)
      if (error instanceof DuplicateBookmarkError) {
        return c.json({ error: error.message, bookmark: error.bookmark }, 409)
      }
      if (error instanceof ConflictError) {
        return c.json({ error: error.message, current: error.current ?? null }, 409)
      }
      if (error instanceof ValidationError) return c.json({ error: error.message }, 400)
      console.error(error)
      return c.json({ error: 'Internal error' }, 500)
    })

    // --- Tree and notes ------------------------------------------------------------------
    .get('/tree', async (c) => c.json(await vault.tree()))
    .get('/resolve', zValidator('query', z.object({ ref: z.string().min(1) })), async (c) =>
      c.json(await vault.resolveRef(c.req.valid('query').ref)),
    )
    .get(
      '/links/resolve',
      zValidator('query', z.object({ target: z.string().min(1) })),
      async (c) => c.json({ node: await vault.resolveLink(c.req.valid('query').target) }),
    )
    .post(
      '/notes',
      zValidator(
        'json',
        z.object({
          parentId: z.string().nullish(),
          title: z.string().default('Untitled'),
          content: z.string().optional(),
          tags: z.array(z.string()).optional(),
          /** First in its folder (the tree's "+"), instead of last. */
          first: z.boolean().optional(),
          /** An empty folder (Finder's New Folder): writing in it makes it a page. */
          folder: z.boolean().optional(),
        }),
      ),
      async (c) => {
        const { folder, ...input } = c.req.valid('json')
        if (folder) return c.json(await vault.createFolder(input), 201)
        return c.json(await vault.createPage({ ...input, author: authorOf(c) }), 201)
      },
    )
    .get('/notes/:id', zValidator('param', idParam), async (c) =>
      c.json(await vault.getNote(c.req.valid('param').id)),
    )
    .put(
      '/notes/:id/content',
      zValidator('param', idParam),
      zValidator('json', z.object({ content: z.string(), baseHash: z.string().optional() })),
      async (c) => {
        const { content, baseHash } = c.req.valid('json')
        return c.json(
          await vault.saveContent(c.req.valid('param').id, content, {
            author: authorOf(c),
            baseHash,
          }),
        )
      },
    )
    .post(
      '/notes/:id/append',
      zValidator('param', idParam),
      zValidator('json', z.object({ content: z.string().min(1) })),
      async (c) =>
        c.json(
          await vault.appendContent(
            c.req.valid('param').id,
            c.req.valid('json').content,
            authorOf(c),
          ),
        ),
    )
    .post(
      '/notes/:id/replace',
      zValidator('param', idParam),
      zValidator(
        'json',
        z.object({ find: z.string().min(1), replace: z.string(), all: z.boolean().optional() }),
      ),
      async (c) => {
        const { find, replace, all } = c.req.valid('json')
        return c.json(
          await vault.replaceText(c.req.valid('param').id, find, replace, {
            author: authorOf(c),
            all,
          }),
        )
      },
    )
    .patch(
      '/nodes/:id',
      zValidator('param', idParam),
      zValidator('json', z.object({ title: z.string().min(1) })),
      async (c) =>
        c.json(await vault.rename(c.req.valid('param').id, c.req.valid('json').title, authorOf(c))),
    )
    .post(
      '/nodes/:id/move',
      zValidator('param', idParam),
      zValidator(
        'json',
        z.object({ parentId: z.string().nullable(), index: z.number().int().min(0).optional() }),
      ),
      async (c) =>
        c.json(await vault.move(c.req.valid('param').id, c.req.valid('json'), authorOf(c))),
    )
    .post(
      '/nodes/:id/copy',
      zValidator('param', idParam),
      zValidator(
        'json',
        z.object({ parentId: z.string().nullable(), index: z.number().int().min(0).optional() }),
      ),
      async (c) =>
        c.json(await vault.copy(c.req.valid('param').id, c.req.valid('json'), authorOf(c)), 201),
    )
    .delete('/nodes/:id', zValidator('param', idParam), async (c) =>
      c.json(await vault.remove(c.req.valid('param').id)),
    )

    // --- Icons ------------------------------------------------------------------------------
    .put(
      '/nodes/:id/icon',
      zValidator('param', idParam),
      zValidator('json', z.object({ emoji: z.string().min(1).max(32) })),
      async (c) =>
        c.json(await vault.setIconEmoji(c.req.valid('param').id, c.req.valid('json').emoji)),
    )
    .post(
      '/nodes/:id/icon',
      zValidator('param', idParam),
      zValidator('form', z.object({ file: z.instanceof(File) })),
      async (c) => {
        const { file } = c.req.valid('form')
        const data = new Uint8Array(await file.arrayBuffer())
        return c.json(await vault.setIconImage(c.req.valid('param').id, file.name, data))
      },
    )
    .delete('/nodes/:id/icon', zValidator('param', idParam), async (c) =>
      c.json(await vault.clearIcon(c.req.valid('param').id)),
    )
    .get('/nodes/:id/icon', zValidator('param', idParam), async (c) => {
      const path = await vault.iconFile(c.req.valid('param').id)
      const info = await stat(path).catch(() => null)
      if (!info?.isFile()) throw new NotFoundError('Icon file missing')
      c.header('Content-Type', getMimeType(path) ?? 'application/octet-stream')
      // The URL changes with each new image (?v=…): cache it for good.
      c.header('Cache-Control', 'public, max-age=31536000, immutable')
      c.header('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'")
      return c.body(Readable.toWeb(createReadStream(path)) as ReadableStream)
    })

    // --- Tags, links, attachments ----------------------------------------------------------
    .get('/tags', async (c) => c.json(await vault.listTags()))
    .get('/todos', async (c) => c.json(await vault.listTodos()))
    // Daily notes: a day's note (created when it has none), a month's days, an empty day dropped.
    .post('/calendar/:date', zValidator('param', z.object({ date: z.string() })), async (c) =>
      c.json(await vault.calendarNote(c.req.valid('param').date, authorOf(c))),
    )
    .get('/calendar', zValidator('query', z.object({ month: z.string() })), async (c) =>
      c.json(await vault.calendarMonth(c.req.valid('query').month)),
    )
    .delete('/calendar/:id', zValidator('param', idParam), async (c) =>
      c.json({ dropped: await vault.dropEmptyCalendarNote(c.req.valid('param').id) }),
    )
    .put(
      '/notes/:id/tags',
      zValidator('param', idParam),
      zValidator('json', z.object({ tags: z.array(z.string().max(60)).max(50) })),
      async (c) => c.json(await vault.setTags(c.req.valid('param').id, c.req.valid('json').tags)),
    )
    // The page and its sub-pages, with what the side panel lists for each (only asked while
    // the panel shows a tab that has them).
    .get('/notes/:id/subtree', zValidator('param', idParam), async (c) =>
      c.json(await vault.subtreeItems(c.req.valid('param').id)),
    )
    .get('/notes/:id/backlinks', zValidator('param', idParam), async (c) =>
      c.json(await vault.backlinks(c.req.valid('param').id)),
    )
    .get('/notes/:id/attachments', zValidator('param', idParam), async (c) =>
      c.json(await vault.attachments(c.req.valid('param').id)),
    )
    .post(
      '/notes/:id/attachments',
      zValidator('param', idParam),
      zValidator('form', z.object({ file: z.instanceof(File), name: z.string().optional() })),
      async (c) => {
        const { file, name } = c.req.valid('form')
        const data = new Uint8Array(await file.arrayBuffer())
        return c.json(
          await vault.addAttachment(c.req.valid('param').id, name || file.name, data),
          201,
        )
      },
    )

    // Files copied or moved from another note (cut and paste), and renamed.
    .post(
      '/notes/:id/attachments/transfer',
      zValidator('param', idParam),
      zValidator(
        'json',
        z.object({
          fromId: z.string().min(1),
          names: z.array(z.string().min(1)).min(1).max(500),
          move: z.boolean().optional(),
        }),
      ),
      async (c) =>
        c.json(
          await vault.transferAttachments(
            c.req.valid('param').id,
            c.req.valid('json'),
            authorOf(c),
          ),
        ),
    )
    .patch(
      '/notes/:id/attachments/:name',
      zValidator('param', z.object({ id: z.string().min(1), name: z.string().min(1) })),
      zValidator('json', z.object({ name: z.string().trim().min(1).max(200) })),
      async (c) => {
        const { id, name } = c.req.valid('param')
        return c.json(await vault.renameAttachment(id, name, c.req.valid('json').name, authorOf(c)))
      },
    )
    .delete(
      '/notes/:id/attachments/:name',
      zValidator('param', z.object({ id: z.string().min(1), name: z.string().min(1) })),
      async (c) => {
        const { id, name } = c.req.valid('param')
        return c.json(await vault.deleteAttachment(id, name, authorOf(c)))
      },
    )

    // --- History and authorship ----------------------------------------------------------
    .get('/notes/:id/history', zValidator('param', idParam), async (c) =>
      c.json(await vault.history(c.req.valid('param').id)),
    )
    .get('/versions/:id', zValidator('param', idParam), async (c) =>
      c.json(await vault.readVersion(c.req.valid('param').id)),
    )
    .post(
      '/notes/:id/restore',
      zValidator('param', idParam),
      zValidator('json', z.object({ versionId: z.string().min(1) })),
      async (c) =>
        c.json(
          await vault.restoreVersion(
            c.req.valid('param').id,
            c.req.valid('json').versionId,
            authorOf(c),
          ),
        ),
    )
    .get('/notes/:id/blame', zValidator('param', idParam), async (c) =>
      c.json(await vault.blame(c.req.valid('param').id)),
    )

    // --- Search ----------------------------------------------------------------------------
    .get(
      '/search',
      zValidator(
        'query',
        z.object({
          q: z.string().default(''),
          limit: z.coerce.number().int().min(1).max(100).optional(),
        }),
      ),
      async (c) => {
        const { q, limit } = c.req.valid('query')
        return c.json(await vault.searchNotes(q, limit))
      },
    )

    // --- Trash -----------------------------------------------------------------------------
    .get('/trash', async (c) => c.json(await vault.trashList()))
    .post('/trash/:id/restore', zValidator('param', idParam), async (c) =>
      c.json(await vault.restoreFromTrash(c.req.valid('param').id)),
    )
    .delete('/trash/:id', zValidator('param', idParam), async (c) => {
      await vault.deleteFromTrash(c.req.valid('param').id)
      return c.json({ ok: true })
    })
    .delete('/trash', async (c) => c.json({ deleted: await vault.emptyTrash() }))

    // --- Databases ---------------------------------------------------------------------------
    .get('/notes/:id/databases', zValidator('param', idParam), async (c) =>
      c.json(await vault.listDatabases(c.req.valid('param').id)),
    )
    .post(
      '/notes/:id/databases',
      zValidator('param', idParam),
      zValidator('json', databaseInput),
      async (c) =>
        c.json(await vault.createDatabase(c.req.valid('param').id, c.req.valid('json')), 201),
    )
    .get('/databases/:id', zValidator('param', idParam), async (c) =>
      c.json(await vault.getDatabase(c.req.valid('param').id)),
    )
    .patch(
      '/databases/:id',
      zValidator('param', idParam),
      zValidator('json', databasePatch),
      async (c) => c.json(await vault.updateDatabase(c.req.valid('param').id, c.req.valid('json'))),
    )
    .post(
      '/databases/:id/rows',
      zValidator('param', idParam),
      zValidator(
        'json',
        z.object({
          cells: cells.optional(),
          after: z.string().nullable().optional(),
          before: z.string().optional(),
        }),
      ),
      async (c) =>
        c.json(await vault.addDatabaseRow(c.req.valid('param').id, c.req.valid('json')), 201),
    )
    .patch(
      '/databases/:id/rows/:rowId',
      zValidator('param', rowParam),
      zValidator('json', z.object({ cells })),
      async (c) => {
        const { id, rowId } = c.req.valid('param')
        return c.json(await vault.updateDatabaseRow(id, rowId, c.req.valid('json').cells))
      },
    )
    .post(
      '/databases/:id/restore',
      zValidator('param', idParam),
      zValidator('json', databaseRestore),
      async (c) =>
        c.json(await vault.restoreDatabase(c.req.valid('param').id, c.req.valid('json'))),
    )
    .post(
      '/databases/:id/rows/:rowId/move',
      zValidator('param', rowParam),
      zValidator('json', z.object({ after: z.string().nullable() })),
      async (c) => {
        const { id, rowId } = c.req.valid('param')
        return c.json(await vault.moveDatabaseRow(id, rowId, c.req.valid('json').after))
      },
    )
    .delete('/databases/:id/rows/:rowId', zValidator('param', rowParam), async (c) => {
      const { id, rowId } = c.req.valid('param')
      return c.json(await vault.deleteDatabaseRow(id, rowId))
    })

    // --- Settings ----------------------------------------------------------------------------
    // --- Notes folder (Settings › Notes folder) ----------------------------------------------
    .get('/notes-folder', (c) =>
      c.json({ path: vault.dataDir, readOnlyReason: notesFolder.readOnlyReason }),
    )
    .put('/notes-folder', zValidator('json', z.object({ path: z.string().min(1) })), async (c) => {
      if (notesFolder.readOnlyReason) throw new ValidationError(notesFolder.readOnlyReason)
      const { path } = c.req.valid('json')
      const problem = await folderProblem(path, forbidden)
      if (problem) throw new ValidationError(problem)
      await notesFolder.change(path)
      return c.json({ path })
    })
    // Folders on disk, for the notes folder picker (not the tree's folders: /folders).
    .get(
      '/disk-folders',
      zValidator(
        'query',
        z.object({ path: z.string().optional(), hidden: z.enum(['true', 'false']).optional() }),
      ),
      async (c) => {
        const { path, hidden } = c.req.valid('query')
        return c.json(await listFolder(path ?? '', forbidden, { hidden: hidden === 'true' }))
      },
    )
    .post(
      '/disk-folders',
      zValidator('json', z.object({ parent: z.string().min(1), name: z.string().min(1) })),
      async (c) => {
        const { parent, name } = c.req.valid('json')
        return c.json({ path: await createFolder(parent, name) })
      },
    )

    // --- Backups (Settings › Backup) -------------------------------------------------------------
    .route('/backup', createBackupRoutes(options.backups))

    .get('/settings', async (c) => c.json(await vault.getSettings()))
    .patch('/settings', zValidator('json', settingsPatch), async (c) =>
      c.json(await vault.updateSettings(c.req.valid('json'))),
    )

    // --- Open in Finder (the note's ⋯) --------------------------------------------------------
    .get('/reveal', (c) => c.json({ available: !!options.reveal }))
    .post('/nodes/:id/reveal', async (c) => {
      if (!options.reveal) throw new ValidationError('This app can’t show files in Finder')
      const node = await vault.getNode(c.req.param('id'))
      // A blank page has no file yet: its folder (the nearest one on disk) shows instead.
      let target = join(vault.dataDir, node.path)
      while (target !== vault.dataDir && !existsSync(target)) target = dirname(target)
      await options.reveal(target)
      return c.json({ path: target })
    })

    // --- Bookmarks -----------------------------------------------------------------------------
    // Where Chrome loads the extension from (Docs › Browser Extension), when this app has it.
    .get('/extension', (c) => c.json({ folder: extensionFolder() }))
    // Whether bookmarks are on, for the browser extension (which says so when they aren't).
    .get('/bookmarks/status', async (c) =>
      c.json({ enabled: (await vault.getSettings()).bookmarks }),
    )
    .use('/bookmarks', bookmarksOn(vault))
    .use('/bookmarks/*', bookmarksOn(vault))
    .get('/bookmarks', async (c) => c.json(await vault.listBookmarks()))
    // A page already bookmarked: its bookmark (200), its card put where asked all the same.
    .post('/bookmarks', zValidator('json', bookmarkInput), async (c) => {
      const { iconDataUrl: icon, inbox, noteId, ...input } = c.req.valid('json')
      const place = { inbox, noteId, author: authorOf(c) }
      const { bookmark, created } = await vault.createBookmark(input, iconOf(icon), place)
      return c.json(bookmark, created ? 201 : 200)
    })
    // What the inbox note shows: the bookmarks still to sort.
    .get('/bookmarks/unsorted', async (c) => c.json(await vault.unsortedBookmarks()))
    .post('/bookmarks/import', zValidator('json', bookmarkImport), async (c) => {
      const { children } = c.req.valid('json')
      if (countNodes(children) > BOOKMARK_IMPORT_MAX) {
        throw new ValidationError(`At most ${formatNumber(BOOKMARK_IMPORT_MAX)} bookmarks at once`)
      }
      return c.json(await vault.importBookmarks(importNodes(children), authorOf(c)))
    })
    // A browser's bookmarks file (Chrome imports it), the pages as its folders: all of them, or
    // a page with what is under it (`?note=<id>`).
    .get(
      '/bookmarks/export',
      zValidator('query', z.object({ note: z.string().optional() })),
      async (c) => {
        const html = await vault.exportBookmarks(c.req.valid('query').note)
        c.header('Content-Type', 'text/html; charset=utf-8')
        c.header('Content-Disposition', `attachment; filename="tandem-bookmarks-${isoDate()}.html"`)
        return c.body(html)
      },
    )
    .get('/bookmarks/lookup', zValidator('query', z.object({ url: z.string() })), async (c) =>
      c.json({ bookmark: await vault.findBookmark(c.req.valid('query').url) }),
    )
    .get(
      '/bookmarks/search',
      zValidator('query', z.object({ q: z.string().default(''), limit: z.string().optional() })),
      async (c) => {
        const { q, limit } = c.req.valid('query')
        return c.json(await vault.searchBookmarks(q, Math.min(100, Number(limit) || 20)))
      },
    )
    // A POST: it makes the server fetch a page, which only Tandem's own pages may ask for.
    .post(
      '/bookmarks/preview',
      zValidator('json', z.object({ url: z.string().max(BOOKMARK_URL_MAX) })),
      async (c) => {
        const url = webUrl(c.req.valid('json').url)
        if (!url) throw new ValidationError('Not a web address (http or https)')
        return c.json(await vault.previewPage(url))
      },
    )
    .get('/bookmarks/:id', zValidator('param', idParam), async (c) =>
      c.json(await vault.getBookmark(c.req.valid('param').id)),
    )
    .get('/bookmarks/:id/refs', zValidator('param', idParam), async (c) =>
      c.json(await vault.bookmarkRefs(c.req.valid('param').id)),
    )
    .patch(
      '/bookmarks/:id',
      zValidator('param', idParam),
      zValidator('json', z.object(bookmarkFields)),
      async (c) => {
        const { id } = c.req.valid('param')
        const { iconDataUrl: icon, ...patch } = c.req.valid('json')
        const favicon = iconOf(icon)
        if (favicon) await vault.setBookmarkIcon(id, `icon.${favicon.extension}`, favicon.data)
        return c.json(await vault.updateBookmark(id, patch))
      },
    )
    .delete('/bookmarks/:id', zValidator('param', idParam), async (c) =>
      c.json(await vault.deleteBookmark(c.req.valid('param').id, authorOf(c))),
    )
    // Its cards taken out of a note (moved into another one: the bookmark stays).
    .delete(
      '/bookmarks/:id/cards/:noteId',
      zValidator('param', z.object({ id: z.string(), noteId: z.string() })),
      async (c) => {
        const { id, noteId } = c.req.valid('param')
        await vault.removeBookmarkCards(noteId, id, authorOf(c))
        return c.json({ ok: true })
      },
    )
    // Its icon chosen, as a page's: an emoji, an image, or its favicon.
    .put(
      '/bookmarks/:id/icon',
      zValidator('param', idParam),
      zValidator('json', z.object({ emoji: z.string().min(1).max(32) })),
      async (c) =>
        c.json(await vault.setBookmarkEmoji(c.req.valid('param').id, c.req.valid('json').emoji)),
    )
    .post(
      '/bookmarks/:id/icon',
      zValidator('param', idParam),
      zValidator('form', z.object({ file: z.instanceof(File) })),
      async (c) => {
        const { file } = c.req.valid('form')
        const data = new Uint8Array(await file.arrayBuffer())
        return c.json(await vault.setBookmarkIcon(c.req.valid('param').id, file.name, data))
      },
    )
    .delete('/bookmarks/:id/icon', zValidator('param', idParam), async (c) =>
      c.json(await vault.setBookmarkEmoji(c.req.valid('param').id, null)),
    )
    .get('/bookmarks/:id/icon', zValidator('param', idParam), async (c) => {
      const path = await vault.bookmarkIconFile(c.req.valid('param').id)
      const info = await stat(path).catch(() => null)
      if (!info?.isFile()) throw new NotFoundError('Icon file missing')
      c.header('Content-Type', getMimeType(path) ?? 'application/octet-stream')
      // The URL changes with each new image (?v=…): cache it for good.
      c.header('Cache-Control', 'public, max-age=31536000, immutable')
      c.header('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'")
      return c.body(Readable.toWeb(createReadStream(path)) as ReadableStream)
    })

    // --- Agenda (daily notes' events, and calendar feeds) -------------------------------------
    .get(
      '/agenda',
      zValidator('query', z.object({ from: isoDay, to: isoDay.optional() })),
      async (c) => {
        const { from, to } = c.req.valid('query')
        return c.json(await vault.agendaItems(from, to ?? from))
      },
    )
    .get('/agenda/events', async (c) => c.json(await vault.listEvents()))
    .post('/agenda/events', zValidator('json', z.object(eventFields)), async (c) =>
      c.json(await vault.createEvent(c.req.valid('json')), 201),
    )
    .get('/agenda/events/:id', zValidator('param', idParam), async (c) =>
      c.json(await vault.getEvent(c.req.valid('param').id)),
    )
    .patch(
      '/agenda/events/:id',
      zValidator('param', idParam),
      zValidator('json', z.object({ ...eventFields, ...eventScope }).partial()),
      async (c) => {
        const { on, scope, ...patch } = c.req.valid('json')
        return c.json(await vault.updateEvent(c.req.valid('param').id, patch, { date: on, scope }))
      },
    )
    .delete(
      '/agenda/events/:id',
      zValidator('param', idParam),
      zValidator('query', z.object(eventScope)),
      async (c) => {
        const { on, scope } = c.req.valid('query')
        return c.json(await vault.deleteEvent(c.req.valid('param').id, { date: on, scope }))
      },
    )
    .post(
      '/agenda/restore',
      zValidator(
        'json',
        z.object({
          events: z.array(agendaEvent).max(1000),
          created: z.array(z.string().max(64)).max(1000),
        }),
      ),
      async (c) => {
        await vault.restoreEvents(c.req.valid('json'))
        return c.json({ ok: true })
      },
    )
    .put(
      '/agenda/checks',
      zValidator(
        'json',
        z.object({ ref: z.string().min(1).max(2000), date: isoDay, checked: z.boolean() }),
      ),
      async (c) => {
        const { ref, date, checked } = c.req.valid('json')
        await vault.checkEvent(ref, date, checked)
        return c.json({ ok: true })
      },
    )
    .get('/agenda/feeds', async (c) => c.json(await vault.listFeeds()))
    // POSTs: they make the server read an address, which only Tandem's own pages may ask for.
    .post(
      '/agenda/feeds',
      zValidator('json', z.object({ ...feedFields, color: feedFields.color.optional() })),
      async (c) => c.json(await vault.createFeed(c.req.valid('json')), 201),
    )
    .patch(
      '/agenda/feeds/:id',
      zValidator('param', idParam),
      zValidator('json', z.object(feedFields).partial()),
      async (c) => c.json(await vault.updateFeed(c.req.valid('param').id, c.req.valid('json'))),
    )
    .post('/agenda/feeds/:id/refresh', zValidator('param', idParam), async (c) =>
      c.json(await vault.refreshFeed(c.req.valid('param').id)),
    )
    .delete('/agenda/feeds/:id', zValidator('param', idParam), async (c) => {
      await vault.deleteFeed(c.req.valid('param').id)
      return c.json({ ok: true })
    })

    // --- Live updates ------------------------------------------------------------------------
    .get('/events', (c) =>
      streamSSE(c, async (stream) => {
        const send = (event: ServerEvent) => void stream.writeSSE({ data: JSON.stringify(event) })
        vault.events.on('event', send)
        stream.onAbort(() => {
          vault.events.off('event', send)
        })
        while (!stream.aborted) {
          await stream.writeSSE({ event: 'ping', data: '' })
          await stream.sleep(25_000)
        }
      }),
    )

  return api
}

/** Serves files of the data folder (attachments) at `/files/<path>`, never hidden ones. */
export function createFileRoutes(vault: Vault) {
  return new Hono().get('/*', async (c) => {
    const relative = decodeURIComponent(c.req.path.replace(/^\/files\//, ''))
    const clean = normalize(relative)
    if (clean.startsWith('..') || clean.split('/').some((segment) => segment.startsWith('.'))) {
      return c.json({ error: 'Not found' }, 404)
    }
    const path = join(vault.dataDir, clean)
    const info = await stat(path).catch(() => null)
    if (!info?.isFile()) return c.json({ error: 'Not found' }, 404)
    const etag = `"${info.size.toString(16)}-${Math.floor(info.mtimeMs).toString(16)}"`
    if (c.req.header('if-none-match') === etag) return c.body(null, 304)
    c.header('Content-Type', getMimeType(clean) ?? 'application/octet-stream')
    c.header('Content-Length', String(info.size))
    c.header('ETag', etag)
    c.header('Cache-Control', 'no-cache')
    // SVGs can carry scripts: never run them in the app's origin.
    c.header(
      'Content-Security-Policy',
      "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'",
    )
    return c.body(Readable.toWeb(createReadStream(path)) as ReadableStream)
  })
}

export type Api = ReturnType<typeof createApi>
