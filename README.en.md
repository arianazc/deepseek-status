<h1 align="center">DeepSeek Status</h1>

<p align="center">A seven-line status line plugin for Claude Code running on DeepSeek, showing live activity, last-turn usage and timings, model usage and current advice.</p>

<p align="center">
  English | <a href="README.md">简体中文</a>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/License-MIT-yellow.svg" alt="License: MIT">
  <img src="https://img.shields.io/badge/Node.js-18%2B-339933?logo=node.js&logoColor=white" alt="Node.js 18+">
  <img src="https://img.shields.io/badge/Claude%20Code-Plugin-6B57FF" alt="Claude Code Plugin">
</p>

<p align="center">
  <a href="#overview">Overview</a> · <a href="#status-line">Status line</a> · <a href="#install">Install</a> · <a href="#commands">Commands</a> · <a href="#pricing">Pricing</a>
</p>

---

## Overview

`deepseek-status` is a status line plugin for Claude Code running on DeepSeek. It keeps seven lines under the prompt:

- project and Git status;
- current live activity;
- tools, skills, MCP tools and server tools used in the previous turn;
- timings for the previous turn;
- model, context, cache, cost and output speed;
- turn and compaction counts for the current conversation and for today;
- current advice.

The plugin only observes the current session. It does not modify requests or store API keys. Status labels are currently in Chinese; tool, skill, MCP and timing fields use English.

## Status line

```text
example-project · main · 改动 3 · 待推送 1
当前状态：coding: Edit · 3s
上轮使用: tool(Edit ×3 · Read ×2) · skill(demo-skill ×1) · MCP(demo/tool ×1)
上轮耗时：thinking 18s · answer 9s · tool 1m42s · total 2m09s
deepseek-flash[1m] · 上下文 17% · 缓存 98% · ¥0.8179 · 182 tok/s
当前第 26 轮对话，尚未压缩 · 今天第 1 次新开对话，今天尚未压缩
建议: 继续当前会话
```

**Line 1: project and Git**

Built by `statusline.cjs` from the current working directory, Git state and plugin state:

- `example-project`: current working directory name.
- `main`: current Git branch; omitted outside a Git repository.
- `改动 3`: uncommitted changed files in the working tree (`git status --porcelain` lines).
- `待推送 1`: commits not yet pushed to the upstream branch; omitted when no upstream is configured.

**Line 2: current status**

Always starts with `当前状态：`, followed by the activity currently running:

| Display (after `当前状态：`) | Trigger |
| --- | --- |
| `idle` | Idle; nothing is running |
| `thinking 12s` | Model is thinking or waiting for the first streamed chunk |
| `answering 8s` | Model is streaming visible text or tool arguments |
| `coding: Edit · 3s` | Edit, Write or NotebookEdit is modifying files |
| `reading: Read · 2s` | Read is reading a file |
| `search: Grep · 1s` | Grep or Glob is searching local files |
| `web search: WebSearch · 2s` | WebSearch is running a web search |
| `web fetch: WebFetch · 2s` | WebFetch is fetching a page |
| `shell: Bash · 12s` | Bash or BashOutput is running a command |
| `subagent: Agent · 1m05s` | Agent or Task is running a subagent |
| `skill: demo-skill · 0s` | A skill is being invoked (Skill tool or `/skill-name`) |
| `MCP: demo/tool · 4s` | An MCP tool (`mcp__<server>__<tool>`, shown as `server/tool`) |
| `tool: CustomTool · 3s` | Any other built-in tool, shown by its raw name |
| `waiting: 权限确认` | Waiting for the user to approve a tool call |
| `waiting: 需要输入` | Waiting for user input |
| `waiting: 对话框打开` | A dialog is waiting for the user |
| `waiting: 等待确认目标` | Waiting for the user to confirm a goal |
| `waiting: 沙箱请求` | Waiting for sandbox approval |
| `waiting: 等待后台任务` | Waiting for a background task |

- A skill appears on line 2 only while it is being invoked; the most recent skill name is kept in plugin state for the `/deepseek` detail view.
- When several tools run in parallel, only the most recently started one is shown.
- Waiting states show no elapsed time; other phases show elapsed time.

**Line 3: concrete names used in the previous turn**

- Shows tools used by the main conversation in groups. Within a group, items are sorted by call count descending, then by first use; each item is `name ×calls`: `上轮使用: tool(Edit ×3 · Read ×2) · skill(demo-skill ×1) · MCP(demo/tool ×1)`.
- Group order is fixed as `tool` → `skill` → `MCP` → `server`; empty groups are omitted:
  - `tool(...)`: built-in tools by raw name (`Edit`, `Read`, `Bash`, `Grep`, `WebSearch`, `Agent`, and so on);
  - `skill(...)`: invoked skill names;
  - `MCP(...)`: MCP tools as `server/tool`;
  - `server(...)`: API-run server tools such as `web_search`.
- Shows `上轮使用: —` when no tools were used. Tools inside a subagent count only as `Agent` and are not listed separately.

**Line 4: timings for the previous turn**

- Always starts with `上轮耗时：`: `上轮耗时：thinking 18s · answer 9s · tool 1m42s · total 2m09s`; shows `上轮耗时：—` before the first completed turn.
- `thinking` includes the wait from request start to the first streamed chunk; `answer` is visible text generation time, including tool argument generation; `tool` is actual tool execution time, covering built-in, subagent and MCP tools; `total` is the wall-clock duration of the turn. Waiting for permission approval counts toward `total` but not the first three.

**Line 5**

- `deepseek-flash[1m]`: model serving the main session.
- `上下文 17%`: share of the effective context window in use.
- `缓存 98%`: cumulative prompt-cache hit rate for this session.
- `¥0.8179`: session cost in CNY, priced at the DeepSeek tier in effect when each request was sent.
- `182 tok/s`: output speed of the most recent main response, measured from the first streamed chunk to the end; shows `— tok/s` when no data is available.

**Line 6: current conversation and today, machine-wide**

- `当前第 26 轮对话`: cumulative user turns in this conversation; `当前已压缩 N 次` or `尚未压缩`: compactions completed in this conversation. Compaction does not add a turn.
- `今天第 N 次新开对话`: conversations first started today, by Beijing date. Every Claude Code session on the machine that loads this plugin shares this count, regardless of directory or terminal; `今天累计压缩 N 次` or `今天尚未压缩`: compactions completed today across those sessions, reset at midnight Beijing time.

**Line 7: current advice**

- Gives advice for the current state only (continue or run `/compact` first), without predicting turn counts.

Compaction never increases the conversation count or turn count. `/clear` starts a new session ID; the next question counts as a new conversation and the current-conversation counters reset, while today's global counts do not change. `--continue` and `--resume` keep the current conversation's counters and cost.

## Install

Requires Claude Code with plugin hooks and Node.js 18+ for the status line script.

```bash
claude --plugin-dir /path/to/deepseek-status
```

To load the plugin in every session, add the plugin directory to `CLAUDE_CODE_PLUGIN_DIRS`.

### Status line

Claude Code's built-in `$.ui.status` supports one line only, so the plugin writes state to a per-session file:

```text
~/.claude/deepseek-status/status-<session-id>.json
```

The native multi-line `statusLine` command reads that file. Add the following to your Claude Code settings:

```json
{
  "statusLine": {
    "type": "command",
    "command": "node \"/path/to/deepseek-status/statusline.cjs\"",
    "padding": 0
  }
}
```

No `refreshInterval` is set, so the status line is not polled. The plugin rewrites the state file at session start, on each new question, and when an answer finishes; Claude Code reads it on its own events. `statusline.cjs` reads only the local file, does not access the network, and does not read keys. The script validates the session ID so one window cannot display another window's state.

Before the plugin writes a state file, counts show `—` instead of a misleading `0`. If the plugin directory moves, update the path in `statusLine.command`.

The plugin does not store any keys. It reads only environment variables that Claude Code already uses.

## DeepSeek setup

Configure DeepSeek using its official Claude Code integration:

```bash
export ANTHROPIC_BASE_URL=https://api.deepseek.com/anthropic
export ANTHROPIC_AUTH_TOKEN=<your DeepSeek API key>
export ANTHROPIC_MODEL=deepseek-flash[1m]
export ANTHROPIC_DEFAULT_OPUS_MODEL=deepseek-flash[1m]
export ANTHROPIC_DEFAULT_SONNET_MODEL=deepseek-flash[1m]
export ANTHROPIC_DEFAULT_HAIKU_MODEL=deepseek-flash
export CLAUDE_CODE_SUBAGENT_MODEL=deepseek-flash
export CLAUDE_CODE_EFFORT_LEVEL=max
export CLAUDE_CODE_AUTO_COMPACT_WINDOW=786432
```

`CLAUDE_CODE_AUTO_COMPACT_WINDOW` sets the effective context window shown on line 5; without it, the model window is used. Claude Code keeps some room for output, so automatic compaction may trigger before the display reaches 100%.

## Calculation

- **Model**: current model of the main session. `claude-opus*` is displayed and priced as `deepseek-v4-pro` through DeepSeek's mapping; `claude-sonnet*` and `claude-haiku*` map to `deepseek-flash`.
- **Context**: input-side tokens from the last API response divided by the effective window.
- **Cache hit rate**: `cache_read_input_tokens / (input_tokens + cache_read_input_tokens + cache_creation_input_tokens)`, cumulative for the session; shows `—` before the first request.
- **Speed**: `output_tokens / generation time` for the most recent main response, measured from the first streamed chunk to the end. Subagent and compaction requests are excluded.
- **Cost**: each request is priced at the DeepSeek tier in effect when it was sent, then summed; subagent and compaction requests are included. Amounts are in CNY.
- **Resume**: the ledger lives in the plugin's `$.store`, keyed by session ID with the session start time as a fallback. `--continue` and `--resume` keep accumulating; `/clear` starts fresh.

### Compaction counting

- Manual `/compact`, automatic compaction and plugin-triggered compaction all count, provided compaction completes.
- `precompute` only prepares a summary without installing it, so it does not count. Skipped compactions do not count. A subagent compacting its own conversation does not affect the main context and does not count.
- The per-conversation count is stored with the ledger. The daily count is stored in the plugin's global store and resets by Beijing date. A compaction performed today in a conversation started yesterday counts toward today's global count, but that conversation still does not count as a new conversation today.
- Compactions that happened before the plugin loaded cannot be backfilled.

## Commands

### `/deepseek`

Shows model information, context and compaction counts, cache data, cumulative tokens, current price tier, account balance and a cost-saving suggestion. Balance and model data come from:

- `GET https://api.deepseek.com/models`
- `GET https://api.deepseek.com/user/balance`

The API key is read from `ANTHROPIC_AUTH_TOKEN` or `ANTHROPIC_API_KEY` and sent only to `api.deepseek.com` as set by `ANTHROPIC_BASE_URL`. It is not stored or printed. A network failure affects only the detail view, not the status line.

### `/deepseek advice`

Line 7 already gives advice for the current state without running a command; `/deepseek` repeats that advice at the end. For a detailed cost comparison, run:

```text
/deepseek advice
/deepseek advice 5
/deepseek advice 5 200k
```

The command compares continuing the current conversation, running `/compact`, and starting a new window. It shows the cost after 1, 3 and 10 more turns and the break-even turn count.

- First argument `5`: expected number of additional turns.
- Second argument `200k`: tokens a new window is expected to rebuild; when omitted, the estimate uses fixed overhead plus 5k for the first question.

Calculation details:

- Only input tokens are compared. Normal answer output is assumed equal across the three paths, so its price cancels out.
- Continuing uses the cache hit rate of the most recent main request.
- Fixed overhead for a new window or a compacted context comes from the `/context` breakdown (system prompt, tools, memory files, and so on).
- The "new window, first turn" estimate in `/deepseek` assumes the same task and that the new window must rebuild the current context, so it does not undercount re-reading.
- `/deepseek advice` estimates a new window from fixed overhead plus 5k for the first question by default. It does **not** include re-reading project files. If the new window will re-read many files, pass the actual estimate as the second argument, for example `200k`.
- Compaction adds one compaction request: current context as input plus an estimated 6k of summary output. The compacted context is estimated as fixed overhead plus 12k of summary and kept content.
- The first request in a new window is priced as a full cache miss. Later turns and post-compaction turns use the recent hit rate, assuming the context size stays roughly constant.
- The comparison reflects cost only; it does not judge whether old history is still useful. For the same task with a long context, `/compact` is usually better than starting a new window; start a new window when the task has actually changed.
- Cache hits, summary length and kept messages after compaction can vary, so the results are estimates.

Line 1 shows project and Git state; line 2 shows current status; line 3 lists tool, skill and MCP names used in the previous turn; line 4 shows last-turn timings; line 5 has five fixed fields: model, context, cache hit rate, cost and output speed; line 6 shows turn and compaction counts for the current conversation and today's global counts; line 7 gives current advice only (continue or run `/compact` first), without predicting turn counts. Use `/deepseek advice` for the longer comparison; the `/deepseek` detail view also shows skill and MCP context usage, the last-turn usage list, last-turn and session timings, and server tool records.

## Pricing

Unit: CNY per million tokens. Price tiers and holiday configuration are defined in `hooks/pricing.ts`.

| Model | Input (cache hit) | Input (cache miss) | Output |
| --- | ---: | ---: | ---: |
| deepseek-flash peak / off-peak | ¥0.04 / ¥0.02 | ¥2 / ¥1 | ¥8 / ¥4 |
| deepseek-v4-pro peak / off-peak | ¥0.30 / ¥0.15 | ¥9 / ¥4.5 | ¥27 / ¥13.5 |

DeepSeek peak hours are Beijing time, Monday to Friday, 09:00–12:00 and 14:00–18:00, excluding mainland China statutory holidays all day; all other hours are billed at half price. When the year changes or prices change, update the prices and holidays in `hooks/pricing.ts`.

## Known limits

- Requests made before the plugin loads are not backfilled; only requests observed after loading are counted.
- Cost covers the model requests the plugin observes: main conversation, subagents and compaction. Per-call DeepSeek Search / Fetch fees (¥5 per 1,000 calls) are not included, and internal Claude Code calls that bypass `turn.step` may be missed.
- Claude Code's built-in cost display uses Anthropic pricing; this plugin displays DeepSeek pricing.
- The plugin only observes; a status calculation failure does not block the conversation.
- Thinking, answer and tool durations are attributed by streamed chunk arrival times and affected by network jitter, with roughly 0.1 s accuracy. Waiting for permission approval counts toward total time but not thinking, answer or tool time.
- `skill` records only the most recent skill rather than a full list; `skill占用` comes from the skills category in the `/context` breakdown, not from the skill body loaded after invocation.

## Development

```bash
claude plugin test /path/to/deepseek-status
claude plugin validate /path/to/deepseek-status
```

## License

MIT. See [LICENSE](LICENSE).
