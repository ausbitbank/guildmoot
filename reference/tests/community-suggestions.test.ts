import { describe, expect, test } from 'bun:test'
import type { Client, ThreadChannel } from 'discord.js'
import { CommunityService } from '../src/community'
import type { Config } from '../src/config'
import { parseEmbed } from '../src/http'
import type { Logger } from '../src/logger'
import type { LoadedPreset } from '../src/preset'
import type { Store, SuggestionRecord } from '../src/store'

const GUILD_ID = '123456789012345678'
const CHANNEL_ID = '223456789012345678'
const THREAD_ID = '323456789012345678'

function service(options: { parentId?: string; starter?: string } = {}) {
  const sent: unknown[] = []
  const thread = {
    id: THREAD_ID,
    isThread: () => true,
    parentId: options.parentId ?? CHANNEL_ID,
    fetchStarterMessage: async () => ({
      content: options.starter ?? '**Problem**\nSearch is slow\n\n**Proposed change**\nAdd an index',
      embeds: [],
    }),
    send: async (payload: unknown) => {
      sent.push(payload)
      return { id: '423456789012345678' }
    },
  } as unknown as ThreadChannel

  const record: SuggestionRecord = {
    thread_id: THREAD_ID,
    guild_id: GUILD_ID,
    channel_id: CHANNEL_ID,
    author_id: '523456789012345678',
    title: 'Faster search',
    status: 'idea',
    created_at: '2026-12-10T00:00:00.000Z',
    updated_at: '2026-12-10T00:00:00.000Z',
  }
  const statusUpdates: { threadId: string; status: string }[] = []
  const store = {
    suggestionsSince: () => [record],
    managed: (kind: string, key: string) => (kind === 'channel' && key === 'suggestions' ? CHANNEL_ID : undefined),
    setSuggestionStatus: (threadId: string, status: string) => {
      statusUpdates.push({ threadId, status })
    },
  } as unknown as Store
  const client = {
    channels: { fetch: async () => thread },
    user: { id: '623456789012345678' },
  } as unknown as Client
  const config = {} as Config
  const loaded = {} as LoadedPreset
  const log = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} } as unknown as Logger
  return {
    service: new CommunityService(client, config, loaded, store, log),
    sent,
    statusUpdates,
  }
}

describe('suggestion integration API', () => {
  test('lists suggestion threads with their starter body and Discord URL', async () => {
    const { service: community } = service()
    const suggestions = await community.listSuggestions('2026-12-01T00:00:00.000Z', 10)
    expect(suggestions).toHaveLength(1)
    expect(suggestions[0]).toMatchObject({
      threadId: THREAD_ID,
      title: 'Faster search',
      status: 'idea',
      authorId: '523456789012345678',
      url: `https://discord.com/channels/${GUILD_ID}/${THREAD_ID}`,
    })
    expect(suggestions[0]!.body).toContain('Add an index')
    expect(suggestions[0]!.snippet).toContain('Search is slow')
  })

  test('posts a lifecycle embed into the suggestion thread', async () => {
    const { service: community, sent } = service()
    await community.commentSuggestion(THREAD_ID, {
      embed: {
        title: 'Faster search — update',
        description: 'This is live in production.',
        color: 0x59d39a,
        fields: [{ name: 'Status', value: 'Live in production', inline: true }],
      },
    })
    expect(sent).toHaveLength(1)
    const payload = sent[0] as { embeds: { data: { title?: string } }[]; allowedMentions?: unknown }
    expect(payload.allowedMentions).toEqual({ parse: [] })
    expect(payload.embeds[0]?.data.title).toBe('Faster search — update')
  })

  test('applies a suggestion status when the caller provides one', async () => {
    const { service: community, statusUpdates } = service()
    await community.commentSuggestion(THREAD_ID, { content: 'Planned for the next pass.', status: 'planned' })
    expect(statusUpdates).toEqual([{ threadId: THREAD_ID, status: 'planned' }])
  })

  test('refuses to comment outside the suggestions channel', async () => {
    const { service: community } = service({ parentId: '723456789012345678' })
    await expect(community.commentSuggestion(THREAD_ID, { content: 'hello' })).rejects.toThrow(
      'Suggestion thread not found',
    )
  })
})

describe('suggestion embed validation', () => {
  test('accepts the lifecycle embed shape', () => {
    const embed = parseEmbed({
      title: 'Faster search — update',
      description: 'This is live in production.',
      color: 0x59d39a,
      fields: [{ name: 'Status', value: 'Live in production', inline: true }],
      footer: { text: 'Guildmoot · feature suggestions' },
      timestamp: '2026-12-10T00:00:00.000Z',
    })
    expect(embed.title).toBe('Faster search — update')
    expect(embed.fields?.[0]).toEqual({ name: 'Status', value: 'Live in production', inline: true })
  })

  test('rejects an empty or unsafe embed', () => {
    expect(() => parseEmbed({})).toThrow('embed needs a title')
    expect(() => parseEmbed({ title: 'x', color: 99999999 })).toThrow('embed.color')
    expect(() => parseEmbed({ fields: Array.from({ length: 11 }, () => ({ name: 'a', value: 'b' })) })).toThrow(
      'at most 10 fields',
    )
  })
})
