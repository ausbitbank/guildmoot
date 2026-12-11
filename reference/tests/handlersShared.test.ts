import { describe, expect, test } from 'bun:test'
import type { Interaction } from 'discord.js'
import { PermissionFlagsBits } from 'discord.js'
import { absoluteUrl, describeSourcesResult, hasPermission } from '../src/handlers/shared'
import { UserError } from '../src/util/errors'

function interactionWith(permissions: bigint[]): Interaction {
  return { memberPermissions: { has: (bit: bigint) => permissions.includes(bit) } } as unknown as Interaction
}

describe('handler helpers', () => {
  test('absoluteUrl accepts absolute URLs and rejects relative ones as UserError', () => {
    expect(absoluteUrl('https://example.com/post', 'URL')).toBe('https://example.com/post')
    expect(() => absoluteUrl('/post', 'URL')).toThrow(UserError)
  })

  test('hasPermission accepts the bit or Administrator', () => {
    expect(hasPermission(interactionWith([PermissionFlagsBits.ManageGuild]), PermissionFlagsBits.ManageGuild)).toBe(
      true,
    )
    expect(hasPermission(interactionWith([PermissionFlagsBits.Administrator]), PermissionFlagsBits.ManageGuild)).toBe(
      true,
    )
    expect(hasPermission(interactionWith([]), PermissionFlagsBits.ManageGuild)).toBe(false)
  })

  test('describeSourcesResult prefers a summary and falls back to JSON', () => {
    expect(describeSourcesResult({ ok: false, error: 'down' }, 'Sync')).toBe('Sync failed: down')
    expect(describeSourcesResult({ ok: true, body: { summary: 'done' } }, 'Sync')).toBe('Sync: done')
    expect(describeSourcesResult({ ok: true, body: { other: 1 } }, 'Sync')).toContain('{"other":1}')
  })
})
