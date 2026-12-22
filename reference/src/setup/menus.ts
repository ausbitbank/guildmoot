import { createHash } from 'node:crypto'
import {
  ActionRowBuilder,
  EmbedBuilder,
  StringSelectMenuBuilder,
  StringSelectMenuOptionBuilder,
  type Guild,
} from 'discord.js'
import type { MenuKind, Preset } from '../types'
import { truncate } from '../util/text'
import type { SetupContext } from './context'
import { fetchChannel, isText } from './discord'
import { errorMessage, isPlannedId, managed, plannedId, remember } from './state'

export interface RoleMenuPayload {
  kind: MenuKind
  title: string
  description: string
  color: number
  customId: string
  placeholder: string
  minValues: number
  maxValues: number
  options: { label: string; value: string; description: string; emoji: string }[]
}

const MENUS: { kind: MenuKind; title: string; description: string }[] = [
  {
    kind: 'ping',
    title: 'Ping roles',
    description: 'Choose the pings you want. You can change this at any time by using this menu again.',
  },
  {
    kind: 'interest',
    title: 'Interest roles',
    description: 'These roles are cosmetic and never ping. They help people find each other.',
  },
]

export function normalizeEmoji(value: unknown): string {
  if (typeof value === 'string') {
    const raw = value.trim()
    const custom = /^([A-Za-z0-9_]{2,32}):(\d{16,20})$/.exec(raw)
    if (custom) return `${custom[1]}:${custom[2]}`
    const discord = /^<?a?:?([A-Za-z0-9_]{2,32}):(\d{16,20})>?$/.exec(raw)
    if (discord) return `${discord[1]}:${discord[2]}`
    return raw
  }
  if (value && typeof value === 'object') {
    const emoji = value as { id?: string | null; name?: string | null }
    if (emoji.id) return `${emoji.name ?? ''}:${emoji.id}`
    if (emoji.name) return String(emoji.name)
  }
  return ''
}

export function desiredRoleMenus(preset: Preset): RoleMenuPayload[] {
  const result: RoleMenuPayload[] = []
  for (const menu of MENUS) {
    const enabled =
      menu.kind === 'ping' ? preset.onboarding.pingMenu !== false : preset.onboarding.interestMenu !== false
    if (!enabled) continue
    const roles = preset.roles.filter((role) => role.selfServe?.menu === menu.kind)
    if (roles.length === 0) continue
    result.push({
      kind: menu.kind,
      title: `${preset.name} · ${menu.title}`,
      description: menu.description,
      color: 0x2f81f7,
      customId: `gw:roles:${menu.kind}`,
      placeholder: `Choose your ${menu.kind} roles`,
      minValues: 0,
      maxValues: roles.length,
      options: roles.map((role) => ({
        label: role.name,
        value: role.key,
        description: truncate(role.selfServe?.description ?? role.description ?? role.name, 100),
        emoji: normalizeEmoji(role.selfServe?.emoji ?? '🔹'),
      })),
    })
  }
  return result
}

function fingerprint(value: {
  title: string
  description: string
  color: number
  customId: string
  placeholder: string
  minValues: number
  maxValues: number
  options: { label: string; value: string; description: string; emoji: string }[]
}): string {
  const canonical = {
    title: value.title,
    description: value.description,
    color: value.color,
    customId: value.customId,
    placeholder: value.placeholder,
    minValues: value.minValues,
    maxValues: value.maxValues,
    options: value.options.map((option) => ({
      label: option.label,
      value: option.value,
      description: option.description,
      emoji: normalizeEmoji(option.emoji),
    })),
  }
  return createHash('sha256').update(JSON.stringify(canonical)).digest('hex')
}

export function menuFingerprint(payload: RoleMenuPayload): string {
  return fingerprint(payload)
}

function rawData(value: unknown): Record<string, unknown> {
  if (value && typeof value === 'object' && 'data' in value) {
    const data = (value as { data?: unknown }).data
    if (data && typeof data === 'object') return data as Record<string, unknown>
  }
  return (value ?? {}) as Record<string, unknown>
}

function stringField(raw: Record<string, unknown>, camel: string, snake: string, source?: unknown): string {
  const fromRaw = raw[camel] ?? raw[snake]
  if (typeof fromRaw === 'string') return fromRaw
  if (source && typeof source === 'object') {
    const sourceValue = (source as Record<string, unknown>)[camel]
    if (typeof sourceValue === 'string') return sourceValue
  }
  return ''
}

function numberField(
  raw: Record<string, unknown>,
  camel: string,
  snake: string,
  source: unknown,
  fallback: number,
): number {
  const fromRaw = raw[camel] ?? raw[snake]
  if (typeof fromRaw === 'number') return fromRaw
  if (source && typeof source === 'object') {
    const sourceValue = (source as Record<string, unknown>)[camel]
    if (typeof sourceValue === 'number') return sourceValue
  }
  return fallback
}

/**
 * Normalises a fetched Discord message (or a plain fake in tests) into the
 * same canonical fingerprint as the desired payload. Returns null when the
 * message does not contain a role-menu embed and select row.
 */
export function messageMenuFingerprint(message: unknown): string | null {
  if (!message || typeof message !== 'object') return null
  const source = message as Record<string, unknown>
  const embeds = Array.isArray(source.embeds) ? source.embeds : []
  const embedSource = embeds[0]
  if (!embedSource) return null
  const embed = rawData(embedSource)
  const title = stringField(embed, 'title', 'title', embedSource)
  const description = stringField(embed, 'description', 'description', embedSource)
  const color = numberField(embed, 'color', 'color', embedSource, 0)
  const rows = Array.isArray(source.components) ? source.components : []
  const rowSource = rows[0]
  if (!rowSource) return null
  const row = rawData(rowSource)
  const rowComponents = Array.isArray(row.components)
    ? row.components
    : Array.isArray((rowSource as { components?: unknown[] }).components)
      ? (rowSource as { components: unknown[] }).components
      : []
  const selectSource = rowComponents[0]
  if (!selectSource) return null
  const select = rawData(selectSource)
  const customId =
    stringField(select, 'custom_id', 'customId', selectSource) ||
    stringField(select, 'customId', 'custom_id', selectSource)
  if (!customId) return null
  const placeholder = stringField(select, 'placeholder', 'placeholder', selectSource)
  const minValues = numberField(select, 'min_values', 'minValues', selectSource, 0)
  const maxValues = numberField(select, 'max_values', 'maxValues', selectSource, 1)
  const rawOptions = Array.isArray(select.options)
    ? select.options
    : Array.isArray((selectSource as { options?: unknown[] }).options)
      ? (selectSource as { options: unknown[] }).options
      : []
  const options = rawOptions.map((optionSource) => {
    const option = rawData(optionSource)
    const emojiSource = option.emoji ?? (optionSource as { emoji?: unknown })?.emoji
    return {
      label: stringField(option, 'label', 'label', optionSource),
      value: stringField(option, 'value', 'value', optionSource),
      description: stringField(option, 'description', 'description', optionSource),
      emoji: normalizeEmoji(rawData(emojiSource)),
    }
  })
  return fingerprint({ title, description, color, customId, placeholder, minValues, maxValues, options })
}

export async function postRoleMenus(
  ctx: SetupContext,
  guild: Guild,
  warnings: string[] = [],
  force = false,
): Promise<Record<string, string>> {
  if (ctx.config.preserveLayout) return {}
  const preset = ctx.loaded.preset
  const channelKey = preset.onboarding.roleMenuChannel
  const channelId = managed(ctx, 'channel', channelKey)
  if (!channelId) return {}
  const desired = desiredRoleMenus(preset)
  if (desired.length === 0) return {}
  const result: Record<string, string> = {}

  if (ctx.dryRun && isPlannedId(channelId)) {
    for (const menu of desired) {
      const previousId = managed(ctx, 'menu', menu.kind)
      if (previousId && !force) {
        ctx.updated.push(`role-menu:${menu.kind}`)
        result[menu.kind] = previousId
      } else {
        ctx.created.push(`role-menu:${menu.kind}`)
        result[menu.kind] = plannedId('menu', menu.kind)
      }
      remember(ctx, 'menu', menu.kind, result[menu.kind])
    }
    return result
  }

  const channel = await fetchChannel(guild, channelId)
  if (!isText(channel)) {
    warnings.push(`Role menu channel #${channelKey} is not a text or announcement channel.`)
    return {}
  }

  for (const menu of desired) {
    try {
      const payload = menu
      const desiredFp = menuFingerprint(payload)
      const previousId = managed(ctx, 'menu', payload.kind)
      const previous =
        previousId && !isPlannedId(previousId) ? await channel.messages.fetch(previousId).catch(() => null) : null

      if (!force && previous) {
        const fetchedFp = messageMenuFingerprint(previous)
        if (fetchedFp === desiredFp) {
          if (managed(ctx, 'menu-fingerprint', payload.kind) !== desiredFp) {
            remember(ctx, 'menu-fingerprint', payload.kind, desiredFp)
          }
          ctx.reused.push(`role-menu:${payload.kind}`)
          result[payload.kind] = previous.id
          continue
        }
        if (ctx.dryRun) {
          remember(ctx, 'menu', payload.kind, previous.id)
          ctx.updated.push(`role-menu:${payload.kind}`)
          result[payload.kind] = previous.id
          continue
        }
        await previous.edit({
          embeds: [buildEmbed(payload)],
          components: [buildRow(payload)],
          allowedMentions: { parse: [] },
        })
        remember(ctx, 'menu', payload.kind, previous.id)
        remember(ctx, 'menu-fingerprint', payload.kind, desiredFp)
        ctx.updated.push(`role-menu:${payload.kind}`)
        result[payload.kind] = previous.id
        continue
      }

      if (ctx.dryRun) {
        const id = plannedId('menu', payload.kind)
        remember(ctx, 'menu', payload.kind, id)
        ctx.created.push(`role-menu:${payload.kind}`)
        result[payload.kind] = id
        continue
      }

      if (force && previous) await previous.delete().catch(() => null)
      const message = await channel.send({
        embeds: [buildEmbed(payload)],
        components: [buildRow(payload)],
        allowedMentions: { parse: [] },
      })
      await message.pin().catch(() => warnings.push(`Could not pin the ${payload.kind} role menu.`))
      remember(ctx, 'menu', payload.kind, message.id)
      remember(ctx, 'menu-fingerprint', payload.kind, desiredFp)
      if (force && previous) ctx.updated.push(`role-menu:${payload.kind}`)
      else ctx.created.push(`role-menu:${payload.kind}`)
      result[payload.kind] = message.id
    } catch (error) {
      ctx.failed.push({ entity: `role-menu:${menu.kind}`, error: errorMessage(error) })
    }
  }
  return result
}

function buildEmbed(payload: RoleMenuPayload): EmbedBuilder {
  return new EmbedBuilder().setTitle(payload.title).setDescription(payload.description).setColor(payload.color)
}

function buildRow(payload: RoleMenuPayload): ActionRowBuilder<StringSelectMenuBuilder> {
  const options = payload.options.map((option) =>
    new StringSelectMenuOptionBuilder()
      .setLabel(option.label)
      .setValue(option.value)
      .setDescription(option.description)
      .setEmoji(option.emoji),
  )
  const select = new StringSelectMenuBuilder()
    .setCustomId(payload.customId)
    .setPlaceholder(payload.placeholder)
    .setMinValues(payload.minValues)
    .setMaxValues(payload.maxValues)
    .addOptions(options)
  return new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(select)
}
