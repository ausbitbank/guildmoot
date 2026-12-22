import type { AutoModerationActionExecution, Guild, GuildMember, Message } from 'discord.js'
import type { Config } from './config'
import type { Logger } from './logger'
import type { LoadedPreset } from './preset'
import type { AppealRecord, ReportRecord } from './store'
import type { Store } from './store'
import { type LockdownScope, lockdownGuild, purgeChannel, setSlowmode, unlockGuild } from './moderation/lockdown'
import type { ModerationContext, WritableChannel } from './moderation/modlog'
import {
  cleanupPinMessages as cleanupPins,
  onAutoMod as handleAutoMod,
  onHoneypot as handleHoneypot,
  onJoin as handleJoin,
  onSystemMessage as handleSystemMessage,
} from './moderation/protections'
import {
  postAppeal as postAppealRecord,
  postReport as postReportRecord,
  refreshAppeal as refreshAppealRecord,
  refreshReport as refreshReportRecord,
  sweepStaleReports as sweepStaleReportsRecord,
} from './moderation/reports'
export { appealEmbed, reportEmbed } from './moderation/reports'
import { timeoutMember, warnMember, warningsEmbed as buildWarningsEmbed } from './moderation/warnings'

export type { LockdownScope }
export { isBotPinMessage } from './moderation/protections'
export { lockdownChannelKeys } from './moderation/lockdown'

/**
 * Moderation facade. The actual work lives in moderation/{warnings,lockdown,
 * protections,reports}.ts so each lifecycle can be read and tested alone.
 */
export class ModerationService {
  private readonly ctx: ModerationContext

  constructor(config: Config, loaded: LoadedPreset, store: Store, log: Logger) {
    this.ctx = { config, loaded, store, log }
  }

  warn(guild: Guild, targetId: string, moderatorId: string, reason: string) {
    return warnMember(this.ctx, guild, targetId, moderatorId, reason)
  }

  warningsEmbed(targetId: string) {
    return buildWarningsEmbed(this.ctx, targetId)
  }

  timeout(guild: Guild, targetId: string, moderatorId: string, durationMs: number, reason: string) {
    return timeoutMember(this.ctx, guild, targetId, moderatorId, durationMs, reason)
  }

  purge(channel: WritableChannel, count: number, targetId?: string, actorId = 'system') {
    return purgeChannel(this.ctx, channel, count, targetId, actorId)
  }

  slowmode(channel: WritableChannel, seconds: number, actorId = 'system') {
    return setSlowmode(this.ctx, channel, seconds, actorId)
  }

  lockdown(guild: Guild, scope: LockdownScope, reason: string, actorId = 'system') {
    return lockdownGuild(this.ctx, guild, scope, reason, actorId)
  }

  unlock(guild: Guild, scope: LockdownScope, actorId = 'system') {
    return unlockGuild(this.ctx, guild, scope, actorId)
  }

  sweepStaleReports(guild: Guild): Promise<number> {
    return sweepStaleReportsRecord(this.ctx, guild)
  }

  recusalNotice(memberId: string, reviewerId: string): boolean {
    return this.ctx.store.warningsFor(memberId, 50).some((warning) => warning.moderator_id === reviewerId)
  }

  onSystemMessage(message: Message): Promise<boolean> {
    return handleSystemMessage(message)
  }

  cleanupPinMessages(guild: Guild): Promise<number> {
    return cleanupPins(guild)
  }

  onHoneypot(guild: Guild, message: Message): Promise<boolean> {
    return handleHoneypot(this.ctx, guild, message)
  }

  onJoin(member: GuildMember): Promise<void> {
    return handleJoin(this.ctx, member)
  }

  onAutoMod(execution: AutoModerationActionExecution): Promise<void> {
    return handleAutoMod(this.ctx, execution)
  }

  postReport(guild: Guild, report: ReportRecord): Promise<void> {
    return postReportRecord(this.ctx, guild, report)
  }

  refreshReport(guild: Guild, report: ReportRecord): Promise<void> {
    return refreshReportRecord(this.ctx, guild, report)
  }

  postAppeal(guild: Guild, appeal: AppealRecord): Promise<void> {
    return postAppealRecord(this.ctx, guild, appeal)
  }

  refreshAppeal(guild: Guild, appeal: AppealRecord): Promise<void> {
    return refreshAppealRecord(this.ctx, guild, appeal)
  }
}
