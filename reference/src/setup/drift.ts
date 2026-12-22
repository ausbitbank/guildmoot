import { ChannelType } from 'discord.js'
import { colorToInt } from '../permissions'
import { mergeForumTags } from './channels'

export interface OverwriteEntry {
  id: string
  allow: bigint
  deny: bigint
}

type BitLike =
  | bigint
  | number
  | string
  | readonly (bigint | number | string)[]
  | { bitfield?: bigint | number | string }
  | undefined

function bits(value: BitLike): bigint {
  if (value === undefined || value === null) return 0n
  if (typeof value === 'bigint') return value
  if (typeof value === 'number') return BigInt(value)
  if (typeof value === 'string') return BigInt(value || '0')
  if (Array.isArray(value)) return value.reduce((sum, item) => sum | bits(item), 0n)
  if (typeof value === 'object' && 'bitfield' in value) return bits(value.bitfield)
  return 0n
}

function overwriteId(value: unknown): string {
  if (typeof value === 'string') return value
  if (value && typeof value === 'object' && 'id' in value && typeof value.id === 'string') return value.id
  return String(value)
}

export function overwriteEntries(
  values: readonly { id: unknown; allow?: unknown; deny?: unknown }[],
): OverwriteEntry[] {
  return values
    .map((value) => ({
      id: overwriteId(value.id),
      allow: bits(value.allow as BitLike),
      deny: bits(value.deny as BitLike),
    }))
    .sort((a, b) => a.id.localeCompare(b.id))
}

export function liveOverwriteEntries(channel: {
  permissionOverwrites?: { cache?: Iterable<[string, { id: string; allow: unknown; deny: unknown }]> }
}): OverwriteEntry[] | null {
  const cache = channel.permissionOverwrites?.cache
  if (!cache) return null
  const values: OverwriteEntry[] = []
  for (const [id, entry] of cache) {
    values.push({ id: entry.id ?? id, allow: bits(entry.allow as BitLike), deny: bits(entry.deny as BitLike) })
  }
  return overwriteEntries(values)
}

export interface OverwriteDiff {
  added: string[]
  changed: string[]
  removed: string[]
  drift: boolean
}

export function overwriteDrift(desired: readonly OverwriteEntry[], actual: readonly OverwriteEntry[]): OverwriteDiff {
  const wanted = new Map(desired.map((entry) => [entry.id, entry]))
  const have = new Map(actual.map((entry) => [entry.id, entry]))
  const added: string[] = []
  const changed: string[] = []
  const removed: string[] = []
  for (const [id, entry] of wanted) {
    const current = have.get(id)
    if (!current) added.push(id)
    else if (current.allow !== entry.allow || current.deny !== entry.deny) changed.push(id)
  }
  for (const id of have.keys()) if (!wanted.has(id)) removed.push(id)
  return { added, changed, removed, drift: added.length + changed.length + removed.length > 0 }
}

export function describeOverwriteDiff(diff: OverwriteDiff): string {
  const parts: string[] = []
  if (diff.added.length) parts.push(`add ${diff.added.length}`)
  if (diff.changed.length) parts.push(`change ${diff.changed.length}`)
  if (diff.removed.length) parts.push(`remove ${diff.removed.length}`)
  return parts.join(', ')
}

export interface LiveRoleLike {
  permissions: { bitfield?: unknown; has?(bit: bigint): boolean }
  color: number
  mentionable: boolean
  hoist: boolean
}

export interface RoleDrift {
  drift: boolean
  fields: string[]
  wantedPermissions?: bigint
}

function rolePermissions(role: LiveRoleLike): bigint {
  const value = role.permissions.bitfield
  if (typeof value === 'bigint') return value
  if (typeof value === 'number' || typeof value === 'string') return bits(value as BitLike)
  return 0n
}

export function roleDrift(
  role: LiveRoleLike,
  spec: { color: string; hoist?: boolean; mentionable?: boolean },
  wantedPermissions?: bigint,
): RoleDrift {
  const fields: string[] = []
  if (wantedPermissions !== undefined && rolePermissions(role) !== wantedPermissions) fields.push('permissions')
  if (role.color !== colorToInt(spec.color)) fields.push('color')
  if (role.hoist !== (spec.hoist ?? false)) fields.push('hoist')
  if (role.mentionable !== (spec.mentionable ?? false)) fields.push('mentionable')
  return { drift: fields.length > 0, fields, wantedPermissions }
}

export interface LiveChannelLike {
  type: number
  name: string
  parentId?: string | null
  topic?: string | null
  rateLimitPerUser?: number | null
  availableTags?: readonly { name: string }[]
  permissionOverwrites?: {
    cache?: Iterable<[string, { id: string; allow: unknown; deny: unknown }]>
  }
}

export interface ChannelDrift {
  drift: boolean
  fields: string[]
  overwrites: OverwriteDiff | null
  replacements: string
}

export function channelDrift(input: {
  live: LiveChannelLike
  desired: {
    name: string
    topic?: string
    slowmodeSeconds?: number
    forumTags?: readonly string[]
  }
  categoryId?: string
  skipName?: boolean
  desiredOverwrites?: readonly { id: unknown; allow?: unknown; deny?: unknown }[]
}): ChannelDrift {
  const { live } = input
  const fields: string[] = []
  if (input.categoryId && live.parentId !== input.categoryId) fields.push('category')
  if (!input.skipName && live.name !== input.desired.name) fields.push('name')
  const textLike = live.type === ChannelType.GuildText || live.type === ChannelType.GuildAnnouncement
  if (textLike && input.desired.topic !== undefined && (live.topic ?? '') !== input.desired.topic) {
    fields.push('topic')
  }
  if (
    textLike &&
    input.desired.slowmodeSeconds !== undefined &&
    (live.rateLimitPerUser ?? 0) !== input.desired.slowmodeSeconds
  ) {
    fields.push('slowmode')
  }
  if (live.type === ChannelType.GuildForum && input.desired.forumTags?.length && live.availableTags) {
    const have = new Set(live.availableTags.map((tag) => tag.name.toLowerCase()))
    const missing = input.desired.forumTags.filter((name) => !have.has(name.toLowerCase()))
    if (missing.length > 0 && live.availableTags.length < 20) fields.push('forum tags')
  }

  let overwrites: OverwriteDiff | null = null
  let replacements = ''
  if (input.desiredOverwrites) {
    const actual = liveOverwriteEntries(live)
    if (actual) {
      overwrites = overwriteDrift(overwriteEntries(input.desiredOverwrites), actual)
      if (overwrites.drift) {
        fields.push('overwrites')
        replacements = describeOverwriteDiff(overwrites)
      }
    }
  }
  return { drift: fields.length > 0, fields, overwrites, replacements }
}
