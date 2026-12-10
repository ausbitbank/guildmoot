import { describe, expect, test } from 'bun:test'
import type { ButtonInteraction } from 'discord.js'
import { canApproveSuggestion, type AppContext } from '../src/interactions'

const GUILD_OWNER = '1'.repeat(18)
const PROJECT_OWNER = '2'.repeat(18)
const ADMIN = '3'.repeat(18)

function interaction(userId: string): ButtonInteraction {
  return { guild: { ownerId: GUILD_OWNER }, user: { id: userId } } as unknown as ButtonInteraction
}

function ctx(ownerIds: string[]): Pick<AppContext, 'config'> {
  return { config: { ownerIds } } as unknown as Pick<AppContext, 'config'>
}

describe('suggestion approval permission', () => {
  test('only the configured project owner can approve', () => {
    expect(canApproveSuggestion(interaction(PROJECT_OWNER), ctx([PROJECT_OWNER]))).toBe(true)
    expect(canApproveSuggestion(interaction(ADMIN), ctx([PROJECT_OWNER]))).toBe(false)
    expect(canApproveSuggestion(interaction(GUILD_OWNER), ctx([PROJECT_OWNER]))).toBe(false)
  })

  test('falls back to the guild owner when no owner list is configured', () => {
    expect(canApproveSuggestion(interaction(GUILD_OWNER), ctx([]))).toBe(true)
    expect(canApproveSuggestion(interaction(ADMIN), ctx([]))).toBe(false)
  })
})
