import { PermissionFlagsBits, type Guild, type Role } from 'discord.js'
import {
  colorToInt,
  desiredRolePositions,
  MEMBER_BITS_TO_REMOVE,
  permissionBits,
  stripMemberBits,
} from '../permissions'
import type { RoleSpec } from '../types'
import type { SetupContext } from './context'
import { roleDrift } from './drift'
import { isPlannedId, managed, plannedId, remember } from './state'

export async function staffRoleIds(ctx: SetupContext): Promise<string[]> {
  const ids: string[] = []
  for (const role of ctx.loaded.preset.roles) {
    if (role.kind !== 'staff') continue
    const id = managed(ctx, 'role', role.key)
    if (id && !isPlannedId(id)) ids.push(id)
  }
  return ids
}

export async function memberRoleId(ctx: SetupContext, roleKey: string | undefined): Promise<string | undefined> {
  if (!roleKey) return undefined
  const id = managed(ctx, 'role', roleKey)
  return id && !isPlannedId(id) ? id : undefined
}

export interface RoleHierarchyIssue {
  name: string
  position: number
}

export interface RoleHierarchyReport {
  managed: RoleHierarchyIssue[]
  humanAdmins: RoleHierarchyIssue[]
}

/**
 * The bot may only reorder roles below its own highest role. Unmanaged roles
 * stay where they are; this reports managed roles and human administrators
 * that sit at or above the bot so setup and doctor can offer a remediation.
 */
export function roleHierarchyIssues(input: {
  guild: Guild
  managedRoles: readonly RoleHierarchyIssue[]
  botRoleId: string
  botPosition: number
}): RoleHierarchyReport {
  const managedIds = new Set<string>()
  const managed = input.managedRoles.filter((role) => {
    managedIds.add(role.name.toLowerCase())
    return role.position >= input.botPosition
  })
  const humanAdmins = [...input.guild.roles.cache.values()]
    .filter(
      (role) =>
        role.id !== input.guild.roles.everyone.id &&
        role.id !== input.botRoleId &&
        !managedIds.has(role.name.toLowerCase()) &&
        role.permissions.has(PermissionFlagsBits.Administrator) &&
        role.position >= input.botPosition,
    )
    .map((role) => ({ name: role.name, position: role.position }))
  return { managed, humanAdmins }
}

export async function hierarchyWarnings(ctx: SetupContext, guild: Guild, warnings: string[]): Promise<void> {
  const me = guild.members.me ?? (await guild.members.fetchMe())
  const managedRoles: RoleHierarchyIssue[] = []
  const botRoleId = me.roles.highest.id
  for (const spec of ctx.loaded.preset.roles) {
    const id = managed(ctx, 'role', spec.key)
    let role: Role | null = null
    if (id && !isPlannedId(id)) role = guild.roles.cache.get(id) ?? (await guild.roles.fetch(id).catch(() => null))
    if (!role) {
      role =
        guild.roles.cache.find(
          (item) => item.id !== botRoleId && item.name.toLowerCase() === spec.name.toLowerCase(),
        ) ?? null
    }
    if (role && role.id !== guild.roles.everyone.id) {
      managedRoles.push({ name: role.name, position: role.position })
    }
  }
  const report = roleHierarchyIssues({
    guild,
    managedRoles,
    botRoleId,
    botPosition: me.roles.highest.position,
  })
  if (report.managed.length > 0) {
    warnings.push(
      `The bot role "${me.roles.highest.name}" (position ${me.roles.highest.position}) is below managed role(s) ${report.managed
        .map((role) => `${role.name} (${role.position})`)
        .join(', ')}. Move the bot role above them in Server Settings and rerun setup.`,
    )
  }
  if (report.humanAdmins.length > 0) {
    warnings.push(
      `The bot role "${me.roles.highest.name}" (position ${me.roles.highest.position}) is below administrator role(s) ${report.humanAdmins
        .map((role) => `${role.name} (${role.position})`)
        .join(', ')}. Move the bot role above them or remove Administrator from those roles.`,
    )
  }
}

export async function ensureRole(ctx: SetupContext, guild: Guild, spec: RoleSpec, warnings: string[]): Promise<string> {
  const me = guild.members.me ?? (await guild.members.fetchMe())
  const table = PermissionFlagsBits as unknown as Record<string, bigint>
  const wantedPermissions = spec.permissions ?? []
  const allowed = wantedPermissions.filter((name) => {
    const bit = table[name]
    if (bit === undefined) {
      warnings.push(`Role "${spec.name}" uses unknown permission "${name}".`)
      return false
    }
    if (!me.permissions.has(bit)) {
      warnings.push(`Role "${spec.name}" is missing "${name}" because the bot does not have it.`)
      return false
    }
    return true
  })

  const envId = ctx.config.roleOverrides[spec.key]
  const storedId = managed(ctx, 'role', spec.key)
  const candidates = [
    envId ? await guild.roles.fetch(envId).catch(() => null) : null,
    storedId && !isPlannedId(storedId) ? await guild.roles.fetch(storedId).catch(() => null) : null,
    guild.roles.cache.find((role) => role.name.toLowerCase() === spec.name.toLowerCase()) ?? null,
  ].filter((role): role is Role => Boolean(role))

  const role = candidates[0]
  if (role && ctx.config.preserveLayout) {
    remember(ctx, 'role', spec.key, role.id)
    ctx.reused.push(`role:${spec.name}`)
    return role.id
  }
  if (role) {
    const wantedBits = spec.updatePermissions && allowed.length > 0 ? permissionBits(allowed) : undefined
    const drift = roleDrift(role, spec, wantedBits)
    if (!drift.drift) {
      remember(ctx, 'role', spec.key, role.id)
      ctx.reused.push(`role:${spec.name}`)
      return role.id
    }
    if (ctx.dryRun) {
      remember(ctx, 'role', spec.key, role.id)
      ctx.updated.push(`role:${spec.name}`)
      return role.id
    }
    if (drift.fields.includes('permissions') && wantedBits !== undefined) {
      await role.setPermissions(wantedBits, 'Guildmoot setup').catch((error: unknown) => {
        warnings.push(`Could not update permissions on "${spec.name}": ${String(error)}`)
      })
    }
    if (drift.fields.includes('color')) {
      await role.setColor(colorToInt(spec.color), 'Guildmoot setup').catch(() => null)
    }
    if (drift.fields.includes('mentionable')) {
      await role.setMentionable(spec.mentionable ?? false, 'Guildmoot setup').catch(() => null)
    }
    if (drift.fields.includes('hoist')) {
      await role.setHoist(spec.hoist ?? false, 'Guildmoot setup').catch(() => null)
    }
    remember(ctx, 'role', spec.key, role.id)
    ctx.updated.push(`role:${spec.name}`)
    return role.id
  }

  if (ctx.dryRun) {
    const id = plannedId('role', spec.key)
    remember(ctx, 'role', spec.key, id)
    ctx.created.push(`role:${spec.name}`)
    return id
  }

  const bits = permissionBits(allowed)
  const created = await guild.roles.create({
    name: spec.name,
    colors: { primaryColor: colorToInt(spec.color) },
    permissions: bits,
    mentionable: spec.mentionable ?? false,
    hoist: spec.hoist ?? false,
    reason: 'Guildmoot setup',
  })
  remember(ctx, 'role', spec.key, created.id)
  ctx.created.push(`role:${spec.name}`)
  return created.id
}

export async function arrangeRoles(ctx: SetupContext, guild: Guild, warnings: string[]): Promise<void> {
  const me = guild.members.me ?? (await guild.members.fetchMe())
  if (!me.permissions.has(PermissionFlagsBits.ManageRoles)) {
    warnings.push('Role order was not normalised: grant Manage Roles and rerun setup.')
    return
  }
  const presetRoleIds = ctx.loaded.preset.roles
    .map((spec) => managed(ctx, 'role', spec.key))
    .filter((id): id is string => Boolean(id))
  if (presetRoleIds.length === 0) return
  const managedIds = new Set(presetRoleIds)
  const botId = me.roles.highest.id
  const otherRoleIds = [...guild.roles.cache.values()]
    .filter((role) => role.id !== guild.roles.everyone.id && role.id !== botId && !managedIds.has(role.id))
    .sort((a, b) => b.rawPosition - a.rawPosition)
    .map((role) => role.id)
  const wanted = desiredRolePositions({ presetRoleIds, otherRoleIds, botId })
  const stale = wanted.filter(({ id, position }) => {
    const role = guild.roles.cache.get(id)
    return role !== undefined && role.rawPosition !== position
  })
  if (ctx.dryRun) {
    if (stale.length > 0) ctx.updated.push('roles:order')
    return
  }
  const writable = wanted.filter(({ id }) => guild.roles.cache.has(id))
  if (stale.length === 0) return
  await guild.roles
    .setPositions(writable.map(({ id, position }) => ({ role: id, position })))
    .catch((error: unknown) => {
      warnings.push(`Could not normalise role positions: ${String(error)}`)
    })
  ctx.updated.push('roles:order')
}

/**
 * Discord's default `@everyone` set now includes Pin Messages and Bypass
 * Slowmode. Both contradict the preset model, so setup narrows them. It never
 * adds a permission, and it only runs when moderation is enabled.
 */
export async function arrangeMemberPermissions(ctx: SetupContext, guild: Guild, warnings: string[]): Promise<void> {
  const everyone = guild.roles.everyone
  const current = everyone.permissions.bitfield
  const next = stripMemberBits(current)
  if (next === current) return
  const removed = MEMBER_BITS_TO_REMOVE.filter((bit) => (current & bit) !== 0n)
    .map((bit) => (bit === PermissionFlagsBits.PinMessages ? 'Pin Messages' : 'Bypass Slowmode'))
    .join(' and ')
  if (ctx.dryRun) {
    ctx.updated.push('@everyone:permissions')
    return
  }
  try {
    await everyone.setPermissions(next, 'Guildmoot moderation policy')
    ctx.log.info(`Removed ${removed} from @everyone`)
    ctx.updated.push('@everyone:permissions')
  } catch (error) {
    warnings.push(`Could not remove ${removed} from @everyone: ${String(error)}`)
  }
}
