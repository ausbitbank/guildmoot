import { USER_AGENT } from './http-json'
import type { DeliveryResult, QueuedItem } from './types'

export interface DeliveryOptions {
  baseUrl: string
  token: string
  fetchImpl?: typeof fetch
  timeoutMs?: number
}

export async function deliver(item: QueuedItem, options: DeliveryOptions): Promise<DeliveryResult> {
  const fetchImpl = options.fetchImpl ?? fetch
  const url = new URL('/announce', options.baseUrl)
  const body = {
    title: item.title,
    summary: item.summary,
    url: item.url,
    image: item.image,
    kind: item.kind,
    channelKey: item.channelKey,
    thread: item.thread,
    roleKey: item.roleKey,
    native: item.native,
    source: item.source,
    externalId: item.externalId,
  }

  try {
    const response = await fetchImpl(url, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${options.token}`,
        'content-type': 'application/json',
        'user-agent': USER_AGENT,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(options.timeoutMs ?? 10_000),
    })
    const text = await response.text().catch(() => '')
    if (response.ok) return { ok: true, status: response.status, retry: false }
    const retry = response.status === 408 || response.status === 429 || response.status >= 500
    return {
      ok: false,
      status: response.status,
      retry,
      error: `HTTP ${response.status}: ${text.slice(0, 300)}`,
    }
  } catch (error) {
    return {
      ok: false,
      retry: true,
      error: error instanceof Error ? error.message : String(error),
    }
  }
}
