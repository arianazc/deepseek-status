#!/usr/bin/env node
/**
 * Custom statusLine: reads plugin state from ~/.claude/deepseek-status and
 * prepends project, git and skill information for the current session.
 */

const fs = require('fs')
const os = require('os')
const path = require('path')
const { execFileSync } = require('child_process')

const FALLBACK = [
  '状态加载中…',
  '当前第 — 轮对话，尚未压缩',
  '今天第 — 次新开对话，今天尚未压缩',
  '建议: 等待首轮请求',
].join('\n')

function stateFile(sessionId) {
  const base = path.join(os.homedir(), '.claude', 'deepseek-status')
  const safeId = String(sessionId || '').replace(/[^A-Za-z0-9_-]/g, '_')
  return path.join(base, safeId ? `status-${safeId}.json` : 'status.json')
}

function formatDuration(ms) {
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

function parseGitStatus(output) {
  const rows = String(output || '').split(/\r?\n/).filter(Boolean)
  const head = rows[0] && rows[0].startsWith('## ') ? rows[0].slice(3) : ''
  let branch = ''
  let upstream = false
  let ahead = 0

  if (head) {
    const noCommits = head.match(/^No commits yet on (.+)$/)
    if (noCommits) {
      branch = noCommits[1].trim()
    } else if (head.startsWith('HEAD (no branch)')) {
      branch = 'HEAD'
    } else {
      const [left, right] = head.split('...')
      branch = (left || '').trim()
      if (right !== undefined) {
        upstream = true
        const match = right.match(/ahead (\d+)/)
        if (match) ahead = Number(match[1])
      }
    }
  }

  return {
    branch,
    upstream,
    ahead: Number.isFinite(ahead) ? ahead : 0,
    changed: Math.max(0, rows.length - (head ? 1 : 0)),
  }
}

function gitInfo(cwd) {
  if (!cwd) return null
  try {
    const output = execFileSync(
      'git',
      ['status', '--porcelain=v1', '-b'],
      {
        cwd,
        encoding: 'utf8',
        timeout: 1500,
        stdio: ['ignore', 'pipe', 'ignore'],
        windowsHide: true,
      },
    )
    return parseGitStatus(output)
  } catch {
    return null
  }
}

function headerLine(payload, state) {
  const cwd =
    (typeof payload.cwd === 'string' && payload.cwd) ||
    (payload.workspace && typeof payload.workspace.current_dir === 'string'
      ? payload.workspace.current_dir
      : '') ||
    (payload.workspace && typeof payload.workspace.project_dir === 'string'
      ? payload.workspace.project_dir
      : '') ||
    process.cwd()
  const parts = []
  const project = path.basename(cwd || '')
  if (project) parts.push(project)

  const git = gitInfo(cwd)
  if (git) {
    if (git.branch) parts.push(git.branch)
    parts.push(`改动 ${git.changed}`)
    if (git.upstream) parts.push(`待推送 ${git.ahead}`)
  }

  return parts.join(' · ')
}

function dynamicLine(state) {
  const phase = state && state.phase
  if (!phase || typeof phase.since !== 'number') return null
  const baseMs =
    typeof phase.baseMs === 'number' && Number.isFinite(phase.baseMs)
      ? phase.baseMs
      : 0
  const elapsed = baseMs + Math.max(0, Date.now() - phase.since)

  if (phase.kind === 'thinking') return `当前状态：thinking ${formatDuration(elapsed)}`
  if (phase.kind === 'answering') return `当前状态：answering ${formatDuration(elapsed)}`
  if (phase.kind === 'waiting') return `当前状态：waiting: ${phase.name || '—'}`
  if (phase.kind === 'mcp') {
    return `当前状态：MCP: ${phase.name || '—'} · ${formatDuration(elapsed)}`
  }
  return `当前状态：${phase.label || 'tool'}: ${phase.name || '—'} · ${formatDuration(elapsed)}`
}

function printFor(payload) {
  const sessionId =
    typeof payload.session_id === 'string'
      ? payload.session_id
      : typeof payload.sessionId === 'string'
      ? payload.sessionId
      : ''

  try {
    const state = JSON.parse(fs.readFileSync(stateFile(sessionId), 'utf8'))
    const sameSession =
      !sessionId ||
      !state.sessionId ||
      state.sessionId === sessionId

    if (sameSession && Array.isArray(state.lines)) {
      const lines = state.lines.filter(line => typeof line === 'string')
      if (lines.length > 0) {
        const output = lines.slice()
        const live = dynamicLine(state)
        if (live) output[0] = live
        const header = headerLine(payload, state)
        if (header) output.unshift(header)
        process.stdout.write(output.join('\n'))
        return
      }
    }
  } catch {
  }

  process.stdout.write(FALLBACK)
}

let input = ''
process.stdin.setEncoding('utf8')
process.stdin.on('data', chunk => {
  input += chunk
})
process.stdin.on('end', () => {
  let payload = {}
  try {
    payload = JSON.parse(input)
  } catch {
    // No stdin (manual run): show the latest written state.
  }
  printFor(payload || {})
})
