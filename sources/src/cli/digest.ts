import { adminClientFromEnv, adminPost, flag, hasFlag } from '../cli-admin'

const args = process.argv.slice(2)
const client = adminClientFromEnv()
const result = await adminPost(client, '/digest', {
  id: flag(args, 'id'),
  preview: hasFlag(args, 'preview'),
  days: flag(args, 'days') ? Number.parseInt(flag(args, 'days')!, 10) : undefined,
})

if (!result.ok) {
  console.error(`Digest failed (HTTP ${result.status}):`, result.data)
  process.exit(1)
}
const data = result.data as { summary?: string; count?: number; posted?: boolean; preview?: boolean }
if (data.preview || data.summary) console.log(data.summary ?? '')
console.log(`${data.preview ? 'Preview' : data.posted ? 'Queued' : 'Duplicate'} · ${data.count ?? 0} item(s)`)
