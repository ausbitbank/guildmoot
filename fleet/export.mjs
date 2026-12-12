#!/usr/bin/env node
/**
 * Adopt an existing Discord server as a fleet preset.
 *
 * Reads the live guild with a bot token and writes a preset directory that the
 * fleet CLI can validate. Inference is deliberately conservative:
 *
 * - channel access comes from the @everyone overwrite (view/send denies);
 * - a staff role is one that can moderate; mentionable roles become ping
 *   roles, the rest interest roles;
 * - starter copy comes from the bot's pinned messages;
 * - AutoMod rules are mapped back to the preset vocabulary.
 *
 * Review the result before running `/setup` against the server: emoji, role
 * descriptions, and copy are best-effort.
 *
 *   node fleet/export.mjs --root <fleet> --server banksia \
 *     --token-env <path to bot.env> [--guild <id>] [--force]
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const API = 'https://discord.com/api/v10'
const TYPE = { 0: 'text', 2: 'voice', 5: 'announcement', 15: 'forum' }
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
    value
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40) || 'channel'
  )
}

const bit = (value, flag) => (BigInt(value ?? 0) & flag) !== 0n

export function accessFromOverwrites(channel, everyoneId) {
  const overwrite = (channel.permission_overwrites ?? []).find((entry) => entry.id === everyoneId)
  if (!overwrite) return 'open'
  if (bit(overwrite.deny, 1n << 10n)) return 'staff'
  if (bit(overwrite.deny, 1n << 11n)) return 'read-only'
  return 'open'
}

function hexColor(value) {
  return `#${Number(value ?? 0).toString(16).padStart(6, '0')}`
}

function rolePermissions(permissions) {
  return Object.entries(ROLE_PERMISSIONS)
    .filter(([, flag]) => bit(permissions, flag))
    .map(([name]) => name)
}

function roleKind(role) {
  if (bit(role.permissions, STAFF_BITS)) return 'staff'
  return role.mentionable ? 'ping' : 'interest'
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
  return values
    .map((value) => ({ 1: 'profanity', 2: 'sexual-content', 3: 'slurs' })[value])
    .filter(Boolean)
}

export function presetFromGuild(input) {
  const { guild, channels, roles, rules, onboarding, welcome, commands, starterByChannel, copyFiles, roleMenus } = input
  const everyoneId = guild.id
  const categoryByChannelId = new Map(channels.filter((c) => c.type === 4).map((c) => [c.id, c]))
  const keyById = new Map()
  const usedKeys = new Set()
  for (const channel of channels) {
    const base = slug(channel.name)
    const suffix = TYPE[channel.type] ? `-${TYPE[channel.type]}` : '-channel'
    let key = base
    if (usedKeys.has(key)) key = `${base}${suffix}`
    let counter = 2
    while (usedKeys.has(key)) key = `${base}${suffix}-${counter++}`
    usedKeys.add(key)
    keyById.set(channel.id, key)
  }
  const modlog = channels.find((c) => c.name === 'mod-log')
  const honeypot = channels.find((c) => /(canary|spam-trap|spam trap)/i.test(c.name))

  const categories = channels
    .filter((c) => c.type === 4)
    .map((c) => ({
      key: slug(c.name),
      name: c.name,
      purpose: 'Imported from the live server.',
      ...(accessFromOverwrites(c, everyoneId) === 'staff' ? { staffOnly: true } : {}),
    }))

  const usedNames = new Set()
  const presetChannels = channels
    .filter((c) => TYPE[c.type])
    .map((c) => {
      const parent = categoryByChannelId.get(c.parent_id)
      const lower = c.name.toLowerCase()
      const name = usedNames.has(lower) ? `${lower}-${TYPE[c.type]}` : lower
      usedNames.add(name)
      const base = {
        key: keyById.get(c.id),
        name,
        type: TYPE[c.type],
        category: parent ? slug(parent.name) : categories[0]?.key ?? 'general',
        access: accessFromOverwrites(c, everyoneId),
        topic: c.topic ?? '',
      }
      if (c.icon_emoji?.name) {
        base.icon = c.icon_emoji.id ? `${c.icon_emoji.name}:${c.icon_emoji.id}` : c.icon_emoji.name
      }
      if (c.type === 15 && c.available_tags?.length) {
        base.forumTags = c.available_tags.map((tag) => slug(tag.name))
      }
      if (starterByChannel[c.id]) base.starters = [starterByChannel[c.id]]
      return base
    })

  const presetRoles = roles
    .filter((role) => role.id !== everyoneId && !role.tags?.bot_id)
    .sort((a, b) => b.position - a.position)
    .map((role) => {
      const menu = roleMenus?.get(role.name)
      const staff = bit(role.permissions, STAFF_BITS)
      const kind = staff ? 'staff' : menu?.menu ?? (role.mentionable ? 'ping' : 'interest')
      const spec = {
        key: slug(role.name),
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

  const presetRules = (rules ?? []).map((rule) => {
    const name = rule.name.includes(' · ') ? rule.name.split(' · ').slice(1).join(' · ') : rule.name
    const actions = autoModActions(rule.actions)
    const block = (rule.actions ?? []).find((action) => action.type === 1)
    const timeout = (rule.actions ?? []).find((action) => action.type === 3)
    const spec = {
      key: slug(name),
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
    channels.find((c) => c.name === 'welcome') ??
    channels.find((c) => c.id === welcome?.welcome_channels?.[0]?.channel_id)
  const welcomeKey = keyById.get(welcomeChannel?.id) ?? 'welcome'
  const rulesChannel = channels.find((c) => c.name === 'rules')
  const roleMenu = channels.find((c) => c.name === 'bot')

  const onboardingSpec = {
    welcomeChannel: welcomeKey,
    rulesChannel: rulesChannel ? slug(rulesChannel.name) : 'rules',
    roleMenuChannel: roleMenu ? slug(roleMenu.name) : welcomeKey,
    pingMenu: presetRoles.some((role) => role.kind === 'ping'),
    interestMenu: presetRoles.some((role) => role.kind === 'interest'),
    welcomeDm: false,
    rulesScreening: false,
  }
  if (welcome?.welcome_channels?.length) {
    onboardingSpec.welcomeScreen = {
      description: (welcome.description ?? '').slice(0, 140),
      channels: welcome.welcome_channels.slice(0, 5).map((entry) => ({
        channel: keyById.get(entry.channel_id) ?? 'welcome',
        description: (entry.description ?? '').slice(0, 50) || 'Start here',
        ...(entry.emoji_name ? { emoji: entry.emoji_name } : {}),
      })),
    }
  }
  if (onboarding?.enabled) {
    const defaultChannels = [...new Set((onboarding.default_channel_ids ?? []).map((id) => keyById.get(id)).filter(Boolean))]
    onboardingSpec.nativeOnboarding = {
      // Discord needs seven default channels before onboarding can be enabled.
      enabled: defaultChannels.length >= 7,
      promptTitle: onboarding.prompts?.[0]?.title ?? 'How did you find us?',
      required: onboarding.prompts?.[0]?.required ?? false,
      defaultChannels,
      options: (onboarding.prompts?.[0]?.options ?? []).slice(0, 10).map((option) => ({
        title: option.title,
        description: option.description ?? '',
        ...(option.emoji?.name ? { emoji: option.emoji.name } : {}),
        ...(option.channel_ids?.length ? { channels: option.channel_ids.map((id) => keyById.get(id)).filter(Boolean) } : {}),
        ...(option.role_ids?.length ? { roles: option.role_ids.map((id) => slug(roles.find((role) => role.id === id)?.name ?? '')).filter(Boolean) } : {}),
      })),
    }
  }

  const automod = {
    enabled: presetRules.length > 0,
    ...(modlog ? { modlogChannel: slug(modlog.name) } : {}),
    ...(honeypot ? { honeypotChannel: slug(honeypot.name) } : {}),
    rules: presetRules,
  }

  const presetCommands = (commands ?? []).map((command) => {
    const permission = STAFF_COMMANDS[command.name]
    if (permission) return { name: command.name, audience: 'staff', permission, description: command.description || command.name }
    if (command.name === 'solved') return { name: command.name, audience: 'thread-owner', description: command.description || command.name }
    return { name: command.name, audience: 'everyone', description: command.description || command.name }
  })

  return {
    schemaVersion: 1,
    id: `local-${slug(guild.name)}`,
    name: guild.name.slice(0, 80),
    description:
      (guild.description ?? `${guild.name} is a community server for product news, support, and contributor conversation.`).slice(0, 400),
    risk: 'medium',
    useWhen: ['You are adopting an existing server into the fleet'],
    avoidWhen: ['The server has no settled channel structure yet'],
    server: {
      communityRecommended: true,
      welcomeScreen: Boolean(welcome),
      verificationLevel: { 0: 'none', 1: 'low', 2: 'medium', 3: 'high', 4: 'highest' }[guild.verification_level] ?? 'medium',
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

async function rest(path, token, options = {}) {
  const response = await fetch(`${API}${path}`, {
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
    console.error('usage: node fleet/export.mjs --root <fleet> --server <name> --token-env <bot.env> [--guild <id>] [--force]')
    process.exit(1)
  }
  const env = parseEnvFile(tokenEnv)
  const token = env.DISCORD_TOKEN
  const guildId = option('guild') ?? env.DISCORD_GUILD_ID
  if (!token || !guildId) throw new Error('the env file needs DISCORD_TOKEN and DISCORD_GUILD_ID')

  const target = resolve(root, 'servers', server, 'preset')
  if (existsSync(join(target, 'preset.json')) && !args.includes('--force')) {
    throw new Error(`${target} already has a preset; pass --force to overwrite`)
  }
  mkdirSync(target, { recursive: true })

  const [guild, channels, roles, rules, onboarding, welcome, me] = await Promise.all([
    rest(`/guilds/${guildId}`, token),
    rest(`/guilds/${guildId}/channels`, token),
    rest(`/guilds/${guildId}/roles`, token),
    rest(`/guilds/${guildId}/auto-moderation/rules`, token),
    rest(`/guilds/${guildId}/onboarding`, token).catch(() => null),
    rest(`/guilds/${guildId}/welcome-screen`, token).catch(() => null),
    rest('/users/@me', token),
  ])
  const commands = await rest(`/applications/${me.id}/guilds/${guildId}/commands`, token).catch(() => [])

  const copy = { files: {}, byChannel: {} }
  const starterChannels = channels.filter((c) => [0, 5, 15].includes(c.type))
  for (const channel of starterChannels) {
    const pins = await rest(`/channels/${channel.id}/messages/pins?limit=5`, token).catch(() => ({ items: [] }))
    const pinned = (pins.items ?? []).find((item) => item.message?.author?.bot && (item.message.content || item.message.embeds?.length))
    if (!pinned) continue
    const key = slug(channel.name)
    const body = pinned.message.content?.trim() || pinned.message.embeds?.[0]?.description?.trim()
    if (!body) continue
    copy.files[key] = `copy/${key}.md`
    copy.byChannel[channel.id] = key
    mkdirSync(join(target, 'copy'), { recursive: true })
    writeFileSync(join(target, 'copy', `${key}.md`), `${body}\n`)
  }
  for (const required of ['welcome', 'rules']) {
    if (!copy.files[required]) {
      const channel = channels.find((c) => c.name === required)
      const body = channel?.topic?.trim() || `# ${required[0].toUpperCase()}${required.slice(1)}\n\nStart here.`
      copy.files[required] = `copy/${required}.md`
      copy.byChannel[channel?.id] = required
      mkdirSync(join(target, 'copy'), { recursive: true })
      writeFileSync(join(target, 'copy', `${required}.md`), `${body}\n`)
    }
  }

  const roleMenus = new Map()
  const menuChannel = channels.find((c) => c.name === 'bot')
  if (menuChannel) {
    const pins = await rest(`/channels/${menuChannel.id}/messages/pins?limit=5`, token).catch(() => ({ items: [] }))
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
  console.log(`wrote ${join(target, 'preset.json')}`)
  console.log(`channels ${preset.channels.length}, roles ${preset.roles.length}, automod ${preset.automod.rules.length}, copy ${Object.keys(preset.copy).length}`)
}

if (process.argv[1]?.endsWith('export.mjs')) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : error)
    process.exit(1)
  })
}
