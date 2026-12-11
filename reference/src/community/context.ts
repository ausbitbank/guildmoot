import type { Client } from 'discord.js'
import type { AnnouncementService } from '../announce'
import type { Config } from '../config'
import type { Logger } from '../logger'
import type { LoadedPreset } from '../preset'
import type { Store } from '../store'

export interface CommunityContext {
  client: Client
  config: Config
  loaded: LoadedPreset
  store: Store
  log: Logger
  announcements: AnnouncementService
}
