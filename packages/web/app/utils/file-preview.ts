// How a file is previewed (FileViewer), from its extension: what the browser shows itself.
export type PreviewKind = 'image' | 'pdf' | 'video' | 'audio' | 'text' | 'none'

const KINDS: Record<string, PreviewKind> = {}
const add = (kind: PreviewKind, extensions: string) => {
  for (const extension of extensions.split(' ')) KINDS[extension] = kind
}
add('image', 'png jpg jpeg gif webp svg avif bmp ico')
add('pdf', 'pdf')
add('video', 'mp4 m4v webm mov ogv')
add('audio', 'mp3 m4a aac wav ogg oga flac opus')
add(
  'text',
  'txt md markdown csv tsv json jsonl log xml yaml yml toml ini conf cfg env ics vcf ' +
    'js mjs cjs ts tsx jsx vue css scss html htm sh zsh bash py rb go rs java kt swift c h cpp hpp sql',
)

/** `/files/a.assets/Report.PDF?v=2` → `pdf`. */
export function previewKindOf(address: string): PreviewKind {
  const base = address.split(/[?#]/)[0]?.split('/').pop() ?? ''
  const dot = base.lastIndexOf('.')
  return dot > 0 ? (KINDS[base.slice(dot + 1).toLowerCase()] ?? 'none') : 'none'
}
