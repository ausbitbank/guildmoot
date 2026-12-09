import { existsSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import type { CategorySpec, ChannelSpec, Preset, RoleSpec } from './types'

export class PresetError extends Error {
  readonly problems: string[]

  constructor(problems: string[]) {
    super(`Invalid preset:\n- ${problems.join('\n- ')}`)
    this.name = 'PresetError'
    this.problems = problems
  }
}

export interface LoadedPreset {
  path: string
  dir: string
  preset: Preset
  copy: Map<string, string>
  categories: Map<string, CategorySpec>
  roles: Map<string, RoleSpec>
  channels: Map<string, ChannelSpec>
}

function assert(condition: unknown, problems: string[], message: string): asserts condition {
  if (!condition) problems.push(message)
}

export function loadPreset(presetPath: string): LoadedPreset {
  const path = resolve(presetPath)
  if (!existsSync(path)) throw new PresetError([`preset not found: ${path}`])
  let preset: Preset
  try {
    preset = JSON.parse(readFileSync(path, 'utf8')) as Preset
  } catch (error) {
    throw new PresetError([`invalid JSON: ${error instanceof Error ? error.message : String(error)}`])
  }

  const problems: string[] = []
  const dir = dirname(path)
  assert(preset && typeof preset === 'object', problems, 'preset must be an object')
  assert(preset.id && typeof preset.id === 'string', problems, 'id is required')
  assert(preset.name && typeof preset.name === 'string', problems, 'name is required')
  assert(preset.schemaVersion === 1, problems, 'schemaVersion must be 1')
  assert(Array.isArray(preset.categories) && preset.categories.length > 0, problems, 'categories must be a non-empty array')
  assert(Array.isArray(preset.roles) && preset.roles.length > 0, problems, 'roles must be a non-empty array')
  assert(Array.isArray(preset.channels) && preset.channels.length > 0, problems, 'channels must be a non-empty array')
  assert(preset.onboarding && typeof preset.onboarding === 'object', problems, 'onboarding is required')
  assert(preset.automod && typeof preset.automod === 'object', problems, 'automod is required')
  assert(preset.copy && typeof preset.copy === 'object', problems, 'copy is required')
  if (problems.length > 0) throw new PresetError(problems)

  const categories = new Map<string, CategorySpec>()
  const roles = new Map<string, RoleSpec>()
  const channels = new Map<string, ChannelSpec>()

  for (const category of preset.categories) {
    assert(category.key && !categories.has(category.key), problems, `duplicate or missing category key "${category.key}"`)
    categories.set(category.key, category)
  }
  for (const role of preset.roles) {
    assert(role.key && !roles.has(role.key), problems, `duplicate or missing role key "${role.key}"`)
    roles.set(role.key, role)
  }
  for (const channel of preset.channels) {
    assert(channel.key && !channels.has(channel.key), problems, `duplicate or missing channel key "${channel.key}"`)
    channels.set(channel.key, channel)
    assert(categories.has(channel.category), problems, `channel "${channel.key}" references unknown category "${channel.category}"`)
    if (channel.access === 'member') {
      const role = channel.memberRole ? roles.get(channel.memberRole) : undefined
      assert(role?.kind === 'member', problems, `member channel "${channel.key}" needs a member role`)
    }
    for (const starter of channel.starters ?? []) {
      assert(preset.copy[starter] !== undefined, problems, `channel "${channel.key}" references unknown copy "${starter}"`)
    }
  }

  for (const key of ['welcomeChannel', 'rulesChannel', 'roleMenuChannel'] as const) {
    const value = preset.onboarding[key]
    assert(channels.has(value), problems, `onboarding.${key} references unknown channel "${value}"`)
  }
  if (preset.automod.enabled) {
    assert(preset.automod.modlogChannel && channels.has(preset.automod.modlogChannel), problems, 'automod.modlogChannel is required and must exist')
    if (preset.automod.honeypotChannel) {
      assert(channels.has(preset.automod.honeypotChannel), problems, 'automod.honeypotChannel must exist')
    }
  }

  const copy = new Map<string, string>()
  for (const [key, relative] of Object.entries(preset.copy)) {
    const full = resolve(dir, relative)
    if (!full.startsWith(resolve(dir) + '/')) {
      problems.push(`copy.${key} escapes the preset folder`)
      continue
    }
    try {
      if (!statSync(full).isFile()) throw new Error('not a file')
      const content = readFileSync(full, 'utf8')
      if (!content.trim()) throw new Error('empty')
      copy.set(key, content)
    } catch {
      problems.push(`copy.${key} is missing or empty: ${relative}`)
    }
  }

  if (!copy.has('welcome') || !copy.has('rules')) {
    problems.push('copy must include "welcome" and "rules"')
  }
  if (problems.length > 0) throw new PresetError(problems)

  return { path, dir, preset, copy, categories, roles, channels }
}

export function copyFor(loaded: LoadedPreset, key: string): string {
  const content = loaded.copy.get(key)
  if (content === undefined) throw new Error(`Missing copy "${key}"`)
  return content
}

export function channelKeyForCategory(loaded: LoadedPreset, categoryKey: string): ChannelSpec[] {
  return [...loaded.channels.values()].filter((channel) => channel.category === categoryKey)
}

export function starterCopyKeys(loaded: LoadedPreset): string[] {
  return [...new Set([...loaded.channels.values()].flatMap((channel) => channel.starters ?? []))]
}

export function copyPathFor(loaded: LoadedPreset, key: string): string {
  const relative = loaded.preset.copy[key]
  return relative ? join(loaded.dir, relative) : ''
}
