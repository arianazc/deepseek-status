import { expect, test } from 'claude-code/testing'

import {
  CONTEXT_WINDOW,
  cacheHitPercent,
  contextPercent,
  costCnyFor,
  displayModel,
  estimateAdvice,
  formatCny,
  formatCompactions,
  formatDailyCompactions,
  formatSpeed,
  formatStatus,
  formatTokenCount,
  isPeakTime,
  outputTokensPerSecond,
  priceFamily,
  roundsNeeded,
} from '../hooks/pricing'

const MONDAY_10_BEIJING = Date.parse('2026-11-02T02:00:00Z')
const MONDAY_12_BEIJING = Date.parse('2026-11-02T04:00:00Z')
const MONDAY_18_BEIJING = Date.parse('2026-11-02T10:00:00Z')
const NATIONAL_DAY_10_BEIJING = Date.parse('2026-10-01T02:00:00Z')
const SUNDAY_10_BEIJING = Date.parse('2026-11-01T02:00:00Z')

test('the published DeepSeek model aliases land on the right price row', () => {
  expect(priceFamily('deepseek-flash[1m]')).toBe('flash')
  expect(priceFamily('deepseek-v4-flash')).toBe('flash')
  expect(priceFamily('claude-sonnet-4-5')).toBe('flash')
  expect(priceFamily('claude-haiku-4-5')).toBe('flash')
  expect(priceFamily('deepseek-v4-pro')).toBe('pro')
  expect(priceFamily('claude-opus-4-1')).toBe('pro')

  expect(displayModel('deepseek-flash[1m]')).toBe('deepseek-flash[1m]')
  expect(displayModel('claude-sonnet-4-5')).toBe('deepseek-flash')
  expect(displayModel('claude-opus-4-1')).toBe('deepseek-v4-pro')
})

test('peak hours are Beijing weekdays, not Chinese holidays', () => {
  expect(isPeakTime(MONDAY_10_BEIJING)).toBe(true)
  expect(isPeakTime(MONDAY_12_BEIJING)).toBe(false)
  expect(isPeakTime(MONDAY_18_BEIJING)).toBe(false)
  expect(isPeakTime(NATIONAL_DAY_10_BEIJING)).toBe(false)
  expect(isPeakTime(SUNDAY_10_BEIJING)).toBe(false)
})

test('one million of each token kind costs the documented CNY', () => {
  const usage = {
    input_tokens: 1_000_000,
    cache_read_input_tokens: 0,
    cache_creation_input_tokens: 0,
    output_tokens: 1_000_000,
  }

  expect(costCnyFor(usage, 'deepseek-flash', MONDAY_10_BEIJING)).toBe(10)
  expect(costCnyFor(usage, 'deepseek-flash', MONDAY_12_BEIJING)).toBe(5)
  expect(costCnyFor(usage, 'deepseek-v4-pro', MONDAY_10_BEIJING)).toBe(36)

  const cached = {
    ...usage,
    input_tokens: 0,
    cache_read_input_tokens: 1_000_000,
    output_tokens: 0,
  }
  expect(costCnyFor(cached, 'deepseek-flash', MONDAY_10_BEIJING)).toBe(0.04)
  expect(costCnyFor(cached, 'deepseek-flash', MONDAY_12_BEIJING)).toBe(0.02)
})

test('the session aggregate gives whole-percent rates', () => {
  const ledger = {
    inputTokens: 100,
    cacheReadTokens: 900,
    cacheCreationInputTokens: 0,
    outputTokens: 25,
    costCny: 0,
    requests: 2,
  }

  expect(cacheHitPercent(ledger)).toBe(90)
  expect(cacheHitPercent({ ...ledger, cacheReadTokens: 0 })).toBe(0)
  expect(cacheHitPercent({ ...ledger, inputTokens: 0, cacheReadTokens: 0 })).toBe(null)
  expect(contextPercent(100_000)).toBe(10)
  expect(contextPercent(100_000, 1_000_000)).toBe(10)
})

test('the pinned line is the requested fields, unnumbered', () => {
  const figures = {
    model: 'deepseek-flash[1m]',
    contextTokens: 100_000,
    contextWindow: CONTEXT_WINDOW,
    requests: 2,
    inputTokens: 100,
    cacheReadTokens: 900,
    cacheCreationInputTokens: 0,
    outputTokens: 50,
    costCny: 0.0123,
  }

  expect(formatStatus(figures)).toBe(
    'deepseek-flash[1m] · 上下文 10% · 缓存 90% · ¥0.0123 · — tok/s',
  )
  expect(formatStatus({ ...figures, tokensPerSecond: 38.4 })).toBe(
    'deepseek-flash[1m] · 上下文 10% · 缓存 90% · ¥0.0123 · 38 tok/s',
  )
  expect(formatStatus({
    ...{
      model: 'deepseek-flash',
      contextTokens: undefined,
      requests: 0,
      inputTokens: 0,
      cacheReadTokens: 0,
      cacheCreationInputTokens: 0,
      outputTokens: 0,
      costCny: 0,
    },
  })).toBe('deepseek-flash · 上下文 0% · 缓存 — · ¥0.0000 · — tok/s')

  expect(formatCompactions(undefined)).toBe('尚未压缩')
  expect(formatCompactions(0)).toBe('尚未压缩')
  expect(formatCompactions(1)).toBe('当前已压缩 1 次')
  expect(formatCompactions(2.9)).toBe('当前已压缩 2 次')
  expect(formatDailyCompactions(undefined)).toBe('今天尚未压缩')
  expect(formatDailyCompactions(0)).toBe('今天尚未压缩')
  expect(formatDailyCompactions(1)).toBe('今天累计压缩 1 次')
  expect(formatDailyCompactions(3)).toBe('今天累计压缩 3 次')

  expect(outputTokensPerSecond(500, 2_000)).toBe(250)
  expect(outputTokensPerSecond(0, 2_000)).toBe(null)
  expect(outputTokensPerSecond(500, 0)).toBe(null)
  expect(formatSpeed(undefined)).toBe('— tok/s')
  expect(formatSpeed(0)).toBe('— tok/s')
  expect(formatSpeed(38.4)).toBe('38 tok/s')
  expect(formatSpeed(0.2)).toBe('1 tok/s')
})

test('money and token counts stay short', () => {
  expect(formatCny(0)).toBe('¥0.0000')
  expect(formatCny(0.00004)).toBe('¥0.0000')
  expect(formatCny(0.01234)).toBe('¥0.0123')
  expect(formatCny(1.234)).toBe('¥1.23')
  expect(formatCny(123.4)).toBe('¥123.4')
  expect(formatTokenCount(0)).toBe('0')
  expect(formatTokenCount(999)).toBe('999')
  expect(formatTokenCount(1_500)).toBe('1.5k')
  expect(formatTokenCount(1_048_576)).toBe('1M')
})

test('advice compares a large warm context with a small cold window', () => {
  const baseline = {
    currentTokens: 500_000,
    hitRate: 0.99,
    newWindowTokens: 20_000,
    compactedTokens: 35_000,
    compactOutputTokens: 6_000,
    model: 'deepseek-flash',
    atMs: MONDAY_10_BEIJING,
  }

  const oneTurn = estimateAdvice({ ...baseline, expectedTurns: 1 })
  expect(oneTurn.continuePerTurnCny.toFixed(4)).toBe('0.0298')
  expect(oneTurn.compactCostCny.toFixed(4)).toBe('0.0778')
  expect(oneTurn.compactPerTurnCny.toFixed(4)).toBe('0.0021')
  expect(oneTurn.newFirstCny.toFixed(4)).toBe('0.0400')
  expect(oneTurn.newLaterCny.toFixed(4)).toBe('0.0012')
  expect(oneTurn.breakEvenContextTokens.toFixed(0)).toBe('14900')
  expect(roundsNeeded(oneTurn.breakEvenTurns ?? 1)).toBe(2)
  expect(roundsNeeded(oneTurn.compactBreakEvenTurns ?? 1)).toBe(3)
  expect(oneTurn.recommendation).toBe('continue')

  const twoTurns = estimateAdvice({ ...baseline, expectedTurns: 2 })
  expect(twoTurns.recommendation).toBe('new')

  const tinyWindow = estimateAdvice({
    ...baseline,
    newWindowTokens: 10_000,
    expectedTurns: 1,
  })
  expect(tinyWindow.recommendation).toBe('new')
  expect(tinyWindow.breakEvenTurns).toBe(1)

  const compactWins = estimateAdvice({
    ...baseline,
    newWindowTokens: 100_000,
    expectedTurns: 10,
  })
  expect(compactWins.recommendation).toBe('compact')
  expect(compactWins.compactTotalCny.toFixed(4)).toBe('0.0987')
})
