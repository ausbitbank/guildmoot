import { describe, expect, test } from 'bun:test'
import { absoluteUrl, decodeEntities, firstLine, stripHtml, truncate } from '../src/format'

describe('format helpers', () => {
  test('truncates with an ellipsis and leaves short values alone', () => {
    expect(truncate('short', 10)).toBe('short')
    expect(truncate('abcdef', 4)).toBe('abc…')
  })

  test('decodes named and numeric entities', () => {
    expect(decodeEntities('A &amp; B &#65; &#x42;')).toBe('A & B A B')
  })

  test('strips scripts, styles and tags', () => {
    expect(stripHtml('<style>x</style><script>y</script><p>Hello <b>world</b></p>')).toBe('Hello world')
  })

  test('takes the first non-empty line', () => {
    expect(firstLine('\n\nFirst line\nSecond', 40)).toBe('First line')
  })

  test('resolves relative URLs against a base', () => {
    expect(absoluteUrl('/post', 'https://example.com')).toBe('https://example.com/post')
    expect(absoluteUrl('::')).toBeUndefined()
  })
})
