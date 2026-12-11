import { adminClientFromEnv, adminPost, flag, hasFlag } from '../cli-admin'

/**
 * Notifies the sources service of a deploy. CI can call this instead of the
 * HTTP endpoint, for example: `bun run notify:deploy -- --commit=$GIT_SHA`.
 */

const args = process.argv.slice(2)
const client = adminClientFromEnv()
const result = await adminPost(client, '/deploy', {
  status: hasFlag(args, 'failed') ? 'failure' : 'success',
  repo: flag(args, 'repo'),
  commit: flag(args, 'commit'),
  previous: flag(args, 'previous'),
  message: flag(args, 'message'),
})

if (!result.ok) {
  console.error(`Deploy notification failed (HTTP ${result.status}):`, result.data)
  process.exit(1)
}
console.log(JSON.stringify(result.data, null, 2))
