import { PermissionFlagsBits, type Guild, type Invite } from 'discord.js'

interface InviteSnapshot {
  code: string
  uses: number
  inviterId: string | null
  channelId: string | null
}

const inviteCache = new Map<string, Map<string, InviteSnapshot>>()

function snapshot(invite: Invite): InviteSnapshot {
  return {
    code: invite.code,
    uses: invite.uses ?? 0,
    inviterId: invite.inviter?.id ?? null,
    channelId: invite.channel?.id ?? invite.channelId ?? null,
  }
}

export function canManageInvites(guild: Guild): boolean {
  const permissions = guild.members?.me?.permissions
  return Boolean(permissions?.has(PermissionFlagsBits.ManageGuild))
}

export function clearInviteCache(guildId?: string): void {
  if (guildId) inviteCache.delete(guildId)
  else inviteCache.clear()
}

export function rememberInvite(guildId: string, invite: Invite): void {
  let cache = inviteCache.get(guildId)
  if (!cache) {
    cache = new Map()
    inviteCache.set(guildId, cache)
  }
  cache.set(invite.code, snapshot(invite))
}

export function forgetInvite(guildId: string, code: string): void {
  inviteCache.get(guildId)?.delete(code)
}

export async function refreshInvites(guild: Guild): Promise<boolean> {
  if (!canManageInvites(guild)) return false
  try {
    const invites = await guild.invites.fetch()
    const next = new Map<string, InviteSnapshot>()
    for (const invite of invites.values()) next.set(invite.code, snapshot(invite))
    inviteCache.set(guild.id, next)
    return true
  } catch {
    return false
  }
}

/**
 * Compare the cached invite uses with a fresh fetch and return the invite whose
 * uses increased. Returns undefined when attribution is unavailable or none grew.
 */
export async function attributeJoin(
  guild: Guild,
): Promise<{ inviteCode: string; inviterId: string | null; channelId: string | null } | undefined> {
  if (!canManageInvites(guild)) return undefined
  const previous = inviteCache.get(guild.id) ?? new Map<string, InviteSnapshot>()
  let current: Map<string, InviteSnapshot>
  try {
    const invites = await guild.invites.fetch()
    current = new Map<string, InviteSnapshot>()
    for (const invite of invites.values()) current.set(invite.code, snapshot(invite))
  } catch {
    return undefined
  }
  inviteCache.set(guild.id, current)
  let best: { snap: InviteSnapshot; delta: number } | undefined
  for (const [code, snap] of current) {
    const before = previous.get(code)?.uses ?? 0
    const delta = snap.uses - before
    if (delta > 0 && (!best || delta > best.delta)) best = { snap, delta }
  }
  if (!best) return undefined
  return {
    inviteCode: best.snap.code,
    inviterId: best.snap.inviterId,
    channelId: best.snap.channelId,
  }
}
