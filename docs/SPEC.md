# Tandem — product specification

The reference for what Tandem does and why. It was agreed with the owner before the first
build (October 2026). When the code and this document disagree, fix one of them in the same
change: this file describes the intended behavior, `docs/architecture.md` describes how it is
built.

## Purpose

A local, single-user note-taking app whose notes are written both by the owner (in a rich
editor) and by coding agents (through a CLI, an MCP server, or by editing the Markdown files
directly). It runs on one computer and stores everything in one configurable folder, typically
inside OneDrive so that it is backed up and synced.

## Installation

- **Standalone** (the default): a JavaScript app (about 11 MB) run by Node **22.16 or later,
  not 23** (none is bundled in the repository). The installer uses the computer's when it fits
  (`TANDEM_NODE`, then the one the installed version runs on, then the `PATH`'s), asking
  nothing; otherwise it asks whether to download one for Tandem only (nodejs.org, the version
  and checksums of `app/node.env`, into the app folder, never on the `PATH`): a download that
  fails or doesn't match the checksum is refused, and the installer says how to install Node by
  hand (behind a company proxy). Without a terminal (an agent), it downloads only with
  `TANDEM_INSTALL_NODE=1`; a Node it downloaded and that no longer fits is replaced without
  asking. The app is in the repository (`app/tandem/`), so downloading it (a ZIP from GitHub,
  on any computer) is enough; GitHub releases only carry notes (their source archive holds
  the app). **One command** installs it:
  `curl -fL https://github.com/ddahan/tandem/archive/refs/heads/main.tar.gz | tar -xz -C /tmp && sh /tmp/tandem-main/app/install.sh`
  downloads GitHub's archive of `main` (whose `app/tandem/` is the latest release's: it is only
  rebuilt for a release), unpacks it in `/tmp` and runs its installer, which then removes it,
  and shows that command for updating and uninstalling (`--uninstall` at its end). It only
  reaches github.com and codeload.github.com, never raw.githubusercontent.com, which company
  proxies often block. `app/get.sh`, the command published with 0.5.1
  (`curl … raw.githubusercontent.com/…/app/get.sh | sh`), does the same. `app/install.sh` installs it
  with no admin rights (macOS and Linux), and with no network when Node is there: it finds
  Node, asks for the notes folder, starts it at login (a
  LaunchAgent on macOS, a systemd user service on Linux; restarted if it stops) and opens the
  app. Running it from a newer download updates it (the notes folder is remembered), and open
  windows switch to the new version by themselves (after saving what's being typed); on macOS an
  update keeps the login item as it is and only restarts the app (registering it again made
  macOS show a "Login Items" notification); `--uninstall`
  removes it (with a Node it downloaded) and never touches the notes. Port 3864 by default, or the next free one when
  another app uses it (said); it then stays (the installed app's address), except that an
  update moves an install on 3000–3020 (the default before 3864, often taken by dev servers)
  to the default, unless `TANDEM_PORT` is set, and says the new address. An update or a
  `TANDEM_PORT` whose port another app uses stops before changing anything, naming the app.
  Started while another app holds its port, Tandem waits for it (logged once) instead of
  failing.
- **The welcome note**: on its first start on a notes folder that never had notes (none, none in
  the trash), the app writes "Welcome to Tandem" (👋), by "Tandem" (so the authorship view has
  something to show): five things to try as to-dos, a tip, a diagram, the command that
  connects Claude (at this Tandem's address) in a collapsible section, a page inside it
  (Scratchpad ✏️, with a rocket to find with a typo) and a small database (Things to try).
  Only once per folder (a marker in `.tandem/`): deleted, it never comes back, and a folder
  that had notes never gets one. The standalone app and Docker (`TANDEM_WELCOME=true`) ask for
  it; the dev servers and tests don't.
- **Docker**: `./td start` from a clone of the repository (the developer's setup).
- Both use the same notes folder layout; switching between them only takes pointing the new
  one at the same folder (its database is restored from the folder's backup).
- **Settings › General › Notes folder** shows the folder in use. In the standalone app (run as the login
  item), "Change…" opens a folder picker drawn by the app (the server lists folders: a browser
  can't): places (Home, Documents, iCloud Drive, OneDrive…), the path, subfolders, "New
  folder", a path field, and "Show hidden folders" (⇧⌘., as in Finder: folders whose name
  starts with a dot). iCloud Drive lists, as Finder does, the apps' iCloud folders after the
  user's own (NotePlan, Pages…: named after the app, marked "app"), which live elsewhere on
  disk (`Mobile Documents/<app>/Documents`); empty and internal ones are left out. It says what the selected folder holds (Tandem notes, whose history
  and tags come along; Markdown files, which become notes; nothing) or why it can't be used
  (the home folder or the disk itself, Tandem's own folder, missing, not writable). Switching
  saves the choice and restarts the app's server on it (a few seconds), then the app reloads;
  nothing is moved or copied. Each folder keeps its own database. With Docker, or when started
  by hand, the folder is shown read-only, with how to change it.

## Storage

- **Notes are plain Markdown files** (GFM), without front matter: nothing in a file that a
  human or an agent did not write. The tree in the app is the folder tree on disk.
- **Everything is a page; a page can have child pages** (Confluence style): `Projects.md` and
  its children in `Projects/`. A page without content but with child pages shows as a folder
  (folder icon, unless it has its own), and is one on disk (a plain `Projects/`, no `.md`); so
  does a new folder (New folder, in Organization), empty until pages go in it. Writing in it makes it a page (its `.md` is created); erasing all
  of a page that has child pages makes it a folder again (its `.md` deleted, its text kept in
  history). A blank page without child pages stays a page (an empty `.md`). Opening a folder
  shows "Write here to turn this folder into a note, or drop files to keep them in it.", the
  list of its pages and its files (below). Any plain folder on disk is such a page.
- **A folder holds files, as in Finder**: any file directly in a folder on disk (not a page's
  `.md`, nothing hidden) is one of its files, whoever put it there (the app, Finder, an agent).
  Added to a folder (dropped on its page or its row in the tree, pasted, picked with Add files),
  a file stays in the folder: no note is made, nothing links it. A folder with files and no
  pages has its own icon in the tree (a stack of files). Its page shows its files instead of
  the editor (see Folders of files, in Organization); writing in a folder (an agent appending
  to it) makes it a note, and its files become the note's attachments; erasing all of a page
  that has child pages makes it a folder again, and its attachments the folder's files. A
  page with no text holding files (its `.md` empty) is a folder of them too: its `.md` is
  deleted and its files move into its folder, when it is opened and at start-up (not while
  its text is being erased: the editor stays). A blank page holding nothing stays a page. A
  Markdown file can't be one of a folder's files (in a folder it is a page).
- **Attachments** of `Note.md` live in `Note.assets/`, next to it, and are referenced with
  relative paths (`![](Note.assets/diagram.png)`, `[report.pdf](Note.assets/report.pdf)`).
- **Structured data lives in SQLite**: stable note ids, tags, creation and update dates, tree
  order, history metadata, line authorship, settings, databases (their columns, view and
  rows: a note only has a block naming one, see Databases) and bookmarks (see Bookmarks). The live database is in the app's own
  folder (`~/Library/Application Support/Tandem/` on macOS) or on a Docker volume, never inside
  OneDrive (SQLite and file sync don't mix). About a minute after
  any change, and on shutdown, a consistent copy is written to `<data>/.tandem/tandem.db`;
  it is restored automatically when the local database is missing. That copy is not a
  backup (it is in the same folder): see Backups.
- **External edits** (an agent editing a file, Finder moving one) are picked up by a file
  watcher. A file that disappears and reappears elsewhere with the same content keeps its
  metadata (a move). Writing through the CLI or MCP server is preferred: it keeps authorship.
- **Single computer**: one instance of the app uses a data folder at a time.
- With Docker, OneDrive's "Always keep on this device" must be enabled on the data folder
  (Docker can't read online-only placeholders); the standalone app reads them like any app.

## Editing

- WYSIWYG editor (Nuxt UI Editor, built on TipTap) that reads and writes Markdown; a raw
  Markdown mode is available but secondary: numbered lines (wrapped lines keep one number);
  hovering it shows a small copy button (top right), as on code blocks.
- **Markdown the editor can't show** (HTML comments; raw HTML other than `<br>`, `<img>`,
  `<details>`/`<summary>`: its tags go, its text stays) would be lost at the first edit in the
  editor. So a note containing some opens read-only, with a red message naming the lines and
  two choices: "Edit Markdown" (the Markdown view) or "Edit anyway" (the loss accepted for
  this content). The message's line numbers are links to the lines in the Markdown view, where
  their numbers are red. In the Markdown view, the same message and a red border appear as it is
  typed, and the view won't switch to the editor ("Open the editor anyway" does). Rewrites
  that keep everything (`*` bullets as `-`, `__` as `**`, padded tables, renumbered lists) don't
  count.
- **Autosave** in the background, about half a second after typing stops; a discreet status
  shows "Saving… / Saved". Nothing to click.
- Formatting: headings, bold/italic/strike/inline code, links, lists, task lists, quotes,
  code blocks with syntax highlighting and a copy button, Mermaid diagrams (read mode shows
  the diagram only; edit mode, toggled per diagram, adds its code above it), callouts
  (`> [!NOTE]`, `> [!TIP]`, `> [!WARNING]`…), collapsible sections (`<details>`), horizontal
  rules, emojis (`:shortcode:` and a picker), tables (see Tables), a `/` slash menu and a
  floating toolbar.
- **Inline code and links end where they end**: Enter at the end of inline code starts the new
  line (or item) in plain text; → at the end of a line ending with inline code or a link goes
  on to the next line at once, typing nothing (it used to type a space first: the first press
  seemed stuck); a backtick typed at the end of inline code leaves it, as Markdown's closing
  backtick would (what's typed next is plain; ⌘E toggles it too), and a space typed after a
  link ends it.
- **Empty lines** between blocks are kept as they are: one empty line in the editor is one
  empty line when the note is opened again, two are two. Each is written `&nbsp;` alone on
  its line (Markdown has no empty paragraph; any Markdown viewer shows it as an empty line).
  Empty lines ending the note aren't saved (the editor keeps one there after a final list or
  table, to type below it). Blank lines written elsewhere show as the editor reads them (an
  extra blank line between two blocks is one empty line) and are then kept the same way.
- **Lists**: each level of a list has one kind, and any level can have any kind (a to-do list
  under a bullet item, bullets under a to-do…). A list marker (`- `, `1. `, `[ ] ` or `[] `)
  typed at the start of an item, the slash menu, the toolbar or ⌘⇧7/8/9 change the kind of the
  cursor's level, keeping its text (the same kind again turns the item back into a paragraph);
  the level's own marker typed there is absorbed, and `[x] ` / `[ ] ` set a to-do's box. Keys
  move an item one level at a time, the same whatever the kinds: Tab goes under the item above
  (into its sub-items, taking their kind; a first item stays), the line alone: its own
  sub-items stay where they are, right after it in its new level (of that level's kind); Shift+Tab, Enter in an empty
  item and Backspace at the start of an item go one level out, taking that level's kind (the
  items after it become its sub-items; from the top level, a paragraph); Backspace at the start
  of a paragraph after a list joins the list's last line; Delete at the end of a line brings its
  first sub-item one level up, then joins it. A new to-do is unchecked; a done one is struck
  through, not its sub-items. Empty items aren't saved (Markdown can't keep them), and what's
  saved reads back the same, in any nesting.
- **Moving blocks**: a handle (⋮⋮) left of the block under the pointer drags it anywhere in the
  note: paragraphs, headings, tables, code, callouts, and list items one by one (with their
  nested items; into another list, they take its kind). For bullet and numbered items the
  handle sits left of the marker, never over it. Callouts and tables move whole: the blocks
  inside them have no handle. The handle jumps from block to block (no sliding: it lagged).
  Moving keeps each line's author.
- **Backspace in an empty first line** (with blocks after it) removes it.
- **Images** display inline and can be resized (saved as `<img src="…" width="…">`); a
  selected one is framed (the image only, its resize dots on the frame). Resizing keeps its
  proportions, and so does a column narrower than its width (it shrinks, its height with it).
  A double click shows it full screen (as the side panel's Files does).
- **Files**: drop or paste a file anywhere in a note: it is copied into the note's `.assets/`
  folder and inserted at the drop point: an image, or a link to the file, alone on its line
  (a card) in an empty line or at the end of one, in the sentence (a chip) in the middle of
  one. Files over 10 MB ask for confirmation first. No maximum size. An image copied from a web
  page (Copy image) is pasted as a file too, never as a link to the site's own. A file that
  takes the name of one deleted shows itself at once, never the old one.
  - **File cards**: a link to an attachment alone in its paragraph (spaces aside) is shown as
    a card, as a bookmark card (see Interaction patterns): the file's picture, big (an image
    itself or a PDF's first page, drawn once the note is shown, with its type's icon small over
    its bottom right corner; or the icon of its file type, from VS Code's icons), the link's
    text as its title, and under it the file's name (its kind, `PDF`, when the title is the
    name), size and last change (French formats). The Markdown stays a plain link; a new card's
    title is the file's name. A click anywhere on it selects it (framed) and opens its menu,
    also on its ⋯ button: Preview (Space), Open in a new tab, Download, Rename (F2), Remove
    from the note (⌫). A double click previews it. Rename selects the title, edited in place
    (no text toolbar); Enter or Esc ends it, the card selected again.
  - **Preview** (as macOS's Quick Look), full screen with the title and the file's name and
    size: an image as large as the window lets it be, a PDF in the browser's viewer (pages
    scrolled, zoomed, searched), a video or a sound with its player, a text file (code, CSV,
    JSON…) as text (its first megabyte). Other files say they can't be previewed, with a
    download button. Esc, Space or the close button closes it; its buttons download the file
    or open it in a new tab.
  - **File chips**: a link to an attachment among other text is a chip (the link, with the
    icon of its file type, or a generic one). A chip is a button: clicking it opens the file
    in a new tab (the browser shows PDFs, images, videos and text, and downloads other
    files).
- **Tables** (GFM, in the note: no merged cells, inline content only): `/Table` inserts one,
  three by three with a header row. A grid, with a database's keys (see Interaction patterns ›
  Grids). Its header row is its columns: it stays first (no row goes above it, and it isn't
  moved, duplicated or deleted). While the cursor is in it, a toolbar above it adds a row or a
  column after the cursor's, toggles the header row, and deletes the row, the column or the
  table. A line in a cell (Shift+Enter) is written `<br>`.
- **Databases**: next to tables, `/database` inserts a database: a table
  whose rows and typed columns (text, number, money in euros, date, checkbox,
  choice, multiple choices) are kept in Tandem, not
  in the Markdown. The note only has a block naming it (` ```database ` with `id: …`); the
  data is safe in the database and its backup copy. A grid, with a table's keys (see
  Interaction patterns › Grids): cells are edited in place, a value saved as its cell is left
  (Enter, Tab, an arrow, a click elsewhere), Escape putting the saved value back first; in a
  date, ↑ / ↓ change the part, ← / → leave it from its first or last; text wraps,
  Shift+Enter starts a new line, and the row grows with it; dates typed day, month, year, or picked in a calendar whose weeks start on
  Monday, shown `17/10/2026`; numbers French; amounts in euros (`1 234 €`, kept to the cent;
  as soon as one amount of a column has cents, every amount of it shows two decimals,
  `1 234,00 €`, so that a column's amounts always look alike); choices picked in a menu;
  multiple choices picked in a menu that stays open, with a search, and saved when it closes
  (shown as tags, in the column's order; one without a color as an outlined tag); typing a
  name that isn't a choice offers to create it (added at the end of the column's); a value of the wrong
  type is refused). Columns have a width for their type (the first one wider) until dragged
  from the edge of their heading; the width is saved with the database, and a double-click on
  the edge resets it. A database wider than the page's text makes the page full width while
  the note is open (the ⋯ menu's width toggle then says so); wider still, it scrolls sideways.
  The table is as wide as its columns, an "Add a column" + right after its header. A row's
  buttons show before it on hover (or while one of its cells is being edited), out of the Tab
  order: + inserts a row right below it, the cursor in its first cell (⌘↵), × deletes it at
  once (⌘⇧K; ⌘Z brings it back). "New row" adds one at the end. Rows move among the rows
  shown (rows hidden by the filters keep their place); a sorted database says it must stop
  being sorted first. Each column's menu renames it, changes its type (values converted when they can be; a column
  becoming a choice list takes its values as choices, separated by commas for multiple choices;
  between one choice and multiple choices, the choices stay and a cell keeps its first one), edits choices, sorts, filters, moves
  and deletes it (at once: ⌘Z brings it back with its values). Its choices are edited one per
  line (Enter adds the next one; arrows move one, × removes it), each with a color picked
  from nine (none by default): a choice with a color shows as a tag of that color in cells
  and menus, one without as plain text; a renamed choice keeps its color. A choice list can require a value ("Allow empty" unchecked in its choices):
  new rows then start with its first choice, empty cells take it at once, and a cell can't
  be emptied. The sort and the filters (every condition must match) are saved with the
  database, so everyone, agents included, sees the same view; a condition applies once it has
  a value (a new one hides nothing while it is written). A page can have any number of
  databases; they go to the trash with their page and come back with it. Removing a block
  keeps its database (undo brings it back); pasting a block elsewhere shows the same
  database, not a copy. A block whose database is gone says so. A note that starts with a database
  doesn't show it selected (framed) when opened: only a click, the keyboard or the block
  handle select it (bookmark cards alike). A database shown again (its note
  reopened) appears at once as it was last seen, then updates if it changed meanwhile.
- **Databases** (the side panel's Items): the databases the note shows, in order, with their
  row counts; a click scrolls to one.
- **Files** (the side panel's Items): the note's attachments, with their size, managed as in
  Finder. No drop zone: files are dropped on the note; the section's + (and "click here" in its
  empty line) opens the file picker, and picked files are attached and added at the end of the
  note. Clicking a file the browser can show previews it full screen (see File cards: Preview;
  an image as a double click on one in the note, a small one at its own size), with its name
  and size; a click around an image closes it too. Other files open in a new tab. Several are
  selected as pages are in the tree (Several at once, in Interface: ⌘-click, ⇧-click, ⌘A; one
  selected counts here); an action on a selected file acts on all of them. Each file has a
  menu (its ⋯ on hover, in place of its size, or a right-click): Preview (Space), Open in a new
  tab, Download, Rename (↵ or F2), Cut (⌘X), Copy (⌘C), Paste (⌘V, files on the pasteboard), Delete
  (⌘⌫); a selection's: Download, Cut, Copy and Delete N files. ↑ ↓ go from file to file.
  - **Rename** renames the file itself, edited in place (its name selected without its
    extension), refused when the note has a file of that name: the note's links and images
    follow it at once (a link whose text was the file's name takes the new one), outside the
    undo history (as a deletion: links to the old name can't come back).
  - **Cut, copy and paste** (see Pasteboard in Interaction patterns): files cut or copied are
    pasted in another note's Files (⌘V on a file, its menu, or the section's paste button, there
    while files are on the pasteboard, its tooltip saying what it does), its text, or on its row
    in the tree (⌘V, or "Paste 2 files into “Title”" in its menu, before the pages' paste).
    Pasted in the Files or the tree, they are linked at the end of the note, as picked files are
    (by its open page, when it is open), and in the Files selected. A copy
    keeps the file's name (numbered, `a 2.txt`, when taken; `a copy.txt` in its own note). Cut
    files move: they leave their note, with their links and images.
  - **Dragged onto a page of the tree**, files (the one dragged, or the selection it's in) move
    to that note, as when cut and pasted there; ⌥ held copies them. A drop on their own note
    does nothing. Into a folder, files are neither linked nor make a note (they are its files).
  - **Pasted in a note's text**, a file card, chip or image of another note (copied there with
    the text, or from that note's Files or a folder's, which puts its links on the clipboard) is copied into
    this note's `.assets/` (moved, when it was cut), and what was pasted links to the note's own
    file: a note only links to its own files.
- **Removing a file's last link** (its chip or image deleted from the note, by a key, an
  undo…; not a cut, pasted back elsewhere) asks whether to delete the file too: "Delete the
  file" deletes it for good (undo doesn't bring it back), "Keep it" leaves it in the Files
  panel. A file linked again meanwhile stays. Only the note's own attachments.
- **Deleting a file from the side panel's Files**: Delete in its menu (or ⌘⌫), for any file,
  linked from the note or not (a file kept when its last link went), or for the files selected,
  asks once, then deletes them for good, and their links and images leave the note at once,
  leaving no empty line. That isn't an undo step: ⌘Z goes on with what was typed before it.
- **A file deleted for good doesn't come back** while the note is open: undo (⌘Z), redo or a
  paste that would bring back one of its images or chips brings back the rest of the change,
  not them (an undo that only took the file out then changes nothing visible, and the next one
  goes on). Nothing is left to show a broken image after a reload. A file uploaded again
  under the same name is a new file: it stays. Content changed from outside (the file on
  disk, an agent) that links to a deleted name is kept as it is.
- **Links between notes**: `[[Note title]]` (or `[[Folder/Note title]]` when titles are
  ambiguous), with autocomplete when typing `[[`, a backlinks panel, and automatic link
  updates when a note is renamed or moved. A link to a note that doesn't exist yet looks
  different (muted, a "new file" icon, a copy cursor), and clicking it offers to create the
  note; it turns into a normal link as soon as the note exists.
- **Conflicts**: if a note changes on disk while it is open, it reloads live when there are no
  unsaved edits; otherwise a banner offers "Keep mine", "Take theirs" or "Compare".
- **A window that stops updating** (the app's view loses track of the page: blank content,
  clicks that do nothing): a message at the bottom says so ("This window stopped updating.
  Your notes are saved.") with Reload, which waits for open notes to be saved (5 seconds at
  most; then the browser asks before leaving), and the console names the components it
  happened in. Shown once; other errors don't show it.

## History and authorship

- A snapshot of a note is kept at the end of each editing session: after 30 seconds without
  saves, or as soon as another author writes. Snapshots are Markdown files in
  `<data>/.tandem/history/<note id>/`; their metadata is in SQLite.
- The **History** view (a button of the note's bar, next to Authorship) lists versions by day
  (time, author, size); the one picked shows beside them, rendered, with "Compare with
  current" (a diff against the current version) and "Restore this version" (restoring is
  itself a new version, and the editor shows it). Old versions are thinned out: all
  are kept for 7 days, then one per day for 3 months, then one per week.
- **Line authorship**: every save records its author: the owner (from the UI), an agent
  (named by the CLI `--author` or `TANDEM_AUTHOR`, or by the MCP connection), or
  `external` (a direct file edit). Lines keep the author who last changed them, like
  `git blame`; moving lines (a dragged block, renumbered list items) isn't changing them.
  An "Authorship" view shows each block with its author's color, author and
  date. A paragraph edited by two authors belongs to the last one.

## Organization

- Sidebar tree of pages, with drag and drop to reorder and move, and the usual actions (new
  page, new page or folder inside, rename, cut, copy, paste, duplicate, delete) in each row's
  menu: its ⋯ button, or a right-click on the row (below the rows: new page, new folder,
  paste). A click on a row opens its page (a folder too) in the
  preview tab, a double click in a tab of its own (see Tabs); its arrow expands it. Renaming is
  F2 or the menu. The "+" above the tree makes a page. The Pages section folds (remembered); making a page unfolds it. A new page opens with its title selected, however it was
  created (button, menu, shortcut): typing replaces it.
- **Open folders**: the arrows work as in Finder (→ opens a folder, or goes to its first page; ←
  closes it, or goes to the folder above). A folder opened by hand stays open until closed. The
  tree opens the folders above the page open; those it opened itself close again once another
  page is opened from outside the tree (search, a link, a tab), never while the tree has the
  focus (rows don't move under the pointer or the keys). "Collapse all" (above the tree, while
  a folder is open) closes them all. Remembered.
- **One folder open at a time** (Settings › General; on by default): opening a folder closes
  every other one but those it is in, and so does opening a page from outside the tree (only its
  folders stay open). Off, folders stay open as above.
- **Focus on a folder**: "Show only its pages" in the menu of a folder (or a page with pages),
  or ⌥→ on its row, shows only what is inside it, with a breadcrumb above: ↑ (or ⌥← on a row)
  goes up one level, a folder of the breadcrumb goes to that level, the folder's own name opens
  it, × shows all the pages again. Rows dropped on ↑ or on a folder of the breadcrumb go there,
  dropped below the rows into the folder. The "+" makes the page in that folder. Remembered;
  gone with the folder (deleted, to the trash). The page open may be outside it: the tree
  doesn't move for it.
- Above a note's title, the pages it is in (a small breadcrumb, each a link; none for a page at
  the top): the tab says which page this is.
- Tags on notes (stored in SQLite), when tags are on (Settings › Features; off by default).
  A daily note doesn't offer to add tags (tags it already has still show).
- Icons: every page has one, the default page icon until it is given an emoji or an image
  (from the computer): from the note page (click the icon left of the title) or the tree's
  menu; "Use the default icon" goes back. The picker searches emojis or shows
  one group at a time, chosen from tabs (line icons, not emojis), its name above its emojis.
  Shown in the tree, the
  breadcrumb, the note page, search results and Home. Stored in SQLite (images in
  `<data>/.tandem/icons/`), never in the Markdown.
- **New folder**: the folder button above the tree (in the folder focused on), "New folder
  inside" in a row's menu, or "New folder" in the tree's own (a right-click below the rows): an
  empty folder named "New folder", its name edited in place (selected: typing replaces it).
  It is a folder on disk until written in (as any folder). ⌘Z takes it back (to the trash).
- **Folders of files** (see Storage: a folder holds files): a folder's page shows its files
  below its pages, as Finder shows a folder: as icons (images and PDFs as thumbnails, their
  kind's icon on their bottom left corner, other
  files by kind; the name, size and date on hover) or as a list (name, date modified, size,
  kind), its column titles sorting it (again: the other way round). Sorted by name, kind, date
  modified or size (the Sort menu: ascending or descending; date and size start with the
  newest and largest); the view and the order are remembered for every folder. Above them,
  how many files and their size, Sort, the view, Paste (files on the pasteboard) and Add
  files. A click selects a file (⌘-click, ⇧-click and ⌘A select several; a click beside them,
  or anywhere outside them, lets go), a double click previews it (or opens it in a new tab, when the browser can't show
  it); the arrows go from file to file as they are laid out (⇧ adds to the selection). Each
  file has the menu, keys, renaming, cut, copy, paste, deleting and dragging of the side
  panel's Files (in Editing); pasted, added or dropped files are selected. Files dropped from
  the computer, or from a note's Files (moved; ⌥ copies), go in the folder. Empty, the folder
  offers a place to drop them ("Drop files here, or click to add them") under its editor. A
  folder has no Files in its side panel: its page shows them.
- **Cut, copy, paste and duplicate** (as in Finder; see Pasteboard in Interaction patterns): ⌘X
  or ⌘C on a row (or the selection it's in), or Cut and Copy in its menu, put the pages on the
  pasteboard; ⌘V on a row (or Paste in its menu: "Paste page inside", "Move 2 pages here"…)
  pastes them inside it when it holds pages (a folder), otherwise right after it; below the
  rows (the tree's menu), at the top or in the folder focused on. A paste into itself (a page
  into its own pages) is refused. Pages cut are dimmed until pasted, which moves them (one step
  of the undo history, as dragging). Pages copied are pasted as copies: each with its pages,
  attachments, tags, icon and databases (copies of its own, not the same ones), its lines
  keeping their authors, its history starting from the copy, the links to the original still
  leading to it. A copy in the same folder is "Title copy" ("Title copy 2" for the next one, a
  copy of a copy too), elsewhere it keeps its title (numbered when taken). ⌘D (Duplicate) copies
  the row (or the selection) right after itself. One copy opens (previewed); several are
  selected. Copies are one step of the undo history: ⌘Z sends them to the trash.
- **Favorites** (Settings › Features; off by default): a section above the pages, of shortcuts
  to pages and folders (each with its icon; no child pages under them): the pages stay where
  they are in the tree. A page or folder (or several selected) is added by dragging it onto the
  section, where it is dropped (before or after a favorite, or at the end), or with "Add to
  favorites" in its menu (the tree's, the note's ⋯); "Remove from favorites" there takes it out.
  Favorites are dragged to reorder them, as pages. A click opens one in the preview tab, a
  double click (or ↵) in a tab of its own, as in the tree; its menu (⋯, or a right-click) opens
  it in a tab or window, moves it up or down (⌥↑ ⌥↓) and removes it (⌘⌫: the page stays). The
  section folds (remembered); empty, it says how to add one. A favorite in the trash isn't
  shown, and is back in its place once restored; deleted for good, it is gone. Turned off, the
  favorites are kept for when it is back on. Changing them isn't a step of the undo history (a
  setting).
- Nothing else (no templates for now).

## Search

- One search: the `Cmd+Shift+F` palette (also the sidebar's search button, the Home page's Search
  button, and tags on Home, which open it filtered on the tag), over note titles, note text and
  attachment file names, and bookmarks when they're on (a group of their own, under the notes,
  "Used 3 times" beside those used more than once; picking one opens its website). With an empty query it lists recent notes and the search
  syntax.
- Prefix matching while typing, accent-insensitive (`ete` finds `été`), typo-tolerant (a
  word without matches is replaced by the closest known word, with "Showing results for…"),
  quoted phrases, and filters: `tag:<tag>`, `in:<folder>`, `-word` to exclude. With tags off,
  `tag:` still filters but isn't among the tips.
- Ranking: title matches first, then body (BM25), with a small boost for recent notes;
  snippets highlight the matched words.
- No search inside attached files.

## Undo and redo

- ⌘Z undoes and ⌘⇧Z redoes (Ctrl+Z, Ctrl+Shift+Z or Ctrl+Y elsewhere) anywhere in the app,
  in one history, in the order things were done: a note's text, its databases (values, rows
  added, moved or deleted, columns, title, sort, filters, widths), pages (made, renamed, moved,
  moved to the trash, tags, emoji icons) and bookmarks (made, edited). Typing in a note
  then changing a database: ⌘Z undoes the database change first, then the typing.
- A text field being typed in (a cell, a title) undoes its own typing first; once its text is
  as it was when it got the focus, ⌘Z goes to the history.
- Undoing puts back only what the step changed: what an agent changed since stays. A step
  undone in another note than the one shown says so in a message. A step that can no longer
  be undone (its page deleted for good) says so and is skipped.
- Not in the history, so they still ask first: deleting forever, emptying the trash, deleting
  a bookmark (it removes its cards from notes), settings. A replaced image icon can't come
  back either.
- The history lives in the app's memory: a reload starts a new one. A note's text steps go
  when its tab is closed (its editor's history goes with it).

## Backups

Turned on in Settings › Features › Backups, set up in Settings › Backup (the installed app only:
its secrets need the macOS Keychain; in Docker and development the switch is disabled and says
why). Docs › Backups explains it all to people; this is the behavior.

- **Off by default**, and entirely off when turned off: no backup, no check, nothing sent, and
  no Backup tab in Settings (its address says to turn backups on in Features). The settings,
  credentials and key are kept for when it is back on. The switch is kept with backups' own
  settings (`backup.json`), not with the workspace's.
- **What**: the whole notes folder (with `.tandem`: history, trash, icons; not `.DS_Store`) and
  a fresh, consistent copy of the database, in one file, with a manifest of every file's size
  and SHA-256.
- **Where**: an S3-compatible bucket of the owner's (endpoint, region, bucket, folder in it,
  `tandem` by default; https only, except a storage on this Mac). Never on this Mac alone.
- **When**: once a day. The server checks every hour (and a minute after starting) and backs up
  when the local day has no successful backup yet; a failure is retried an hour later and shown
  in Settings (last try, its error). "Back up now" makes one at once.
- **Tiers and retention**: the first backup of a (UTC) year goes to `<folder>/yearly/`, the
  first of a month to `monthly/`, the others to `daily/`, named by their time
  (`2026-11-22T10-13-05Z.tandem`). Kept 1096, 365 and 30 days, by the bucket's lifecycle rules:
  **the app never deletes a backup**, so its credentials need no right to delete (Docs ›
  Backups gives the rules and an access policy without delete).
- **Encryption**: AES-256-GCM, on this Mac, with a 256-bit key generated by Tandem ("Generate a
  key"), or one typed in ("Use a key I have": on a new Mac). Its recovery key: 11 groups of 5
  base32 characters, with a checksum (a typo is refused); its fingerprint (`ab12-cd34`) shows in
  Settings. Replacing the key asks first: earlier backups keep needing the old one.
- **Secrets**: the access key and the encryption key are in the Keychain (items "Tandem
  backup"), never in the notes folder, the database, a backup, or an API answer, except the
  **recovery kit**, shown on purpose (right after generating, or "Show recovery kit"): the
  recovery key, its fingerprint, the storage, and the credentials. The owner saves it in the
  Passwords app (Settings says how) and ticks "I saved the recovery kit"; that entry alone is
  enough to restore on another Mac. Once saved, Settings shows only the access key's first and last 4
  characters and a "Replace key" button, which brings back the two fields (with Cancel).
- **The notes folder's sync** is detected from its path (`~/Library/Mobile Documents`: iCloud
  Drive; `~/Library/CloudStorage/<Service>-…`: Google Drive, OneDrive, Dropbox, Box…;
  `~/Dropbox`); otherwise the owner can say a service syncs it (unticked: not synced).
- **Safety check** ("Check backup safety now"): a side panel lists the steps, each with what it
  tests and why, then its outcome as it runs: right, warning, problem, or skipped. Steps: set up
  (storage, credentials, key; off is a warning) · folder synced (warning) · recovery kit saved
  (warning) · a backup in the last 48 hours (warning) · the storage answers · a new backup
  uploads (a real one, counted as the day's) · it downloads with the same SHA-256 · it is
  encrypted with this key, holds no readable text, and a random key fails · it restores into a
  temporary folder, every file identical to the manifest and the database copy passing
  SQLite's integrity check · protection: versioning or Object Lock on, and the credentials
  can't delete (tried on a small `daily/probe-….txt`) (warning otherwise) · retention: a
  lifecycle rule per tier, no shorter than planned (warning otherwise); when the credentials
  can't read the rules (Cloudflare R2's tokens), right if the owner ticked "The bucket's
  lifecycle rules are set" in Settings › Backup (stored with its time, as the recovery kit's),
  a warning saying so otherwise. A failing storage
  skips what follows it. The result: problem if any step failed, else warning if any warned,
  else right; Settings shows the last one with its time. One backup, check or restore at a time.
- **Restore** (Settings › Backup › Restore…): the backups in the bucket, newest first (date,
  tier, size); the chosen one is restored into a new folder next to the notes folder,
  `<folder> restored <YYYY-MM-DD>` (` 2`, ` 3`… if taken), never over it, every file checked
  against the manifest (a mismatch removes the folder and says so). Then "Use as the notes
  folder" switches to it (its database comes back from its `.tandem/tandem.db`).
- **CLI**: `backup`, `backups`, `backup-now`, `backup-check`, `backup-restore <key>`, and
  `backup-extract <file> <folder>` (offline, the key from `TANDEM_BACKUP_KEY` or standard
  input), see docs/agents.md.

## Trash

- Deleting a note moves it to the trash with its child pages, attachments and history.
  Restoring puts everything back.
- "Delete forever" per item and "Empty trash", both with a confirmation.
- The trash can be turned off (Settings › Features; on by default). Then deleting a page (tree,
  ⌘⌫, the note's ⋯ menu) asks first, "Delete “…” forever?", and deletes it with its child pages,
  attachments and history (a page with nothing to lose, no text, child pages, attachments or
  history, as one just made, goes without asking, as does the note menu's Delete with the trash
  on); the sidebar and the palette no longer list the trash. Pages already
  in it stay there: its page (still at `/trash`) says the trash is off. Agents' deletions still
  go to the trash.

## Agents

- **CLI** `tandem` (run in the container; `bin/tandem` wraps `docker compose exec`):
  search, tree, read, create, write, append, replace text, move, delete, tags, history,
  restore, attach files, databases (list a note's, read rows as the saved view shows
  them, create one, add, change and delete rows; columns by name), bookmarks (list, search,
  add, change, delete, export; a new one's card in the inbox note, or at the end of a note),
  and backups (see Backups; not over MCP: they are the owner's).
- **MCP server** over HTTP at `http://localhost:3864/mcp` with the same operations, so any
  MCP client (Claude Code, Claude Desktop…) can use Tandem.
- No public REST API: the HTTP API is internal to the web app, the CLI and the MCP server.

## TODOs

- Off by default (Settings › Features). Off, nothing changes in the notes' Markdown: TODO lines
  read as any text, the sidebar doesn't list the TODOs page (still at `/todos`, which says they
  are off), and its count isn't loaded.
- `TODO:` in capitals, not glued to a word before it (`myTODO:`, `todo:` and `TODO` without
  the colon aren't TODOs), starts a TODO: it and the rest of its line (or block, in the
  editor), up to the next TODO, are highlighted in yellow, the `TODO:` marker in the monospace
  font, semibold, as on the TODOs page. None in code (blocks or inline).
- The sidebar's TODOs page lists them by page (pages by title, TODOs in order, with their
  line), with their count next to it in the sidebar. It follows changes live (a note saved,
  renamed or trashed). Clicking a TODO opens its note in edit mode at that TODO: scrolled to,
  flashed, the cursor at its end; if the note changed since, the TODO with the same text.

## Daily notes

- Optional (Settings › Features, off by default). One note per day, `Calendar/<YYYY-MM-DD>.md`
  in the notes folder (ISO dates, the computer's time zone); weekly notes may come later.
- On, the tree doesn't show them (nor their Calendar folder, when it holds nothing else): the
  sidebar's **Today**, above the pages (with ⌘T on its right in the installed app's window),
  opens today's (highlighted on a day's note), and so do
  ⌘T (installed app) and "Today's note" in the palette. `/daily` and `/daily/<date>` lead to one. Off, they are pages
  like any other, in Calendar.
- A day's note is created when it is opened, empty (no template), by one server call under the
  vault's lock, so that two windows or an agent never make two; a file already there (written
  elsewhere) is read, never overwritten. Left empty, with no history, files or pages, it is
  deleted when the note is left: a day with nothing has no file.
- Its title is its day, not editable: "Today, Wed 21 October" (Yesterday, Tomorrow; the
  year when not this one), in the tab "Today" or "Wed 14 Oct" with a calendar icon. No
  breadcrumb, no creation date. ‹ › (and ⌃⌥← ⌃⌥→, anywhere; ⌥⌘← ⌥⌘→ in the installed app)
  go to the day before and after, ⌃⌥↑ ⌃⌥↓ (and ⌥⌘↑ ⌥⌘↓) a week earlier and later, "Today"
  back to today. ⌃⌥ is for where ⌥⌘← ⌥⌘→ don't reach Tandem: a browser tab (they switch its
  tabs) and Safari's Add to Dock app (it keeps them): there, only ⌃⌥ is shown.
- From one day to another (‹ ›, the shortcuts, the calendar, Today), the day shows in the same
  tab: days don't pile up in tabs, unlike pages.
- The side panel has a **Calendar** tab (daily notes on), selected by itself on a day's note
  (other notes keep their tab): the month, Monday first, ISO week numbers (CW), ‹ › months and
  "Today". Under each day: a dot when its note has something written, a ring when it has to-dos
  left (`- [ ]`), a check when all its to-dos are done. A click opens the day. Below it, on a
  day's note, the keys that browse days and weeks, in one line: "Navigate days and weeks",
  the modifiers then one chip for any arrow (a four-way arrow: ← → a day, ↑ ↓ a week), one
  shortcut: ⌥⌘ in the installed app's window, ⌃⌥ in a browser tab and Safari's app (no "or": ⌃⌥ also works
  in the app). It follows changes live.
- Everything else is as in any note: history, authorship, links (`[[2026-10-21]]`), search,
  files, TODOs. Agents: `daily_note` (MCP), `tandem daily`.

### Agenda

- Days have an agenda, part of daily notes: Tandem keeps its own events (no sync with Apple or
  Google calendars, no reminders, no invitations), and shows calendar feeds' events read-only.
  No calendar view anywhere. Events are in Tandem's database, not in the Markdown; repeating
  ones are one rule, never one row per day (nothing exists for 2099).
- **At the top of a day's note**, above its text, the day's agenda: Tandem's events and the
  calendar feeds' together, all-day ones first, then by time. Shown only when the day has events
  (or while one is being added). It isn't part of the note: nothing of it is in the Markdown, and
  it never writes the note's file (a day with events and nothing written has no file). The
  note's text below is a note as any.
- **An event's line**: a checkbox (checked, the line is struck through), the time label in its
  calendar's color (Tandem's own: the app's primary color), the title. Labels: `day` (all day),
  `14:00`, `13:30 → 14:30`.
- **Adding**: the agenda's + (in the checkboxes' column) opens a new line, with its checkbox,
  where an event is typed; on a day without events, `/event` ("Events" in the `/` menu, daily
  notes only) shows the agenda with that line. A time or two at the start, then the title:
  `14h Standup`, `13:30-14:30 Lunch` (also `14:00`, `14h30`, `9`, `-` or `→`); no time is all
  day. The typed time becomes the label in front of the text as soon as a space follows it (or
  with Tab); a dash typed next puts it back, to type a range; Backspace at the start of the text
  puts it back to edit. Enter adds the event, in its place by time, and opens the next line;
  Escape, leaving it empty, or Backspace in it empty closes it (the + is back). A divider sets the
  events apart from the note's text. Other days: "New event…" in the palette (a day, today or
  the one shown, and the same one-line syntax), or an agent.
- **Editing**: the title in place, a click anywhere on the line putting the cursor at its end;
  leaving it saves, Escape puts it back. The keys move as in lines of text: Enter saves it and
  opens a new event's line below; Backspace in an emptied title deletes the event, the cursor at
  the end of the title above; ↑ ↓ go to the line above or below (below the last one, the note's
  text). A click on the time label opens its details: all day, at, from–to (times typed, 24 h,
  or picked in a list every quarter of an hour); its day (to move it); repeat; Save, Cancel,
  Delete. On hover, a × right after the title deletes the event. "Event deleted · Undo" for a
  few seconds. The day's last event deleted, the agenda goes. These keys are in Docs › Shortcuts.
- Notes written with an earlier agenda may hold ` ```agenda ` and ` ```event ` blocks: they show
  nothing, and a daily note drops them as it opens.
- **Repeats**: every day, every weekday (from its own day, even on a weekend), every week, every
  2 weeks, every month, every year; until a day, or for ever. Monthly on the 29th–31st and
  yearly on 29 February fall on the month's last day when theirs doesn't exist. A change or a
  deletion asks "This one" (that day alone, out of the repeat) or "All from today" (an event
  begun before today ends yesterday, a new one carries on from today: past days keep their
  time, title and checkmark; deleting ends it yesterday). A check belongs to one day.
- **Calendar feeds** (Settings › Features, under Daily notes): an `.ics` address (`webcal://`
  read as `https://`), a name and a color. Read when added, every half hour, and with Refresh;
  one that can't be read keeps its last events and says why (in Settings). Their events can be
  checked off, nothing else; their details popover names their calendar. All-day events over
  several days show on each; timed ones on the day they start, in the computer's time zone.
- **Side calendar**: a day with events has a colored disk, a little larger than the "written"
  dot, in its first event's color.
- Agents: `agenda`, `add_event`, `update_event`, `delete_event` (MCP); `tandem agenda`,
  `event-add`, `event-set`, `event-delete`. `daily_note`, `tandem daily` and `tandem read --meta`
  (on a day's note) list the day's events.

## Bookmarks

- Links to websites, kept in Tandem instead of the browser: optional (Settings › Features, off
  by default). Off, the side panel's Bookmarks section and `/bookmark` go, and the
  extension says so; cards already in notes still show, and agents still use them.
- **Part of the notes**: bookmarks have no folders of their own. A theme's note holds its
  websites as cards, with its text, files and databases: the notes showing them (and their
  pages' tree) are what organizes them. A bookmark is not a page and holds nothing; it is stored
  in SQLite (and its backup), never in the notes' Markdown. It has a name, a web address (http
  or https only), an optional description, and its site's favicon (`.tandem/icons/`; a globe
  without one), or an icon of its own: an emoji or an image ("Change icon" where it is edited),
  or back to the favicon.
- **One bookmark per page**: an address already saved (give or take `www.`, `http`/`https`, a
  `#fragment` or a final `/`) isn't saved again: its bookmark is used, its card shown where
  the new one was asked for. Shown in several notes, a card says "Used 3 times" (nothing for
  one). Changing a bookmark's address to another one's is refused, naming that one.
- **The inbox note** (`Unsorted`, made at the top level when one is first needed, and again
  if it was deleted): a note as any other, which can hold anything, be renamed or moved.
  Bookmarks saved from Chrome, imported, or made with the palette's New bookmark go at its
  end; sorting one is moving its card into another note (cut and paste). No section of the
  sidebar lists them: the note itself shows them. Agents call the bookmarks it shows
  "unsorted".
- **Bookmarks** (the side panel's Items, between Files and Databases): the note's bookmark
  cards, in order (favicon, name, site, "Used 3 times"; a pencil, on hover, edits it), then its
  links to websites in the text (`[text](https://…)`, `<https://…>`, bare addresses; each
  address once; not in code, nor images), with the favicon of their bookmark when the page is
  saved. A click scrolls to one in the note, a double click or ↵ opens its website. Read from
  the note's Markdown, only while the Items tab shows.
- **Edited where it shows**, never on a page of its own (no tab, no address in the app): its
  card in a note becomes its fields ("Edit bookmark" in its menu), and a row (the side
  panel's Items) opens them in a popover next to it. The fields: its icon, name (focused),
  address (an address already saved is refused, naming its bookmark) and description, each
  saved when left; its site and dates; the pages showing its card, as links; Open website,
  Delete and Done. ↵ in a one-line field saves and closes, Esc puts the field back and closes,
  and so does a click elsewhere (saving), except into the icon picker or the delete dialog.
- **New**: a dialog with the address, name and description. Its name is read from its page by
  the server (best effort, a few seconds at most), as its favicon; its description is only what
  is typed (a page's own is often a blurb or its title again). A page already saved says so
  ("Use it" instead of Create).
- **Deleting** asks first (bookmarks have no trash), naming the pages that show its card, as
  links: they lose it (each page's history keeps the version with it, and an open note shows
  the change at once).
- **Cards in notes**: `/bookmark` picks one (a search over names, addresses and descriptions,
  the latest first, "Used 3 times" beside those used more than once; New bookmark…, at the top
  until words are typed, makes one there in the usual dialog, as does a pasted address that
  isn't saved yet: its card shows once saved). A card shows the bookmark as it is now
  (favicon, name, site, "Used 3 times", two lines of description). A click selects it (framed,
  as any block) and opens its menu, also on its ⋯ button: open the website, edit the bookmark
  (in the card), remove the card; the focus stays in the note, so ⌫ deletes
  the selected card and ⌘Z brings it back, as any content. A double click opens the website.
  The note only has a block naming it (` ```bookmark ` with `id: …`); a card whose bookmark is
  gone says so.
- **Pasting an address** (http or https, alone, with nothing selected, outside code) with ⌘V
  shows its bookmark's card there, made first when the page isn't saved yet (its name read from
  it, as in the dialog, and no description; the card shows once saved, where the paste was).
  ⌘⇧V pastes it as a link, as does ⌘V when bookmarks are off.
- **Chrome extension** (`packages/extension`, shipped in the installed app's folder and loaded
  unpacked: Docs › Browser Extension). Its button (or ⌥⇧D) opens a popup with the page's name (its
  title), address and description (its meta tags; the field grows with the text), Cancel and
  Create; its favicon is the browser's (a favicon Tandem can't take is left out rather than
  failing the save). No note to pick: new bookmarks go at the end of the inbox note, sorted in
  the app. Create closes the popup at once and the button shows ✓; the save goes on behind
  (a failure turns the ✓ into a red ! that says why). A page already in Tandem shows "Already
  in Tandem", in how many notes, and edits its bookmark (Save, the same way), and the button
  shows ✓ on it. In the address bar, `tb` then Tab searches the bookmarks; ↵ opens one. Tandem
  not running at its address (options; default `http://localhost:3864`), or bookmarks off: the
  popup says so, and how to fix it (the extension can't start Tandem; the login item restarts
  it anyway). Chrome only for now.
- **Importing Chrome's bookmarks** (the extension's options, "Import Chrome's bookmarks"): Chrome
  asks to let the extension read them (asked then, not when it's installed). The whole tree
  (bookmarks bar, other bookmarks, mobile bookmarks, their folders; a top folder without
  bookmarks left out) goes at the end of the inbox note: those at the top first, then each
  folder's under a heading naming its folders (`## Bookmarks bar / Work`), each bookmark with
  its favicon from Chrome (none when Chrome only has its generic one: Tandem shows its own). In
  one change, announced once. Pages already in Tandem (anywhere) are left as they are, and so
  is what isn't a web page (bookmarklets, `chrome://`), so importing again only adds what is
  new; the options say how many were imported, already there, left out. Chrome's bookmarks
  aren't changed. At most 20 000 at once.
- **Exporting for Chrome** (a right click below the pages of the tree, "Export all bookmarks
  for Chrome"; on a page of the tree, "Export bookmarks for Chrome": that page with what is under it): a browser's bookmarks
  file (`tandem-bookmarks-<date>.html`, the HTML format every browser imports; in Chrome:
  Settings › Import bookmarks and settings › Bookmarks HTML file). The pages are its folders,
  each with its cards (in order) then its child pages; pages without any card in them are left
  out. With dates, descriptions and favicons (Chrome only shows the PNG ones). Also `tandem
  bookmarks-export`.
- **From the folders of before** (bookmarks had folders of their own up to version 0.7.2):
  once, when the app starts after the update, each folder becomes a page folder where it was
  (a page or folder of that name there is used instead), with its icon, and the bookmarks it
  held that no note showed go into a new `Bookmarks` page inside it, in their order. Those at
  the top (in no folder) go into the inbox note. The rest (moving them into notes,
  removing the folders) is the owner's.
- Safari may come later.

## Interaction patterns

Things of one kind behave alike: a new one follows the pattern of its kind, and a pattern that
changes changes for all of them (and here).

- **Cards in a note** (bookmarks, files): a click anywhere on one
  selects it (framed, the focus left in the note) and opens its menu, also from its ⋯ button
  (shown on hover, or selected); a double click opens what it shows (the website, the file's
  preview); ⌫ removes it from the note and ⌘Z brings it back. Changing what it shows is an
  action of its menu (Edit bookmark, Rename), done in the card.
- **Grids** (Markdown tables, databases): a database is a table with typed columns; what both
  do, they do the same way. A grid is a block that is selected whole (framed, as a card: ⌫
  removes it, ⌘Z brings it back) by Esc in one of its cells, its handle, or a click on a
  database's frame; Enter on it goes to its first cell. In a cell, Tab / ⇧Tab go to the next or
  previous cell (Tab in the last one adds a row, ⇧Tab in the first stays); Enter is done with
  the cell: the cell below, or below the last row the line after the grid (made when there is
  none); ⇧Enter is a new line in the cell; arrows go to the next cell once the caret is at the
  edge of the text, out of the grid past its first or last row, and into it from the text next
  to it. A row is the grid's line, so the line keys act on it: ⌘↵ / ⌘⇧↵ insert one below or
  above (the cursor in its first cell), ⌥↑ / ⌥↓ move it (the cursor staying in its cell),
  ⇧⌥↑ / ⇧⌥↓ duplicate it (the cursor in the copy), ⌘⇧K deletes it. The header (a table's
  header row) is the grid's columns: it stays first. Grids look alike: a rounded frame, lines
  between cells, a tinted header, the cell being edited outlined.
- **Renaming**: F2 on what is selected (a page in the tree, a file in the Files, a file card),
  or Rename in its menu; on a file of a note's Files or a folder's, ↵ too (as in Finder: ↵ on a
  page of the tree opens it); the name edited in place (selected, so that typing replaces it; a
  file's without its extension), Enter ends it, Esc leaves it as it was.
- **Lists of things** (the pages' tree, a note's Files, a folder's files): rows selected as in
  Finder (⌘-click, ⇧-click; Esc lets go, and a click outside a note's or a folder's files),
  the selected ones tinted; an action on a selected row
  acts on all of them, on another row on that row alone (a right-click selects it). Each row has
  a menu (⋯ on hover, or a right-click) listing its actions with their keys, which work on a
  focused row. A short list beside a note (a note's Files) opens a file on a click; a folder's
  page, which is about its files, selects it on a click and opens it on a double click, as
  Finder does.
- **Pasteboard** (as Finder's): one thing at a time, pages or files (of a note or a folder), copied (⌘C) or
  cut (⌘X) from a list (or files with a note's text); copying replaces what was there. ⌘V
  pastes it where it fits; a copy can be pasted again, a cut is done by its paste (it moves,
  and the pasteboard empties). What is cut shows dimmed until then; nothing moves before. A
  message says what was cut or copied. Shared by the app's windows.
- **Previews**: full screen (FileViewer), with the name and details in the header and buttons
  to open in a new tab or download; Esc or the close button closes it (Space too, for a
  file previewed with Space).
- **Links in text** (web links, wiki links, file chips) sit in a line of text: wiki links and
  file chips open with a click, web links with ⌘/Ctrl-click (a click places the cursor in them,
  to edit them).

## Interface

- Nuxt UI Dashboard layout: sidebar (search, Today when daily notes are on, Favorites when on, tree; TODOs and Trash when on, Settings and Docs at the
  bottom, then the app's version, the open note's save status ("Saving…", "Saved just now"; its icon alone, the text in a tooltip, when the sidebar is collapsed) and collapse; the logo leads Home), one bar above the page (the tabs, and the page's actions: for a note its modes (Edit, Markdown, Authorship, History), side panel
  and ⋯), editor,
  collapsible right panel (Calendar when daily notes are on, Headings, Items: icon tabs named
  by tooltips; what it shows is made once the note is drawn, the note first; below 1024px there's no room beside the note: the note stays, the panel
  hides, and its button or ⌘\ opens it over the note, closed by Esc, a click on the note or
  its ×; back above 1024px it is as it was left there), resizable from its left
  edge like the sidebar from its right one (remembered; a double-click on the edge resets it). Full-width toggle.
  The Headings panel highlights the heading being read; one picked in it stays highlighted until the
  note is scrolled.
  Keyboard shortcuts throughout.
- **Items** (a side panel tab): what the page holds, in four sections, in this order: **Files**,
  **Bookmarks** (when on), **Databases** and **Page links** (notes linking to it, "Linked from",
  and notes it links to, "Links to"). Each section has a header (its name and how many it holds,
  with its sub-pages'; a click folds it, remembered) and one line per item, all of the same
  height (name, then its detail: size, site, rows, missing). Empty, a section says how to add
  one in one line.
- **Sub-pages in the side panel**: on a page (or folder) with pages under it, each section of
  Items lists theirs too, shown two ways from one switch at the top of the tab (remembered;
  there only when a sub-page holds something). **Tree**: the page's own, as usual, then its
  sub-pages nested as in the sidebar's tree (icon, title, guide lines; a click on a title opens
  it), each with its items and how many it and its pages hold, foldable with its chevron
  (remembered); a page holding none, nor any of its pages, is left out. **Flat**: all of them in
  one list per section, each naming its page, sorted by page (the tree's order), name, or what
  the kind has: size (largest first) and type for files, site for bookmarks, rows for databases
  (from the section's header, remembered per section); a section with nothing under the page
  keeps its own list. A click opens an item: a link's or database's page, a bookmark's fields
  in a popover (a double click its website), a file, a website. Page links lists the pages they link to
  ("Linked from" stays the page's own, in Tree). Read only while the panel shows Items, and
  again when pages change; at most 500 pages under it (it says so beyond). Counts and empty
  lines wait for the sub-pages' items.
- **Tabs**, as VS Code's editors, in the page's bar, left of its actions (a note's side panel
  has its own header on the same row). Notes open in tabs, and so do Settings, Docs (one tab,
  which remembers its section), TODOs and the trash; Home has none, and shows its title when no
  tab is open. The page shown is always the active tab.
  - Tabs sit side by side, split by thin vertical lines (hidden next to the tab under the
    pointer and the active one, and after the last tab), as a browser's; the active one is tinted with the accent color.
    Their × only shows on hover (or keyboard focus), over the end of the title, which fades out
    under it: it takes no room. They are 28px high, on up to two rows of
    the bar: a single row is centered, a second one is used once the first is full. Those that
    don't fit are in a "+N" menu at the end; the active tab is always shown, in the last place
    shown when its own place is hidden (the tabs' order doesn't change). On a phone, one row
    that scrolls sideways, keeping the active tab in view. Hovering a tab shows its page's
    path (the pages it is in, with their icons). A tab's page shows as the mouse button goes
    down on it, as a browser's tabs, not once it comes back up.
  - A click in the tree opens a note in the **preview tab**: in italics, one at most, replaced
    by the next preview (in its place), and closed once another page shows (another tab,
    Home…; a tab opened then takes its place). Unlike VS Code, where it stays. It becomes a tab of its own with a double click in the
    tree or on the tab, an edit of the note (a change to save, or a new title), or "Keep open"
    in its menu. Opening a note any other way (search, links, TODOs, Home, a new page) gives it
    a tab of its own. A new tab opens right of the active one; a note already open just shows.
  - Closing: the tab's × (on the active tab and on hover), a middle click, ⌘W (in the installed app; with no tab open, ⌘W closes Tandem, the browser asking first), or the tab's
    menu (a right-click: Close, Close others, Close to the right, Close all; Keep open for the
    preview; Copy path for a note). Closing the active tab shows the tab used most recently;
    closing the last one shows Home. ⌘⇧T reopens closed tabs, last first (up to 20). ⌘N (and ⌥⌘N) makes a new page next to the open one: the same parent, right after it (a folder too: inside is the row menu's "New page inside"); with no note open, at the top level. ⌘T opens today's note with daily notes on, and makes a new page like ⌘N with them off. The sidebar's "+" makes one first at the top level (or in the folder the tree is focused on), a row's "+" (and "New page inside") first inside it; Home's button makes one last at the top level. In a browser tab, ⌘W, ⌘N, ⌘T and ⌘⇧T stay the browser's.
  - ⌃⌘→ / ⌃⌘← go to the next or previous tab (wrapping around), always (on a Mac: elsewhere
    it would be the system's Win+Ctrl); ⌥⌘→ / ⌥⌘← too, except on a day's note, where they go to the next or previous day; ⌃1…⌃8 to that tab and ⌃9 to
    the last one (⌘1…9 belong to the browser). Tabs are dragged to reorder them,
    from one row to the other too. A double click on the bar's empty space makes a new page.
  - A note moved to the trash or deleted (here or by an agent) loses its tab. Renamed or moved,
    its tab follows (title, icon). The tabs, their order and the recently used ones are kept in
    the browser: opening Tandem on Home shows the tab that was active. Switching notes folders
    closes them all.
- **Open in Finder** (the note's ⋯ menu, in the standalone app on a Mac; not in Docker, which
  has no Finder): a Finder window with the note's file selected (a folder's folder; a blank page
  with no file yet, the folder it will be in).
- **A note in its own window**, to put two notes side by side: "Open in new window" in a page's
  menu in the tree, in a note tab's menu, and in the note's ⋯ menu opens it in a window of its
  own, as tall as the screen and at most 900px wide. That window shows the note alone: no
  sidebar, no tab bar, no side panel; the bar keeps the note's title, its actions and whether it
  is saved. Opening the same note again brings its window to the front. Links followed there
  (wiki links, the path above the title, sub-pages) open in that window, which stays a note
  window, through reloads too. It leaves the main window's tabs as they are, and has none of
  the app's shortcuts for tabs, the sidebar or search. The note's changes show in every window
  where it is open, as an agent's do. A note trashed or deleted (in any window, or by an agent)
  closes its window.
- VS Code editing shortcuts: move blocks and list items (⌥↑/⌥↓), duplicate them (⇧⌥↑/⇧⌥↓),
  delete them (⌘⇧K), insert a line below or above (⌘↵ / ⌘⇧↵) (in a table or a database, the
  row: Interaction patterns › Grids), and select occurrences of a
  word (⌘D, ⌘⇧L) to type, erase or delete in all of them at once. The arrows then move every
  cursor (⇧ selects, by word and to the line's start or end as with one cursor; ↑ ↓ by lines as
  shown; cursors that meet become one); Esc or a click goes back to one selection; pasting
  into several isn't supported.
- Find in the note (⌘F, ⌘⌥F with replace), as in VS Code: highlighted matches, count, next /
  previous, match case, replace and replace all. The current match is always scrolled into view
  (a third down the note), however far it is. ⌘⇧F opens the search across all notes, with the
  selected text.
- Pages tree: a row's title takes its whole width (cut with an ellipsis when
  too long); its buttons (menu, new page inside) show on hover or focus, over the title's end,
  which fades out under them, as a tab's ×.
- Pages tree from the keyboard: arrows to move and expand (↑ ↓ preview the page reached, as a
  click does, once they pause), ↵ to open it in a tab of its own (as a double click), F2 to rename, ⌘X ⌘C ⌘V
  to cut, copy and paste, ⌘D to duplicate, ⌥↑/⌥↓ to reorder, ⌘⌫ to move to the trash. Moving to the trash from the tree has no confirmation: the
  message that follows offers Undo (as ⌘Z does). With the trash off, it asks, then deletes forever (unless there's nothing to lose).
- **Several at once**, in the pages' tree (as in Finder; a note's Files alike): ⌘-click adds a row
  or takes it out (starting from the open one), ⇧-click selects the rows shown from the last one
  clicked; the rows selected are highlighted, and a plain click or Esc lets go. An action on a
  selected row acts on all of them (on another row, on that row alone; what a selected folder
  holds goes with it): ⌘⌫ deletes them (pages to the trash in one step, one message and one
  Undo; asked once with the trash off, saying how many), dragging moves them together, and
  their menu offers Open N in tabs, Move to (the top, or any page holding pages), Cut, Copy,
  Paste, Duplicate, and Delete.
- **The website**, <https://tandem.w3lt.org>, is the landing page, not part of the app (which
  has none). It also holds, at `/one-tree`, a preview of a possible future Tandem: one tree
  holding notes, events, tasks, files and bookmarks, with lenses to see one kind; linked from
  nowhere and marked `noindex`, it leads back to `/`. The landing page presents Tandem and
  leads to installing it and to GitHub, never to an app. Header: the GitHub icon and "Install" (to the hero's command). Hero: the one-line install
  first, then "See what's inside" and "View on GitHub" (with the icon); the page ends with the
  command again, and the footer links to it, the releases and GitHub (with the icon). The
  one-line install is a dark terminal line in both modes, with a
  copy button saying "Copied", or, where the browser refuses to copy, selecting the command and
  saying which keys copy it; it scrolls sideways on narrow screens, and links to the latest
  release for company networks). Then a note written live by the owner and an agent, the
  features, the agents' CLI and MCP, the files, then "Feels like your code editor": VS Code
  shortcuts, the code themes (a snippet in each in turn; a click on a theme's name picks it) and
  multiple tabs, marked "Coming soon". Animated, in the accent color and
  both modes; with reduced motion, every demo shows its final state. It asks nothing of a
  Tandem server.
- Docs (sidebar, ⌘⇧F palette), in tabs with their own addresses (`/docs/<tab>`):
  - **Install**: installing Tandem as an app (the browser's install button, or Safari's steps;
    "Installed" in the app), removing it, where Tandem runs (this address, local only), and
    updating Tandem: the one-command install, with a copy button (or a newer download's
    installer), and how to uninstall.
  - **Concepts**: a tour of every feature, a card each (icon, title, a few sentences; an
    "Optional" badge for those switched in Settings › Features), in groups reached from
    buttons at the top: Organize, Write, Link and attach, Plan, Keep track, Agents and the app,
    and Not yet: what doesn't exist yet (this document's Out of scope, among others), muted
    and badged "Not yet". Functional, not technical: this document has the details. A feature
    added, changed or ruled out is added there too.
  - **Security**: who could read the notes, and what to turn on against each: someone with the
    computer or its disk (FileVault, an encrypted Time Machine disk), the cloud the notes
    folder syncs with (iCloud's Advanced Data Protection; other drives aren't end-to-end
    encrypted), websites visited (Tandem answers only to its own address and takes changes
    only from its pages and its extension), apps and agents on the computer. Tandem doesn't encrypt notes itself, and says
    why, and where the notes' text is (the notes folder, its `.tandem`, Tandem's database).
  - **Backups**: the whole backup and restore process for people (SPEC › Backups): why sync
    isn't a backup, what a backup holds and when, the tiers, the encryption and saving the
    recovery kit in Passwords, setting up the bucket (versioning, the lifecycle rules and an
    access policy without delete, printed from `shared/backup.ts`; provider notes), each step
    of the safety check, and restoring on this Mac, on a new one, or without the app.
  - **Blocks**: every block and inline element the editor writes, grouped (text, lists,
    blocks, files), each shown by the editor itself (read-only) next to its Markdown, as saved,
    with how to add it (`/` menu item, typed Markdown, keys). Links and files there lead
    nowhere; a database's and a bookmark's examples are drawings (their data isn't in the
    Markdown).
  - **Agents**: the MCP command at Tandem's own address and the CLI, both with a copy button,
    what agents can do, and their guide (`docs/agents.md`).
  - **Browser Extension**: setting up the Chrome extension (bookmarks on, Developer mode, Load
    unpacked with the installed app's extension folder, shown with a copy button to paste it in
    Chrome's dialog with ⌘⇧G, pinning it, its address when Tandem isn't on 3864) and using it
    (importing Chrome's bookmarks too).
  - **Shortcuts**: every shortcut and typing rule; ⌘/ opens it from anywhere. Only the keys
    that work where it is shown: in a browser tab, not those the browser keeps (⌘N, ⌘T, ⌘W,
    ⌘⇧T, ⌥⌘← ⌥⌘→: a line says the installed app has them); in the window of the app installed
    from Chrome (or Edge, Brave…), those too. Safari's Add to Dock app keeps some of them for its
    windows (⌘N, ⌘W, ⌥⌘← ⌥⌘→): it shows the keys of a browser tab, and a line says so. Menus and
    tooltips do the same (⌘N for a new page, ⌘W in a tab's menu, ⌘T next to Today and on
    "Today's note" in the palette, in the installed app; ⌥⌘N and no key elsewhere). The tree's
    menu shows the shortcuts of its actions.
    `/docs` opens Install; the old `/shortcuts` address leads to Docs › Shortcuts.
- **Settings**, in tabs with their own addresses, as the Docs (`/settings` opens General; the
  TODOs and Trash pages and Home's Settings button lead to their tab):
  - **General**: the workspace name (next to the logo and in the browser tab; Tandem by
    default), the owner's display name, the notes folder, whether Home lists the recently
    updated pages (on by default); it ends with links to Docs › Install
    and Agents (installing the app, connecting agents).
  - **Appearance**: light, dark or system color mode (a small preview of each), background
    tone (white, paper, sepia or cool, each with a light and a dark variant), primary (amber by
    default) and neutral colors, corner radius, and whether shortcuts' keys show in the app
    (buttons, menus, tooltips, palette, Home; on by default). Off, they still work, and Docs
    (Shortcuts, Blocks) still show them.
  - **Editor**: font, text size (notes only: the interface keeps its size), page width, and
    the code blocks' theme (Tandem, GitHub, One, Dracula, Nord, Solarized or Tomorrow: each a
    light and a dark variant, used in its mode, as the background tones; Tomorrow's dark one is
    Tomorrow Night Eighties, both as VS Code's "Tomorrow and Tomorrow Night Operator Mono"
    theme).
  - **Features**: optional parts of the app, each a switch: tags (off by default), the trash
    (on), TODOs (off), bookmarks (off), daily notes (off), favorites (off) and spell check (the browser's, while typing in notes,
    titles and fields; off; never in the Markdown source). Turning one off only hides it: tags
    stay on their notes, TODO lines in theirs, and turned back on they show as before; agents
    (MCP, CLI) keep every feature. Backups (off) are the last switch (see Backups).
  - **Backup**, only while backups are on: setting them up, their safety check and restoring
    (see Backups).
- The logo (sidebar and browser tab) is drawn in the accent color: your page in front, its lines
  in your color and the agent's amber, the agent's amber page behind. The installed app's Dock icon is the default (amber) logo: macOS keeps the image it
  got at install.
- Installable as an app (web app manifest): its own window and Dock icon. Its title bar takes
  the page's background color (tone, light or dark: `theme-color`), from the first frame. In a browser tab
  that can install it, the sidebar offers to (the logo, "Install Tandem"): Chrome and Edge
  show their install dialog; Safari, which has none, gets the steps (File › Add to Dock…, or
  Share › Add to Home Screen on iOS). Closing the offer hides it for good; Docs › Install still
  offers to install, or says it's installed. Hidden in the installed app and in browsers that
  can't install.
- English interface; French formats for dates, times and numbers (`17/10/2026 14:32`).
- Must feel instant: local-first interactions, optimistic updates, no full-page loads. Going
  from one page to another is part of it (a click in the tree, a tab): the rules that keep it
  short are in architecture › Page switches.

## Out of scope (for now)

Templates, export (PDF/HTML), search inside attachments, multiple
computers on one data folder, syncing with Apple or Google calendars, reminders, authentication (bound to 127.0.0.1 only). For databases:
relations, formulas, other views (board, calendar), per-database history, converting a table
into a database. For bookmarks: Safari.
