import { Client, Events, GatewayIntentBits, MessageType } from 'discord.js'
import { AnnouncementService } from './announce'
import { commandData } from './commands'
import { CommunityService } from './community'
import { loadConfig } from './config'
import { parseFaq, refreshCopy } from './faq'
import { handleInteraction, type AppContext } from './interactions'
import { startHttp } from './http'
import { issueRepos } from './issues'
import { runEventAnnouncements } from './handlers/operations'
import { Logger } from './logger'
import { ModerationService } from './moderation'
import { clearInviteCache, forgetInvite, rememberInvite, refreshInvites } from './moderation/invites'
import { loadPreset } from './preset'
import { loadScheduleFile, runSchedule, schedulePath } from './schedule'
import { SetupService } from './setup'
import { SourcesClient } from './sources-client'
import { Store } from './store'

async function main(): Promise<void> {
  const startedAt = Date.now()
  const config = loadConfig()
  const log = new Logger(config.logLevel, config.logFormat)
  const loaded = loadPreset(config.presetPath)
  refreshCopy(loaded, ['faq'], log)
  const faqCount = parseFaq(loaded.copy.get('faq') ?? '').length
  if (faqCount > 25) {
    log.warn(`FAQ has ${faqCount} entries; /faq paginates and supports autocomplete search.`)
  }
  const scheduleLoaded = loadScheduleFile(schedulePath(loaded), loaded, log)
  const scheduleEntries = scheduleLoaded.entries
  if (scheduleEntries.length > 0) {
    log.info(`Loaded ${scheduleEntries.length} scheduled community post(s) from ${scheduleLoaded.path}`)
  }
  const store = Store.open(config.databasePath, config.guildId)

  const intents = [GatewayIntentBits.Guilds, GatewayIntentBits.GuildModeration, GatewayIntentBits.GuildMessages]
  if (config.joinAlertsEnabled || loaded.preset.onboarding.welcomeDm || loaded.preset.onboarding.welcomeMessage) {
    intents.push(GatewayIntentBits.GuildMembers)
  }

  const client = new Client({ intents })
  const setup = new SetupService(client, config, loaded, store, log)
  const moderation = new ModerationService(config, loaded, store, log)
  const announcements = new AnnouncementService(client, store, log)
  const community = new CommunityService(client, config, loaded, store, log, announcements)
  const sources = config.sourcesUrl
    ? new SourcesClient({ baseUrl: config.sourcesUrl, token: config.sourcesToken })
    : undefined
  const ctx: AppContext = {
    client,
    config,
    loaded,
    store,
    log,
    setup,
    moderation,
    community,
    announcements,
    sources,
    startedAt,
  }

  let http: ReturnType<typeof startHttp> | undefined
  let nudgeTimer: ReturnType<typeof setInterval> | undefined
  let scheduleTimer: ReturnType<typeof setInterval> | undefined

  client.once(Events.ClientReady, async (ready) => {
    log.info(`Logged in as ${ready.user.tag}`)
    const guild = await ready.guilds.fetch(config.guildId).catch(() => null)
    if (!guild) {
      log.error(`Guild ${config.guildId} is not available to this bot.`)
      await shutdown(1)
      return
    }

    if (config.registerCommands) {
      const repos = issueRepos(loaded.preset, config.issueDefaultRepo)
      const data = commandData({
        reference: Boolean(loaded.reference),
        faq: Boolean(loaded.copy.get('faq') && parseFaq(loaded.copy.get('faq')!).length > 0),
        suggest: loaded.channels.has('suggestions'),
        issue: repos.length > 0,
        issueRepos: repos,
        sources: Boolean(sources),
        channels: [...loaded.channels.values()]
          .filter((channel) => channel.type === 'text' || channel.type === 'announcement')
          .map((channel) => ({ key: channel.key, name: channel.name })),
      })
      await guild.commands.set(data).catch((error: unknown) => {
        log.error('Could not register slash commands', error)
      })
      log.info(`Registered ${data.length} guild command(s)`)
    }

    void moderation
      .cleanupPinMessages(guild)
      .then((count) => {
        if (count > 0) log.info(`Removed ${count} bot pin system message(s)`)
      })
      .catch((error: unknown) => log.error('Pin cleanup failed', error))

    if (config.httpEnabled) {
      try {
        http = startHttp({ config, loaded, store, client, log, startedAt, announcements, community })
      } catch (error) {
        log.error('Could not start the HTTP API', error)
      }
    }

    const invitesReady = await refreshInvites(guild).catch(() => false)
    if (!invitesReady) {
      log.info('Invite attribution is inactive (Manage Server permission unavailable or no invites).')
    }

    const runMaintenance = (): void => {
      void community.nudgeHelpThreads().catch((error: unknown) => log.error('Help nudge failed', error))
      void community.escalateHelpThreads().catch((error: unknown) => log.error('Help escalation failed', error))
      void community
        .sweepStaleSuggestions()
        .catch((error: unknown) => log.error('Stale suggestion sweep failed', error))
      void moderation.sweepStaleReports(guild).catch((error: unknown) => log.error('Stale report sweep failed', error))
    }
    runMaintenance()
    nudgeTimer = setInterval(runMaintenance, 15 * 60_000)

    const tickSchedule = async (): Promise<void> => {
      await runSchedule(ctx, scheduleEntries).catch((error: unknown) =>
        log.warn(`Scheduled posts failed: ${error instanceof Error ? error.message : String(error)}`),
      )
      await runEventAnnouncements(ctx).catch((error: unknown) =>
        log.warn(`Event announcements failed: ${error instanceof Error ? error.message : String(error)}`),
      )
    }
    scheduleTimer = setInterval(() => void tickSchedule(), 60_000)
    void tickSchedule()
    log.info(`Preset ${loaded.preset.id} loaded from ${loaded.path}`)
  })

  client.on(Events.InteractionCreate, (interaction) => {
    void handleInteraction(interaction, ctx)
  })

  client.on(Events.GuildMemberAdd, (member) => {
    if (member.guild.id !== config.guildId) return
    void moderation.onJoin(member).catch((error: unknown) => log.error('Join handling failed', error))
  })

  client.on(Events.ThreadCreate, (thread) => {
    if (thread.guild.id !== config.guildId) return
    void community.onThreadCreate(thread).catch((error: unknown) => log.error('Thread registration failed', error))
  })

  client.on(Events.MessageCreate, (message) => {
    if (message.guildId !== config.guildId) return
    if (message.type === MessageType.ChannelPinnedMessage) {
      void moderation.onSystemMessage(message).catch((error: unknown) => log.error('Pin cleanup failed', error))
      return
    }
    if (message.author.bot) return
    void community
      .noteHelpMessage(message)
      .catch((error: unknown) => log.error('Help first-response tracking failed', error))
    void moderation.onHoneypot(message.guild!, message).catch((error: unknown) => log.error('Honeypot failed', error))
  })

  client.on(Events.InviteCreate, (invite) => {
    if (invite.guild?.id !== config.guildId) return
    rememberInvite(config.guildId, invite)
  })

  client.on(Events.InviteDelete, (invite) => {
    if (invite.guild?.id !== config.guildId) return
    forgetInvite(config.guildId, invite.code)
  })

  client.on(Events.AutoModerationActionExecution, (execution) => {
    if (execution.guild.id !== config.guildId) return
    void moderation.onAutoMod(execution).catch((error: unknown) => log.error('AutoMod logging failed', error))
  })

  client.on(Events.Error, (error) => log.error('Discord client error', error))
  client.on(Events.Warn, (message) => log.warn(message))

  async function shutdown(code = 0): Promise<void> {
    log.info('Shutting down')
    if (nudgeTimer) clearInterval(nudgeTimer)
    if (scheduleTimer) clearInterval(scheduleTimer)
    clearInviteCache()
    http?.stop()
    await client.destroy().catch(() => null)
    store.close()
    process.exit(code)
  }

  process.on('SIGINT', () => void shutdown(0))
  process.on('SIGTERM', () => void shutdown(0))

  await client.login(config.discordToken)
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error)
  process.exit(1)
})
