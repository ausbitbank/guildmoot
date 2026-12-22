import {
  ChannelType,
  EmbedBuilder,
  MessageFlags,
  PermissionFlagsBits,
  type ActionRowBuilder,
  type ButtonBuilder,
  type Client,
  type Guild,
  type Interaction,
  type NewsChannel,
  type StringSelectMenuBuilder,
  type TextBasedChannel,
  type TextChannel,
  type ThreadChannel,
} from 'discord.js'
import type { AnnouncementService } from '../announce'
import type { CommunityService } from '../community'
import type { Config } from '../config'
import type { Logger } from '../logger'
import type { FaqEntry } from '../faq'
import type { ModerationService } from '../moderation'
import type { LoadedPreset } from '../preset'
import type { SetupService } from '../setup'
import type { SourcesClient } from '../sources-client'
import type { Store } from '../store'
import { UserError } from '../util/errors'
import { truncate } from '../util/text'

export interface AppContext {
  client: Client
  config: Config
  loaded: LoadedPreset
  store: Store
  log: Logger
  setup: SetupService
  moderation: ModerationService
  community: CommunityService
  announcements: AnnouncementService
  sources?: SourcesClient
  startedAt: number
}

export type WritableChannel = TextChannel | NewsChannel | ThreadChannel

export const REPORT_COOLDOWN_MS = 60_000
export const APPEAL_COOLDOWN_MS = 300_000
export const SUGGEST_COOLDOWN_MS = 300_000

export function isWritable(channel: TextBasedChannel | null): boolean {
  return Boolean(
    channel &&
      (channel.type === ChannelType.GuildText ||
        channel.type === ChannelType.GuildAnnouncement ||
        channel.type === ChannelType.PublicThread),
  )
}

export function hasPermission(interaction: Interaction, bit: bigint): boolean {
  const permissions = (interaction as { memberPermissions?: { has(bit: bigint): boolean } }).memberPermissions
  return Boolean(permissions?.has(bit) || permissions?.has(PermissionFlagsBits.Administrator))
}

export function canModerate(interaction: Interaction): boolean {
  return hasPermission(interaction, PermissionFlagsBits.ModerateMembers)
}

export function canApproveSuggestion(interaction: Interaction, ctx: Pick<AppContext, 'config'>): boolean {
  const guild = requireGuild(interaction)
  const owners = new Set(ctx.config.ownerIds ?? [])
  if (owners.size === 0) owners.add(guild.ownerId)
  return owners.has(interaction.user.id)
}

export function channelMentions(ctx: AppContext): Map<string, string> {
  const map = new Map<string, string>()
  for (const [key, id] of ctx.store.managedIds('channel')) {
    const spec = ctx.loaded.channels.get(key)
    if (spec) map.set(spec.name, id)
  }
  return map
}

export type ResponseRow = ActionRowBuilder<ButtonBuilder> | ActionRowBuilder<StringSelectMenuBuilder>

export async function respond(
  interaction: Interaction,
  content: string,
  embeds: EmbedBuilder[] = [],
  ephemeral = true,
  components: ResponseRow[] = [],
): Promise<void> {
  if (!interaction.isRepliable()) return
  const state = interaction as Interaction & { deferred?: boolean; replied?: boolean }
  const payload = components.length > 0 ? { content, embeds, components } : { content, embeds }
  if (state.deferred || state.replied) {
    await interaction.editReply(payload).catch(() => null)
  } else {
    await interaction.reply({ ...payload, flags: ephemeral ? MessageFlags.Ephemeral : undefined }).catch(() => null)
  }
}

export function requireGuild(interaction: Interaction): Guild {
  if (!interaction.guild) throw new UserError('This command only works in the configured server.')
  return interaction.guild
}

export function absoluteUrl(value: string, label: string): string {
  try {
    new URL(value)
    return value
  } catch {
    throw new UserError(`The ${label} must be absolute, for example https://example.com/post`)
  }
}

/** Per-user cooldown backed by the settings table. */
export function withinCooldown(ctx: AppContext, key: string, cooldownMs: number): boolean {
  const last = ctx.store.get(key)
  if (last) {
    const at = Date.parse(last)
    if (Number.isFinite(at) && Date.now() - at < cooldownMs) return true
  }
  return false
}

export function markCooldown(ctx: AppContext, key: string): void {
  ctx.store.set(key, new Date().toISOString())
}

export function helpText(ctx: AppContext): string {
  const rules = ctx.store.managed('channel', ctx.loaded.preset.onboarding.rulesChannel)
  const help = ctx.store.managed('channel', 'help')
  const suggestions = ctx.store.managed('channel', 'suggestions')
  const parts = [
    rules ? `Read the rules in <#${rules}>.` : 'Read the rules first.',
    help ? `Ask a question in <#${help}>.` : 'Ask a question in the support channel.',
    suggestions ? `Suggest a change in <#${suggestions}>, or use \`/suggest\`.` : '',
    ctx.loaded.reference ? 'Look up a building, good, or rule with `/lookup`.' : '',
    ctx.loaded.copy.get('faq') ? 'Browse quick answers with `/faq`.' : '',
    'Use `/report` for a private report to the moderators.',
  ].filter(Boolean)
  return parts.join('\n')
}

export function faqEmbed(entry: FaqEntry): EmbedBuilder {
  return new EmbedBuilder()
    .setTitle(truncate(entry.question, 250))
    .setDescription(truncate(entry.answer, 4000))
    .setColor(0x2f81f7)
}

export function describeSourcesResult(result: { ok: boolean; error?: string; body?: unknown }, label: string): string {
  if (!result.ok) return `${label} failed: ${result.error ?? 'unknown error'}`
  const body = result.body && typeof result.body === 'object' ? (result.body as Record<string, unknown>) : {}
  const summary = body.summary ?? body.message
  if (typeof summary === 'string' && summary.trim()) return truncate(`${label}: ${summary}`, 1900)
  return truncate(`${label}: ${JSON.stringify(body)}`, 1900)
}
