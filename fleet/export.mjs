#!/usr/bin/env node
/**
 * Adopt an existing Discord server as a fleet preset.
 *
 * Reads the live guild with a bot token and writes a preset directory that the
 * fleet CLI can validate. Inference is deliberately conservative:
 *
 * - channel access comes from the @everyone overwrite (view/send denies);
 * - a staff role is one that can moderate; mentionable roles become ping
 *   roles, the rest interest roles; a single non-staff role explicitly allowed
 *   to view a gated channel becomes the member role for that channel;
 * - starter copy comes from the bot's pinned messages;
 * - AutoMod rules are mapped back to the preset vocabulary.
 *
 * Review the result before running `/setup` against the server: emoji, role
 * descriptions, and copy are best-effort.
 *
 *   node fleet/export.mjs --root <fleet> --server banksia \
 *     --token-env <path to bot.env> [--guild <id>] [--force]
 */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const API = 'https://discord.com/api/v10'
const TYPE = { 0: 'text', 2: 'voice', 5: 'announcement', 15: 'forum' }
const VIEW_CHANNEL = 1n << 10n
const ROLE_PERMISSIONS = {
  ManageRoles: 1n << 28n,
  ManageChannels: 1n << 4n,
  ManageGuild: 1n << 5n,
  ManageMessages: 1n << 13n,
  ManageThreads: 1n << 34n,
  ModerateMembers: 1n << 40n,
  ViewAuditLog: 1n << 7n,
  PinMessages: 1n << 51n,
  MentionEveryone: 1n << 17n,
  KickMembers: 1n << 1n,
  BanMembers: 1n << 2n,
}
const STAFF_BITS = ROLE_PERMISSIONS.ManageMessages | ROLE_PERMISSIONS.ModerateMembers | ROLE_PERMISSIONS.ManageGuild
const STAFF_COMMANDS = {
  setup: 'ManageGuild',
  status: 'ManageGuild',
  roles: 'ManageGuild',
  announce: 'ManageGuild',
  digest: 'ManageGuild',
  sync: 'ManageGuild',
  queue: 'ManageGuild',
  warn: 'ModerateMembers',
  warnings: 'ModerateMembers',
  timeout: 'ModerateMembers',
  lockdown: 'ModerateMembers',
  unlock: 'ModerateMembers',
  slowmode: 'ModerateMembers',
  purge: 'ManageMessages',
  suggestion: 'ManageThreads',
  issue: 'ManageThreads',
}

export function slug(value) {
  return (
    String(value ?? '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40) || 'channel'
  )
}

export function uniqueKey(preferred, used, fallback = 'item') {
  let base = slug(preferred)
  if (!/^[a-z]/.test(base)) base = `${fallback}-${base}`
  base = base.slice(0, 40).replace(/-+$/g, '') || fallback
  let candidate = base
  let counter = 2
  while (used.has(candidate)) {
    const suffix = `-${counter++}`
    candidate = `${base.slice(0, 40 - suffix.length).replace(/-+$/g, '')}${suffix}`
  }
  used.add(candidate)
  return candidate
}

function channelKeyFor(name, type, used) {
  let base = slug(name)
  if (!/^[a-z]/.test(base)) base = `channel-${base}`
  base = base.slice(0, 40).replace(/-+$/g, '') || 'channel'
  let candidate = base
  if (used.has(candidate)) {
    const suffix = `-${type}`
    candidate = `${base.slice(0, 40 - suffix.length).replace(/-+$/g, '')}${suffix}`
  }
  let counter = 2
  while (used.has(candidate)) {
    const suffix = `-${type}-${counter++}`
    candidate = `${base.slice(0, 40 - suffix.length).replace(/-+$/g, '')}${suffix}`
  }
  used.add(candidate)
  return candidate
}

const bit = (value, flag) => (BigInt(value ?? 0) & flag) !== 0n

export function accessFromOverwrites(channel, everyoneId) {
  const overwrite = (channel.permission_overwrites ?? []).find((entry) => entry.id === everyoneId)
  if (!overwrite) return 'open'
  if (bit(overwrite.deny, VIEW_CHANNEL)) return 'staff'
  if (bit(overwrite.deny, 1n << 11n)) return 'read-only'
  return 'open'
}

function hexColor(value) {
  return `#${Number(value ?? 0)
    .toString(16)
    .padStart(6, '0')}`
}

function rolePermissions(permissions) {
  return Object.entries(ROLE_PERMISSIONS)
    .filter(([, flag]) => bit(permissions, flag))
    .map(([name]) => name)
}

function autoModTrigger(type) {
  return { 1: 'keyword', 3: 'spam', 4: 'keyword-preset', 5: 'mention-spam', 6: 'member-profile' }[type]
}

function autoModActions(actions = []) {
  return actions
    .map((action) => ({ 1: 'block', 2: 'alert', 3: 'timeout', 4: 'block-member-interaction' })[action.type])
    .filter(Boolean)
}

function presetPresets(values = []) {
  return values.map((value) => ({ 1: 'profanity', 2: 'sexual-content', 3: 'slurs' })[value]).filter(Boolean)
}

function commandDescription(command) {
  const description = String(command.description ?? '').trim()
  if (description.length >= 5) return description
  return `Run /${command.name} command`
}

export function presetFromGuild(input) {
  const { guild, channels, roles, rules, onboarding, welcome, commands, starterByChannel, copyFiles, roleMenus } = input
  const everyoneId = guild.id
  const liveChannels = channels.filter((channel) => TYPE[channel.type])

  const usedCategoryKeys = new Set()
  const categoryByChannelId = new Map()
  const categories = channels
    .filter((c) => c.type === 4)
    .map((c) => {
      const key = uniqueKey(c.name, usedCategoryKeys, 'category')
      categoryByChannelId.set(c.id, key)
      const name = c.name.length >= 2 ? c.name : `${c.name || 'Category'} category`
      return {
        key,
        name,
        purpose: 'Imported from the live server.',
        ...(accessFromOverwrites(c, everyoneId) === 'staff' ? { staffOnly: true } : {}),
      }
    })
  if (categories.length === 0) {
    const key = uniqueKey('general', usedCategoryKeys, 'category')
    categories.push({ key, name: 'General', purpose: 'Imported from the live server.' })
  }

  const usedRoleKeys = new Set()
  const roleRecords = roles
    .filter((role) => role.id !== everyoneId && !role.tags?.bot_id)
    .sort((a, b) => b.position - a.position)
    .map((role) => {
      const menu = roleMenus?.get(role.name)
      const staff = bit(role.permissions, STAFF_BITS)
      const initialKind = staff ? 'staff' : (menu?.menu ?? (role.mentionable ? 'ping' : 'interest'))
      return {
        role,
        menu,
        staff,
        initialKind,
        kind: initialKind,
        key: uniqueKey(role.name, usedRoleKeys, 'role'),
      }
    })
  const roleById = new Map(roleRecords.map((record) => [record.role.id, record]))

  // Infer member-gated channels: @everyone can't view, and exactly one
  // non-staff role is explicitly allowed to view. That role becomes the
  // channel's member role. Ambiguous grants stay staff-only for review.
  const channelMemberRole = new Map()
  const inferredMemberRoleIds = new Set()
  for (const channel of liveChannels) {
    if (accessFromOverwrites(channel, everyoneId) !== 'staff') continue
    const candidates = new Set()
    for (const overwrite of channel.permission_overwrites ?? []) {
      if (overwrite.id === everyoneId) continue
      const record = roleById.get(overwrite.id)
      if (!record || record.staff || record.role.mentionable || record.menu) continue
      if (bit(overwrite.allow, VIEW_CHANNEL) && !bit(overwrite.deny, VIEW_CHANNEL)) candidates.add(record)
    }
    if (candidates.size === 1) {
      const [record] = candidates
      channelMemberRole.set(channel.id, record)
      inferredMemberRoleIds.add(record.role.id)
    }
  }
  for (const record of roleRecords) {
    if (inferredMemberRoleIds.has(record.role.id)) record.kind = 'member'
  }

  const presetRoles = roleRecords.map(({ role, menu, kind, key }) => {
    const spec = {
      key,
      name: role.name,
      kind,
      color: hexColor(role.colors?.primary_color),
      description: role.name,
    }
    if (kind === 'ping') spec.mentionable = true
    if (kind === 'staff') {
      spec.staff = true
      spec.updatePermissions = true
      spec.permissions = rolePermissions(role.permissions).filter((name) =>
        ['ManageMessages', 'ModerateMembers', 'ManageThreads', 'ViewAuditLog', 'PinMessages'].includes(name),
      )
    }
    if (kind === 'ping' || kind === 'interest') {
      spec.selfServe = {
        menu: kind,
        emoji: menu?.emoji ?? (kind === 'ping' ? '🔔' : '🏷️'),
        description: role.name,
      }
    }
    return spec
  })

  const channelKeyById = new Map()
  const usedChannelKeys = new Set()
  for (const channel of liveChannels) {
    channelKeyById.set(channel.id, channelKeyFor(channel.name, TYPE[channel.type], usedChannelKeys))
  }
  const firstChannelKey = liveChannels[0] ? channelKeyById.get(liveChannels[0].id) : categories[0].key

  const usedNames = new Set()
  const presetChannels = liveChannels.map((c) => {
    const parentKey = categoryByChannelId.get(c.parent_id)
    const lower = c.name.toLowerCase()
    let name = usedNames.has(lower) ? `${lower}-${TYPE[c.type]}` : lower
    let counter = 2
    while (usedNames.has(name)) name = `${lower}-${TYPE[c.type]}-${counter++}`
    usedNames.add(name)
    const memberRole = channelMemberRole.get(c.id)
    const access = memberRole ? 'member' : accessFromOverwrites(c, everyoneId)
    const base = {
      key: channelKeyById.get(c.id),
      name,
      type: TYPE[c.type],
      category: parentKey ?? categories[0].key,
      access,
      topic: c.topic ?? '',
    }
    if (memberRole) base.memberRole = memberRole.key
    if (c.icon_emoji?.name) {
      base.icon = c.icon_emoji.id ? `${c.icon_emoji.name}:${c.icon_emoji.id}` : c.icon_emoji.name
    }
    if (c.type === 15 && c.available_tags?.length) {
      base.forumTags = c.available_tags.map((tag) => slug(tag.name))
    }
    const starter = starterByChannel?.[c.id]
    if (starter && copyFiles?.[starter]) base.starters = [starter]
    return base
  })

  const modlog = liveChannels.find((c) => c.name === 'mod-log')
  const honeypot = liveChannels.find((c) => /(canary|spam-trap|spam trap)/i.test(c.name))

  const usedRuleKeys = new Set()
  const listedRuleNames = new Set()
  const presetRules = (rules ?? [])
    .filter((rule) => autoModTrigger(rule.trigger_type) && autoModActions(rule.actions).length > 0)
    .map((rule) => {
      let name = rule.name.includes(' · ') ? rule.name.split(' · ').slice(1).join(' · ') : rule.name
      if (listedRuleNames.has(name)) {
        let counter = 2
        while (listedRuleNames.has(`${name} (${counter})`)) counter += 1
        name = `${name} (${counter})`
      }
      listedRuleNames.add(name)
      const actions = autoModActions(rule.actions)
      const block = (rule.actions ?? []).find((action) => action.type === 1)
      const timeout = (rule.actions ?? []).find((action) => action.type === 3)
      const spec = {
        key: uniqueKey(name, usedRuleKeys, 'rule'),
        name,
        trigger: autoModTrigger(rule.trigger_type),
        actions,
        rationale: 'Imported from the live server.',
      }
      if (rule.trigger_type === 1 || rule.trigger_type === 6) {
        const meta = rule.trigger_metadata ?? {}
        if (meta.keyword_filter?.length) spec.keywords = meta.keyword_filter
        if (meta.regex_patterns?.length) spec.regexes = meta.regex_patterns
      }
      if (rule.trigger_type === 4) spec.presets = presetPresets(rule.trigger_metadata?.presets)
      if (rule.trigger_type === 5) {
        spec.mentionLimit = rule.trigger_metadata?.mention_total_limit ?? 5
        spec.raidProtection = rule.trigger_metadata?.mention_raid_protection_enabled ?? true
      }
      if (timeout) {
        const seconds = Number(timeout.metadata?.duration_seconds ?? 600)
        spec.timeoutSeconds = Math.min(2_419_200, Math.max(60, Number.isFinite(seconds) ? seconds : 600))
      }
      spec.customMessage = block?.metadata?.custom_message ?? 'That message is not allowed here.'
      return spec
    })

  const welcomeChannel =
    liveChannels.find((c) => c.name === 'welcome') ??
    liveChannels.find((c) => c.id === welcome?.welcome_channels?.[0]?.channel_id)
  const welcomeKey = channelKeyById.get(welcomeChannel?.id) ?? firstChannelKey
  const rulesChannel = liveChannels.find((c) => c.name === 'rules')
  const rulesKey = channelKeyById.get(rulesChannel?.id) ?? welcomeKey
  const roleMenu = liveChannels.find((c) => c.name === 'bot')
  const roleMenuKey = channelKeyById.get(roleMenu?.id) ?? welcomeKey

  const onboardingSpec = {
    welcomeChannel: welcomeKey,
    rulesChannel: rulesKey,
    roleMenuChannel: roleMenuKey,
    pingMenu: presetRoles.some((role) => role.kind === 'ping'),
    interestMenu: presetRoles.some((role) => role.kind === 'interest'),
    welcomeDm: false,
    rulesScreening: false,
  }
  if (welcome?.welcome_channels?.length) {
    onboardingSpec.welcomeScreen = {
      description: (welcome.description ?? '').trim().slice(0, 140) || `Welcome to ${guild.name}`.slice(0, 140),
      channels: welcome.welcome_channels.slice(0, 5).map((entry) => ({
        channel: channelKeyById.get(entry.channel_id) ?? welcomeKey,
        description: (entry.description ?? '').trim().slice(0, 50) || 'Start here',
        ...(entry.emoji_name ? { emoji: entry.emoji_name } : {}),
      })),
    }
  }
  if (onboarding?.enabled) {
    const defaultChannels = [
      ...new Set((onboarding.default_channel_ids ?? []).map((id) => channelKeyById.get(id)).filter(Boolean)),
    ]
    const options = (onboarding.prompts?.[0]?.options ?? []).slice(0, 10).map((option) => {
      const channels = (option.channel_ids ?? []).map((id) => channelKeyById.get(id)).filter(Boolean)
      const mappedRoles = (option.role_ids ?? []).map((id) => roleById.get(id)?.key).filter(Boolean)
      return {
        title: (option.title ?? '').trim().slice(0, 50) || 'Continue',
        description: option.description ?? '',
        ...(option.emoji?.name ? { emoji: option.emoji.name } : {}),
        ...(channels.length ? { channels } : {}),
        ...(mappedRoles.length ? { roles: mappedRoles } : {}),
      }
    })
    if (options.length > 0) {
      onboardingSpec.nativeOnboarding = {
        // Discord needs seven default channels before onboarding can be enabled.
        enabled: defaultChannels.length >= 7,
        promptTitle: (onboarding.prompts?.[0]?.title ?? '').trim().slice(0, 100) || 'How did you find us?',
        required: onboarding.prompts?.[0]?.required ?? false,
        defaultChannels,
        options,
      }
    }
  }

  const automod = {
    enabled: presetRules.length > 0,
    ...(modlog ? { modlogChannel: channelKeyById.get(modlog.id) } : {}),
    ...(honeypot ? { honeypotChannel: channelKeyById.get(honeypot.id) } : {}),
    rules: presetRules,
  }

  const seenCommands = new Set()
  const presetCommands = (commands ?? [])
    .filter((command) => {
      if (!/^[a-z][a-z0-9-]{0,31}$/.test(command.name)) return false
      if (seenCommands.has(command.name)) return false
      seenCommands.add(command.name)
      return true
    })
    .map((command) => {
      const description = commandDescription(command)
      const permission = STAFF_COMMANDS[command.name]
      if (permission) return { name: command.name, audience: 'staff', permission, description }
      if (command.name === 'solved') return { name: command.name, audience: 'thread-owner', description }
      return { name: command.name, audience: 'everyone', description }
    })

  const rawDescription = (guild.description ?? '').trim()
  const fallbackDescription = `${guild.name} is a community server for product news, support, and contributor conversation.`
  const description = (rawDescription.length >= 20 ? rawDescription : fallbackDescription).slice(0, 400)

  return {
    schemaVersion: 1,
    id: `local-${slug(guild.name)}`.slice(0, 40).replace(/-+$/g, ''),
    name: guild.name.slice(0, 80),
    description,
    risk: 'medium',
    useWhen: ['You are adopting an existing server into the fleet'],
    avoidWhen: ['The server has no settled channel structure yet'],
    server: {
      communityRecommended: true,
      welcomeScreen: Boolean(welcome),
      verificationLevel:
        { 0: 'none', 1: 'low', 2: 'medium', 3: 'high', 4: 'highest' }[guild.verification_level] ?? 'medium',
      explicitContentFilter:
        { 0: 'disabled', 1: 'members_without_roles', 2: 'all_members' }[guild.explicit_content_filter] ?? 'all_members',
      description: (guild.description ?? `${guild.name} community`).slice(0, 120),
    },
    categories,
    roles: presetRoles,
    channels: presetChannels,
    onboarding: onboardingSpec,
    automod,
    commands: presetCommands,
    copy: copyFiles,
    notes: ['Exported from the live server; review copy, emoji, and role descriptions before running /setup.'],
  }
}

async function rest(path, token, options = {}, fetchImpl = fetch) {
  const response = await fetchImpl(`${API}${path}`, {
    headers: { Authorization: `Bot ${token}`, 'Content-Type': 'application/json' },
    ...options,
  })
  if (!response.ok) throw new Error(`${path}: HTTP ${response.status} ${(await response.text()).slice(0, 200)}`)
  return response.json()
}

export function parseEnvFile(path) {
  const values = {}
  for (const line of readFileSync(path, 'utf8').split(/\r?\n/)) {
    const match = /^([A-Z][A-Z0-9_]*)=(.*)$/.exec(line.trim())
    if (match) values[match[1]] = match[2]
  }
  return values
}

function writeCopyFile(target, key, body, copy) {
  copy.files[key] = `copy/${key}.md`
  mkdirSync(join(target, 'copy'), { recursive: true })
  writeFileSync(join(target, 'copy', `${key}.md`), `${body}\n`)
}

export async function exportGuild({ token, guildId, target, force = false, fetchImpl = fetch, copyFallback = {} }) {
  if (existsSync(join(target, 'preset.json')) && !force) {
    throw new Error(`${target} already has a preset; pass --force to overwrite`)
  }
  mkdirSync(target, { recursive: true })
  if (force) rmSync(join(target, 'copy'), { recursive: true, force: true })

  const [guild, channels, roles, rules, onboarding, welcome, me] = await Promise.all([
    rest(`/guilds/${guildId}`, token, {}, fetchImpl),
    rest(`/guilds/${guildId}/channels`, token, {}, fetchImpl),
    rest(`/guilds/${guildId}/roles`, token, {}, fetchImpl),
    rest(`/guilds/${guildId}/auto-moderation/rules`, token, {}, fetchImpl),
    rest(`/guilds/${guildId}/onboarding`, token, {}, fetchImpl).catch(() => null),
    rest(`/guilds/${guildId}/welcome-screen`, token, {}, fetchImpl).catch(() => null),
    rest('/users/@me', token, {}, fetchImpl),
  ])
  const commands = await rest(`/applications/${me.id}/guilds/${guildId}/commands`, token, {}, fetchImpl).catch(() => [])

  const copy = { files: {}, byChannel: {} }
  const usedCopyKeys = new Set()
  const starterChannels = channels.filter((channel) => [0, 5, 15].includes(channel.type))
  for (const channel of starterChannels) {
    const pins = await rest(`/channels/${channel.id}/messages/pins?limit=5`, token, {}, fetchImpl).catch(() => ({
      items: [],
    }))
    const pinned = (pins.items ?? []).find(
      (item) => item.message?.author?.bot && (item.message.content || item.message.embeds?.length),
    )
    if (!pinned) continue
    const body = (pinned.message.content?.trim() || pinned.message.embeds?.[0]?.description?.trim()) ?? ''
    if (!body) continue
    const key = uniqueKey(channel.name, usedCopyKeys, 'copy')
    writeCopyFile(target, key, body, copy)
    copy.byChannel[channel.id] = key
  }
  for (const required of ['welcome', 'rules']) {
    if (copy.files[required]) continue
    const channel = channels.find((c) => TYPE[c.type] && c.name === required)
    const body =
      channel?.topic?.trim() ||
      copyFallback?.[required]?.trim() ||
      `# ${required[0].toUpperCase()}${required.slice(1)}\n\nStart here.`
    if (usedCopyKeys.has(required)) {
      // A pinned message already claimed the reserved key under a different name.
      const key = uniqueKey(required, usedCopyKeys, 'copy')
      writeCopyFile(target, key, body, copy)
      copy.byChannel[channel?.id] = key
    } else {
      usedCopyKeys.add(required)
      writeCopyFile(target, required, body, copy)
      if (channel) copy.byChannel[channel.id] = required
    }
  }

  const roleMenus = new Map()
  const menuChannel = channels.find((c) => TYPE[c.type] && c.name === 'bot')
  if (menuChannel) {
    const pins = await rest(`/channels/${menuChannel.id}/messages/pins?limit=5`, token, {}, fetchImpl).catch(() => ({
      items: [],
    }))
    for (const item of pins.items ?? []) {
      for (const row of item.message?.components ?? []) {
        for (const component of row.components ?? []) {
          const id = String(component.custom_id ?? '')
          const menu = /interest/i.test(id) ? 'interest' : /rolemenu|ping/i.test(id) ? 'ping' : undefined
          if (!menu) continue
          for (const option of component.options ?? []) {
            roleMenus.set(option.label, { menu, emoji: option.emoji?.name })
          }
        }
      }
    }
  }

  const preset = presetFromGuild({
    guild,
    channels,
    roles,
    rules,
    onboarding,
    welcome,
    commands,
    starterByChannel: copy.byChannel,
    copyFiles: copy.files,
    roleMenus,
  })
  writeFileSync(join(target, 'preset.json'), `${JSON.stringify(preset, null, 2)}\n`)
  return { preset, target }
}

async function main() {
  const args = process.argv.slice(2)
  const option = (name) => {
    const index = args.indexOf(`--${name}`)
    return index >= 0 ? args[index + 1] : undefined
  }
  const root = option('root')
  const server = option('server')
  const tokenEnv = option('token-env')
  if (!root || !server || !tokenEnv) {
    console.error(
      'usage: node fleet/export.mjs --root <fleet> --server <name> --token-env <bot.env> [--guild <id>] [--force]',
    )
    process.exit(1)
  }
  const env = parseEnvFile(tokenEnv)
  const token = env.DISCORD_TOKEN
  const guildId = option('guild') ?? env.DISCORD_GUILD_ID
  if (!token || !guildId) throw new Error('the env file needs DISCORD_TOKEN and DISCORD_GUILD_ID')

  const target = resolve(root, 'servers', server, 'preset')
  const { preset } = await exportGuild({ token, guildId, target, force: args.includes('--force') })
  console.log(`wrote ${join(target, 'preset.json')}`)
  console.log(
    `channels ${preset.channels.length}, roles ${preset.roles.length}, automod ${preset.automod.rules.length}, copy ${Object.keys(preset.copy).length}`,
  )
}

if (process.argv[1]?.endsWith('export.mjs')) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : error)
    process.exit(1)
  })
}
