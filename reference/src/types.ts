export type Risk = 'low' | 'medium' | 'high'
export type Access = 'read-only' | 'open' | 'staff' | 'member'
export type ChannelTypeName = 'text' | 'announcement' | 'forum' | 'voice'
export type RoleKind = 'staff' | 'ping' | 'interest' | 'member' | 'bot'
export type MenuKind = 'ping' | 'interest'

export type AutoModTrigger = 'spam' | 'mention-spam' | 'keyword-preset' | 'keyword' | 'member-profile'

export type AutoModAction = 'block' | 'timeout' | 'alert' | 'block-member-interaction'

export interface CategorySpec {
  key: string
  name: string
  purpose: string
  staffOnly?: boolean
  aliases?: string[]
}

export interface RoleSpec {
  key: string
  name: string
  kind: RoleKind
  color: string
  description?: string
  permissions?: string[]
  mentionable?: boolean
  hoist?: boolean
  staff?: boolean
  updatePermissions?: boolean
  selfServe?: {
    menu: MenuKind
    emoji: string
    description?: string
  }
}

export interface ChannelSpec {
  key: string
  name: string
  type: ChannelTypeName
  category: string
  access: Access
  memberRole?: string
  topic?: string
  /** Unicode emoji, or a custom guild emoji as "name:id". */
  icon?: string
  slowmodeSeconds?: number
  forumTags?: string[]
  starters?: string[]
  aliases?: string[]
}

export interface AutoModRuleSpec {
  key: string
  name: string
  trigger: AutoModTrigger
  actions: AutoModAction[]
  keywords?: string[]
  regexes?: string[]
  presets?: ('profanity' | 'sexual-content' | 'slurs')[]
  mentionLimit?: number
  raidProtection?: boolean
  timeoutSeconds?: number
  customMessage?: string
  exemptRoles?: string[]
  exemptChannels?: string[]
  enabled?: boolean
  rationale: string
  falsePositiveRisk?: Risk
}

export interface ReferenceFact {
  label: string
  value: string
}

export interface ReferenceEntry {
  id: string
  title: string
  category: string
  group?: string
  summary?: string
  facts?: ReferenceFact[]
  url?: string
  image?: string
  aliases?: string[]
}

export interface ReferenceDataset {
  schemaVersion?: 1
  name: string
  homeUrl?: string
  entries: ReferenceEntry[]
}

export interface Preset {
  $schema?: string
  schemaVersion: 1
  id: string
  name: string
  description: string
  risk: Risk
  useWhen?: string[]
  avoidWhen?: string[]
  server?: {
    communityRecommended?: boolean
    welcomeScreen?: boolean
    verificationLevel: 'none' | 'low' | 'medium' | 'high' | 'highest'
    explicitContentFilter: 'disabled' | 'members_without_roles' | 'all_members'
    description?: string
  }
  categories: CategorySpec[]
  roles: RoleSpec[]
  channels: ChannelSpec[]
  onboarding: {
    welcomeChannel: string
    rulesChannel: string
    roleMenuChannel: string
    pingMenu?: boolean
    interestMenu?: boolean
    welcomeDm?: boolean
    /** Post a short public welcome in the welcome channel when someone joins. */
    welcomeMessage?: boolean
    rulesScreening?: boolean
    welcomeScreen?: {
      description: string
      channels: {
        channel: string
        description: string
        emoji?: string
      }[]
    }
    nativeOnboarding?: {
      enabled: boolean
      promptTitle: string
      required?: boolean
      options: {
        title: string
        description?: string
        emoji?: string
        roles?: string[]
        channels?: string[]
      }[]
      defaultChannels?: string[]
    }
  }
  automod: {
    enabled: boolean
    modlogChannel?: string
    honeypotChannel?: string
    rules: AutoModRuleSpec[]
  }
  commands?: {
    name: string
    audience: 'everyone' | 'thread-owner' | 'staff'
    permission?: string
    description: string
  }[]
  cadence?: { when: string; action: string; owner?: string }[]
  copy: Record<string, string>
  reference?: string
  integrations?: {
    github?: {
      /** Repositories that `/issue` may target, shown as a picker. */
      issueRepos?: { name: string; value: string }[]
      /** Extra labels applied to created issues; they must already exist. */
      issueLabels?: string[]
    }
  }
  notes?: string[]
}
