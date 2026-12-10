import { describe, expect, test } from 'bun:test'
import { ChannelType } from 'discord.js'
import type { Client, Guild, ThreadChannel } from 'discord.js'
import { CommunityService } from '../src/community'
import type { Config } from '../src/config'
import { parseEmbed } from '../src/http'
import type { Logger } from '../src/logger'
import type { LoadedPreset } from '../src/preset'
import type { Store, SuggestionRecord } from '../src/store'

const GUILD_ID = 'guild-1'
const CHANNEL_ID = 'channel-1'
const THREAD_ID = 'thread-1'

function service(options: { parentId?: string; starter?: string } = {}) {
  const sent: unknown[] = []
  const edited: unknown[] = []
  const thread = {
    id: THREAD_ID,
    name: 'Faster search',
    isThread: () => true,
    parentId: options.parentId ?? CHANNEL_ID,
    fetchStarterMessage: async () => ({
      content: options.starter ?? '**Problem**\nSearch is slow\n\n**Proposed change**\nAdd an index',
      embeds: [],
    }),
    messages: {
      fetch: async () => ({
        embeds: [{ title: 'Approval needed' }],
        edit: async (payload: unknown) => {
          edited.push(payload)
          return payload
        },
      }),
    },
    send: async (payload: unknown) => {
      sent.push(payload)
      return { id: 'message-1' }
    },
  } as unknown as ThreadChannel

  const record: SuggestionRecord = {
    thread_id: THREAD_ID,
    guild_id: GUILD_ID,
    channel_id: CHANNEL_ID,
    author_id: 'user-1',
    title: 'Faster search',
    status: 'idea',
    created_at: '2026-12-10T00:00:00.000Z',
    updated_at: '2026-12-10T00:00:00.000Z',
  }
  const statusUpdates: { threadId: string; status: string }[] = []
  let approval: Record<string, unknown> | undefined
  const store = {
    suggestionsSince: () => [record],
    managed: (kind: string, key: string) => (kind === 'channel' && key === 'suggestions' ? CHANNEL_ID : undefined),
    suggestionApproval: () => approval,
    requestSuggestionApproval: (input: Record<string, unknown>) => {
      approval = approval || {
        thread_id: input.threadId,
        guild_id: GUILD_ID,
        status: 'pending',
        decision_id: input.decisionId ?? null,
        summary: input.summary ?? null,
        score: input.score ?? null,
        rationale: input.rationale ?? null,
        message_id: null,
        requested_at: '2026-12-10T00:00:00.000Z',
        resolved_at: null,
        resolved_by: null,
        note: null,
      }
      return approval
    },
    setSuggestionApprovalMessage: (_threadId: string, messageId: string) => {
      approval = { ...approval, message_id: messageId }
    },
    resolveSuggestionApproval: (
      _threadId: string,
      status: string,
      resolvedBy: string,
      note?: string,
    ) => {
      approval = { ...approval, status, resolved_by: resolvedBy, resolved_at: '2026-12-10T00:00:00.000Z', note: note ?? null }
    },
    setSuggestionStatus: (threadId: string, status: string) => {
      statusUpdates.push({ threadId, status })
    },
  } as unknown as Store
  const client = {
    channels: { fetch: async () => thread },
    user: { id: 'bot-1' },
  } as unknown as Client
  const config = {} as Config
  const loaded = {} as LoadedPreset
  const log = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} } as unknown as Logger
  return {
    service: new CommunityService(client, config, loaded, store, log),
    sent,
    edited,
    statusUpdates,
    approval: () => approval,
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
      authorId: 'user-1',
      url: `https://discord.com/channels/${GUILD_ID}/${THREAD_ID}`,
    })
    expect(suggestions[0]!.body).toContain('Add an index')
    expect(suggestions[0]!.snippet).toContain('Search is slow')
  })

  test('a suggestion needs only a title and one line', async () => {
    const created: { name: string; message: { content: string } }[] = []
    const forum = {
      id: CHANNEL_ID,
      type: ChannelType.GuildForum,
      availableTags: [{ id: 'tag-idea', name: 'idea' }],
      threads: {
        create: async (payload: { name: string; message: { content: string } }) => {
          created.push(payload)
          return { id: THREAD_ID }
        },
      },
    }
    const store = {
      managed: (kind: string, key: string) => (kind === 'channel' && key === 'suggestions' ? CHANNEL_ID : undefined),
      createSuggestion: () => {},
    }
    const client = { channels: { fetch: async () => forum } }
    const log = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }
    const community = new CommunityService(
      client as unknown as Client,
      {} as Config,
      {} as LoadedPreset,
      store as unknown as Store,
      log as unknown as Logger,
    )

    await community.createSuggestion(
      { id: GUILD_ID } as Guild,
      'user-1',
      { title: 'Faster search', request: 'Search should be faster.' },
    )

    expect(created).toHaveLength(1)
    expect(created[0]!.message.content).toBe("**What I'd like**\nSearch should be faster.\n\n— suggested by <@user-1>")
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

  test('creates and resolves an owner approval prompt', async () => {
    const { service: community, sent, edited, approval } = service()
    const requested = await community.requestApproval(THREAD_ID, {
      decisionId: '2026-12-10-faster-search.md',
      summary: 'A small index will fix the slow search.',
      rationale: 'Strong signal with a small test.',
    })
    expect(requested?.status).toBe('pending')
    expect(sent).toHaveLength(1)
    const payload = sent[0] as { components?: unknown[] }
    expect(payload.components).toHaveLength(1)

    const embed = (sent[0] as { embeds: { data: { fields: { name: string }[] } }[] }).embeds[0]?.data
    const names = embed?.fields.map(field => field.name) ?? []
    expect(names).toContain('Why')
    expect(names).not.toContain('Assessment')
    expect(names).not.toContain('Kind')

    const resolved = await community.resolveApproval(THREAD_ID, 'approved', 'user-1', 'Looks good.')
    expect(resolved?.status).toBe('approved')
    expect(approval()?.resolved_by).toBe('user-1')
    expect(edited).toHaveLength(1)
  })

  test('refuses to comment outside the suggestions channel', async () => {
    const { service: community } = service({ parentId: 'other-channel' })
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
