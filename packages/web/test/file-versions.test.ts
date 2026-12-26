// The address a file is shown from: a new one when another file took its name.
import { describe, expect, it } from 'vitest'
import { noteFileVersions, shownAddress } from '../app/utils/file-versions'

describe('shownAddress', () => {
  it('is plain for a file that stays, versioned once another took its place', () => {
    const file = { path: 'A b/N.assets/image.png', size: 10, modified: 1000.4 }
    const href = '/files/A%20b/N.assets/image.png'
    expect(shownAddress(href)).toBe(href)
    noteFileVersions([file])
    noteFileVersions([file])
    expect(shownAddress(href)).toBe(href)
    noteFileVersions([{ ...file, size: 20, modified: 2000 }])
    expect(shownAddress(href)).toBe(`${href}?v=2000-20`)
    noteFileVersions([{ ...file, size: 30, modified: 3000 }])
    expect(shownAddress(href)).toBe(`${href}?v=3000-30`)
    expect(shownAddress('/files/A%20b/N.assets/other.png')).toBe('/files/A%20b/N.assets/other.png')
  })

  it('leaves other addresses alone', () => {
    expect(shownAddress('https://example.com/image.png')).toBe('https://example.com/image.png')
  })
})
