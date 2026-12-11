import { PermissionFlagsBits, type ChatInputCommandInteraction, type Interaction } from 'discord.js'
import {
  handleAnnounce,
  handleDigest,
  handleQueue,
  handleRoles,
  handleSetup,
  handleStatus,
  handleSync,
} from './handlers/admin'
import {
  handleAppealButton,
  handleFaqSelect,
  handleReportButton,
  handleRoleMenu,
  handleSuggestionApprovalButton,
  handleSuggestModal,
} from './handlers/buttons'
import { handleSolved, handleSuggestion, handleSuggest } from './handlers/community'
import {
  handleAbout,
  handleAutocomplete,
  handleFaq,
  handleHelp,
  handleLookup,
  handleRules,
  handleStats,
} from './handlers/general'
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
import { UserError } from './util/errors'

export type { AppContext }
export { canApproveSuggestion }

type CommandHandler = (interaction: ChatInputCommandInteraction, ctx: AppContext) => Promise<void>

export const COMMANDS: Record<string, CommandHandler> = {
  lookup: handleLookup,
  setup: handleSetup,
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
  about: handleAbout,
}

/**
 * Discord's default_member_permissions is UI, not enforcement: guild admins can
 * widen it. Destructive handlers re-check the permission they claim to need.
 */
export const COMMAND_PERMISSIONS: Record<string, { bit: bigint; message: string }> = {
  setup: { bit: PermissionFlagsBits.ManageGuild, message: 'You need Manage Server to run /setup.' },
  status: { bit: PermissionFlagsBits.ManageGuild, message: 'You need Manage Server to run /status.' },
  roles: { bit: PermissionFlagsBits.ManageGuild, message: 'You need Manage Server to repost role menus.' },
  announce: { bit: PermissionFlagsBits.ManageGuild, message: 'You need Manage Server to post announcements.' },
  digest: { bit: PermissionFlagsBits.ManageGuild, message: 'You need Manage Server to run /digest.' },
  sync: { bit: PermissionFlagsBits.ManageGuild, message: 'You need Manage Server to run /sync.' },
  queue: { bit: PermissionFlagsBits.ManageGuild, message: 'You need Manage Server to manage the queue.' },
  issue: { bit: PermissionFlagsBits.ManageThreads, message: 'You need Manage Threads to open an issue.' },
  suggestion: { bit: PermissionFlagsBits.ManageThreads, message: 'You need Manage Threads to change a suggestion.' },
  warn: { bit: PermissionFlagsBits.ModerateMembers, message: 'You need Moderate Members to warn a member.' },
  warnings: { bit: PermissionFlagsBits.ModerateMembers, message: 'You need Moderate Members to read warnings.' },
  timeout: { bit: PermissionFlagsBits.ModerateMembers, message: 'You need Moderate Members to time out a member.' },
  purge: { bit: PermissionFlagsBits.ManageMessages, message: 'You need Manage Messages to purge messages.' },
  slowmode: { bit: PermissionFlagsBits.ModerateMembers, message: 'You need Moderate Members to set slowmode.' },
  lockdown: { bit: PermissionFlagsBits.ModerateMembers, message: 'You need Moderate Members to lock channels.' },
  unlock: { bit: PermissionFlagsBits.ModerateMembers, message: 'You need Moderate Members to unlock channels.' },
}

async function handleCommand(interaction: ChatInputCommandInteraction, ctx: AppContext): Promise<void> {
  const required = COMMAND_PERMISSIONS[interaction.commandName]
  if (required && !hasPermission(interaction, required.bit)) throw new UserError(required.message)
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
