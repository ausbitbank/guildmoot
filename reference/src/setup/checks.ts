import type { Preset } from '../types'
import type { SetupContext } from './context'

/**
 * Community Onboarding gives each member a personalised channel list. A
 * channel that is not a default or an answer is invisible in the sidebar even
 * when ViewChannel is allowed, so name the ones members will have to browse.
 */
export function reportOnboardingGaps(ctx: SetupContext, warnings: string[]): void {
  const gaps = onboardingGaps(ctx.loaded.preset)
  if (gaps.roleMenuHidden) {
    const key = ctx.loaded.preset.onboarding.roleMenuChannel
    const channel = ctx.loaded.preset.channels.find((spec) => spec.key === key)
    warnings.push(
      `#${channel?.name ?? key} is the role menu but is not in onboarding; new members will not see it. Add it to default channels.`,
    )
  }
  if (gaps.channels.length > 0) {
    warnings.push(
      `Not in onboarding, so new members will only find them via Browse Channels: ${gaps.channels
        .map((name) => `#${name}`)
        .join(', ')}.`,
    )
  }
}

export function onboardingGaps(preset: Preset): { roleMenuHidden: boolean; channels: string[] } {
  const native = preset.onboarding.nativeOnboarding
  if (!native?.enabled) return { roleMenuHidden: false, channels: [] }
  const assigned = new Set<string>([
    ...(native.defaultChannels ?? []),
    ...(native.options ?? []).flatMap((option) => option.channels ?? []),
  ])
  const honeypot = preset.automod.honeypotChannel
  const channels = preset.channels
    .filter(
      (channel) =>
        channel.access !== 'staff' &&
        channel.key !== honeypot &&
        channel.key !== preset.onboarding.roleMenuChannel &&
        !assigned.has(channel.key),
    )
    .map((channel) => channel.name)
  return { roleMenuHidden: !assigned.has(preset.onboarding.roleMenuChannel), channels }
}

/**
 * Presets declare the commands they expect. Registration also depends on
 * copy, a reference dataset, or a sources bridge, so a missing input silently
 * removes a command. Warn instead of leaving the operator to notice.
 */
export function warnMissingCommandData(ctx: SetupContext, warnings: string[]): void {
  const declared = new Set((ctx.loaded.preset.commands ?? []).map((command) => command.name))
  if (declared.has('faq') && !ctx.loaded.copy.has('faq')) {
    warnings.push('The preset lists /faq but has no copy.faq; the command will not be registered.')
  }
  if (declared.has('lookup') && !ctx.loaded.reference) {
    warnings.push('The preset lists /lookup but has no reference dataset; the command will not be registered.')
  }
  if (['digest', 'sync', 'queue', 'issue'].some((name) => declared.has(name)) && !ctx.config.sourcesUrl) {
    warnings.push('The preset lists sources commands but SOURCES_URL is unset; they will not be registered.')
  }
}
