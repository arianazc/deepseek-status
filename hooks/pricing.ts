/**
 * DeepSeek rates (CNY per 1M tokens) and Beijing-time peak windows (Mon-Fri 09:00-12:00,
 * 14:00-18:00, excluding mainland holidays; off-peak is half rate). Source: PRICING_SOURCE.
 */

export type PriceFamily = 'flash' | 'pro'

export type ModelRate = Readonly<{
  /** CNY per 1M input tokens served from DeepSeek's context cache. */
  cacheHit: number
  /** CNY per 1M input tokens not served from the cache. */
  cacheMiss: number
  /** CNY per 1M generated tokens, thinking included. */
  output: number
}>

type FamilyRates = Readonly<{ peak: ModelRate; offPeak: ModelRate }>

export const DEEPSEEK_RATES: Readonly<Record<PriceFamily, FamilyRates>> = {
  flash: {
    peak: { cacheHit: 0.04, cacheMiss: 2, output: 8 },
    offPeak: { cacheHit: 0.02, cacheMiss: 1, output: 4 },
  },
  pro: {
    peak: { cacheHit: 0.3, cacheMiss: 9, output: 27 },
    offPeak: { cacheHit: 0.15, cacheMiss: 4.5, output: 13.5 },
  },
}

/** DeepSeek models' listed context window: 1,048,576 tokens. */
export const CONTEXT_WINDOW = 1_048_576

export const PRICING_SOURCE =
  'https://api-docs.deepseek.com/zh-cn/quick_start/pricing'

export const PRICING_CHECKED_AT = '2026-11-02'

/** 2026 mainland China statutory holidays, billed off-peak all day.
 *  Source: https://www.gov.cn/zhengce/zhengceku/202511/content_7047091.htm */
const CN_HOLIDAYS_2026: ReadonlySet<string> = new Set([
  '2026-01-01',
  '2026-01-02',
  '2026-01-03',
  '2026-02-15',
  '2026-02-16',
  '2026-02-17',
  '2026-02-18',
  '2026-02-19',
  '2026-02-20',
  '2026-02-21',
  '2026-02-22',
  '2026-02-23',
  '2026-04-04',
  '2026-04-05',
  '2026-04-06',
  '2026-05-01',
  '2026-05-02',
  '2026-05-03',
  '2026-05-04',
  '2026-05-05',
  '2026-06-19',
  '2026-06-20',
  '2026-06-21',
  '2026-09-25',
  '2026-09-26',
  '2026-09-27',
  '2026-10-01',
  '2026-10-02',
  '2026-10-03',
  '2026-10-04',
  '2026-10-05',
  '2026-10-06',
  '2026-10-07',
])

const BEIJING_OFFSET_MS = 8 * 60 * 60 * 1000

function pad2(value: number): string {
  return String(value).padStart(2, '0')
}

function beijingDateKey(atMs: number): string {
  const date = new Date(atMs + BEIJING_OFFSET_MS)
  return `${date.getUTCFullYear()}-${pad2(date.getUTCMonth() + 1)}-${pad2(date.getUTCDate())}`
}

export function isPeakTime(
  atMs: number,
  holidays: ReadonlySet<string> = CN_HOLIDAYS_2026,
): boolean {
  if (!Number.isFinite(atMs)) return false

  const date = new Date(atMs + BEIJING_OFFSET_MS)
  const weekday = date.getUTCDay()
  if (weekday === 0 || weekday === 6) return false
  if (holidays.has(beijingDateKey(atMs))) return false

  const minute = date.getUTCHours() * 60 + date.getUTCMinutes()
  return (minute >= 9 * 60 && minute < 12 * 60) ||
    (minute >= 14 * 60 && minute < 18 * 60)
}

function normalizedModel(model: string): string {
  return model.trim().toLowerCase().replace(/\s+/g, '')
}

/**
 * Price row per model name: `claude-opus*`, `opus` and `deepseek-v4-pro*` use Pro;
 * all other names use Flash.
 */
export function priceFamily(model: string): PriceFamily {
  const id = normalizedModel(model)
  return id.startsWith('deepseek-v4-pro') ||
      id.startsWith('claude-opus') ||
      id === 'opus'
    ? 'pro'
    : 'flash'
}

export function displayModel(model: string): string {
  const id = normalizedModel(model)
  const suffix = id.includes('[1m]') ? '[1m]' : ''

  if (
    id.startsWith('deepseek-v4-pro') ||
    id.startsWith('claude-opus') ||
    id === 'opus'
  ) {
    return `deepseek-v4-pro${suffix}`
  }

  if (id.startsWith('deepseek') || id.startsWith('claude') || id === '') {
    return `deepseek-flash${suffix}`
  }

  return id
}

export type RatesAt = Readonly<{
  family: PriceFamily
  isPeak: boolean
  rate: ModelRate
}>

export function ratesAt(model: string, atMs: number): RatesAt {
  const family = priceFamily(model)
  const isPeak = isPeakTime(atMs)
  return {
    family,
    isPeak,
    rate: DEEPSEEK_RATES[family][isPeak ? 'peak' : 'offPeak'],
  }
}

/** Usage fields: input_tokens excludes cache reads/writes; cache hits are in cache_read_input_tokens. */
export type UsageTokens = Readonly<{
  input_tokens: number
  cache_read_input_tokens: number
  cache_creation_input_tokens: number
  output_tokens: number
}>

/** The real CNY cost of one API request, at the rates in force when sent. */
export function costCnyFor(
  usage: UsageTokens,
  model: string,
  atMs: number,
): number {
  const { rate } = ratesAt(model, atMs)
  const miss = usage.input_tokens + usage.cache_creation_input_tokens
  return (
    (miss * rate.cacheMiss +
      usage.cache_read_input_tokens * rate.cacheHit +
      usage.output_tokens * rate.output) /
    1_000_000
  )
}

export type LedgerTotals = Readonly<{
  inputTokens: number
  cacheReadTokens: number
  cacheCreationInputTokens: number
  outputTokens: number
  costCny: number
  requests: number
}>

/** Fraction of input tokens served from cache, or null before any input. */
export function inputHitRate(
  inputTokens: number,
  cacheReadTokens: number,
  cacheCreationInputTokens: number,
): number | null {
  const totalInput = inputTokens + cacheReadTokens + cacheCreationInputTokens
  if (!(totalInput > 0)) return null
  return Math.max(0, Math.min(1, cacheReadTokens / totalInput))
}

/** Whole-percent cache hit rate, or null before any input was sent. */
export function cacheHitPercent(ledger: LedgerTotals): number | null {
  const rate = inputHitRate(
    ledger.inputTokens,
    ledger.cacheReadTokens,
    ledger.cacheCreationInputTokens,
  )
  return rate === null ? null : Math.round(rate * 100)
}

/** Whole-percent context-window fill, capped at 100. */
export function contextPercent(
  tokens: number | undefined,
  window: number = CONTEXT_WINDOW,
): number {
  if (
    tokens === undefined ||
    !Number.isFinite(tokens) ||
    tokens <= 0 ||
    !Number.isFinite(window) ||
    window <= 0
  ) {
    return 0
  }
  return Math.max(0, Math.min(100, Math.round((tokens / window) * 100)))
}

export function formatCny(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return '¥0.0000'
  if (value < 1) return `¥${value.toFixed(4)}`
  if (value < 100) return `¥${value.toFixed(2)}`
  return `¥${value.toFixed(1)}`
}

export function formatTokenCount(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return '0'
  if (value >= 1_000_000) {
    const millions = value / 1_000_000
    return `${millions >= 100 ? Math.round(millions) : millions.toFixed(1).replace(/\.0$/, '')}M`
  }
  if (value >= 1_000) {
    const thousands = value / 1_000
    return `${thousands >= 100 ? Math.round(thousands) : thousands.toFixed(1).replace(/\.0$/, '')}k`
  }
  return String(Math.round(value))
}

export type StatusFigures = LedgerTotals & {
  model: string
  contextTokens?: number
  contextWindow?: number
  /** Output speed of the last main response, in tokens per second. */
  tokensPerSecond?: number
}

function wholeCount(value: number | undefined): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
    ? Math.floor(value)
    : 0
}

export function formatCompactions(compactions: number | undefined): string {
  const total = wholeCount(compactions)
  return total > 0 ? `当前已压缩 ${total} 次` : '尚未压缩'
}

export function formatDailyCompactions(compactions: number | undefined): string {
  const total = wholeCount(compactions)
  return total > 0 ? `今天累计压缩 ${total} 次` : '今天尚未压缩'
}

/** Output tokens per second over a measured window; null when unmeasurable. */
export function outputTokensPerSecond(
  outputTokens: number,
  elapsedMs: number,
): number | null {
  if (
    !Number.isFinite(outputTokens) ||
    outputTokens <= 0 ||
    !Number.isFinite(elapsedMs) ||
    elapsedMs <= 0
  ) {
    return null
  }
  const rate = outputTokens / (elapsedMs / 1_000)
  return Number.isFinite(rate) && rate > 0 ? rate : null
}

export function formatSpeed(tokensPerSecond: number | undefined): string {
  if (
    typeof tokensPerSecond !== 'number' ||
    !Number.isFinite(tokensPerSecond) ||
    tokensPerSecond <= 0
  ) {
    return '— tok/s'
  }
  return `${Math.max(1, Math.round(tokensPerSecond))} tok/s`
}

/** Prompt status line: model · context fill · cache hit rate · session cost in CNY · output speed. */
export function formatStatus(figures: StatusFigures): string {
  const cache = figures.requests > 0
    ? cacheHitPercent(figures)
    : null
  const cacheText = cache === null ? '—' : `${cache}%`
  const context = contextPercent(
    figures.contextTokens,
    figures.contextWindow ?? CONTEXT_WINDOW,
  )

  return `${displayModel(figures.model)} · 上下文 ${context}% · 缓存 ${cacheText} · ${formatCny(figures.costCny)} · ${formatSpeed(figures.tokensPerSecond)}`
}

export type AdviceInput = {
  /** The live context the next request would carry. */
  currentTokens: number
  /** The last main request's cache-hit fraction, 0 to 1. */
  hitRate: number
  /** Estimated input-side tokens a fresh window's first request carries. */
  newWindowTokens: number
  /** Estimated context after a compaction (summary plus kept rows). */
  compactedTokens: number
  /** Estimated summary output tokens of the compaction request itself. */
  compactOutputTokens: number
  model: string
  atMs: number
  /** Defaults to one turn; the cost totals below use it. */
  expectedTurns?: number
}

export type AdviceEstimate = {
  hitRate: number
  expectedTurns: number
  continuePerTurnCny: number
  compactCostCny: number
  compactPerTurnCny: number
  newFirstCny: number
  newLaterCny: number
  continueTotalCny: number
  compactTotalCny: number
  newTotalCny: number
  /** A new window's first request is cheaper below this context size. */
  breakEvenContextTokens: number
  /** Turns after which the smaller, warm new window wins; null if never. */
  breakEvenTurns: number | null
  /** Future turns after which compaction pays for its own request; null if never. */
  compactBreakEvenTurns: number | null
  recommendation: 'continue' | 'compact' | 'new'
}

/**
 * Compares continuing against a fresh window or /compact by input tokens (output cancels;
 * a new window's first request is a full cache miss). Turn thresholds are floors, not promises.
 */
export function estimateAdvice(input: AdviceInput): AdviceEstimate {
  const hitRate = Math.max(0, Math.min(1, input.hitRate))
  const { rate } = ratesAt(input.model, input.atMs)
  const blended = hitRate * rate.cacheHit + (1 - hitRate) * rate.cacheMiss
  const current = Math.max(0, input.currentTokens)
  const fresh = Math.max(0, input.newWindowTokens)
  const compacted = Math.max(0, input.compactedTokens)
  const compactOutput = Math.max(0, input.compactOutputTokens)
  const turns = Math.max(1, Math.round(input.expectedTurns ?? 1))

  const continuePerTurnCny = (current * blended) / 1_000_000
  const compactCostCny =
    (current * blended + compactOutput * rate.output) / 1_000_000
  const compactPerTurnCny = (compacted * blended) / 1_000_000
  const newFirstCny = (fresh * rate.cacheMiss) / 1_000_000
  const newLaterCny = (fresh * blended) / 1_000_000
  const continueTotalCny = continuePerTurnCny * turns
  const compactTotalCny = compactCostCny + compactPerTurnCny * turns
  const newTotalCny = newFirstCny + Math.max(0, turns - 1) * newLaterCny

  const breakEvenContextTokens =
    rate.cacheMiss > 0 ? (current * blended) / rate.cacheMiss : 0

  let breakEvenTurns: number | null = null
  if (fresh > 0 && current > fresh && blended > 0) {
    const denominator = blended * (current - fresh)
    const numerator = fresh * (rate.cacheMiss - blended)
    const turnsNeeded = numerator / denominator
    if (Number.isFinite(turnsNeeded)) {
      breakEvenTurns = Math.max(1, turnsNeeded)
    }
  }

  let compactBreakEvenTurns: number | null = null
  if (compacted < current && blended > 0) {
    const savedPerTurnCny = (blended * (current - compacted)) / 1_000_000
    const turnsNeeded = compactCostCny / savedPerTurnCny
    if (Number.isFinite(turnsNeeded)) {
      compactBreakEvenTurns = Math.max(1, turnsNeeded)
    }
  }

  let recommendation: AdviceEstimate['recommendation'] = 'continue'
  let best = continueTotalCny
  if (compactTotalCny < best) {
    recommendation = 'compact'
    best = compactTotalCny
  }
  if (newTotalCny < best) recommendation = 'new'

  return {
    hitRate,
    expectedTurns: turns,
    continuePerTurnCny,
    compactCostCny,
    compactPerTurnCny,
    newFirstCny,
    newLaterCny,
    continueTotalCny,
    compactTotalCny,
    newTotalCny,
    breakEvenContextTokens,
    breakEvenTurns,
    compactBreakEvenTurns,
    recommendation,
  }
}

export function roundsNeeded(breakEvenTurns: number): number {
  return Math.max(1, Math.ceil(breakEvenTurns))
}

export function describeRate(rates: RatesAt): string {
  const window = rates.isPeak ? '高峰' : '空闲'
  return `${window} · 缓存命中 ¥${rates.rate.cacheHit}/M · 未命中 ¥${rates.rate.cacheMiss}/M · 输出 ¥${rates.rate.output}/M`
}
