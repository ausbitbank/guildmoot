import { existsSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import type {
  CategorySpec,
  ChannelSpec,
  Preset,
  ReferenceDataset,
  ReferenceEntry,
  RoleSpec,
} from './types'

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
  reference?: ReferenceDataset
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

  const reference = preset.reference ? loadReference(dir, preset.reference, problems) : undefined

  if (problems.length > 0) throw new PresetError(problems)

  return { path, dir, preset, copy, categories, roles, channels, reference }
}

function nonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

function isHttpUrl(value: unknown): boolean {
  if (typeof value !== 'string') return false
  try {
    const parsed = new URL(value)
    return parsed.protocol === 'https:' || parsed.protocol === 'http:'
  } catch {
    return false
  }
}

/**
 * Loads a preset-provided reference dataset (`reference.json`) used by
 * `/lookup`. Entries are static content: validated once at startup, never
 * fetched at runtime.
 */
export function loadReference(dir: string, relative: string, problems: string[]): ReferenceDataset | undefined {
  const full = resolve(dir, relative)
  if (!full.startsWith(resolve(dir) + '/')) {
    problems.push(`reference escapes the preset folder: ${relative}`)
    return undefined
  }
  if (!existsSync(full) || !statSync(full).isFile()) {
    problems.push(`reference file is missing: ${relative}`)
    return undefined
  }
  let dataset: ReferenceDataset
  try {
    dataset = JSON.parse(readFileSync(full, 'utf8')) as ReferenceDataset
  } catch (error) {
    problems.push(`reference is not valid JSON: ${error instanceof Error ? error.message : String(error)}`)
    return undefined
  }
  if (!dataset || typeof dataset !== 'object') {
    problems.push('reference must be an object')
    return undefined
  }
  if (!nonEmptyString(dataset.name)) problems.push('reference.name is required')
  if (dataset.homeUrl !== undefined && !isHttpUrl(dataset.homeUrl)) {
    problems.push('reference.homeUrl must be an absolute http(s) URL')
  }
  if (!Array.isArray(dataset.entries) || dataset.entries.length === 0) {
    problems.push('reference.entries must be a non-empty array')
    return undefined
  }

  const ids = new Set<string>()
  for (const entry of dataset.entries as ReferenceEntry[]) {
    if (!nonEmptyString(entry?.id)) {
      problems.push('reference entry is missing an id')
      continue
    }
    if (ids.has(entry.id)) problems.push(`reference has a duplicate id "${entry.id}"`)
    ids.add(entry.id)
    if (!nonEmptyString(entry.title)) problems.push(`reference entry "${entry.id}" is missing a title`)
    if (!nonEmptyString(entry.category)) problems.push(`reference entry "${entry.id}" is missing a category`)
    if (entry.summary !== undefined && typeof entry.summary !== 'string') {
      problems.push(`reference entry "${entry.id}" summary must be a string`)
    }
    if (entry.url !== undefined && !isHttpUrl(entry.url)) {
      problems.push(`reference entry "${entry.id}" url must be an absolute http(s) URL`)
    }
    if (entry.image !== undefined && !isHttpUrl(entry.image)) {
      problems.push(`reference entry "${entry.id}" image must be an absolute http(s) URL`)
    }
    if (entry.aliases !== undefined) {
      if (!Array.isArray(entry.aliases) || entry.aliases.some((alias) => !nonEmptyString(alias))) {
        problems.push(`reference entry "${entry.id}" aliases must be non-empty strings`)
      }
    }
    if (entry.facts !== undefined) {
      if (!Array.isArray(entry.facts)) {
        problems.push(`reference entry "${entry.id}" facts must be an array`)
      } else {
        entry.facts.forEach((fact, index) => {
          if (!nonEmptyString(fact?.label) || !nonEmptyString(fact?.value)) {
            problems.push(`reference entry "${entry.id}" fact ${index + 1} needs a label and a value`)
          }
        })
      }
    }
  }

  return dataset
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
