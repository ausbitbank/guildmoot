import { beforeEach, describe, expect, test } from 'bun:test'
import { Store } from '../src/store'

const GUILD = '1'.repeat(18)
let store: Store

beforeEach(() => {
  store = Store.open(':memory:', GUILD)
})

describe('store', () => {
  test('settings and managed entities round-trip', () => {
    store.set('key', 'value')
    expect(store.get('key')).toBe('value')
    store.setManaged('channel', 'help', '111')
    expect(store.managed('channel', 'help')).toBe('111')
    expect(store.managedIds('channel').get('help')).toBe('111')
    store.deleteManaged('channel', 'help')
    expect(store.managed('channel', 'help')).toBeUndefined()
  })

  test('warnings are counted and listed newest first', () => {
    const first = store.addWarning('target', 'mod', 'first')
    const second = store.addWarning('target', 'mod', 'second')
    expect(first).toBeLessThan(second)
    expect(store.warningCount('target')).toBe(2)
    expect(store.warningsFor('target')[0]?.reason).toBe('second')
  })

  test('reports move from open to claimed to resolved', () => {
    const report = store.createReport({ reporterId: 'r', targetId: 't', reason: 'spam', link: 'https://example.test' })
    expect(report.status).toBe('open')
    expect(store.listOpenReports()).toHaveLength(1)
    store.claimReport(report.id, 'mod')
    expect(store.report(report.id)?.status).toBe('claimed')
    store.resolveReport(report.id, 'mod')
    expect(store.report(report.id)?.status).toBe('resolved')
    expect(store.listOpenReports()).toHaveLength(0)
    expect(store.reportCounts()).toEqual({ open: 0, handled: 1 })
  })

  test('announcements dedupe on source and external id', () => {
    expect(store.wasAnnounced('rss', 'post-1')).toBe(false)
    store.recordAnnouncement({
      source: 'rss',
      externalId: 'post-1',
      kind: 'announcement',
      title: 'Post',
      channelId: 'channel',
      messageId: 'message',
    })
    expect(store.wasAnnounced('rss', 'post-1')).toBe(true)
    expect(store.wasAnnounced('rss', 'post-2')).toBe(false)
    expect(store.announcementCount()).toBe(1)
  })

  test('appeals move from open to reviewed', () => {
    const appeal = store.createAppeal({ memberId: 'm', action: 'Warning', reason: 'Please review' })
    expect(appeal.status).toBe('open')
    store.setAppealMessage(appeal.id, 'channel', 'message')
    store.resolveAppeal(appeal.id, 'mod')
    expect(store.appeal(appeal.id)?.status).toBe('resolved')
    expect(store.appeal(appeal.id)?.reviewer_id).toBe('mod')
    expect(store.appeal(appeal.id)?.message_id).toBe('message')
  })

  test('help threads track solved and nudged state', () => {
    store.registerHelpThread({
      threadId: 'thread',
      channelId: 'help',
      authorId: 'author',
      title: 'Question',
      createdAt: new Date().toISOString(),
    })
    expect(store.helpThread('thread')?.author_id).toBe('author')
    store.markHelpNudged('thread')
    expect(store.helpThread('thread')?.nudged_at).toBeTruthy()
    store.markHelpSolved('thread')
    expect(store.helpThread('thread')?.solved_at).toBeTruthy()
    expect(store.helpSince(new Date(Date.now() - 60_000).toISOString())).toHaveLength(1)
  })

  test('suggestions keep a status and counts', () => {
    store.createSuggestion({ threadId: 's', channelId: 'suggestions', authorId: 'a', title: 'Idea' })
    expect(store.suggestion('s')?.status).toBe('idea')
    store.setSuggestionStatus('s', 'planned')
    expect(store.suggestion('s')?.status).toBe('planned')
    expect(store.suggestionCountsSince(new Date(Date.now() - 60_000).toISOString())).toEqual({ planned: 1 })
  })

  test('joins and stats', () => {
    store.addJoin('member')
    expect(store.joinsSince(new Date(Date.now() - 60_000).toISOString())).toBe(1)
    const stats = store.stats(7)
    expect(stats.joins).toBe(1)
    expect(stats.openReports).toBe(0)
  })
})
