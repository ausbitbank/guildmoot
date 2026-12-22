import { PermissionFlagsBits, type ChatInputCommandInteraction, type Interaction } from 'discord.js'
import {
  handleAnnounce,
  handleDigest,
  handleDoctor,
  handleQueue,
  handleRoles,
  handleSetup,
  handleStatus,
  handleSync,
} from './handlers/admin'
import {
  handleAppealButton,
  handleAppealModal,
  handleAutomodButton,
  handleFaqSelect,
  handleHelpClaimButton,
  handleReportButton,
  handleReportModal,
  handleRoleMenu,
  handleSuggestionApprovalButton,
  handleSuggestModal,
} from './handlers/buttons'
import { handleSolved, handleSuggestion, handleSuggest } from './handlers/community'
import {
  handleAbout,
  handleAutocomplete,
  handleFaq,
  handleFaqButton,
  handleHelp,
  handleLookup,
  handleRules,
  handleStats,
} from './handlers/general'
import { handleAudit, handleEvent, handleInvites, handleRecap, handleSchedule } from './handlers/operations'
import { handleIssue, handleIssueModal } from './handlers/issues'
import {
  handleAppeal,
  handleLockdownOrUnlock,
  handlePurge,
  handleReport,
  handleSlowmode,
  handleTimeout,
  handleWarn,
  handleWarnings,
} from './handlers/moderation'
import { canApproveSuggestion, hasPermission, respond, type AppContext } from './handlers/shared'
import { recordAudit } from './moderation/modlog'
import { UserError } from './util/errors'

export type { AppContext }
export { canApproveSuggestion }

type CommandHandler = (interaction: ChatInputCommandInteraction, ctx: AppContext) => Promise<void>

export const COMMANDS: Record<string, CommandHandler> = {
  lookup: handleLookup,
  setup: async (interaction, ctx) => {
    await handleSetup(interaction, ctx)
    if (!interaction.guild) return
    recordAudit(ctx, {
      actorId: interaction.user.id,
      action: 'setup.run',
      targetId: interaction.guild.id,
      detail: {
        preset: ctx.loaded.preset.id,
        channels: ctx.store.managedIds('channel').size,
        roles: ctx.store.managedIds('role').size,
      },
    })
  },
  doctor: handleDoctor,
  status: handleStatus,
  roles: handleRoles,
  announce: handleAnnounce,
  faq: handleFaq,
  suggest: handleSuggest,
  help: handleHelp,
  rules: handleRules,
  report: handleReport,
  appeal: handleAppeal,
  solved: handleSolved,
  suggestion: handleSuggestion,
  issue: handleIssue,
  digest: handleDigest,
  sync: handleSync,
  queue: handleQueue,
  warn: handleWarn,
  warnings: handleWarnings,
  timeout: handleTimeout,
  purge: handlePurge,
  slowmode: handleSlowmode,
  lockdown: handleLockdownOrUnlock,
  unlock: handleLockdownOrUnlock,
  stats: handleStats,
  audit: handleAudit,
  recap: handleRecap,
  event: handleEvent,
  invites: handleInvites,
  schedule: handleSchedule,
  about: handleAbout,
}

type CommandPermission = { bit: bigint; also?: bigint[]; message: string }

/**
 * Discord's default_member_permissions is UI, not enforcement: guild admins can
 * widen it. Destructive handlers re-check the permission they claim to need.
 */
export const COMMAND_PERMISSIONS: Record<string, CommandPermission> = {
  setup: { bit: PermissionFlagsBits.ManageGuild, message: 'You need Manage Server to run /setup.' },
  doctor: { bit: PermissionFlagsBits.ManageGuild, message: 'You need Manage Server to run /doctor.' },
  status: { bit: PermissionFlagsBits.ManageGuild, message: 'You need Manage Server to run /status.' },
  roles: { bit: PermissionFlagsBits.ManageGuild, message: 'You need Manage Server to repost role menus.' },
  announce: { bit: PermissionFlagsBits.ManageGuild, message: 'You need Manage Server to post announcements.' },
  digest: { bit: PermissionFlagsBits.ManageGuild, message: 'You need Manage Server to run /digest.' },
  sync: { bit: PermissionFlagsBits.ManageGuild, message: 'You need Manage Server to run /sync.' },
  queue: { bit: PermissionFlagsBits.ManageGuild, message: 'You need Manage Server to manage the queue.' },
  issue: { bit: PermissionFlagsBits.ManageThreads, message: 'You need Manage Threads to open an issue.' },
  suggestion: { bit: PermissionFlagsBits.ManageThreads, message: 'You need Manage Threads to change a suggestion.' },
  warn: { bit: PermissionFlagsBits.ModerateMembers, message: 'You need Moderate Members to warn a member.' },
  timeout: { bit: PermissionFlagsBits.ModerateMembers, message: 'You need Moderate Members to time out a member.' },
  purge: { bit: PermissionFlagsBits.ManageMessages, message: 'You need Manage Messages to purge messages.' },
  slowmode: { bit: PermissionFlagsBits.ModerateMembers, message: 'You need Moderate Members to set slowmode.' },
  lockdown: { bit: PermissionFlagsBits.ModerateMembers, message: 'You need Moderate Members to lock channels.' },
  unlock: { bit: PermissionFlagsBits.ModerateMembers, message: 'You need Moderate Members to unlock channels.' },
  audit: {
    bit: PermissionFlagsBits.ModerateMembers,
    also: [PermissionFlagsBits.ManageGuild],
    message: 'You need Moderate Members or Manage Server to run /audit.',
  },
  recap: {
    bit: PermissionFlagsBits.ModerateMembers,
    also: [PermissionFlagsBits.ManageGuild],
    message: 'You need Moderate Members or Manage Server to run /recap.',
  },
  event: {
    bit: PermissionFlagsBits.ModerateMembers,
    also: [PermissionFlagsBits.ManageGuild],
    message: 'You need Moderate Members or Manage Server to manage events.',
  },
  invites: {
    bit: PermissionFlagsBits.ModerateMembers,
    also: [PermissionFlagsBits.ManageGuild],
    message: 'You need Moderate Members or Manage Server to run /invites.',
  },
  schedule: { bit: PermissionFlagsBits.ManageGuild, message: 'You need Manage Server to preview the schedule.' },
}

async function handleCommand(interaction: ChatInputCommandInteraction, ctx: AppContext): Promise<void> {
  const required = COMMAND_PERMISSIONS[interaction.commandName]
  if (required) {
    const allowed =
      hasPermission(interaction, required.bit) || (required.also ?? []).some((bit) => hasPermission(interaction, bit))
    if (!allowed) throw new UserError(required.message)
  }
  const handler = COMMANDS[interaction.commandName]
  if (!handler) throw new UserError(`Unknown command "${interaction.commandName}".`)
  await handler(interaction, ctx)
}

export async function handleInteraction(interaction: Interaction, ctx: AppContext): Promise<void> {
  try {
    if (interaction.isAutocomplete()) {
      await handleAutocomplete(interaction, ctx)
      return
    }
    if (interaction.isModalSubmit()) {
      if (interaction.customId === 'gw:suggest') {
        await handleSuggestModal(interaction, ctx)
        return
      }
      if (interaction.customId.startsWith('gw:issue:')) {
        await handleIssueModal(interaction, ctx)
        return
      }
      if (interaction.customId.startsWith('gw:report:resolve-modal:')) {
        await handleReportModal(interaction, ctx)
        return
      }
      if (interaction.customId.startsWith('gw:appeal:review-modal:')) {
        await handleAppealModal(interaction, ctx)
        return
      }
    }
    if (interaction.isChatInputCommand()) {
      await handleCommand(interaction, ctx)
      return
    }
    if (interaction.isStringSelectMenu() && interaction.customId.startsWith('gw:roles:')) {
      await handleRoleMenu(interaction, ctx)
      return
    }
    if (interaction.isStringSelectMenu() && interaction.customId === 'gw:faq') {
      await handleFaqSelect(interaction, ctx)
      return
    }
    if (interaction.isButton() && interaction.customId.startsWith('gw:faq:')) {
      await handleFaqButton(interaction, ctx)
      return
    }
    if (interaction.isButton() && interaction.customId.startsWith('gw:help:claim:')) {
      await handleHelpClaimButton(interaction, ctx)
      return
    }
    if (interaction.isButton() && interaction.customId.startsWith('gw:automod:')) {
      await handleAutomodButton(interaction, ctx)
      return
    }
    if (interaction.isButton() && interaction.customId.startsWith('gw:approval:')) {
      await handleSuggestionApprovalButton(interaction, ctx)
      return
    }
    if (interaction.isButton() && interaction.customId.startsWith('gw:report:')) {
      await handleReportButton(interaction, ctx)
      return
    }
    if (interaction.isButton() && interaction.customId.startsWith('gw:appeal:')) {
      await handleAppealButton(interaction, ctx)
      return
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    if (error instanceof UserError) {
      await respond(interaction, message)
      return
    }
    const reference = Date.now().toString(36).slice(-6)
    ctx.log.error(`Interaction failed [${reference}]: ${message}`)
    await respond(interaction, `Something went wrong. Reference ${reference}.`)
  }
}
