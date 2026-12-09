import { truncate } from './util/text'

/**
 * The minimum shape needed to identify a managed AutoMod rule. Kept free of
 * discord.js so setup, doctor, and tests can share one matcher.
 */
export interface AutoModRuleRef {
  id: string
  name: string
}

const SEPARATOR = ' · '
const MAX_NAME = 100

type RuleCollection<T> = Iterable<T> | RuleMap<T> | null | undefined

/** Discord collections iterate `[key, value]`; normalise to values first. */
interface RuleMap<T> {
  values(): IterableIterator<T>
}

interface FindInput {
  guildName: string
  name: string
  storedId?: string
}

function toList<T>(rules: RuleCollection<T>): T[] {
  if (!rules) return []
  const values = (rules as { values?: () => IterableIterator<T> }).values
  return typeof values === 'function' ? [...values.call(rules)] : [...(rules as Iterable<T>)]
}

/**
 * Build the Discord rule name: `<Guild> · <Rule>`.
 *
 * A long guild name is shortened before the rule name so the suffix survives
 * Discord's 100-character limit. That keeps the rule identifiable, and lets a
 * later guild rename find it by suffix instead of creating a duplicate.
 */
export function autoModRuleName(guildName: string, ruleName: string): string {
  const suffix = `${SEPARATOR}${ruleName}`
  if (suffix.length >= MAX_NAME) return truncate(ruleName, MAX_NAME)
  return `${truncate(guildName, MAX_NAME - suffix.length)}${suffix}`
}

function matchesName(ruleName: string, candidate: string): boolean {
  return candidate === ruleName || candidate.endsWith(`${SEPARATOR}${ruleName}`)
}

/**
 * Find the rule a preset spec owns. Order: stored rule ID, exact generated
 * name, then `<anything> · <rule name>`.
 *
 * The suffix fallback is what stops a guild rename from creating duplicates:
 * the rule still ends with its managed name, so `/setup` edits it in place and
 * the edit renames it to the current guild prefix.
 */
export function findAutoModRule<T extends AutoModRuleRef>(
  rules: RuleMap<T> | null | undefined,
  input: FindInput,
): T | undefined
export function findAutoModRule<T extends AutoModRuleRef>(
  rules: Iterable<T> | null | undefined,
  input: FindInput,
): T | undefined
export function findAutoModRule<T extends AutoModRuleRef>(
  rules: RuleCollection<T>,
  input: FindInput,
): T | undefined {
  const list = toList(rules)
  if (input.storedId) {
    const stored = list.find((rule) => rule.id === input.storedId)
    if (stored) return stored
  }
  const expected = autoModRuleName(input.guildName, input.name)
  const exact = list.find((rule) => rule.name === expected)
  if (exact) return exact
  return list.find((rule) => matchesName(input.name, rule.name))
}

/**
 * Every rule that looks like the same managed rule: the current name, an old
 * guild prefix, or a hand-created duplicate. More than one result means the
 * guild has drifted and `/setup` should not guess which rule to keep.
 */
export function duplicateAutoModRules<T extends AutoModRuleRef>(
  rules: RuleMap<T> | null | undefined,
  ruleName: string,
): T[]
export function duplicateAutoModRules<T extends AutoModRuleRef>(
  rules: Iterable<T> | null | undefined,
  ruleName: string,
): T[]
export function duplicateAutoModRules<T extends AutoModRuleRef>(
  rules: RuleCollection<T>,
  ruleName: string,
): T[] {
  return toList(rules).filter((rule) => matchesName(ruleName, rule.name))
}
