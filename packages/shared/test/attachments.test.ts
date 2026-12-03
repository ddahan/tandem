import { describe, expect, it } from 'vitest'
import { removeAttachmentLinks, renameAttachmentLinks } from '../src/attachments.ts'

describe('removeAttachmentLinks', () => {
  it('takes out the links and images of one attachment, and the space they leave', () => {
    const markdown = [
      'A file: [a b.pdf](My%20note.assets/a%20b.pdf) end',
      '',
      '![a b.pdf](My%20note.assets/a%20b.pdf)',
      '',
      '<img src="My note.assets/a b.pdf" alt="x" width="320">',
      '',
      '- [a b.pdf](./My%20note.assets/a%20b.pdf)',
      '- [other.pdf](My%20note.assets/other.pdf) stays',
    ].join('\n')
    expect(removeAttachmentLinks(markdown, 'My%20note.assets/a%20b.pdf')).toBe(
      [
        'A file: end',
        '',
        '',
        '',
        '',
        '',
        '- ',
        '- [other.pdf](My%20note.assets/other.pdf) stays',
      ].join('\n'),
    )
    expect(removeAttachmentLinks('No links.', 'N.assets/x.png')).toBe('No links.')
  })
})

describe('renameAttachmentLinks', () => {
  it('points the links and images of one attachment to its new name', () => {
    const markdown = [
      'A file: [a b.pdf](My%20note.assets/a%20b.pdf) end',
      '![pic](./My%20note.assets/a%20b.pdf)',
      '<img src="My%20note.assets/a%20b.pdf" width="320">',
      '[Report](My%20note.assets/a%20b.pdf)',
      '[other.pdf](My%20note.assets/other.pdf)',
    ].join('\n')
    expect(
      renameAttachmentLinks(markdown, 'My%20note.assets/a%20b.pdf', 'My%20note.assets/c.pdf'),
    ).toBe(
      [
        'A file: [c.pdf](My%20note.assets/c.pdf) end',
        '![pic](My%20note.assets/c.pdf)',
        '<img src="My%20note.assets/c.pdf" width="320">',
        '[Report](My%20note.assets/c.pdf)',
        '[other.pdf](My%20note.assets/other.pdf)',
      ].join('\n'),
    )
  })
})
