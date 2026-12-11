import { adminClientFromEnv, adminPost, flag } from '../cli-admin'

const args = process.argv.slice(2)
const client = adminClientFromEnv()
const limit = flag(args, 'limit') ? Number.parseInt(flag(args, 'limit')!, 10) : 25
const result = await adminPost(client, '/queue/flush', { limit })

if (!result.ok) {
  console.error(`Queue flush failed (HTTP ${result.status}):`, result.data)
  process.exit(1)
}
console.log(JSON.stringify(result.data, null, 2))
