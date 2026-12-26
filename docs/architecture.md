# Architecture

How Tandem is built. What it does and why is in [SPEC.md](SPEC.md); how to work on it is in
[AGENTS.md](../AGENTS.md).

## Overview

```
 Browser (Nuxt SPA) ──HTTP /api, SSE /api/events──┐
 Agents ─────────────HTTP /mcp (MCP) ─────────────┤
 CLI (`tandem …`) ───────HTTP /api ──────────────┤
                                                  ▼
                                   Hono server (packages/server)
                                         │  Vault (one lock)
                     ┌───────────────────┼────────────────────┐
                     ▼                   ▼                    ▼
           Markdown files          SQLite (node:sqlite)   File watcher
           <data folder>           app folder or Docker   (chokidar) → reconcile
                                   volume, backed up to
                                   <data>/.tandem
```

One process serves everything: the API, the MCP endpoint, attachment files (`/files/…`) and the
built web app. In Docker and development it runs TypeScript directly (Node's type stripping:
no build step for the server, the CLI and the shared package); the standalone app is the same
code bundled into one JavaScript file, run by the computer's Node (below).

## Packages

| Package               | Contents                                                                                      |
| --------------------- | --------------------------------------------------------------------------------------------- |
| `packages/shared`     | Types of the API's data; rules both sides apply (titles, wiki links, authors, French formats) |
| `packages/server`     | Vault, database, search, history, watcher, Hono API, MCP server, entry point                  |
| `packages/cli`        | The `tandem` CLI (a typed client of the API)                                                  |
| `packages/web`        | Nuxt 4 single-page app with Nuxt UI; editor extensions; Playwright tests                      |
| `packages/standalone` | The standalone app: one JavaScript bundle (server + CLI) with the web app, its build          |
| `packages/extension`  | The Chrome extension (bookmarks): popup, service worker, options; built with esbuild          |

The web app and the CLI use the server's API through Hono's typed client
(`@tandem/server/client`): route types flow from the server to its clients.

## Data

### Files (source of truth)

- A page is `Title.md`; its child pages are in `Title/`; its attachments in `Title.assets/`.
  A folder's own files are directly in it (`Title/report.pdf`: what Finder shows): the vault's
  file methods (`addAttachment`, `renameAttachment`, `deleteAttachment`,
  `transferAttachments`, the `/notes/:id/attachments…` API) take a note or a folder, and
  `filesDirOf` says where its files are. A folder's files are those that are neither `.md`
  (pages) nor hidden (`isFolderFileName`); they are never linked, and a folder keeps them as
  one (no `.md` made). `folderToPage` moves them into the new note's `.assets/`, `pageToFolder`
  the other way (`moveFiles`); `foldFilesPage` makes a page with no text holding files a folder
  (`pageToFolder`), when `getNote` opens it and at start-up (`foldFilesPages`, after
  `reconcile`). `TreeNode.files` counts a folder's files, read from the disk on
  each tree read (`withFiles`); the watcher's changes to a folder's files (`reconcile`) announce
  the folder (`note`) and the tree.
- A folder without a same-named page is a folder node: to the user, a page without content
  (`TreeNode.empty`; the web app shows a blank page with child pages as a folder, `kindOf`).
  When `X.md` appears next to a folder `X/`, the page takes the folder over (its contents
  become child pages). The vault does the same when a folder is written to (`folderToPage`:
  same row, so id, icon, position and history stay), and the reverse when a page with child
  pages is saved blank (`pageToFolder`, after snapshotting its text). There is no API to create
  a folder: pages only.
- Titles are file names (`sanitizeTitle` in shared), unique per folder, case-insensitively,
  pages and folders together.
- Writes are atomic (temporary file + rename). Hidden files, `~$…` Office locks and our
  temporary files are ignored everywhere.

### Database (`packages/server/src/db/schema.ts`)

| Table                        | Contents                                                                                                                                                                                                  |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `nodes`                      | Pages and folders: id, path, order, dates; for pages the last known content, hash, mtime/size, editing session (last author, last save, pending snapshot) and line authorship                             |
| `tags`                       | Tags of nodes                                                                                                                                                                                             |
| `links`                      | Wiki link targets of each page (normalized with `linkKey`)                                                                                                                                                |
| `versions`                   | History metadata; contents in `<data>/.tandem/history/`                                                                                                                                                   |
| `trash`                      | Deleted items, with the rows needed to restore them                                                                                                                                                       |
| `settings`                   | The owner's settings (JSON values)                                                                                                                                                                        |
| `databases`                  | Databases: page (`node_id`, no foreign key: a page in the trash has no row), title, columns, sort and filters (JSON)                                                                                      |
| `database_rows`              | Their rows: order (`position`), values by column id (JSON); deleted with their database                                                                                                                   |
| `nodes.icon`                 | Custom icon of a page or folder: `emoji:<emoji>` or `image:<file>` (in `<data>/.tandem/icons/`, served at `/api/nodes/:id/icon`); the API returns a `NodeIcon`                                            |
| `notes_fts`, `notes_trigram` | FTS5 indexes (words; trigrams), filled by the vault                                                                                                                                                       |
| `search_rows`                | The rowid of each page in both FTS5 indexes (FTS5 can't index `node_id`): updates and lookups by page go straight to its rows                                                                             |
| `bookmarks`                  | Bookmarks, one per page: title, address and its duplicate key (`url_key`, `urlKey` in shared), description, icon (`image:<file>` in `.tandem/icons/`: the favicon or an image chosen; or `emoji:<emoji>`) |
| `bookmark_refs`              | The bookmarks each page shows (its ` ```bookmark ` blocks), filled when a page is indexed, as `links`                                                                                                     |
| `agenda_events`              | Tandem's events: title, day, start and end (`HH:MM`, null for all day), repeat preset and until, skipped days (JSON), the repeating event a day was taken out of                                          |
| `agenda_checks`              | The days of events checked off: `ref` is the event's id, or a feed's id and the event's UID (`checkRef`)                                                                                                  |
| `agenda_feeds`               | Calendar feeds: name, address, color, order, and the last good copy of their `.ics` text, when it was read, and the last error                                                                            |

- Drizzle (`sqlite-proxy` driver over `node:sqlite`: no native module). Migrations are in
  `packages/server/drizzle/`, generated by `drizzle-kit generate`; the FTS tables are a custom
  migration (`drizzle-kit generate --custom`).
- The live database is on a Docker volume (`TANDEM_DB_PATH`). `VACUUM INTO` writes a
  consistent copy to `<data>/.tandem/tandem.db` a minute after changes and on shutdown;
  `openDatabase` restores it when the live file is missing.
- Why keep content in `nodes`: an external edit has to be diffed (authorship) and snapshotted
  (history) against what the file contained before it changed.

## The vault (`packages/server/src/vault/vault.ts`)

All operations go through one `Vault` and run inside a FIFO lock (`lock.ts`), so requests from
the web app, agents and the watcher never interleave. Internal methods (`saveInternal`,
`relocate`, `reconcileInternal`…) assume the lock is held; public methods take it.

### Saving (`saveInternal`)

1. If the page has an editing session pending and this save ends it (another author, or idle
   for `sessionIdleMs`, 30 s), the previous content is **snapshotted** into history.
2. **Authorship** is updated: line diff (`blame.ts`) between the previous and new content;
   unchanged lines keep their author. Lines are compared after `normalizeLine`, which ignores
   formatting-only changes made by the editor's serializer (bullet style, escaping, table
   padding…) and list numbers. A removed line found again among the added ones (same save)
   was moved: it keeps its author.
3. The file is written (unless the change came from the file itself), the row updated, the page
   reindexed (search, links) and a `note` event emitted.

`flushIdleSessions` (every 10 s) snapshots sessions that ended without another save.
`thinHistory` (every 6 h) keeps all versions for 7 days, one per day for 90 days, then one per
week.

### Conflicts

The web app sends `baseHash` (the hash it started from) with each save. If the file changed
since (an agent wrote), the server answers 409 with the current content; the editor shows a
banner (keep mine, take theirs, compare).

### Renaming and moving (`relocate`)

Moves the page's file, children folder and attachments folder, updates the paths of every node
below, rewrites the page's own attachment links when its title changes, then rewrites wiki
links (`[[Old]]`, `[[Folder/Old]]`) in the pages that pointed to any moved page. Those rewrites
are saves by the author of the move.

### Copying (`copy`) and files between notes (`transferAttachments`)

`copy` writes a new node for each one of the subtree, parents first (`copyRow`): a page's file
(read again from the disk), its `.assets/` (`fs.cp`), its tags, icon (an image icon's file
copied under the new id) and databases (`DatabaseStore.duplicate`: a page's own databases,
columns, view and rows, under new ids, the copied blocks pointing to them; a block showing
another page's database still shows it), in a new row at the same position; the top one is
placed like a move (`placeAt`). The blame is copied (same lines, same authors); history starts
with the copy's first snapshot. A copy in its own folder is named by `copyName` (Finder's
`… copy`, `… copy 2`). `POST /nodes/:id/copy`; an empty folder is `POST /notes` with
`folder: true` (`createFolder`).

`transferAttachments` copies (or renames, `move`) files of one note's `.assets/` into another's,
under free names (`… copy` in the same note), and returns them; links are the caller's to add
(the Files panel appends them, a paste in the editor retargets its own). A move takes the
files' links out of their note on the server (`removeAttachmentLinks`, in shared), saved as the
mover. `renameAttachment` renames the file only: the open note's links follow in the app
(`retargetFiles` in the editor, `renameAttachmentLinks` in the Markdown), which saves them; the
server rewriting them would conflict with the editor's next save. `POST
/notes/:id/attachments/transfer`, `PATCH /notes/:id/attachments/:name`. Each announces a `note`
event with the target's unchanged hash (its Files refresh, its editor reads nothing again).

### Reconciling with the files (`reconcileInternal`)

Runs at startup and after file system events (debounced by `watcher.ts`): new files become
pages (author `external`), missing files are deleted, a new file with the content of a missing
one is a **move** (it keeps its id, tags and history), changed files (mtime/size, then hash) are
saves by `external`, folders are created and removed. Our own writes update mtime/size first,
so the watcher's echo is a no-op.

### Search (`search.ts`)

- Words become prefix queries (`"word"*`) on `notes_fts` (unicode61, diacritics removed),
  phrases stay exact, `-word` excludes; `tag:` and `in:` filter afterwards.
- Ranking: BM25 with weights title 10, attachments 4, body 1; up to +25% for recent notes.
- A word with no indexed prefix is replaced by the closest indexed word (Damerau-Levenshtein,
  1 edit up to 6 letters, 2 above), preferring frequent words; the response says so.
- When word matches are fewer than the limit, `notes_trigram` adds substring matches below them.
- Snippets come from FTS5 `snippet()`, HTML-escaped, with `<mark>` around matches. They are
  computed after ranking, only for the results returned (one query per index).

### Performance

`./td pnpm --filter @tandem/server bench [pages]` generates a vault (5,000 pages, 26 MB by
default), imports it and times the main API calls. Rules that keep these times flat as vaults
grow:

- Listings use `allRows()`, which returns `NodeMeta` (no `content`, no `blame`): a page's
  content is loaded only for that page (`requireRow`).
- Never scan the FTS5 tables by `node_id`: go through `search_rows`.
- Prepared statements are cached (the Drizzle proxy in `db/client.ts`, `SearchIndex`).
- SQLite runs in WAL with `synchronous = NORMAL` (safe in WAL; a power cut can only lose the
  last commits, which the files and the next reconcile restore).

### Trash

Deleting moves the files into `.tandem/trash/<id>/` and the rows into the `trash` table
(pending sessions are snapshotted first). Restoring puts both back (renaming to
`Title (restored)` if the name is taken). Deleting forever removes the files, the history
folders, the versions and the pages' databases (ids are kept through the trash, so databases
just wait for their page). With the trash off (a setting), the web app deletes a page forever
in two calls, to the trash then out of it (`useTree().deleteForever`): the server has one way to
delete, and agents keep the trash.

### TODOs

`findTodos` (shared, `todos.ts`) reads a note's TODOs from its Markdown, code masked as for wiki
links. `listTodos` runs it on the pages whose stored content has `TODO:` (`instr`, case
sensitive): no table to keep in sync. The editor (`editor/todos.ts`) decorates the same
ranges (`todoRanges`, on each text block's text, inline code blanked), so both agree; its
`revealTodo` command goes to the n-th one (or the first with the same text) and flashes it.
With TODOs off (a setting), the decorations stay and CSS (`html[data-todos='off']`, set by
`useSettings`) draws them as plain text, so the editor isn't rebuilt; the layout stops loading
them (`useTodos().follow`).

### Daily notes

`shared/calendar.ts` holds the rules: `Calendar/<YYYY-MM-DD>.md` (`calendarPath`,
`calendarDateOf`, any case, as a Mac's disk), ISO weeks, labels, to-do counts. Day notes are
ordinary rows and files, so history, search, links and agents need nothing new. The vault adds
`calendarNote` (find or create, under the lock: a file not read yet is reconciled first, its
folder is a Calendar folder or the pages of a Calendar page), `calendarMonth` (the marks: written,
to-dos left and done, from the stored content) and `dropEmptyCalendarNote` (only empty, with no
history, attachments or pages; its folder goes with its last note). API: `POST /calendar/:date`,
`GET /calendar?month=`, `DELETE /calendar/:id`; MCP `daily_note`, CLI `tandem daily`. The web
app hides them from the tree (`useTree`, daily notes on), opens days with `useDaily`, shows
`SideCalendar` in the side panel, and drops an empty day when its page unmounts. Going from
one day to another keeps the tab: `useTabs().replace` gives the active tab the new page at once
(before the router shows it), and ⌥⌘← ⌥⌘→ step days on a day's note (tabs elsewhere), ⌥⌘↑ ⌥⌘↓ weeks. Steps
pressed faster than days open queue: each counts from the day on its way, waits for the page
before it to show (`page:finish`: a switch started while the last page loads can end on the
earlier one), and one superseded by a newer press is skipped.

### Agenda (`agenda.ts`, `feeds.ts`)

`shared/agenda.ts` holds the rules: events typed on one line (`parseEventLine`, `typedTime`),
labels and order, repeat presets expanded for the days asked for (`eventDays`: never stored one
by one), and `withoutAgenda`, for notes with blocks of the earlier agenda (a day holding only
those counts as empty: `calendarMonth`'s marks, `dropEmptyCalendarNote`). `AgendaStore` keeps
events, checks and feeds in SQLite; `items(from, to)` (at most 120 days) merges Tandem's and
feeds' events with their checks, in order. A change for one day of a repeating event adds it to
`skipped` and makes an event of its own (`seriesId`); for all days from today on, an event begun
before today gets `until` = yesterday and a new one carries on (its checks from today on, and
the days changed alone, move to it). Changes return what undoes them (`AgendaUndo`: the rows
before, the events made), which `restore` puts back. Feeds are read by `feeds.ts` (ical.js:
repeats and their exceptions, time zones from the feed's VTIMEZONEs, all-day dates; cancelled
events left out) outside the vault's lock (`readFeed`, 15 s, 5 MB), then saved under it
(`saveFeedRead`: a failure keeps the last copy, with the error); parsed once per copy, in
memory. The server reads them at start and every 30 minutes. API: `GET /agenda?from=&to=`,
`/agenda/events` (CRUD; `on` and `scope` for repeating ones), `/agenda/restore`,
`PUT /agenda/checks`, `/agenda/feeds` (CRUD, `POST …/refresh`); SSE `agenda`.

In the web app, the agenda is not in the editor: `DayAgenda.vue` sits above a daily note's
editor (pages/notes/[id].vue), plain Vue (no ProseMirror node: an earlier version, with events
as blocks in the text, fought the editor over focus, positions and undo). Its lines are
`AgendaLine.vue`, from `useAgendaDays` (one cache per range, shared by every view of the same
days; a change arriving while a reading is on its way reads again after it) and
`useAgendaActions` (the scope dialog for repeating events, the undo toast). `useEventDraft`
turns a typed time into the label. `/event` asks the day's agenda to focus its add line
(`useAgendaFocus`). `editor/agenda.ts` reads the earlier blocks (` ```agenda `, ` ```event `) as
hidden nodes, and `NoteEditor` drops them from a daily note as it opens (`dropOldAgenda`). The
side calendar asks for the events of the weeks it shows; Settings › Features lists feeds
(`SettingsFeeds.vue`); the palette's "New event…" is `AgendaEventDialog.vue`.

### Optional features

Shortcuts' keys hide with one rule in `main.css` (`html[data-shortcut-hints='off'] kbd`, but not
under `[data-keys-shown]`: Docs), set by `useSettings`, so no component needs to know.

`tags`, `trash`, `todos`, `bookmarks`, `daily`, `favorites` and `spellcheck` are settings like the others
(`Settings`, shared): the web app shows or hides what each one governs, and never changes the
data (tags stay in SQLite, TODO lines in the Markdown). The server and agents ignore them, with
one exception: bookmarks off, the server answers the browser extension's bookmark requests
(its `Origin`) with a 409 and the code `bookmarks_off`, so that the extension can say so
(`GET /api/bookmarks/status` tells it first).

Favorites are a setting too: `favoriteIds`, the ids of the pages and folders in their order,
nothing in `nodes` (they are shortcuts). The web app shows those still in the tree, so one in
the trash hides and comes back restored (its id kept); the vault forgets those deleted for good
(`deleteTrashItem`, which every "delete forever" goes through). In the web app,
`useFavorites` changes the list (pure order rules in `utils/favorites.ts`) and `FavoritesList`
shows it; rows dragged from the tree carry their ids as `application/x-tandem-nodes` (one per
line), favorites being reordered `application/x-tandem-favorite`. Like other settings, these
changes aren't undo steps.

### Databases (`databases.ts`)

`DatabaseStore` keeps databases in SQLite; the vault runs it under its lock and announces each
change (`database` event). Every change returns the whole database (rows included). Values
are checked with `toCellValue` (`@tandem/shared`'s `databases.ts`); a column changing type
converts its values (`convertCell`), and one becoming a choice column (`select`, `multiselect`: `hasChoices`) takes its values as
choices. A `multiselect` cell is a list of choices, in the column's order.
Amounts (`money`) are numbers; `withCents` says whether a column shows cents (any amount
has some), for the table and the CLI alike. A choice column's `colors` map choices to one of `CHOICE_COLORS`, by name (as cells hold
them); colors of choices no longer there are dropped.
The view (filter, then sort: `viewRows`) is applied by readers, in the same shared code: the
table, the agents' tools and the CLI show the same rows. Column ids stay when columns are
renamed. A note only holds ` ```database ` + `id:`; `databaseIdsIn` finds them. Undo and
redo send `databaseChanges(after, before)` (shared: only what differs) to
`POST /databases/:id/restore`, which sets columns with their ids (a deleted one comes back),
deletes rows, then changes or re-creates rows (ids and creation times kept) in order; rows
deleted since by others aren't brought back by a change to their values.

### Bookmarks (`bookmarks.ts`, `web-pages.ts`)

`BookmarkStore` keeps bookmarks in SQLite, one per page, without folders (the notes showing
them organize them); the vault runs it under its lock. Duplicates are found by `url_key`
(shared `urlKey`: no scheme, `www.`, fragment or final `/`): `createBookmark` uses the one
there instead of making another (`created: false`, a 200 instead of a 201), and an update to
another one's address is refused with a `DuplicateBookmarkError` naming it (409). A bookmark's
`uses` is how many pages show it (a `count` over `bookmark_refs`). Search runs in memory over
every bookmark (a few thousand at most), reading queries with the notes' `parseQuery`: prefixes
in the title (weighted most), the address and the description, then substrings of three
letters or more, typos replaced by the closest word (`editDistance`); `in:` matches the paths
of the pages showing it.

`indexPage` records the bookmarks a page shows (`bookmarkIdsIn`) in `bookmark_refs`, as wiki
links in `links`, and announces a `bookmarks` event when they changed (uses); a page
in the trash has none (the rows go with it), and gets them back when restored. Deleting a
bookmark removes its blocks from those pages (`removeBookmarkBlocks`), saved as the one
deleting, after a snapshot of an editing session in progress so that the history keeps the
cards; then its row and favicon files. The server credits the web app's changes to the owner,
which an open note doesn't reload (its own saves): the web app announces `cards-changed` for
the pages it changed (`useServerEvents`' `announce`), and they reload.

The **inbox note** is a note like any other, whose id is the `bookmarkInbox` setting;
`inboxRowOrNew` makes `Unsorted` at the top level when there is none (never set, or no longer a
page). A `BookmarkPlace` says where a new bookmark's card goes: the inbox's end (`inbox`: the
extension, the palette's New bookmark, agents by default), another note's end (`noteId`), or
nowhere (the editor puts it). `unsortedBookmarks` reads the inbox note's blocks, in order (the
CLI and MCP mark those bookmarks "unsorted"); `removeBookmarkCards` takes one out of a note
(`DELETE /bookmarks/:id/cards/:noteId`).

What isn't given when a bookmark is made (title, favicon) is read from its page, never its
description (only what is typed): `web-pages.ts` reads the page up to `</head>` (5 s, 1 MB at
most, the rest not loaded) for its `<title>`/`og:title`, then the first declared favicon that
loads (or `/favicon.ico`, 512 KB at most).
The vault only fetches with a `fetch` given (the server's; none in tests, unless faked), and not
for a page already saved. The extension sends the browser's favicon instead (a `data:` URL).
`POST /api/bookmarks/preview` is a POST: it makes the server fetch, which only Tandem's own
pages may ask for (the guard).

`POST /api/bookmarks/import` takes a browser's tree (`BookmarkImportNode`: folders with
`children`, bookmarks with a `url` and an `iconDataUrl`). `importBookmarks` reads the bookmarks
once, skips addresses already there (`urlKey`) or not web addresses, makes the rest with their
favicons, and appends their cards to the inbox note in one save (`cardsMarkdown`: a heading per
folder path), so that one `bookmarks` change is announced.

`GET /api/bookmarks/export` (`?note=<id>`: that page and what is under it) is the other way:
the vault walks the pages' tree (`ExportFolder`: a page's cards, in order, then its child
pages; pages without cards below them left out) and `bookmark-export.ts` writes the Netscape
bookmarks file browsers import, one element per line (Chrome's reader is line-based), each
favicon a `data:` URL (a PNG told by its bytes, whatever its file's extension), sent as an
attachment.

Bookmarks had folders up to 0.7.2. Migration 0007 copies their tree into
`bookmark_tree_legacy` and deletes the folder rows, 0008 drops the columns (`kind`,
`parent_id`, `position`). At start-up, after `reindexAll` (so that `bookmark_refs` is right),
`convertLegacyBookmarks` makes each folder a page folder (`legacyFolderNode`: one of that name
used instead, its emoji or image icon carried over), puts the bookmarks no page shows into a
new `Bookmarks` page inside each folder (those in no folder into the inbox note), and drops the
table: it runs once.

### Backups (`packages/server/src/backup/`)

Behavior: SPEC › Backups. Only when `startServer` gets a `backup` option (`stateDir`, a
`SecretStore`): the standalone app passes the app folder and the Keychain on macOS; `main.ts`
passes `TANDEM_BACKUP_DIR` and a plain file store (development, end-to-end tests). Without it,
`GET /api/backup` says why and the rest answers 400.

- `service.ts` (`BackupService`): the settings and last outcomes in `<stateDir>/backup.json`
  (no secret; belongs to the computer, not the notes folder); the hourly schedule; one
  operation at a time (`exclusive`); a backup: `snapshotDatabase` (`VACUUM INTO` a temporary
  file), `createArchive`, `encrypt`, a listing (to pick the tier), `put` with the SHA-256 as
  `x-amz-meta-sha256`. The whole file is built in memory (notes folders are small; a multipart
  upload would be needed past a few GB). The safety check runs in the background, its steps
  updated in place; the web app polls `GET /api/backup/check` (the CLI too). Restore downloads,
  decrypts and extracts beside the notes folder.
- `archive.ts`: a POSIX tar (ustar headers, a PAX `path` record for names over 99 bytes or not
  ASCII), gzipped, written by hand (two dozen lines; no dependency). Entries `notes/<path>`
  (directories too: empty folders are pages), the database copy as `notes/.tandem/tandem.db`
  (the live `.tandem/tandem.db` is skipped), then `tandem-backup.json`: `{ format: 1,
  createdAt, pages, files: [{ path, size, sha256 }] }`, hashed from the bytes written. Extraction
  refuses paths outside `notes/` or with `..`, and returns the files that don't match.
- `crypto.ts`: the file is `TANDEMB1` · key id (8 bytes of SHA-256("tandem-backup-key\0" ‖
  key)) · nonce prefix (7 random bytes), then 64 KiB chunks of AES-256-GCM, each followed by its
  tag; nonce = prefix ‖ chunk number (4 bytes) ‖ last-chunk flag; the 23-byte header is every
  chunk's additional data (the STREAM construction: reordering, truncation and changes fail).
  The recovery key: base32 (RFC 4648) of the key and 2 bytes of its SHA-256, in groups of 5.
  To decrypt by hand: split as above, AES-256-GCM-open each chunk, gunzip, untar.
- `s3.ts`: Signature V4 on `fetch` (no SDK), tested against Amazon's published examples. The
  bucket goes in the host name on `amazonaws.com`, in the path elsewhere. Only: put, get,
  delete (the check's probe), list (paged), and reading versioning, Object Lock and lifecycle.
- `policy.ts`: tiers and keys, the daily due time, sync detection from the path. The bucket's
  lifecycle rules and access policy are in `shared/backup.ts` (Docs › Backups prints them).
- `secrets.ts`: the Keychain through `security` (values on standard input of `security -i`,
  base64, never in arguments); `fileStore` for development.
- `routes.ts`: `/api/backup` (status, settings, credentials, key, recovery kit, list, run,
  check, restore). Secrets are written and never read back, except `POST /recovery-kit`.
- `scripts/fake-s3.ts`: an in-memory S3 that checks signatures from what it receives; the
  server and CLI tests use its `fetch`, the end-to-end tests and the dev server run it (port
  3022, and 3013 inside the dev server's container: Settings › Backup there takes
  `http://localhost:3013`, bucket `tandem-test`, access key `TESTKEYID0000000`, secret
  `test/secret+key`).

Web: the switch in `pages/settings/features.vue` and the tab in `pages/settings.vue` share
`useBackupStatus.ts` (one state for both); `pages/settings/backup.vue`, `BackupCheckDrawer.vue` (a slide-over following the check),
`BackupKeyModal.vue` (key and recovery kit), `BackupRestoreModal.vue`, and `pages/docs/backups.vue`.
Switching to a restored folder reuses the notes folder switch (`useNotesFolderSwitch.ts`).

## HTTP

- Every request goes through `api/guard.ts` first. Tandem has no authentication and any web page
  the owner visits can send requests to localhost: the `Host` must be the computer's own
  (localhost, `*.localhost`, 127.0.0.1, [::1], plus `TANDEM_ALLOWED_HOSTS`, the dev servers'
  container name `server`), which defeats DNS rebinding (a site whose name now points to
  127.0.0.1 is its own origin for the browser, but still names itself); and changes (anything
  but GET and HEAD) need no `Origin` (the CLI, agents), a local one (the app, its dev server) or
  the extension's (`EXTENSION_ORIGIN`, fixed by the public key in its manifest). Otherwise 403.
- `/api/*` (`api/index.ts`): internal JSON API; validation with zod (errors → 400), vault
  errors → 404/409/400. The author is the `X-Tandem-Author` header (`owner` from the web app,
  `agent` by default).
- `/api/events`: Server-Sent Events (`tree`, `note`, `trash`, `settings`, `database`,
  `bookmarks`, `agenda`), with a ping every 25 s.
- `/api/bookmarks…`: the bookmarks (above); `/api/extension`: the extension's folder, when the
  app has one (the standalone app's `extension/`), for Docs › Browser Extension.
- `/api/reveal` (whether the app can show files in Finder) and `POST /api/nodes/:id/reveal`
  (shows the node's file, or the nearest folder on disk): through `ApiOptions.reveal`, which
  the standalone app gives on macOS (`open -R`); none in Docker.
- `/files/<path>`: files of the data folder (never hidden ones), with ETag, and a CSP that keeps
  SVG scripts from running.
- `/mcp` (`api/mcp.ts`): MCP over Streamable HTTP, stateless (one MCP server per request,
  carrying the request's author).
- `/health`, and the web app's static files (`/_app/`) with a fallback to `index.html`. Pages
  are never stored (`no-store`: Safari's Dock apps reopened a stored page, so the old version);
  the other files are revalidated (`no-cache`, an ETag answers 304), content-named ones too:
  Vite writes stylesheet names into scripts after naming them, so a script can change and keep
  its name.

## Web app (`packages/web`)

- Nuxt 4 with `ssr: false`, built with `nuxt generate`, served by the server. In development,
  Nitro's dev proxy forwards `/api`, `/files` and `/mcp` to the dev server.
- Layout: `UDashboardGroup` with a sidebar (search button, `FavoritesList` when favorites are on, `NoteTree` and its `NoteTreeRow`s, navigation, color mode),
  the search palette (`NoteSearch`, the only search; `useSearchPalette` opens it with a query),
  and pages made of `UDashboardPanel`s. The note page adds `NoteSidePanel` (calendar, headings,
  items; its body made a frame and a task after it mounts, so the note is drawn first): beside the note from lg up (`panelOpen`, remembered), over it below
  (`panelOver`, not remembered: `NoteSidePanel`'s `over`, fixed on the right, closed by a
  click outside, VueUse's `onClickOutside`, and Esc: outside the editor a plain key listener;
  in it, `NoteEditor`'s `escape`, since ProseMirror prevents every Esc's default: the
  `escapeOut` plugin, last of the editor's keys, reports one that no extra cursors or open
  menu (an active suggestion plugin) used). The editor reports the heading being read (`currentHeading`: measured on
  scroll, from heading positions, not anchors); Nuxt UI's `ContentToc` needs Nuxt Content.
- Several rows selected in the pages' tree: `utils/tree-selection.ts` (pure: ⌘/⇧-clicks, what
  an action acts on, the rows shown); the tree acts on them with `useTree.moveMany` /
  `moveManyToTrash` / `copyMany`, each one undo step. The side panel's Files
  (`SideAttachments`) selects its files with the same functions, by name.
- A node's files are managed by `useFileList` (selection, menu, keys, rename, pasteboard,
  clipboard links, delete, upload, drag), for the side panel's Files (`SideAttachments`, a list:
  a click previews) and a folder's page (`FolderFiles`: icons or a list, sorted, a click
  selects and a double click opens; its arrow keys read the grid's columns from the layout, only
  on a key press). The note page shows `FolderFiles` for a folder on disk, instead of the editor
  once it holds files; `useTree().iconKindOf` gives such a folder its own icon (`NODE_ICONS`).
- Cut, copy and paste: `usePasteboard` (one shared instance, kept in `localStorage` so other
  windows see it): pages (`{ ids, cut }`) or a note's files (`{ noteId, names, cut }`). The tree
  pastes pages with `copyMany` or `moveMany` (where: `pasteTarget`). Files, pasted in the Files
  panel or on a tree row, or dropped on one (drag type `application/x-tandem-files`), go
  through `transferFiles`: `transferAttachments`, then `cards-changed` announced for a note
  files were moved out of (its open page reads it again), then (into a note, not a folder)
  their links appended: by the
  note's open page when it registered with `onAttach` (an append by the server would be the
  owner's, which an open page ignores), otherwise with `POST /notes/:id/append`. Files copied from the panel also go on the clipboard as HTML links to their
  `/files/…` addresses, so that a note's text can paste them. The rows cut show dimmed.
- Files pasted in a note's text (`NoteEditor`'s `followPastedFiles`): the editor's own copy and
  cut put the note's files of the selection on the pasteboard; after a paste or drop, links and
  images to another note's `.assets/` that weren't there before (`foreignFiles`) are copied
  (moved when the pasteboard holds them cut) into this note's with `transferAttachments`, then
  `retargetFiles` points them to the copies, out of the undo history (undoing the paste takes
  them away). The source note is found by its path in the tree.
- What the pages' tree shows: `utils/tree-view.ts` (pure). The folders open
  (`tandem-tree-expanded`) and those of them the tree opened itself to show the page open
  (`tandem-tree-revealed`: `reveal` closes them for the next page unless the tree has the focus;
  `setByHand` hands one changed by hand to the owner: `UTree`'s `update:expanded`, the chevron, a
  drop inside; with the `treeOneOpen` setting both keep only the folders on the opened one's
  path, and the tree tidies only when the page open changes, not on load or a tree change), and
  the folder it is focused on (`tandem-tree-focus`: `focusedItems` gives
  `UTree` that folder's children; NoteTree draws the breadcrumb).
- Bookmarks: `useBookmarks` (all of them, shared by the cards, the side panel's
  `SideBookmarks` and the palette;
  loaded even when off, for cards already in notes, and again on `bookmarks` and `tree`
  events), `useBookmarkActions` (dialogs, made when first opened: `BookmarkDialog` for a new
  one, `BookmarkPicker`, `BookmarkDeleteDialog`). Bookmarks have no page: `BookmarkFields` edits
  one where it shows, in its card (`BookmarkView` swaps the card for it; a focus leaving it ends
  the edit, unless to one of its dialogs) or in `BookmarkEditPopover`, one Nuxt UI popover in the
  layout placed against the row it was opened from (`useBookmarkEditor`: the bookmark and the
  row, as the popover's `reference`). Tabs kept from when bookmarks had pages (`bookmark:<id>`)
  are dropped when the tabs are read (`useTabs`). The block is `editor/bookmark.ts` (Markdown) with `BookmarkView.vue`. A web address
  pasted alone goes to `editor/paste-url.ts` first (before the link extension's paste handler):
  `handlePaste` doesn't say whether Shift was held, so the plugin watches the ⌘V key; without
  Shift it hands the address to `NoteEditor`, which looks it up, makes it (preview, then create)
  when new and inserts its card at the paste position, mapped through the edits meanwhile.
  `SideBookmarks`
  reads the note's Markdown (`bookmarkIdsIn`, shared `externalLinksIn`) only while Items
  shows.
- The side panel's Items tab (`SideItems`): four `SideSubtree` sections (header, fold in
  `tandem-side-sections-folded`, count, sort; `actions` and `empty` slots), each wrapping the
  page's own list (`SideAttachments`, `SideBookmarks`, `SideDatabases`, `SideBacklinks`, which
  report how many with `count`). Sub-pages: `GET /notes/:id/subtree` (`Vault.subtreeItems`: the
  page and what is under it, in the tree's order, at most `SUBTREE_MAX_PAGES`, with each one's
  wiki links resolved, bookmark ids, web links, attachments and database summaries, read from
  the stored contents) is asked by `NoteSidePanel` only on a page with children whose panel
  shows Items, and again (debounced) on changes. A section shows the page's own list, then
  Tree (the sub-pages nested from each one's depth, recursive `SideSubtreeBranch`es, folds in
  `tandem-side-folded`) or Flat (`SideSubtreeRow`s sorted by `utils/subtree-items.ts`; the own
  list stays mounted, hidden, so it isn't read again).
- Undo: one history for the app (`useUndo`, logic in `utils/undo-history.ts`): steps with
  `undo`/`redo` functions, run one at a time, recorded by the code that changes things
  (`useDatabase`, `useTree`, `useBookmarks`, tags, `IconPicker`); nothing is recorded while a
  step runs. A note's text steps stay in TipTap's history: `NoteEditor` records a step each
  time its undo depth grows (undone with the editor's own `undo`), and closes the editor's
  current group when another step is recorded, so typing after a database change is a step
  of its own. `plugins/undo-keys.client.ts` takes ⌘Z/⌘⇧Z on `window` in the capture phase
  (before the editor's keymap), leaving them to a text field whose value changed since it
  got the focus.
- State: `useTree` (tree, shared), `useSettings` (applies colors, radius, font and width at
  runtime; remembers the last settings in the browser and applies them before the first paint,
  so a reload never flashes the default theme: plugin `remembered-settings.client.ts`, and a
  head script for the background tone), `useServerEvents` (one EventSource; `resync` after reconnections),
  `useNoteDocument` (one open note: debounced background saves, never two at once, conflicts,
  external changes, a keepalive save when the page closes; `prefetchNote`, see Page switches).
- Editor (`NoteEditor.vue`): `UEditor` in Markdown mode plus our extensions
  (`app/editor/`): wiki links, callouts, details, resizable images, file chips and cards, file drops,
  tables, task lists, code blocks with lowlight (colored by the code theme: CSS variables per
  `data-code-theme` and color mode in main.css, set on `<html>` by `useSettings`; a theme
  saved under an older name is read as its pair). Each has Markdown parse/render rules,
  unit-tested for round-trips (`test/markdown.test.ts`). Node views (code blocks with language
  picker, copy and Mermaid preview; callouts with a type picker) are Vue components.
- Images (`editor/image.ts`): TipTap's resizable image node view sets a height in pixels as
  well as the width; CSS makes the height `auto`, so the width alone counts (a narrower column
  can't stretch it). The node view sets its width only when created and while dragging: its
  `update` is wrapped to follow the node's width (the one saved, after a resize or a change
  from outside). A double click calls the `onOpenImage` option: `NoteEditor` shows it in
  `FileViewer.vue` (a full-screen UModal), which the side panel's Files and file cards use too
  (`utils/file-preview.ts` says how each kind of file is shown: a PDF in an iframe, the
  browser's own viewer).
- File cards (`editor/file-cards.ts`) are decorations, not a node: a paragraph holding only a
  link to an attachment gets a class (the card's grid, in main.css) and three widgets (its
  picture, its details line and its ⋯ button); the link stays the paragraph's text, so the
  Markdown, its parsing and the round-trip don't change, and the title is edited as text. The decorations
  are made again on document changes, and on `FILE_CARDS_REFRESH` when `NoteEditor` has read
  the note's files (`/api/notes/:id/attachments`: size and `modified`, after the page shows,
  and again on its server events); widgets keep their DOM while their key (address, size,
  date) is the same. PDF pictures (`utils/pdf-thumbnail.ts`) are drawn by pdf.js, loaded on
  first use (a chunk and its worker), when the browser is idle, one at a time, kept per file
  and date for the session (shown with their type's icon over a corner). Clicks on a card
  select it and call `onFileMenu`: `NoteEditor` opens one trigger-less `UDropdownMenu` next to
  the card's ⋯ widget, through a virtual reference (a `getBoundingClientRect` function: Nuxt
  UI merges the menu's options by copying them, which an element doesn't survive). Renaming
  is a text selection in the card (no state of its own): clicks in that card's title then
  place the cursor. Space, F2, Enter and Esc on a card are keyboard shortcuts of high priority
  (before the shortcuts that would type them or leave the note).
- Inline code (`editor/inline-code.ts`): the mark is UEditor's own (TipTap's, `excludes:
  'code'`), whose options can't be set from here, so `InlineCodeEnds` adjusts it: it takes
  `code` out of the extension manager's `splittableMarks` (Enter doesn't carry it), moves past
  the end of a line on → before the mark's `exitable` handler (which typed a space), and leaves
  it on a backtick typed at its end. `FileLink` is not exitable either.
- The cursor before a key (`editor/dom-selection.ts`): ProseMirror reads a click's new cursor
  on `selectionchange`, a task of its own that a busy page can run after the next keys
  (Chromium gives input priority); they then acted on the old cursor, and the editor drew it
  back there. `DomSelection` (first of all key handlers) runs ProseMirror's own
  `selectionchange` handler on keydown when the browser's selection differs from the one it
  last saw (internal API: `domObserver`, `domSelectionRange`).
- Empty lines (`editor/paragraph.ts`): `NoteParagraph` replaces the starter kit's paragraph and
  writes every empty paragraph at the note's top level as `&nbsp;` (TipTap writes the first of
  a row as a blank line, which `normalizeMarkdown` collapsed); TipTap reads `&nbsp;` back as an
  empty paragraph. `normalizeMarkdown` drops those ending the note.
- Attachment paths: notes use paths relative to themselves; the editor gets `/files/…` URLs
  (`utils/markdown-paths.ts`), converted back on save, and `normalizeMarkdown` tidies blank
  lines the serializer adds (and empty lines ending the note).
- Lists: `editor/list-keys.ts` takes Tab, Shift+Tab, Enter in an empty item, Backspace and
  Delete before TipTap's list keys, which look for the nearest item of their own type (in a
  bullet nested in a to-do, Shift+Tab lifted the to-do) and lose the kind across levels:
  moving between a to-do level and a bullet or numbered one changes the item's type.
  `editor/list-markers.ts` handles typed markers, `editor/join-lists.ts` merges adjacent lists
  of a kind. `editor/ordered-list.ts` replaces TipTap's numbered-list Markdown parser (a copy
  with two fixes: a numbered line under a bullet or to-do line of an item is that list's, and
  an item's content starts after its whole marker). `normalizeMarkdown` drops empty items.
  `test/lists.test.ts` holds the rules, for every pair and triple of kinds.
- Every editor (the note's, the Docs' examples, the loss check, the tests) gets its own marked
  parser (`markdownOptions()`): by default TipTap's Markdown extension registers its syntax on
  marked's single shared instance and never removes it, so each editor opened slowed every later
  parse and stayed in memory (pages got slower over a session).
- Markdown the editor would lose (`utils/markdown-loss.ts`): a headless TipTap editor with the
  same extensions parses the note and saves it again (`editorRoundTrip`); the lines whose words
  or HTML tags (except those with their own node) are missing afterwards are losses. On
  opening a note, the visible editor's first reading stands for that trip (`lostLines` on its
  `getMarkdown()`, as soon as it exists): a second, hidden editor would parse the note twice.
  The note page also checks while the Markdown view is typed in (debounced), with `editorRoundTrip`;
  `NoteEditor`'s `readOnly` goes to the TipTap editor (`setEditable`: UEditor reads `editable`
  once). The Markdown view (`MarkdownSource.vue`) numbers its lines: each number is as tall as
  its wrapped line, measured in a hidden copy of the text with the same width and font.
- Grids (Markdown tables and databases; SPEC › Interaction patterns › Grids): their keys are
  decided once, in `utils/grid-keys.ts`: `gridAction` (a key in a cell → insert, move,
  duplicate or delete the row, next or previous cell, the cell below, select the grid; ⌘ is
  Ctrl off a Mac) and `cellMove` (when an arrow leaves a database's field). Tables are TipTap's
  `TableKit` (not resizable: GFM has no widths; `allowTableNodeSelection`, so that Esc and the
  handle select one whole); `editor/table-keys.ts` (`TableKeys`, before `BlockKeys`, which
  acted on the cell's paragraph: ⌘↵ wrote a `<br>`) runs `gridAction` on the table as plain
  nodes (GFM has no merged cells; the header row, of `tableHeader` cells, stays first), leaves
  Tab to TipTap, and marks the cursor's cell (`is-current-cell`, its focus ring). A database's
  cells are fields out of the editor's text: `DatabaseView` runs the same actions on them
  (below), and `editor/database.ts` enters one from the note (↓ / ↑ at the edge of the text
  next to it, Enter on it selected) by focusing a field (`utils/database-cells.ts`). Going back
  to the note (Esc, past the first or last row) dispatches on the editor's view and focuses it
  at once: TipTap's `focus` command waits a frame, and what was typed meanwhile went to the
  cell left. Both look alike from one set of rules in main.css (`grid-table`, and `grid-frame`
  for a database's frame): separate borders, so that the frame's corners can be round.
- Databases: `editor/database.ts` is an atom block read from and written to the fenced block
  (its own Markdown tokenizer, before code blocks); `components/editor/DatabaseView.vue` draws
  it (title, sort and filter controls, the table with a menu per column), with
  `DatabaseCell.vue` (native controls for text, numbers and checkboxes, Nuxt UI's `USelect`
  for choices, tagged with their colors: `utils/choice-colors.ts`; `USelectMenu` with `multiple`
  and `create-item` for multiple choices, kept locally while open and saved when it closes, a
  new choice added to the column through `addChoice`; a draft while edited: the table reloads with every change; text cells are
  textareas sized by a hidden copy of their text in the same grid cell; dates:
  `DatabaseDate.vue`, Nuxt UI's `UInputDate` with a `UCalendar` popover,
  locale `en-GB` for day-first dates and English words), `DatabaseFilters.vue` and
  `DatabaseChoices.vue` (the choices editor: a line per choice with its color). The table
  has a fixed layout: each column's `<col>` has its saved `width` or a default for its type,
  and the table is exactly that sum wide (no column takes the rest). Each block reports it to
  the note's page (`BLOCK_WIDTHS`, provided by `pages/notes/[id].vue`), which goes full width
  while one is wider than the text column. A row's buttons are absolutely placed before its
  first cell, in the scroll container's start padding (pulled into the page's margin from sm
  up); the table's borders are separate (not collapsed) so the header's corners can be round.
  `useDatabase` runs changes one after another, in order: a cell saved on blur, then the row
  a key adds, apply in that order (a duplicated row's values are read when its turn comes, so
  that it has the value just saved). A row goes after another, before another
  (`POST /databases/:id/rows` with `after` or `before`) or last. Moving a row (`POST /databases/:id/rows/:rowId/move`,
  `after` a row or null for first) renumbers the rows' positions. `useDatabase` loads one, reloads it on its
  `database` events (only the latest load counts) and changes it through the API. The last 20
  databases shown stay in memory (`utils/recent-cache.ts`, a few KB each): a block shown again
  (a note reopened) draws their last known state at once, then reloads; one shown for the
  first time keeps its room with a placeholder (faded in after 0,25 s, so a quick load doesn't
  flicker). The slash
  menu creates the database first, then inserts its block where the cursor was.
  Atom blocks (database, bookmark card) show themselves selected through `useBlockSelected`:
  only once the editor has had the focus, as a note starting with one has it selected from
  the start.
  `SideDatabases.vue` lists the note's blocks (`databaseIdsIn` on its Markdown) with titles
  and row counts.
- Block handle (`UEditorDragHandle`, nested: list items move one by one): its distance from
  the block is computed in Floating UI's `offset` (`handleOptions` in `NoteEditor.vue`), which
  adds the marker margin of bullet and numbered items. TipTap's Vue handle ignores a custom
  reference element, so the offset is the only way in.
- Authorship view: the content split into blocks with marked (`utils/authorship.ts`), each
  block given the latest author of its lines, rendered with `utils/render-markdown.ts`
  (sanitized).
- Editing shortcuts in the VS Code style: `editor/block-keys.ts` (move, duplicate, delete,
  insert blocks, on `NodeRange`s so list items move within their list) and
  `editor/find.ts` with `FindBar.vue` (⌘F: query, matches and current match in plugin state,
  decorations, replace), `editor/occurrences.ts` (⌘D: extra selections kept in plugin state, mapped through changes,
  drawn as decorations; typing, Backspace and Delete apply to all of them; the arrows move
  them all, `motionOf` reading the keys as VS Code, characters and words on the text, lines
  and line edges measured on the view: `posAtCoords` half a line at a time, skipping the
  space between blocks; a cursor out of sight goes by paragraphs). Docs › Shortcuts
  (`pages/docs/shortcuts.vue`) reads `utils/shortcuts.ts`, the list of every shortcut.
- Tabs (`composables/useTabs.ts`, `components/TabBar.vue`): the route is the active tab. The
  layout calls `show(route)` on each navigation, which opens a tab for it or updates the one
  with its key (`note:<id>`, or an app page's name); the tree's single click calls `preview`,
  which marks that path as the next preview (`pendingPreview`, tied to the path so that a
  double click arriving before the navigation, or another navigation, isn't taken for one).
  `keepOpen` is called by a double click, by the note page when its document becomes `pending`
  (an edit, not the load), and when its title changes. Closing picks the most recently used
  tab (`recent`). The list and `recent` are one `useState` value, written to localStorage on
  each change; the layout closes the tabs of notes missing from the tree once it is loaded.
  Every page's bar is `PageNavbar` (Nuxt UI's navbar): the tab bar's place in its left slot,
  the page's actions in its right one, the title when no tab is open. There is one `TabBar` for
  the app, made by the layout: it teleports itself into the place of the page open
  (`useTabBarHost`, set by each `PageNavbar` as it mounts), so pages come and go without a tab
  being made again. Its chips are `TabChip`s, told only what concerns them (active, dragged, a
  drop mark); they share one menu (the tab right-clicked, as the tree's rows). A press with the
  mouse shows a tab's page (`pointerdown`, as a browser's tabs; a finger's press may start a
  scroll, so its click does). `TabBar` fits the tabs on two rows:
  it renders them all, counts the rows (distinct tops: rows are centered, so they move as tabs
  come and go, and are never compared with an earlier layout), then shows fewer until they and
  "+N" take two rows; again when the titles, order, active tab or the bar's width change
  (a resize observer), at the next frame (see Page switches). The active tab replaces the last
  one shown when hidden, for display only: drag positions are among the tabs shown, and the
  move (`moveBefore`) is in the full order.
- Page switches. Going from one page to another makes a new page component (the note page is
  keyed by the note's id: its state is one note's), and nearly all of its time is the browser's
  main thread, not the server (a note is read in a few milliseconds). Rules that keep it short,
  measured by `./td pnpm --filter @tandem/web bench [tabs]` (after a build: the real server on
  a temporary folder, notes of several sizes, the time from a click in the tree to the frame
  showing the note):
  - What doesn't change with the page isn't made again: the tab bar (above), the sidebar. A
    row of the tree (`NoteTreeRow`) and a tab read from shared state only what concerns them
    (`utils/tree-row.ts`: computed per row), so a switch redraws the two rows and two tabs it
    changes. State that only one small component shows is read there, not in the layout or the
    page: the save status (`SaveStatus` reads `useOpenNoteSave`), the headings and the one
    being read (one `Outline` object, changed in place, read by `SideHeadings`).
  - What shows only on hover, or when needed, is made then, not with the page: a tree row's ⋯
    menu and + button (pointer or focus on the row), a code block's language picker and
    buttons and a callout's menu (the pointer reaching them: `reached`, kept from then on), the
    editor's two toolbars (the first selection; the cursor first in a table: `followToolbars`).
    A late toolbar shows at once (the bubble menu checks as it starts).
  - Nothing reads the layout (`getBoundingClientRect`, `offsetTop`…) while a page mounts: the
    browser would lay the whole new page out on the spot, then again once the mount ends (the
    editor draws its node views a tick later). Measures wait for the next frame (`TabBar`'s
    `fitSoon`).
  - A window's width is known at the first render (`useWindowQuery`; VueUse's `useMediaQuery`
    says false until mounted, and the page was drawn twice, its side panel made late).
  - The note is asked for at the press on its row (`prefetchNote`, `useNoteDocument`): the
    click that follows finds it there. Kept two seconds, and dropped if a `note` event says it
    changed.
  - The editor writes its Markdown once per document as it opens (`markdownOf`: what it
    reports, and the note page's check of what it can't show).
- App shortcuts (`layouts/default.vue`): ⌘W, ⌘N, ⌘T and ⌘⇧T only reach the page in an installed
  app's window (browsers reserve no keys there); ⌘W is a plain keydown listener, not
  `defineShortcuts` (which always prevents the default): with an active tab it prevents the
  default and closes it, with none it lets the window close and adds a `beforeunload` handler
  for that second only, so the browser asks first. `defineShortcuts` compares a shortcut's key
  with the key typed (`event.key`): name it as typed (`'meta_\\'`, not `meta_backslash`, which
  never matched). ⌘B uses `defineShortcuts`' default (not in a
  text field or the editor, where it is Bold); ⌥⌘B works everywhere. Text that names shortcuts
  in Docs goes through `utils/platform-keys.ts` (`keysText`: ⌥⌘W on a Mac, Ctrl+Alt+W
  elsewhere); key chips (UKbd) already adapt.
- Copy buttons (landing install command, Docs) use `utils/copy-text.ts`: the Clipboard API,
  then `execCommand('copy')` on a hidden field when it is refused (frames, permissions).
- Docs (`pages/docs.vue`, a tab per child page in `pages/docs/`, `/docs` and the old
  `/shortcuts` redirecting with `definePageMeta`). Settings are built the same way (`pages/settings.vue`, its tabs in
  `pages/settings/`, saving through `useSettingsSave`). Blocks shows each entry of
  `utils/docs-blocks.ts` in `DocsExample.vue`: a read-only UEditor with the note editor's
  extensions and node views, so the tour can't drift from what notes show; a unit test checks
  each example's Markdown round-trips unchanged. A database's data isn't in its Markdown, so its
  example is drawn.
- Startup bundle: large, rarely needed code loads on demand. The emoji list (~500 KB) loads
  with the icon picker (`LazyIconPicker`) or after a note opens (the `:` menu), Mermaid when a
  diagram shows. Check what a change adds to the startup files (`index.html`'s scripts) after
  `nuxt generate`.
- Icons are bundled at build time (no icon API at runtime): use literal `i-lucide-*` names in
  the source so the build finds them.
- Title bar color: `useThemeColor` sets `theme-color` to the page's background (as #rrggbb,
  via a canvas: the palette is oklch) whenever the tone, neutral color or mode changes, and
  remembers it; a head script creates the tag with that color before the first paint.
- Install offer (`useInstallApp`, `InstallAppBanner`, Docs › Install): an inline script in
  the head (`nuxt.config.ts`) keeps Chrome's `beforeinstallprompt`, which can fire before the
  app starts; the plugin `install-prompt.client.ts` takes it over. Safari is detected from the
  user agent (it has no install API); `display-mode: standalone` means installed.
- Keys a browser keeps (⌘N, ⌘T, ⌘W, ⌘⇧T, ⌥⌘← ⌥⌘→): `useWindowKind` says where Tandem runs (a
  browser tab, the app installed from Chrome, or Safari's Add to Dock app: standalone with
  Safari's user agent, which keeps some of them), and `useAppWindow` whether those keys reach
  it (the installed app only); `utils/shortcuts.ts` marks those keys `appKeys`, and `keysHere`
  gives the keys that work here (deduplicated: outside macOS ⌃⌥ and ⌥⌘ are both Ctrl+Alt), for
  Docs › Shortcuts and the calendar. Menus and tooltips pick their key the same way.
- Files left behind (`NoteEditor`'s `followRemovedFiles`, `attachmentNames` in
  `editor/file-chips.ts`): after a transaction that removed content (not a cut, not a
  `setContent`), the note's own attachment names linked before and after are compared; for
  those gone, a confirmation, then `DELETE /notes/:id/attachments/:name` (`vault.deleteAttachment`:
  the file, and the `.assets/` folder once empty; a `note` event with the unchanged hash
  refreshes the side panel's Files). The Files section's own delete deletes the file first, then the
  note page takes its links out: in the editor by `fileDeletedChange` (one change, out of the
  undo history, the file marked deleted: the editor and its history stay, where resetting it
  lost every undo step), elsewhere (Markdown view, a read-only editor) from the Markdown
  (`removeAttachmentLinks`).
- A file is shown from `shownAddress` (`utils/file-versions.ts`): the browser keeps the images a
  window has shown by address, so one that takes a deleted file's name (`image.png`, as pasted
  images are) is shown with `?v=…`. The document and the Markdown keep the plain address.
- Deleted files stay deleted (`DeletedFiles` in `editor/file-chips.ts`): the editor's state
  keeps the names deleted while it is open (the editor marks them after each delete, the Files
  panel through `fileDeleted`; an upload under the same name, or content set from outside that
  links to one, unmarks it). After any new document, a plugin view removes their images and
  chips in a change of its own, out of the undo history. Not in `appendTransaction`:
  prosemirror-history adds a change appended to an undo to the redo branch without mapping the
  undo branch through it, and the next undo's steps would no longer apply.
- Updates reach open windows (`utils/app-update.ts`, plugin `app-update.client.ts`): the app
  compares its Nuxt build id with `/_app/builds/latest.json` at start, on `pageshow` from the
  browser's cache, when the window becomes visible and when the event stream reconnects (an
  update restarts the server), and reloads when they differ, once per build (sessionStorage)
  and after open notes are saved (`useNoteDocument` holds it while changes are pending).
- A window that stops updating (plugin `render-guard.client.ts`, rules in
  `utils/render-failure.ts`): Vue meeting an element moved or removed behind its back
  (`insertBefore … not a child`, a null `parentNode` / `nextSibling`) leaves that part of the
  page out of step for good. Such errors, from Nuxt's `vue:error` hook (the root's
  `onErrorCaptured`, with the component) or uncaught, log one line naming the components
  (innermost first) and show a reload message in plain DOM (Vue is what broke), which waits for
  pending saves (`whenSaved` in `utils/app-update.ts`). The cause is still unknown: it showed
  in the owner's window after page switches, and once on Enter on a selected database.
- The website (`site/`, tandem.w3lt.org): the same Nuxt app built with `TANDEM_SITE=1`
  (`build:site`, `dev:site` on :3012), where a `pages:extend` hook keeps only the landing pages,
  `landing` at `/` and `landing-tree` at `/one-tree` (prerendered, so Caddy serves it as a file;
  the app's build drops both), `runtimeConfig.public.site` skips everything that talks to
  the server (`app.vue`'s loading and events, the update check), and there is no web app
  manifest. Its own build folder and output (`.output-site`), so it builds while the dev server
  runs. `site/Dockerfile` builds it from the repository's root and serves it with Caddy
  (`site/Caddyfile`, :8080); DokWalt deploys it (`site/README.md`). The end-to-end tests serve
  the build as Caddy does (`scripts/serve-site.ts`).
- A note's own window (`composables/useNoteWindow.ts`): `openNoteWindow` opens
  `/notes/<id>?window` with `window.open` (a popup, named after the note, so it opens once).
  The window knows what it is from its first address (`isNoteWindow`, for its whole life); a
  global route middleware (`middleware/note-window.global.ts`) gives every page there the
  `note-window` layout (the page alone, in a `UDashboardGroup`) and puts `?window` back on any
  address that lacks it, so a reload keeps it. There, `PageNavbar` shows the title and
  `SaveStatus` instead of the tabs, the note page has no side panel, and `useTabs` writes
  nothing: localStorage is shared by every window, and this window's copy of the tabs would
  overwrite the main window's. The layout closes the window when its note leaves the tree.
- Landing page (`pages/landing.vue`, `layout: false`, demos in `components/landing/`): CSS
  animations (classes prefixed `landing-`), `v-reveal` (`utils/reveal.ts`) for scroll reveals,
  and `useDemoLoop` for the scripted demos (cancelled on unmount; skipped with reduced motion,
  which shows the final state). Its claims are real: commands and tool names from the CLI and
  MCP server, timings from `bench`.
- One-tree preview (`pages/landing-tree.vue`, demo in `components/landing/OneTreeDemo.vue`): a
  proposal for a future Tandem, not what the app does, so its claims are sketches. Classes
  prefixed `tree-` and `onetree-`; it repeats the `v-reveal` rules, since it can be the first
  page opened.
- File-type icons (attachment chips and cards, the side panel's Files) come from the VS Code icon set:
  `utils/file-icon-map.ts` maps extensions to icons, and `scripts/file-icons.ts` extracts their
  SVG into `utils/file-icons.generated.ts` (committed; regenerate after changing the map with
  `./td pnpm --filter @tandem/web file-icons`). Unknown types get a generic file icon.

## Standalone app (`packages/standalone`)

- `src/main.ts`: `tandem serve --data <folder>` runs `startServer` (`packages/server/src/server.ts`,
  which the Docker entry `main.ts` also uses) on 127.0.0.1; any other command is the CLI.
  `startServer` first waits for its port while another app holds it (`port.ts`): crashing
  would make the login item restart it every 2 s.
- `scripts/build.ts` (via `./td release`): esbuild bundles the entry and its dependencies into
  one ES module, `tandem.mjs` (syntax for Node 22), next to the web app (`web/`), the migrations
  (`drizzle/`), the Chrome extension (`extension/`, built first) and `manifest.json` (version,
  build hash): `dist/tandem/`, which `./td release`
  copies to `app/tandem/` and checks with `scripts/smoke.mjs` on Node 22.16 and the version
  in `app/node.env` (Docker images): start, create a note, search it, load the web app. No Node
  inside (it was ~45 MB per platform): the computer's runs it, or one the installer downloads.
  `nodeSupported` (`runtime.ts`) is the requirement, Node
  22.16+ but not 23 (`setReturnArrays` in node:sqlite); `main.ts` refuses others, and
  `install.sh` checks the same.
- `src/runtime.ts`: the app folder (`~/Library/Application Support/Tandem/`, `~/.local/share/tandem/`,
  or `TANDEM_HOME`) holds the live databases, the settings and the installed app (`app/`). The
  built app finds its files next to `tandem.mjs` (its manifest says it's built); run from the
  repository, it uses the packages' own.
- `src/settings.ts`: `install.env` in the app folder (notes folder, port; shell syntax, as the
  installer sources it). `tandem serve` reads it: by hand, after its arguments and the
  environment; as the login item (`XPC_SERVICE_NAME` is its label), before them, since it holds
  the folder chosen in Settings. One live database per notes folder
  (`databases/<hash of its path>.db`): switching folders never mixes their ids and history; a
  folder's first one is restored from its backup, and the single `tandem.db` of 0.1 becomes
  the current folder's.
- Switching folders (Settings): `api/index.ts` exposes `GET/PUT /notes-folder` and
  `GET/POST /disk-folders` (`folders.ts`: listing and checks); whoever starts the server passes
  a `NotesFolderControl`. The standalone app's saves the choice and exits; launchd restarts it
  (`KeepAlive`, `ThrottleInterval` 2 s) on the new folder. Without one (Docker, development),
  the folder is read-only.
- `app/` (committed): `tandem/` (the built app, rewritten by `./td release`), `install.sh`,
  `get.sh` (a shim) and `node.env` (the Node it may download: version and SHA-256 of the four builds, from
  nodejs.org's `SHASUMS256.txt`, written by `./td node-pin`). The installer picks Node
  (`TANDEM_NODE`, the installed launcher's, the `PATH`'s, then its own in `<app folder>/node/`;
  kept by full path since the login item has no shell `PATH`); with none, it asks on the
  terminal (`/dev/tty`: Enter is yes, Ctrl-D no) or follows `TANDEM_INSTALL_NODE`, then
  downloads with `curl` (which honors `HTTPS_PROXY`; `TANDEM_NODE_MIRROR` replaces nodejs.org),
  checks the SHA-256 and keeps `bin/node` and its `LICENSE` only (about 117 MB on macOS). Then
  it copies the app into the app folder (`app.new`, swapped in
  once the running version stops), writes the `tandem` command (a launcher: that Node, with
  SQLite's experimental warning silenced on 22, running `tandem.mjs`), picks the port (free, or this Tandem's own: `curl` exit 7 means nothing listens; `lsof` names the
  app in the way), writes
  `install.env`, and registers the service, which runs `tandem serve` alone
  (`~/Library/LaunchAgents/app.tandem.plist`, or `~/.config/systemd/user/tandem.service`).
  On macOS, when that login item is registered and its plist unchanged (an update), it stays:
  the files are swapped and `launchctl kickstart -k` restarts the app, since each
  `bootstrap` makes macOS notify a new login item. `TANDEM_SERVICE_LABEL` names another one (a second instance, tests).
- The welcome note (`src/welcome.ts`): `startServer({ welcome: true })` (the standalone app;
  `main.ts` with `TANDEM_WELCOME=true`, as `compose.yaml` sets) calls it after reconciling.
  `.tandem/welcomed` is written first, whatever the folder holds, so the check (no node, nothing
  in the trash) happens once per folder. It uses the vault's own methods (pages, icons, a
  database whose first, empty row is filled, then the note's content naming it), as "tandem".
  A web unit test round-trips its Markdown through the editor.
- The one-line install (README › Install): `curl` of GitHub's archive of `main`, piped into
  `tar` in `/tmp`, then `sh /tmp/tandem-main/app/install.sh`. The installer knows it was run that
  way from its folder (`/tmp/tandem-main/app`): its messages then show the command (via
  `again`), and it removes that folder when done (sh reads the script from an open descriptor,
  so it can). Questions still work in a pipe: the installer reads them from `/dev/tty`. The web
  app shows the command from `utils/install-command.ts`. `app/get.sh`, the command published with
  0.5.1 (fetched from raw.githubusercontent.com), only runs the same steps.

## CLI (`packages/cli`)

`cli.ts` parses arguments (`node:util` `parseArgs`) and calls the API with the typed client
(databases: columns and values by name, through `cellsByName` and `rowsByName`);
`run()` takes its input and output as parameters, so tests run it against an in-memory app.
It is part of the standalone app (the `tandem` command). In Docker it is installed as
`/usr/local/bin/tandem` in the image; `bin/tandem` on the Mac runs it with
`docker compose exec` and streams host files through standard input.

## Chrome extension (`packages/extension`)

Manifest V3, its scripts bundled by esbuild (`scripts/build.ts`, into `dist/`; they use
`@tandem/shared`), its pages plain HTML and CSS (`static/`), its version the app's. It is loaded
unpacked (Developer mode): from the installed app's `extension/` folder, which an update
replaces (Chrome reads it again when it restarts), or from `dist/` in development. Its `key` (a
public key; the private one isn't kept: no packed extension) fixes its id, so its origin, which
the server trusts (`EXTENSION_ORIGIN`). With host permissions on localhost and 127.0.0.1 only,
its requests need no CORS.

- `tandem.ts`: the API client (status, list, lookup by address, search, create into the inbox
  note, change), its errors as `offline` (nothing answers), `off` (`bookmarks_off`) or `error`;
  a create answered with a 200 is the page's existing bookmark.
- `popup.ts`: the active tab (`?tab=<id>` when opened as a page: tests), its description read in
  the page (`chrome.scripting`, `page.ts`'s `readDescription`, self-contained), its favicon from
  the tab (a `data:` URL) or Chrome's `_favicon` service (a PNG without a `Content-Type`:
  recognized by its bytes); an existing bookmark is edited. Saving
  is a message to the service worker (`SaveMessage`): the popup closes once it's received, as
  its own requests would stop with it.
- `background.ts` (service worker): the ✓ badge on bookmarked pages (looked up when a tab is
  activated or loads, and set at once when the popup saves: a ! if the save fails), the saves, and the address bar's `tb` keyword
  (`chrome.omnibox`: Tandem's search, its `<mark>`s as `<match>`).
- `options.ts`: Tandem's address (`chrome.storage.sync`), checked when saved; and importing
  Chrome's bookmarks (`import.ts`): the `bookmarks` permission is optional
  (`chrome.permissions.request` on the click, not asked at install), `chrome.bookmarks.getTree`,
  each favicon from `_favicon` (8 at a time; Chrome's generic one, what it gives for
  `tandem.invalid`, left out), then one request.
- Tests: units for the client, the page helpers and the import; `packages/web/e2e/extension.spec.ts` loads
  the built extension in Chromium (a persistent context, `channel: 'chromium'`) against the test
  server.
