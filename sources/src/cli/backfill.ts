import { fetchGithub } from '../adapters/github'
import { fetchGithubCi } from '../adapters/github-ci'
import { fetchHive } from '../adapters/hive'
import { fetchRss } from '../adapters/rss'
import { fetchXProfile } from '../adapters/x'
import { loadSourcesConfig } from '../config'
import { Store } from '../store'
import type { Announcement } from '../types'

const env = process.env
const config = loadSourcesConfig(env.SOURCES_CONFIG ?? './sources.json')
const store = Store.open(env.SOURCES_DATABASE ?? config.databasePath)

const args = process.argv.slice(2)
const sourceId = args.find((value) => value.startsWith('--source='))?.slice('--source='.length)
const gapSeconds = Number.parseInt(args.find((value) => value.startsWith('--gap='))?.slice('--gap='.length) ?? '5', 10)
if (!Number.isInteger(gapSeconds) || gapSeconds < 0) {
  console.error('--gap must be a non-negative integer')
  process.exit(1)
}

const pollable = config.sources.filter((source) => source.type !== 'webhook' && source.type !== 'github-webhook')
const source = sourceId
  ? config.sources.find((item) => item.id === sourceId)
  : pollable.length === 1
    ? pollable[0]
    : undefined
if (!source) {
  console.error(`Choose a source with --source=<id>. Available: ${pollable.map((item) => item.id).join(', ')}`)
  process.exit(1)
}
if (source.type === 'webhook' || source.type === 'github-webhook') {
  console.error('Webhooks have no backlog to fetch')
  process.exit(1)
}

let items: Announcement[]
try {
  items =
    source.type === 'rss'
      ? await fetchRss(source)
      : source.type === 'x'
        ? await fetchXProfile(source)
        : source.type === 'hive'
          ? await fetchHive(source)
          : source.type === 'github-ci'
            ? await fetchGithubCi(source, { token: env.GITHUB_TOKEN, env })
            : await fetchGithub(source, { token: env.GITHUB_TOKEN, env })
} catch (error) {
  console.error(error instanceof Error ? error.message : error)
  process.exit(1)
}

const cleared = store.clearBaseline(source.id)
const ordered = items.slice().reverse()
const base = Date.now() + 1_000
let queued = 0
ordered.forEach((item, index) => {
  const dueAt = new Date(base + index * gapSeconds * 1_000).toISOString()
  if (store.enqueue(item, dueAt)) {
    queued += 1
    console.log(`queued ${dueAt} ${item.title}`)
  }
})

console.log(`Source ${source.id}: ${items.length} fetched, ${cleared} baseline row(s) cleared, ${queued} queued`)
store.close()
