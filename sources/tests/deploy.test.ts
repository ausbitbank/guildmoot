import { beforeEach, describe, expect, test } from 'bun:test'
import { buildDeployAnnouncement } from '../src/deploy'
import { Store } from '../src/store'

let store: Store

beforeEach(() => {
  store = Store.open(':memory:')
})

describe('deploy announcements', () => {
  test('needs a repo and a commit', () => {
    expect(buildDeployAnnouncement({ commit: 'abc' }, store, { repo: 'owner/repo' })).not.toBeNull()
    expect(buildDeployAnnouncement({ repo: 'owner/repo' }, store)).toBeNull()
    expect(buildDeployAnnouncement({ commit: 'abc' }, store)).toBeNull()
  })

  test('links a compare view after a baseline exists', () => {
    const first = buildDeployAnnouncement({ repo: 'owner/repo', commit: '1111111' }, store)
    expect(first?.summary).not.toContain('Changes since')
    const second = buildDeployAnnouncement({ repo: 'owner/repo', commit: '2222222' }, store)
    expect(second?.summary).toContain('compare/1111111...2222222')
    expect(second?.title).toContain('2222222')
  })

  test('marks failed deploys without moving the baseline', () => {
    buildDeployAnnouncement({ repo: 'owner/repo', commit: '1111111' }, store)
    const failed = buildDeployAnnouncement({ repo: 'owner/repo', commit: '9999999', status: 'failure' }, store)
    expect(failed?.title).toContain('Deploy failed')
    expect(store.get('deploy.lastCommit:owner/repo')).toBe('1111111')
  })

  test('dedupes by repo and commit', () => {
    const item = buildDeployAnnouncement({ repo: 'owner/repo', commit: '1111111' }, store)
    expect(item?.externalId).toBe('deploy:owner/repo:1111111')
  })
})
