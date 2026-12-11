import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { PermissionFlagsBits } from 'discord.js'

const root = resolve(import.meta.dir, '..', '..')

// Keep this list in the same order as docs/GETTING-STARTED.md.
const documentedPermissions = [
  'ViewChannel',
  'SendMessages',
  'SendMessagesInThreads',
  'CreatePublicThreads',
  'ManageThreads',
  'EmbedLinks',
  'AttachFiles',
  'ReadMessageHistory',
  'ManageMessages',
  'ManageRoles',
  'ManageChannels',
  'ManageGuild',
  'ModerateMembers',
  'PinMessages',
  'ViewAuditLog',
  'MentionEveryone',
] as const

describe('getting started guide', () => {
  const guide = readFileSync(join(root, 'docs', 'GETTING-STARTED.md'), 'utf8')
  const expected = documentedPermissions.reduce((total, name) => total | PermissionFlagsBits[name], 0n)

  test('documents the exact invite permission integer', () => {
    const url = guide.match(/permissions=(\d+)/)?.[1]
    const block = guide.match(/```text\n(\d+)\n```/)?.[1]
    expect(url).toBe(expected.toString())
    expect(block).toBe(expected.toString())
  })

  test('documents the scopes needed for setup and slash commands', () => {
    expect(guide).toContain('scope=bot%20applications.commands')
    expect(guide).toContain('applications.commands')
  })

  test('explicitly tells the reader not to grant Administrator', () => {
    expect(guide).toContain('Do not grant Administrator')
  })
})
