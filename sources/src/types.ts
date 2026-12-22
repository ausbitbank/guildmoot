export type AnnouncementKind = 'announcement' | 'release' | 'event' | 'digest'

export interface BaseSource {
  id: string
  type: 'rss' | 'github' | 'x' | 'webhook' | 'hive' | 'github-ci' | 'github-webhook'
  enabled?: boolean
  channelKey?: string
  kind?: AnnouncementKind
  thread?: boolean
  roleKey?: string
  /** Skip current items on the first poll instead of posting the backlog. */
  baseline?: boolean
  /** Post the URL bare so Discord builds its own playable link preview. */
  native?: boolean
  /** Per-source poll cadence in seconds (30-86400). Defaults to pollSeconds. */
  pollSeconds?: number
  /** Drop queued items this many seconds after creation. Defaults to no TTL. */
  ttlSeconds?: number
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
  /** Logins to skip in addition to GitHub's own `[bot]` accounts. */
  ignoredActors?: string[]
  /** Group a poll's commits into one post per branch. Defaults to true. */
  groupCommits?: boolean
  /** Share object dedupe with other GitHub sources using the same group name. */
  dedupeGroup?: string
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

/** GitHub push/PR/issue/release events with HMAC signature verification. */
export interface GithubWebhookSource extends BaseSource {
  type: 'github-webhook'
  path: string
  secretEnv: string
  repo?: string
  events?: ('release' | 'commit' | 'pull' | 'issue')[]
  /** Logins to skip in addition to GitHub's own `[bot]` accounts. */
  ignoredActors?: string[]
  /** Share object dedupe with other GitHub sources using the same group name. */
  dedupeGroup?: string
}

export type HivePostType = 'devlog' | 'tour' | 'release' | 'post'

export interface HiveSource extends BaseSource {
  type: 'hive'
  account: string
  /** Post kinds to announce; defaults to devlog, tour and release. */
  types?: HivePostType[]
  limit?: number
  api?: string
  /** Frontend used to build post links. Defaults to https://banksia.io */
  frontend?: string
}

export interface GithubCiSource extends BaseSource {
  type: 'github-ci'
  repo: string
  branch?: string
  tokenEnv?: string
  /** Notify once when a workflow succeeds after a failure. Defaults to false. */
  notifyRecovery?: boolean
}

export type Source =
  | RssSource
  | GithubSource
  | XSource
  | WebhookSource
  | GithubWebhookSource
  | HiveSource
  | GithubCiSource

export interface DigestSection {
  name: string
  labels: string[]
}

export interface DigestConfig {
  id: string
  title: string
  channelKey: string
  kind?: AnnouncementKind
  intervalHours: number
  windowHours: number
  sources?: string[]
  maxItems?: number
  /** `recent` summarises delivered items; `merged-pulls` queries GitHub. */
  mode?: 'recent' | 'merged-pulls'
  repo?: string
  sections?: DigestSection[]
  maxPerSection?: number
  /** Append a community pulse fetched from the bot. */
  includeCommunityPulse?: boolean
  /** Cron expression for the run time. When set, intervalHours is ignored. */
  cron?: string
  /** IANA timezone for cron, for example Europe/Berlin. Defaults to UTC. */
  timezone?: string
  /** Pull-request authors to omit from the digest, in addition to `[bot]`. */
  ignoredActors?: string[]
  /** How far back a missed slot may still run. Defaults to 60 minutes. */
  catchUpMinutes?: number
}

export interface AlertConfig {
  /** Channel key for ops alerts, for example devchat. */
  channelKey?: string
  /** Consecutive failures before alerting. */
  afterFailures?: number
  /** Minimum seconds between alerts. */
  cooldownSeconds?: number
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
    adminToken?: string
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
  alerts?: AlertConfig
  /** Bearer token for control endpoints (/sync, /digest, /queue/flush, /issue, /deploy). */
  adminToken?: string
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
  /** Canonical cross-source object key used with a source's dedupeGroup. */
  dedupeKey?: string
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
