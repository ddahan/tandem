// A file's address doesn't say which file it is: a pasted image is always named `image.png`, so
// one pasted after another was deleted takes its address. The browser keeps the images a window
// has shown by address, whatever the server's cache headers say, and would show the old one: an
// address that now holds another file is shown with a version (`?v=…`). Only shown so: the
// Markdown keeps the plain address.
import { decodeMarkdownPath, type Attachment } from '@tandem/shared'

type FileState = Pick<Attachment, 'path' | 'size' | 'modified'>

/** By path, for the window's life: the file first known there, and the one there now. */
const versions = new Map<string, { first: string; now: string }>()

/** Notes the files the server says are there (listed, uploaded, copied), before showing them. */
export function noteFileVersions(files: FileState[]): void {
  for (const { path, size, modified } of files) {
    const now = `${Math.round(modified)}-${size}`
    versions.set(path, { first: versions.get(path)?.first ?? now, now })
  }
}

/** The address to show a file from (`/files/…`; any other address is returned as it is). */
export function shownAddress(href: string): string {
  if (!href.startsWith('/files/') || href.includes('?')) return href
  const version = versions.get(decodeMarkdownPath(href.slice('/files/'.length)))
  return version && version.now !== version.first ? `${href}?v=${version.now}` : href
}
