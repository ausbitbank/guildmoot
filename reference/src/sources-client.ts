/**
 * Thin client for the optional `sources/` control API. The bot only proxies
 * staff commands; it never ingests feeds itself (ADR-008). Every call is
 * best-effort and returns a structured result so command handlers can explain
 * what happened without throwing on a stopped bridge.
 */

export interface SourcesClientOptions {
  baseUrl: string
  token?: string
  fetchImpl?: typeof fetch
  timeoutMs?: number
}

export interface SourcesHealth {
  ok: boolean
  sources?: number
  digests?: number
  queue?: { pending: number; sent: number; dead: number }
  lastPollAt?: string
  lastDeliveryAt?: string
  error?: string
}

export interface SourcesResult {
  ok: boolean
  status?: number
  body?: unknown
  error?: string
}

export class SourcesClient {
  constructor(private readonly options: SourcesClientOptions) {}

  private async request(path: string, method: 'GET' | 'POST', body?: unknown): Promise<SourcesResult> {
    const fetchImpl = this.options.fetchImpl ?? fetch
    const url = new URL(path, this.options.baseUrl)
    try {
      const response = await fetchImpl(url, {
        method,
        headers: {
          'user-agent': 'guildmoot-reference/0.9',
          ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
          ...(this.options.token ? { authorization: `Bearer ${this.options.token}` } : {}),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(this.options.timeoutMs ?? 15_000),
      })
      const text = await response.text().catch(() => '')
      let parsed: unknown = text
      try {
        parsed = text ? JSON.parse(text) : undefined
      } catch {
        // keep the raw text
      }
      if (!response.ok) {
        const message =
          parsed && typeof parsed === 'object' && 'error' in parsed
            ? String((parsed as { error: unknown }).error)
            : `HTTP ${response.status}`
        return { ok: false, status: response.status, body: parsed, error: message }
      }
      return { ok: true, status: response.status, body: parsed }
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) }
    }
  }

  health(): Promise<SourcesResult> {
    return this.request('/health', 'GET')
  }

  sync(input: { source?: string; backfill?: boolean } = {}): Promise<SourcesResult> {
    return this.request('/sync', 'POST', input)
  }

  flush(input: { limit?: number } = {}): Promise<SourcesResult> {
    return this.request('/queue/flush', 'POST', input)
  }

  digest(input: { id?: string; preview?: boolean; days?: number } = {}): Promise<SourcesResult> {
    return this.request('/digest', 'POST', input)
  }

  issue(input: {
    repo: string
    title: string
    body: string
    labels?: string[]
    externalId?: string
  }): Promise<SourcesResult> {
    return this.request('/issue', 'POST', input)
  }

  deploy(input: {
    status?: string
    repo?: string
    commit?: string
    previous?: string
    message?: string
  }): Promise<SourcesResult> {
    return this.request('/deploy', 'POST', input)
  }
}

export function parseSourcesHealth(body: unknown): SourcesHealth {
  if (!body || typeof body !== 'object') return { ok: false, error: 'invalid health response' }
  const data = body as Record<string, unknown>
  return {
    ok: data.ok === true,
    sources: typeof data.sources === 'number' ? data.sources : undefined,
    digests: typeof data.digests === 'number' ? data.digests : undefined,
    queue:
      data.queue && typeof data.queue === 'object'
        ? {
            pending: Number((data.queue as Record<string, unknown>).pending ?? 0),
            sent: Number((data.queue as Record<string, unknown>).sent ?? 0),
            dead: Number((data.queue as Record<string, unknown>).dead ?? 0),
          }
        : undefined,
    lastPollAt: typeof data.lastPollAt === 'string' ? data.lastPollAt : undefined,
    lastDeliveryAt: typeof data.lastDeliveryAt === 'string' ? data.lastDeliveryAt : undefined,
  }
}
