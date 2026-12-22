import type { Client } from 'discord.js'
import type { Config } from '../config'
import type { Logger } from '../logger'
import type { LoadedPreset } from '../preset'
import type { Store } from '../store'

/**
 * State shared by the setup reconcilers. It is intentionally small: each
 * reconciler receives this context plus the guild and the warning sink, so a
 * single concern can be exercised without constructing every other one.
 */
export interface SetupFailure {
  entity: string
  error: string
}

export interface SetupContext {
  client: Client
  config: Config
  loaded: LoadedPreset
  store: Store
  log: Logger
  canMentionEveryone: boolean
  dryRun: boolean
  planned: Map<string, string>
  created: string[]
  reused: string[]
  updated: string[]
  failed: SetupFailure[]
}
