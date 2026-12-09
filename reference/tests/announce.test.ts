import { describe, expect, test } from 'bun:test'
import { announcementEmbed, kindColor, nativeAnnouncementContent } from '../src/announce'

describe('announcements', () => {
  test('builds an embed with a title, summary, link, image, and color', () => {
    const embed = announcementEmbed({
      title: 'Release 1.2',
      summary: 'What changed and where to read more.',
      url: 'https://example.test/release',
      image: 'https://example.test/card.png',
      kind: 'release',
    }).toJSON()

    expect(embed.title).toBe('Release 1.2')
    expect(embed.description).toBe('What changed and where to read more.')
    expect(embed.url).toBe('https://example.test/release')
    expect(embed.image?.url).toBe('https://example.test/card.png')
    expect(embed.color).toBe(kindColor('release'))
  })

  test('uses distinct colors for the kinds', () => {
    const colors = new Set(['announcement', 'release', 'event', 'digest'].map((kind) => kindColor(kind as never)))
    expect(colors.size).toBe(4)
  })

  test('truncates a long summary', () => {
    const embed = announcementEmbed({ title: 'Title', summary: 'x'.repeat(3000) }).toJSON()
    expect(embed.description?.length).toBe(2000)
  })

  test('omits a description that would only repeat the title', () => {
    const embed = announcementEmbed({ title: 'Release 1.2', summary: '  release 1.2  ' }).toJSON()
    expect(embed.description).toBeUndefined()
  })

  test('omits an empty description', () => {
    const embed = announcementEmbed({ title: 'Release 1.2', summary: '' }).toJSON()
    expect(embed.description).toBeUndefined()
  })

  test('builds native link-preview content with an optional role ping', () => {
    expect(nativeAnnouncementContent('https://example.test/video', '123')).toBe('<@&123>\nhttps://example.test/video')
    expect(nativeAnnouncementContent('https://example.test/video')).toBe('https://example.test/video')
  })
})
