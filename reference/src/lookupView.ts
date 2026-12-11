import { EmbedBuilder } from 'discord.js'
import { entryLabel } from './lookup'
import type { ReferenceDataset, ReferenceEntry } from './types'
import { truncate } from './util/text'

const MAX_FACTS = 8

function footer(dataset: ReferenceDataset, entry: ReferenceEntry): string {
  return [entryLabel(entry), dataset.name].filter(Boolean).join(' · ')
}

export function entryEmbed(entry: ReferenceEntry, dataset: ReferenceDataset): EmbedBuilder {
  const embed = new EmbedBuilder().setTitle(truncate(entry.title, 250)).setColor(0x967343)

  if (entry.summary) embed.setDescription(truncate(entry.summary, 2000))
  if (entry.url) embed.setURL(entry.url)
  if (entry.image) embed.setThumbnail(entry.image)

  const facts = (entry.facts ?? []).slice(0, MAX_FACTS)
  for (const fact of facts) {
    embed.addFields({ name: truncate(fact.label, 256), value: truncate(fact.value, 1024), inline: true })
  }

  const label = footer(dataset, entry)
  embed.setFooter({ text: truncate(label, 2048) })
  return embed
}

export function listEmbed(query: string, entries: ReferenceEntry[], dataset: ReferenceDataset): EmbedBuilder {
  const lines = entries.map((entry) => {
    const label = entryLabel(entry)
    const title = entry.url ? `[${truncate(entry.title, 120)}](${entry.url})` : `**${truncate(entry.title, 120)}**`
    return label ? `${title} — ${label}` : title
  })

  const embed = new EmbedBuilder()
    .setTitle(truncate(`Matches for “${query}”`, 250))
    .setDescription(truncate(lines.join('\n'), 2000))
    .setColor(0x6f5430)

  if (dataset.homeUrl) embed.setURL(dataset.homeUrl)
  embed.setFooter({ text: truncate(`${dataset.name} · run /lookup with a full name`, 2048) })
  return embed
}

export function missEmbed(query: string, dataset: ReferenceDataset): EmbedBuilder {
  const embed = new EmbedBuilder()
    .setTitle('No match')
    .setColor(0x8a7d67)
    .setDescription(
      [
        `Nothing in **${dataset.name}** matched “${truncate(query, 80)}”.`,
        dataset.homeUrl ? `Browse the full reference: ${dataset.homeUrl}` : '',
      ]
        .filter(Boolean)
        .join('\n'),
    )
  return embed
}
