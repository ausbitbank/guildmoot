import { ChannelType, PermissionFlagsBits, type Guild } from 'discord.js'
import { duplicateAutoModRules, findAutoModRule } from './automod'
import type { Config } from './config'
import type { LoadedPreset } from './preset'
import { compatibleType } from './permissions'
import type { Store } from './store'
import { placeholdersIn } from './util/text'

export interface Check {
  name: string
  ok: boolean
  detail: string
}

export async function auditGuild(guild: Guild, loaded: LoadedPreset, config: Config, store: Store): Promise<Check[]> {
  const checks: Check[] = []
  const add = (name: string, ok: boolean, detail: string) => checks.push({ name, ok, detail })
  const me = guild.members.me ?? (await guild.members.fetchMe())

  add('Guild', guild.id === config.guildId, guild.id === config.guildId ? guild.name : `connected to ${guild.id}`)
  add('Preset', true, `${loaded.preset.id} (${loaded.preset.name})`)

  const requiredPermissions: [string, bigint][] = [
    ['Manage Roles', PermissionFlagsBits.ManageRoles],
    ['Manage Channels', PermissionFlagsBits.ManageChannels],
    ['Manage Server', PermissionFlagsBits.ManageGuild],
    ['Manage Messages', PermissionFlagsBits.ManageMessages],
    ['Manage Threads', PermissionFlagsBits.ManageThreads],
    ['Moderate Members', PermissionFlagsBits.ModerateMembers],
    ['Pin Messages', PermissionFlagsBits.PinMessages],
    ['Mention Everyone', PermissionFlagsBits.MentionEveryone],
  ]
  for (const [name, bit] of requiredPermissions) {
    add(`Permission: ${name}`, me.permissions.has(bit), me.permissions.has(bit) ? 'granted' : 'missing')
  }

  for (const spec of loaded.preset.roles) {
    const id = store.managed('role', spec.key)
    const role = id
      ? await guild.roles.fetch(id).catch(() => null)
      : guild.roles.cache.find((item) => item.name === spec.name)
    if (!role) {
      add(`Role: ${spec.name}`, false, 'missing; run setup')
      continue
    }
    add(
      `Role: ${spec.name}`,
      me.roles.highest.position > role.position,
      `position ${role.position}, bot ${me.roles.highest.position}`,
    )
  }

  for (const spec of loaded.preset.categories) {
    const id = store.managed('category', spec.key)
    const category = id
      ? await guild.channels.fetch(id).catch(() => null)
      : guild.channels.cache.find((item) => item.name === spec.name)
    if (!category) {
      add(`Category: ${spec.name}`, false, id ? 'stored category is missing; run setup' : 'missing; run setup')
      continue
    }
    add(
      `Category: ${spec.name}`,
      category.type === ChannelType.GuildCategory,
      category.type === ChannelType.GuildCategory ? 'present' : `type ${category.type}, wanted category`,
    )
  }

  for (const spec of loaded.preset.channels) {
    const id = store.managed('channel', spec.key)
    const channel = id
      ? await guild.channels.fetch(id).catch(() => null)
      : guild.channels.cache.find((item) => item.name === spec.name)
    if (!channel) {
      add(`Channel: #${spec.name}`, false, id ? 'stored channel is missing; run setup' : 'missing; run setup')
      continue
    }
    const fallback =
      channel.type === ChannelType.GuildText &&
      (spec.type === 'forum' || spec.type === 'announcement') &&
      guild.features.includes('COMMUNITY')
    add(
      `Channel: #${spec.name}`,
      compatibleType(channel.type, spec.type) && !fallback,
      fallback ? 'text fallback; delete it and rerun setup' : `type ${channel.type}, wanted ${spec.type}`,
    )
  }

  const everyone = guild.roles.everyone
  add(
    'Member: Pin Messages',
    !everyone.permissions.has(PermissionFlagsBits.PinMessages),
    everyone.permissions.has(PermissionFlagsBits.PinMessages) ? 'members can pin; rerun setup' : 'denied',
  )
  add(
    'Member: Bypass Slowmode',
    !everyone.permissions.has(PermissionFlagsBits.BypassSlowmode),
    everyone.permissions.has(PermissionFlagsBits.BypassSlowmode) ? 'members ignore slowmode; rerun setup' : 'denied',
  )

  for (const key of ['modlog', 'honeypot'] as const) {
    const presetKey = key === 'modlog' ? loaded.preset.automod.modlogChannel : loaded.preset.automod.honeypotChannel
    if (!presetKey) continue
    const id = store.managed('channel', presetKey)
    const channel = id ? await guild.channels.fetch(id).catch(() => null) : null
    add(
      `${key === 'modlog' ? 'Mod-log' : 'Honeypot'} channel`,
      Boolean(channel),
      channel ? 'present' : 'missing; run setup',
    )
  }

  if (loaded.preset.automod.enabled && me.permissions.has(PermissionFlagsBits.ManageGuild)) {
    const rules = await guild.autoModerationRules.fetch().catch(() => null)
    if (!rules) {
      add('AutoMod rules', false, 'could not fetch rules')
    } else {
      const duplicates: string[] = []
      for (const spec of loaded.preset.automod.rules) {
        const rule = findAutoModRule(rules, {
          guildName: guild.name,
          name: spec.name,
          storedId: store.managed('automod', spec.key),
        })
        add(`AutoMod: ${spec.name}`, Boolean(rule?.enabled), rule ? (rule.enabled ? 'enabled' : 'disabled') : 'missing')
        const copies = duplicateAutoModRules(rules, spec.name)
        if (copies.length > 1) duplicates.push(`${spec.name} (${copies.length})`)
      }
      add(
        'AutoMod duplicates',
        duplicates.length === 0,
        duplicates.length === 0 ? 'none' : `remove extras: ${duplicates.join(', ')}`,
      )
    }
  }

  const placeholders = new Set<string>()
  for (const content of loaded.copy.values()) for (const name of placeholdersIn(content)) placeholders.add(name)
  add(
    'Copy placeholders',
    placeholders.size === 0,
    placeholders.size === 0 ? 'none' : [...placeholders].map((value) => `[${value}]`).join(', '),
  )

  return checks
}

export function printChecks(checks: Check[]): number {
  for (const check of checks) {
    console.log(`${check.ok ? 'PASS' : 'FAIL'}  ${check.name.padEnd(28)} ${check.detail}`)
  }
  const failed = checks.filter((check) => !check.ok).length
  console.log(`\n${checks.length} check(s), ${failed} failed`)
  return failed
}
