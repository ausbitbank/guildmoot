import { afterEach, describe, expect, test } from 'bun:test'
import type { AnnouncementService } from '../src/announce'
import type { CommunityService } from '../src/community'
import { startHttp } from '../src/http'
import { Logger } from '../src/logger'
import { Store } from '../src/store'
import { fakeGuild, loadedPreset, testConfig } from './helpers/fake-guild'

let server: ReturnType<typeof startHttp> | undefined
let store: Store | undefined

afterEach(() => {
  server?.stop(true)
  store?.close()
  server = undefined
  store = undefined
})

function start(token = 'x'.repeat(24)) {
  store = Store.open(':memory:', 'guild-1')
  const config = testConfig({ httpPort: 0, announceToken: token })
  server = startHttp({
    config,
    loaded: loadedPreset(),
    store,
    client: fakeGuild().client,
    log: new Logger('error'),
    startedAt: Date.now(),
    announcements: {} as AnnouncementService,
    community: {} as CommunityService,
  })
  return `http://127.0.0.1:${server.port}`
}

describe('reference HTTP API', () => {
  test('health is public', async () => {
    const base = start()
    const response = await fetch(`${base}/health`)
    expect(response.status).toBe(200)
    expect(response.headers.get('x-request-id')).toBeTruthy()
    expect(await response.json()).toMatchObject({ ok: true, preset: 'test-preset' })
    const echoed = await fetch(`${base}/health`, { headers: { 'x-request-id': 'trace-1' } })
    expect(echoed.headers.get('x-request-id')).toBe('trace-1')
  })

  test('rejects a missing or wrong bearer token on pulse', async () => {
    const base = start()
    expect((await fetch(`${base}/pulse`)).status).toBe(401)
    expect((await fetch(`${base}/pulse`, { headers: { authorization: 'Bearer wrong' } })).status).toBe(401)
  })

  test('serves pulse with the configured token', async () => {
    const token = 'y'.repeat(24)
    const base = start(token)
    const response = await fetch(`${base}/pulse`, { headers: { authorization: `Bearer ${token}` } })
    expect(response.status).toBe(200)
  })

  test('disables token routes when no token is configured', async () => {
    const base = start('')
    expect((await fetch(`${base}/pulse`)).status).toBe(503)
  })

  test('returns 404 for unknown paths', async () => {
    const base = start()
    expect((await fetch(`${base}/nope`)).status).toBe(404)
  })

  test('protects audit with the announce token and filters entries', async () => {
    const token = 'z'.repeat(24)
    const base = start(token)
    const storeRef = store!
    storeRef.addAudit({ actorId: 'mod-1', action: 'warning.create', targetId: 'member-1', detail: { reason: 'Spam' } })
    storeRef.addAudit({ actorId: 'mod-2', action: 'report.resolve', targetId: 'member-2', detail: {} })

    expect((await fetch(`${base}/audit`)).status).toBe(401)
    const auth = { headers: { authorization: `Bearer ${token}` } }
    const badSince = await fetch(`${base}/audit?since=not-a-date`, auth)
    expect(badSince.status).toBe(400)

    const response = await fetch(
      `${base}/audit?since=${encodeURIComponent(new Date(0).toISOString())}&action=warning.create&limit=5`,
      auth,
    )
    expect(response.status).toBe(200)
    const body = (await response.json()) as { guildId: string; entries: { actor_id: string; action: string }[] }
    expect(body.guildId).toBe('guild-1')
    expect(body.entries).toHaveLength(1)
    expect(body.entries[0]).toMatchObject({ actor_id: 'mod-1', action: 'warning.create' })
  })
})
