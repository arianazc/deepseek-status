/**
 * Reads `/models` and `/user/balance` for `/deepseek`; the API key is sent only
 * as a Bearer header to the configured DeepSeek origin and is never stored or printed.
 */

import type { EngineInterface } from 'claude-code'

export type DeepSeekModel = Readonly<{
  id: string
  name?: string
  contextWindow?: number
}>

export type DeepSeekBalanceEntry = Readonly<{
  currency: string
  totalBalance: string
  grantedBalance: string
  toppedUpBalance: string
}>

export type DeepSeekBalance = Readonly<{
  isAvailable: boolean
  entries: readonly DeepSeekBalanceEntry[]
}>

export type AccountSnapshot = Readonly<{
  models: readonly DeepSeekModel[] | null
  balance: DeepSeekBalance | null
  modelsError: string | null
  balanceError: string | null
}>

const REQUEST_TIMEOUT_MS = 5_000

type Credentials = Readonly<{ origin: string; token: string }>

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function errorText(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error)
  return text.length > 120 ? `${text.slice(0, 117)}...` : text
}

async function credentials(
  $: EngineInterface,
): Promise<Credentials | null> {
  const base = await $.env.get('ANTHROPIC_BASE_URL')
  if (!base) return null

  let origin: string
  try {
    const url = new URL(base)
    if (url.protocol !== 'https:' || url.hostname !== 'api.deepseek.com') {
      return null
    }
    origin = url.origin
  } catch {
    return null
  }

  const token =
    (await $.env.get('ANTHROPIC_AUTH_TOKEN')) ??
    (await $.env.get('ANTHROPIC_API_KEY'))
  if (!token) return null

  return { origin, token }
}

async function within<T>(
  $: EngineInterface,
  request: Promise<T>,
  timeoutMs: number = REQUEST_TIMEOUT_MS,
): Promise<T> {
  const timeout = $.clock.sleep(timeoutMs).then(() => {
    throw new Error(`请求超时（${timeoutMs / 1000}s）`)
  })
  return Promise.race([request, timeout])
}

async function getJson(
  $: EngineInterface,
  credentials: Credentials,
  path: string,
): Promise<unknown> {
  const response = await $.http.fetch(`${credentials.origin}${path}`, {
    headers: {
      Authorization: `Bearer ${credentials.token}`,
      Accept: 'application/json',
    },
  })

  if (!response.ok) throw new Error(`HTTP ${response.status}`)
  try {
    return JSON.parse(response.text) as unknown
  } catch {
    throw new Error('响应不是有效 JSON')
  }
}

async function fetchModels(
  $: EngineInterface,
  credentials: Credentials,
): Promise<readonly DeepSeekModel[]> {
  const body = await getJson($, credentials, '/models')
  const rows = isRecord(body) && Array.isArray(body.data) ? body.data : []

  return rows.flatMap((row): DeepSeekModel[] => {
    if (!isRecord(row) || typeof row.id !== 'string') return []
    const model: {
      id: string
      name?: string
      contextWindow?: number
    } = { id: row.id }
    if (typeof row.name === 'string') model.name = row.name
    if (
      typeof row.context_window === 'number' &&
      Number.isFinite(row.context_window) &&
      row.context_window > 0
    ) {
      model.contextWindow = row.context_window
    }
    return [model]
  })
}

async function fetchBalance(
  $: EngineInterface,
  credentials: Credentials,
): Promise<DeepSeekBalance> {
  const body = await getJson($, credentials, '/user/balance')
  if (!isRecord(body)) throw new Error('响应不是余额对象')

  const rows = Array.isArray(body.balance_infos) ? body.balance_infos : []
  const entries = rows.flatMap((row): DeepSeekBalanceEntry[] => {
    if (!isRecord(row)) return []
    if (
      typeof row.currency !== 'string' ||
      typeof row.total_balance !== 'string'
    ) {
      return []
    }
    return [{
      currency: row.currency,
      totalBalance: row.total_balance,
      grantedBalance:
        typeof row.granted_balance === 'string' ? row.granted_balance : '0',
      toppedUpBalance:
        typeof row.topped_up_balance === 'string' ? row.topped_up_balance : '0',
    }]
  })

  return {
    isAvailable: body.is_available === true,
    entries,
  }
}

/** Fetches both endpoints concurrently; either failing still returns a usable snapshot. */
export async function loadAccount(
  $: EngineInterface,
): Promise<AccountSnapshot | null> {
  const auth = await credentials($)
  if (!auth) return null

  const [models, balance] = await Promise.allSettled([
    within($, fetchModels($, auth)),
    within($, fetchBalance($, auth)),
  ])

  return {
    models: models.status === 'fulfilled' ? models.value : null,
    balance: balance.status === 'fulfilled' ? balance.value : null,
    modelsError: models.status === 'rejected'
      ? errorText(models.reason)
      : null,
    balanceError: balance.status === 'rejected'
      ? errorText(balance.reason)
      : null,
  }
}
