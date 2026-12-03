// A note's links to its attachments, in its Markdown as saved (paths relative to the note,
// `Note.assets/a%20b.pdf`, encoded or not): taken out when a file is deleted or moved to another
// note, rewritten when a file is renamed. The server (a file moved) and the web app (the views
// other than the editor) apply the same rules.

// Links and images: `[text](target "title")`, `![alt](target)`, `<img src="target" …>`, with
// the space after them.
const ATTACHMENT_REFERENCE =
  /(?:!?\[[^\]\n]*\]\(<?([^)>\s]+)>?(?:\s+"[^"]*")?\)|<img\b[^>]*?\bsrc="([^"]+)"[^>]*>) ?/g

function decodedPath(path: string): string {
  const plain = path.replace(/^\.\//, '')
  try {
    return decodeURIComponent(plain)
  } catch {
    return plain
  }
}

/**
 * The Markdown without its links to and images of one attachment (`markdownPath`, encoded or
 * not), and without the space each leaves behind.
 */
export function removeAttachmentLinks(markdown: string, markdownPath: string): string {
  const target = decodedPath(markdownPath)
  // The space after it goes, the one before stays: between two words, one space; after a list
  // marker, its space (a lone `-` under a line would make it a heading).
  return markdown.replace(ATTACHMENT_REFERENCE, (all, link?: string, src?: string) =>
    decodedPath(link ?? src ?? '') === target ? '' : all,
  )
}

// A link's or image's target: `](target`, `](<target`, `src="target`.
const LINK_TARGET = /(\]\(<?|\bsrc=")([^)>"\s]+)/g

/**
 * The Markdown with its links to and images of one attachment (`from`, encoded or not) pointing
 * to `to` (encoded, as `Attachment.markdownPath`). A link whose text was the file's name takes
 * the new name.
 */
export function renameAttachmentLinks(markdown: string, from: string, to: string): string {
  const target = decodedPath(from)
  const oldName = target.split('/').pop() ?? target
  const newName = decodedPath(to).split('/').pop() ?? to
  const retargeted = markdown.replace(LINK_TARGET, (all, opening: string, url: string) =>
    decodedPath(url) === target ? `${opening}${to}` : all,
  )
  // `[old.pdf](…new.pdf)`: the text follows the name, as a new card's title is its file's name.
  return retargeted.replace(
    /(!?\[)([^\]\n]*)(\]\(<?)([^)>\s]+)/g,
    (all, open: string, text: string, middle: string, url: string) =>
      text === oldName && url === to ? `${open}${newName}${middle}${url}` : all,
  )
}

/** How a note links to one of its files: an image shown, or a link (a card, alone on its line). */
export function attachmentMarkdown(file: {
  name: string
  markdownPath: string
  isImage: boolean
}): string {
  return file.isImage
    ? `![${file.name}](${file.markdownPath})`
    : `[${file.name}](${file.markdownPath})`
}
