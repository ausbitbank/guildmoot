import type { Guild, GuildBasedChannel } from 'discord.js'
import type { ChannelSpec } from '../types'
import { linkChannels, placeholdersIn, titleFromMarkdown, truncate } from '../util/text'
import { channelNameMap } from './channels'
import type { SetupContext } from './context'
import { fetchChannel, isForum, isText } from './discord'
import { errorMessage, isPlannedId, managed, plannedId, remember } from './state'
interface StarterMessage {
  content?: string | null
  embeds?: ReadonlyArray<{ description?: string | null }>
  author?: { id: string }
}

function normalizeStarterText(value: string | null | undefined): string {
  return (value ?? '').replace(/\r\n?/g, '\n').trim()
}

function starterMatches(message: StarterMessage, body: string): boolean {
  const expected = normalizeStarterText(body)
  if (!expected) return false
  if (normalizeStarterText(message.content) === expected) return true
  return Boolean(message.embeds?.some((embed) => normalizeStarterText(embed.description) === expected))
}

async function starterContent(
  ctx: SetupContext,
  channel: GuildBasedChannel,
  spec: ChannelSpec,
  copyKey: string,
  warnings: string[],
): Promise<void> {
  const raw = ctx.loaded.copy.get(copyKey)
  if (!raw) return
  const content = linkChannels(raw, channelNameMap(ctx)).trim()
  if (content.length > 1900)
    warnings.push(`Starter copy "${copyKey}" is longer than 1900 characters; it will be truncated.`)
  const body = truncate(content, 1900)
  for (const placeholder of placeholdersIn(content)) {
    warnings.push(`Starter copy "${copyKey}" still contains the placeholder [${placeholder}].`)
  }

  const storeKey = `${spec.key}:${copyKey}`
  const existingId = managed(ctx, 'starter', storeKey)
  const entity = `starter:${storeKey}`
  const channelIsPlanned = isPlannedId(channel.id)

  if (isText(channel)) {
    if (ctx.dryRun && channelIsPlanned) {
      remember(ctx, 'starter', storeKey, plannedId('starter', storeKey))
      ctx.created.push(entity)
      return
    }
    const fetchExisting = async () => {
      if (!existingId || isPlannedId(existingId)) return null
      if (!channel.messages || typeof channel.messages.fetch !== 'function') return null
      return channel.messages.fetch(existingId).catch(() => null)
    }
    const findPinnedStarter = async () => {
      const botId = ctx.client.user?.id
      if (!botId || !channel.messages || typeof channel.messages.fetchPinned !== 'function') return null
      const pinned = await channel.messages.fetchPinned().catch(() => null)
      if (!pinned) return null
      for (const message of pinned.values()) {
        if (message.author?.id === botId && starterMatches(message, body)) return message
      }
      return null
    }
    const existing = (await fetchExisting()) ?? (channelIsPlanned ? null : await findPinnedStarter())
    if (ctx.dryRun) {
      if (existing && starterMatches(existing, body)) {
        remember(ctx, 'starter', storeKey, existing.id)
        ctx.reused.push(entity)
      } else if (existing) {
        remember(ctx, 'starter', storeKey, existing.id)
        ctx.updated.push(entity)
      } else if (existingId && !isPlannedId(existingId) && !channel.messages) {
        ctx.reused.push(entity)
      } else {
        remember(ctx, 'starter', storeKey, plannedId('starter', storeKey))
        ctx.created.push(entity)
      }
      return
    }
    if (existing) {
      if (!starterMatches(existing, body)) {
        await existing.edit({ content: body })
        ctx.updated.push(entity)
      } else {
        ctx.reused.push(entity)
      }
      remember(ctx, 'starter', storeKey, existing.id)
      return
    }
    const message = await channel.send({ content: body, allowedMentions: { parse: [] } })
    await message.pin().catch(() => warnings.push(`Could not pin #${spec.name}; grant Pin Messages.`))
    remember(ctx, 'starter', storeKey, message.id)
    ctx.created.push(entity)
    return
  }

  if (isForum(channel)) {
    if (ctx.dryRun && channelIsPlanned) {
      remember(ctx, 'starter', storeKey, plannedId('starter', storeKey))
      ctx.created.push(entity)
      return
    }
    const fetchExistingThread = async () => {
      if (!existingId || isPlannedId(existingId)) return null
      if (!channel.threads || typeof channel.threads.fetch !== 'function') return null
      return channel.threads.fetch(existingId).catch(() => null)
    }
    const existing = await fetchExistingThread()
    if (existing) {
      if (ctx.dryRun) {
        remember(ctx, 'starter', storeKey, existing.id)
        ctx.reused.push(entity)
        return
      }
      const starter = await existing.fetchStarterMessage().catch(() => null)
      if (starter && starter.content !== body) {
        await starter.edit({ content: body }).catch(() => null)
        ctx.updated.push(entity)
      } else {
        ctx.reused.push(entity)
      }
      remember(ctx, 'starter', storeKey, existing.id)
      return
    }
    if (ctx.dryRun) {
      remember(ctx, 'starter', storeKey, plannedId('starter', storeKey))
      ctx.created.push(entity)
      return
    }
    const thread = await channel.threads.create({
      name: titleFromMarkdown(content, copyKey),
      message: { content: body },
      reason: 'Guildmoot starter content',
    })
    remember(ctx, 'starter', storeKey, thread.id)
    ctx.created.push(entity)
    return
  }

  warnings.push(`#${spec.name} cannot hold starter content (type ${channel.type}).`)
}

export async function postStarterContent(ctx: SetupContext, guild: Guild, warnings: string[]): Promise<void> {
  if (ctx.config.preserveLayout) return
  for (const spec of ctx.loaded.preset.channels) {
    if (!spec.starters?.length) continue
    const channelId = managed(ctx, 'channel', spec.key)
    if (!channelId) continue
    let channel: GuildBasedChannel | null = null
    try {
      channel = await fetchChannel(guild, channelId)
    } catch (error) {
      for (const copyKey of spec.starters) {
        ctx.failed.push({ entity: `starter:${spec.key}:${copyKey}`, error: errorMessage(error) })
      }
      continue
    }
    if (!channel) continue
    for (const copyKey of spec.starters) {
      try {
        await starterContent(ctx, channel, spec, copyKey, warnings)
      } catch (error) {
        ctx.failed.push({ entity: `starter:${spec.key}:${copyKey}`, error: errorMessage(error) })
      }
    }
  }
}
