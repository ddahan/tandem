// The vault: every operation on notes, for the API, the MCP server and the file watcher.
//
// Files in the data folder are the source of truth for content and tree shape; the database
// adds identity (ids that survive renames), order, tags, links, history and authorship. Every
// change runs inside one lock, so the web app, agents and the watcher never interleave.
import { EventEmitter } from 'node:events'
import { existsSync } from 'node:fs'
import { copyFile, cp, mkdir, readdir, readFile, rename, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { asc, desc, eq, getTableColumns, inArray, sql } from 'drizzle-orm'
import { nanoid } from 'nanoid'
import {
  DEFAULT_SETTINGS,
  LEGACY_CODE_THEMES,
  EXTERNAL,
  assetsDirOf,
  childrenDirOf,
  dirnameOf,
  encodeMarkdownPath,
  isImageFile,
  joinPath,
  linkKey,
  parseWikiLinks,
  rewriteWikiLinks,
  sanitizeTitle,
  titleFromPath,
  findTodos,
  BOOKMARK_INBOX_TITLE,
  OWNER,
  bookmarkBlock,
  bookmarkIdsIn,
  databaseIdsIn,
  externalLinksIn,
  removeAttachmentLinks,
  SUBTREE_MAX_PAGES,
  removeBookmarkBlocks,
  urlKey,
  webUrl,
  type Attachment,
  type Bookmark,
  type BookmarkImportResult,
  type BookmarkRef,
  type BookmarkSearchResult,
  type UnsortedBookmarks,
  type SubtreeItems,
  type SubtreePage,
  type PagePreview,
  type Backlink,
  type BlameRange,
  type Database as DatabaseData,
  type DatabaseRestore,
  type DatabaseSummary,
  type HistoryVersion,
  type NodeIcon,
  type NoteDetail,
  type SearchResponse,
  type SearchResult,
  type ServerEvent,
  type Settings,
  type TagCount,
  type NoteTodos,
  type TrashItem,
  type TreeNode,
  CALENDAR_DIR,
  calendarDateOf,
  calendarPath,
  isIsoDate,
  taskCounts,
  withoutAgenda,
  type AgendaEvent,
  type AgendaFeed,
  type AgendaItem,
  type CalendarDay,
  type ChoiceColor,
} from '@tandem/shared'
import type { Database, Db } from '../db/client.ts'
import { bookmarkRefs, links, nodes, settings, tags, trash, versions } from '../db/schema.ts'
import {
  AgendaStore,
  type AgendaUndo,
  type EventInput,
  type EventPatch,
  type EventScope,
} from './agenda.ts'
import { readFeed } from './feeds.ts'
import { initialBlame, parseBlame, runsToRanges, updateBlame } from './blame.ts'
import { bookmarksHtml, type ExportFolder } from './bookmark-export.ts'
import {
  BOOKMARK_ICON_PREFIX,
  BookmarkStore,
  type BookmarkInput,
  type BookmarkPatch,
} from './bookmarks.ts'
import { DatabaseStore, type ColumnInput, type DatabasePatch } from './databases.ts'
import { ConflictError, DuplicateBookmarkError, NotFoundError, ValidationError } from './errors.ts'
import {
  atomicWrite,
  hashContent,
  isIgnoredName,
  moveIfExists,
  removeIfEmpty,
  scanTree,
  statFile,
  uniqueName,
} from './files.ts'
import { Lock } from './lock.ts'
import { SearchIndex, matchesFilters, parseQuery, type Candidate } from './search.ts'
import { markdownToText } from './text.ts'
import { ICON_TYPES, previewPage, readSite, type Favicon, type Fetcher } from './web-pages.ts'

export type NodeRow = typeof nodes.$inferSelect
/** A row without the page's content and authorship: what listings need (much smaller). */
export type NodeMeta = Omit<NodeRow, 'content' | 'blame'> & {
  /** 1 when the node has no content (a folder, or a blank page): see `TreeNode.empty`. */
  empty?: number
}

const { content: _content, blame: _blame, ...tableColumns } = getTableColumns(nodes)
const metaColumns = {
  ...tableColumns,
  empty: sql<number>`(${nodes.content} is null or trim(${nodes.content}, ' ' || char(9) || char(10) || char(13)) = '')`,
}

/** Blank content: nothing but spaces and line breaks. */
function isBlank(content: string): boolean {
  return content.trim() === ''
}

export interface VaultOptions {
  dataDir: string
  database: Database
  now?: () => number
  /** A history snapshot is taken after this long without saves. */
  sessionIdleMs?: number
  /** Reads web pages (bookmarks' titles and favicons); none in tests, unless given. */
  fetch?: Fetcher
}

interface SaveOptions {
  /** False when the content is already on disk (external edits). */
  write: boolean
}

interface TrashPayload {
  rows: NodeRow[]
  tags: { nodeId: string; tag: string }[]
}

const DAY = 86_400_000

/**
 * Where a new bookmark's card goes: at the end of the inbox note (the extension's, the
 * palette's) or of another note (agents'); neither, the editor puts it where it's typed.
 */
export interface BookmarkPlace {
  inbox?: boolean
  noteId?: string
  /** Who writes the card (default: the owner). */
  author?: string
}

/** A browser's folder or bookmark to import, with its favicon (`extra`). */
export interface ImportNode<T> {
  title: string
  url?: string
  children?: ImportNode<T>[]
  extra?: T
}

/** A row of `bookmark_tree_legacy` (migration 0007): bookmarks' folders, before notes. */
interface LegacyBookmarkRow {
  id: string
  kind: 'folder' | 'bookmark'
  parentId: string | null
  title: string
  icon: string | null
}

/**
 * Cards grouped by the folders they were in: those at the top first, each other group under a
 * heading naming its folders (`Bookmarks bar / Work`). Empty groups are left out.
 */
function cardsMarkdown(sections: { folders: string[]; ids: string[] }[]): string {
  return sections
    .filter((section) => section.ids.length)
    .map((section) => {
      const cards = section.ids.map(bookmarkBlock).join('\n\n')
      if (!section.folders.length) return cards
      const heading = section.folders.map((name) => name.replace(/\s+/g, ' ').trim()).join(' / ')
      return `## ${heading.replace(/^#+/, '')}\n\n${cards}`
    })
    .join('\n\n')
}

export class Vault {
  readonly events = new EventEmitter<{ event: [ServerEvent] }>()
  readonly dataDir: string
  readonly metaDir: string
  /** True when the database changed since the last backup. */
  dirty = false

  private readonly lock = new Lock()
  private readonly db: Db
  private readonly search: SearchIndex
  private readonly now: () => number
  private readonly sessionIdleMs: number
  private readonly databases: DatabaseStore
  private readonly bookmarks: BookmarkStore
  private readonly agenda: AgendaStore
  private readonly fetcher: Fetcher | null
  private readonly sqlite: Database['sqlite']

  constructor(options: VaultOptions) {
    this.dataDir = options.dataDir
    this.metaDir = join(options.dataDir, '.tandem')
    this.db = options.database.db
    this.search = new SearchIndex(options.database.sqlite)
    this.now = options.now ?? Date.now
    this.sessionIdleMs = options.sessionIdleMs ?? 30_000
    this.databases = new DatabaseStore(this.db, this.now)
    this.bookmarks = new BookmarkStore(this.db, this.now)
    this.agenda = new AgendaStore(this.db, this.now)
    this.fetcher = options.fetch ?? null
    this.sqlite = options.database.sqlite
  }

  // --- Reading -------------------------------------------------------------------------------

  async tree(): Promise<TreeNode[]> {
    const rows = await this.allRows()
    const owners = ownersByDir(rows)
    return Promise.all(rows.map((row) => this.withFiles(toTreeNode(row, owners))))
  }

  async getNode(id: string): Promise<TreeNode> {
    const row = await this.requireRow(id)
    return this.withFiles(toTreeNode(row, ownersByDir(await this.allRows())))
  }

  /** A folder's node with how many files it holds (read from the disk: Finder may add some). */
  private async withFiles(node: TreeNode): Promise<TreeNode> {
    if (node.kind !== 'folder') return node
    const entries = await readdir(this.abs(node.path), { withFileTypes: true }).catch(() => [])
    return { ...node, files: entries.filter((e) => e.isFile() && isFolderFileName(e.name)).length }
  }

  async getNote(id: string): Promise<NoteDetail> {
    return this.lock.run(async () => {
      let row = await this.requireRow(id)
      // A page with no text holding files: opened, it is the folder of files it shows as.
      if (row.kind === 'page') row = (await this.foldFilesPage(row)) ?? row
      // A folder is a page without content (typing in it makes it one: saveContent).
      if (row.kind === 'folder') {
        return {
          node: await this.withFiles(toTreeNode(row, ownersByDir(await this.allRows()))),
          content: '',
          hash: hashContent(''),
          tags: await this.tagsOf(row.id),
          attachments: await this.listAttachments(row),
          lastAuthor: row.lastAuthor,
        }
      }
      // An external edit the watcher hasn't processed yet: take it now.
      const content = await readFile(this.abs(row.path), 'utf8').catch(() => null)
      if (content === null)
        throw new NotFoundError(`The file of "${titleFromPath(row.path)}" is missing`)
      if (hashContent(content) !== row.hash) {
        row = await this.saveInternal(row, content, EXTERNAL, { write: false })
      }
      return {
        node: toTreeNode(row, ownersByDir(await this.allRows())),
        content,
        hash: row.hash ?? hashContent(content),
        tags: await this.tagsOf(row.id),
        attachments: await this.listAttachments(row),
        lastAuthor: row.lastAuthor,
      }
    })
  }

  /**
   * Finds a node from what an agent typed: an id, a path (with or without `.md`) or a title
   * (case-insensitive). Ambiguous titles are an error listing the matching paths.
   */
  async resolveRef(ref: string): Promise<TreeNode> {
    const rows = await this.allRows()
    const owners = ownersByDir(rows)
    const trimmed = ref.trim().replace(/^\/+/, '')
    const byId = rows.find((row) => row.id === trimmed)
    if (byId) return toTreeNode(byId, owners)
    const lower = trimmed.toLowerCase()
    const byPath = rows.find(
      (row) => row.path.toLowerCase() === lower || row.path.toLowerCase() === `${lower}.md`,
    )
    if (byPath) return toTreeNode(byPath, owners)
    const byTitle = rows.filter((row) => titleFromPath(row.path).toLowerCase() === lower)
    const pages = byTitle.filter((row) => row.kind === 'page')
    const candidates = pages.length ? pages : byTitle
    if (candidates.length === 1) return toTreeNode(candidates[0]!, owners)
    if (candidates.length > 1) {
      throw new ValidationError(
        `"${ref}" is ambiguous; use one of: ${candidates.map((row) => row.path).join(', ')}`,
      )
    }
    throw new NotFoundError(`No note or folder matches "${ref}"`)
  }

  /** The page a wiki link points to: by path first, then by title (shortest path wins). */
  async resolveLink(target: string): Promise<TreeNode | null> {
    const key = linkKey(target)
    // Folders too: they are pages without content.
    const rows = await this.allRows()
    const match =
      rows.find((row) => linkKey(row.path) === key) ??
      rows
        .filter((row) => linkKey(titleFromPath(row.path)) === key)
        .toSorted((a, b) => a.path.length - b.path.length)[0]
    return match ? toTreeNode(match, ownersByDir(rows)) : null
  }

  async backlinks(id: string): Promise<Backlink[]> {
    const row = await this.requireRow(id)
    const keys = [linkKey(titleFromPath(row.path)), linkKey(row.path)]
    const sources = await this.db
      .selectDistinct({ id: nodes.id, path: nodes.path })
      .from(links)
      .innerJoin(nodes, eq(nodes.id, links.sourceId))
      .where(inArray(links.target, keys))
    return sources
      .filter((source) => source.id !== id)
      .map((source) => ({ id: source.id, path: source.path, title: titleFromPath(source.path) }))
      .toSorted((a, b) => a.title.localeCompare(b.title))
  }

  /** Pages with TODOs, by title, each with its TODOs in order. */
  async listTodos(): Promise<NoteTodos[]> {
    const rows = await this.db
      .select({ id: nodes.id, path: nodes.path, content: nodes.content })
      .from(nodes)
      .where(sql`${nodes.kind} = 'page' and instr(${nodes.content}, 'TODO:') > 0`)
    return rows
      .map((row) => ({
        id: row.id,
        path: row.path,
        title: titleFromPath(row.path),
        todos: findTodos(row.content ?? ''),
      }))
      .filter((note) => note.todos.length)
      .toSorted((a, b) => a.title.localeCompare(b.title))
  }

  async listTags(): Promise<TagCount[]> {
    const rows = await this.db.select({ tag: tags.tag }).from(tags)
    const counts = new Map<string, number>()
    for (const { tag } of rows) counts.set(tag, (counts.get(tag) ?? 0) + 1)
    return [...counts]
      .map(([tag, count]) => ({ tag, count }))
      .toSorted((a, b) => a.tag.localeCompare(b.tag))
  }

  async searchNotes(query: string, limit = 30): Promise<SearchResponse> {
    const rows = await this.allRows()
    const pages = new Map(rows.filter((row) => row.kind === 'page').map((row) => [row.id, row]))
    const owners = ownersByDir(rows)

    const tagRows = await this.db.select().from(tags)
    const tagsById = new Map<string, string[]>()
    for (const { nodeId, tag } of tagRows)
      tagsById.set(nodeId, [...(tagsById.get(nodeId) ?? []), tag])

    // No words to search (empty, or only `tag:` / `in:` filters): recent notes, filtered.
    const parsed = parseQuery(query)
    if (!parsed.words.length && !parsed.phrases.length) {
      const recent = [...pages.values()]
        .filter((row) =>
          matchesFilters(
            {
              path: row.path,
              tags: tagsById.get(row.id) ?? [],
              attachments: [],
              updatedAt: row.updatedAt,
            },
            parsed,
          ),
        )
        .toSorted((a, b) => b.updatedAt - a.updatedAt)
        .slice(0, limit)
      return {
        correctedQuery: null,
        results: recent.map((row) =>
          searchResult(toTreeNode(row, owners), '', [], tagsById.get(row.id) ?? []),
        ),
      }
    }

    const response = this.search.search(query, {
      limit,
      now: this.now(),
      candidates: (ids) => {
        const result = new Map<string, Candidate>()
        const attachments = this.search.attachmentsOf(ids)
        for (const id of ids) {
          const row = pages.get(id)
          if (!row) continue
          result.set(id, {
            path: row.path,
            tags: tagsById.get(id) ?? [],
            attachments: attachments.get(id) ?? [],
            updatedAt: row.updatedAt,
          })
        }
        return result
      },
    })

    return {
      correctedQuery: response.correctedQuery,
      results: response.ids.map((id) =>
        searchResult(
          toTreeNode(pages.get(id)!, owners),
          response.snippets.get(id) ?? '',
          response.matchedAttachments.get(id) ?? [],
          tagsById.get(id) ?? [],
        ),
      ),
    }
  }

  async blame(id: string): Promise<BlameRange[]> {
    const row = await this.requireRow(id)
    return row.kind === 'folder' ? [] : runsToRanges(parseBlame(row.blame) ?? [])
  }

  async history(id: string): Promise<HistoryVersion[]> {
    // A folder keeps the versions of when it had content.
    await this.requireRow(id)
    const rows = await this.db
      .select()
      .from(versions)
      .where(eq(versions.nodeId, id))
      .orderBy(desc(versions.createdAt))
    return rows.map(({ id: versionId, nodeId, createdAt, author, size }) => ({
      id: versionId,
      noteId: nodeId,
      createdAt,
      author,
      size,
    }))
  }

  async readVersion(versionId: string): Promise<{ version: HistoryVersion; content: string }> {
    const row = await this.db.select().from(versions).where(eq(versions.id, versionId)).get()
    if (!row) throw new NotFoundError('Version not found')
    const content = await readFile(join(this.metaDir, 'history', row.file), 'utf8')
    return {
      version: {
        id: row.id,
        noteId: row.nodeId,
        createdAt: row.createdAt,
        author: row.author,
        size: row.size,
      },
      content,
    }
  }

  /**
   * A page (or folder) and everything under it, in the tree's order, with what the side
   * panel's tabs list for each: wiki links, bookmark cards, links to websites, attachments,
   * databases. At most `SUBTREE_MAX_PAGES` (`truncated` says when there were more).
   */
  async subtreeItems(id: string): Promise<SubtreeItems> {
    const root = await this.requireRow(id)
    const rows = (await this.subtreeOf(root)).toSorted((a, b) => a.position - b.position)
    const byDir = new Map<string, NodeMeta[]>()
    for (const row of rows) {
      const dir = dirnameOf(row.path)
      byDir.set(dir, [...(byDir.get(dir) ?? []), row])
    }
    const ordered: { row: NodeMeta; depth: number }[] = []
    const walk = (row: NodeMeta, depth: number) => {
      ordered.push({ row, depth })
      const inside = row.kind === 'page' ? childrenDirOf(row.path) : row.path
      for (const child of byDir.get(inside) ?? []) walk(child, depth + 1)
    }
    walk(root, 0)
    const shown = ordered.slice(0, SUBTREE_MAX_PAGES)
    const pageIds = shown.filter(({ row }) => row.kind === 'page').map(({ row }) => row.id)
    const contents = new Map(
      (pageIds.length
        ? await this.db
            .select({ id: nodes.id, content: nodes.content })
            .from(nodes)
            .where(inArray(nodes.id, pageIds))
        : []
      ).map((row) => [row.id, row.content ?? '']),
    )
    // Wiki links resolved once per target, as the editor does.
    const resolved = new Map<string, TreeNode | null>()
    const pages: SubtreePage[] = []
    for (const { row, depth } of shown) {
      const content = contents.get(row.id) ?? ''
      const wikiLinks: SubtreePage['wikiLinks'] = []
      const seen = new Set<string>()
      for (const link of parseWikiLinks(content)) {
        const key = linkKey(link.target)
        if (seen.has(key)) continue
        seen.add(key)
        if (!resolved.has(key)) resolved.set(key, await this.resolveLink(link.target))
        const node = resolved.get(key)
        wikiLinks.push({
          target: link.target,
          id: node?.id ?? null,
          title: node?.title ?? link.target,
        })
      }
      pages.push({
        id: row.id,
        title: titleFromPath(row.path),
        path: row.path,
        kind: row.kind,
        depth,
        wikiLinks,
        bookmarkIds: [...new Set(bookmarkIdsIn(content))],
        links: externalLinksIn(content),
        attachments: row.kind === 'page' ? await this.listAttachments(row as NodeRow) : [],
        // Whatever page owns them: a block moved or pasted from another note shows its database.
        databases: await this.databases.summaries([...new Set(databaseIdsIn(content))]),
      })
    }
    return { pages, truncated: ordered.length > shown.length }
  }

  async attachments(id: string): Promise<Attachment[]> {
    const row = await this.requireRow(id)
    return this.listAttachments(row)
  }

  async trashList(): Promise<TrashItem[]> {
    const rows = await this.db.select().from(trash).orderBy(desc(trash.deletedAt))
    return rows.map((row) => {
      const payload = JSON.parse(row.payload) as TrashPayload
      return {
        id: row.id,
        title: row.title,
        kind: row.kind,
        originalPath: row.originalPath,
        deletedAt: row.deletedAt,
        pageCount: payload.rows.filter((r) => r.kind === 'page').length,
      }
    })
  }

  async getSettings(): Promise<Settings> {
    const rows = await this.db.select().from(settings)
    const stored = Object.fromEntries(
      rows.map((row) => [row.key, JSON.parse(row.value) as unknown]),
    )
    const result = { ...DEFAULT_SETTINGS, ...stored }
    result.codeTheme = LEGACY_CODE_THEMES[result.codeTheme] ?? result.codeTheme
    return result
  }

  // --- Changing ------------------------------------------------------------------------------

  async createPage(input: {
    parentId?: string | null
    title: string
    content?: string
    author: string
    tags?: string[]
    /** First in its folder (the tree's "+"), instead of last. */
    first?: boolean
  }): Promise<TreeNode> {
    return this.lock.run(async () => {
      const dir = await this.dirOfParent(input.parentId ?? null)
      const name = uniqueName(sanitizeTitle(input.title), '', await this.takenNames(dir))
      const row = await this.insertPage(dir, name, input.content ?? '', input.author)
      if (input.first) {
        row.position = (await this.firstPosition(dir, row.id)) - 1
        await this.db.update(nodes).set({ position: row.position }).where(eq(nodes.id, row.id))
      }
      if (input.tags?.length) await this.writeTags(row.id, input.tags)
      this.changed({ type: 'tree' })
      return this.nodeOf(row)
    })
  }

  async createFolder(input: { parentId?: string | null; title: string }): Promise<TreeNode> {
    return this.lock.run(async () => {
      const dir = await this.dirOfParent(input.parentId ?? null)
      const name = uniqueName(sanitizeTitle(input.title), '', await this.takenNames(dir))
      const path = joinPath(dir, name)
      await mkdir(this.abs(path), { recursive: true })
      const now = this.now()
      const row = await this.insertFolder(path, now)
      this.changed({ type: 'tree' })
      return this.nodeOf(row)
    })
  }

  // --- Daily notes (shared/calendar.ts) ------------------------------------------------------

  /**
   * A day's note, created (empty) when it has none. One call, under the lock: the app, an agent
   * and another window asking for the same day at once all get the same note.
   */
  async calendarNote(date: string, author: string): Promise<TreeNode> {
    if (!isIsoDate(date)) throw new ValidationError(`Not a day: "${date}" (use YYYY-MM-DD)`)
    return this.lock.run(async () => {
      const path = calendarPath(date)
      let row = await this.rowByPath(path)
      // Written outside Tandem, and not read yet: read it, never write over it.
      if (!row && (await statFile(this.abs(path)))) {
        await this.reconcileInternal()
        row = await this.rowByPath(path)
      }
      if (row) return this.nodeOf(row)
      // Its folder: a folder, or the pages of a Calendar page, in the case it has on disk.
      const owner =
        (await this.rowByPath(CALENDAR_DIR)) ?? (await this.rowByPath(`${CALENDAR_DIR}.md`))
      const dir = owner ? owner.path.replace(/\.md$/, '') : CALENDAR_DIR
      if (!owner) {
        await mkdir(this.abs(dir), { recursive: true })
        await this.insertFolder(dir, this.now())
      }
      const created = await this.insertPage(dir, date, '', author)
      this.changed({ type: 'tree' })
      return this.nodeOf(created)
    })
  }

  /** The days of a month (`YYYY-MM`) that have a note, for the calendar's marks. */
  async calendarMonth(month: string): Promise<CalendarDay[]> {
    if (!/^\d{4}-\d{2}$/.test(month)) throw new ValidationError(`Not a month: "${month}"`)
    const prefix = `${CALENDAR_DIR}/${month}-`.toLowerCase()
    const rows = await this.db
      .select({ id: nodes.id, path: nodes.path, content: nodes.content })
      .from(nodes)
      .where(
        sql`${nodes.kind} = 'page' AND substr(lower(${nodes.path}), 1, ${prefix.length}) = ${prefix}`,
      )
    return rows.flatMap((row) => {
      const date = calendarDateOf(row.path)
      if (!date) return []
      const content = row.content ?? ''
      // Blocks of the earlier agenda alone are nothing written (shared/agenda.ts).
      return [
        { date, id: row.id, written: !isBlank(withoutAgenda(content)), ...taskCounts(content) },
      ]
    })
  }

  /**
   * Removes a day's note left empty (opened, nothing written), so that a day with nothing has
   * no file. Only an empty note with no history, files or pages; anything else stays.
   */
  async dropEmptyCalendarNote(id: string): Promise<boolean> {
    return this.lock.run(async () => {
      const found = await this.db.select().from(nodes).where(eq(nodes.id, id)).get()
      if (!found || found.kind !== 'page' || !calendarDateOf(found.path)) return false
      // Its file gone already, the watcher will tell.
      const row = await this.freshPage(id).catch(() => null)
      if (!row) return false
      // Blocks of the earlier agenda alone are empty (shared/agenda.ts).
      const content = withoutAgenda(row.content ?? '')
      if (!isBlank(content) || row.pendingSnapshot || (await this.hasChildren(row))) return false
      const version = await this.db
        .select({ id: versions.id })
        .from(versions)
        .where(eq(versions.nodeId, id))
        .get()
      if (version || existsSync(this.abs(assetsDirOf(row.path)))) return false
      await rm(this.abs(row.path), { force: true })
      await this.db.delete(nodes).where(eq(nodes.id, id))
      this.search.remove(id)
      await this.databases.deleteForNodes([id])
      // The Calendar folder goes with its last note (a Calendar page stays).
      const dir = dirnameOf(row.path)
      const folder = await this.rowByPath(dir)
      if (folder?.kind === 'folder' && !(await this.hasChildren(folder))) {
        await removeIfEmpty(this.abs(dir))
        if (!existsSync(this.abs(dir))) await this.db.delete(nodes).where(eq(nodes.id, folder.id))
      }
      this.changed({ type: 'tree' })
      return true
    })
  }

  /**
   * Saves a page's content. With `baseHash` (the hash the editor started from), a page changed
   * by someone else in the meantime is a conflict, returned with the current content.
   */
  async saveContent(
    id: string,
    content: string,
    options: { author: string; baseHash?: string },
  ): Promise<{ hash: string; updatedAt: number }> {
    return this.lock.run(async () => {
      let row = await this.requireRow(id)
      const folder = row.kind === 'folder'
      const onDisk = folder ? '' : await readFile(this.abs(row.path), 'utf8')
      const diskHash = hashContent(onDisk)
      if (!folder && diskHash !== row.hash)
        row = await this.saveInternal(row, onDisk, EXTERNAL, { write: false })
      if (options.baseHash && options.baseHash !== diskHash) {
        throw new ConflictError('The note changed since it was opened', {
          content: onDisk,
          hash: diskHash,
        })
      }
      if (content === onDisk || (folder && isBlank(content)))
        return { hash: row.hash ?? diskHash, updatedAt: row.updatedAt }
      if (folder) row = await this.folderToPage(row, options.author)
      row = await this.saveOrFold(row, content, options.author)
      return { hash: row.hash ?? hashContent(''), updatedAt: row.updatedAt }
    })
  }

  /** Appends Markdown at the end of a page, as a new block. */
  async appendContent(id: string, text: string, author: string): Promise<{ hash: string }> {
    return this.lock.run(async () => {
      const next = await this.appendInternal(await this.writablePage(id, author), text, author)
      return { hash: next.hash! }
    })
  }

  /** Replaces exact text in a page; `find` must occur once unless `all` is set. */
  async replaceText(
    id: string,
    find: string,
    replacement: string,
    options: { author: string; all?: boolean },
  ): Promise<{ hash: string; count: number }> {
    return this.lock.run(async () => {
      if (!find) throw new ValidationError('The text to find is empty')
      // A folder has no text to replace.
      const row = (await this.requireRow(id)).kind === 'folder' ? null : await this.freshPage(id)
      const current = row?.content ?? ''
      const count = current.split(find).length - 1
      if (count === 0) throw new ValidationError('The text to find was not found in the note')
      if (count > 1 && !options.all) {
        throw new ValidationError(
          `The text to find occurs ${count} times; add context to make it unique, or replace all`,
        )
      }
      const next = await this.saveOrFold(
        row!,
        current.split(find).join(replacement),
        options.author,
      )
      return { hash: next.hash ?? hashContent(''), count }
    })
  }

  async rename(id: string, title: string, author: string): Promise<TreeNode> {
    return this.lock.run(async () => {
      const row = await this.requireRow(id)
      const name = sanitizeTitle(title)
      await this.relocate(row, dirnameOf(row.path), name, author)
      this.changed({ type: 'tree' })
      return this.nodeOf(await this.requireRow(id))
    })
  }

  /** Moves a node under `parentId` (null: the root) at `index` among its new siblings. */
  async move(
    id: string,
    target: { parentId: string | null; index?: number },
    author: string,
  ): Promise<TreeNode> {
    return this.lock.run(async () => {
      const row = await this.requireRow(id)
      const newDir = await this.dirOfParent(target.parentId)
      const base = row.kind === 'page' ? childrenDirOf(row.path) : row.path
      if (newDir === base || newDir.startsWith(`${base}/`)) {
        throw new ValidationError('A note cannot be moved inside itself')
      }
      if (newDir !== dirnameOf(row.path)) {
        await this.relocate(row, newDir, titleFromPath(row.path), author)
      }
      await this.placeAt(await this.requireRow(id), newDir, target.index)
      this.changed({ type: 'tree' })
      return this.nodeOf(await this.requireRow(id))
    })
  }

  /**
   * Copies a node under `parentId` (null: the root) at `index` (default: last), with its child
   * pages, attachments, tags, icon and databases (copied too: the copy's blocks show its own).
   * In its own folder the copy is "<title> copy" (as Finder names one); elsewhere it keeps its
   * title, numbered when taken. The copies are new pages: their lines keep their authors, their
   * history starts with them, and links to the original still lead to it.
   */
  async copy(
    id: string,
    target: { parentId: string | null; index?: number },
    author: string,
  ): Promise<TreeNode> {
    return this.lock.run(async () => {
      const row = await this.requireRow(id)
      const newDir = await this.dirOfParent(target.parentId)
      const base = row.kind === 'page' ? childrenDirOf(row.path) : row.path
      if (newDir === base || newDir.startsWith(`${base}/`)) {
        throw new ValidationError('A page cannot be copied inside itself')
      }
      const title = titleFromPath(row.path)
      const wanted = newDir === dirnameOf(row.path) ? copyName(title) : title
      const name = uniqueName(wanted, '', await this.takenNames(newDir))
      const newBase = joinPath(newDir, name)
      // Parents first: a page's folder exists before its child pages are written in it.
      const subtree = (await this.subtreeOf(row)).toSorted(
        (a, b) => a.path.split('/').length - b.path.split('/').length,
      )
      let copied: NodeRow | null = null
      for (const source of subtree) {
        const top = source.id === row.id
        const suffix = top ? '' : source.path.slice(base.length)
        const path = top ? `${newBase}${row.kind === 'page' ? '.md' : ''}` : `${newBase}${suffix}`
        const next = await this.copyRow(source.id, path, author, top ? { title, name } : null)
        if (top) copied = next
      }
      await this.placeAt(copied!, newDir, target.index)
      this.changed({ type: 'tree' })
      return this.nodeOf(await this.requireRow(copied!.id))
    })
  }

  /** Moves a node (with its child pages, attachments and history) to the trash. */
  async remove(id: string): Promise<{ trashId: string }> {
    return this.lock.run(async () => {
      const row = await this.requireRow(id)
      const subtree = await this.subtreeOf(row)
      for (const page of subtree) {
        if (page.kind === 'page' && page.pendingSnapshot)
          await this.snapshot(await this.requireRow(page.id))
      }
      const trashId = nanoid(12)
      const trashRoot = join(this.metaDir, 'trash', trashId)
      const name = titleFromPath(row.path)
      if (row.kind === 'page') {
        await moveIfExists(this.abs(row.path), join(trashRoot, `${name}.md`))
        await moveIfExists(this.abs(childrenDirOf(row.path)), join(trashRoot, name))
        await moveIfExists(this.abs(assetsDirOf(row.path)), join(trashRoot, `${name}.assets`))
      } else {
        await moveIfExists(this.abs(row.path), join(trashRoot, name))
      }
      const ids = subtree.map((r) => r.id)
      const payload: TrashPayload = {
        rows: (await this.db.select().from(nodes).where(inArray(nodes.id, ids))) as NodeRow[],
        tags: await this.db.select().from(tags).where(inArray(tags.nodeId, ids)),
      }
      await this.db.insert(trash).values({
        id: trashId,
        title: name,
        kind: row.kind,
        originalPath: row.path,
        deletedAt: this.now(),
        payload: JSON.stringify(payload),
      })
      await this.db.delete(nodes).where(inArray(nodes.id, ids))
      for (const removed of ids) this.search.remove(removed)
      await this.cleanChildrenDir(dirnameOf(row.path))
      this.changed({ type: 'tree' })
      this.changed({ type: 'trash' })
      return { trashId }
    })
  }

  async restoreFromTrash(trashId: string): Promise<TreeNode> {
    return this.lock.run(async () => {
      const item = await this.db.select().from(trash).where(eq(trash.id, trashId)).get()
      if (!item) throw new NotFoundError('Not in the trash')
      const payload = JSON.parse(item.payload) as TrashPayload
      const trashRoot = join(this.metaDir, 'trash', trashId)
      const dir = dirnameOf(item.originalPath)
      const name = item.title
      const taken = await this.takenNames(dir)
      const finalName = taken.has(name.toLowerCase())
        ? uniqueName(`${name} (restored)`, '', taken)
        : name
      const oldBase = item.kind === 'page' ? childrenDirOf(item.originalPath) : item.originalPath
      const newBase = joinPath(dir, finalName)
      if (item.kind === 'page') {
        await moveIfExists(join(trashRoot, `${name}.md`), this.abs(`${newBase}.md`))
        await moveIfExists(join(trashRoot, name), this.abs(newBase))
        await moveIfExists(join(trashRoot, `${name}.assets`), this.abs(`${newBase}.assets`))
      } else {
        await moveIfExists(join(trashRoot, name), this.abs(newBase))
      }
      const rewrite = (path: string) =>
        path === item.originalPath
          ? item.kind === 'page'
            ? `${newBase}.md`
            : newBase
          : path.startsWith(`${oldBase}/`)
            ? newBase + path.slice(oldBase.length)
            : path
      for (const saved of payload.rows) {
        const restored = { ...saved, path: rewrite(saved.path) }
        await this.db.insert(nodes).values(restored)
        if (restored.kind === 'page') await this.indexPage(restored)
      }
      if (payload.tags.length) await this.db.insert(tags).values(payload.tags)
      await this.db.delete(trash).where(eq(trash.id, trashId))
      await rm(trashRoot, { recursive: true, force: true })
      // The original parent may be gone: its folder now exists again, without a row.
      await this.reconcileInternal()
      this.changed({ type: 'tree' })
      this.changed({ type: 'trash' })
      const id = payload.rows.find((r) => r.path === item.originalPath)?.id
      return this.nodeOf(await this.requireRow(id ?? ''))
    })
  }

  /** Deletes a trash item for good: files, history and metadata. */
  async deleteFromTrash(trashId: string): Promise<void> {
    return this.lock.run(async () => this.deleteTrashItem(trashId))
  }

  async emptyTrash(): Promise<number> {
    return this.lock.run(async () => {
      const items = await this.db.select({ id: trash.id }).from(trash)
      for (const item of items) await this.deleteTrashItem(item.id)
      return items.length
    })
  }

  // --- Databases (see databases.ts) ----------------------------------------------------------

  async getDatabase(id: string): Promise<DatabaseData> {
    return this.databases.get(id)
  }

  /**
   * The databases of a page: those its blocks show, in order, whatever page owns them (a block
   * moved or pasted from another note), then any it owns and no longer shows.
   */
  async listDatabases(nodeId: string): Promise<DatabaseSummary[]> {
    const row = await this.requireRow(nodeId)
    const shown = await this.databases.summaries([...new Set(databaseIdsIn(row.content ?? ''))])
    const ids = new Set(shown.map((summary) => summary.id))
    const owned = await this.databases.listForNode(nodeId)
    return [...shown, ...owned.filter((summary) => !ids.has(summary.id))]
  }

  /** A new database for a page; the caller adds its block to the page. */
  async createDatabase(
    nodeId: string,
    input: { title?: string; columns?: ColumnInput[] } = {},
  ): Promise<DatabaseData> {
    return this.lock.run(async () => {
      await this.requireRow(nodeId)
      return this.databaseChanged(await this.databases.create(nodeId, input))
    })
  }

  async updateDatabase(id: string, patch: DatabasePatch): Promise<DatabaseData> {
    return this.lock.run(async () => this.databaseChanged(await this.databases.update(id, patch)))
  }

  async addDatabaseRow(
    id: string,
    input: { cells?: Record<string, unknown>; after?: string | null; before?: string } = {},
  ): Promise<DatabaseData> {
    return this.lock.run(async () => this.databaseChanged(await this.databases.addRow(id, input)))
  }

  async updateDatabaseRow(
    id: string,
    rowId: string,
    cells: Record<string, unknown>,
  ): Promise<DatabaseData> {
    return this.lock.run(async () =>
      this.databaseChanged(await this.databases.updateRow(id, rowId, cells)),
    )
  }

  /** Undo or redo of a database change (see `DatabaseStore.restore`). */
  async restoreDatabase(id: string, changes: DatabaseRestore): Promise<DatabaseData> {
    return this.lock.run(async () =>
      this.databaseChanged(await this.databases.restore(id, changes)),
    )
  }

  async moveDatabaseRow(id: string, rowId: string, after: string | null): Promise<DatabaseData> {
    return this.lock.run(async () =>
      this.databaseChanged(await this.databases.moveRow(id, rowId, after)),
    )
  }

  async deleteDatabaseRow(id: string, rowId: string): Promise<DatabaseData> {
    return this.lock.run(async () =>
      this.databaseChanged(await this.databases.deleteRow(id, rowId)),
    )
  }

  // --- Bookmarks (bookmarks.ts) ----------------------------------------------------------------

  async listBookmarks(): Promise<Bookmark[]> {
    return this.bookmarks.list()
  }

  async getBookmark(id: string): Promise<Bookmark> {
    return this.bookmarks.get(id)
  }

  /** The bookmark of a page (duplicates: same address, give or take `www.`, `#…`, a final `/`). */
  async findBookmark(url: string): Promise<Bookmark | null> {
    return this.bookmarks.findByUrl(url)
  }

  async searchBookmarks(query: string, limit = 20): Promise<BookmarkSearchResult[]> {
    return this.bookmarks.search(query, limit)
  }

  /** The pages showing a bookmark, by title. */
  async bookmarkRefs(id: string): Promise<BookmarkRef[]> {
    await this.bookmarks.get(id)
    return this.refsTo([id])
  }

  /** The inbox note and the bookmarks it shows, in order: those still to sort ("Unsorted"). */
  async unsortedBookmarks(): Promise<UnsortedBookmarks> {
    const row = await this.inboxRow()
    if (!row) return { noteId: null, bookmarks: [] }
    const ids = [...new Set(bookmarkIdsIn(row.content ?? ''))]
    const found = await this.bookmarks.getMany(ids)
    return { noteId: row.id, bookmarks: ids.flatMap((id) => found.get(id) ?? []) }
  }

  /** A web page's title and description, for a bookmark being made (empty when unreadable). */
  async previewPage(url: string): Promise<PagePreview> {
    if (!this.fetcher) return { url, title: '', description: '' }
    return previewPage(this.fetcher, url)
  }

  /**
   * A new bookmark, its card put at the end of the inbox note or of another note when
   * asked (`place`; otherwise the editor puts it where it is typed). A page already bookmarked
   * isn't made again: its bookmark is used (`created` false), its card put there all the same
   * unless that note shows it. What isn't given is read from its page: its favicon (the
   * extension sends the browser's), its title and description.
   */
  async createBookmark(
    input: BookmarkInput,
    icon?: Favicon | null,
    place: BookmarkPlace = {},
  ): Promise<{ bookmark: Bookmark; created: boolean }> {
    let favicon = icon ?? null
    const missing = icon === undefined || !input.title?.trim() || input.description === undefined
    const url = webUrl(input.url ?? '')
    if (missing && this.fetcher && url && !(await this.bookmarks.findByUrl(url))) {
      const site = await readSite(this.fetcher, url, { favicon: icon === undefined })
      if (icon === undefined) favicon = site.favicon
      input = {
        ...input,
        title: input.title?.trim() ? input.title : site.preview.title,
        description: input.description ?? site.preview.description,
      }
    }
    return this.lock.run(async () => {
      const existing = input.url ? await this.bookmarks.findByUrl(input.url) : null
      const bookmark = existing ?? (await this.bookmarks.create(input))
      if (!existing && favicon) {
        await this.writeBookmarkIcon(bookmark.id, favicon.data, favicon.extension)
      }
      // A card written announces the change itself (indexPage).
      const placed = await this.placeCard(bookmark.id, place, place.author ?? OWNER)
      if (!placed && !existing) this.changed({ type: 'bookmarks' })
      return { bookmark: await this.bookmarks.get(bookmark.id), created: !existing }
    })
  }

  /** Changes a bookmark (another page already bookmarked is refused). */
  async updateBookmark(id: string, patch: BookmarkPatch): Promise<Bookmark> {
    return this.lock.run(async () => {
      if (patch.url !== undefined) {
        const existing = await this.bookmarks.findByUrl(patch.url)
        if (existing && existing.id !== id) throw new DuplicateBookmarkError(existing)
      }
      const bookmark = await this.bookmarks.update(id, patch)
      this.changed({ type: 'bookmarks' })
      return bookmark
    })
  }

  /**
   * Takes a bookmark's cards out of a note (it was moved into another one; the bookmark stays).
   * Unchanged when the note doesn't show it.
   */
  async removeBookmarkCards(noteId: string, bookmarkId: string, author: string): Promise<void> {
    return this.lock.run(async () => {
      const row = await this.freshPage(noteId)
      const content = removeBookmarkBlocks(row.content ?? '', [bookmarkId])
      if (content !== row.content) await this.saveOrFold(row, content, author)
    })
  }

  /**
   * Deletes a bookmark for good (bookmarks have no trash). Its cards are removed from the pages
   * showing them, as `author`: each page's history keeps the version with them.
   */
  async deleteBookmark(id: string, author: string): Promise<{ pages: BookmarkRef[] }> {
    return this.lock.run(async () => {
      await this.bookmarks.get(id)
      const pages = await this.refsTo([id])
      for (const page of pages) {
        let row = await this.freshPage(page.id)
        const content = removeBookmarkBlocks(row.content ?? '', [id])
        if (content === row.content) continue
        // A version with the card, even in the middle of an editing session.
        if (row.pendingSnapshot) {
          await this.snapshot(row)
          row = await this.requireRow(row.id)
        }
        await this.saveOrFold(row, content, author)
      }
      await this.removeBookmarkIconFiles(id)
      await this.bookmarks.deleteMany([id])
      await this.db.delete(bookmarkRefs).where(eq(bookmarkRefs.bookmarkId, id))
      this.changed({ type: 'bookmarks' })
      return { pages }
    })
  }

  /**
   * Imports a browser's bookmarks (the extension sends Chrome's tree) into the inbox note, with
   * their favicons: at its end, those at the top first, then each folder's under a heading
   * naming its folders (`Bookmarks bar / Work`). Pages already bookmarked are left as they are,
   * and so is what isn't a web address. One change, announced once.
   */
  async importBookmarks(
    tree: ImportNode<Favicon>[],
    author: string,
  ): Promise<BookmarkImportResult> {
    return this.lock.run(async () => {
      const known = new Set((await this.bookmarks.list()).map((bookmark) => urlKey(bookmark.url)))
      const result = { noteId: '', bookmarks: 0, duplicates: 0, skipped: 0 }
      const sections: { folders: string[]; ids: string[] }[] = []
      const walk = async (folders: string[], list: ImportNode<Favicon>[]) => {
        const section = { folders, ids: [] as string[] }
        sections.push(section)
        for (const node of list.filter((item) => !item.children)) {
          const url = webUrl(node.url ?? '')
          if (!url) {
            result.skipped++
            continue
          }
          if (known.has(urlKey(url))) {
            result.duplicates++
            continue
          }
          known.add(urlKey(url))
          const { id } = await this.bookmarks.create({ title: node.title, url })
          if (node.extra && node.extra.data.byteLength <= ICON_MAX_BYTES) {
            await this.writeBookmarkIcon(id, node.extra.data, node.extra.extension)
          }
          section.ids.push(id)
          result.bookmarks++
        }
        for (const node of list.filter((item) => item.children)) {
          await walk([...folders, node.title.trim() || 'Untitled folder'], node.children!)
        }
      }
      await walk([], tree)
      const inbox = await this.inboxRowOrNew(author)
      result.noteId = inbox.id
      // Announced once, by writing the cards (indexPage).
      const markdown = cardsMarkdown(sections)
      if (markdown) await this.appendInternal(inbox, markdown, author)
      return result
    })
  }

  /** Sets a bookmark's favicon (an image file: PNG, ICO, SVG…). */
  async setBookmarkIcon(id: string, fileName: string, data: Uint8Array): Promise<Bookmark> {
    const extension = fileName.split('.').pop()?.toLowerCase() ?? ''
    if (!Object.values(ICON_TYPES).includes(extension)) {
      throw new ValidationError('The icon must be an image (PNG, ICO, SVG, JPEG, GIF, WebP, AVIF)')
    }
    if (data.byteLength > ICON_MAX_BYTES)
      throw new ValidationError('The icon image must be under 5 MB')
    return this.lock.run(async () => {
      await this.bookmarks.get(id)
      await this.writeBookmarkIcon(id, data, extension)
      this.changed({ type: 'bookmarks' })
      return this.bookmarks.get(id)
    })
  }

  /** Sets an emoji as a bookmark's icon, or none (null: its favicon). */
  async setBookmarkEmoji(id: string, emoji: string | null): Promise<Bookmark> {
    const value = emoji?.trim() ?? ''
    if (emoji !== null && (!value || [...value].length > 8))
      throw new ValidationError('The icon must be an emoji')
    return this.lock.run(async () => {
      await this.bookmarks.get(id)
      await this.removeBookmarkIconFiles(id)
      await this.bookmarks.setEmoji(id, emoji === null ? null : value)
      this.changed({ type: 'bookmarks' })
      return this.bookmarks.get(id)
    })
  }

  /** The file of a bookmark's favicon. */
  async bookmarkIconFile(id: string): Promise<string> {
    return join(this.metaDir, 'icons', await this.bookmarks.iconFile(id))
  }

  /**
   * The bookmarks as a browser's bookmarks file (bookmark-export.ts): the pages are its folders,
   * each with its cards (in order) then its child pages; pages without any card in them are left
   * out. All of them, or a page (or folder) with what is under it. Favicons go in it, those over
   * 256 KB (none a browser keeps) left out.
   */
  async exportBookmarks(nodeId?: string): Promise<string> {
    const rows = (await this.allRows()).toSorted((a, b) => a.position - b.position)
    const root = nodeId ? rows.find((row) => row.id === nodeId) : undefined
    if (nodeId && !root) throw new NotFoundError('No such page')
    const shown = await this.db
      .selectDistinct({ id: bookmarkRefs.nodeId })
      .from(bookmarkRefs)
      .then((list) => list.map((row) => row.id))
    const contents = shown.length
      ? await this.db
          .select({ id: nodes.id, content: nodes.content })
          .from(nodes)
          .where(inArray(nodes.id, shown))
      : []
    const cards = new Map(contents.map((row) => [row.id, bookmarkIdsIn(row.content ?? '')]))
    const all = await this.bookmarks.getMany([...new Set([...cards.values()].flat())])

    const byDir = new Map<string, NodeMeta[]>()
    for (const row of rows) {
      const dir = dirnameOf(row.path)
      byDir.set(dir, [...(byDir.get(dir) ?? []), row])
    }
    const folderOf = (row: NodeMeta): ExportFolder | null => {
      const inside = row.kind === 'page' ? childrenDirOf(row.path) : row.path
      const folders = (byDir.get(inside) ?? []).flatMap((child) => folderOf(child) ?? [])
      const bookmarks = [...new Set(cards.get(row.id) ?? [])].flatMap((id) => all.get(id) ?? [])
      if (!folders.length && !bookmarks.length) return null
      const { createdAt, updatedAt } = row
      return { title: titleFromPath(row.path), createdAt, updatedAt, bookmarks, folders }
    }
    const top = root ? [root] : (byDir.get('') ?? [])
    const folders = top.flatMap((row) => folderOf(row) ?? [])

    const files = await this.bookmarks.iconFiles()
    // By extension (an ICO as `image/x-icon`, what browsers write); a PNG by its bytes, as sites
    // often serve one as favicon.ico, and Chrome only shows PNG favicons it imports.
    const types: Record<string, string> = {
      ...Object.fromEntries(Object.entries(ICON_TYPES).map(([type, ext]) => [ext, type])),
      ico: 'image/x-icon',
    }
    const icons = new Map<string, string>()
    for (const id of all.keys()) {
      const file = files.get(id)
      if (!file) continue
      const data = await readFile(join(this.metaDir, 'icons', file)).catch(() => null)
      if (!data || data.byteLength > EXPORT_ICON_MAX_BYTES) continue
      const png = data.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47]))
      const type = png ? 'image/png' : types[file.split('.').pop() ?? '']
      if (type) icons.set(id, `data:${type};base64,${data.toString('base64')}`)
    }
    return bookmarksHtml(folders, icons)
  }

  /**
   * Bookmarks had folders of their own until migration 0007, which kept their tree in
   * `bookmark_tree_legacy`. Once, at start-up: each folder becomes a page folder where it was
   * (a page or folder of that name there is used instead), with its icon, and the bookmarks it
   * held that no note shows go into a new `Bookmarks` page inside it, in their order; those at
   * the top (in no folder) go into the inbox note, still to sort. Then the table goes. Null when
   * there was nothing to convert.
   */
  async convertLegacyBookmarks(): Promise<{
    folders: number
    pages: number
    unsorted: number
  } | null> {
    const table = this.sqlite
      .prepare("select 1 from sqlite_master where type = 'table' and name = 'bookmark_tree_legacy'")
      .get()
    if (!table) return null
    return this.lock.run(async () => {
      const rows = this.sqlite
        .prepare(
          'select id, kind, parent_id as parentId, title, icon from bookmark_tree_legacy order by position',
        )
        .all() as unknown as LegacyBookmarkRow[]
      const shown = new Set(
        (await this.db.selectDistinct({ id: bookmarkRefs.bookmarkId }).from(bookmarkRefs)).map(
          (row) => row.id,
        ),
      )
      const existing = new Set((await this.bookmarks.list()).map((bookmark) => bookmark.id))
      const author = 'tandem'
      const result = { folders: 0, pages: 0, unsorted: 0 }
      const walk = async (parentId: string | null, nodeId: string | null) => {
        const children = rows.filter((row) => row.parentId === parentId)
        const ids = children
          .filter((row) => row.kind === 'bookmark' && existing.has(row.id) && !shown.has(row.id))
          .map((row) => row.id)
        if (ids.length) {
          const markdown = `${ids.map(bookmarkBlock).join('\n\n')}\n`
          if (nodeId) {
            const dir = await this.dirOfParent(nodeId)
            const name = uniqueName('Bookmarks', '', await this.takenNames(dir))
            await this.insertPage(dir, name, markdown, author)
            result.pages++
          } else {
            await this.appendInternal(await this.inboxRowOrNew(author), markdown, author)
            result.unsorted = ids.length
          }
        }
        for (const folder of children.filter((row) => row.kind === 'folder')) {
          const node = await this.legacyFolderNode(folder, nodeId)
          result.folders++
          await walk(folder.id, node.id)
        }
      }
      await walk(null, null)
      this.sqlite.exec('drop table bookmark_tree_legacy')
      this.changed({ type: 'tree' })
      return result
    })
  }

  // --- Agenda (agenda.ts) ------------------------------------------------------------------

  /** The events of the days from `from` to `to` (Tandem's and feeds'), by day and time. */
  async agendaItems(from: string, to: string = from): Promise<AgendaItem[]> {
    return this.agenda.items(from, to)
  }

  async listEvents(): Promise<AgendaEvent[]> {
    return this.agenda.events()
  }

  async getEvent(id: string): Promise<AgendaEvent> {
    return this.agenda.get(id)
  }

  async createEvent(input: EventInput): Promise<AgendaEvent> {
    return this.lock.run(async () => this.agendaChanged(await this.agenda.create(input)))
  }

  /** Changes an event: one day of a repeating one, or all of them from today on (agenda.ts). */
  async updateEvent(
    id: string,
    patch: EventPatch,
    where: EventScope = {},
  ): Promise<{ event: AgendaEvent; undo: AgendaUndo }> {
    return this.lock.run(async () => this.agendaChanged(await this.agenda.update(id, patch, where)))
  }

  /** Deletes an event, or one day of it, or its days from today on; returns how to undo it. */
  async deleteEvent(id: string, where: EventScope = {}): Promise<AgendaUndo> {
    return this.lock.run(async () => this.agendaChanged(await this.agenda.remove(id, where)))
  }

  /** Undoes a change or a deletion of events. */
  async restoreEvents(undo: AgendaUndo): Promise<void> {
    return this.lock.run(async () => this.agendaChanged(await this.agenda.restore(undo)))
  }

  /** Checks or unchecks a day of an event (`ref`: `checkRef`, a feed's too). */
  async checkEvent(ref: string, date: string, checked: boolean): Promise<void> {
    return this.lock.run(async () =>
      this.agendaChanged(await this.agenda.setChecked(ref, date, checked)),
    )
  }

  async listFeeds(): Promise<AgendaFeed[]> {
    return this.agenda.feeds()
  }

  /** A new calendar feed, read at once (a feed that can't be read is kept, with why). */
  async createFeed(input: { name: string; url: string; color?: ChoiceColor }): Promise<AgendaFeed> {
    const feed = await this.lock.run(async () =>
      this.agendaChanged(await this.agenda.createFeed(input)),
    )
    return this.refreshFeed(feed.id)
  }

  async updateFeed(
    id: string,
    patch: { name?: string; url?: string; color?: ChoiceColor },
  ): Promise<AgendaFeed> {
    const before = await this.agenda.feed(id)
    const feed = await this.lock.run(async () =>
      this.agendaChanged(await this.agenda.updateFeed(id, patch)),
    )
    return feed.url === before.url ? feed : this.refreshFeed(id)
  }

  async deleteFeed(id: string): Promise<void> {
    return this.lock.run(async () => this.agendaChanged(await this.agenda.deleteFeed(id)))
  }

  /** Reads a feed again (outside the lock: it can take seconds); its events change when it did. */
  async refreshFeed(id: string): Promise<AgendaFeed> {
    const { url } = await this.agenda.feed(id)
    const read = this.fetcher
      ? await readFeed(this.fetcher, url).then(
          (content) => ({ content }),
          (error: unknown) => ({ error }),
        )
      : { error: new ValidationError('Calendar feeds can’t be read here') }
    return this.lock.run(async () => {
      if (await this.agenda.saveFeedRead(id, url, read)) this.changed({ type: 'agenda' })
      return this.agenda.feed(id)
    })
  }

  /** Reads every feed again (the server does now and then). */
  async refreshFeeds(): Promise<void> {
    for (const feed of await this.agenda.feeds()) await this.refreshFeed(feed.id).catch(() => {})
  }

  private agendaChanged<T>(value: T): T {
    this.changed({ type: 'agenda' })
    return value
  }

  /** The inbox note (`bookmarkInbox`), when it is still a page (not deleted). */
  private async inboxRow(): Promise<NodeRow | null> {
    const { bookmarkInbox } = await this.getSettings()
    if (!bookmarkInbox) return null
    const row = await this.db.select().from(nodes).where(eq(nodes.id, bookmarkInbox)).get()
    return row?.kind === 'page' ? this.freshPage(row.id) : null
  }

  /** The inbox note ("Unsorted"), made at the top level (and remembered) when there is none. */
  private async inboxRowOrNew(author: string): Promise<NodeRow> {
    const found = await this.inboxRow()
    if (found) return found
    const name = uniqueName(BOOKMARK_INBOX_TITLE, '', await this.takenNames(''))
    const row = await this.insertPage('', name, '', author)
    const value = JSON.stringify(row.id)
    await this.db
      .insert(settings)
      .values({ key: 'bookmarkInbox', value })
      .onConflictDoUpdate({ target: settings.key, set: { value } })
    this.changed({ type: 'tree' })
    this.changed({ type: 'settings' })
    return row
  }

  /**
   * Puts a bookmark's card where asked (see `BookmarkPlace`), unless that note shows it; true
   * when it did.
   */
  private async placeCard(id: string, place: BookmarkPlace, author: string): Promise<boolean> {
    if (!place.inbox && !place.noteId) return false
    const row = place.inbox
      ? await this.inboxRowOrNew(author)
      : await this.writablePage(place.noteId!, author)
    const content = row.content ?? ''
    if (bookmarkIdsIn(content).includes(id)) return false
    await this.appendInternal(row, bookmarkBlock(id), author)
    return true
  }

  /** A bookmark folder of before migration 0007 as a page folder under `parentId` (see above). */
  private async legacyFolderNode(folder: LegacyBookmarkRow, parentId: string | null) {
    const dir = await this.dirOfParent(parentId)
    const name = sanitizeTitle(folder.title) || 'Untitled folder'
    let row =
      (await this.rowByPath(joinPath(dir, name))) ??
      (await this.rowByPath(joinPath(dir, `${name}.md`)))
    if (!row) {
      const path = joinPath(dir, name)
      await mkdir(this.abs(path), { recursive: true })
      row = await this.insertFolder(path, this.now())
    }
    const icon = folder.icon
    const old = icon?.startsWith('image:') ? join(this.metaDir, 'icons', icon.slice(6)) : null
    if (icon && !row.icon) {
      let value: string | null = icon.startsWith('emoji:') ? icon : null
      if (old && existsSync(old)) {
        const file = `${row.id}-${this.now()}.${old.split('.').pop()}`
        await atomicWrite(join(this.metaDir, 'icons', file), await readFile(old))
        value = `image:${file}`
      }
      if (value) {
        await this.db.update(nodes).set({ icon: value }).where(eq(nodes.id, row.id))
        row = { ...row, icon: value }
      }
    }
    if (old) await rm(old, { force: true })
    return row
  }

  /** Appends Markdown at the end of a page, as a new block (under the lock). */
  private async appendInternal(row: NodeRow, text: string, author: string): Promise<NodeRow> {
    const current = row.content ?? ''
    const separator =
      current === '' ? '' : current.endsWith('\n\n') ? '' : current.endsWith('\n') ? '\n' : '\n\n'
    return this.saveInternal(row, `${current}${separator}${text.replace(/\n*$/, '\n')}`, author, {
      write: true,
    })
  }

  private async writeBookmarkIcon(id: string, data: Uint8Array, extension: string) {
    await this.removeBookmarkIconFiles(id)
    const file = `${BOOKMARK_ICON_PREFIX}${id}-${this.now()}.${extension}`
    await atomicWrite(join(this.metaDir, 'icons', file), data)
    await this.bookmarks.setIcon(id, file)
  }

  private async removeBookmarkIconFiles(id: string) {
    await this.removeIconFiles(`${BOOKMARK_ICON_PREFIX}${id}`)
  }

  /** The pages showing any of these bookmarks, by title. */
  private async refsTo(ids: string[]): Promise<BookmarkRef[]> {
    if (!ids.length) return []
    const rows = await this.db
      .selectDistinct({ id: nodes.id, path: nodes.path })
      .from(bookmarkRefs)
      .innerJoin(nodes, eq(nodes.id, bookmarkRefs.nodeId))
      .where(inArray(bookmarkRefs.bookmarkId, ids))
    return rows
      .map((row) => ({ id: row.id, title: titleFromPath(row.path), path: row.path }))
      .toSorted((a, b) => a.title.localeCompare(b.title))
  }

  private databaseChanged(database: DatabaseData): DatabaseData {
    this.changed({ type: 'database', id: database.id })
    return database
  }

  async setTags(id: string, list: string[]): Promise<string[]> {
    return this.lock.run(async () => {
      await this.requireRow(id)
      await this.writeTags(id, list)
      this.changed({ type: 'tree' })
      return this.tagsOf(id)
    })
  }

  async restoreVersion(id: string, versionId: string, author: string): Promise<{ hash: string }> {
    const { content, version } = await this.readVersion(versionId)
    if (version.noteId !== id) throw new ValidationError('This version belongs to another note')
    return this.lock.run(async () => {
      const row = await this.writablePage(id, author)
      // The current state goes into history first, so restoring can be undone.
      if (row.pendingSnapshot) await this.snapshot(row)
      const next = await this.saveInternal(await this.requirePage(id), content, author, {
        write: true,
      })
      return { hash: next.hash! }
    })
  }

  async addAttachment(id: string, fileName: string, data: Uint8Array): Promise<Attachment> {
    return this.lock.run(async () => {
      // A folder keeps the file itself, as in Finder (it stays a folder: no empty note made).
      const found = await this.requireRow(id)
      const row = found.kind === 'folder' ? found : await this.freshPage(id)
      const dir = filesDirOf(row)
      await mkdir(this.abs(dir), { recursive: true })
      const dot = fileName.lastIndexOf('.')
      const base = sanitizeTitle(dot > 0 ? fileName.slice(0, dot) : fileName)
      const extension =
        dot > 0
          ? `.${fileName
              .slice(dot + 1)
              .replace(/[^a-zA-Z0-9]/g, '')
              .toLowerCase()}`
          : ''
      if (row.kind === 'folder') checkFolderFileName(`${base}${extension}`)
      const existing = new Set((await readdir(this.abs(dir))).map((n) => n.toLowerCase()))
      const name = uniqueName(base, extension === '.' ? '' : extension, existing)
      await atomicWrite(this.abs(joinPath(dir, name)), data)
      if (row.kind === 'page') await this.indexPage(row)
      else this.attachmentsChanged(row, EXTERNAL)
      this.dirty = true
      const info = await stat(this.abs(joinPath(dir, name)))
      return toAttachment(row, name, info.size, info.mtimeMs)
    })
  }

  /**
   * Deletes one of a note's attachments for good (not to the trash): asked for when its last
   * link left the note. Only a file of the note's own `.assets/` folder, never a hidden one.
   */
  async deleteAttachment(id: string, name: string, author: string): Promise<{ deleted: string }> {
    return this.lock.run(async () => {
      const row = await this.requireRow(id)
      checkAttachmentName(name, row)
      const dir = filesDirOf(row)
      const path = joinPath(dir, name)
      const info = await stat(this.abs(path)).catch(() => null)
      if (!info?.isFile()) throw new NotFoundError(`No attachment ${name} in ${row.path}`)
      await rm(this.abs(path))
      if (row.kind === 'page') {
        // An emptied `.assets/` goes too: a note without attachments has none.
        if (!(await readdir(this.abs(dir))).length) await rm(this.abs(dir), { recursive: true })
        await this.indexPage(row)
      }
      this.attachmentsChanged(row, author)
      return { deleted: path }
    })
  }

  /**
   * Renames one of a note's attachments (in its `.assets/` folder). Only the file: the note's
   * links follow in the app, which writes the note (an open editor would otherwise save over
   * them). Refused when the name is taken.
   */
  async renameAttachment(
    id: string,
    name: string,
    newName: string,
    author: string,
  ): Promise<Attachment> {
    return this.lock.run(async () => {
      const row = await this.requireRow(id)
      checkAttachmentName(name, row)
      const next = sanitizeFileName(newName)
      if (row.kind === 'folder') checkFolderFileName(next)
      const dir = filesDirOf(row)
      const info = await stat(this.abs(joinPath(dir, name))).catch(() => null)
      if (!info?.isFile()) throw new NotFoundError(`No attachment ${name} in ${row.path}`)
      if (next !== name) {
        const caseOnly = next.toLowerCase() === name.toLowerCase()
        const taken = new Set((await readdir(this.abs(dir))).map((n) => n.toLowerCase()))
        if (!caseOnly && taken.has(next.toLowerCase()))
          throw new ConflictError(
            `"${next}" already exists in this ${row.kind === 'page' ? 'note' : 'folder'}`,
          )
        const temporary = `.${nanoid(6)}.tandem-tmp`
        // Case-insensitive file systems (macOS) need two steps for a case-only rename.
        await rename(this.abs(joinPath(dir, name)), this.abs(joinPath(dir, temporary)))
        await rename(this.abs(joinPath(dir, temporary)), this.abs(joinPath(dir, next)))
      }
      if (row.kind === 'page') await this.indexPage(row)
      this.attachmentsChanged(row, author)
      const after = await stat(this.abs(joinPath(dir, next)))
      return toAttachment(row, next, after.size, after.mtimeMs)
    })
  }

  /**
   * Copies (or moves, `move`) attachments of note `fromId` to note `toId`'s, under names free
   * there (a copy in its own note is "<name> copy"). A moved file leaves its note, with its links
   * and images (as `author`). Linking the new ones is the caller's (the app adds them where it
   * pastes them). Returns them, in the order given.
   */
  async transferAttachments(
    toId: string,
    input: { fromId: string; names: string[]; move?: boolean },
    author: string,
  ): Promise<Attachment[]> {
    return this.lock.run(async () => {
      const from = await this.requireRow(input.fromId)
      for (const name of input.names) checkAttachmentName(name, from)
      if (input.move && toId === input.fromId) {
        const all = await this.listAttachments(from)
        return input.names.flatMap((name) => all.filter((a) => a.name === name))
      }
      const fromDir = filesDirOf(from)
      // A folder keeps them itself, as in Finder (it stays a folder).
      const found = await this.requireRow(toId)
      const to = found.kind === 'folder' ? found : await this.freshPage(toId)
      if (to.kind === 'folder') for (const name of input.names) checkFolderFileName(name)
      const toDir = filesDirOf(to)
      await mkdir(this.abs(toDir), { recursive: true })
      const result: Attachment[] = []
      const moved: Attachment[] = []
      for (const name of input.names) {
        const source = joinPath(fromDir, name)
        const info = await stat(this.abs(source)).catch(() => null)
        if (!info?.isFile()) throw new NotFoundError(`No attachment ${name} in ${from.path}`)
        const dot = name.lastIndexOf('.')
        const base = dot > 0 ? name.slice(0, dot) : name
        const extension = dot > 0 ? name.slice(dot) : ''
        const taken = new Set((await readdir(this.abs(toDir))).map((n) => n.toLowerCase()))
        const next = uniqueName(to.id === from.id ? copyName(base) : base, extension, taken)
        const target = this.abs(joinPath(toDir, next))
        if (input.move) {
          await rename(this.abs(source), target)
          moved.push(toAttachment(from, name, info.size, info.mtimeMs))
        } else await copyFile(this.abs(source), target)
        const after = await stat(target)
        result.push(toAttachment(to, next, after.size, after.mtimeMs))
      }
      if (to.kind === 'page') await this.indexPage(await this.requireRow(to.id))
      this.attachmentsChanged(await this.requireRow(to.id), author)
      // Out of a folder: nothing links to them there.
      if (moved.length && from.kind === 'folder') this.attachmentsChanged(from, author)
      else if (moved.length) {
        if (!(await readdir(this.abs(fromDir))).length)
          await rm(this.abs(fromDir), { recursive: true })
        const page = await this.freshPage(from.id)
        let content = page.content ?? ''
        for (const file of moved) content = removeAttachmentLinks(content, file.markdownPath)
        content = content.replace(/\n{3,}/g, '\n\n').replace(/\s+$/, content.trim() ? '\n' : '')
        if (content !== page.content) await this.saveOrFold(page, content, author)
        else {
          await this.indexPage(page)
          this.attachmentsChanged(page, author)
        }
      }
      return result
    })
  }

  /**
   * A note's attachments changed, not its text: its hash is the same (an editor reads nothing
   * again), and its side panel's Files follows.
   */
  private attachmentsChanged(row: NodeRow, author: string): void {
    // A folder's files show in the tree (its icon).
    if (row.kind === 'folder') this.changed({ type: 'tree' })
    this.changed({
      type: 'note',
      id: row.id,
      hash: row.hash ?? hashContent(row.content ?? ''),
      author,
    })
  }

  async updateSettings(patch: Partial<Settings>): Promise<Settings> {
    return this.lock.run(async () => {
      for (const [key, value] of Object.entries(patch)) {
        if (value === undefined) continue
        await this.db
          .insert(settings)
          .values({ key, value: JSON.stringify(value) })
          .onConflictDoUpdate({ target: settings.key, set: { value: JSON.stringify(value) } })
      }
      this.changed({ type: 'settings' })
      return this.getSettings()
    })
  }

  /** Sets an emoji as the icon of a page or folder. */
  async setIconEmoji(id: string, emoji: string): Promise<TreeNode> {
    const value = emoji.trim()
    if (!value || [...value].length > 8) throw new ValidationError('The icon must be an emoji')
    return this.lock.run(async () => {
      const row = await this.requireRow(id)
      await this.removeIconFiles(id)
      await this.db
        .update(nodes)
        .set({ icon: `emoji:${value}` })
        .where(eq(nodes.id, id))
      this.changed({ type: 'tree' })
      return this.nodeOf({ ...row, icon: `emoji:${value}` })
    })
  }

  /** Sets an image as the icon of a page or folder (stored in `.tandem/icons/`). */
  async setIconImage(id: string, fileName: string, data: Uint8Array): Promise<TreeNode> {
    const extension = fileName.split('.').pop()?.toLowerCase() ?? ''
    if (!ICON_EXTENSIONS.has(extension)) {
      throw new ValidationError('The icon must be an image (PNG, JPEG, GIF, WebP, SVG or AVIF)')
    }
    if (data.byteLength > ICON_MAX_BYTES)
      throw new ValidationError('The icon image must be under 5 MB')
    return this.lock.run(async () => {
      const row = await this.requireRow(id)
      await this.removeIconFiles(id)
      const file = `${id}-${this.now()}.${extension}`
      await atomicWrite(join(this.metaDir, 'icons', file), data)
      await this.db
        .update(nodes)
        .set({ icon: `image:${file}` })
        .where(eq(nodes.id, id))
      this.changed({ type: 'tree' })
      return this.nodeOf({ ...row, icon: `image:${file}` })
    })
  }

  /** Back to the default icon. */
  async clearIcon(id: string): Promise<TreeNode> {
    return this.lock.run(async () => {
      const row = await this.requireRow(id)
      await this.removeIconFiles(id)
      await this.db.update(nodes).set({ icon: null }).where(eq(nodes.id, id))
      this.changed({ type: 'tree' })
      return this.nodeOf({ ...row, icon: null })
    })
  }

  /** The file of an image icon. */
  async iconFile(id: string): Promise<string> {
    const row = await this.requireRow(id)
    if (!row.icon?.startsWith('image:')) throw new NotFoundError('No image icon')
    return join(this.metaDir, 'icons', row.icon.slice(6))
  }

  // --- Background work -----------------------------------------------------------------------

  /**
   * Brings the database in line with the files: new, moved, edited and deleted pages and folders.
   * `changedPaths` (from the watcher) only matters for attachments, which a full scan ignores.
   */
  async reconcile(changedPaths: string[] = []): Promise<void> {
    return this.lock.run(async () => {
      await this.reconcileInternal()
      const folders = new Set<string>()
      for (const path of changedPaths) {
        const index = path.indexOf('.assets')
        if (index === -1) {
          // A folder's file, added, changed or removed (in Finder): its page and the tree show it.
          const name = path.split('/').pop() ?? ''
          if (isFolderFileName(name)) folders.add(dirnameOf(path))
          continue
        }
        const row = await this.db
          .select()
          .from(nodes)
          .where(eq(nodes.path, `${path.slice(0, index)}.md`))
          .get()
        if (row) await this.indexPage(row as NodeRow)
      }
      for (const dir of folders) {
        const row = dir ? await this.rowByPath(dir) : undefined
        if (row?.kind === 'folder') this.attachmentsChanged(row as NodeRow, EXTERNAL)
      }
    })
  }

  /** Reindexes every page (at startup: the index may predate a restored backup). */
  async reindexAll(): Promise<void> {
    return this.lock.run(async () => {
      this.search.clear()
      const pages = (await this.allRows()).filter((row) => row.kind === 'page')
      // One content at a time: never every note in memory at once.
      for (const page of pages) await this.indexPage(await this.requireRow(page.id))
    })
  }

  /** Snapshots pages whose editing session ended (no save for `sessionIdleMs`). */
  async flushIdleSessions(): Promise<number> {
    return this.lock.run(async () => {
      const limit = this.now() - this.sessionIdleMs
      const pending = (await this.db
        .select()
        .from(nodes)
        .where(eq(nodes.pendingSnapshot, true))) as NodeRow[]
      let count = 0
      for (const row of pending) {
        if ((row.lastSaveAt ?? 0) <= limit) {
          await this.snapshot(row)
          count++
        }
      }
      return count
    })
  }

  /**
   * Thins out old versions: all are kept for 7 days, then the latest of each day for 90 days,
   * then the latest of each week.
   */
  async thinHistory(): Promise<number> {
    return this.lock.run(async () => {
      const now = this.now()
      const rows = await this.db
        .select()
        .from(versions)
        .orderBy(asc(versions.nodeId), desc(versions.createdAt))
      const kept = new Set<string>()
      const removed: typeof rows = []
      for (const row of rows) {
        const age = now - row.createdAt
        if (age < 7 * DAY) continue
        const bucket =
          age < 90 * DAY ? Math.floor(row.createdAt / DAY) : Math.floor(row.createdAt / (7 * DAY))
        const key = `${row.nodeId}:${age < 90 * DAY ? 'd' : 'w'}:${bucket}`
        if (kept.has(key)) removed.push(row)
        else kept.add(key)
      }
      for (const row of removed) {
        await rm(join(this.metaDir, 'history', row.file), { force: true })
        await this.db.delete(versions).where(eq(versions.id, row.id))
      }
      if (removed.length) this.dirty = true
      return removed.length
    })
  }

  // --- Internals -----------------------------------------------------------------------------

  private abs(path: string): string {
    return join(this.dataDir, path)
  }

  private changed(event: ServerEvent): void {
    this.dirty = true
    this.events.emit('event', event)
  }

  /** Every node, without contents (see NodeMeta): full rows are loaded one at a time. */
  private async allRows(): Promise<NodeMeta[]> {
    return (await this.db.select(metaColumns).from(nodes)) as NodeMeta[]
  }

  private async requireRow(id: string): Promise<NodeRow> {
    const row = await this.db.select().from(nodes).where(eq(nodes.id, id)).get()
    if (!row) throw new NotFoundError('Note not found')
    return row as NodeRow
  }

  private async requirePage(id: string): Promise<NodeRow> {
    const row = await this.requireRow(id)
    if (row.kind !== 'page') throw new ValidationError('This is a folder, not a note')
    return row
  }

  /** The page row, after taking any external edit of its file into account. */
  private async freshPage(id: string): Promise<NodeRow> {
    const row = await this.requirePage(id)
    const onDisk = await readFile(this.abs(row.path), 'utf8')
    if (hashContent(onDisk) === row.hash) return row
    return this.saveInternal(row, onDisk, EXTERNAL, { write: false })
  }

  /** A page to write to: a folder becomes one first (its `.md`, empty). */
  private async writablePage(id: string, author: string): Promise<NodeRow> {
    const row = await this.requireRow(id)
    return row.kind === 'folder' ? this.folderToPage(row, author) : this.freshPage(id)
  }

  /**
   * Pages with no text holding files (made by dropping files on a folder before folders held
   * them, or emptied since): folders of files, as Finder shows them. At start-up; how many.
   */
  async foldFilesPages(): Promise<number> {
    return this.lock.run(async () => {
      let count = 0
      for (const meta of await this.allRows()) {
        if (meta.kind !== 'page' || !meta.empty) continue
        if (await this.foldFilesPage(await this.requireRow(meta.id))) count++
      }
      return count
    })
  }

  /**
   * A page with no text (on disk too) holding files: made a folder (its `.md` deleted, its files
   * the folder's, the same node: id, icon, tags, history), as `pageToFolder` does. Not a day's
   * note (the calendar's). Null when it isn't one.
   */
  private async foldFilesPage(row: NodeRow): Promise<NodeRow | null> {
    if (row.kind !== 'page' || calendarDateOf(row.path)) return null
    const content = await readFile(this.abs(row.path), 'utf8').catch(() => null)
    if (content === null || !isBlank(content) || !isBlank(row.content ?? '')) return null
    const files = await this.listAttachments(row)
    if (!files.some((file) => isFolderFileName(file.name))) return null
    return this.pageToFolder(row, EXTERNAL)
  }

  /** Whether a page or folder has nodes under it. */
  private async hasChildren(row: NodeMeta): Promise<boolean> {
    const prefix = `${row.kind === 'page' ? childrenDirOf(row.path) : row.path}/`
    const child = await this.db
      .select({ id: nodes.id })
      .from(nodes)
      .where(sql`substr(${nodes.path}, 1, ${prefix.length}) = ${prefix}`)
      .get()
    return !!child
  }

  /** Saves a page, or makes it a folder again when it is left blank with child pages. */
  private async saveOrFold(row: NodeRow, content: string, author: string): Promise<NodeRow> {
    if (isBlank(content) && (await this.hasChildren(row))) return this.pageToFolder(row, author)
    return this.saveInternal(row, content, author, { write: true })
  }

  /**
   * Typing in a folder: its `.md` is created (empty), same node (id, icon, place, history). Its
   * files become the note's attachments (a note's files are in its `.assets/`).
   */
  private async folderToPage(
    row: NodeRow,
    author: string,
    moved: [string, string][] = [],
  ): Promise<NodeRow> {
    const path = `${row.path}.md`
    await atomicWrite(this.abs(path), '')
    moved.push(...(await this.moveFiles(row.path, assetsDirOf(path), isFolderFileName)))
    const info = await statFile(this.abs(path))
    const now = this.now()
    await this.db
      .update(nodes)
      .set({
        kind: 'page',
        path,
        content: '',
        hash: hashContent(''),
        mtime: info?.mtime ?? null,
        size: info?.size ?? null,
        blame: JSON.stringify(initialBlame('', author, now)),
        pendingSnapshot: false,
        updatedAt: now,
        lastAuthor: author,
        lastSaveAt: now,
      })
      .where(eq(nodes.id, row.id))
    this.changed({ type: 'tree' })
    return this.requireRow(row.id)
  }

  /**
   * A page with child pages left blank: a folder again (its `.md` deleted), same node. The text
   * it had is kept in its history.
   */
  private async pageToFolder(row: NodeRow, author: string): Promise<NodeRow> {
    if (row.pendingSnapshot) await this.snapshot(row)
    await rm(this.abs(row.path), { force: true })
    // Its attachments become the folder's files (a Markdown one, which would be a page, stays).
    const assets = assetsDirOf(row.path)
    await this.moveFiles(assets, childrenDirOf(row.path), isFolderFileName)
    await removeIfEmpty(this.abs(assets))
    const now = this.now()
    await this.db
      .update(nodes)
      .set({
        kind: 'folder',
        path: childrenDirOf(row.path),
        content: null,
        hash: null,
        mtime: null,
        size: null,
        blame: null,
        pendingSnapshot: false,
        updatedAt: now,
        lastAuthor: author,
        lastSaveAt: now,
      })
      .where(eq(nodes.id, row.id))
    this.search.remove(row.id)
    await this.db.delete(links).where(eq(links.sourceId, row.id))
    await this.db.delete(bookmarkRefs).where(eq(bookmarkRefs.nodeId, row.id))
    this.changed({ type: 'tree' })
    this.changed({ type: 'note', id: row.id, hash: hashContent(''), author })
    return this.requireRow(row.id)
  }

  private async nodeOf(row: NodeRow): Promise<TreeNode> {
    return toTreeNode(row, ownersByDir(await this.allRows()))
  }

  private async tagsOf(id: string): Promise<string[]> {
    const rows = await this.db
      .select({ tag: tags.tag })
      .from(tags)
      .where(eq(tags.nodeId, id))
      .orderBy(asc(tags.tag))
    return rows.map((row) => row.tag)
  }

  private async writeTags(id: string, list: string[]): Promise<void> {
    const clean = [
      ...new Set(
        list.map((tag) => tag.trim().replace(/^#/, '').replace(/\s+/g, '-')).filter(Boolean),
      ),
    ]
    await this.db.delete(tags).where(eq(tags.nodeId, id))
    if (clean.length) await this.db.insert(tags).values(clean.map((tag) => ({ nodeId: id, tag })))
    this.dirty = true
  }

  /** The folder (relative path) where children of `parentId` live. */
  private async dirOfParent(parentId: string | null): Promise<string> {
    if (!parentId) return ''
    const parent = await this.requireRow(parentId)
    return parent.kind === 'page' ? childrenDirOf(parent.path) : parent.path
  }

  /** Names used in `dir`, lowercase, without `.md` / `.assets`: a page and a folder can't share one. */
  private async takenNames(dir: string): Promise<Set<string>> {
    const names = new Set<string>()
    try {
      for (const name of await readdir(this.abs(dir))) {
        if (isIgnoredName(name)) continue
        names.add(name.replace(/\.(md|assets)$/i, '').toLowerCase())
      }
    } catch {
      // The folder doesn't exist yet.
    }
    return names
  }

  /** The lowest position among `dir`'s direct children but `except` (0 when it has none). */
  private async firstPosition(dir: string, except: string): Promise<number> {
    const prefix = dir ? `${dir}/` : ''
    const row = await this.db
      .select({ min: sql<number | null>`min(${nodes.position})` })
      .from(nodes)
      .where(
        sql`substr(${nodes.path}, 1, ${prefix.length}) = ${prefix}
          AND instr(substr(${nodes.path}, ${prefix.length + 1}), '/') = 0
          AND ${nodes.id} != ${except}`,
      )
      .get()
    return row?.min ?? 0
  }

  private async nextPosition(dir: string): Promise<number> {
    // Direct children of `dir` only (not deeper), in SQL: imports call this once per page.
    const prefix = dir ? `${dir}/` : ''
    const row = await this.db
      .select({ max: sql<number | null>`max(${nodes.position})` })
      .from(nodes)
      .where(
        sql`substr(${nodes.path}, 1, ${prefix.length}) = ${prefix}
          AND instr(substr(${nodes.path}, ${prefix.length + 1}), '/') = 0`,
      )
      .get()
    const max = row?.max ?? null
    return max === null ? 0 : max + 1
  }

  /** Writes a new page `<dir>/<name>.md` and its row (the name must be free). */
  private async insertPage(
    dir: string,
    name: string,
    content: string,
    author: string,
  ): Promise<NodeRow> {
    const path = joinPath(dir, `${name}.md`)
    const now = this.now()
    await atomicWrite(this.abs(path), content)
    const info = await statFile(this.abs(path))
    const row: NodeRow = {
      id: nanoid(12),
      kind: 'page',
      path,
      position: await this.nextPosition(dir),
      createdAt: now,
      updatedAt: now,
      content,
      hash: hashContent(content),
      mtime: info?.mtime ?? null,
      size: info?.size ?? null,
      lastAuthor: author,
      lastSaveAt: now,
      pendingSnapshot: content !== '',
      blame: JSON.stringify(initialBlame(content, author, now)),
      icon: null,
    }
    await this.db.insert(nodes).values(row)
    await this.indexPage(row)
    return row
  }

  /** The row at a path, whatever its case (the disk of a Mac ignores it). */
  private async rowByPath(path: string): Promise<NodeRow | undefined> {
    return (await this.db
      .select()
      .from(nodes)
      .where(sql`lower(${nodes.path}) = ${path.toLowerCase()}`)
      .get()) as NodeRow | undefined
  }

  private async insertFolder(path: string, now: number, id = nanoid(12)): Promise<NodeRow> {
    const row: NodeRow = {
      id,
      kind: 'folder',
      path,
      position: await this.nextPosition(dirnameOf(path)),
      createdAt: now,
      updatedAt: now,
      content: null,
      hash: null,
      mtime: null,
      size: null,
      lastAuthor: null,
      lastSaveAt: null,
      pendingSnapshot: false,
      blame: null,
      icon: null,
    }
    await this.db.insert(nodes).values(row)
    return row
  }

  /** The node and everything below it (child pages, folders). */
  private async subtreeOf(row: NodeMeta): Promise<NodeMeta[]> {
    const base = row.kind === 'page' ? childrenDirOf(row.path) : row.path
    return (await this.allRows()).filter((r) => r.id === row.id || r.path.startsWith(`${base}/`))
  }

  /**
   * Records a save: history session, authorship, file, index. Snapshots the previous content
   * first when it ends a session (another author, or idle for too long).
   */
  private async saveInternal(
    row: NodeRow,
    content: string,
    author: string,
    options: SaveOptions,
  ): Promise<NodeRow> {
    const now = this.now()
    if (
      row.pendingSnapshot &&
      (row.lastAuthor !== author || now - (row.lastSaveAt ?? 0) >= this.sessionIdleMs)
    ) {
      await this.snapshot(row)
    }
    const blame = updateBlame(row.content ?? '', parseBlame(row.blame), content, author, now)
    if (options.write) await atomicWrite(this.abs(row.path), content)
    const info = await statFile(this.abs(row.path))
    const next: NodeRow = {
      ...row,
      content,
      hash: hashContent(content),
      mtime: info?.mtime ?? null,
      size: info?.size ?? null,
      updatedAt: now,
      lastAuthor: author,
      lastSaveAt: now,
      pendingSnapshot: true,
      blame: JSON.stringify(blame),
    }
    await this.db
      .update(nodes)
      .set({
        content: next.content,
        hash: next.hash,
        mtime: next.mtime,
        size: next.size,
        updatedAt: now,
        lastAuthor: author,
        lastSaveAt: now,
        pendingSnapshot: true,
        blame: next.blame,
      })
      .where(eq(nodes.id, row.id))
    await this.indexPage(next)
    this.changed({ type: 'note', id: row.id, hash: next.hash!, author })
    // Blank or not shows in the tree (a blank page with child pages looks like a folder).
    if (isBlank(row.content ?? '') !== isBlank(content)) this.changed({ type: 'tree' })
    return next
  }

  /** Writes the page's current content (as last saved) as a history version. */
  private async snapshot(row: NodeRow): Promise<void> {
    const content = row.content ?? ''
    const hash = hashContent(content)
    const latest = await this.db
      .select({ hash: versions.hash })
      .from(versions)
      .where(eq(versions.nodeId, row.id))
      .orderBy(desc(versions.createdAt))
      .get()
    if (content !== '' && latest?.hash !== hash) {
      const createdAt = row.lastSaveAt ?? this.now()
      const id = nanoid(12)
      const stamp = new Date(createdAt)
        .toISOString()
        .replace(/[-:]/g, '')
        .replace(/\.\d+Z$/, 'Z')
      const file = `${row.id}/${stamp}-${id}.md`
      await atomicWrite(join(this.metaDir, 'history', file), content)
      await this.db.insert(versions).values({
        id,
        nodeId: row.id,
        createdAt,
        author: row.lastAuthor ?? EXTERNAL,
        file,
        hash,
        size: Buffer.byteLength(content),
      })
    }
    await this.db.update(nodes).set({ pendingSnapshot: false }).where(eq(nodes.id, row.id))
    this.dirty = true
  }

  private async indexPage(row: NodeRow): Promise<void> {
    const content = row.content ?? ''
    const attachments = (await this.listAttachments(row)).map((a) => a.name)
    this.search.index(row.id, titleFromPath(row.path), markdownToText(content), attachments)
    const targets = [...new Set(parseWikiLinks(content).map((link) => linkKey(link.target)))]
    await this.db.delete(links).where(eq(links.sourceId, row.id))
    if (targets.length)
      await this.db.insert(links).values(targets.map((target) => ({ sourceId: row.id, target })))
    const shown = [...new Set(bookmarkIdsIn(content))]
    const before = await this.db
      .select({ id: bookmarkRefs.bookmarkId })
      .from(bookmarkRefs)
      .where(eq(bookmarkRefs.nodeId, row.id))
    await this.db.delete(bookmarkRefs).where(eq(bookmarkRefs.nodeId, row.id))
    if (shown.length) {
      await this.db
        .insert(bookmarkRefs)
        .values(shown.map((bookmarkId) => ({ nodeId: row.id, bookmarkId })))
    }
    // How many times each is used, and what is unsorted, change with the cards a page shows.
    const was = new Set(before.map((ref) => ref.id))
    if (was.size !== shown.length || shown.some((id) => !was.has(id))) {
      this.changed({ type: 'bookmarks' })
    }
  }

  private async listAttachments(row: NodeRow): Promise<Attachment[]> {
    const dir = this.abs(filesDirOf(row))
    const keep = row.kind === 'folder' ? isFolderFileName : (name: string) => !isIgnoredName(name)
    let names: string[]
    try {
      names = (await readdir(dir)).filter(keep)
    } catch {
      return []
    }
    const result: Attachment[] = []
    for (const name of names.toSorted((a, b) => a.localeCompare(b))) {
      const info = await stat(join(dir, name)).catch(() => null)
      if (info?.isFile()) result.push(toAttachment(row, name, info.size, info.mtimeMs))
    }
    return result
  }

  /**
   * Moves the files of `fromDir` (those `keep` accepts) into `toDir`, under names free there:
   * a folder's files becoming a note's attachments, or the other way. Returns [old, new] names.
   */
  private async moveFiles(
    fromDir: string,
    toDir: string,
    keep: (name: string) => boolean,
  ): Promise<[string, string][]> {
    const entries = await readdir(this.abs(fromDir), { withFileTypes: true }).catch(() => [])
    const files = entries.filter((e) => e.isFile() && keep(e.name)).map((e) => e.name)
    const moved: [string, string][] = []
    if (!files.length) return moved
    await mkdir(this.abs(toDir), { recursive: true })
    for (const name of files) {
      const taken = new Set((await readdir(this.abs(toDir))).map((n) => n.toLowerCase()))
      const dot = name.lastIndexOf('.')
      const next = uniqueName(
        dot > 0 ? name.slice(0, dot) : name,
        dot > 0 ? name.slice(dot) : '',
        taken,
      )
      await rename(this.abs(joinPath(fromDir, name)), this.abs(joinPath(toDir, next)))
      moved.push([name, next])
    }
    return moved
  }

  /**
   * Renames and/or moves a node to `newDir/newName`, with its child pages and attachments, then
   * fixes what pointed to the old place: the note's own attachment links and wiki links in
   * other notes.
   */
  private async relocate(
    row: NodeRow,
    newDir: string,
    newName: string,
    author: string,
  ): Promise<void> {
    const isPage = row.kind === 'page'
    const oldBase = isPage ? childrenDirOf(row.path) : row.path
    const newBase = joinPath(newDir, newName)
    if (oldBase === newBase) return
    const caseOnly = oldBase.toLowerCase() === newBase.toLowerCase()
    if (!caseOnly && (await this.takenNames(newDir)).has(newName.toLowerCase())) {
      throw new ConflictError(`"${newName}" already exists there`)
    }

    const moves: [string, string][] = isPage
      ? [
          [`${oldBase}.md`, `${newBase}.md`],
          [oldBase, newBase],
          [`${oldBase}.assets`, `${newBase}.assets`],
        ]
      : [[oldBase, newBase]]
    for (const [from, to] of moves) {
      if (caseOnly && existsSync(this.abs(from))) {
        // Case-insensitive file systems (macOS) need two steps for a case-only rename.
        const temporary = `${to}.${nanoid(6)}.tandem-tmp`
        await rename(this.abs(from), this.abs(temporary))
        await rename(this.abs(temporary), this.abs(to))
      } else {
        await moveIfExists(this.abs(from), this.abs(to))
      }
    }

    const movedPages: { id: string; oldPath: string; newPath: string }[] = []
    for (const r of await this.allRows()) {
      let newPath: string | null = null
      if (r.id === row.id) newPath = isPage ? `${newBase}.md` : newBase
      else if (r.path.startsWith(`${oldBase}/`)) newPath = newBase + r.path.slice(oldBase.length)
      if (newPath === null) continue
      await this.db.update(nodes).set({ path: newPath }).where(eq(nodes.id, r.id))
      if (r.kind === 'page') {
        movedPages.push({ id: r.id, oldPath: r.path, newPath })
        const info = await statFile(this.abs(newPath))
        if (info)
          await this.db
            .update(nodes)
            .set({ mtime: info.mtime, size: info.size })
            .where(eq(nodes.id, r.id))
      }
    }
    await this.cleanChildrenDir(dirnameOf(row.path))

    const oldTitle = titleFromPath(row.path)
    const titleChanged = oldTitle !== newName

    // The page's own attachment links follow its new attachments folder name.
    if (isPage && titleChanged) {
      const page = await this.requirePage(row.id)
      const content = rewriteAssetLinks(page.content ?? '', oldTitle, newName)
      if (content !== page.content) await this.saveInternal(page, content, author, { write: true })
    }

    // Wiki links pointing to moved pages, by path or (for the renamed page) by title.
    const rewrites: [string, string][] = movedPages.map((p) => [
      p.oldPath.replace(/\.md$/, ''),
      p.newPath.replace(/\.md$/, ''),
    ])
    if (isPage && titleChanged) rewrites.push([oldTitle, newName])
    const keys = [...new Set(rewrites.map(([from]) => linkKey(from)))]
    if (keys.length === 0) return
    const sources = await this.db
      .selectDistinct({ id: links.sourceId })
      .from(links)
      .where(inArray(links.target, keys))
    for (const { id } of sources) {
      const source = await this.requirePage(id)
      let content = source.content ?? ''
      for (const [from, to] of rewrites) content = rewriteWikiLinks(content, from, to)
      if (content !== source.content)
        await this.saveInternal(source, content, author, { write: true })
    }
    // Reindex moved pages: titles and paths changed.
    for (const page of movedPages) await this.indexPage(await this.requirePage(page.id))
  }

  /** Puts a node at `index` (default: last) among the nodes of `dir`, renumbering them. */
  private async placeAt(row: NodeMeta, dir: string, index?: number): Promise<void> {
    const siblings = (await this.allRows())
      .filter((r) => dirnameOf(r.path) === dir && r.id !== row.id)
      .toSorted(byPosition)
    const at = Math.max(0, Math.min(index ?? siblings.length, siblings.length))
    siblings.splice(at, 0, row)
    for (const [position, sibling] of siblings.entries()) {
      if (sibling.position !== position) {
        await this.db.update(nodes).set({ position }).where(eq(nodes.id, sibling.id))
      }
    }
  }

  /**
   * Copies one node of a subtree to `path` (its parent folder made when needed): a page's file
   * (read again from the disk), attachments, tags, icon and databases, in a new row at the same
   * position among its siblings. `renamed`: the top of the copy, under a new title, whose own
   * attachment links follow its new attachments folder.
   */
  private async copyRow(
    id: string,
    path: string,
    author: string,
    renamed: { title: string; name: string } | null,
  ): Promise<NodeRow> {
    const source = await this.requireRow(id)
    const now = this.now()
    const newId = nanoid(12)
    let row: NodeRow
    if (source.kind === 'folder') {
      await mkdir(this.abs(path), { recursive: true })
      // Its own files (its pages are copied one by one).
      const entries = await readdir(this.abs(source.path), { withFileTypes: true }).catch(() => [])
      for (const entry of entries) {
        if (entry.isFile() && isFolderFileName(entry.name))
          await copyFile(
            this.abs(joinPath(source.path, entry.name)),
            this.abs(joinPath(path, entry.name)),
          )
      }
      row = await this.insertFolder(path, now, newId)
    } else {
      const fresh = await this.freshPage(id)
      const original = fresh.content ?? ''
      let content = original
      if (renamed && renamed.title !== renamed.name)
        content = rewriteAssetLinks(content, renamed.title, renamed.name)
      for (const databaseId of databaseIdsIn(original)) {
        const copy = await this.databases.duplicate(databaseId, id, newId)
        if (copy) content = replaceDatabaseBlock(content, databaseId, copy)
      }
      await atomicWrite(this.abs(path), content)
      const assets = this.abs(assetsDirOf(fresh.path))
      if (existsSync(assets)) await cp(assets, this.abs(assetsDirOf(path)), { recursive: true })
      const info = await statFile(this.abs(path))
      row = {
        ...fresh,
        id: newId,
        path,
        createdAt: now,
        updatedAt: now,
        content,
        hash: hashContent(content),
        mtime: info?.mtime ?? null,
        size: info?.size ?? null,
        lastAuthor: author,
        lastSaveAt: now,
        pendingSnapshot: content !== '',
        // The same lines, by the same authors; changed ones (links rewritten) by `author`.
        blame:
          content === original
            ? fresh.blame
            : JSON.stringify(updateBlame(original, parseBlame(fresh.blame), content, author, now)),
        icon: null,
      }
      await this.db.insert(nodes).values(row)
    }
    await this.db.update(nodes).set({ position: source.position }).where(eq(nodes.id, newId))
    const sourceTags = await this.tagsOf(id)
    if (sourceTags.length) await this.writeTags(newId, sourceTags)
    let icon = source.icon
    if (icon?.startsWith('image:')) {
      const file = icon.slice(6)
      const copy = `${newId}-${now}.${file.split('.').pop()}`
      const from = join(this.metaDir, 'icons', file)
      icon = existsSync(from) ? `image:${copy}` : null
      if (icon) await cp(from, join(this.metaDir, 'icons', copy))
    }
    if (icon) await this.db.update(nodes).set({ icon }).where(eq(nodes.id, newId))
    row = { ...row, icon, position: source.position }
    if (row.kind === 'page') await this.indexPage(row)
    return row
  }

  /** Removes a page's children folder when its last child left it. */
  private async cleanChildrenDir(dir: string): Promise<void> {
    if (!dir) return
    const owner = await this.db
      .select()
      .from(nodes)
      .where(eq(nodes.path, `${dir}.md`))
      .get()
    if (owner) await removeIfEmpty(this.abs(dir))
  }

  private async removeIconFiles(id: string): Promise<void> {
    const dir = join(this.metaDir, 'icons')
    const files = await readdir(dir).catch(() => [] as string[])
    for (const file of files) {
      if (file.startsWith(`${id}-`)) await rm(join(dir, file), { force: true })
    }
  }

  private async deleteTrashItem(trashId: string): Promise<void> {
    const item = await this.db.select().from(trash).where(eq(trash.id, trashId)).get()
    if (!item) throw new NotFoundError('Not in the trash')
    const payload = JSON.parse(item.payload) as TrashPayload
    await rm(join(this.metaDir, 'trash', trashId), { recursive: true, force: true })
    for (const row of payload.rows) {
      await rm(join(this.metaDir, 'history', row.id), { recursive: true, force: true })
      await this.removeIconFiles(row.id)
      await this.db.delete(versions).where(eq(versions.nodeId, row.id))
    }
    await this.databases.deleteForNodes(payload.rows.map((row) => row.id))
    await this.forgetFavorites(payload.rows.map((row) => row.id))
    await this.db.delete(trash).where(eq(trash.id, trashId))
    this.changed({ type: 'trash' })
  }

  /** Pages deleted for good leave the favorites (in the trash, they stay: restored, they're back). */
  private async forgetFavorites(ids: string[]): Promise<void> {
    const { favoriteIds } = await this.getSettings()
    const gone = new Set(ids)
    if (!favoriteIds.some((id) => gone.has(id))) return
    const value = JSON.stringify(favoriteIds.filter((id) => !gone.has(id)))
    await this.db
      .insert(settings)
      .values({ key: 'favoriteIds', value })
      .onConflictDoUpdate({ target: settings.key, set: { value } })
    this.changed({ type: 'settings' })
  }

  private async reconcileInternal(): Promise<void> {
    const scan = await scanTree(this.dataDir)
    let rows = await this.allRows()
    let treeChanged = false
    const now = this.now()

    // Pages that disappeared, and files that appeared: a pair with the same content is a move.
    const gone = rows.filter((row) => row.kind === 'page' && !scan.pages.has(row.path))
    const known = new Set(rows.map((row) => row.path))
    for (const page of scan.pages.values()) {
      if (known.has(page.path)) continue
      const content = await readFile(this.abs(page.path), 'utf8').catch(() => null)
      if (content === null) continue
      const hash = hashContent(content)
      const title = titleFromPath(page.path)
      const match =
        gone.find((row) => row.hash === hash && titleFromPath(row.path) === title) ??
        gone.find((row) => row.hash === hash)
      if (match) {
        gone.splice(gone.indexOf(match), 1)
        await this.db
          .update(nodes)
          .set({ path: page.path, mtime: page.mtime, size: page.size })
          .where(eq(nodes.id, match.id))
        await this.indexPage({ ...(await this.requireRow(match.id)), path: page.path })
      } else {
        const row: NodeRow = {
          id: nanoid(12),
          kind: 'page',
          path: page.path,
          position: await this.nextPosition(dirnameOf(page.path)),
          createdAt: Math.round(page.mtime),
          updatedAt: Math.round(page.mtime),
          content,
          hash,
          mtime: page.mtime,
          size: page.size,
          lastAuthor: EXTERNAL,
          lastSaveAt: now,
          pendingSnapshot: content !== '',
          blame: JSON.stringify(initialBlame(content, EXTERNAL, Math.round(page.mtime))),
          icon: null,
        }
        await this.db.insert(nodes).values(row)
        await this.indexPage(row)
      }
      treeChanged = true
    }
    for (const row of gone) {
      await this.db.delete(nodes).where(eq(nodes.id, row.id))
      this.search.remove(row.id)
      treeChanged = true
    }

    // Pages edited outside the app.
    rows = await this.allRows()
    for (const row of rows) {
      if (row.kind !== 'page') continue
      const info = scan.pages.get(row.path)
      if (!info || (info.mtime === row.mtime && info.size === row.size)) continue
      const content = await readFile(this.abs(row.path), 'utf8').catch(() => null)
      if (content === null) continue
      if (hashContent(content) !== row.hash) {
        await this.saveInternal(await this.requireRow(row.id), content, EXTERNAL, { write: false })
      } else {
        await this.db
          .update(nodes)
          .set({ mtime: info.mtime, size: info.size })
          .where(eq(nodes.id, row.id))
      }
    }

    // Folders: every folder without a same-named page.
    const expected = new Set([...scan.dirs].filter((dir) => !scan.pages.has(`${dir}.md`)))
    for (const row of rows) {
      if (row.kind !== 'folder') continue
      if (expected.has(row.path)) expected.delete(row.path)
      else {
        await this.db.delete(nodes).where(eq(nodes.id, row.id))
        treeChanged = true
      }
    }
    for (const dir of [...expected].toSorted()) {
      await this.insertFolder(dir, now)
      treeChanged = true
    }

    if (treeChanged) this.changed({ type: 'tree' })
  }
}

// --- Helpers -------------------------------------------------------------------------------

function byPosition(a: NodeMeta, b: NodeMeta): number {
  return a.position - b.position || titleFromPath(a.path).localeCompare(titleFromPath(b.path))
}

/** Which node owns each folder: a page owns its children folder; a folder row owns itself. */
function ownersByDir(rows: NodeMeta[]): Map<string, NodeMeta> {
  const owners = new Map<string, NodeMeta>()
  for (const row of rows) owners.set(row.kind === 'page' ? childrenDirOf(row.path) : row.path, row)
  return owners
}

function toTreeNode(row: NodeMeta | NodeRow, owners: Map<string, NodeMeta>): TreeNode {
  const empty =
    row.kind === 'folder' ||
    ('content' in row ? isBlank(row.content ?? '') : Boolean((row as NodeMeta).empty))
  return {
    empty,
    id: row.id,
    kind: row.kind,
    title: titleFromPath(row.path),
    path: row.path,
    parentId: owners.get(dirnameOf(row.path))?.id ?? null,
    position: row.position,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    icon: parseIcon(row),
  }
}

/** `emoji:🎉` → the emoji; `image:<file>` → the API URL (the file name changes with each image). */
function parseIcon(row: NodeMeta): NodeIcon | null {
  if (row.icon?.startsWith('emoji:')) return { type: 'emoji', emoji: row.icon.slice(6) }
  if (row.icon?.startsWith('image:')) {
    return {
      type: 'image',
      url: `/api/nodes/${row.id}/icon?v=${encodeURIComponent(row.icon.slice(6))}`,
    }
  }
  return null
}

const ICON_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'avif'])
const ICON_MAX_BYTES = 5 * 1024 * 1024
const EXPORT_ICON_MAX_BYTES = 256 * 1024

function searchResult(
  node: TreeNode,
  snippet: string,
  attachments: string[],
  tagList: string[],
): SearchResult {
  return {
    id: node.id,
    title: node.title,
    path: node.path,
    updatedAt: node.updatedAt,
    snippet,
    attachments,
    tags: tagList,
    icon: node.icon,
  }
}

/** Where a node's files are: a note's `.assets/`, or a folder itself (as in Finder). */
function filesDirOf(row: { kind: string; path: string }): string {
  return row.kind === 'folder' ? row.path : assetsDirOf(row.path)
}

/** A folder's file: neither a page (`.md`) nor hidden. */
function isFolderFileName(name: string): boolean {
  return !isIgnoredName(name) && !name.toLowerCase().endsWith('.md')
}

/** A Markdown file in a folder is a page: refused as one of its files. */
function checkFolderFileName(name: string): void {
  if (name.toLowerCase().endsWith('.md'))
    throw new ValidationError(`A Markdown file in a folder is a page: ${name}`)
}

function toAttachment(
  row: { kind: string; path: string },
  name: string,
  size: number,
  modified: number,
): Attachment {
  const dir = row.kind === 'folder' ? titleFromPath(row.path) : `${titleFromPath(row.path)}.assets`
  return {
    name,
    markdownPath: encodeMarkdownPath(`${dir}/${name}`),
    path: joinPath(filesDirOf(row), name),
    size,
    modified: Math.floor(modified),
    isImage: isImageFile(name),
  }
}

/** The Markdown with one database's blocks showing another one (a copied page's own). */
function replaceDatabaseBlock(content: string, from: string, to: string): string {
  return content.replace(
    new RegExp(
      `^(\`\`\`database[ \t]*\n(?:[^\n]*\n)*?id:[ \t]*)${escapeRegExp(from)}(?=[ \t]*$)`,
      'gm',
    ),
    `$1${to}`,
  )
}

/**
 * The name of a copy made next to its original, as Finder names one: `Plan copy`, and a copy of a
 * copy is numbered (`Plan copy 2`, made free by `uniqueName`) rather than `Plan copy copy`.
 */
export function copyName(name: string): string {
  return / copy(?: \d+)?$/.test(name) ? name.replace(/ \d+$/, '') : sanitizeTitle(`${name} copy`)
}

/** A name for a file of a note's `.assets/` folder (or a folder's): no path, nothing hidden. */
function checkAttachmentName(name: string, row?: { kind: string }): void {
  if (name.includes('/') || name.includes('\\') || name === '..' || isIgnoredName(name)) {
    throw new ValidationError(`Not an attachment name: ${name}`)
  }
  // A folder's Markdown files are its pages.
  if (row?.kind === 'folder') checkFolderFileName(name)
}

/** A file name typed by someone: as a title (no `/`, `:`…), its extension kept. */
function sanitizeFileName(input: string): string {
  const dot = input.lastIndexOf('.')
  const extension = dot > 0 ? input.slice(dot + 1).replace(/[^a-zA-Z0-9]/g, '') : ''
  const base = sanitizeTitle(dot > 0 ? input.slice(0, dot) : input)
  return extension ? `${base}.${extension}` : base
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** `](Old.assets/…`, `src="Old.assets/…` (encoded or not) → the new attachments folder. */
export function rewriteAssetLinks(content: string, oldTitle: string, newTitle: string): string {
  const forms = [...new Set([oldTitle, encodeMarkdownPath(oldTitle)])]
  let result = content
  for (const form of forms) {
    const pattern = new RegExp(`([(<"'])(?:\\./)?${escapeRegExp(`${form}.assets/`)}`, 'g')
    result = result.replace(pattern, `$1${encodeMarkdownPath(newTitle)}.assets/`)
  }
  return result
}
