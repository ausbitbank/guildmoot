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
import { arrangeMemberPermissions, arrangeRoles, ensureRole, hierarchyWarnings } from './setup/roles'
import { errorMessage } from './setup/state'

export { SetupError }

export interface SetupResult {
  created: string[]
  reused: string[]
  updated: string[]
  failed: { entity: string; error: string }[]
  warnings: string[]
  categories: Record<string, string>
  channels: Record<string, string>
  roles: Record<string, string>
  autoModRules: string[]
  roleMenuMessageIds: Record<string, string>
}

export interface SetupOptions {
  dryRun?: boolean
}

/**
 * Reconciles a preset into a guild. The work is split by lifecycle under
 * `setup/`; this class owns ordering, permission preflight and the result.
 */
export class SetupService {
  private readonly ctx: SetupContext

  constructor(
    client: Client,
    config: Config,
    loaded: LoadedPreset,
    store: Store,
    log: Logger,
    options: SetupOptions | boolean = {},
  ) {
    const dryRun = typeof options === 'boolean' ? options : Boolean(options.dryRun)
    this.ctx = {
      client,
      config,
      loaded,
      store,
      log,
      dryRun,
      planned: new Map(),
      canMentionEveryone: true,
      created: [],
      reused: [],
      updated: [],
      failed: [],
    }
  }

  postRoleMenus(guild: Guild, warnings: string[] = [], force = false): Promise<Record<string, string>> {
    return postRoleMenus(this.ctx, guild, warnings, force)
  }

  async setupGuild(guild: Guild, options: SetupOptions = {}): Promise<SetupResult> {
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
    if (typeof options.dryRun === 'boolean') this.ctx.dryRun = options.dryRun
    this.ctx.planned = new Map()
    this.ctx.created = []
    this.ctx.reused = []
    this.ctx.updated = []
    this.ctx.failed = []
    const warnings: string[] = []

    if (!config.preserveLayout && loaded.preset.server?.description) {
      const liveDescription = guild.description ?? null
      if (liveDescription !== loaded.preset.server.description) {
        if (this.ctx.dryRun) {
          this.ctx.updated.push('guild:description')
        } else {
          await guild
            .edit({ description: loaded.preset.server.description })
            .then(() => this.ctx.updated.push('guild:description'))
            .catch(() => null)
        }
      }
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
      try {
        roles[spec.key] = await ensureRole(this.ctx, guild, spec, warnings)
      } catch (error) {
        this.ctx.failed.push({ entity: `role:${spec.key}`, error: errorMessage(error) })
      }
    }
    await this.stage('role-hierarchy', () => hierarchyWarnings(this.ctx, guild, warnings))
    if (!config.preserveLayout) {
      log.debug('Arranging role positions')
      await this.stage('roles:order', () => arrangeRoles(this.ctx, guild, warnings))
      if (config.moderationEnabled) {
        await this.stage('@everyone:permissions', () => arrangeMemberPermissions(this.ctx, guild, warnings))
      }
    }

    const categories: Record<string, string> = {}
    for (const spec of loaded.preset.categories) {
      log.debug(`Ensuring category ${spec.key} (${spec.name})`)
      try {
        categories[spec.key] = await ensureCategory(this.ctx, guild, spec, warnings)
      } catch (error) {
        this.ctx.failed.push({ entity: `category:${spec.key}`, error: errorMessage(error) })
      }
    }
    if (!config.preserveLayout) {
      await this.stage('categories:order', () => arrangeCategories(this.ctx, guild, warnings))
    }

    const channels: Record<string, string> = {}
    for (const spec of loaded.preset.channels) {
      log.debug(`Ensuring channel ${spec.key} (${spec.name})`)
      const categoryId = categories[spec.category]
      if (!categoryId) {
        warnings.push(`Skipped #${spec.name}: category "${spec.category}" was not available.`)
        continue
      }
      try {
        channels[spec.key] = await ensureChannel(this.ctx, guild, categoryId, spec, warnings)
      } catch (error) {
        this.ctx.failed.push({ entity: `channel:${spec.key}`, error: errorMessage(error) })
      }
    }

    if (!config.preserveLayout) {
      await this.stage('channels:order', () => arrangeChannels(this.ctx, guild, warnings))
    }
    await this.stage('onboarding', () => setupOnboarding(this.ctx, guild, warnings))
    reportOnboardingGaps(this.ctx, warnings)
    await this.stage('starters', () => postStarterContent(this.ctx, guild, warnings))
    let autoModRules: string[] = []
    await this.stage('automod', async () => {
      autoModRules = await setupAutoModeration(this.ctx, guild, warnings)
    })
    let roleMenuMessageIds: Record<string, string> = {}
    await this.stage('role-menus', async () => {
      roleMenuMessageIds = await postRoleMenus(this.ctx, guild, warnings)
    })

    log.info(
      `${this.ctx.dryRun ? 'Dry run' : 'Setup'} complete: ${this.ctx.created.length} created, ${this.ctx.updated.length} updated, ${this.ctx.reused.length} reused, ${this.ctx.failed.length} failed, ${warnings.length} warning(s)`,
    )
    return {
      created: this.ctx.created,
      reused: this.ctx.reused,
      updated: this.ctx.updated,
      failed: this.ctx.failed,
      warnings,
      categories,
      channels,
      roles,
      autoModRules,
      roleMenuMessageIds,
    }
  }

  private async stage(entity: string, run: () => Promise<unknown>): Promise<void> {
    try {
      await run()
    } catch (error) {
      this.ctx.failed.push({ entity, error: errorMessage(error) })
    }
  }
}

// Pure helpers stay importable from the setup entry point for tests and callers.
export { buildAutoModRule, mergeForumTags, onboardingGaps }
