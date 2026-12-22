import { ChannelType, Client, GatewayIntentBits } from 'discord.js'
import { Database } from 'bun:sqlite'
import { existsSync } from 'node:fs'
import { loadConfig } from '../config'
import { CHANNEL_TYPES, compatibleType } from '../permissions'
import { loadPreset } from '../preset'
import type { CategorySpec, ChannelSpec, Preset, RoleSpec } from '../types'

export interface LiveChannel {
  id: string
  name: string
  type: ChannelType
}

export interface LiveRole {
  id: string
  name: string
}

export interface StoredManaged {
  categories?: Record<string, string>
  channels?: Record<string, string>
  roles?: Record<string, string>
}

export interface MapGuildInput {
  preset: Pick<Preset, 'categories' | 'roles' | 'channels'>
  channels: readonly LiveChannel[]
  roles: readonly LiveRole[]
  stored?: StoredManaged
  overrides?: { channel?: Record<string, string>; role?: Record<string, string> }
}

export interface MappedEntity {
  kind: 'category' | 'channel' | 'role'
  key: string
  envName: string
  id: string
  liveName: string
  via: 'override' | 'stored' | 'name' | 'alias'
  confidence: 'high' | 'medium' | 'low'
}

export interface MapResult {
  lines: string[]
  matches: MappedEntity[]
  warnings: string[]
}

function envKey(key: string): string {
  return key.toUpperCase().replace(/[^A-Z0-9]+/g, '_')
}

function envName(prefix: 'CHANNEL' | 'ROLE', key: string): string {
  return `${prefix}_${envKey(key)}`
}

function resolveChannel(
  kind: 'category' | 'channel',
  spec: CategorySpec | ChannelSpec,
  input: MapGuildInput,
  liveChannels: readonly LiveChannel[],
  used: Set<string>,
  warnings: string[],
  matches: MappedEntity[],
): void {
  const label = `${kind} "${spec.key}"`
  const isCategory = kind === 'category'
  const candidates = liveChannels.filter((channel) =>
    isCategory ? channel.type === ChannelType.GuildCategory : channel.type !== ChannelType.GuildCategory,
  )
  const record = (live: LiveChannel, via: MappedEntity['via'], confidence: MappedEntity['confidence']): void => {
    used.add(live.id)
    matches.push({
      kind,
      key: spec.key,
      envName: envName('CHANNEL', spec.key),
      id: live.id,
      liveName: live.name,
      via,
      confidence,
    })
  }

  const override = input.overrides?.channel?.[spec.key]
  if (override) {
    const live = liveChannels.find((channel) => channel.id === override)
    if (live && (isCategory ? live.type === ChannelType.GuildCategory : live.type !== ChannelType.GuildCategory)) {
      const compatible = isCategory || compatibleType(live.type, (spec as ChannelSpec).type)
      if (!compatible) {
        warnings.push(`${label}: override ${override} is a different channel type (low confidence)`)
        record(live, 'override', 'low')
      } else {
        record(live, 'override', 'high')
      }
      return
    }
    warnings.push(`${label}: CHANNEL_${envKey(spec.key)} override ${override} is not a live ${kind}`)
  }

  const stored = kind === 'category' ? input.stored?.categories?.[spec.key] : input.stored?.channels?.[spec.key]
  if (stored) {
    const live = candidates.find((channel) => channel.id === stored && !used.has(channel.id))
    if (live) {
      const matchesName = live.name.toLowerCase() === spec.name.toLowerCase()
      if (!matchesName) {
        warnings.push(
          `${label}: stored managed ${kind} ${stored} is named "${live.name}" instead of "${spec.name}" (medium confidence)`,
        )
      }
      record(live, 'stored', matchesName ? 'high' : 'medium')
      return
    }
    warnings.push(`${label}: stored managed ${kind} ${stored} is not present live; falling back to name match`)
  }

  const unused = candidates.filter((channel) => !used.has(channel.id))
  const byName = unused.filter((channel) => channel.name.toLowerCase() === spec.name.toLowerCase())
  let pool = byName
  let via: MappedEntity['via'] = 'name'
  if (pool.length === 0) {
    const aliases = new Set((spec.aliases ?? []).map((alias) => alias.toLowerCase()))
    pool = unused.filter((channel) => aliases.has(channel.name.toLowerCase()))
    via = 'alias'
  }
  if (pool.length === 0) {
    warnings.push(`${label}: no live ${kind} matches "${spec.name}"`)
    return
  }
  if (isCategory) {
    if (pool.length > 1) {
      warnings.push(`${label}: multiple categories match "${spec.name}"; set CHANNEL_${envKey(spec.key)}`)
      return
    }
    const live = pool[0]
    if (via === 'alias') warnings.push(`${label}: matched alias "${live.name}" (medium confidence)`)
    record(live, via, via === 'alias' ? 'medium' : 'high')
    return
  }

  const channelSpec = spec as ChannelSpec
  const expectedType = CHANNEL_TYPES[channelSpec.type]
  const exactType = pool.filter((channel) => channel.type === expectedType)
  if (exactType.length === 1) {
    const live = exactType[0]
    if (via === 'alias') warnings.push(`${label}: matched alias "${live.name}" (medium confidence)`)
    record(live, via, via === 'alias' ? 'medium' : 'high')
    return
  }
  const compatible = pool.filter((channel) => compatibleType(channel.type, channelSpec.type))
  if (compatible.length === 1) {
    const live = compatible[0]
    warnings.push(`${label}: matched "${live.name}" by name with a different channel type (medium confidence)`)
    record(live, via, 'medium')
    return
  }
  warnings.push(`${label}: multiple live channels match "${spec.name}"; set CHANNEL_${envKey(spec.key)}`)
}

function resolveRole(
  spec: RoleSpec,
  input: MapGuildInput,
  liveRoles: readonly LiveRole[],
  used: Set<string>,
  warnings: string[],
  matches: MappedEntity[],
): void {
  const label = `role "${spec.key}"`
  const candidates = liveRoles.filter((role) => role.name !== '@everyone')
  const record = (live: LiveRole, via: MappedEntity['via'], confidence: MappedEntity['confidence']): void => {
    used.add(live.id)
    matches.push({
      kind: 'role',
      key: spec.key,
      envName: envName('ROLE', spec.key),
      id: live.id,
      liveName: live.name,
      via,
      confidence,
    })
  }

  const override = input.overrides?.role?.[spec.key]
  if (override) {
    const live = liveRoles.find((role) => role.id === override)
    if (live) {
      record(live, 'override', 'high')
      return
    }
    warnings.push(`${label}: ROLE_${envKey(spec.key)} override ${override} is not a live role`)
  }

  const stored = input.stored?.roles?.[spec.key]
  if (stored) {
    const live = candidates.find((role) => role.id === stored && !used.has(role.id))
    if (live) {
      const matchesName = live.name.toLowerCase() === spec.name.toLowerCase()
      if (!matchesName) {
        warnings.push(
          `${label}: stored managed role ${stored} is named "${live.name}" instead of "${spec.name}" (medium confidence)`,
        )
      }
      record(live, 'stored', matchesName ? 'high' : 'medium')
      return
    }
    warnings.push(`${label}: stored managed role ${stored} is not present live; falling back to name match`)
  }

  const unused = candidates.filter((role) => !used.has(role.id))
  const exact = unused.filter((role) => role.name.toLowerCase() === spec.name.toLowerCase())
  const pool = exact
  if (pool.length === 0) {
    warnings.push(`${label}: no live role matches "${spec.name}"`)
    return
  }
  if (pool.length > 1) {
    warnings.push(`${label}: multiple roles match "${spec.name}"; set ROLE_${envKey(spec.key)}`)
    return
  }
  const live = pool[0]
  record(live, 'name', 'high')
}

export function mapGuild(input: MapGuildInput): MapResult {
  const warnings: string[] = []
  const matches: MappedEntity[] = []
  const usedChannels = new Set<string>()
  for (const spec of input.preset.categories) {
    resolveChannel('category', spec, input, input.channels, usedChannels, warnings, matches)
  }
  for (const spec of input.preset.channels) {
    resolveChannel('channel', spec, input, input.channels, usedChannels, warnings, matches)
  }
  const usedRoles = new Set<string>()
  for (const spec of input.preset.roles) {
    resolveRole(spec, input, input.roles, usedRoles, warnings, matches)
  }
  const lines = matches.map((match) => `${match.envName}=${match.id}`)
  return { lines, matches, warnings }
}

export function formatMapResult(result: MapResult): string[] {
  const output: string[] = []
  for (const warning of result.warnings) output.push(`# warning: ${warning}`)
  for (const line of result.lines) output.push(line)
  return output
}

function readStoredManaged(databasePath: string): StoredManaged {
  if (databasePath === ':memory:' || !existsSync(databasePath)) return {}
  let db: Database | null = null
  try {
    db = new Database(databasePath, { readonly: true })
    const rows = db.query('SELECT kind, key, discord_id FROM managed').all() as {
      kind?: unknown
      key?: unknown
      discord_id?: unknown
    }[]
    const stored: StoredManaged = { categories: {}, channels: {}, roles: {} }
    for (const row of rows) {
      if (typeof row.key !== 'string' || typeof row.discord_id !== 'string') continue
      if (row.kind === 'category') stored.categories![row.key] = row.discord_id
      else if (row.kind === 'channel') stored.channels![row.key] = row.discord_id
      else if (row.kind === 'role') stored.roles![row.key] = row.discord_id
    }
    return stored
  } catch {
    return {}
  } finally {
    db?.close()
  }
}

async function main(): Promise<void> {
  const config = loadConfig()
  const loaded = loadPreset(config.presetPath)
  const stored = readStoredManaged(config.databasePath)
  const client = new Client({ intents: [GatewayIntentBits.Guilds] })
  try {
    await client.login(config.discordToken)
    const guild = await client.guilds.fetch(config.guildId).catch(() => null)
    if (!guild) throw new Error(`Guild ${config.guildId} is not available to this bot.`)
    const [channels, roles] = await Promise.all([guild.channels.fetch(), guild.roles.fetch()])
    const liveChannels: LiveChannel[] = []
    for (const channel of channels.values()) {
      if (!channel) continue
      liveChannels.push({ id: channel.id, name: channel.name, type: channel.type })
    }
    const liveRoles: LiveRole[] = []
    for (const role of roles.values()) {
      if (!role) continue
      liveRoles.push({ id: role.id, name: role.name })
    }
    const result = mapGuild({
      preset: loaded.preset,
      channels: liveChannels,
      roles: liveRoles,
      stored,
      overrides: { channel: config.channelOverrides, role: config.roleOverrides },
    })
    for (const line of formatMapResult(result)) console.log(line)
  } finally {
    await client.destroy().catch(() => null)
  }
}

if (import.meta.main) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error)
    process.exit(1)
  })
}
