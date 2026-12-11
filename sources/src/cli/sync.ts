import { adminClientFromEnv, adminPost, flag, hasFlag } from '../cli-admin'

const args = process.argv.slice(2)
const client = adminClientFromEnv()
const result = await adminPost(client, '/sync', {
  source: flag(args, 'source') ?? 'all',
  backfill: hasFlag(args, 'backfill'),
})

if (!result.ok) {
  console.error(`Sync failed (HTTP ${result.status}):`, result.data)
  process.exit(1)
}
console.log(JSON.stringify(result.data, null, 2))
