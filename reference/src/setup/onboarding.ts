import { GuildOnboardingMode, type Guild, type WelcomeChannelData } from 'discord.js'
import { truncate } from '../util/text'
import type { SetupContext } from './context'

export async function setupOnboarding(ctx: SetupContext, guild: Guild, warnings: string[]): Promise<void> {
  if (ctx.config.preserveLayout) return
  const preset = ctx.loaded.preset
  const screen = preset.onboarding.welcomeScreen
  if (screen) {
    const welcomeChannels: WelcomeChannelData[] = []
    for (const entry of screen.channels) {
      const id = ctx.store.managed('channel', entry.channel)
      if (!id) {
        warnings.push(`Welcome screen channel "${entry.channel}" was not created.`)
        continue
      }
      welcomeChannels.push({ channel: id, description: entry.description, emoji: entry.emoji })
    }
    if (welcomeChannels.length > 0) {
      await guild
        .editWelcomeScreen({
          enabled: true,
          description: screen.description,
          welcomeChannels,
        })
        .catch((error: unknown) => {
          warnings.push(`Could not configure the welcome screen: ${String(error)}`)
        })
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
      const id = ctx.store.managed('channel', key)
      if (id) welcomeChannels.push({ channel: id, description, emoji })
    }
    if (welcomeChannels.length > 0) {
      await guild
        .editWelcomeScreen({
          enabled: true,
          description: truncate(preset.server?.description ?? preset.description, 140),
          welcomeChannels,
        })
        .catch((error: unknown) => {
          warnings.push(`Could not configure the welcome screen: ${String(error)}`)
        })
    }
  }

  const native = preset.onboarding.nativeOnboarding
  if (!native) return
  if (!native.enabled) {
    await guild.editOnboarding({ enabled: false }).catch(() => null)
    return
  }
  const defaultChannels = (native.defaultChannels ?? [])
    .map((key) => ctx.store.managed('channel', key))
    .filter((id): id is string => Boolean(id))
  const options = native.options.map((option) => ({
    title: option.title,
    description: option.description,
    emoji: option.emoji,
    roles: (option.roles ?? []).map((key) => ctx.store.managed('role', key)).filter((id): id is string => Boolean(id)),
    channels: (option.channels ?? [])
      .map((key) => ctx.store.managed('channel', key))
      .filter((id): id is string => Boolean(id)),
  }))
  if (defaultChannels.length < 7) {
    warnings.push('Native onboarding needs at least 7 default channels; skipped.')
    return
  }
  await guild
    .editOnboarding({
      enabled: true,
      mode: GuildOnboardingMode.OnboardingDefault,
      defaultChannels,
      prompts: [
        {
          title: native.promptTitle,
          required: native.required ?? false,
          singleSelect: false,
          inOnboarding: true,
          options,
        },
      ],
    })
    .catch((error: unknown) => {
      warnings.push(`Could not configure native onboarding: ${String(error)}`)
    })
}
