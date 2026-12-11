import {
  ActionRowBuilder,
  ChannelType,
  MessageFlags,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  type ChatInputCommandInteraction,
  type ModalSubmitInteraction,
  type ThreadChannel,
} from 'discord.js'
import {
  buildIssueBody,
  issueDraftUrl,
  issueLabels,
  issueRepos,
  redactionPatterns,
  type TranscriptMessage,
} from '../issues'
import { truncate } from '../util/text'
import { requireGuild, type AppContext } from './shared'
import { UserError } from '../util/errors'

export async function handleIssue(interaction: ChatInputCommandInteraction, ctx: AppContext): Promise<void> {
  const channel = interaction.channel
  if (!channel?.isThread()) throw new UserError('Use `/issue` inside a thread.')
  const repos = issueRepos(ctx.loaded.preset, ctx.config.issueDefaultRepo)
  if (repos.length === 0) throw new UserError('This preset has no repositories configured for `/issue`.')
  const requested = interaction.options.getString('repo') ?? repos[0]?.value
  const repo = repos.find((entry) => entry.value === requested)
  if (!repo) throw new UserError('That repository is not on the allow-list.')
  if (ctx.store.issueLink(channel.id))
    throw new UserError('This thread already has an issue. Reuse it instead of opening another.')
  const existing = ctx.loaded.copy.get('issue') ?? ''
  const modal = new ModalBuilder()
    .setCustomId(`gw:issue:${repo.value}`)
    .setTitle(`Issue for ${repo.value}`.slice(0, 45))
  modal.addComponents(
    new ActionRowBuilder<TextInputBuilder>().addComponents(
      new TextInputBuilder()
        .setCustomId('title')
        .setLabel('Issue title')
        .setValue(truncate(channel.name.replace(/^✅\s*/, ''), 200))
        .setStyle(TextInputStyle.Short)
        .setMaxLength(250)
        .setRequired(true),
    ),
    new ActionRowBuilder<TextInputBuilder>().addComponents(
      new TextInputBuilder()
        .setCustomId('summary')
        .setLabel('Summary')
        .setValue(existing ? truncate(existing, 1000) : '')
        .setStyle(TextInputStyle.Paragraph)
        .setMaxLength(2000)
        .setRequired(true),
    ),
    new ActionRowBuilder<TextInputBuilder>().addComponents(
      new TextInputBuilder()
        .setCustomId('steps')
        .setLabel('Steps to reproduce (optional)')
        .setStyle(TextInputStyle.Paragraph)
        .setMaxLength(1000)
        .setRequired(false),
    ),
  )
  await interaction.showModal(modal)
}

async function transcriptFor(thread: ThreadChannel): Promise<TranscriptMessage[]> {
  const messages = await thread.messages.fetch({ limit: 100 }).catch(() => null)
  if (!messages) return []
  return [...messages.values()]
    .filter((message) => !message.author.bot && message.system === false)
    .sort((a, b) => a.createdTimestamp - b.createdTimestamp)
    .map((message) => ({
      authorName: message.member?.displayName ?? message.author.username,
      content: message.content,
      createdAt: message.createdAt.toISOString(),
      url: message.url,
      attachments: [...message.attachments.values()].map((attachment) => attachment.url),
    }))
}

function triagedTags(thread: ThreadChannel): string[] {
  const parent = thread.parent
  if (!parent || parent.type !== ChannelType.GuildForum) return []
  const tag = parent.availableTags.find((entry) => entry.name.toLowerCase() === 'triaged')
  return tag ? [tag.id] : []
}

export async function handleIssueModal(interaction: ModalSubmitInteraction, ctx: AppContext): Promise<void> {
  const guild = requireGuild(interaction)
  const channel = interaction.channel
  if (!channel?.isThread()) throw new UserError('Use `/issue` inside a thread.')
  const [, , repoRaw] = interaction.customId.split(':')
  const repos = issueRepos(ctx.loaded.preset, ctx.config.issueDefaultRepo)
  const repo = repos.find((entry) => entry.value === repoRaw)
  if (!repo) throw new UserError('That repository is not on the allow-list.')

  const draft = {
    title: interaction.fields.getTextInputValue('title').trim(),
    summary: interaction.fields.getTextInputValue('summary').trim(),
    steps: interaction.fields.getTextInputValue('steps').trim(),
    repo: repo.value,
  }
  if (!draft.title) throw new UserError('An issue needs a title.')
  if (!draft.summary) throw new UserError('An issue needs a summary.')

  // Acknowledge first: fetching a transcript can take longer than the 3s modal
  // window when the thread has many messages.
  await interaction.deferReply({ flags: MessageFlags.Ephemeral })

  const suggestion = /suggest|idea|feature/i.test(channel.parent?.name ?? '')
  const labels = issueLabels(ctx.loaded.preset, suggestion)
  const patterns = redactionPatterns(ctx.config.issueRedactPatterns)
  const body = buildIssueBody(draft, await transcriptFor(channel), { patterns })

  if (!ctx.sources) {
    const url = issueDraftUrl(repo.value, draft.title, body, labels)
    await interaction.editReply({
      content: `No sources bridge is configured, so I cannot open the issue. Open it here instead:\n${url}`,
    })
    return
  }

  const result = await ctx.sources.issue({
    repo: repo.value,
    title: draft.title,
    body,
    labels,
    externalId: `discord:${guild.id}:${channel.id}`,
  })

  if (!result.ok) {
    const url = issueDraftUrl(repo.value, draft.title, body, labels)
    await interaction.editReply({
      content: `I could not open the issue (${result.error ?? 'unknown error'}). Open it here instead:\n${url}`,
    })
    return
  }

  const data = result.body && typeof result.body === 'object' ? (result.body as Record<string, unknown>) : {}
  const issueUrl = typeof data.url === 'string' ? data.url : undefined
  const issueNumber = typeof data.number === 'number' ? data.number : undefined
  if (issueUrl) {
    ctx.store.recordIssueLink({
      threadId: channel.id,
      repo: repo.value,
      issueNumber,
      issueUrl,
      title: draft.title,
    })
    await channel.setAppliedTags([...channel.appliedTags, ...triagedTags(channel)]).catch(() => null)
    await channel
      .send({
        content: `Opened **${repo.value}${issueNumber ? `#${issueNumber}` : ''}**: ${issueUrl}`,
        allowedMentions: { parse: [] },
      })
      .catch(() => null)
  }
  await interaction.editReply({
    content: issueUrl ? `Opened the issue: ${issueUrl}` : `Issue created in ${repo.value}.`,
  })
}
