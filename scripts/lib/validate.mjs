import { readFileSync } from 'node:fs'
import { checkSchemaFindings } from './schema-check.mjs'
import { findPresetPlaceholders } from './placeholders.mjs'

const PRESET_SCHEMA = JSON.parse(readFileSync(new URL('../../schema/preset.schema.json', import.meta.url), 'utf8'))

const RISKS = new Set(['low', 'medium', 'high'])
const ROLE_KINDS = new Set(['staff', 'ping', 'interest', 'member', 'bot'])
const CHANNEL_TYPES = new Set(['text', 'announcement', 'forum', 'voice'])
const ACCESS_LEVELS = new Set(['read-only', 'open', 'staff', 'member'])
const TRIGGERS = new Set(['spam', 'mention-spam', 'keyword-preset', 'keyword', 'member-profile'])
const ACTIONS = new Set(['block', 'timeout', 'alert', 'block-member-interaction'])
const PRESETS = new Set(['profanity', 'sexual-content', 'slurs'])
const VERIFICATION = new Set(['none', 'low', 'medium', 'high', 'highest'])
const EXPLICIT_FILTER = new Set(['disabled', 'members_without_roles', 'all_members'])
const AUDIENCES = new Set(['everyone', 'thread-owner', 'staff'])

const KEY = /^[a-z][a-z0-9-]{0,39}$/
// Discord accepts a leading emoji in a channel name and renders it in the
// list, so "🎵-music" is valid: the slug stays lowercase after the prefix.
const CHANNEL_NAME = /^(?:[^\x00-\x7F]+-)?[a-z0-9][a-z0-9-]{0,99}$/
const COLOR = /^#[0-9a-fA-F]{6}$/

const PERMISSIONS = new Set([
  'ViewChannel',
  'SendMessages',
  'SendMessagesInThreads',
  'CreatePublicThreads',
  'CreatePrivateThreads',
  'ManageMessages',
  'ManageThreads',
  'ManageChannels',
  'ManageRoles',
  'ManageGuild',
  'ManageWebhooks',
  'ReadMessageHistory',
  'AddReactions',
  'EmbedLinks',
  'AttachFiles',
  'MentionEveryone',
  'UseExternalEmojis',
  'PinMessages',
  'ModerateMembers',
  'KickMembers',
  'BanMembers',
  'ViewAuditLog',
  'Connect',
  'Speak',
  'Stream',
  'UseVAD',
  'PrioritySpeaker',
  'MoveMembers',
  'MuteMembers',
  'DeafenMembers',
])

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const isString = (value) => typeof value === 'string'
const isInt = (value) => Number.isInteger(value)

function validateRegex(pattern) {
  const problems = []
  if (/(\(\?<?[=!])/.test(pattern)) {
    problems.push('lookahead/lookbehind is not supported by Discord (Rust regex)')
  }
  if (/\\[1-9]/.test(pattern)) {
    problems.push('backreferences are not supported by Discord (Rust regex)')
  }
  // Discord uses Rust regex, which supports inline (?i). JavaScript does not,
  // so translate the common case before syntax-checking.
  let flags = ''
  const source = pattern.replace(/\(\?i\)/g, () => {
    flags = 'i'
    return ''
  })
  try {
    new RegExp(source, flags)
  } catch (error) {
    problems.push(`invalid regular expression: ${error instanceof Error ? error.message : String(error)}`)
  }
  return problems
}

/**
 * Validate a parsed preset. File references are checked only when `readCopy`
 * is provided, which keeps the function usable in tests and other tools.
 *
 * @returns {{ errors: string[], warnings: string[] }}
 */
export function validatePreset(preset, options = {}) {
  const errors = []
  const warnings = []
  const readCopy = options.readCopy

  const err = (path, message) => errors.push(`${path}: ${message}`)
  const warn = (path, message) => warnings.push(`${path}: ${message}`)

  if (!isObject(preset)) {
    return { errors: ['preset: must be a JSON object'], warnings }
  }

  const strict = options.strict === true
  for (const finding of checkSchemaFindings(preset, PRESET_SCHEMA)) {
    if (finding.keyword === 'additionalProperties') {
      if (strict) errors.push(finding.message)
      else warnings.push(finding.message)
    } else {
      errors.push(finding.message)
    }
  }

  for (const field of [
    'schemaVersion',
    'id',
    'name',
    'description',
    'risk',
    'categories',
    'roles',
    'channels',
    'onboarding',
    'automod',
    'copy',
  ]) {
    if (preset[field] === undefined) err('preset', `missing required field "${field}"`)
  }

  if (preset.schemaVersion !== 1) err('schemaVersion', 'must be 1')
  if (isString(preset.id) && !KEY.test(preset.id)) err('id', 'must be lowercase kebab-case')
  if (isString(preset.name) && (preset.name.length < 3 || preset.name.length > 80)) {
    err('name', 'must be 3-80 characters')
  }
  if (isString(preset.description) && (preset.description.length < 20 || preset.description.length > 400)) {
    err('description', 'must be 20-400 characters')
  }
  if (!RISKS.has(preset.risk)) err('risk', 'must be low, medium, or high')

  const categoryKeys = new Map()
  const roleKeys = new Map()
  const channelKeys = new Map()
  const channelNames = new Map()
  const copyKeys = new Set()

  // Categories -------------------------------------------------------------
  if (!Array.isArray(preset.categories) || preset.categories.length === 0) {
    err('categories', 'must be a non-empty array')
  } else {
    preset.categories.forEach((category, index) => {
      const path = `categories[${index}]`
      if (!isObject(category)) return err(path, 'must be an object')
      if (!isString(category.key) || !KEY.test(category.key)) err(`${path}.key`, 'must be lowercase kebab-case')
      else if (categoryKeys.has(category.key)) err(`${path}.key`, `duplicate category key "${category.key}"`)
      else categoryKeys.set(category.key, category)
      if (!isString(category.name) || category.name.length < 2) err(`${path}.name`, 'must be at least 2 characters')
      if (!isString(category.purpose) || category.purpose.length < 5)
        err(`${path}.purpose`, 'must be at least 5 characters')
      if (category.staffOnly !== undefined && typeof category.staffOnly !== 'boolean') {
        err(`${path}.staffOnly`, 'must be a boolean')
      }
    })
  }

  // Roles ------------------------------------------------------------------
  if (!Array.isArray(preset.roles) || preset.roles.length === 0) {
    err('roles', 'must be a non-empty array')
  } else {
    for (const [index, role] of preset.roles.entries()) {
      const path = `roles[${index}]`
      if (!isObject(role)) {
        err(path, 'must be an object')
        continue
      }
      if (!isString(role.key) || !KEY.test(role.key)) err(`${path}.key`, 'must be lowercase kebab-case')
      else if (roleKeys.has(role.key)) err(`${path}.key`, `duplicate role key "${role.key}"`)
      else roleKeys.set(role.key, role)

      if (!isString(role.name) || role.name.length < 1) err(`${path}.name`, 'is required')
      if (!ROLE_KINDS.has(role.kind)) err(`${path}.kind`, 'must be staff, ping, interest, member, or bot')
      if (!isString(role.color) || !COLOR.test(role.color)) err(`${path}.color`, 'must be a #rrggbb color')

      if (Array.isArray(role.permissions)) {
        const seen = new Set()
        for (const permission of role.permissions) {
          if (!PERMISSIONS.has(permission)) err(`${path}.permissions`, `unknown permission "${permission}"`)
          if (seen.has(permission)) err(`${path}.permissions`, `duplicate permission "${permission}"`)
          seen.add(permission)
        }
      } else if (role.permissions !== undefined) {
        err(`${path}.permissions`, 'must be an array')
      }

      if (role.kind === 'staff' && role.staff !== true) warn(`${path}.staff`, 'staff roles should set staff: true')
      if (role.kind === 'ping' && role.mentionable !== true)
        warn(`${path}.mentionable`, 'ping roles should be mentionable')
      if (role.kind === 'interest' && role.mentionable === true)
        warn(`${path}.mentionable`, 'interest roles should not be mentionable')
      if (role.kind !== 'staff' && role.updatePermissions === true) {
        warn(`${path}.updatePermissions`, 'only staff roles should have updatePermissions')
      }

      if (role.selfServe !== undefined) {
        if (!isObject(role.selfServe)) {
          err(`${path}.selfServe`, 'must be an object')
        } else {
          if (!['ping', 'interest'].includes(role.selfServe.menu)) {
            err(`${path}.selfServe.menu`, 'must be ping or interest')
          } else if (role.selfServe.menu !== role.kind) {
            err(`${path}.selfServe.menu`, `menu "${role.selfServe.menu}" does not match role kind "${role.kind}"`)
          }
          if (!isString(role.selfServe.emoji) || role.selfServe.emoji.length === 0) {
            err(`${path}.selfServe.emoji`, 'is required')
          }
        }
      }
    }

    if (preset.automod?.enabled && !preset.roles.some((role) => role.kind === 'staff')) {
      err('roles', 'an enabled AutoMod policy needs at least one staff role for the mod-log')
    }
    if (
      Array.isArray(preset.channels) &&
      preset.channels.some((channel) => channel?.access === 'staff') &&
      !preset.roles.some((role) => role.kind === 'staff')
    ) {
      err('roles', 'staff channels need at least one staff role')
    }
  }

  // Channels ---------------------------------------------------------------
  if (!Array.isArray(preset.channels) || preset.channels.length === 0) {
    err('channels', 'must be a non-empty array')
  } else {
    for (const [index, channel] of preset.channels.entries()) {
      const path = `channels[${index}]`
      if (!isObject(channel)) {
        err(path, 'must be an object')
        continue
      }
      if (!isString(channel.key) || !KEY.test(channel.key)) err(`${path}.key`, 'must be lowercase kebab-case')
      else if (channelKeys.has(channel.key)) err(`${path}.key`, `duplicate channel key "${channel.key}"`)
      else channelKeys.set(channel.key, channel)

      if (!isString(channel.name) || channel.name.length > 100 || !CHANNEL_NAME.test(channel.name)) {
        err(`${path}.name`, 'must be lowercase and hyphenated, with an optional emoji prefix')
      } else if (channelNames.has(channel.name)) {
        warn(`${path}.name`, `duplicate channel name "${channel.name}" (allowed in Discord, confusing in practice)`)
      } else {
        channelNames.set(channel.name, channel)
      }

      if (!CHANNEL_TYPES.has(channel.type)) err(`${path}.type`, 'must be text, announcement, forum, or voice')
      if (!ACCESS_LEVELS.has(channel.access)) err(`${path}.access`, 'must be read-only, open, staff, or member')
      if (!isString(channel.category) || !categoryKeys.has(channel.category)) {
        err(`${path}.category`, `unknown category "${channel.category}"`)
      }
      if (!isString(channel.topic)) err(`${path}.topic`, 'is required')

      if (channel.access === 'member') {
        if (!isString(channel.memberRole) || !roleKeys.has(channel.memberRole)) {
          err(`${path}.memberRole`, 'member channels require a known member role')
        } else if (roleKeys.get(channel.memberRole)?.kind !== 'member') {
          err(`${path}.memberRole`, 'must reference a role with kind "member"')
        }
      } else if (channel.memberRole) {
        warn(`${path}.memberRole`, 'memberRole is only meaningful for access: member')
      }

      if (channel.threadOnly !== undefined) err(`${path}.threadOnly`, 'unknown field')
      if (channel.icon !== undefined) {
        if (!isString(channel.icon) || channel.icon.trim().length === 0) {
          err(`${path}.icon`, 'must be a non-empty emoji or custom emoji as name:id')
        } else if (/\s/.test(channel.icon.trim()) || channel.icon.length > 64) {
          err(`${path}.icon`, 'must be one emoji or name:id, at most 64 characters')
        }
      }
      if (channel.forumTags !== undefined) {
        if (!Array.isArray(channel.forumTags)) err(`${path}.forumTags`, 'must be an array')
        if (channel.type !== 'forum') warn(`${path}.forumTags`, 'forum tags only apply to forum channels')
      }
      if (channel.type === 'forum' && (!Array.isArray(channel.forumTags) || channel.forumTags.length === 0)) {
        warn(`${path}.forumTags`, 'forum channels are easier to use with at least one tag')
      }
      if (channel.slowmodeSeconds !== undefined) {
        if (!isInt(channel.slowmodeSeconds) || channel.slowmodeSeconds < 0 || channel.slowmodeSeconds > 21600) {
          err(`${path}.slowmodeSeconds`, 'must be an integer between 0 and 21600')
        }
      }

      if (channel.starters !== undefined) {
        if (!Array.isArray(channel.starters)) {
          err(`${path}.starters`, 'must be an array')
        } else {
          for (const starter of channel.starters) {
            if (!isString(starter)) err(`${path}.starters`, 'starter keys must be strings')
            else if (!copyKeys.has(starter) && Array.isArray(preset.copy)) {
              err(`${path}.starters`, `unknown copy key "${starter}"`)
            }
          }
        }
      }

      if (
        (channel.type === 'forum' || channel.type === 'announcement') &&
        preset.server?.communityRecommended === false
      ) {
        warn(`${path}.type`, `${channel.type} channels require Community; this preset recommends leaving it off`)
      }
    }
  }

  // Copy is parsed before starters are checked below.
  if (!isObject(preset.copy) || Object.keys(preset.copy).length === 0) {
    err('copy', 'must be a non-empty object')
  } else {
    for (const [key, relative] of Object.entries(preset.copy)) {
      if (!KEY.test(key)) err(`copy.${key}`, 'copy keys must be lowercase kebab-case')
      copyKeys.add(key)
      if (!isString(relative) || !/^copy\/[a-z0-9-]+\.md$/.test(relative)) {
        err(`copy.${key}`, 'must be a path like copy/welcome.md')
        continue
      }
      if (readCopy) {
        const content = readCopy(relative)
        if (content === null || content === undefined) err(`copy.${key}`, `file not found: ${relative}`)
        else if (content.trim().length === 0) err(`copy.${key}`, `file is empty: ${relative}`)
      }
    }
    for (const required of ['welcome', 'rules']) {
      if (!copyKeys.has(required)) err('copy', `missing required copy key "${required}"`)
    }

    // Copy often points at channels. Catch stale names after a rename.
    if (readCopy) {
      for (const [key, relative] of Object.entries(preset.copy)) {
        if (!isString(relative)) continue
        const content = readCopy(relative)
        if (typeof content !== 'string') continue
        // Ignore URL fragments: https://example.com/page#readme is not a channel.
        for (const match of content.matchAll(/(^|[^<\w/])#((?:[^\x00-\x7F]+-)?[a-z0-9][a-z0-9-]*)/g)) {
          if (!channelNames.has(match[2])) {
            warn(`copy.${key}`, `references unknown channel "#${match[2]}" (check for a stale name)`)
          }
        }
      }
    }
  }

  if (preset.notes !== undefined) {
    if (!Array.isArray(preset.notes)) err('notes', 'must be an array')
    else {
      if (preset.notes.length > 10) err('notes', 'must have at most 10 items')
      const seenNotes = new Set()
      for (const [index, note] of preset.notes.entries()) {
        if (!isString(note)) {
          err(`notes[${index}]`, 'must be a string')
          continue
        }
        if (note.length > 500) err(`notes[${index}]`, 'must be at most 500 characters')
        if (seenNotes.has(note)) err(`notes[${index}]`, 'duplicate note')
        seenNotes.add(note)
      }
    }
  }

  // Local presets must replace every known placeholder before going live.
  // Shipped presets intentionally document the placeholders and are exempt.
  if (isString(preset.id) && preset.id.startsWith('local-')) {
    for (const entry of findPresetPlaceholders(preset, readCopy)) {
      const message = `${entry.path}: unresolved placeholder ${entry.placeholder}`
      if (strict) errors.push(message)
      else warnings.push(message)
    }
  }

  // Re-check starters now that copy keys are known.
  if (Array.isArray(preset.channels)) {
    for (const [index, channel] of preset.channels.entries()) {
      if (!Array.isArray(channel?.starters)) continue
      for (const starter of channel.starters) {
        if (isString(starter) && !copyKeys.has(starter)) {
          err(`channels[${index}].starters`, `unknown copy key "${starter}"`)
        }
      }
    }
  }

  // Server settings --------------------------------------------------------
  if (preset.server !== undefined) {
    if (!isObject(preset.server)) err('server', 'must be an object')
    else {
      if (!VERIFICATION.has(preset.server.verificationLevel)) {
        err('server.verificationLevel', 'must be none, low, medium, high, or highest')
      }
      if (!EXPLICIT_FILTER.has(preset.server.explicitContentFilter)) {
        err('server.explicitContentFilter', 'must be disabled, members_without_roles, or all_members')
      }
    }
  }

  // Onboarding -------------------------------------------------------------
  if (!isObject(preset.onboarding)) {
    err('onboarding', 'must be an object')
  } else {
    for (const field of ['welcomeChannel', 'rulesChannel', 'roleMenuChannel']) {
      const value = preset.onboarding[field]
      if (!isString(value) || !channelKeys.has(value)) err(`onboarding.${field}`, `unknown channel "${value}"`)
    }
    const welcome = channelKeys.get(preset.onboarding.welcomeChannel)
    const rules = channelKeys.get(preset.onboarding.rulesChannel)
    const menu = channelKeys.get(preset.onboarding.roleMenuChannel)
    if (welcome && welcome.access !== 'read-only')
      warn('onboarding.welcomeChannel', 'welcome channel should be read-only')
    if (rules && rules.access !== 'read-only') warn('onboarding.rulesChannel', 'rules channel should be read-only')
    if (menu && menu.access !== 'read-only') warn('onboarding.roleMenuChannel', 'role menu channel should be read-only')
    if (preset.onboarding.pingMenu && !preset.roles?.some((role) => role.selfServe?.menu === 'ping')) {
      err('onboarding.pingMenu', 'enabled but no role has a ping self-serve menu')
    }
    if (preset.onboarding.interestMenu && !preset.roles?.some((role) => role.selfServe?.menu === 'interest')) {
      err('onboarding.interestMenu', 'enabled but no role has an interest self-serve menu')
    }
    if (preset.onboarding.rulesScreening && preset.server?.communityRecommended === false) {
      warn('onboarding.rulesScreening', 'rules screening requires a Community server')
    }
    if (preset.onboarding.welcomeDm) {
      warn('onboarding.welcomeDm', 'welcome DMs require the privileged Server Members intent')
    }
    if (preset.onboarding.welcomeMessage !== undefined && typeof preset.onboarding.welcomeMessage !== 'boolean') {
      err('onboarding.welcomeMessage', 'must be a boolean')
    }
    if (preset.onboarding.welcomeMessage) {
      warn('onboarding.welcomeMessage', 'public welcome messages require the privileged Server Members intent')
    }

    if (preset.onboarding.welcomeScreen !== undefined) {
      const screen = preset.onboarding.welcomeScreen
      if (!isObject(screen)) {
        err('onboarding.welcomeScreen', 'must be an object')
      } else {
        if (!isString(screen.description) || screen.description.length < 1 || screen.description.length > 140) {
          err('onboarding.welcomeScreen.description', 'must be 1-140 characters')
        }
        if (!Array.isArray(screen.channels) || screen.channels.length < 1 || screen.channels.length > 5) {
          err('onboarding.welcomeScreen.channels', 'must contain 1-5 channels')
        } else {
          for (const [index, entry] of screen.channels.entries()) {
            if (!isObject(entry)) {
              err(`onboarding.welcomeScreen.channels[${index}]`, 'must be an object')
              continue
            }
            if (!isString(entry.channel) || !channelKeys.has(entry.channel)) {
              err(`onboarding.welcomeScreen.channels[${index}].channel`, `unknown channel "${entry.channel}"`)
            }
            if (!isString(entry.description) || entry.description.length < 1 || entry.description.length > 50) {
              err(`onboarding.welcomeScreen.channels[${index}].description`, 'must be 1-50 characters')
            }
            if (entry.emoji !== undefined && !isString(entry.emoji)) {
              err(`onboarding.welcomeScreen.channels[${index}].emoji`, 'must be a string')
            }
          }
        }
      }
    }

    if (preset.onboarding.nativeOnboarding !== undefined) {
      const native = preset.onboarding.nativeOnboarding
      if (!isObject(native)) {
        err('onboarding.nativeOnboarding', 'must be an object')
      } else {
        if (typeof native.enabled !== 'boolean') err('onboarding.nativeOnboarding.enabled', 'must be a boolean')
        if (!isString(native.promptTitle) || native.promptTitle.length < 1 || native.promptTitle.length > 100) {
          err('onboarding.nativeOnboarding.promptTitle', 'must be 1-100 characters')
        }
        if (!Array.isArray(native.options) || native.options.length < 1 || native.options.length > 10) {
          err('onboarding.nativeOnboarding.options', 'must contain 1-10 options')
        } else {
          for (const [index, option] of native.options.entries()) {
            if (!isObject(option)) {
              err(`onboarding.nativeOnboarding.options[${index}]`, 'must be an object')
              continue
            }
            if (!isString(option.title) || option.title.length < 1 || option.title.length > 50) {
              err(`onboarding.nativeOnboarding.options[${index}].title`, 'must be 1-50 characters')
            }
            if (option.description !== undefined && !isString(option.description)) {
              err(`onboarding.nativeOnboarding.options[${index}].description`, 'must be a string')
            }
            if (option.emoji !== undefined && !isString(option.emoji)) {
              err(`onboarding.nativeOnboarding.options[${index}].emoji`, 'must be a string')
            }
            for (const field of ['roles', 'channels']) {
              if (option[field] === undefined) continue
              if (!Array.isArray(option[field])) {
                err(`onboarding.nativeOnboarding.options[${index}].${field}`, 'must be an array')
                continue
              }
              for (const key of option[field]) {
                if (field === 'roles' && !roleKeys.has(key)) {
                  err(`onboarding.nativeOnboarding.options[${index}].roles`, `unknown role "${key}"`)
                }
                if (field === 'channels' && !channelKeys.has(key)) {
                  err(`onboarding.nativeOnboarding.options[${index}].channels`, `unknown channel "${key}"`)
                }
              }
            }
          }
        }
        if (native.defaultChannels !== undefined) {
          if (!Array.isArray(native.defaultChannels)) {
            err('onboarding.nativeOnboarding.defaultChannels', 'must be an array')
          } else {
            for (const key of native.defaultChannels) {
              if (!channelKeys.has(key)) err('onboarding.nativeOnboarding.defaultChannels', `unknown channel "${key}"`)
            }
            if (native.enabled && native.defaultChannels.length < 7) {
              err(
                'onboarding.nativeOnboarding.defaultChannels',
                'Discord onboarding requires at least 7 default channels',
              )
            }
          }
        } else if (native.enabled) {
          err('onboarding.nativeOnboarding.defaultChannels', 'is required when onboarding is enabled')
        }
        if (native.enabled && preset.server?.communityRecommended === false) {
          warn('onboarding.nativeOnboarding', 'native onboarding requires a Community server')
        }
      }
    }
  }

  // AutoMod ----------------------------------------------------------------
  if (!isObject(preset.automod)) {
    err('automod', 'must be an object')
  } else {
    if (typeof preset.automod.enabled !== 'boolean') err('automod.enabled', 'must be a boolean')
    if (preset.automod.enabled) {
      const modlog = channelKeys.get(preset.automod.modlogChannel)
      if (!isString(preset.automod.modlogChannel) || !modlog) {
        err('automod.modlogChannel', 'an enabled policy needs a mod-log channel')
      } else if (modlog.access !== 'staff') {
        err('automod.modlogChannel', 'mod-log must use staff access')
      }
    }
    if (preset.automod.honeypotChannel !== undefined) {
      const honeypot = channelKeys.get(preset.automod.honeypotChannel)
      if (!honeypot) {
        err('automod.honeypotChannel', `unknown channel "${preset.automod.honeypotChannel}"`)
      } else if (honeypot.access !== 'open') {
        warn('automod.honeypotChannel', 'the honeypot should be open so bots can post in it')
      }
    }
    if (!Array.isArray(preset.automod.rules)) {
      err('automod.rules', 'must be an array')
    } else if (preset.automod.enabled && preset.automod.rules.length === 0) {
      warn('automod.rules', 'AutoMod is enabled but no rules are defined')
    } else {
      const ruleKeys = new Set()
      const ruleNames = new Set()
      for (const [index, rule] of preset.automod.rules.entries()) {
        const path = `automod.rules[${index}]`
        if (!isObject(rule)) {
          err(path, 'must be an object')
          continue
        }
        if (!isString(rule.key) || !KEY.test(rule.key)) err(`${path}.key`, 'must be lowercase kebab-case')
        else if (ruleKeys.has(rule.key)) err(`${path}.key`, `duplicate rule key "${rule.key}"`)
        else ruleKeys.add(rule.key)

        if (!isString(rule.name) || rule.name.length < 3) err(`${path}.name`, 'must be at least 3 characters')
        else if (ruleNames.has(rule.name)) err(`${path}.name`, `duplicate rule name "${rule.name}"`)
        else ruleNames.add(rule.name)
        if (!isString(rule.rationale) || rule.rationale.length < 10) err(`${path}.rationale`, 'must explain the intent')

        if (!TRIGGERS.has(rule.trigger)) err(`${path}.trigger`, 'unknown trigger')
        if (!Array.isArray(rule.actions) || rule.actions.length === 0) {
          err(`${path}.actions`, 'must be a non-empty array')
        } else {
          for (const action of rule.actions) {
            if (!ACTIONS.has(action)) err(`${path}.actions`, `unknown action "${action}"`)
          }
        }
        const actions = new Set(Array.isArray(rule.actions) ? rule.actions : [])

        // Discord API constraints and Guildmoot policy.
        if (rule.trigger === 'spam' && actions.has('timeout')) {
          err(path, 'Discord does not allow the timeout action on the Spam trigger')
        }
        if (rule.trigger === 'spam' && actions.has('block-member-interaction')) {
          err(path, 'block-member-interaction is only valid for the member-profile trigger')
        }
        if (rule.trigger === 'member-profile') {
          if (actions.has('block')) err(path, 'block is not valid for member-profile; use block-member-interaction')
          if (actions.has('timeout')) err(path, 'timeout is not valid for member-profile')
          if (!actions.has('alert') && !actions.has('block-member-interaction')) {
            err(path, 'member-profile rules must alert staff or block member interaction')
          }
        } else if (actions.has('block-member-interaction')) {
          err(path, 'block-member-interaction is only valid for member-profile')
        }

        if (rule.trigger === 'keyword' || rule.trigger === 'keyword-preset') {
          // no-op; checked below
        }
        if (rule.trigger === 'keyword') {
          const hasKeywords = Array.isArray(rule.keywords) && rule.keywords.length > 0
          const hasRegexes = Array.isArray(rule.regexes) && rule.regexes.length > 0
          if (!hasKeywords && !hasRegexes) err(path, 'keyword rules need keywords or regexes')
        }
        if (rule.trigger === 'keyword-preset') {
          if (!Array.isArray(rule.presets) || rule.presets.length === 0) {
            err(path, 'keyword-preset rules need at least one preset')
          } else {
            for (const name of rule.presets) {
              if (!PRESETS.has(name)) err(`${path}.presets`, `unknown preset "${name}"`)
            }
          }
        }
        if (rule.trigger === 'mention-spam' && !isInt(rule.mentionLimit)) {
          err(path, 'mention-spam rules need an integer mentionLimit')
        }
        if (actions.has('timeout') && !isInt(rule.timeoutSeconds)) {
          err(path, 'timeout actions need timeoutSeconds')
        }
        if (isInt(rule.timeoutSeconds) && (rule.timeoutSeconds < 60 || rule.timeoutSeconds > 2419200)) {
          err(`${path}.timeoutSeconds`, 'must be between 60 and 2419200')
        }
        if (actions.has('alert') && !preset.automod.modlogChannel) {
          err(path, 'alert actions need automod.modlogChannel')
        }
        if (actions.has('block') && !isString(rule.customMessage)) {
          warn(path, 'block actions should provide a customMessage')
        }
        if (Array.isArray(rule.regexes)) {
          for (const pattern of rule.regexes) {
            if (!isString(pattern)) {
              err(`${path}.regexes`, 'regexes must be strings')
              continue
            }
            for (const problem of validateRegex(pattern)) err(`${path}.regexes`, `"${pattern}": ${problem}`)
          }
        }
        if (Array.isArray(rule.exemptRoles)) {
          for (const roleKey of rule.exemptRoles) {
            if (!roleKeys.has(roleKey)) err(`${path}.exemptRoles`, `unknown role "${roleKey}"`)
          }
        }
        if (Array.isArray(rule.exemptChannels)) {
          for (const channelKey of rule.exemptChannels) {
            if (!channelKeys.has(channelKey)) {
              err(`${path}.exemptChannels`, `unknown channel "${channelKey}"`)
              continue
            }
            const channel = channelKeys.get(channelKey)
            if (channel.type !== 'text' && channel.type !== 'announcement') {
              warn(
                `${path}.exemptChannels`,
                `"${channelKey}" is a ${channel.type} channel; AutoMod only applies to text`,
              )
            }
          }
        }
        if (rule.key === 'security-vocabulary' && (actions.has('block') || actions.has('timeout'))) {
          err(path, 'security vocabulary must be alert-only; blocking it breaks legitimate safety conversation')
        }
      }

      const memberProfileRules = preset.automod.rules.filter((rule) => rule?.trigger === 'member-profile')
      if (memberProfileRules.length > 1) {
        err('automod.rules', 'Discord allows only one member-profile rule per guild; combine or remove the extra rules')
      }
    }
  }

  // Commands ---------------------------------------------------------------
  if (preset.commands !== undefined) {
    if (!Array.isArray(preset.commands)) err('commands', 'must be an array')
    else {
      const names = new Set()
      for (const [index, command] of preset.commands.entries()) {
        const path = `commands[${index}]`
        if (!isObject(command)) {
          err(path, 'must be an object')
          continue
        }
        if (!isString(command.name) || !/^[a-z][a-z0-9-]{0,31}$/.test(command.name)) {
          err(`${path}.name`, 'must be a lowercase slash-command name')
        } else if (names.has(command.name)) {
          err(`${path}.name`, `duplicate command "${command.name}"`)
        } else {
          names.add(command.name)
        }
        if (!AUDIENCES.has(command.audience)) err(`${path}.audience`, 'must be everyone, thread-owner, or staff')
        if (!isString(command.description) || command.description.length < 5) {
          err(`${path}.description`, 'must be at least 5 characters')
        }
        if (command.permission !== undefined && !PERMISSIONS.has(command.permission)) {
          err(`${path}.permission`, `unknown permission "${command.permission}"`)
        }
        if (command.audience === 'staff' && command.permission === undefined) {
          warn(`${path}.permission`, 'staff commands should declare a permission')
        }
        if (command.audience === 'everyone' && command.permission !== undefined) {
          warn(`${path}.permission`, 'everyone commands should not require a permission')
        }
      }
    }
  }

  // Cadence ----------------------------------------------------------------
  if (preset.cadence !== undefined) {
    if (!Array.isArray(preset.cadence)) err('cadence', 'must be an array')
    else {
      for (const [index, entry] of preset.cadence.entries()) {
        if (!isObject(entry)) err(`cadence[${index}]`, 'must be an object')
        else {
          if (!isString(entry.when) || entry.when.length < 2) err(`cadence[${index}].when`, 'is required')
          if (!isString(entry.action) || entry.action.length < 5) err(`cadence[${index}].action`, 'is required')
        }
      }
    }
  }

  // Integrations -----------------------------------------------------------
  if (preset.integrations !== undefined) {
    if (!isObject(preset.integrations)) {
      err('integrations', 'must be an object')
    } else if (preset.integrations.github !== undefined) {
      const github = preset.integrations.github
      if (!isObject(github)) {
        err('integrations.github', 'must be an object')
      } else {
        if (github.issueRepos !== undefined) {
          if (!Array.isArray(github.issueRepos)) {
            err('integrations.github.issueRepos', 'must be an array')
          } else {
            const seen = new Set()
            for (const [index, repo] of github.issueRepos.entries()) {
              const path = `integrations.github.issueRepos[${index}]`
              if (!isObject(repo)) {
                err(path, 'must be an object')
                continue
              }
              if (!isString(repo.name) || repo.name.length < 1 || repo.name.length > 100) {
                err(`${path}.name`, 'must be 1-100 characters')
              }
              if (!isString(repo.value) || !/^[\w.-]+\/[\w.-]+$/.test(repo.value)) {
                err(`${path}.value`, 'must look like owner/name')
              } else if (seen.has(repo.value)) {
                err(`${path}.value`, `duplicate repository "${repo.value}"`)
              } else {
                seen.add(repo.value)
              }
            }
          }
        }
        if (github.issueLabels !== undefined) {
          if (!Array.isArray(github.issueLabels)) {
            err('integrations.github.issueLabels', 'must be an array')
          } else {
            for (const label of github.issueLabels) {
              if (!isString(label) || label.length < 1 || label.length > 50) {
                err('integrations.github.issueLabels', 'labels must be 1-50 characters')
              }
            }
          }
        }
      }
    }
  }

  return { errors: [...new Set(errors)], warnings: [...new Set(warnings)] }
}

export function schemaCheckPreset(preset) {
  return checkSchemaFindings(preset, PRESET_SCHEMA)
}

export { PRESET_SCHEMA }

export const validatorConstants = {
  RISKS,
  ROLE_KINDS,
  CHANNEL_TYPES,
  ACCESS_LEVELS,
  TRIGGERS,
  ACTIONS,
  PERMISSIONS,
}
