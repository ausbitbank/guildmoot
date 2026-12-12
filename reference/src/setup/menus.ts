import {
  ActionRowBuilder,
  EmbedBuilder,
  StringSelectMenuBuilder,
  StringSelectMenuOptionBuilder,
  type Guild,
} from 'discord.js'
import type { MenuKind } from '../types'
import { truncate } from '../util/text'
import type { SetupContext } from './context'
import { fetchChannel, isText } from './discord'

export async function postRoleMenus(
  ctx: SetupContext,
  guild: Guild,
  warnings: string[] = [],
): Promise<Record<string, string>> {
  if (ctx.config.preserveLayout) return {}
  const preset = ctx.loaded.preset
  const channelKey = preset.onboarding.roleMenuChannel
  const channelId = ctx.store.managed('channel', channelKey)
  if (!channelId) return {}
  const channel = await fetchChannel(guild, channelId)
  if (!isText(channel)) {
    warnings.push(`Role menu channel #${channelKey} is not a text or announcement channel.`)
    return {}
  }
  const result: Record<string, string> = {}
  const menus: { kind: MenuKind; enabled: boolean; title: string; description: string }[] = [
    {
      kind: 'ping',
      enabled: preset.onboarding.pingMenu !== false,
      title: 'Ping roles',
      description: 'Choose the pings you want. You can change this at any time by using this menu again.',
    },
    {
      kind: 'interest',
      enabled: preset.onboarding.interestMenu !== false,
      title: 'Interest roles',
      description: 'These roles are cosmetic and never ping. They help people find each other.',
    },
  ]

  for (const menu of menus) {
    if (!menu.enabled) continue
    const roles = preset.roles.filter((role) => role.selfServe?.menu === menu.kind)
    if (roles.length === 0) continue
    const options = roles.map((role) =>
      new StringSelectMenuOptionBuilder()
        .setLabel(role.name)
        .setValue(role.key)
        .setDescription(truncate(role.selfServe?.description ?? role.description ?? role.name, 100))
        .setEmoji(role.selfServe?.emoji ?? '🔹'),
    )
    const select = new StringSelectMenuBuilder()
      .setCustomId(`gw:roles:${menu.kind}`)
      .setPlaceholder(`Choose your ${menu.kind} roles`)
      .setMinValues(0)
      .setMaxValues(roles.length)
      .addOptions(options)
    const row = new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(select)
    const embed = new EmbedBuilder()
      .setTitle(`${preset.name} · ${menu.title}`)
      .setDescription(menu.description)
      .setColor(0x2f81f7)

    const previousId = ctx.store.managed('menu', menu.kind)
    if (previousId) {
      const previous = await channel.messages.fetch(previousId).catch(() => null)
      if (previous) await previous.delete().catch(() => null)
    }

    const message = await channel.send({ embeds: [embed], components: [row], allowedMentions: { parse: [] } })
    await message.pin().catch(() => warnings.push(`Could not pin the ${menu.kind} role menu.`))
    ctx.store.setManaged('menu', menu.kind, message.id)
    result[menu.kind] = message.id
  }
  return result
}
