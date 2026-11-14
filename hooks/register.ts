import { atom, read, update } from 'claude-code'
import type {
  EngineInterface,
  ModelUsage,
  Register,
  SessionUsage,
} from 'claude-code'

import type { DeepSeekLedger, DeepSeekRequest } from '../types'
import {
  type AccountSnapshot,
  type DeepSeekBalance,
  type DeepSeekModel,
  loadAccount,
} from './deepseek-api'
import {
  type AdviceEstimate,
  CONTEXT_WINDOW,
  PRICING_CHECKED_AT,
  PRICING_SOURCE,
  cacheHitPercent,
  contextPercent,
  costCnyFor,
  describeRate,
  displayModel,
  estimateAdvice,
  formatCny,
  formatCompactions,
  formatDailyCompactions,
  formatStatus,
  formatTokenCount,
  inputHitRate,
  outputTokensPerSecond,
  priceFamily,
  ratesAt,
  roundsNeeded,
} from './pricing'

const ledgerAtom = atom(
  { plugin: 'deepseek-status', key: 'ledger' } as const,
  null as DeepSeekLedger | null,
)

const DEFAULT_NEW_WINDOW_TOKENS = 30_000
const NEW_TASK_PROMPT_TOKENS = 5_000
const COMPACT_SUMMARY_TOKENS = 12_000
const COMPACT_OUTPUT_TOKENS = 6_000

/** Fallback model before `$.session.model()` answers. */
let lastModel = 'deepseek-flash'
let compactWindow: number | undefined
let adviceFixedTokens = DEFAULT_NEW_WINDOW_TOKENS - NEW_TASK_PROMPT_TOKENS
/** Directory where the custom statusLine reads status files. */
let statusDir: string | null = null

type PhaseKind = 'thinking' | 'answering' | 'tool' | 'mcp' | 'waiting'

type TurnPhase = {
  kind: PhaseKind
  /** Display category for built-in tools: coding, reading, search, shell, subagent, ... */
  label?: string
  name?: string
  since: number
  /** Time already accumulated for this kind before `since`. */
  baseMs: number
}

type ServerToolRecord = {
  name: string
  ms: number
}

type ToolVisual = {
  kind: 'tool' | 'mcp'
  label?: string
  name: string
}

type ToolStart = {
  at: number
  label: ToolVisual
}

type ActivityCount = {
  display: string
  count: number
}

type ActiveTurn = {
  turnId: string
  startedAt: number
  stepStartedAt: number | null
  thinkingMs: number
  answerMs: number
  toolMs: number
  serverToolMs: number
  serverTools: ServerToolRecord[]
  toolStarts: Map<string, ToolStart>
  activities: Map<string, number>
}

type TimingTotals = {
  thinkingMs: number
  answerMs: number
  toolMs: number
  totalMs: number
}

type LastTurn = TimingTotals & {
  aborted: boolean
  serverTools: ServerToolRecord[]
  activities: ActivityCount[]
}

type SessionTiming = TimingTotals & {
  turns: number
  serverTools: ServerToolRecord[]
}

type StatusSnapshot = {
  sessionId: string
  summary: string
  current: string
  daily: string
  advice: string
}

let lastSkill: string | null = null
let phase: TurnPhase | null = null
let phaseBeforeWaiting: TurnPhase | null = null
let activeTurn: ActiveTurn | null = null
let lastTurn: LastTurn | null = null
let sessionTiming: SessionTiming = emptySessionTiming()
let statusSnapshot: StatusSnapshot | null = null

function emptySessionTiming(): SessionTiming {
  return {
    turns: 0,
    thinkingMs: 0,
    answerMs: 0,
    toolMs: 0,
    totalMs: 0,
    serverTools: [],
  }
}

async function nowMs($: EngineInterface): Promise<number> {
  try {
    return await $.clock.now()
  } catch {
    return Date.now()
  }
}

/** Compact duration: 0s, 18s, 1m42s, 1h05m. */
function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '0s'
  const totalSeconds = Math.round(ms / 1000)
  if (totalSeconds < 60) return `${totalSeconds}s`
  const minutes = Math.floor(totalSeconds / 60)
  const seconds = totalSeconds % 60
  if (minutes < 60) {
    return seconds > 0
      ? `${minutes}m${String(seconds).padStart(2, '0')}s`
      : `${minutes}m`
  }
  const hours = Math.floor(minutes / 60)
  const restMinutes = minutes % 60
  return `${hours}h${String(restMinutes).padStart(2, '0')}m`
}

function formatTimingLine(totals: TimingTotals): string {
  return `thinking ${formatDuration(totals.thinkingMs)} · answer ${formatDuration(totals.answerMs)} · tool ${formatDuration(totals.toolMs)} · total ${formatDuration(totals.totalMs)}`
}

type ActivityCategory = 'tool' | 'skill' | 'mcp' | 'server'

function activityCategory(display: string): ActivityCategory {
  if (display.startsWith('skill ')) return 'skill'
  if (display.startsWith('MCP ')) return 'mcp'
  if (display.startsWith('server ')) return 'server'
  return 'tool'
}

const ACTIVITY_CATEGORY_ORDER: Record<ActivityCategory, number> = {
  tool: 0,
  skill: 1,
  mcp: 2,
  server: 3,
}

/** Groups as tool(...) · skill(...) · MCP(...) · server(...); items sorted by count, then first use. */
function formatActivities(activities: ActivityCount[]): string {
  const groups: Record<
    ActivityCategory,
    { name: string; count: number; index: number }[]
  > = { tool: [], skill: [], mcp: [], server: [] }

  for (const [index, item] of activities.entries()) {
    const category = activityCategory(item.display)
    const prefix =
      category === 'tool'
        ? ''
        : category === 'skill'
        ? 'skill '
        : category === 'mcp'
        ? 'MCP '
        : 'server '
    const name = prefix ? item.display.slice(prefix.length) : item.display
    groups[category].push({ name, count: item.count, index })
  }

  const labels: [ActivityCategory, string][] = [
    ['tool', 'tool'],
    ['skill', 'skill'],
    ['mcp', 'MCP'],
    ['server', 'server'],
  ]

  return labels
    .filter(([category]) => groups[category].length > 0)
    .map(([category, label]) => {
      const items = groups[category]
        .slice()
        .sort((a, b) => b.count - a.count || a.index - b.index)
        .map(item => `${item.name} ×${item.count}`)
        .join(' · ')
      return `${label}(${items})`
    })
    .join(' · ')
}

function recordActivity(display: string): void {
  if (!activeTurn) return
  activeTurn.activities.set(
    display,
    (activeTurn.activities.get(display) ?? 0) + 1,
  )
}

function toolActivity(tool: string, skillName?: string): string {
  if (tool.startsWith('mcp__')) return `MCP ${toolVisual(tool).name}`
  if (tool === 'Skill') return `skill ${skillName || 'Skill'}`
  return tool
}

function toolVisual(tool: string, skillName?: string): ToolVisual {
  if (tool.startsWith('mcp__')) {
    const rest = tool.slice(5)
    const separator = rest.indexOf('__')
    if (separator < 0) return { kind: 'mcp', name: rest }
    const server = rest.slice(0, separator)
    const name = rest.slice(separator + 2)
    return { kind: 'mcp', name: name ? `${server}/${name}` : server }
  }
  switch (tool) {
    case 'Edit':
    case 'Write':
    case 'NotebookEdit':
      return { kind: 'tool', label: 'coding', name: tool }
    case 'Read':
      return { kind: 'tool', label: 'reading', name: tool }
    case 'Grep':
    case 'Glob':
      return { kind: 'tool', label: 'search', name: tool }
    case 'WebSearch':
      return { kind: 'tool', label: 'web search', name: tool }
    case 'WebFetch':
      return { kind: 'tool', label: 'web fetch', name: tool }
    case 'Bash':
    case 'BashOutput':
      return { kind: 'tool', label: 'shell', name: tool }
    case 'Agent':
    case 'Task':
      return { kind: 'tool', label: 'subagent', name: tool }
    case 'Skill':
      return { kind: 'tool', label: 'skill', name: skillName || tool }
    default:
      return { kind: 'tool', label: 'tool', name: tool }
  }
}

function waitingLabel(waitingFor: string | undefined): string {
  switch (waitingFor) {
    case 'permission prompt':
      return '权限确认'
    case 'input needed':
      return '需要输入'
    case 'dialog open':
      return '对话框打开'
    case 'goal proposal':
      return '等待确认目标'
    case 'sandbox request':
      return '沙箱请求'
    case 'worker request':
      return '等待后台任务'
    default:
      return waitingFor || '等待输入'
  }
}

function resetSessionState(): void {
  lastSkill = null
  phase = null
  phaseBeforeWaiting = null
  activeTurn = null
  lastTurn = null
  sessionTiming = emptySessionTiming()
  statusSnapshot = null
}

function setActivePhase(
  kind: PhaseKind,
  at: number,
  name?: string,
  label?: string,
): boolean {
  if (!activeTurn) return false
  if (
    phase &&
    phase.kind === kind &&
    phase.name === name &&
    phase.label === label
  ) {
    return false
  }
  const baseMs =
    kind === 'thinking'
      ? activeTurn.thinkingMs
      : kind === 'answering'
      ? activeTurn.answerMs
      : 0
  phase = {
    kind,
    ...(label === undefined ? {} : { label }),
    ...(name === undefined ? {} : { name }),
    since: at,
    baseMs,
  }
  return true
}

function addChunkTiming(kind: 'thinking' | 'answer', ms: number): void {
  if (!activeTurn || !Number.isFinite(ms) || ms <= 0) return
  if (kind === 'thinking') activeTurn.thinkingMs += ms
  else activeTurn.answerMs += ms
}

const DAILY_KEY = 'daily-new-conversations'
const BEIJING_OFFSET_MS = 8 * 60 * 60 * 1000

type DailyState = {
  date: string
  sessions: string[]
  /** Today's completed compactions; missing means zero. */
  compactions?: number
}

type DailyCache = {
  date: string
  sessions: string[]
  compactions: number
  checkedAt: number
  sessionId: string
  count: number
}

type DailyCounts = Readonly<{
  conversations: number
  compactions: number
}>

let dailyCache: DailyCache | null = null

function beijingDayKey(atMs: number): string {
  if (!Number.isFinite(atMs)) return ''
  const date = new Date(atMs + BEIJING_OFFSET_MS)
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}-${String(date.getUTCDate()).padStart(2, '0')}`
}

function isDailyState(value: unknown): value is DailyState {
  if (typeof value !== 'object' || value === null) return false
  const state = value as Record<string, unknown>
  return (
    typeof state.date === 'string' &&
    Array.isArray(state.sessions) &&
    state.sessions.every(session => typeof session === 'string') &&
    (state.compactions === undefined ||
      typeof state.compactions === 'number')
  )
}

/**
 * Counts conversations first launched today (Beijing day) plus today's compactions;
 * continuing an older conversation adds no count.
 */
async function refreshDailyCount(
  $: EngineInterface,
  usage: SessionUsage,
  sessionId: string,
): Promise<DailyCounts> {
  let now = Date.now()
  try {
    now = await $.clock.now()
  } catch {
  }

  const today = beijingDayKey(now)
  if (
    dailyCache &&
    dailyCache.date === today &&
    dailyCache.sessionId === sessionId &&
    now - dailyCache.checkedAt < 30_000
  ) {
    return {
      conversations: dailyCache.count,
      compactions: dailyCache.compactions,
    }
  }

  let state: DailyState | null = null
  try {
    const raw = await $.store.get(DAILY_KEY)
    if (isDailyState(raw)) state = raw
  } catch {
  }

  if (!state || state.date !== today) {
    state = { date: today, sessions: [], compactions: 0 }
  } else if (!Number.isFinite(state.compactions)) {
    state = { ...state, compactions: 0 }
  }

  if (
    sessionId !== '' &&
    beijingDayKey(usage.startedAt) === today &&
    !state.sessions.includes(sessionId)
  ) {
    state.sessions.push(sessionId)
    try {
      await $.store.set(DAILY_KEY, state)
    } catch {
      // Persistence is best effort; the in-process cache below still reflects the count.
    }
  }

  const conversations = state.sessions.length
  const compactions = Math.max(0, Math.floor(state.compactions ?? 0))
  dailyCache = {
    date: today,
    sessions: [...state.sessions],
    compactions,
    checkedAt: now,
    sessionId,
    count: conversations,
  }
  return { conversations, compactions }
}

/**
 * Adds one completed compaction to today's machine-wide count, reading the store
 * fresh so other sessions' increments are kept; races only affect display.
 */
async function recordDailyCompaction($: EngineInterface): Promise<void> {
  let now = Date.now()
  try {
    now = await $.clock.now()
  } catch {
  }
  const today = beijingDayKey(now)

  let state: DailyState | null = null
  try {
    const raw = await $.store.get(DAILY_KEY)
    if (isDailyState(raw)) state = raw
  } catch {
  }

  if (!state || state.date !== today) {
    state = { date: today, sessions: [], compactions: 0 }
  }
  const compactions = Math.max(0, Math.floor(state.compactions ?? 0)) + 1

  try {
    await $.store.set(DAILY_KEY, { ...state, compactions })
  } catch {
    // The in-process cache below still reflects the increment.
  }

  if (dailyCache && dailyCache.date === today) {
    dailyCache = { ...dailyCache, compactions }
  }
}

async function currentTurns($: EngineInterface): Promise<number> {
  try {
    const turns = await $.session.turns()
    return typeof turns === 'number' ? turns : 0
  } catch {
    return 0
  }
}

async function loadStatusPath($: EngineInterface): Promise<void> {
  try {
    const home =
      (await $.env.get('USERPROFILE')) ??
      (await $.env.get('HOME'))
    statusDir = home
      ? `${home.replace(/[\\/]+$/, '')}/.claude/deepseek-status`
      : null
  } catch {
    statusDir = null
  }
}

function statusFile(sessionId: string): string | null {
  if (!statusDir) return null
  const safeId = sessionId.replace(/[^A-Za-z0-9_-]/g, '_')
  return safeId
    ? `${statusDir}/status-${safeId}.json`
    : `${statusDir}/status.json`
}

async function loadContextWindow($: EngineInterface): Promise<void> {
  try {
    const raw = await $.env.get('CLAUDE_CODE_AUTO_COMPACT_WINDOW')
    const parsed = raw === undefined ? NaN : Number(raw)
    compactWindow =
      Number.isFinite(parsed) && parsed >= 100_000 && parsed <= 1_000_000
        ? parsed
        : undefined
  } catch {
    compactWindow = undefined
  }
}

/** Context window shown as filled, capped by CLAUDE_CODE_AUTO_COMPACT_WINDOW when set. */
function effectiveContextWindow(
  engineWindow?: number,
  measuredWindow?: number,
): number {
  const base =
    engineWindow !== undefined && engineWindow > 0
      ? engineWindow
      : CONTEXT_WINDOW
  const measured =
    measuredWindow !== undefined && measuredWindow > 0
      ? measuredWindow
      : base
  return compactWindow !== undefined && compactWindow > 0
    ? Math.min(measured, compactWindow)
    : measured
}

function emptyLedger(
  startedAt: number,
  sessionId?: string,
): DeepSeekLedger {
  const ledger: DeepSeekLedger = {
    startedAt,
    requests: 0,
    inputTokens: 0,
    cacheReadTokens: 0,
    cacheCreationInputTokens: 0,
    outputTokens: 0,
    costCny: 0,
    compactions: 0,
    lastMain: null,
  }
  if (sessionId) ledger.sessionId = sessionId
  return ledger
}

function count(value: number): number {
  return Number.isFinite(value) && value > 0 ? value : 0
}

function serializePhase() {
  if (!phase) return null
  return {
    kind: phase.kind,
    ...(phase.label === undefined ? {} : { label: phase.label }),
    ...(phase.name === undefined ? {} : { name: phase.name }),
    since: phase.since,
    baseMs: phase.baseMs,
  }
}

function formatPhaseText(current: TurnPhase, elapsedMs: number): string {
  if (current.kind === 'thinking') return `thinking ${formatDuration(elapsedMs)}`
  if (current.kind === 'answering') return `answering ${formatDuration(elapsedMs)}`
  if (current.kind === 'waiting') return `waiting: ${current.name ?? '—'}`
  if (current.kind === 'mcp') {
    return `MCP: ${current.name ?? '—'} · ${formatDuration(elapsedMs)}`
  }
  return `${current.label ?? 'tool'}: ${current.name ?? '—'} · ${formatDuration(elapsedMs)}`
}

async function dynamicStatusLine($: EngineInterface): Promise<string> {
  if (phase && (activeTurn || phase.kind === 'waiting')) {
    const now = await nowMs($)
    const elapsed = Math.max(0, now - phase.since) + phase.baseMs
    return `当前状态：${formatPhaseText(phase, elapsed)}`
  }
  return '当前状态：idle'
}

async function writeStatusFile(
  $: EngineInterface,
  snapshot: StatusSnapshot,
): Promise<void> {
  const path = statusFile(snapshot.sessionId)
  if (!path) return

  try {
    const live = await dynamicStatusLine($)
    const lastLine = lastTurn
      ? `上轮耗时：${formatTimingLine(lastTurn)}`
      : '上轮耗时：—'
    const usageLine =
      lastTurn && lastTurn.activities.length > 0
        ? `上轮使用: ${formatActivities(lastTurn.activities)}`
        : '上轮使用: —'
    await $.fs.write(path, JSON.stringify({
      sessionId: snapshot.sessionId,
      lastSkill,
      phase: serializePhase(),
      lines: [
        live,
        usageLine,
        lastLine,
        snapshot.summary,
        `${snapshot.current} · ${snapshot.daily}`,
        snapshot.advice,
      ],
      updatedAt: Date.now(),
    }))
  } catch {
    // The custom statusLine shows its startup placeholder if this fails.
  }
}

async function flushCachedStatus($: EngineInterface): Promise<void> {
  if (!statusSnapshot) return
  try {
    await writeStatusFile($, statusSnapshot)
  } catch {
    // Live status refresh must not interfere with streaming or tools.
  }
}

async function modelNow($: EngineInterface): Promise<string> {
  try {
    const model = await $.session.model()
    if (model) lastModel = model
  } catch {
  }
  return lastModel
}

function ledgerIdKey(sessionId: string): string {
  return `ledger:id:${sessionId}`
}

function ledgerStartKey(startedAt: number): string {
  return `ledger:start:${startedAt}`
}

function isRequest(value: unknown): value is DeepSeekRequest {
  if (typeof value !== 'object' || value === null) return false
  const request = value as Record<string, unknown>
  return (
    typeof request.at === 'number' &&
    typeof request.model === 'string' &&
    typeof request.inputTokens === 'number' &&
    typeof request.cacheReadTokens === 'number' &&
    typeof request.cacheCreationInputTokens === 'number' &&
    typeof request.outputTokens === 'number' &&
    typeof request.costCny === 'number' &&
    (request.tokensPerSecond === undefined ||
      typeof request.tokensPerSecond === 'number')
  )
}

function isLedger(value: unknown): value is DeepSeekLedger {
  if (typeof value !== 'object' || value === null) return false
  const ledger = value as Record<string, unknown>
  return (
    typeof ledger.startedAt === 'number' &&
    (ledger.sessionId === undefined || typeof ledger.sessionId === 'string') &&
    typeof ledger.requests === 'number' &&
    typeof ledger.inputTokens === 'number' &&
    typeof ledger.cacheReadTokens === 'number' &&
    typeof ledger.cacheCreationInputTokens === 'number' &&
    typeof ledger.outputTokens === 'number' &&
    typeof ledger.costCny === 'number' &&
    (ledger.compactions === undefined ||
      typeof ledger.compactions === 'number') &&
    (ledger.lastMain === undefined ||
      ledger.lastMain === null ||
      isRequest(ledger.lastMain))
  )
}

async function sessionIdNow($: EngineInterface): Promise<string> {
  try {
    const id = await $.session.id()
    return typeof id === 'string' ? id : ''
  } catch {
    return ''
  }
}

/** Restores the ledger from `$.store` across `--continue`/`--resume`: session id first, startedAt fallback. */
async function hydrateLedger(
  $: EngineInterface,
  usage: SessionUsage,
): Promise<DeepSeekLedger> {
  const sessionId = await sessionIdNow($)
  const current = await read($, ledgerAtom)

  const matchesId =
    current !== null &&
    sessionId !== '' &&
    current.sessionId === sessionId
  const matchesLegacy =
    current !== null &&
    (current.sessionId === undefined || sessionId === '') &&
    current.startedAt === usage.startedAt

  if (current !== null && (matchesId || matchesLegacy)) {
    if (sessionId !== '' && current.sessionId !== sessionId) {
      const migrated = { ...current, sessionId }
      return (await update($, ledgerAtom, () => migrated)) ?? migrated
    }
    return current
  }

  const keys: string[] = []
  if (sessionId !== '') keys.push(ledgerIdKey(sessionId))
  keys.push(ledgerStartKey(usage.startedAt))

  for (const key of keys) {
    const saved = await $.store.get(key).catch(() => undefined)
    if (!isLedger(saved)) continue

    const hydrated: DeepSeekLedger = sessionId === ''
      ? saved
      : { ...saved, sessionId }
    return (await update($, ledgerAtom, () => hydrated)) ?? hydrated
  }

  const fresh = emptyLedger(usage.startedAt, sessionId || undefined)
  return (await update($, ledgerAtom, () => fresh)) ?? fresh
}

async function persistLedger(
  $: EngineInterface,
  ledger: DeepSeekLedger,
): Promise<void> {
  const keys = [ledgerStartKey(ledger.startedAt)]
  if (ledger.sessionId) keys.push(ledgerIdKey(ledger.sessionId))

  for (const key of keys) {
    try {
      await $.store.set(key, ledger)
    } catch {
      // Persistence is best effort; the in-session ledger still works.
    }
  }
}

async function publish(
  $: EngineInterface,
  suppliedUsage?: SessionUsage,
): Promise<void> {
  try {
    const usage = suppliedUsage ?? await $.session.usage()
    const ledger = await hydrateLedger($, usage)
    const model = await modelNow($)
    const advice = adviceView(
      usage,
      ledger,
      model,
      Date.now(),
      1,
      adviceFixedTokens,
      true,
    )
    const window = effectiveContextWindow(usage.context.window)
    const summary = formatStatus({
      model,
      contextTokens: usage.context.tokens,
      contextWindow: window,
      requests: ledger.requests,
      inputTokens: ledger.inputTokens,
      cacheReadTokens: ledger.cacheReadTokens,
      cacheCreationInputTokens: ledger.cacheCreationInputTokens,
      outputTokens: ledger.outputTokens,
      costCny: ledger.costCny,
      tokensPerSecond: ledger.lastMain?.tokensPerSecond,
    })
    const contextPct = contextPercent(
      usage.context.tokens ?? advice?.currentTokens,
      window,
    )
    const adviceText = advice
      ? `建议: ${currentAdviceHeadline(contextPct)}`
      : '建议: 等待首轮请求'

    const sessionId = await sessionIdNow($)
    const daily = await refreshDailyCount($, usage, sessionId)
    const turns = await currentTurns($)
    const currentText =
      `当前第 ${turns} 轮对话，${formatCompactions(ledger.compactions)}`
    const dailyText =
      `今天第 ${daily.conversations} 次新开对话，${formatDailyCompactions(daily.compactions)}`

    statusSnapshot = {
      sessionId,
      summary,
      current: currentText,
      daily: dailyText,
      advice: adviceText,
    }
    await writeStatusFile($, statusSnapshot)
  } catch {
    // A status line must never interfere with the turn.
  }
}

async function recordUsage(
  $: EngineInterface,
  usage: ModelUsage,
  model: string,
  atMs: number,
  isMain: boolean,
  isCompaction = false,
  tokensPerSecond?: number,
): Promise<void> {
  try {
    const session = await $.session.usage()
    const current = await hydrateLedger($, session)
    const deltaCny = costCnyFor(usage, model, atMs)
    const request: DeepSeekRequest = {
      at: atMs,
      model,
      inputTokens: count(usage.input_tokens),
      cacheReadTokens: count(usage.cache_read_input_tokens),
      cacheCreationInputTokens: count(usage.cache_creation_input_tokens),
      outputTokens: count(usage.output_tokens),
      costCny: deltaCny,
    }
    if (tokensPerSecond !== undefined) {
      request.tokensPerSecond = tokensPerSecond
    }

    const updated = await update($, ledgerAtom, previous => {
      const sameSession =
        previous !== null &&
        ((previous.sessionId !== undefined &&
          current.sessionId !== undefined &&
          previous.sessionId === current.sessionId) ||
          (previous.sessionId === undefined &&
            previous.startedAt === current.startedAt))
      const base = sameSession && previous !== null ? previous : current

      return {
        ...base,
        compactions: (base.compactions ?? 0) + (isCompaction ? 1 : 0),
        requests: base.requests + 1,
        inputTokens: base.inputTokens + request.inputTokens,
        cacheReadTokens: base.cacheReadTokens + request.cacheReadTokens,
        cacheCreationInputTokens:
          base.cacheCreationInputTokens + request.cacheCreationInputTokens,
        outputTokens: base.outputTokens + request.outputTokens,
        costCny: base.costCny + deltaCny,
        lastMain: isMain ? request : (base.lastMain ?? null),
      }
    })

    if (updated) await persistLedger($, updated)
  } catch {
    // Accounting is best effort; the response itself has already streamed.
  }
}

/** Counts a compaction whose summarizer usage was not reported, hydrating the ledger from current usage first. */
async function recordCompaction($: EngineInterface): Promise<void> {
  const session = await $.session.usage().catch(() => null)
  if (session === null) return

  const current = await hydrateLedger($, session)
  const updated = await update($, ledgerAtom, previous => {
    const base = previous ?? current
    return { ...base, compactions: (base.compactions ?? 0) + 1 }
  })
  if (updated) await persistLedger($, updated)
}

async function registerCommand($: EngineInterface): Promise<void> {
  try {
    await $.command.register({
      name: 'deepseek',
      description: '显示 DeepSeek 用量、价格、账户余额与省钱建议',
      argumentHint: 'advice [轮数] [新窗口tokens]',
    })
  } catch {
    // A name collision leaves the status line working.
  }
}

function bareModelId(model: string): string {
  return model
    .trim()
    .toLowerCase()
    .replace(/\[1m\]/g, '')
    .replace(/\s+/g, '')
}

function catalogModel(
  account: AccountSnapshot | null,
  model: string,
): DeepSeekModel | undefined {
  const models = account?.models
  if (!models || models.length === 0) return undefined

  const id = bareModelId(model)
  return models.find(candidate => bareModelId(candidate.id) === id) ??
    models.find(candidate => priceFamily(candidate.id) === priceFamily(model))
}

function balanceText(balance: DeepSeekBalance): string {
  if (balance.entries.length === 0) return '余额响应为空'

  const entry =
    balance.entries.find(item => item.currency === 'CNY') ??
    balance.entries[0]
  if (!entry) return '余额响应为空'

  const symbol = entry.currency === 'CNY'
    ? '¥'
    : entry.currency === 'USD'
    ? '$'
    : `${entry.currency} `
  const available = balance.isAvailable ? '可用' : '不可用'

  return `${symbol}${entry.totalBalance}（赠金 ${symbol}${entry.grantedBalance} / 充值 ${symbol}${entry.toppedUpBalance}）· ${available}`
}

type NewWindowEstimate = Readonly<{
  tokens: number
  basis: string
  fixedTokens: number
}>

type AdviceView = Readonly<{
  estimate: AdviceEstimate
  newWindow: NewWindowEstimate
  currentTokens: number
  hitRateBasis: 'last' | 'session'
}>

function requestInputTokens(request: DeepSeekRequest): number {
  return (
    request.inputTokens +
    request.cacheReadTokens +
    request.cacheCreationInputTokens
  )
}

/**
 * A fresh window still carries the system prompt, tools, memory and listings;
 * the first task prompt is estimated at 5k tokens.
 */
function newWindowEstimate(usage: SessionUsage): NewWindowEstimate {
  const breakdown = usage.context.breakdown

  if (breakdown) {
    const used = breakdown.categories.filter(
      category => category.kind === 'used' && !category.isDeferred,
    )
    const messages = used.find(
      category =>
        /^messages?$/i.test(category.name.trim()) ||
        category.name.includes('消息'),
    )

    if (messages) {
      const usedTotal = used.reduce((sum, category) => sum + category.tokens, 0)
      const fixed = Math.max(0, usedTotal - messages.tokens)
      return {
        tokens: Math.max(1_000, fixed + NEW_TASK_PROMPT_TOKENS),
        basis: `固定开销 ${formatTokenCount(fixed)} + 首问 ${formatTokenCount(NEW_TASK_PROMPT_TOKENS)}`,
        fixedTokens: fixed,
      }
    }
  }

  return {
    tokens: DEFAULT_NEW_WINDOW_TOKENS,
    basis: '默认估算 30k',
    fixedTokens: DEFAULT_NEW_WINDOW_TOKENS - NEW_TASK_PROMPT_TOKENS,
  }
}

function adviceView(
  usage: SessionUsage,
  ledger: DeepSeekLedger,
  model: string,
  atMs: number,
  expectedTurns = 1,
  fixedTokens?: number,
  assumeReread = false,
  newWindowTokens?: number,
): AdviceView | null {
  const lastMain = ledger.lastMain ?? null
  const lastMainTokens = lastMain ? requestInputTokens(lastMain) : 0
  const currentTokens =
    usage.context.tokens && usage.context.tokens > 0
      ? usage.context.tokens
      : lastMainTokens
  if (!(currentTokens > 0)) return null

  const lastRate = lastMain
    ? inputHitRate(
      lastMain.inputTokens,
      lastMain.cacheReadTokens,
      lastMain.cacheCreationInputTokens,
    )
    : null
  const sessionRate = inputHitRate(
    ledger.inputTokens,
    ledger.cacheReadTokens,
    ledger.cacheCreationInputTokens,
  )
  const hitRate = lastRate ?? sessionRate
  if (hitRate === null) return null

  const baseWindow = fixedTokens === undefined
    ? newWindowEstimate(usage)
    : {
      tokens: fixedTokens + NEW_TASK_PROMPT_TOKENS,
      basis: `固定开销 ${formatTokenCount(fixedTokens)} + 首问 ${formatTokenCount(NEW_TASK_PROMPT_TOKENS)}`,
      fixedTokens,
    }

  const tokens = newWindowTokens !== undefined
    ? Math.max(1_000, Math.round(newWindowTokens))
    : assumeReread
    ? Math.max(baseWindow.tokens, currentTokens)
    : baseWindow.tokens
  const newWindow: NewWindowEstimate = {
    ...baseWindow,
    tokens,
    basis: newWindowTokens !== undefined
      ? '用户指定'
      : assumeReread
      ? '按重建当前上下文估算'
      : baseWindow.basis,
  }

  const compactedTokens = baseWindow.fixedTokens + COMPACT_SUMMARY_TOKENS
  return {
    estimate: estimateAdvice({
      currentTokens,
      hitRate,
      newWindowTokens: newWindow.tokens,
      compactedTokens,
      compactOutputTokens: COMPACT_OUTPUT_TOKENS,
      model,
      atMs,
      expectedTurns,
    }),
    newWindow,
    currentTokens,
    hitRateBasis: lastRate === null ? 'session' : 'last',
  }
}

/**
 * Always-on advice reflects the current context only and changes once a threshold is crossed;
 * it predicts no future turns.
 */
function currentAdviceHeadline(contextPct: number): string {
  if (contextPct >= 95) {
    return '先 /compact；已接近自动压缩，提前压缩更稳妥'
  }
  if (contextPct >= 90) {
    return '先 /compact；上下文已偏高，压缩后每轮更省'
  }
  return '继续当前会话'
}

function adviceLine(view: AdviceView, contextPct: number): string {
  const estimate = view.estimate
  const hitBasis = view.hitRateBasis === 'last' ? '最近主请求' : '会话累计'
  return `建议: ${currentAdviceHeadline(contextPct)} · 继续约 ${formatCny(estimate.continuePerTurnCny)}/轮 · 压缩后约 ${formatCny(estimate.compactPerTurnCny)}/轮 · 新开首轮约 ${formatCny(estimate.newFirstCny)} · ${hitBasis}命中 ${Math.round(estimate.hitRate * 100)}%`
}

function parseTurns(raw: string | undefined): number | undefined {
  if (!raw) return undefined
  const turns = Number(raw)
  if (!Number.isFinite(turns) || turns < 1) return undefined
  return Math.min(100, Math.round(turns))
}

function parseTokenCount(raw: string | undefined): number | undefined {
  if (!raw) return undefined
  const match = raw.trim().toLowerCase().match(/^(\d+(?:\.\d+)?)([km])?$/)
  if (!match) return undefined
  const base = Number(match[1])
  const multiplier = match[2] === 'm' ? 1_000_000 : match[2] === 'k' ? 1_000 : 1
  const tokens = base * multiplier
  if (!Number.isFinite(tokens) || tokens < 1_000) return undefined
  return Math.min(4_000_000, Math.round(tokens))
}

async function adviceText(
  $: EngineInterface,
  requestedTurns?: number,
  newWindowTokens?: number,
): Promise<string> {
  const usage: SessionUsage = await $.session.usage({ breakdown: 'summary' })
    .catch(() => $.session.usage())
  const ledger = await hydrateLedger($, usage)
  const model = await modelNow($)
  const now = await $.clock.now()
  const view = adviceView(
    usage,
    ledger,
    model,
    now,
    requestedTurns ?? 1,
    undefined,
    false,
    newWindowTokens,
  )

  if (!view) {
    return [
      '省钱建议',
      '暂无足够数据：至少完成一次主对话请求后再试。',
    ].join('\n')
  }

  adviceFixedTokens = view.newWindow.fixedTokens
  const estimate = view.estimate
  const tier = ratesAt(model, now).isPeak ? '高峰' : '空闲'
  const hitBasis = view.hitRateBasis === 'last' ? '最近主请求' : '会话累计'
  const window = effectiveContextWindow(
    usage.context.window,
    usage.context.breakdown?.rawMaxTokens,
  )
  const contextPct = contextPercent(view.currentTokens, window)
  const compactedTokens = view.newWindow.fixedTokens + COMPACT_SUMMARY_TOKENS
  const thresholds: string[] = []

  if (estimate.breakEvenTurns !== null) {
    thresholds.push(`新开 ≥${roundsNeeded(estimate.breakEvenTurns)} 轮`)
  }
  if (estimate.compactBreakEvenTurns !== null) {
    thresholds.push(`压缩 ≥${roundsNeeded(estimate.compactBreakEvenTurns)} 轮`)
  }

  const threshold = thresholds.length > 0
    ? thresholds.join(' · ')
    : '继续更省'
  const recommendation = estimate.recommendation === 'new'
    ? '新开'
    : estimate.recommendation === 'compact'
    ? '压缩'
    : '继续'

  const lines = [
    '省钱建议（只比较输入 token，输出假设相同）',
    `当前 ${formatTokenCount(view.currentTokens)} / ${formatTokenCount(window)}（${contextPct}%） · ${hitBasis}命中 ${Math.round(estimate.hitRate * 100)}% · ${tier}`,
    `继续 约 ${formatCny(estimate.continuePerTurnCny)}/轮`,
    `压缩 约 ${formatTokenCount(compactedTokens)} tokens（固定开销 ${formatTokenCount(view.newWindow.fixedTokens)} + 摘要/保留 ${formatTokenCount(COMPACT_SUMMARY_TOKENS)}）· 压缩请求约 ${formatCny(estimate.compactCostCny)}（含摘要输出 ${formatTokenCount(COMPACT_OUTPUT_TOKENS)}）· 之后约 ${formatCny(estimate.compactPerTurnCny)}/轮`,
    `新开 约 ${formatTokenCount(view.newWindow.tokens)} tokens（${view.newWindow.basis}）· 首轮 ${formatCny(estimate.newFirstCny)} · 之后约 ${formatCny(estimate.newLaterCny)}/轮`,
    `再聊 1 轮：继续 ${formatCny(estimate.continuePerTurnCny)} / 压缩 ${formatCny(estimate.compactCostCny + estimate.compactPerTurnCny)} / 新开 ${formatCny(estimate.newFirstCny)}`,
    `再聊 3 轮：继续 ${formatCny(estimate.continuePerTurnCny * 3)} / 压缩 ${formatCny(estimate.compactCostCny + estimate.compactPerTurnCny * 3)} / 新开 ${formatCny(estimate.newFirstCny + estimate.newLaterCny * 2)}`,
    `再聊 10 轮：继续 ${formatCny(estimate.continuePerTurnCny * 10)} / 压缩 ${formatCny(estimate.compactCostCny + estimate.compactPerTurnCny * 10)} / 新开 ${formatCny(estimate.newFirstCny + estimate.newLaterCny * 9)}`,
    `临界：${threshold}`,
  ]

  if (requestedTurns !== undefined) {
    lines.push(
      `按还要再聊 ${estimate.expectedTurns} 轮：继续 ${formatCny(estimate.continueTotalCny)} / 压缩 ${formatCny(estimate.compactTotalCny)} / 新开 ${formatCny(estimate.newTotalCny)} → 最低 ${recommendation}`,
    )
  }

  if (contextPct >= 90) {
    lines.push(
      `注意：上下文已达 ${contextPct}%，继续可能自动触发压缩；上面的“继续”未计入自动压缩请求。`,
    )
  }

  lines.push(
    `建议：按还要再聊 ${estimate.expectedTurns} 轮，${recommendation} 成本最低。短追问继续；同一任务还要多轮优先 /compact；换任务且旧历史不需要时再新开。`,
  )
  lines.push(
    newWindowTokens === undefined
      ? '新开成本默认只算固定开销+首问，未计重新读取项目文件；重读较大时用 /deepseek advice 3 200k 指定新窗口 tokens。'
      : `新开成本按你指定的 ${formatTokenCount(newWindowTokens)} tokens 计算。`,
  )
  lines.push(
    '估算不保证：长时间空闲后缓存可能失效；/compact 的摘要长度与实际保留上下文会波动。',
  )
  return lines.join('\n')
}

function breakdownCategoryTokens(
  usage: SessionUsage,
  match: (category: { id?: string; name: string }) => boolean,
): number | null {
  const categories = usage.context.breakdown?.categories
  if (!categories) return null
  let found = false
  let total = 0
  for (const category of categories) {
    if (category.kind !== 'used' || category.isDeferred) continue
    if (!match(category)) continue
    found = true
    total += category.tokens
  }
  return found ? total : null
}

function formatOccupancy(tokens: number | null, window: number): string {
  if (tokens === null) return '—'
  return `${formatTokenCount(tokens)} (${contextPercent(tokens, window)}%)`
}

function formatServerTools(tools: ServerToolRecord[]): string {
  const counts = new Map<string, { count: number; ms: number }>()
  for (const tool of tools) {
    const current = counts.get(tool.name) ?? { count: 0, ms: 0 }
    counts.set(tool.name, {
      count: current.count + 1,
      ms: current.ms + tool.ms,
    })
  }
  return [...counts.entries()]
    .map(([name, item]) => `${name} ×${item.count} · ${formatDuration(item.ms)}`)
    .join(' · ')
}

async function detailText($: EngineInterface): Promise<string> {
  const [usage, account] = await Promise.all([
    $.session.usage({ breakdown: 'summary' }).catch(() => $.session.usage()),
    loadAccount($).catch(() => null),
  ])
  const ledger = await hydrateLedger($, usage)
  const model = await modelNow($)
  const now = await $.clock.now()
  const metadata = catalogModel(account, model)
  const window = effectiveContextWindow(
    usage.context.window,
    usage.context.breakdown?.rawMaxTokens,
  )
  const cache = cacheHitPercent(ledger)
  const totalInput =
    ledger.inputTokens +
    ledger.cacheReadTokens +
    ledger.cacheCreationInputTokens
  const modelLine = metadata?.name
    ? `${displayModel(model)}（${metadata.name}）`
    : displayModel(model)
  const advice = adviceView(usage, ledger, model, now, 1, undefined, true)
  if (advice) adviceFixedTokens = advice.newWindow.fixedTokens
  const contextPct = contextPercent(
    advice?.currentTokens ?? usage.context.tokens,
    window,
  )
  const skillTokens = breakdownCategoryTokens(
    usage,
    category =>
      category.id === 'skills' ||
      /^skills?$/i.test(category.name.trim()) ||
      category.name.includes('技能'),
  )
  const mcpTokens = breakdownCategoryTokens(
    usage,
    category =>
      (category.id ?? '').startsWith('mcp_') ||
      /^mcp\b/i.test(category.name.trim()),
  )

  const lines = [
    `DeepSeek · ${modelLine}`,
    `上下文 ${contextPct}%（${formatTokenCount(usage.context.tokens ?? 0)} / ${formatTokenCount(window)}） · ${formatCompactions(ledger.compactions)} · 缓存命中 ${cache === null ? '—' : `${cache}%`} · 本次会话 ${formatCny(ledger.costCny)}`,
    `skill: ${lastSkill ?? '—'} · skill占用 ${formatOccupancy(skillTokens, window)}${mcpTokens !== null && mcpTokens > 0 ? ` · MCP占用 ${formatOccupancy(mcpTokens, window)}` : ''}`,
    `请求 ${ledger.requests} 次 · 输入 ${formatTokenCount(totalInput)}（缓存读取 ${formatTokenCount(ledger.cacheReadTokens)}） · 输出 ${formatTokenCount(ledger.outputTokens)}`,
    `当前价格 ${describeRate(ratesAt(model, now))} · 定价核对 ${PRICING_CHECKED_AT}`,
    lastTurn
      ? `上轮耗时: ${formatTimingLine(lastTurn)}`
      : '上轮耗时: —',
    lastTurn && lastTurn.activities.length > 0
      ? `上轮使用: ${formatActivities(lastTurn.activities)}`
      : '上轮使用: —',
    ...(sessionTiming.turns > 0
      ? [`会话耗时: ${formatTimingLine(sessionTiming)}（${sessionTiming.turns} 轮）`]
      : []),
    ...(sessionTiming.serverTools.length > 0
      ? [`server tools: ${formatServerTools(sessionTiming.serverTools)}`]
      : []),
    advice
      ? adviceLine(advice, contextPct)
      : '建议 —（至少完成一次主对话请求后再计算）',
    '更多计算：/deepseek advice [预计轮数] [新窗口tokens]',
  ]

  if (account === null) {
    lines.push('账户 未配置 DeepSeek 凭据（需要 ANTHROPIC_BASE_URL 与 ANTHROPIC_AUTH_TOKEN）')
  } else if (account.balanceError) {
    lines.push(`账户余额 获取失败（${account.balanceError}）`)
  } else if (account.balance) {
    lines.push(`账户余额 ${balanceText(account.balance)}`)
  }

  if (account?.modelsError) {
    lines.push(`模型目录 获取失败（${account.modelsError}）`)
  }

  lines.push(`定价来源 ${PRICING_SOURCE}`)
  return lines.join('\n')
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    try {
      // Clear the engine's single-line pinned status; the custom statusLine renders status.json.
      try {
        $.ui.status(undefined)
      } catch {
      }

      resetSessionState()
      await loadContextWindow($)
      await loadStatusPath($)
      await registerCommand($)
      await modelNow($)
      const usage = await $.session.usage({ breakdown: 'summary' })
        .catch(() => $.session.usage())
      adviceFixedTokens = newWindowEstimate(usage).fixedTokens
      await persistLedger($, await hydrateLedger($, usage))
      await publish($, usage)
    } catch {
      // Session startup proceeds even if status rendering fails.
    }
    return next(e)
  })

  on('turn.start', async ($, e, next) => {
    if (e.agentId === undefined) {
      try {
        const startedAt = await nowMs($)
        activeTurn = {
          turnId: e.turnId,
          startedAt,
          stepStartedAt: null,
          thinkingMs: 0,
          answerMs: 0,
          toolMs: 0,
          serverToolMs: 0,
          serverTools: [],
          toolStarts: new Map(),
          activities: new Map(),
        }
        phase = { kind: 'thinking', since: startedAt, baseMs: 0 }
        await modelNow($)
        await publish($)
      } catch {
        // Status refresh failure must not block the turn.
      }
    }
    return next(e)
  })

  on('turn.step', async function* ($, e, next) {
    const isMain = e.agentId === undefined
    if (isMain) lastModel = e.model

    const requestedAt = await nowMs($)
    if (isMain && activeTurn) activeTurn.stepStartedAt = requestedAt

    // Output speed counts from the first streamed piece to the response end, excluding time-to-first-token.
    let firstChunkAt: number | null = null
    let lastKind: 'thinking' | 'answer' | null = null
    let lastChunkAt: number | null = null
    const beneath = next(e)

    for await (const chunk of beneath) {
      const at = await nowMs($)
      if (chunk.kind === 'stop') {
        if (isMain && activeTurn && lastChunkAt !== null && lastKind) {
          addChunkTiming(lastKind, at - lastChunkAt)
          lastChunkAt = at
        }
        if (chunk.usage) {
          const speed = outputTokensPerSecond(
            chunk.usage.output_tokens,
            at - (firstChunkAt ?? requestedAt),
          )
          await recordUsage(
            $,
            chunk.usage,
            chunk.usage.model,
            requestedAt,
            isMain,
            false,
            speed ?? undefined,
          )
        }
      } else {
        if (firstChunkAt === null) firstChunkAt = at
        if (
          isMain &&
          activeTurn &&
          (chunk.kind === 'thinking' ||
            chunk.kind === 'text' ||
            chunk.kind === 'tool' ||
            chunk.kind === 'input')
        ) {
          // Tool-call argument generation counts as model output, not tool execution.
          const kind: 'thinking' | 'answer' =
            chunk.kind === 'thinking' ? 'thinking' : 'answer'
          if (lastChunkAt === null) {
            // Time to the first content chunk is perceived as thinking/waiting.
            activeTurn.thinkingMs += Math.max(0, at - requestedAt)
          } else if (lastKind) {
            addChunkTiming(lastKind, at - lastChunkAt)
          }
          lastChunkAt = at
          lastKind = kind
          const changed = setActivePhase(
            kind === 'thinking' ? 'thinking' : 'answering',
            at,
          )
          if (changed) await flushCachedStatus($)
        }
      }
      yield chunk
    }

    const result = await beneath.result
    if (isMain && activeTurn) {
      activeTurn.stepStartedAt = null
      if (result?.serverToolUses) {
        for (const use of result.serverToolUses) {
          if (
            typeof use.startedAt === 'number' &&
            typeof use.endedAt === 'number'
          ) {
            const ms = Math.max(0, use.endedAt - use.startedAt)
            activeTurn.serverToolMs += ms
            activeTurn.serverTools.push({ name: use.name, ms })
            recordActivity(`server ${use.name}`)
          }
        }
      }
      setActivePhase('thinking', await nowMs($))
      await flushCachedStatus($)
    }
    return result
  })

  on('skill.prompt', async ($, e, next) => {
    try {
      lastSkill = e.skill
      if (activeTurn && activeTurn.toolStarts.size === 0) {
        recordActivity(`skill ${e.skill}`)
        phase = {
          kind: 'tool',
          label: 'skill',
          name: e.skill,
          since: await nowMs($),
          baseMs: 0,
        }
      }
      await flushCachedStatus($)
    } catch {
      // Recording the skill must not alter the skill prompt.
    }
    return next(e)
  })

  on('tool.run', async ($, e, next) => {
    const isMain = e.agentId === undefined
    const skillName = (e as { skill?: unknown }).skill
    const visual = toolVisual(
      e.tool,
      e.tool === 'Skill' && typeof skillName === 'string' ? skillName : undefined,
    )
    const startedAt = await nowMs($)
    const key = e.tool_use_id || `${e.tool}:${startedAt}`

    if (isMain && activeTurn) {
      activeTurn.toolStarts.set(key, { at: startedAt, label: visual })
      recordActivity(toolActivity(e.tool, skillName))
      phase = {
        kind: visual.kind,
        ...(visual.label === undefined ? {} : { label: visual.label }),
        name: visual.name,
        since: startedAt,
        baseMs: 0,
      }
      await flushCachedStatus($)
    }

    try {
      return await next(e)
    } finally {
      if (isMain && activeTurn) {
        const started = activeTurn.toolStarts.get(key)
        if (started) {
          const endedAt = await nowMs($)
          activeTurn.toolStarts.delete(key)
          activeTurn.toolMs += Math.max(0, endedAt - started.at)
          const remaining = [...activeTurn.toolStarts.values()]
          const latest = remaining[remaining.length - 1]
          if (latest) {
            phase = {
              kind: latest.label.kind,
              ...(latest.label.label === undefined
                ? {}
                : { label: latest.label.label }),
              name: latest.label.name,
              since: latest.at,
              baseMs: 0,
            }
          } else {
            setActivePhase('thinking', endedAt)
          }
          await flushCachedStatus($)
        }
      }
    }
  })

  on('session.state', async ($, e, next) => {
    try {
      if (e.status === 'waiting') {
        const at = await nowMs($)
        if (phase && phase.kind !== 'waiting') phaseBeforeWaiting = phase
        else if (!phase) phaseBeforeWaiting = null
        phase = {
          kind: 'waiting',
          name: waitingLabel(e.waitingFor),
          since: at,
          baseMs: 0,
        }
        await flushCachedStatus($)
      } else if (phase?.kind === 'waiting') {
        const at = await nowMs($)
        const previous = phaseBeforeWaiting
        phaseBeforeWaiting = null
        if (previous && activeTurn && previous.kind !== 'waiting') {
          const baseMs =
            previous.kind === 'thinking'
              ? activeTurn.thinkingMs
              : previous.kind === 'answering'
              ? activeTurn.answerMs
              : 0
          phase = { ...previous, since: at, baseMs }
        } else if (activeTurn) {
          phase = { kind: 'thinking', since: at, baseMs: activeTurn.thinkingMs }
        } else {
          phase = null
        }
        await flushCachedStatus($)
      }
    } catch {
      // Status observation must pass the session state through unchanged.
    }
    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    if (e.agentId === undefined) {
      try {
        if (activeTurn) {
          const totalMs = Number.isFinite(e.durationMs)
            ? Math.max(0, e.durationMs)
            : 0
          lastTurn = {
            thinkingMs: activeTurn.thinkingMs,
            answerMs: activeTurn.answerMs,
            toolMs: activeTurn.toolMs,
            totalMs,
            aborted: e.isAborted,
            serverTools: [...activeTurn.serverTools],
            activities: [...activeTurn.activities.entries()].map(
              ([display, count]) => ({ display, count }),
            ),
          }
          sessionTiming = {
            turns: sessionTiming.turns + 1,
            thinkingMs: sessionTiming.thinkingMs + lastTurn.thinkingMs,
            answerMs: sessionTiming.answerMs + lastTurn.answerMs,
            toolMs: sessionTiming.toolMs + lastTurn.toolMs,
            totalMs: sessionTiming.totalMs + lastTurn.totalMs,
            serverTools: [...sessionTiming.serverTools, ...lastTurn.serverTools],
          }
        }
        phase = null
        phaseBeforeWaiting = null
        activeTurn = null
        // Publish again so the status line shows the last main step's speed and timings.
        await publish($)
      } catch {
        // The answer is already delivered; the status line is optional.
      }
    }
    return next(e)
  })

  on('session.compact', async ($, e, next) => {
    const result = await next(e)

    // Only real main-conversation compactions count: `precompute` installs nothing,
    // subagent transcripts leave the main context unchanged, and skipped results do nothing.
    const completed =
      e.trigger !== 'precompute' &&
      e.agentId === undefined &&
      typeof result.skip !== 'string'

    if (completed) {
      try {
        const model = await modelNow($)
        const atMs = await $.clock.now()
        if ('usage' in result && result.usage) {
          await recordUsage($, result.usage, model, atMs, false, true)
        } else {
          await recordCompaction($)
        }
        await recordDailyCompaction($)
        await publish($)
      } catch {
        // Compaction already succeeded; only the status line is optional.
      }
    }

    return result
  })

  on('session.end', async ($, e, next) => {
    if (e.reason === 'clear') {
      try {
        await update($, ledgerAtom, () => null)
      } catch {
        // A fresh ledger is also established by the next turn's startedAt.
      }
      resetSessionState()
    }
    return next(e)
  })

  on('command.run', { command: 'deepseek' }, async ($, e) => {
    try {
      const args = e.args.trim().split(/\s+/).filter(Boolean)

      if (args[0] === 'advice') {
        return {
          text: await adviceText(
            $,
            parseTurns(args[1]),
            parseTokenCount(args[2]),
          ),
        }
      }

      await publish($)
      return { text: await detailText($) }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      return { text: `无法读取 DeepSeek 状态：${message}` }
    }
  })
}
