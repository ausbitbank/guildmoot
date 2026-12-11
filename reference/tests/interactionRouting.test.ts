import { describe, expect, test } from 'bun:test'
import { commandData } from '../src/commands'
import { COMMAND_PERMISSIONS, COMMANDS } from '../src/interactions'

describe('interaction routing', () => {
  test('every registerable command has a handler', () => {
    const names = commandData({
      reference: true,
      faq: true,
      suggest: true,
      issue: true,
      issueRepos: [{ name: 'App', value: 'owner/app' }],
      sources: true,
      channels: [{ key: 'announcements', name: 'announcements' }],
    }).map((command) => command.name)
    for (const name of names) expect(typeof COMMANDS[name]).toBe('function')
  })

  test('destructive commands declare a permission re-check', () => {
    for (const name of ['purge', 'slowmode', 'lockdown', 'unlock', 'warn', 'warnings', 'timeout']) {
      expect(COMMAND_PERMISSIONS[name]).toBeDefined()
    }
  })
})
