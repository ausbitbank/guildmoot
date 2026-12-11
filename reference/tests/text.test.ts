import { describe, expect, test } from 'bun:test'
import { linkChannels, parseDuration, placeholdersIn, titleFromMarkdown, truncate } from '../src/util/text'

describe('text helpers', () => {
  test('links known channel names and leaves unknown ones alone', () => {
    const channels = new Map([['help', '111']])
    expect(linkChannels('Ask in #help, not #general.', channels)).toBe('Ask in <#111>, not #general.')
    expect(linkChannels('Already <#222> linked.', channels)).toBe('Already <#222> linked.')
    expect(linkChannels('Read https://example.com/page#help for details.', channels)).toBe(
      'Read https://example.com/page#help for details.',
    )
  })

  test('finds placeholders', () => {
    expect(placeholdersIn('Welcome to [PROJECT], read [DOCS LINK].')).toEqual(['PROJECT', 'DOCS LINK'])
  })

  test('uses the first heading as a thread title', () => {
    expect(titleFromMarkdown('# How to ask for help\n\nBody', 'fallback')).toBe('How to ask for help')
    expect(titleFromMarkdown('No heading', 'fallback')).toBe('fallback')
  })

  test('truncates with an ellipsis', () => {
    expect(truncate('abcdef', 4)).toBe('abc…')
    expect(truncate('abc', 4)).toBe('abc')
  })

  test('parses durations', () => {
    expect(parseDuration('5m')).toBe(300_000)
    expect(() => parseDuration('5')).toThrow()
  })
})
