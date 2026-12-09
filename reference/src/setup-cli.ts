import { Client, GatewayIntentBits } from 'discord.js'
import { loadConfig } from './config'
import { auditGuild, printChecks } from './doctor'
import { Logger } from './logger'
import { loadPreset } from './preset'
import { SetupService } from './setup'
import { Store } from './store'

async function main(): Promise<void> {
  const config = loadConfig()
  const log = new Logger(config.logLevel)
  const loaded = loadPreset(config.presetPath)
  const store = new Store(config.databasePath, config.guildId)
  const client = new Client({
    intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildModeration, GatewayIntentBits.GuildMessages],
  })

  try {
    await client.login(config.discordToken)
    const guild = await client.guilds.fetch(config.guildId).catch(() => null)
    if (!guild) throw new Error(`Guild ${config.guildId} is not available to this bot.`)

    if (process.argv.includes('--check') || process.argv.includes('--dry-run')) {
      const checks = await auditGuild(guild, client, loaded, config, store)
      const failed = printChecks(checks)
      process.exitCode = failed > 0 ? 1 : 0
      return
    }

    const setup = new SetupService(client, config, loaded, store, log)
    const result = await setup.setupGuild(guild)
    console.log('')
    console.log(`Created (${result.created.length}):`)
    for (const item of result.created) console.log(`  + ${item}`)
    console.log(`Reused (${result.reused.length}):`)
    for (const item of result.reused) console.log(`  = ${item}`)
    if (result.warnings.length > 0) {
      console.log(`Warnings (${result.warnings.length}):`)
      for (const warning of result.warnings) console.log(`  ! ${warning}`)
    }
    console.log(`AutoMod (${result.autoModRules.length}):`)
    for (const rule of result.autoModRules) console.log(`  · ${rule}`)
    console.log(`Role menus: ${Object.values(result.roleMenuMessageIds).join(', ') || 'none'}`)
  } finally {
    await client.destroy().catch(() => null)
    store.close()
  }
}

main().catch((error: unknown) => {
  if (process.env.LOG_LEVEL === 'debug' && error instanceof Error && error.stack) {
    console.error(error.stack)
  } else {
    console.error(error instanceof Error ? error.message : error)
  }
  process.exit(1)
})
