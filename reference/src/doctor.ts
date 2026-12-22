import { ChannelType, PermissionFlagsBits, type Guild } from 'discord.js'
import { duplicateAutoModRules, findAutoModRule } from './automod'
import type { Config } from './config'
import type { LoadedPreset } from './preset'
import { channelOverwrites, compatibleType, permissionBits, staffOverwrites } from './permissions'
import { buildAutoModRule, autoModRuleDrift } from './setup/automod'
import { desiredRoleMenus, menuFingerprint, messageMenuFingerprint } from './setup/menus'
import { channelDrift, roleDrift, type LiveChannelLike } from './setup/drift'
import type { Store } from './store'
import { placeholdersIn } from './util/text'

export type CheckStatus = 'pass' | 'fail' | 'warn'

export interface Check {
  id: string
  name: string
  ok: boolean
  status: CheckStatus
  detail: string
  fix: string
}

export interface CheckJson {
  id: string
  status: CheckStatus
  detail: string
  fix: string
}

export interface DoctorReport {
  ok: boolean
  checks: CheckJson[]
  created: string[]
  reused: string[]
  updated: string[]
  failed: { entity: string; error: string }[]
  warnings: string[]
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : {}
}

function slug(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
}

export async function auditGuild(guild: Guild, loaded: LoadedPreset, config: Config, store: Store): Promise<Check[]> {
  const checks: Check[] = []
  const add = (id: string, name: string, passed: boolean, detail: string, fix = '', status?: CheckStatus): void => {
    const finalStatus: CheckStatus = status ?? (passed ? 'pass' : 'fail')
    checks.push({
      id,
      name,
      ok: finalStatus !== 'fail',
      status: finalStatus,
      detail,
      fix: finalStatus === 'fail' || finalStatus === 'warn' ? fix : '',
    })
  }
  const warn = (id: string, name: string, detail: string, fix: string): void => {
    add(id, name, true, detail, fix, 'warn')
  }
  const me = guild.members.me ?? (await guild.members.fetchMe())
  const botRole = me.roles.highest
  const botId = guild.client.user?.id ?? me.id ?? ''
  const guildFeatures = Array.isArray(guild.features) ? guild.features : []
  const canMentionEveryone = me.permissions.has(PermissionFlagsBits.MentionEveryone)

  add(
    'guild',
    'Guild',
    guild.id === config.guildId,
    guild.id === config.guildId ? guild.name : `connected to ${guild.id}`,
    `Set DISCORD_GUILD_ID=${guild.id} or point the bot at the intended guild.`,
  )
  add('preset', 'Preset', true, `${loaded.preset.id} (${loaded.preset.name})`)

  const requiredPermissions: [string, bigint, string][] = [
    ['ManageRoles', PermissionFlagsBits.ManageRoles, 'Manage Roles'],
    ['ManageChannels', PermissionFlagsBits.ManageChannels, 'Manage Channels'],
    ['ManageGuild', PermissionFlagsBits.ManageGuild, 'Manage Server'],
    ['ManageMessages', PermissionFlagsBits.ManageMessages, 'Manage Messages'],
    ['ManageThreads', PermissionFlagsBits.ManageThreads, 'Manage Threads'],
    ['ModerateMembers', PermissionFlagsBits.ModerateMembers, 'Moderate Members'],
    ['PinMessages', PermissionFlagsBits.PinMessages, 'Pin Messages'],
    ['MentionEveryone', PermissionFlagsBits.MentionEveryone, 'Mention Everyone'],
  ]
  for (const [key, bit, name] of requiredPermissions) {
    const granted = me.permissions.has(bit)
    add(
      `permission:${key}`,
      `Permission: ${name}`,
      granted,
      granted ? 'granted' : 'missing',
      `Grant "${name}" to the bot role (or re-invite the bot) and rerun setup.`,
    )
  }

  if (me.permissions.has(PermissionFlagsBits.Administrator)) {
    warn(
      'least-privilege:bot-administrator',
      'Least privilege: bot',
      'the bot role has Administrator; grant only the required permissions instead',
      'Remove Administrator from the bot role and grant Manage Roles, Manage Channels, Manage Server, Manage Messages, Manage Threads, Moderate Members, Pin Messages, and Mention Everyone.',
    )
  }

  const staffRoleIds: string[] = []
  for (const spec of loaded.preset.roles) {
    if (spec.kind === 'staff') {
      const id = store.managed('role', spec.key)
      if (id) staffRoleIds.push(id)
    }
  }

  for (const spec of loaded.preset.roles) {
    const id = store.managed('role', spec.key)
    const role =
      (id ? await guild.roles.fetch(id).catch(() => null) : null) ??
      guild.roles.cache.find((item) => item.name.toLowerCase() === spec.name.toLowerCase()) ??
      null
    if (!role) {
      add(
        `role:${spec.key}`,
        `Role: ${spec.name}`,
        false,
        id ? 'stored role is missing; run setup' : 'missing; run setup',
        `Run guildmoot setup to create the "${spec.name}" role.`,
      )
      continue
    }
    const above = botRole.position > role.position
    add(
      `role:${spec.key}`,
      `Role: ${spec.name}`,
      above,
      `position ${role.position}, bot ${botRole.position}`,
      `Move the bot role "${botRole.name}" above "${role.name}" in Server Settings > Roles, then rerun setup.`,
    )
    const table = PermissionFlagsBits as unknown as Record<string, bigint>
    const allowed = (spec.permissions ?? []).filter((name) => {
      const bit = table[name]
      return bit !== undefined && me.permissions.has(bit)
    })
    const wantedBits = spec.updatePermissions && allowed.length > 0 ? permissionBits(allowed) : undefined
    const drift = roleDrift(role as unknown as Parameters<typeof roleDrift>[0], spec, wantedBits)
    if (drift.drift) {
      add(
        `role:${spec.key}:drift`,
        `Role drift: ${spec.name}`,
        false,
        `drift: ${drift.fields.join(', ')}`,
        `Run guildmoot setup to reconcile the role ${drift.fields.join(', ')}.`,
      )
    }
    if (role.permissions.has(PermissionFlagsBits.Administrator)) {
      warn(
        `least-privilege:role:${spec.key}`,
        `Least privilege: ${spec.name}`,
        'managed role has Administrator',
        `Remove Administrator from "${spec.name}" and use the preset's explicit permissions.`,
      )
    }
  }

  const humanAdminRoles = [...guild.roles.cache.values()].filter(
    (role) =>
      role.id !== guild.roles.everyone.id &&
      role.id !== botRole.id &&
      role.permissions.has(PermissionFlagsBits.Administrator) &&
      role.position >= botRole.position,
  )
  if (humanAdminRoles.length > 0) {
    warn(
      'hierarchy:human-admins',
      'Role hierarchy: administrators',
      `bot role "${botRole.name}" (${botRole.position}) is below administrator role(s) ${humanAdminRoles
        .map((role) => `${role.name} (${role.position})`)
        .join(', ')}`,
      `Move the bot role above ${humanAdminRoles.map((role) => `"${role.name}"`).join(', ')} or remove Administrator from those roles.`,
    )
  }

  const categoryIds = new Map<string, string | undefined>()
  for (const spec of loaded.preset.categories) {
    const id = store.managed('category', spec.key)
    const category =
      (id ? await guild.channels.fetch(id).catch(() => null) : null) ??
      guild.channels.cache.find((item) => item.name.toLowerCase() === spec.name.toLowerCase()) ??
      null
    if (!category) {
      add(
        `category:${spec.key}`,
        `Category: ${spec.name}`,
        false,
        id ? 'stored category is missing; run setup' : 'missing; run setup',
        `Run guildmoot setup to create the "${spec.name}" category.`,
      )
      continue
    }
    const isCategory = category.type === ChannelType.GuildCategory
    add(
      `category:${spec.key}`,
      `Category: ${spec.name}`,
      isCategory,
      isCategory ? 'present' : `type ${category.type}, wanted category`,
      `Delete or rename the conflicting channel and rerun guildmoot setup.`,
    )
    if (isCategory) {
      categoryIds.set(spec.key, category.id)
      const desiredOverwrites = spec.staffOnly
        ? staffOverwrites({ everyoneId: guild.roles.everyone.id, botId, staffRoleIds })
        : undefined
      const drift = channelDrift({
        live: category as unknown as LiveChannelLike,
        desired: { name: spec.name },
        desiredOverwrites,
      })
      if (drift.drift) {
        add(
          `category:${spec.key}:drift`,
          `Category drift: ${spec.name}`,
          false,
          drift.fields.includes('overwrites')
            ? `${drift.fields.join(', ')} (${drift.replacements})`
            : drift.fields.join(', '),
          `Run guildmoot setup to reconcile the category ${drift.fields.join(', ')}.`,
        )
      }
    }
  }

  for (const spec of loaded.preset.channels) {
    const id = store.managed('channel', spec.key)
    const channel =
      (id ? await guild.channels.fetch(id).catch(() => null) : null) ??
      guild.channels.cache.find(
        (item) => item.name.toLowerCase() === spec.name.toLowerCase() && compatibleType(item.type, spec.type),
      ) ??
      null
    if (!channel) {
      add(
        `channel:${spec.key}`,
        `Channel: #${spec.name}`,
        false,
        id ? 'stored channel is missing; run setup' : 'missing; run setup',
        `Run guildmoot setup to create #${spec.name}.`,
      )
      continue
    }
    const fallback =
      channel.type === ChannelType.GuildText &&
      (spec.type === 'forum' || spec.type === 'announcement') &&
      guildFeatures.includes('COMMUNITY')
    add(
      `channel:${spec.key}`,
      `Channel: #${spec.name}`,
      compatibleType(channel.type, spec.type) && !fallback,
      fallback ? 'text fallback; delete it and rerun setup' : `type ${channel.type}, wanted ${spec.type}`,
      fallback
        ? `Delete #${spec.name} and rerun guildmoot setup to recreate it as ${spec.type}.`
        : `Rename or delete the conflicting channel #${spec.name} and rerun guildmoot setup.`,
    )
    const memberRoleId = spec.memberRole ? store.managed('role', spec.memberRole) : undefined
    const desiredOverwrites = channelOverwrites({
      everyoneId: guild.roles.everyone.id,
      botId,
      access: spec.access,
      type: spec.type,
      staffRoleIds,
      memberRoleId,
      canMentionEveryone,
    })
    const drift = channelDrift({
      live: channel as unknown as LiveChannelLike,
      desired: {
        name: spec.name,
        topic: spec.topic,
        slowmodeSeconds: spec.slowmodeSeconds,
        forumTags: spec.forumTags,
      },
      categoryId: categoryIds.get(spec.category),
      desiredOverwrites,
    })
    if (drift.drift) {
      add(
        `channel:${spec.key}:drift`,
        `Channel drift: #${spec.name}`,
        false,
        drift.fields.includes('overwrites')
          ? `${drift.fields.join(', ')} (${drift.replacements})`
          : drift.fields.join(', '),
        `Run guildmoot setup to reconcile #${spec.name} (${drift.fields.join(', ')}).`,
      )
    }

    for (const copyKey of spec.starters ?? []) {
      const starterKey = `${spec.key}:${copyKey}`
      const starterId = store.managed('starter', starterKey)
      let present = false
      if (starterId) {
        if (channel.type === ChannelType.GuildForum) {
          const forum = channel as unknown as { threads?: { fetch(id: string): Promise<unknown> } }
          const thread = forum.threads ? await forum.threads.fetch(starterId).catch(() => null) : null
          present = Boolean(thread)
        } else {
          const text = channel as unknown as {
            messages?: { fetch(id: string): Promise<unknown> }
          }
          const message = text.messages ? await text.messages.fetch(starterId).catch(() => null) : null
          present = Boolean(message)
        }
      }
      add(
        `starter:${spec.key}:${copyKey}`,
        `Starter: #${spec.name} (${copyKey})`,
        present,
        present ? 'present' : starterId ? 'stored starter message is missing' : 'missing; run setup',
        `Run guildmoot setup to post the ${copyKey} starter in #${spec.name}.`,
      )
    }
  }

  const everyone = guild.roles.everyone
  add(
    'member:pin-messages',
    'Member: Pin Messages',
    !everyone.permissions.has(PermissionFlagsBits.PinMessages),
    everyone.permissions.has(PermissionFlagsBits.PinMessages) ? 'members can pin; rerun setup' : 'denied',
    'Run guildmoot setup to remove Pin Messages from @everyone.',
  )
  add(
    'member:bypass-slowmode',
    'Member: Bypass Slowmode',
    !everyone.permissions.has(PermissionFlagsBits.BypassSlowmode),
    everyone.permissions.has(PermissionFlagsBits.BypassSlowmode) ? 'members ignore slowmode; rerun setup' : 'denied',
    'Run guildmoot setup to remove Bypass Slowmode from @everyone.',
  )

  for (const key of ['modlog', 'honeypot'] as const) {
    const presetKey = key === 'modlog' ? loaded.preset.automod.modlogChannel : loaded.preset.automod.honeypotChannel
    if (!presetKey) continue
    const id = store.managed('channel', presetKey)
    const channel = id ? await guild.channels.fetch(id).catch(() => null) : null
    add(
      key === 'modlog' ? 'channel:modlog' : 'channel:honeypot',
      `${key === 'modlog' ? 'Mod-log' : 'Honeypot'} channel`,
      Boolean(channel),
      channel ? 'present' : 'missing; run setup',
      `Run guildmoot setup to configure the ${key} channel.`,
    )
  }

  for (const menu of desiredRoleMenus(loaded.preset)) {
    const channelId = store.managed('channel', loaded.preset.onboarding.roleMenuChannel)
    const channel = channelId ? await guild.channels.fetch(channelId).catch(() => null) : null
    const messageId = store.managed('menu', menu.kind)
    let statusDetail = ''
    let present = false
    if (!channel) {
      statusDetail = 'role-menu channel is missing; run setup'
    } else if (!messageId) {
      statusDetail = 'role-menu message is missing; run setup or /roles'
    } else {
      const text = channel as unknown as {
        messages?: { fetch(id: string): Promise<unknown> }
      }
      const message = text.messages ? await text.messages.fetch(messageId).catch(() => null) : null
      if (!message) {
        statusDetail = 'stored role-menu message is missing; run /roles or setup'
      } else if (messageMenuFingerprint(message) !== menuFingerprint(menu)) {
        statusDetail = 'role-menu message drifted from the preset; run /roles or setup'
      } else {
        present = true
        statusDetail = 'matches preset'
      }
    }
    add(
      `role-menu:${menu.kind}`,
      `Role menu: ${menu.kind}`,
      present,
      statusDetail,
      `Run /roles (or guildmoot setup) to repost the ${menu.kind} role menu.`,
    )
  }

  const welcomeScreenConfig = loaded.preset.onboarding.welcomeScreen
  const shouldHaveWelcomeScreen = Boolean(welcomeScreenConfig || loaded.preset.server?.welcomeScreen)
  if (shouldHaveWelcomeScreen || Reflect.get(guild, 'welcomeScreen')) {
    const live = asRecord(Reflect.get(guild, 'welcomeScreen'))
    const liveChannels = Array.isArray(live.welcomeChannels) ? live.welcomeChannels : []
    const expectedChannels = welcomeScreenConfig
      ? welcomeScreenConfig.channels.map((entry) => ({
          channel: store.managed('channel', entry.channel),
          description: entry.description,
        }))
      : [
          ['welcome', 'Start here'],
          ['rules', 'Read the rules'],
          ['general', 'Say hello'],
          ['help', 'Ask for help'],
          ['suggestions', 'Suggest an idea'],
        ]
          .map(([key, description]) => ({ channel: store.managed('channel', key), description }))
          .filter((entry) => entry.channel)
    const matches =
      live.enabled !== false &&
      typeof live.description === 'string' &&
      expectedChannels.length > 0 &&
      expectedChannels.length === liveChannels.length &&
      expectedChannels.every((entry, index) => {
        const actual = asRecord(liveChannels[index])
        const channelValue = typeof actual.channel === 'string' ? actual.channel : asRecord(actual.channel).id
        const channelId =
          typeof actual.channelId === 'string' ? actual.channelId : typeof channelValue === 'string' ? channelValue : ''
        return channelId === entry.channel && (actual.description ?? '') === entry.description
      })
    add(
      'onboarding:welcome-screen',
      'Onboarding: welcome screen',
      matches,
      matches ? 'configured' : 'missing or drifted; run setup',
      'Run guildmoot setup to configure the welcome screen.',
    )
  }
  const native = loaded.preset.onboarding.nativeOnboarding
  if (native?.enabled) {
    const live = asRecord(Reflect.get(guild, 'onboarding'))
    const prompts = Array.isArray(live.prompts) ? live.prompts : []
    const firstPrompt = asRecord(prompts[0])
    const matches = live.enabled === true && prompts.length > 0 && firstPrompt.title === native.promptTitle
    add(
      'onboarding:native',
      'Onboarding: native',
      matches,
      matches ? 'configured' : 'missing or drifted; run setup',
      'Run guildmoot setup to configure native onboarding.',
    )
  }

  if (loaded.preset.automod.enabled && me.permissions.has(PermissionFlagsBits.ManageGuild)) {
    const rules = await guild.autoModerationRules.fetch().catch(() => null)
    if (!rules) {
      add(
        'automod:fetch',
        'AutoMod rules',
        false,
        'could not fetch rules',
        'Grant Manage Server to the bot and rerun doctor.',
      )
    } else {
      const duplicates: string[] = []
      const modlogId = loaded.preset.automod.modlogChannel
        ? store.managed('channel', loaded.preset.automod.modlogChannel)
        : undefined
      const adminRoleIds = [...guild.roles.cache.values()]
        .filter(
          (role) =>
            role.permissions.has(PermissionFlagsBits.Administrator) ||
            role.permissions.has(PermissionFlagsBits.ManageGuild),
        )
        .map((role) => role.id)
      const canTimeout = me.permissions.has(PermissionFlagsBits.ModerateMembers)
      for (const spec of loaded.preset.automod.rules) {
        const storedId = store.managed('automod', spec.key)
        const rule = findAutoModRule(rules, { guildName: guild.name, name: spec.name, storedId })
        add(
          `automod:${spec.key}`,
          `AutoMod: ${spec.name}`,
          Boolean(rule?.enabled),
          rule ? (rule.enabled ? 'enabled' : 'disabled') : 'missing',
          rule
            ? `Enable AutoMod rule "${spec.name}" or rerun setup.`
            : `Run guildmoot setup to create the "${spec.name}" rule.`,
        )
        if (rule) {
          const exemptRoleIds = (spec.exemptRoles ?? [])
            .map((key) => store.managed('role', key))
            .filter((id): id is string => Boolean(id))
          const exemptChannelIds = (spec.exemptChannels ?? [])
            .map((key) => store.managed('channel', key))
            .filter((id): id is string => Boolean(id))
          const options = buildAutoModRule({
            spec,
            guildName: guild.name,
            modlogId,
            staffRoleIds,
            adminRoleIds,
            exemptRoleIds,
            exemptChannelIds,
            canTimeout,
          })
          const drift = autoModRuleDrift(rule, options)
          if (drift.length > 0) {
            add(
              `automod:${spec.key}:drift`,
              `AutoMod drift: ${spec.name}`,
              false,
              `drift: ${drift.join(', ')}`,
              `Run guildmoot setup to reconcile the AutoMod rule "${spec.name}" (${drift.join(', ')}).`,
            )
          }
        }
        const copies = duplicateAutoModRules(rules, spec.name)
        if (copies.length > 1) duplicates.push(`${spec.name} (${copies.length})`)
      }
      add(
        'automod:duplicates',
        'AutoMod duplicates',
        duplicates.length === 0,
        duplicates.length === 0 ? 'none' : `remove extras: ${duplicates.join(', ')}`,
        'Delete the duplicate AutoMod rules in Server Settings > AutoMod and rerun doctor.',
      )
    }
  }

  const placeholders = new Set<string>()
  for (const content of loaded.copy.values()) for (const name of placeholdersIn(content)) placeholders.add(name)
  if (placeholders.size === 0) {
    add('copy:placeholders', 'Copy placeholders', true, 'none')
  } else {
    warn(
      'copy:placeholders',
      'Copy placeholders',
      [...placeholders].map((value) => `[${value}]`).join(', '),
      'Replace the bracketed placeholders in the preset copy before running setup.',
    )
  }

  return checks
}

export function checksToJson(checks: readonly Check[]): CheckJson[] {
  return checks.map((check) => ({
    id: check.id,
    status: check.status,
    detail: check.detail,
    fix: check.fix,
  }))
}

export function buildDoctorReport(checks: readonly Check[]): DoctorReport {
  const failed = checks.filter((check) => check.status === 'fail')
  const warnings = checks.filter((check) => check.status === 'warn').map((check) => `${check.name}: ${check.detail}`)
  return {
    ok: failed.length === 0,
    checks: checksToJson(checks),
    created: [],
    reused: [],
    updated: [],
    failed: [],
    warnings,
  }
}

export function printChecks(checks: Check[]): number {
  for (const check of checks) {
    const label = check.status === 'pass' ? 'PASS' : check.status === 'warn' ? 'WARN' : 'FAIL'
    const fix = check.fix && check.status !== 'pass' ? ` (fix: ${check.fix})` : ''
    console.log(`${label}  ${check.name.padEnd(28)} ${check.detail}${fix}`)
  }
  const failed = checks.filter((check) => check.status === 'fail').length
  console.log(`\n${checks.length} check(s), ${failed} failed`)
  return failed
}
