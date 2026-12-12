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

export async function staffRoleIds(ctx: SetupContext): Promise<string[]> {
  const ids: string[] = []
  for (const role of ctx.loaded.preset.roles) {
    if (role.kind !== 'staff') continue
    const id = ctx.store.managed('role', role.key)
    if (id) ids.push(id)
  }
  return ids
}

export async function memberRoleId(ctx: SetupContext, roleKey: string | undefined): Promise<string | undefined> {
  return roleKey ? ctx.store.managed('role', roleKey) : undefined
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
  const storedId = ctx.store.managed('role', spec.key)
  const candidates = [
    envId ? await guild.roles.fetch(envId).catch(() => null) : null,
    storedId ? await guild.roles.fetch(storedId).catch(() => null) : null,
    guild.roles.cache.find((role) => role.name.toLowerCase() === spec.name.toLowerCase()) ?? null,
  ].filter((role): role is Role => Boolean(role))

  let role = candidates[0]
  if (role && ctx.config.preserveLayout) {
    ctx.store.setManaged('role', spec.key, role.id)
    ctx.reused.push(`role:${spec.name}`)
    return role.id
  }
  if (role) {
    if (spec.updatePermissions && allowed.length > 0) {
      const wanted = permissionBits(allowed)
      if (role.permissions.bitfield !== wanted) {
        await role.setPermissions(wanted, 'Guildmoot setup').catch((error: unknown) => {
          warnings.push(`Could not update permissions on "${spec.name}": ${String(error)}`)
        })
      }
    }
    if (role.color !== colorToInt(spec.color)) {
      await role.setColor(colorToInt(spec.color), 'Guildmoot setup').catch(() => null)
    }
    if (role.mentionable !== (spec.mentionable ?? false)) {
      await role.setMentionable(spec.mentionable ?? false, 'Guildmoot setup').catch(() => null)
    }
    if (role.hoist !== (spec.hoist ?? false)) {
      await role.setHoist(spec.hoist ?? false, 'Guildmoot setup').catch(() => null)
    }
    ctx.store.setManaged('role', spec.key, role.id)
    ctx.reused.push(`role:${spec.name}`)
    return role.id
  }

  const bits = permissionBits(allowed)
  role = await guild.roles.create({
    name: spec.name,
    colors: { primaryColor: colorToInt(spec.color) },
    permissions: bits,
    mentionable: spec.mentionable ?? false,
    hoist: spec.hoist ?? false,
    reason: 'Guildmoot setup',
  })
  ctx.store.setManaged('role', spec.key, role.id)
  ctx.created.push(`role:${spec.name}`)
  return role.id
}

export async function arrangeRoles(ctx: SetupContext, guild: Guild, warnings: string[]): Promise<void> {
  const me = guild.members.me ?? (await guild.members.fetchMe())
  if (!me.permissions.has(PermissionFlagsBits.ManageRoles)) {
    warnings.push('Role order was not normalised: grant Manage Roles and rerun setup.')
    return
  }
  const presetRoleIds = ctx.loaded.preset.roles
    .map((spec) => ctx.store.managed('role', spec.key))
    .filter((id): id is string => Boolean(id))
  if (presetRoleIds.length === 0) return
  const managed = new Set(presetRoleIds)
  const botId = me.roles.highest.id
  const otherRoleIds = [...guild.roles.cache.values()]
    .filter((role) => role.id !== guild.roles.everyone.id && role.id !== botId && !managed.has(role.id))
    .sort((a, b) => b.rawPosition - a.rawPosition)
    .map((role) => role.id)
  const wanted = desiredRolePositions({ presetRoleIds, otherRoleIds, botId })
  const stale = wanted.filter(({ id, position }) => guild.roles.cache.get(id)?.rawPosition !== position)
  if (stale.length === 0) return
  await guild.roles.setPositions(wanted.map(({ id, position }) => ({ role: id, position }))).catch((error: unknown) => {
    warnings.push(`Could not normalise role positions: ${String(error)}`)
  })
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
  try {
    await everyone.setPermissions(next, 'Guildmoot moderation policy')
    ctx.log.info(`Removed ${removed} from @everyone`)
  } catch (error) {
    warnings.push(`Could not remove ${removed} from @everyone: ${String(error)}`)
  }
}
