// A PDF's first page as a small picture, for its file card. pdf.js is loaded the first time one
// is needed (a chunk of its own, with its worker), and pictures are drawn when the browser is
// idle, one at a time, so that a note full of PDFs opens as fast as another. Each file's
// picture is kept for the session, until the file changes (`modified`).
import type * as PdfJsModule from 'pdfjs-dist'

type PdfJs = typeof PdfJsModule

/** The picture's width in pixels: the card shows it at about 48 CSS pixels, on any screen. */
const WIDTH = 120

const cache = new Map<string, Promise<string | null>>()
let queue: Promise<unknown> = Promise.resolve()

let loading: Promise<PdfJs> | null = null

function loadPdfJs(): Promise<PdfJs> {
  loading ??= Promise.all([
    import('pdfjs-dist'),
    import('pdfjs-dist/build/pdf.worker.min.mjs?url'),
  ]).then(([pdfjs, worker]) => {
    pdfjs.GlobalWorkerOptions.workerSrc = worker.default
    return pdfjs
  })
  return loading
}

function idle(): Promise<void> {
  return new Promise((resolve) => {
    if ('requestIdleCallback' in window) requestIdleCallback(() => resolve(), { timeout: 1500 })
    else setTimeout(resolve, 200)
  })
}

async function draw(url: string): Promise<string | null> {
  await idle()
  const pdfjs = await loadPdfJs()
  const task = pdfjs.getDocument({ url })
  const document = await task.promise
  try {
    const page = await document.getPage(1)
    const base = page.getViewport({ scale: 1 })
    const viewport = page.getViewport({ scale: WIDTH / base.width })
    const canvas = window.document.createElement('canvas')
    canvas.width = Math.ceil(viewport.width)
    canvas.height = Math.ceil(viewport.height)
    await page.render({ canvas, viewport }).promise
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'))
    return blob ? URL.createObjectURL(blob) : null
  } finally {
    void task.destroy()
  }
}

/** The picture's address (a blob URL), or null when the PDF can't be drawn. */
export function pdfThumbnail(url: string, modified: number): Promise<string | null> {
  const key = `${url}|${modified}`
  let picture = cache.get(key)
  if (!picture) {
    // One after the other: a note with many PDFs doesn't draw them all at once.
    picture = queue.then(() => draw(url)).catch(() => null)
    queue = picture
    cache.set(key, picture)
  }
  return picture
}
