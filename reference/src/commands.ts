import { PermissionFlagsBits, SlashCommandBuilder } from 'discord.js'

export const baseCommandBuilders = [
  new SlashCommandBuilder()
    .setName('setup')
    .setDescription('Reconcile the configured preset into this server')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild),
  new SlashCommandBuilder()
    .setName('doctor')
    .setDescription('Audit the server against the configured preset')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild),
  new SlashCommandBuilder()
    .setName('status')
    .setDescription('Show bot health, preset, and moderation counts')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild),
  new SlashCommandBuilder()
    .setName('roles')
    .setDescription('Repost the role menus')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild),
  new SlashCommandBuilder().setName('help').setDescription('Where to read, ask, and report'),
  new SlashCommandBuilder().setName('rules').setDescription('Show the server rules'),
  new SlashCommandBuilder()
    .setName('report')
    .setDescription('Privately report a member or message to the moderators')
    .addUserOption((option) => option.setName('member').setDescription('The member to report').setRequired(true))
    .addStringOption((option) =>
      option.setName('reason').setDescription('What happened').setRequired(true).setMaxLength(1000),
    )
    .addStringOption((option) => option.setName('link').setDescription('Optional message link').setRequired(false)),
  new SlashCommandBuilder()
    .setName('appeal')
    .setDescription('Ask the moderators to review a moderation action')
    .addStringOption((option) =>
      option.setName('reason').setDescription('What should be reviewed?').setRequired(true).setMaxLength(1000),
    )
    .addStringOption((option) =>
      option
        .setName('reference')
        .setDescription('Optional warning number, message link, or action reference')
        .setRequired(false)
        .setMaxLength(200),
    ),
  new SlashCommandBuilder().setName('solved').setDescription('Mark this help thread solved'),
  new SlashCommandBuilder()
    .setName('suggestion')
    .setDescription('Move a suggestion through its statuses')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageThreads)
    .addStringOption((option) =>
      option
        .setName('status')
        .setDescription('New status')
        .setRequired(true)
        .addChoices(
          { name: 'Idea', value: 'idea' },
          { name: 'Planned', value: 'planned' },
          { name: 'Shipped', value: 'shipped' },
          { name: 'Declined', value: 'declined' },
        ),
    )
    .addStringOption((option) =>
      option.setName('note').setDescription('Optional public note').setRequired(false).setMaxLength(500),
    ),
  new SlashCommandBuilder()
    .setName('warn')
    .setDescription('Warn a member and log it')
    .setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers)
    .addUserOption((option) => option.setName('member').setDescription('The member to warn').setRequired(true))
    .addStringOption((option) => option.setName('reason').setDescription('Why').setRequired(true).setMaxLength(1000)),
  new SlashCommandBuilder()
    .setName('warnings')
    .setDescription('Show warning history (yours, or a member’s if staff)')
    .addUserOption((option) => option.setName('member').setDescription('The member (default: you)').setRequired(false)),
  new SlashCommandBuilder()
    .setName('timeout')
    .setDescription('Time out a member')
    .setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers)
    .addUserOption((option) => option.setName('member').setDescription('The member to time out').setRequired(true))
    .addStringOption((option) =>
      option
        .setName('duration')
        .setDescription('How long')
        .setRequired(true)
        .addChoices(
          { name: '5 minutes', value: '5m' },
          { name: '10 minutes', value: '10m' },
          { name: '1 hour', value: '1h' },
          { name: '1 day', value: '1d' },
          { name: '7 days', value: '7d' },
        ),
    )
    .addStringOption((option) => option.setName('reason').setDescription('Why').setRequired(false).setMaxLength(500)),
  new SlashCommandBuilder()
    .setName('purge')
    .setDescription('Delete recent messages in this channel')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageMessages)
    .addIntegerOption((option) =>
      option
        .setName('count')
        .setDescription('How many messages to scan (1-100)')
        .setRequired(true)
        .setMinValue(1)
        .setMaxValue(100),
    )
    .addUserOption((option) =>
      option.setName('member').setDescription('Only delete messages from this member').setRequired(false),
    ),
  new SlashCommandBuilder()
    .setName('slowmode')
    .setDescription('Set slowmode for this channel')
    .setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers)
    .addIntegerOption((option) =>
      option
        .setName('seconds')
        .setDescription('0 to disable, max 21600')
        .setRequired(true)
        .setMinValue(0)
        .setMaxValue(21600),
    ),
  new SlashCommandBuilder()
    .setName('lockdown')
    .setDescription('Pause posting in the community or support channels')
    .setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers)
    .addStringOption((option) =>
      option
        .setName('scope')
        .setDescription('Which channels to lock')
        .setRequired(false)
        .addChoices(
          { name: 'Community', value: 'community' },
          { name: 'Support', value: 'support' },
          { name: 'All managed channels', value: 'all' },
        ),
    )
    .addStringOption((option) => option.setName('reason').setDescription('Why').setRequired(false).setMaxLength(500)),
  new SlashCommandBuilder()
    .setName('unlock')
    .setDescription('Restore posting after a lockdown')
    .setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers)
    .addStringOption((option) =>
      option
        .setName('scope')
        .setDescription('Which channels to unlock')
        .setRequired(false)
        .addChoices(
          { name: 'Community', value: 'community' },
          { name: 'Support', value: 'support' },
          { name: 'All managed channels', value: 'all' },
        ),
    ),
  new SlashCommandBuilder().setName('stats').setDescription('Show this week’s community activity'),
  new SlashCommandBuilder()
    .setName('audit')
    .setDescription('Browse the append-only staff audit trail')
    .setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers | PermissionFlagsBits.ManageGuild)
    .addUserOption((option) => option.setName('member').setDescription('Filter to this member').setRequired(false))
    .addStringOption((option) =>
      option
        .setName('action')
        .setDescription('Filter to an exact action, e.g. warn')
        .setRequired(false)
        .setMaxLength(100),
    )
    .addIntegerOption((option) =>
      option
        .setName('days')
        .setDescription('Look back this many days (default 7)')
        .setRequired(false)
        .setMinValue(1)
        .setMaxValue(365),
    )
    .addIntegerOption((option) =>
      option
        .setName('limit')
        .setDescription('Maximum entries (default 25)')
        .setRequired(false)
        .setMinValue(1)
        .setMaxValue(100),
    ),
  new SlashCommandBuilder()
    .setName('recap')
    .setDescription('Post a community recap from local activity')
    .setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers | PermissionFlagsBits.ManageGuild)
    .addIntegerOption((option) =>
      option
        .setName('days')
        .setDescription('Window in days (default 7)')
        .setRequired(false)
        .setMinValue(1)
        .setMaxValue(30),
    ),
  new SlashCommandBuilder()
    .setName('event')
    .setDescription('Manage local community events')
    .setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers | PermissionFlagsBits.ManageGuild)
    .addSubcommand((subcommand) =>
      subcommand
        .setName('create')
        .setDescription('Schedule an event')
        .addStringOption((option) =>
          option.setName('title').setDescription('Event title').setRequired(true).setMaxLength(200),
        )
        .addStringOption((option) =>
          option
            .setName('starts')
            .setDescription('ISO start time, e.g. 2026-12-31T18:00:00Z')
            .setRequired(true)
            .setMaxLength(40),
        )
        .addIntegerOption((option) =>
          option
            .setName('duration')
            .setDescription('Minutes (default 60)')
            .setRequired(false)
            .setMinValue(5)
            .setMaxValue(1440),
        )
        .addStringOption((option) =>
          option.setName('description').setDescription('Short description').setRequired(false).setMaxLength(1000),
        )
        .addStringOption((option) =>
          option.setName('channel').setDescription('Channel key (default events)').setRequired(false).setMaxLength(50),
        )
        .addRoleOption((option) =>
          option.setName('role').setDescription('Optional preset role to ping').setRequired(false),
        ),
    )
    .addSubcommand((subcommand) => subcommand.setName('list').setDescription('List upcoming events'))
    .addSubcommand((subcommand) =>
      subcommand
        .setName('cancel')
        .setDescription('Cancel an event')
        .addIntegerOption((option) =>
          option.setName('id').setDescription('Event number').setRequired(true).setMinValue(1),
        ),
    ),
  new SlashCommandBuilder()
    .setName('invites')
    .setDescription('Show invite attribution for recent joins')
    .setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers | PermissionFlagsBits.ManageGuild)
    .addIntegerOption((option) =>
      option
        .setName('days')
        .setDescription('Look back this many days (default 7)')
        .setRequired(false)
        .setMinValue(1)
        .setMaxValue(90),
    ),
  new SlashCommandBuilder()
    .setName('schedule')
    .setDescription('Preview the configured community rhythm')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .addSubcommand((subcommand) => subcommand.setName('preview').setDescription('Show next due posts without posting')),
  new SlashCommandBuilder().setName('about').setDescription('About Guildmoot and this server’s preset'),
]

export interface CommandOptions {
  /** Register `/lookup` when the preset provides a reference dataset. */
  reference?: boolean
  /** Register `/faq` when the preset provides FAQ copy. */
  faq?: boolean
  /** Register `/suggest` when the preset has a suggestions channel. */
  suggest?: boolean
  /** Register `/issue` when the preset allow-lists repositories. */
  issue?: boolean
  /** Repositories offered by `/issue`, from the preset. */
  issueRepos?: { name: string; value: string }[]
  /** Register `/digest`, `/sync`, and `/queue` when a sources bridge is configured. */
  sources?: boolean
  /** Text and announcement channels the preset defines, for `/announce` choices. */
  channels?: { key: string; name: string }[]
}

function lookupCommand() {
  return new SlashCommandBuilder()
    .setName('lookup')
    .setDescription('Look up an entry in this server’s reference')
    .addStringOption((option) =>
      option
        .setName('term')
        .setDescription('Name, alias, or category to look up')
        .setRequired(true)
        .setAutocomplete(true)
        .setMinLength(1)
        .setMaxLength(100),
    )
}

function faqCommand() {
  return new SlashCommandBuilder()
    .setName('faq')
    .setDescription('Browse short answers to common questions')
    .addStringOption((option) =>
      option
        .setName('search')
        .setDescription('Search the FAQ (optional)')
        .setRequired(false)
        .setAutocomplete(true)
        .setMaxLength(100),
    )
}

function suggestCommand() {
  return new SlashCommandBuilder().setName('suggest').setDescription('Suggest a feature or improvement')
}

function issueCommand(repos: { name: string; value: string }[]) {
  const command = new SlashCommandBuilder()
    .setName('issue')
    .setDescription('Create a GitHub issue from this thread')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageThreads)
  if (repos.length > 0) {
    command.addStringOption((option) =>
      option
        .setName('repo')
        .setDescription('Target repository')
        .setRequired(false)
        .addChoices(...repos.slice(0, 25).map((repo) => ({ name: repo.name.slice(0, 100), value: repo.value }))),
    )
  }
  return command
}

function digestCommand() {
  return new SlashCommandBuilder()
    .setName('digest')
    .setDescription('Preview or post the configured digest')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .addStringOption((option) =>
      option.setName('id').setDescription('Digest id (default: the first configured digest)').setRequired(false),
    )
    .addBooleanOption((option) =>
      option.setName('preview').setDescription('Preview without posting').setRequired(false),
    )
    .addIntegerOption((option) =>
      option
        .setName('days')
        .setDescription('Window in days (default: the digest window)')
        .setRequired(false)
        .setMinValue(1)
        .setMaxValue(30),
    )
}

function syncCommand() {
  return new SlashCommandBuilder()
    .setName('sync')
    .setDescription('Poll the configured sources now')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .addStringOption((option) =>
      option
        .setName('source')
        .setDescription('Which feed to poll')
        .setRequired(false)
        .addChoices(
          { name: 'All sources', value: 'all' },
          { name: 'GitHub', value: 'github' },
          { name: 'RSS', value: 'rss' },
          { name: 'Hive', value: 'hive' },
          { name: 'X', value: 'x' },
        ),
    )
    .addBooleanOption((option) =>
      option.setName('backfill').setDescription('Post existing items instead of baselining').setRequired(false),
    )
}

function queueCommand() {
  return new SlashCommandBuilder()
    .setName('queue')
    .setDescription('Inspect or flush the announcement queue')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .addStringOption((option) =>
      option
        .setName('action')
        .setDescription('What to do')
        .setRequired(true)
        .addChoices({ name: 'Status', value: 'status' }, { name: 'Flush', value: 'flush' }),
    )
}

function announceCommand(channels: readonly { key: string; name: string }[] = []) {
  const choices = (
    channels.length > 0
      ? channels
      : [
          { key: 'announcements', name: 'announcements' },
          { key: 'releases', name: 'releases' },
          { key: 'general', name: 'general' },
        ]
  )
    .slice(0, 25)
    .map((channel) => ({ name: `#${channel.name}`, value: channel.key }))

  return new SlashCommandBuilder()
    .setName('announce')
    .setDescription('Post an announcement, release, event, or digest now')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .addStringOption((option) =>
      option.setName('title').setDescription('Outcome-shaped title').setRequired(true).setMaxLength(250),
    )
    .addStringOption((option) =>
      option
        .setName('summary')
        .setDescription('One or two plain-English paragraphs')
        .setRequired(true)
        .setMaxLength(2000),
    )
    .addStringOption((option) => option.setName('url').setDescription('Optional canonical link').setRequired(false))
    .addStringOption((option) =>
      option.setName('image').setDescription('Optional absolute image URL').setRequired(false),
    )
    .addStringOption((option) =>
      option
        .setName('channel')
        .setDescription('Which channel to post in (default: announcements)')
        .setRequired(false)
        .addChoices(...choices),
    )
    .addStringOption((option) =>
      option
        .setName('kind')
        .setDescription('Presentation style')
        .setRequired(false)
        .addChoices(
          { name: 'Announcement', value: 'announcement' },
          { name: 'Release', value: 'release' },
          { name: 'Event', value: 'event' },
          { name: 'Digest', value: 'digest' },
        ),
    )
    .addRoleOption((option) => option.setName('mention').setDescription('Optional role to ping').setRequired(false))
    .addBooleanOption((option) =>
      option.setName('thread').setDescription('Open a discussion thread').setRequired(false),
    )
}

export function commandBuilders(options: CommandOptions = {}) {
  const commands = [...baseCommandBuilders]
  const rolesIndex = commands.findIndex((command) => command.name === 'roles')
  commands.splice(rolesIndex + 1, 0, announceCommand(options.channels))
  const rulesIndex = commands.findIndex((command) => command.name === 'rules')
  if (options.reference) commands.splice(rulesIndex + 1, 0, lookupCommand())
  if (options.faq) commands.splice(rulesIndex + 1, 0, faqCommand())
  if (options.suggest) {
    const index = commands.findIndex((command) => command.name === 'report')
    commands.splice(index, 0, suggestCommand())
  }
  if (options.issue) {
    const index = commands.findIndex((command) => command.name === 'suggestion')
    commands.splice(index + 1, 0, issueCommand(options.issueRepos ?? []))
  }
  if (options.sources) {
    const index = commands.findIndex((command) => command.name === 'stats')
    commands.splice(index, 0, digestCommand(), syncCommand(), queueCommand())
  }
  return commands
}

export function commandData(options: CommandOptions = {}) {
  return commandBuilders(options).map((command) => command.toJSON())
}
