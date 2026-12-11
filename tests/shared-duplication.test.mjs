import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8')

test('the duplicated logger stays byte-identical across packages', () => {
  assert.equal(read('reference/src/logger.ts'), read('sources/src/logger.ts'))
})

test('the backup helpers keep package-specific prefixes', () => {
  assert.ok(read('reference/src/backup.ts').includes('guildmoot-${now'))
  assert.ok(read('sources/src/backup.ts').includes("BACKUP_PREFIX = 'sources-'"))
})
