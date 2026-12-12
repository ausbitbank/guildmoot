import { Routes, type GuildBasedChannel } from 'discord.js'
import type { ChannelSpec } from '../types'
import type { SetupContext } from './context'

export interface ChannelIcon {
  id: string | null
  name: string
}

const CUSTOM = /^([A-Za-z0-9_]{2,32}):(\d{16,20})$/

/**
 * A preset icon is either a Unicode emoji ("🎨") or a custom guild emoji
 * written as "name:id". Pure so it is cheap to test.
 */
export function parseChannelIcon(value: string | undefined): ChannelIcon | null {
  const raw = (value ?? '').trim()
  if (!raw) return null
  const custom = CUSTOM.exec(raw)
  if (custom) return { id: custom[2], name: custom[1] }
  if (/\s/.test(raw) || raw.includes(':')) return null
  return { id: null, name: raw }
}

export function iconFingerprint(icon: ChannelIcon): string {
  return `${icon.id ?? 'unicode'}:${icon.name}`
}

/**
 * Channel icons are cosmetic metadata, not layout. Discord needs server boosts
 * for custom emoji icons, so a rejected icon is a warning, never a failure.
 */
export async function applyChannelIcon(
  ctx: SetupContext,
  channel: GuildBasedChannel,
  spec: ChannelSpec,
  warnings: string[],
): Promise<void> {
  if (!spec.icon) return
  const icon = parseChannelIcon(spec.icon)
  if (!icon) {
    warnings.push(`#${spec.name} has an invalid icon "${spec.icon}"; use an emoji or name:id.`)
    return
  }
  const wanted = iconFingerprint(icon)
  if (ctx.store.managed('channel-icon', spec.key) === wanted) return
  try {
    await ctx.client.rest.patch(Routes.channel(channel.id), { body: { icon_emoji: icon } })
    ctx.store.setManaged('channel-icon', spec.key, wanted)
  } catch (error) {
    const message = String(error)
    warnings.push(
      /boost/i.test(message)
        ? `#${spec.name}: Discord needs server boosts for that channel icon; it was skipped.`
        : `Could not set the icon on #${spec.name}: ${message}`,
    )
  }
}
