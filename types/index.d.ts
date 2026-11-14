/** One main-loop request, kept to predict the next request's cache hit rate. */
export type DeepSeekRequest = {
  at: number
  model: string
  inputTokens: number
  cacheReadTokens: number
  cacheCreationInputTokens: number
  outputTokens: number
  costCny: number
  /** Output speed from first streamed chunk to response end, in tokens/s; absent before measured. */
  tokensPerSecond?: number
}

/**
 * Plugin-held session state. `startedAt` (engine session start) detects `/clear`
 * or resume without `session.start`; token counts are the API's counts summed over requests.
 */
export type DeepSeekLedger = {
  startedAt: number
  sessionId?: string
  requests: number
  inputTokens: number
  cacheReadTokens: number
  cacheCreationInputTokens: number
  outputTokens: number
  costCny: number
  /** Main-conversation compactions completed this session; missing means zero. */
  compactions?: number
  lastMain?: DeepSeekRequest | null
}

declare module 'claude-code' {
  interface PluginState {
    'deepseek-status': {
      ledger: DeepSeekLedger | null
    }
  }
}
