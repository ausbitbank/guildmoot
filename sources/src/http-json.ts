/**
 * One outbound-JSON helper for the sources package. Keeping the user agent and
 * auth header in one place stops the version strings and timeouts drifting
 * between adapters.
 */
export const USER_AGENT = 'guildmoot-sources/0.9'

export async function getJson<T>(
  url: string,
  token: string | undefined,
  fetchImpl: typeof fetch = fetch,
  headers: Record<string, string> = {},
): Promise<T> {
  const response = await fetchImpl(url, {
    headers: {
      accept: 'application/vnd.github+json',
      'user-agent': USER_AGENT,
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
    signal: AbortSignal.timeout(20_000),
  })
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`)
  return (await response.json()) as T
}
