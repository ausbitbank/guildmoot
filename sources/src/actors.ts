/** GitHub App and bot accounts end in `[bot]`; they are usually noise in a feed. */
export function isBotLogin(login: string | undefined): boolean {
  return Boolean(login && /\[bot\]$/i.test(login))
}

/** Bot accounts plus a source-specific ignore list, matched case-insensitively. */
export function isIgnoredActor(login: string | undefined, ignoredActors?: readonly string[]): boolean {
  if (isBotLogin(login)) return true
  if (!login) return false
  const lower = login.toLowerCase()
  return Boolean(ignoredActors?.some((actor) => actor.toLowerCase() === lower))
}

/** Stable repository-scoped key shared by pollers and webhooks. */
export function canonicalObjectKey(
  kind: 'release' | 'issue' | 'pull',
  repo: string | undefined,
  id: number | string | undefined,
): string | undefined {
  if (!repo || id === undefined || id === null || id === '') return undefined
  return `${kind}:${repo.toLowerCase()}:${id}`
}
