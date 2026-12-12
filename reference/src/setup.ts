import { PermissionFlagsBits, type Client, type Guild } from 'discord.js'
import type { Config } from './config'
import type { Logger } from './logger'
import type { LoadedPreset } from './preset'
import type { Store } from './store'
import { SetupError } from './util/errors'
import { setupAutoModeration, buildAutoModRule } from './setup/automod'
import { arrangeCategories, arrangeChannels, ensureCategory, ensureChannel, mergeForumTags } from './setup/channels'
import { onboardingGaps, reportOnboardingGaps, warnMissingCommandData } from './setup/checks'
import { postStarterContent } from './setup/content'
import type { SetupContext } from './setup/context'
import { postRoleMenus } from './setup/menus'
import { setupOnboarding } from './setup/onboarding'
import { arrangeMemberPermissions, arrangeRoles, ensureRole } from './setup/roles'

export { SetupError }

export interface SetupResult {
  created: string[]
  reused: string[]
  warnings: string[]
  categories: Record<string, string>
  channels: Record<string, string>
  roles: Record<string, string>
  autoModRules: string[]
  roleMenuMessageIds: Record<string, string>
}

/**
 * Reconciles a preset into a guild. The work is split by lifecycle under
 * `setup/`; this class owns ordering, permission preflight and the result.
 */
export class SetupService {
  private readonly ctx: SetupContext

  constructor(client: Client, config: Config, loaded: LoadedPreset, store: Store, log: Logger) {
    this.ctx = {
      client,
      config,
      loaded,
      store,
      log,
      canMentionEveryone: true,
      created: [],
      reused: [],
    }
  }

  postRoleMenus(guild: Guild, warnings: string[] = []): Promise<Record<string, string>> {
    return postRoleMenus(this.ctx, guild, warnings)
  }

  async setupGuild(guild: Guild): Promise<SetupResult> {
    const { config, loaded, log } = this.ctx
    if (guild.id !== config.guildId)
      throw new SetupError('The bot is connected to a different guild than DISCORD_GUILD_ID.')
    const me = guild.members.me ?? (await guild.members.fetchMe())
    if (!me.permissions.has(PermissionFlagsBits.ManageRoles)) {
      throw new SetupError('The bot needs Manage Roles to create roles. Re-invite it with Manage Roles.')
    }
    if (!me.permissions.has(PermissionFlagsBits.ManageChannels)) {
      throw new SetupError('The bot needs Manage Channels to create the server layout.')
    }
    this.ctx.canMentionEveryone = me.permissions.has(PermissionFlagsBits.MentionEveryone)
    this.ctx.created = []
    this.ctx.reused = []
    const warnings: string[] = []

    if (!config.preserveLayout && loaded.preset.server?.description) {
      await guild.edit({ description: loaded.preset.server.description }).catch(() => null)
    }

    warnMissingCommandData(this.ctx, warnings)
    if (!this.ctx.canMentionEveryone) {
      warnings.push(
        'The bot lacks Mention Everyone, so managed channels could not deny @everyone mentions. Grant Mention Everyone to the bot role (or re-invite with it) and rerun setup.',
      )
    }

    const roles: Record<string, string> = {}
    for (const spec of loaded.preset.roles) {
      log.debug(`Ensuring role ${spec.key} (${spec.name})`)
      roles[spec.key] = await ensureRole(this.ctx, guild, spec, warnings)
    }
    if (!config.preserveLayout) {
      log.debug('Arranging role positions')
      await arrangeRoles(this.ctx, guild, warnings)
      if (config.moderationEnabled) {
        await arrangeMemberPermissions(this.ctx, guild, warnings)
      }
    }

    const categories: Record<string, string> = {}
    for (const spec of loaded.preset.categories) {
      log.debug(`Ensuring category ${spec.key} (${spec.name})`)
      categories[spec.key] = await ensureCategory(this.ctx, guild, spec, warnings)
    }
    if (!config.preserveLayout) await arrangeCategories(this.ctx, guild, warnings)

    const channels: Record<string, string> = {}
    for (const spec of loaded.preset.channels) {
      log.debug(`Ensuring channel ${spec.key} (${spec.name})`)
      const categoryId = categories[spec.category]
      if (!categoryId) {
        warnings.push(`Skipped #${spec.name}: category "${spec.category}" was not created.`)
        continue
      }
      channels[spec.key] = await ensureChannel(this.ctx, guild, categoryId, spec, warnings)
    }

    if (!config.preserveLayout) await arrangeChannels(this.ctx, guild, warnings)
    await setupOnboarding(this.ctx, guild, warnings)
    reportOnboardingGaps(this.ctx, warnings)
    await postStarterContent(this.ctx, guild, warnings)
    const autoModRules = await setupAutoModeration(this.ctx, guild, warnings)
    const roleMenuMessageIds = await postRoleMenus(this.ctx, guild, warnings)

    log.info(
      `Setup complete: ${this.ctx.created.length} created, ${this.ctx.reused.length} reused, ${warnings.length} warning(s)`,
    )
    return {
      created: this.ctx.created,
      reused: this.ctx.reused,
      warnings,
      categories,
      channels,
      roles,
      autoModRules,
      roleMenuMessageIds,
    }
  }
}

// Pure helpers stay importable from the setup entry point for tests and callers.
export { buildAutoModRule, mergeForumTags, onboardingGaps }
