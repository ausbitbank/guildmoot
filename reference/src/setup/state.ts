import type { SetupContext } from './context'

export type ManagedKind =
  | 'role'
  | 'category'
  | 'channel'
  | 'menu'
  | 'menu-fingerprint'
  | 'starter'
  | 'automod'
  | 'channel-icon'

function slot(kind: ManagedKind, key: string): string {
  return `${kind}:${key}`
}

export function plannedId(kind: ManagedKind, key: string): string {
  return `planned:${kind}:${key}`
}

export function isPlannedId(id: string | undefined): boolean {
  return Boolean(id?.startsWith('planned:'))
}

/**
 * Reads a managed Discord id. During a dry run, planned entities live in the
 * session map so later reconcilers can reference them without touching Discord
 * or the store.
 */
export function managed(ctx: SetupContext, kind: ManagedKind, key: string): string | undefined {
  if (ctx.dryRun) return ctx.planned.get(slot(kind, key))
  return ctx.store.managed(kind, key)
}

export function remember(ctx: SetupContext, kind: ManagedKind, key: string, id: string): void {
  if (ctx.dryRun) ctx.planned.set(slot(kind, key), id)
  else ctx.store.setManaged(kind, key, id)
}

export function managedIds(ctx: SetupContext, kind: ManagedKind): [string, string][] {
  const result = new Map<string, string>()
  if (!ctx.dryRun) {
    for (const [key, id] of ctx.store.managedIds(kind)) result.set(key, id)
  }
  if (ctx.dryRun) {
    const prefix = `${kind}:`
    for (const [name, id] of ctx.planned) {
      if (name.startsWith(prefix)) result.set(name.slice(prefix.length), id)
    }
  }
  return [...result]
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
