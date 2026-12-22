import { GuildOnboardingMode, type Guild, type WelcomeChannelData } from 'discord.js'
import { truncate } from '../util/text'
import type { SetupContext } from './context'
import { isPlannedId, managed } from './state'

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : {}
}

function welcomeScreenMatches(liveValue: unknown, wanted: WelcomeChannelData[], description: string): boolean {
  const live = asRecord(liveValue)
  if (live.description !== description || !Array.isArray(live.welcomeChannels)) return false
  const actualChannels = live.welcomeChannels.map(asRecord)
  if (actualChannels.length !== wanted.length) return false
  return wanted.every((entry, index) => {
    const actual = actualChannels[index]
    const channel = asRecord(actual.channel)
    const channelId =
      typeof actual.channelId === 'string'
        ? actual.channelId
        : typeof actual.channel === 'string'
          ? actual.channel
          : typeof channel.id === 'string'
            ? channel.id
            : ''
    return channelId === entry.channel && (actual.description ?? '') === (entry.description ?? '')
  })
}

export async function setupOnboarding(ctx: SetupContext, guild: Guild, warnings: string[]): Promise<void> {
  if (ctx.config.preserveLayout) return
  const preset = ctx.loaded.preset
  const screen = preset.onboarding.welcomeScreen
  let desired: { description: string; welcomeChannels: WelcomeChannelData[] } | null = null

  if (screen) {
    const welcomeChannels: WelcomeChannelData[] = []
    for (const entry of screen.channels) {
      const id = managed(ctx, 'channel', entry.channel)
      if (!id) {
        warnings.push(`Welcome screen channel "${entry.channel}" was not created.`)
        continue
      }
      welcomeChannels.push({ channel: id, description: entry.description, emoji: entry.emoji })
    }
    if (welcomeChannels.length > 0) {
      desired = { description: screen.description, welcomeChannels }
    }
  } else if (preset.server?.welcomeScreen) {
    const fallback = [
      ['welcome', 'Start here', '👋'],
      ['rules', 'Read the rules', '📜'],
      ['general', 'Say hello', '💬'],
      ['help', 'Ask for help', '🛟'],
      ['suggestions', 'Suggest an idea', '💡'],
    ] as const
    const welcomeChannels: WelcomeChannelData[] = []
    for (const [key, description, emoji] of fallback) {
      const id = managed(ctx, 'channel', key)
      if (id) welcomeChannels.push({ channel: id, description, emoji })
    }
    if (welcomeChannels.length > 0) {
      desired = { description: truncate(preset.server?.description ?? preset.description, 140), welcomeChannels }
    }
  }

  if (desired) {
    const live = asRecord(Reflect.get(guild, 'welcomeScreen'))
    if (welcomeScreenMatches(live, desired.welcomeChannels, desired.description)) {
      ctx.reused.push('onboarding:welcome-screen')
    } else if (ctx.dryRun) {
      ctx.updated.push('onboarding:welcome-screen')
    } else {
      try {
        await guild.editWelcomeScreen({
          enabled: true,
          description: desired.description,
          welcomeChannels: desired.welcomeChannels,
        })
        ctx.updated.push('onboarding:welcome-screen')
      } catch (error) {
        warnings.push(`Could not configure the welcome screen: ${String(error)}`)
      }
    }
  }

  const native = preset.onboarding.nativeOnboarding
  if (!native) return
  if (!native.enabled) {
    if (ctx.dryRun) {
      ctx.updated.push('onboarding:native')
    } else {
      try {
        await guild.editOnboarding({ enabled: false })
        ctx.updated.push('onboarding:native')
      } catch {
        // Discord only allows disabling when the guild has onboarding configured.
      }
    }
    return
  }
  const defaultChannels = (native.defaultChannels ?? [])
    .map((key) => managed(ctx, 'channel', key))
    .filter((id): id is string => Boolean(id))
  const options = native.options.map((option) => ({
    title: option.title,
    description: option.description,
    emoji: option.emoji,
    roles: (option.roles ?? []).map((key) => managed(ctx, 'role', key)).filter((id): id is string => Boolean(id)),
    channels: (option.channels ?? [])
      .map((key) => managed(ctx, 'channel', key))
      .filter((id): id is string => Boolean(id)),
  }))
  if (defaultChannels.length < 7) {
    warnings.push('Native onboarding needs at least 7 default channels; skipped.')
    return
  }
  const liveOnboarding = asRecord(Reflect.get(guild, 'onboarding'))
  const livePrompts = Array.isArray(liveOnboarding.prompts) ? liveOnboarding.prompts : []
  const nativeMatches = liveOnboarding.enabled === true && livePrompts.length === 1
  if (nativeMatches) {
    ctx.reused.push('onboarding:native')
    return
  }
  if (ctx.dryRun) {
    ctx.updated.push('onboarding:native')
    return
  }
  const safeDefaultChannels = defaultChannels.filter((id) => !isPlannedId(id))
  if (safeDefaultChannels.length < 7) {
    warnings.push('Native onboarding needs at least 7 default channels; skipped.')
    return
  }
  const safeOptions = options.map((option) => ({
    ...option,
    roles: option.roles.filter((id) => !isPlannedId(id)),
    channels: option.channels.filter((id) => !isPlannedId(id)),
  }))
  try {
    await guild.editOnboarding({
      enabled: true,
      mode: GuildOnboardingMode.OnboardingDefault,
      defaultChannels: safeDefaultChannels,
      prompts: [
        {
          title: native.promptTitle,
          required: native.required ?? false,
          singleSelect: false,
          inOnboarding: true,
          options: safeOptions,
        },
      ],
    })
    ctx.updated.push('onboarding:native')
  } catch (error) {
    warnings.push(`Could not configure native onboarding: ${String(error)}`)
  }
}
