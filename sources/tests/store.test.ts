import { Database } from 'bun:sqlite'
import { afterEach, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Queue } from '../src/queue'
import { Store } from '../src/store'
import type { Announcement } from '../src/types'

let dir: string | undefined
let store: Store | undefined

afterEach(() => {
  store?.close()
  if (dir) rmSync(dir, { recursive: true, force: true })
  dir = undefined
  store = undefined
})

function item(externalId: string): Announcement {
  return { source: 'rss', externalId, title: `Item ${externalId}`, summary: 'Summary' }
}

test('quarantines a corrupt queue payload instead of throwing', () => {
  dir = mkdtempSync(join(tmpdir(), 'guildmoot-store-'))
  const path = join(dir, 'sources.sqlite')
  store = Store.open(path)
  const queue = new Queue(store, 0, 3)
  queue.enqueue(item('one'))
  queue.enqueue(item('two'))

  const raw = new Database(path)
  raw.query("UPDATE items SET payload = '{not json' WHERE external_id = 'one'").run()
  raw.close()

  const drained = queue.drain(10)
  expect(drained.map((entry) => entry.externalId)).toEqual(['two'])
  expect(store.counts().dead).toBe(1)
  if (drained[0]) queue.markSent(drained[0])
  expect(queue.drain(10)).toEqual([])
})
