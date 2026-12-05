import { describe, expect, it } from 'vitest'
import { revealedBody } from './chapterThoughts'

describe('revealedBody', () => {
  it('leaves plain text untouched', () => {
    expect(revealedBody('just a normal comment', [])).toBe('just a normal comment')
  })

  it('inlines a spoiler block in place of its marker', () => {
    const body = revealedBody('before [spoiler #0] after', [{ ordinal: 0, content: 'the twist' }])
    expect(body).toBe('before the twist after')
  })

  it('resolves markers out of order by ordinal, not position', () => {
    const body = revealedBody('[spoiler #1] then [spoiler #0]', [
      { ordinal: 0, content: 'first written' },
      { ordinal: 1, content: 'second written' },
    ])
    expect(body).toBe('second written then first written')
  })

  it('falls back to a placeholder for a marker with no matching block', () => {
    expect(revealedBody('[spoiler #5] text', [])).toBe('[spoiler] text')
  })
})
