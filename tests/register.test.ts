import type { SessionUsage } from 'claude-code'
import { expect, mock, test } from 'claude-code/testing'

const PEAK_MONDAY = Date.parse('2026-11-02T02:00:00Z')

function beijingDayKey(atMs: number): string {
  const date = new Date(atMs + 8 * 60 * 60 * 1000)
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}-${String(date.getUTCDate()).padStart(2, '0')}`
}

function writtenLines(text: string): string[] {
  try {
    const state = JSON.parse(text) as { lines?: unknown }
    return Array.isArray(state.lines)
      ? state.lines.filter((line): line is string => typeof line === 'string')
      : []
  } catch {
    return []
  }
}

const SESSION = {
  startedAt: 1,
  context: {
    window: 1_048_576,
    tokens: 100_000,
    percent: 10,
  },
  rateLimits: [],
  cost: { usd: 0 },
}

const USAGE = {
  input_tokens: 1_000,
  cache_read_input_tokens: 9_000,
  cache_creation_input_tokens: 0,
  output_tokens: 500,
  model: 'deepseek-flash',
}

const ADVICE_USAGE = {
  startedAt: 1,
  context: {
    window: 1_048_576,
    tokens: 500_000,
    percent: 48,
    breakdown: {
      categories: [
        {
          name: 'System prompt',
          tokens: 20_000,
          color: '',
          isDeferred: false,
          kind: 'used',
        },
        {
          name: 'System tools',
          tokens: 15_000,
          color: '',
          isDeferred: false,
          kind: 'used',
        },
        {
          name: 'Messages',
          tokens: 465_000,
          color: '',
          isDeferred: false,
          kind: 'used',
        },
        {
          name: 'Free space',
          tokens: 286_432,
          color: '',
          isDeferred: false,
          kind: 'free',
        },
      ],
      totalTokens: 500_000,
      maxTokens: 1_048_576,
      rawMaxTokens: 786_432,
      autocompactSource: 'model',
      percentage: 64,
      gridRows: [],
      model: 'deepseek-flash',
      memoryFiles: [],
      mcpTools: [],
      agents: [],
      isAutoCompactEnabled: true,
    },
  },
  rateLimits: [],
  cost: { usd: 0 },
} as unknown as SessionUsage

test('/deepseek advice compares compaction with resuming and a new window', async ($, on) => {
  let written = ''
  const ledger = {
    startedAt: 1,
    sessionId: 's1',
    requests: 4,
    inputTokens: 4_000,
    cacheReadTokens: 396_000,
    cacheCreationInputTokens: 0,
    outputTokens: 2_000,
    costCny: 0.05,
    lastMain: {
      at: PEAK_MONDAY,
      model: 'deepseek-flash',
      inputTokens: 1_000,
      cacheReadTokens: 99_000,
      cacheCreationInputTokens: 0,
      outputTokens: 1_000,
      costCny: 0.01,
    },
  }

  mock.clock(on, { now: PEAK_MONDAY })
  mock.env(on, { USERPROFILE: 'C:/Users/test' })
  mock.store(on, { 'ledger:id:s1': ledger })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.id', () => ({ value: 's1' }))
  on('session.usage', () => ({ value: ADVICE_USAGE }))
  on('session.model', () => ({ value: 'deepseek-flash' }))
  on('session.turns', () => ({ value: 0 }))
  on('command.register', () => ({ value: { command: 'deepseek' } }))
  on('fs.write', (_, e) => {
    written = e.text
    return { value: undefined }
  })

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  expect(writtenLines(written)[0]).toBe('当前状态：idle')
  expect(writtenLines(written)[2]).toBe('上轮耗时：—')
  expect(writtenLines(written)[1]).toBe('上轮使用: —')
  expect(writtenLines(written)[3]).toContain('上下文')
  expect(writtenLines(written)[4]).toContain('当前第')
  expect(writtenLines(written)[4]).toContain('今天第')
  expect(writtenLines(written)[5]).toContain('建议:')

  const result = await $.command.run({
    command: 'deepseek',
    args: 'advice 3',
    origin: { kind: 'composer' },
    presentation: { isFullscreen: false, columns: 100 },
  })

  expect(result.text ?? '').toContain('省钱建议')
  expect(result.text ?? '').toContain('压缩')
  expect(result.text ?? '').toContain('新开')
  expect(result.text ?? '').toContain('按还要再聊 3 轮')
  expect(result.text ?? '').toContain('当前 500k / 786k（64%）')
})

test('counts a conversation started today once and keeps its total turns', async ($, on) => {
  let written = ''
  const todaySession = {
    ...SESSION,
    startedAt: PEAK_MONDAY,
  }

  mock.clock(on, { now: PEAK_MONDAY })
  mock.env(on, { USERPROFILE: 'C:/Users/test' })
  mock.store(on, {
    'daily-new-conversations': {
      date: beijingDayKey(PEAK_MONDAY),
      sessions: ['older-today'],
    },
  })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.id', () => ({ value: 's1' }))
  on('session.usage', () => ({ value: todaySession }))
  on('session.model', () => ({ value: 'deepseek-flash[1m]' }))
  on('session.turns', () => ({ value: 21 }))
  on('command.register', () => ({ value: { command: 'deepseek' } }))
  on('fs.write', (_, e) => {
    written = e.text
    return { value: undefined }
  })

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  expect(writtenLines(written)[4]).toBe(
    '当前第 21 轮对话，尚未压缩 · 今天第 2 次新开对话，今天尚未压缩',
  )

  // Loading the same conversation again (resume/hot reload) must not add 1.
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  expect(writtenLines(written)[4]).toBe(
    '当前第 21 轮对话，尚未压缩 · 今天第 2 次新开对话，今天尚未压缩',
  )
})

test('a resumed session restores its ledger and uses the compaction window', async ($, on) => {
  let written = ''
  const ledger = {
    startedAt: 1,
    sessionId: 's1',
    requests: 3,
    inputTokens: 100,
    cacheReadTokens: 900,
    cacheCreationInputTokens: 0,
    outputTokens: 50,
    costCny: 0.0123,
    lastMain: null,
  }

  mock.clock(on, { now: PEAK_MONDAY })
  mock.env(on, {
    USERPROFILE: 'C:/Users/test',
    CLAUDE_CODE_AUTO_COMPACT_WINDOW: '500000',
  })
  mock.store(on, { 'ledger:id:s1': ledger })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.id', () => ({ value: 's1' }))
  on('session.usage', () => ({ value: SESSION }))
  on('session.model', () => ({ value: 'deepseek-flash[1m]' }))
  on('session.turns', () => ({ value: 21 }))
  on('command.register', () => ({ value: { command: 'deepseek' } }))
  on('fs.write', (_, e) => {
    written = e.text
    return { value: undefined }
  })

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

  expect(writtenLines(written)[0]).toBe('当前状态：idle')
  expect(writtenLines(written)[2]).toBe('上轮耗时：—')
  expect(writtenLines(written)[3]).toBe(
    'deepseek-flash[1m] · 上下文 20% · 缓存 90% · ¥0.0123 · — tok/s',
  )
  expect(writtenLines(written)[4]).toBe(
    '当前第 21 轮对话，尚未压缩 · 今天第 0 次新开对话，今天尚未压缩',
  )
  // Advice reflects current state only, with no future-turn prediction.
  expect(writtenLines(written)[5]).toBe('建议: 继续当前会话')
})

test('the status file tracks live phases and refreshes at turn boundaries', async ($, on) => {
  let written = ''
  let turns = 0

  mock.clock(on, { now: PEAK_MONDAY })
  mock.env(on, { USERPROFILE: 'C:/Users/test' })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.usage', () => ({ value: SESSION }))
  on('session.model', () => ({ value: 'deepseek-flash[1m]' }))
  on('session.turns', () => ({ value: turns }))
  on('command.register', () => ({ value: { command: 'deepseek' } }))
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('fs.write', (_, e) => {
    written = e.text
    return { value: undefined }
  })
  on('turn.step', async function* () {
    yield { kind: 'text', ref: 1, index: 0, text: 'hi' }
    yield { kind: 'stop', ref: 2, stopReason: 'end_turn', usage: USAGE }
    return {
      turnId: 't1',
      index: 0,
      answer: 'hi',
      toolUses: [],
      stopReason: 'end_turn',
      usage: USAGE,
    }
  })

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  expect(writtenLines(written)[0]).toBe('当前状态：idle')
  expect(writtenLines(written)[2]).toBe('上轮耗时：—')
  expect(writtenLines(written)[3]).toBe(
    'deepseek-flash[1m] · 上下文 10% · 缓存 — · ¥0.0000 · — tok/s',
  )
  expect(writtenLines(written)[4]).toBe(
    '当前第 0 轮对话，尚未压缩 · 今天第 0 次新开对话，今天尚未压缩',
  )
  expect(writtenLines(written)[5]).toBe('建议: 等待首轮请求')

  turns = 1
  await $.turn.start({ text: 'hi', turnId: 't1' })
  expect(writtenLines(written)[0]).toBe('当前状态：thinking 0s')
  expect(writtenLines(written)[4]).toBe(
    '当前第 1 轮对话，尚未压缩 · 今天第 0 次新开对话，今天尚未压缩',
  )
  const beforeStream = written

  const stream = $.turn.step({
    turnId: 't1',
    index: 0,
    model: 'deepseek-flash',
    messageCount: 1,
  })
  for await (const chunk of stream) {
    expect(chunk.kind).toBeDefined()
  }
  await stream.result

  // Live phase updates rewrite the status file during the turn.
  expect(written).not.toBe(beforeStream)
  expect(writtenLines(written)[0]).toBe('当前状态：thinking 0s')

  turns = 2
  await $.turn.start({ text: 'next', turnId: 't2' })
  expect(writtenLines(written)[3]).toBe(
    'deepseek-flash[1m] · 上下文 10% · 缓存 90% · ¥0.0064 · — tok/s',
  )
  expect(writtenLines(written)[4]).toBe(
    '当前第 2 轮对话，尚未压缩 · 今天第 0 次新开对话，今天尚未压缩',
  )
  expect(writtenLines(written)[5]).toContain('建议:')
})

test('counts completed main-conversation compactions in the status line', async ($, on) => {
  let written = ''

  mock.clock(on, { now: PEAK_MONDAY })
  mock.env(on, { USERPROFILE: 'C:/Users/test' })
  mock.store(on)
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.id', () => ({ value: 's1' }))
  on('session.usage', () => ({ value: SESSION }))
  on('session.model', () => ({ value: 'deepseek-flash[1m]' }))
  on('session.turns', () => ({ value: 3 }))
  on('command.register', () => ({ value: { command: 'deepseek' } }))
  on('fs.write', (_, e) => {
    written = e.text
    return { value: undefined }
  })
  const inputMessages = [
    { role: 'user' as const, text: 'hi', toolUses: [] },
  ]
  const compacted = {
    messages: [{ role: 'user' as const, text: 'summary', toolUses: [] }],
    tokensBefore: 100_000,
    tokensAfter: 20_000,
  }
  on('session.compact', (_, e) =>
    e.trigger === 'manual' && e.instructions === 'skip'
      ? { skip: 'off' }
      : compacted)

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  expect(writtenLines(written)[4]).toContain('尚未压缩')
  expect(writtenLines(written)[4]).toContain('今天尚未压缩')

  await $.session.compact({ trigger: 'manual', messages: inputMessages })
  expect(writtenLines(written)[4]).toContain('当前已压缩 1 次')
  expect(writtenLines(written)[4]).toContain('今天累计压缩 1 次')

  await $.session.compact({ trigger: 'auto', messages: inputMessages })
  expect(writtenLines(written)[4]).toContain('当前已压缩 2 次')
  expect(writtenLines(written)[4]).toContain('今天累计压缩 2 次')

  // `precompute` only prepares a summary; it installs nothing to count.
  await $.session.compact({ trigger: 'precompute', messages: inputMessages })
  expect(writtenLines(written)[4]).toContain('当前已压缩 2 次')
  expect(writtenLines(written)[4]).toContain('今天累计压缩 2 次')

  // A vetoed compaction leaves the conversation as it is.
  await $.session.compact({
    trigger: 'manual',
    instructions: 'skip',
    messages: inputMessages,
  })
  expect(writtenLines(written)[4]).toContain('当前已压缩 2 次')
  expect(writtenLines(written)[4]).toContain('今天累计压缩 2 次')

  // A subagent's own transcript does not change the main context.
  await $.session.compact({
    trigger: 'auto',
    agentId: 'a1',
    messages: inputMessages,
  })
  expect(writtenLines(written)[4]).toContain('当前已压缩 2 次')
  expect(writtenLines(written)[4]).toContain('今天累计压缩 2 次')
})

test('measures output speed from the first streamed chunk to the response end', async ($, on) => {
  let written = ''
  const clock = mock.clock(on, { now: PEAK_MONDAY })

  mock.env(on, { USERPROFILE: 'C:/Users/test' })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.id', () => ({ value: 's1' }))
  on('session.usage', () => ({ value: SESSION }))
  on('session.model', () => ({ value: 'deepseek-flash[1m]' }))
  on('session.turns', () => ({ value: 1 }))
  on('command.register', () => ({ value: { command: 'deepseek' } }))
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('turn.complete', (_, e) => ({ text: e.answer }))
  on('fs.write', (_, e) => {
    written = e.text
    return { value: undefined }
  })
  on('turn.step', async function* () {
    // 1 s to the first streamed piece, then 2 s of generation.
    await clock.advance(1_000)
    yield { kind: 'text', ref: 1, index: 0, text: 'hi' }
    await clock.advance(2_000)
    yield { kind: 'stop', ref: 2, stopReason: 'end_turn', usage: USAGE }
    return {
      turnId: 't1',
      index: 0,
      answer: 'hi',
      toolUses: [],
      stopReason: 'end_turn',
      usage: USAGE,
    }
  })

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.turn.start({ text: 'hi', turnId: 't1' })
  expect(writtenLines(written)[3]).toContain('— tok/s')

  const stream = $.turn.step({
    turnId: 't1',
    index: 0,
    model: 'deepseek-flash',
    messageCount: 1,
  })
  for await (const chunk of stream) {
    expect(chunk.kind).toBeDefined()
  }
  await stream.result

  await $.turn.complete({
    answer: 'hi',
    durationMs: 3_000,
    isAborted: false,
    turnId: 't1',
    reason: 'answer',
    usage: USAGE,
  })

  // 500 output tokens over the 2 s of generation, not the 1 s wait.
  expect(writtenLines(written)[3]).toContain('250 tok/s')
})

test('reports last-turn thinking, answer and total timings', async ($, on) => {
  let written = ''
  const clock = mock.clock(on, { now: PEAK_MONDAY })

  mock.env(on, { USERPROFILE: 'C:/Users/test' })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.id', () => ({ value: 's1' }))
  on('session.usage', () => ({ value: SESSION }))
  on('session.model', () => ({ value: 'deepseek-flash[1m]' }))
  on('session.turns', () => ({ value: 1 }))
  on('command.register', () => ({ value: { command: 'deepseek' } }))
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('turn.complete', (_, e) => ({ text: e.answer }))
  on('fs.write', (_, e) => {
    written = e.text
    return { value: undefined }
  })
  on('turn.step', async function* () {
    await clock.advance(1_000)
    yield { kind: 'thinking', ref: 1, index: 0, text: 'plan' }
    await clock.advance(2_000)
    yield { kind: 'text', ref: 2, index: 1, text: 'hi' }
    await clock.advance(2_000)
    yield { kind: 'stop', ref: 3, stopReason: 'end_turn', usage: USAGE }
    return {
      turnId: 't1',
      index: 0,
      answer: 'hi',
      toolUses: [],
      stopReason: 'end_turn',
      usage: USAGE,
    }
  })

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.turn.start({ text: 'hi', turnId: 't1' })
  const stream = $.turn.step({
    turnId: 't1',
    index: 0,
    model: 'deepseek-flash',
    messageCount: 1,
  })
  for await (const chunk of stream) {
    expect(chunk.kind).toBeDefined()
  }
  await stream.result
  await $.turn.complete({
    answer: 'hi',
    durationMs: 5_000,
    isAborted: false,
    turnId: 't1',
    reason: 'answer',
    usage: USAGE,
  })

  // 1 s wait + 2 s thinking = 3 s thinking; 2 s text generation = 2 s answer.
  expect(writtenLines(written)[0]).toBe('当前状态：idle')
  expect(writtenLines(written)[2]).toBe(
    '上轮耗时：thinking 3s · answer 2s · tool 0s · total 5s',
  )
})

test('records the most recently invoked skill in the status state', async ($, on) => {
  let written = ''

  mock.clock(on, { now: PEAK_MONDAY })
  mock.env(on, { USERPROFILE: 'C:/Users/test' })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.usage', () => ({ value: SESSION }))
  on('session.model', () => ({ value: 'deepseek-flash[1m]' }))
  on('session.turns', () => ({ value: 0 }))
  on('command.register', () => ({ value: { command: 'deepseek' } }))
  on('skill.prompt', (_, e) => ({ text: e.text }))
  on('fs.write', (_, e) => {
    written = e.text
    return { value: undefined }
  })

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.skill.prompt({
    skill: 'strunk',
    text: 'body',
    frontmatter: {},
    source: 'userSettings',
  })

  const state = JSON.parse(written) as { lastSkill?: string }
  expect(state.lastSkill).toBe('strunk')
  expect(writtenLines(written)[0]).toBe('当前状态：idle')
})

test('shows a running MCP tool and adds its time to the turn total', async ($, on) => {
  let written = ''
  let snapshotDuring: { phase?: { kind?: string; name?: string } } = {}
  const clock = mock.clock(on, { now: PEAK_MONDAY })

  mock.env(on, { USERPROFILE: 'C:/Users/test' })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.usage', () => ({ value: SESSION }))
  on('session.model', () => ({ value: 'deepseek-flash[1m]' }))
  on('session.turns', () => ({ value: 1 }))
  on('command.register', () => ({ value: { command: 'deepseek' } }))
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('turn.complete', (_, e) => ({ text: e.answer }))
  on('fs.write', (_, e) => {
    written = e.text
    return { value: undefined }
  })
  on('tool.run', async () => {
    snapshotDuring = JSON.parse(written)
    await clock.advance(4_000)
    return { result: 'ok' }
  })

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.turn.start({ text: 'hi', turnId: 't1' })
  await $.tool.run({
    tool: 'mcp__rea__open_binary',
    tool_use_id: 'tu1',
    file_path: '/tmp/example.bin',
  })

  expect(snapshotDuring.phase?.kind).toBe('mcp')
  expect(snapshotDuring.phase?.name).toBe('rea/open_binary')
  expect(writtenLines(written)[0]).toBe('当前状态：thinking 0s')

  await $.turn.complete({
    answer: 'hi',
    durationMs: 4_000,
    isAborted: false,
    turnId: 't1',
    reason: 'answer',
    usage: USAGE,
  })
  expect(writtenLines(written)[0]).toBe('当前状态：idle')
  expect(writtenLines(written)[2]).toBe(
    '上轮耗时：thinking 0s · answer 0s · tool 4s · total 4s',
  )
  expect(writtenLines(written)[1]).toBe('上轮使用: MCP(rea/open_binary ×1)')
})

test('maps built-in tools and skills to live phases', async ($, on) => {
  let written = ''
  let during = ''

  mock.clock(on, { now: PEAK_MONDAY })
  mock.env(on, { USERPROFILE: 'C:/Users/test' })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.usage', () => ({ value: SESSION }))
  on('session.model', () => ({ value: 'deepseek-flash[1m]' }))
  on('session.turns', () => ({ value: 0 }))
  on('command.register', () => ({ value: { command: 'deepseek' } }))
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('turn.complete', (_, e) => ({ text: e.answer }))
  on('skill.prompt', (_, e) => ({ text: e.text }))
  on('fs.write', (_, e) => {
    written = e.text
    return { value: undefined }
  })
  on('tool.run', () => {
    const state = JSON.parse(written) as { lines?: string[] }
    during = state.lines?.[0] ?? ''
    return { result: 'ok' }
  })

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.turn.start({ text: 'hi', turnId: 't1' })
  await $.skill.prompt({
    skill: 'strunk',
    text: 'body',
    frontmatter: {},
    source: 'userSettings',
  })
  expect(writtenLines(written)[0]).toBe('当前状态：skill: strunk · 0s')
  await $.tool.run({
    tool: 'Edit',
    tool_use_id: 'tu-edit',
    file_path: '/tmp/example.py',
    old_string: 'a',
    new_string: 'b',
  })

  expect(during).toBe('当前状态：coding: Edit · 0s')

  await $.turn.complete({
    answer: 'done',
    durationMs: 1_000,
    isAborted: false,
    turnId: 't1',
    reason: 'answer',
    usage: USAGE,
  })
  expect(writtenLines(written)[1]).toBe('上轮使用: tool(Edit ×1) · skill(strunk ×1)')
})
