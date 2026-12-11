/**
 * Shared helper for the operator CLIs that drive the running sources service.
 * They never touch the database directly, so a CLI cannot race the poll loop.
 */

export interface AdminClient {
  baseUrl: string
  token: string
}

export function adminClientFromEnv(env: NodeJS.ProcessEnv = process.env): AdminClient {
  const baseUrl = env.SOURCES_URL ?? env.GUILDMOOT_SOURCES_URL ?? 'http://127.0.0.1:8791'
  const token = env.ADMIN_TOKEN
  if (!token) {
    console.error('ADMIN_TOKEN is required to call the sources control API.')
    process.exit(1)
  }
  return { baseUrl, token }
}

export async function adminPost(
  client: AdminClient,
  path: string,
  body: unknown,
  fetchImpl: typeof fetch = fetch,
): Promise<{ ok: boolean; status: number; data: unknown }> {
  try {
    const response = await fetchImpl(new URL(path, client.baseUrl), {
      method: 'POST',
      headers: { authorization: `Bearer ${client.token}`, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
    const text = await response.text().catch(() => '')
    let data: unknown = text
    try {
      data = text ? JSON.parse(text) : undefined
    } catch {
      // keep raw text
    }
    return { ok: response.ok, status: response.status, data }
  } catch (error) {
    return { ok: false, status: 0, data: error instanceof Error ? error.message : String(error) }
  }
}

export function flag(args: string[], name: string): string | undefined {
  const prefix = `--${name}=`
  const match = args.find((value) => value.startsWith(prefix))
  return match ? match.slice(prefix.length) : undefined
}

export function hasFlag(args: string[], name: string): boolean {
  return args.includes(`--${name}`)
}
