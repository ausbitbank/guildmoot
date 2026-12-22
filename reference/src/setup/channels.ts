import {
  ChannelType,
  type CategoryChannel,
  type ForumChannel,
  type Guild,
  type GuildBasedChannel,
  type GuildChannel,
  type OverwriteResolvable,
} from 'discord.js'
import {
  CHANNEL_TYPES,
  channelOverwrites,
  compatibleType,
  staffOverwrites,
  type PresetChannelType,
} from '../permissions'
import type { CategorySpec, ChannelSpec } from '../types'
import { bestEffort } from '../util/best-effort'
import { SetupError } from '../util/errors'
import type { SetupContext } from './context'
import { fetchChannel, isText } from './discord'
import { channelDrift, type LiveChannelLike } from './drift'
import { applyChannelIcon } from './icons'
import { memberRoleId, staffRoleIds } from './roles'
import { isPlannedId, managed, managedIds, plannedId, remember } from './state'

/**
 * Forum tags are additive on an existing channel. Discord caps a forum at 20
 * tags, so this reports tags that could not be added rather than throwing.
 */
export function mergeForumTags(
  existing: readonly { id?: string; name: string }[],
  wanted: readonly string[],
  limit = 20,
): { added: string[]; skipped: string[] } {
  const have = new Set(existing.map((tag) => tag.name.toLowerCase()))
  const added: string[] = []
  const skipped: string[] = []
  for (const name of wanted) {
    if (have.has(name.toLowerCase())) continue
    if (existing.length + added.length >= limit) {
      skipped.push(name)
      continue
    }
    added.push(name)
    have.add(name.toLowerCase())
  }
  return { added, skipped }
}

function botId(ctx: SetupContext): string {
  const id = ctx.client.user?.id
  if (!id) throw new SetupError('The bot is not connected yet; retry setup once it is ready.')
  return id
}

export async function ensureCategory(
  ctx: SetupContext,
  guild: Guild,
  spec: CategorySpec,
  warnings: string[],
): Promise<string> {
  const names = [spec.name, ...(spec.aliases ?? [])].map((name) => name.toLowerCase())
  const envId = ctx.config.channelOverrides[spec.key]
  const storedId = managed(ctx, 'category', spec.key)
  const existing =
    (envId ? await fetchChannel(guild, envId) : null) ??
    (storedId && !isPlannedId(storedId) ? await fetchChannel(guild, storedId) : null) ??
    guild.channels.cache.find(
      (channel) => channel.type === ChannelType.GuildCategory && names.includes(channel.name.toLowerCase()),
    ) ??
    null

  if (existing) {
    if (existing.type !== ChannelType.GuildCategory) {
      warnings.push(`"${spec.name}" exists but is not a category; creating a new category.`)
    } else {
      if (ctx.config.preserveLayout) {
        remember(ctx, 'category', spec.key, existing.id)
        ctx.reused.push(`category:${spec.name}`)
        return existing.id
      }
      const desiredOverwrites = spec.staffOnly
        ? staffOverwrites({
            everyoneId: guild.roles.everyone.id,
            botId: botId(ctx),
            staffRoleIds: await staffRoleIds(ctx),
          })
        : undefined
      const drift = channelDrift({
        live: existing as unknown as LiveChannelLike,
        desired: { name: spec.name },
        desiredOverwrites,
      })
      if (drift.drift) {
        if (drift.overwrites?.drift) {
          warnings.push(`Permissions on category "${spec.name}" will be replaced (${drift.replacements}).`)
        }
        if (!ctx.dryRun) {
          if (existing.name !== spec.name) {
            await bestEffort(existing.setName(spec.name, 'Guildmoot setup'), ctx.log, `rename category ${spec.name}`)
          }
          if (spec.staffOnly) {
            await bestEffort(
              existing.permissionOverwrites.set(desiredOverwrites!, 'Guildmoot setup'),
              ctx.log,
              `set staff permissions on category ${spec.name}`,
            )
          }
        }
        remember(ctx, 'category', spec.key, existing.id)
        ctx.updated.push(`category:${spec.name}`)
        return existing.id
      }
      remember(ctx, 'category', spec.key, existing.id)
      ctx.reused.push(`category:${spec.name}`)
      return existing.id
    }
  }

  if (ctx.dryRun) {
    const id = plannedId('category', spec.key)
    remember(ctx, 'category', spec.key, id)
    ctx.created.push(`category:${spec.name}`)
    return id
  }

  const category = await guild.channels.create({
    name: spec.name,
    type: ChannelType.GuildCategory,
    permissionOverwrites: spec.staffOnly
      ? staffOverwrites({
          everyoneId: guild.roles.everyone.id,
          botId: botId(ctx),
          staffRoleIds: await staffRoleIds(ctx),
        })
      : undefined,
    reason: 'Guildmoot setup',
  })
  remember(ctx, 'category', spec.key, category.id)
  ctx.created.push(`category:${spec.name}`)
  return category.id
}

async function channelOverwritesFor(
  ctx: SetupContext,
  guild: Guild,
  channel: ChannelSpec,
): Promise<OverwriteResolvable[]> {
  return channelOverwrites({
    everyoneId: guild.roles.everyone.id,
    botId: botId(ctx),
    access: channel.access,
    type: channel.type,
    staffRoleIds: await staffRoleIds(ctx),
    memberRoleId: await memberRoleId(ctx, channel.memberRole),
    canMentionEveryone: ctx.canMentionEveryone,
  })
}

export async function ensureChannel(
  ctx: SetupContext,
  guild: Guild,
  categoryId: string,
  spec: ChannelSpec,
  warnings: string[],
): Promise<string> {
  const community = guild.features.includes('COMMUNITY')
  const wantedType = (spec.type === 'forum' || spec.type === 'announcement') && !community ? 'text' : spec.type
  const envId = ctx.config.channelOverrides[spec.key]
  const storedId = managed(ctx, 'channel', spec.key)
  let existing = envId
    ? await fetchChannel(guild, envId)
    : storedId && !isPlannedId(storedId)
      ? await fetchChannel(guild, storedId)
      : null

  if (existing && !compatibleType(existing.type, spec.type)) {
    warnings.push(`Channel #${spec.name} exists but has type ${existing.type}; creating a compatible channel instead.`)
    existing = null
  }
  if (
    existing &&
    community &&
    existing.type === ChannelType.GuildText &&
    (spec.type === 'forum' || spec.type === 'announcement')
  ) {
    warnings.push(
      `#${spec.name} is still a text fallback from a Community-off install; delete the channel and rerun setup to create a ${spec.type}.`,
    )
  }
  if (!existing) {
    existing =
      guild.channels.cache.find(
        (channel) => channel.name.toLowerCase() === spec.name.toLowerCase() && compatibleType(channel.type, spec.type),
      ) ?? null
  }

  if (existing) {
    const desiredOverwrites = ctx.config.preserveLayout ? undefined : await channelOverwritesFor(ctx, guild, spec)
    const drift = channelDrift({
      live: existing as unknown as LiveChannelLike,
      desired: { name: spec.name, topic: spec.topic, slowmodeSeconds: spec.slowmodeSeconds, forumTags: spec.forumTags },
      categoryId,
      skipName: Boolean(envId),
      desiredOverwrites,
    })
    if (drift.drift) {
      if (drift.overwrites?.drift) {
        warnings.push(`Permissions on #${spec.name} will be replaced (${drift.replacements}).`)
      }
      if (ctx.dryRun) {
        remember(ctx, 'channel', spec.key, existing.id)
        ctx.updated.push(`channel:${spec.name}`)
        return existing.id
      }
    }
    if (!ctx.config.preserveLayout && !envId && existing.name !== spec.name && 'setName' in existing) {
      await bestEffort(existing.setName(spec.name, 'Guildmoot setup'), ctx.log, `rename #${spec.name}`)
    }
    if (drift.fields.includes('category') && 'setParent' in existing) {
      await bestEffort(existing.setParent(categoryId, { lockPermissions: false }), ctx.log, `move #${spec.name}`)
    }
    if (!ctx.config.preserveLayout && drift.overwrites?.drift && 'permissionOverwrites' in existing) {
      await existing.permissionOverwrites
        .set(desiredOverwrites!, 'Guildmoot setup')
        .catch((error: unknown) => warnings.push(`Could not update permissions on #${spec.name}: ${String(error)}`))
    }
    if (spec.topic && drift.fields.includes('topic') && isText(existing) && spec.type !== 'voice') {
      await bestEffort(existing.setTopic(spec.topic, 'Guildmoot setup'), ctx.log, `set topic on #${spec.name}`)
    }
    if (spec.slowmodeSeconds !== undefined && drift.fields.includes('slowmode') && isText(existing)) {
      await bestEffort(
        existing.setRateLimitPerUser(spec.slowmodeSeconds, 'Guildmoot setup'),
        ctx.log,
        `set slowmode on #${spec.name}`,
      )
    }
    if (spec.forumTags?.length && existing.type === ChannelType.GuildForum) {
      const forum = existing as ForumChannel
      const { added, skipped } = mergeForumTags(forum.availableTags, spec.forumTags)
      if (added.length > 0) {
        await forum
          .setAvailableTags(
            [
              ...forum.availableTags.map((tag) => ({
                id: tag.id,
                name: tag.name,
                moderated: tag.moderated,
                emoji: tag.emoji ?? undefined,
              })),
              ...added.map((name) => ({ name })),
            ],
            'Guildmoot setup',
          )
          .catch((error: unknown) => warnings.push(`Could not add forum tags to #${spec.name}: ${String(error)}`))
      }
      if (skipped.length > 0) {
        warnings.push(`#${spec.name} is at Discord's 20-tag limit; missing tags: ${skipped.join(', ')}.`)
      }
    }
    if (spec.type === 'announcement' && existing.type === ChannelType.GuildText) {
      warnings.push(
        `#${spec.name} is a text channel. Enable Community and convert it to an announcement channel for crossposts.`,
      )
    }
    if (spec.type === 'forum' && existing.type === ChannelType.GuildText) {
      warnings.push(`#${spec.name} is a text channel. Enable Community and recreate it as a forum to get tags.`)
    }
    await applyChannelIcon(ctx, existing, spec, warnings)
    remember(ctx, 'channel', spec.key, existing.id)
    if (drift.drift) ctx.updated.push(`channel:${spec.name}`)
    else ctx.reused.push(`channel:${spec.name}`)
    return existing.id
  }

  if (wantedType !== spec.type) {
    warnings.push(`Created #${spec.name} as text because the server is not a Community server.`)
  }
  if (ctx.dryRun) {
    const id = plannedId('channel', spec.key)
    remember(ctx, 'channel', spec.key, id)
    ctx.created.push(`channel:${spec.name}`)
    return id
  }
  const base = {
    name: spec.name,
    parent: categoryId,
    permissionOverwrites: await channelOverwritesFor(ctx, guild, spec),
    reason: 'Guildmoot setup',
  }
  const create = (type: PresetChannelType) => {
    if (type === ChannelType.GuildVoice) return guild.channels.create({ ...base, type })
    if (type === ChannelType.GuildForum) {
      return guild.channels.create({
        ...base,
        type,
        topic: spec.topic,
        availableTags: spec.forumTags?.map((name) => ({ name })),
      })
    }
    return guild.channels.create({ ...base, type, topic: spec.topic })
  }

  let channel: GuildBasedChannel
  try {
    channel = await create(CHANNEL_TYPES[wantedType])
  } catch (error) {
    if (spec.type === 'announcement' || spec.type === 'forum') {
      warnings.push(`Could not create #${spec.name} as ${spec.type}; falling back to text (${String(error)}).`)
      channel = await create(ChannelType.GuildText)
    } else {
      throw new SetupError(`Could not create #${spec.name}: ${String(error)}`)
    }
  }
  await applyChannelIcon(ctx, channel, spec, warnings)
  remember(ctx, 'channel', spec.key, channel.id)
  ctx.created.push(`channel:${spec.name}`)
  return channel.id
}

export function channelNameMap(ctx: SetupContext): Map<string, string> {
  const map = new Map<string, string>()
  for (const [key, id] of managedIds(ctx, 'channel')) {
    const spec = ctx.loaded.channels.get(key)
    if (spec) map.set(spec.name, id)
  }
  return map
}

export async function arrangeCategories(ctx: SetupContext, guild: Guild, warnings: string[]): Promise<void> {
  if (ctx.dryRun) return
  for (const [index, spec] of ctx.loaded.preset.categories.entries()) {
    const id = managed(ctx, 'category', spec.key)
    const category = id ? guild.channels.cache.get(id) : undefined
    if (category && category.type === ChannelType.GuildCategory) {
      const categoryChannel = category as CategoryChannel
      if (categoryChannel.position === index) continue
      await categoryChannel.setPosition(index, { reason: 'Guildmoot layout' }).catch((error: unknown) => {
        warnings.push(`Could not order category ${spec.name}: ${String(error)}`)
      })
      ctx.updated.push(`category-order:${spec.name}`)
    }
  }
}

export async function arrangeChannels(ctx: SetupContext, guild: Guild, warnings: string[]): Promise<void> {
  if (ctx.dryRun) return
  for (const category of ctx.loaded.preset.categories) {
    const specs = ctx.loaded.preset.channels.filter((channel) => channel.category === category.key)
    for (const [index, spec] of specs.entries()) {
      const id = managed(ctx, 'channel', spec.key)
      const channel = id ? guild.channels.cache.get(id) : undefined
      if (channel && 'setPosition' in channel) {
        const guildChannel = channel as GuildChannel
        if (guildChannel.position === index) continue
        await guildChannel.setPosition(index, { reason: 'Guildmoot layout' }).catch((error: unknown) => {
          warnings.push(`Could not order #${spec.name}: ${String(error)}`)
        })
        ctx.updated.push(`channel-order:${spec.name}`)
      }
    }
  }
}
