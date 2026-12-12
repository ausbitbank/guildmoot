import type { Guild, GuildBasedChannel } from 'discord.js'
import type { ChannelSpec } from '../types'
import { linkChannels, placeholdersIn, titleFromMarkdown, truncate } from '../util/text'
import { channelNameMap } from './channels'
import type { SetupContext } from './context'
import { fetchChannel, isForum, isText } from './discord'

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
  const existingId = ctx.store.managed('starter', storeKey)

  if (isText(channel)) {
    const existing = existingId ? await channel.messages.fetch(existingId).catch(() => null) : null
    if (existing) {
      await existing.edit({ content: body }).catch(() => null)
      await existing.pin().catch(() => warnings.push(`Could not pin #${spec.name}; grant Pin Messages.`))
      ctx.store.setManaged('starter', storeKey, existing.id)
      return
    }
    const message = await channel.send({ content: body, allowedMentions: { parse: [] } })
    await message.pin().catch(() => warnings.push(`Could not pin #${spec.name}; grant Pin Messages.`))
    ctx.store.setManaged('starter', storeKey, message.id)
    return
  }

  if (isForum(channel)) {
    const existing = existingId ? await channel.threads.fetch(existingId).catch(() => null) : null
    if (existing) {
      const starter = await existing.fetchStarterMessage().catch(() => null)
      if (starter) await starter.edit({ content: body }).catch(() => null)
      ctx.store.setManaged('starter', storeKey, existing.id)
      return
    }
    const thread = await channel.threads.create({
      name: titleFromMarkdown(content, copyKey),
      message: { content: body },
      reason: 'Guildmoot starter content',
    })
    ctx.store.setManaged('starter', storeKey, thread.id)
    return
  }

  warnings.push(`#${spec.name} cannot hold starter content (type ${channel.type}).`)
}

export async function postStarterContent(ctx: SetupContext, guild: Guild, warnings: string[]): Promise<void> {
  if (ctx.config.preserveLayout) return
  for (const spec of ctx.loaded.preset.channels) {
    if (!spec.starters?.length) continue
    const channelId = ctx.store.managed('channel', spec.key)
    if (!channelId) continue
    const channel = await fetchChannel(guild, channelId)
    if (!channel) continue
    for (const copyKey of spec.starters) {
      await starterContent(ctx, channel, spec, copyKey, warnings)
    }
  }
}
