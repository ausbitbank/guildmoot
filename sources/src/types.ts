export type AnnouncementKind = 'announcement' | 'release' | 'event' | 'digest'

export interface BaseSource {
  id: string
  type: 'rss' | 'github' | 'x' | 'webhook'
  enabled?: boolean
  channelKey?: string
  kind?: AnnouncementKind
  thread?: boolean
  roleKey?: string
  /** Skip current items on the first poll instead of posting the backlog. */
  baseline?: boolean
  /** Post the URL bare so Discord builds its own playable link preview. */
  native?: boolean
}

export interface RssSource extends BaseSource {
  type: 'rss'
  url: string
  include?: string
  exclude?: string
  limit?: number
}

export interface GithubSource extends BaseSource {
  type: 'github'
  repo: string
  events: ('release' | 'commit' | 'issue' | 'pull')[]
  branch?: string
  labels?: string[]
  limit?: number
  tokenEnv?: string
}

export interface XSource extends BaseSource {
  type: 'x'
  screenName: string
  /** Override the profile endpoint. Use {screenName} as the placeholder. */
  url?: string
  limit?: number
  /** Include replies in the timeline. Reposts are always included. */
  replies?: boolean
}

export interface WebhookSource extends BaseSource {
  type: 'webhook'
  path: string
  tokenEnv?: string
}

export type Source = RssSource | GithubSource | XSource | WebhookSource

export interface DigestConfig {
  id: string
  title: string
  channelKey: string
  kind?: AnnouncementKind
  intervalHours: number
  windowHours: number
  sources?: string[]
  maxItems?: number
}

export interface SourcesConfig {
  schemaVersion: 1
  bot: {
    url: string
    token: string
    defaultChannelKey: string
    defaultKind?: AnnouncementKind
  }
  http: {
    enabled: boolean
    host: string
    port: number
  }
  databasePath: string
  pollSeconds: number
  drainSeconds: number
  minGapSeconds: number
  maxPerRun: number
  maxAttempts: number
  baselineOnFirstRun: boolean
  sources: Source[]
  digests: DigestConfig[]
}

export interface Announcement {
  source: string
  externalId: string
  title: string
  summary: string
  url?: string
  image?: string
  kind?: AnnouncementKind
  channelKey?: string
  thread?: boolean
  roleKey?: string
  native?: boolean
  publishedAt?: string
}

export interface QueuedItem extends Announcement {
  id: number
  attempts: number
  dueAt: string
}

export interface DeliveryResult {
  ok: boolean
  status?: number
  retry: boolean
  error?: string
}
