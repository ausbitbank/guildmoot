/** GitHub App and bot accounts end in `[bot]`; they are usually noise in a feed. */
export function isBotLogin(login: string | undefined): boolean {
  return Boolean(login && /\[bot\]$/i.test(login))
}
