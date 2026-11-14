<h1 align="center">DeepSeek Status</h1>

<p align="center">Claude Code 接入 DeepSeek 时使用的七行状态栏插件，显示实时阶段、上轮使用与耗时、模型用量和当前建议。</p>

<p align="center">
  简体中文 | <a href="README.en.md">English</a>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/License-MIT-yellow.svg" alt="License: MIT">
  <img src="https://img.shields.io/badge/Node.js-18%2B-339933?logo=node.js&logoColor=white" alt="Node.js 18+">
  <img src="https://img.shields.io/badge/Claude%20Code-Plugin-6B57FF" alt="Claude Code Plugin">
</p>

<p align="center">
  <a href="#简介">简介</a> · <a href="#状态栏">状态栏</a> · <a href="#安装">安装</a> · <a href="#命令">命令</a> · <a href="#价格">价格</a>
</p>

---

## 简介

`deepseek-status` 是 Claude Code 通过 DeepSeek 接入时使用的状态栏插件，在输入区下方固定显示七行：

- 项目与 Git 状态；
- 当前实时状态；
- 上一轮使用过的工具、skill、MCP 与 server 工具；
- 上一轮结束后的耗时；
- 模型、上下文、缓存、费用与输出速度；
- 当前对话与今天全局的轮数、压缩次数；
- 当前状态建议。

插件只观测当前会话，不修改请求内容，不保存 API Key。状态标签当前为中文，工具、skill、MCP 与耗时字段使用英文。

## 状态栏

```text
example-project · main · 改动 3 · 待推送 1
当前状态：coding: Edit · 3s
上轮使用: tool(Edit ×3 · Read ×2) · skill(demo-skill ×1) · MCP(demo/tool ×1)
上轮耗时：thinking 18s · answer 9s · tool 1m42s · total 2m09s
deepseek-flash[1m] · 上下文 17% · 缓存 98% · ¥0.8179 · 182 tok/s
当前第 26 轮对话，尚未压缩 · 今天第 1 次新开对话，今天尚未压缩
建议: 继续当前会话
```

**第一行：项目与 Git**

由 `statusline.cjs` 根据当前工作目录、Git 状态与插件状态生成：

- `example-project`：当前工作目录名。
- `main`：当前 Git 分支；不在 Git 仓库中时省略。
- `改动 3`：工作区中未提交的改动文件数（`git status --porcelain` 的行数）。
- `待推送 1`：已提交但未推送到上游分支的提交数；未配置上游时省略。

**第二行：当前状态**

固定以 `当前状态：` 开头，后面显示当前正在执行的阶段：

| 显示（`当前状态：` 之后） | 触发场景 |
| --- | --- |
| `idle` | 空闲，没有正在执行的任务 |
| `thinking 12s` | 模型思考，或等待第一个流式片段 |
| `answering 8s` | 模型输出正文或工具参数 |
| `coding: Edit · 3s` | 调用 Edit、Write、NotebookEdit 修改文件 |
| `reading: Read · 2s` | 调用 Read 读取文件 |
| `search: Grep · 1s` | 调用 Grep、Glob 搜索本地文件 |
| `web search: WebSearch · 2s` | 调用 WebSearch 联网搜索 |
| `web fetch: WebFetch · 2s` | 调用 WebFetch 抓取网页 |
| `shell: Bash · 12s` | 调用 Bash、BashOutput 执行命令 |
| `subagent: Agent · 1m05s` | 调用 Agent、Task 运行子代理 |
| `skill: demo-skill · 0s` | 调用 skill（Skill 工具或 `/技能名`） |
| `MCP: demo/tool · 4s` | 调用 MCP 工具（`mcp__<server>__<tool>`，显示为 `server/tool`） |
| `tool: CustomTool · 3s` | 其他未归类的内置工具，显示原始工具名 |
| `waiting: 权限确认` | 等待用户批准工具调用 |
| `waiting: 需要输入` | 等待用户输入 |
| `waiting: 对话框打开` | 有对话框等待用户处理 |
| `waiting: 等待确认目标` | 等待用户确认目标 |
| `waiting: 沙箱请求` | 等待沙箱授权 |
| `waiting: 等待后台任务` | 等待后台任务响应 |

- skill 只在调用时显示在第二行；最近一次调用的 skill 名称保存在状态中，供 `/deepseek` 详情查看。
- 多个工具并行执行时，只显示最近开始的一个。
- 等待类状态不显示耗时，其余阶段显示已用时间。

**第三行：上一轮使用过的具体名称**

- 按组显示上一轮主会话用到的工具，组内按调用次数从多到少排序，次数相同按首次使用顺序排列；括号内为“名称 ×调用次数”：`上轮使用: tool(Edit ×3 · Read ×2) · skill(demo-skill ×1) · MCP(demo/tool ×1)`。
- 组顺序固定为 `tool` → `skill` → `MCP` → `server`，没有用到的组整体省略：
  - `tool(...)`：内置工具，显示原始工具名（`Edit`、`Read`、`Bash`、`Grep`、`WebSearch`、`Agent` 等）；
  - `skill(...)`：调用的 skill 名称；
  - `MCP(...)`：MCP 工具，显示为 `server/tool`；
  - `server(...)`：API 服务端执行的工具（如 `web_search`）。
- 没有使用过工具时显示 `上轮使用: —`；子代理内部的工具只计为 `Agent`，不单独列出。

**第四行：上一轮结束后的耗时**

- 固定以 `上轮耗时：` 开头：`上轮耗时：thinking 18s · answer 9s · tool 1m42s · total 2m09s`；尚未完成过一轮时显示 `上轮耗时：—`。
- `thinking` 包含请求发出到第一个流式片段到达的等待时间；`answer` 是正文输出时间，工具参数生成也计入；`tool` 是工具实际执行耗时，包含内置工具、子代理与 MCP 工具；`total` 是本轮实际耗时。等待权限确认的时间计入 `total`，不计入前三项。

**第五行**

- `deepseek-flash[1m]`：主会话当前使用的模型。
- `上下文 17%`：有效上下文窗口的占用比例。
- `缓存 98%`：本会话累计的 prompt 缓存命中率。
- `¥0.8179`：本会话费用（人民币），每个请求按发送时的 DeepSeek 价格档位计价。
- `182 tok/s`：最近一次主会话响应的输出速度，从第一个流式片段计算到响应结束；没有数据时显示 `— tok/s`。

**第六行：当前对话与今天全局**

- `当前第 26 轮对话`：当前对话累计的用户提问轮数；`当前已压缩 N 次` 或 `尚未压缩`：当前对话完成的压缩次数。压缩不增加轮数。
- `今天第 N 次新开对话`：今天首次启动的对话数，按北京时间换日。同一台机器上，所有加载本插件的 Claude Code 会话共用一个计数，不区分目录和终端；`今天累计压缩 N 次` 或 `今天尚未压缩`：今天全局完成的压缩次数，北京时间零点清零。

**第七行：当前建议**

- 只给出针对当前状态的建议（继续或先 `/compact`），不预测轮数。

压缩不会增加对话数或轮数。`/clear` 会换一个新的会话 ID，下一次提问算一次新开对话，当前对话的计数归零；今天的全局计数不变。`--continue` 与 `--resume` 会保留当前对话的计数和费用。

## 安装

需要支持插件 hooks 的 Claude Code，以及 Node.js 18+（用于状态栏脚本）。

```bash
claude --plugin-dir /path/to/deepseek-status
```

希望每个会话自动加载时，把插件目录加入 `CLAUDE_CODE_PLUGIN_DIRS`。

### 状态栏

Claude Code 自带的 `$.ui.status` 只支持单行，因此插件把状态写入每个会话自己的文件：

```text
~/.claude/deepseek-status/status-<session-id>.json
```

再通过原生的多行 `statusLine` 命令读取。在 Claude Code 设置中加入：

```json
{
  "statusLine": {
    "type": "command",
    "command": "node \"/path/to/deepseek-status/statusline.cjs\"",
    "padding": 0
  }
}
```

未设置 `refreshInterval`，状态栏不会定时轮询。插件在会话启动、每次新提问和每轮回答结束时重写状态文件，Claude Code 在自身事件中读取。`statusline.cjs` 只读取本地文件，不访问网络，也不读取密钥。脚本会校验会话 ID，避免一个窗口显示另一个窗口的状态。

插件尚未写入文件时，计数显示 `—`，不显示容易误判的 `0`。插件目录移动后，需要同步修改 `statusLine.command` 中的路径。

插件不保存任何密钥，只读取 Claude Code 已经在用的环境变量。

## DeepSeek 接入

按 DeepSeek 官方的 Claude Code 接入方式配置：

```bash
export ANTHROPIC_BASE_URL=https://api.deepseek.com/anthropic
export ANTHROPIC_AUTH_TOKEN=<你的 DeepSeek API Key>
export ANTHROPIC_MODEL=deepseek-flash[1m]
export ANTHROPIC_DEFAULT_OPUS_MODEL=deepseek-flash[1m]
export ANTHROPIC_DEFAULT_SONNET_MODEL=deepseek-flash[1m]
export ANTHROPIC_DEFAULT_HAIKU_MODEL=deepseek-flash
export CLAUDE_CODE_SUBAGENT_MODEL=deepseek-flash
export CLAUDE_CODE_EFFORT_LEVEL=max
export CLAUDE_CODE_AUTO_COMPACT_WINDOW=786432
```

`CLAUDE_CODE_AUTO_COMPACT_WINDOW` 决定第五行显示的有效上下文窗口；不设置时使用模型窗口。Claude Code 会为输出保留余量，因此自动压缩不一定出现在 100%。

## 计算口径

- **模型**：主会话当前模型。`claude-opus*` 按 DeepSeek 的映射显示和计价为 `deepseek-v4-pro`；`claude-sonnet*`、`claude-haiku*` 映射为 `deepseek-flash`。
- **上下文**：最后一次 API 响应输入侧的 token 数除以有效窗口。
- **缓存命中率**：`cache_read_input_tokens / (input_tokens + cache_read_input_tokens + cache_creation_input_tokens)`，按会话累计；第一次请求前显示 `—`。
- **速率**：最近一次主响应输出 `output_tokens / 生成耗时`，从第一个流式片段计算到结束。子代理与压缩请求不计。
- **费用**：每个请求按发送时的 DeepSeek 档位计价后累计，包含子代理与压缩请求，以人民币计价。
- **续接**：账本保存在插件的 `$.store` 中，按会话 ID 存储，首次启动时间作为兜底。`--continue` 与 `--resume` 继续累计，`/clear` 重新开始。

### 压缩次数

- 主动 `/compact`、自动压缩、插件触发的压缩都计入，前提是压缩完成。
- `precompute` 只准备摘要、不安装结果，不计入；被跳过的压缩不计入；子代理压缩自己的会话不影响主上下文，也不计入。
- 当前对话的次数随账本保存。今天的全局次数保存在插件的全局 store 中，按北京日期清零。今天在昨天开始的对话中执行压缩，会计入今天的全局次数，但该对话仍不算今天新开的。
- 插件加载之前发生的压缩无法回填。

## 命令

### `/deepseek`

显示模型信息、上下文与压缩次数、缓存数据、累计 token、当前价格档位、账户余额与一条省钱建议。余额和模型目录来自：

- `GET https://api.deepseek.com/models`
- `GET https://api.deepseek.com/user/balance`

API Key 从 `ANTHROPIC_AUTH_TOKEN` 或 `ANTHROPIC_API_KEY` 读取，只发送到 `ANTHROPIC_BASE_URL` 指向的 `api.deepseek.com`，不保存、不打印。网络失败只影响详情显示，不影响状态栏。

### `/deepseek advice`

第七行已经根据当前状态给出建议，无需手动执行命令；`/deepseek` 末尾也会重复该建议。需要查看具体成本对比时执行：

```text
/deepseek advice
/deepseek advice 5
/deepseek advice 5 200k
```

命令会对比继续当前会话、`/compact`、新开窗口三种方式，并给出继续 1、3、10 轮的成本与成本持平所需轮数。

- 第一个参数 `5`：预计还要继续 5 轮。
- 第二个参数 `200k`：新窗口预计需要重建 20 万 tokens 的上下文；不填时按固定开销加首问 5k 估算。

计算方式：

- 只比较输入 token。三种方式的普通回答输出假设相同，价格互相抵消。
- 继续当前会话按最近一次主请求的缓存命中率估算。
- 新窗口与压缩后的固定开销取自 `/context` 的 breakdown（系统提示、工具、记忆文件等）。
- `/deepseek` 中的“新开首轮”按同一任务、新窗口需要重建当前上下文估算，避免低估重读成本。
- `/deepseek advice` 的新窗口默认按固定开销加首问 5k 估算，**不包含重新读取项目文件**。如果新窗口会重读很多文件，使用第二个参数给出实际数字，例如 `200k`。
- 压缩额外计算一次压缩请求：当前上下文作为输入，加上估算的 6k 摘要输出。压缩后的上下文按固定开销加 12k 摘要与保留内容估算。
- 新窗口首轮按全缓存未命中计价；之后的轮次与压缩后的轮次按最近命中率计算，并假设上下文大小基本不变。
- 比较只反映成本，不判断旧历史是否仍有价值。同一任务、上下文很长时，`/compact` 通常比新开窗口合适；任务确实改变时再优先新开。
- 压缩后的缓存命中、摘要长度与保留消息数会有波动，因此结果是估算值。

状态栏第一行是项目与 Git 状态；第二行是当前状态；第三行是上一轮使用过的工具、skill 与 MCP 名称；第四行是上一轮耗时；第五行固定五项：模型、上下文、缓存命中率、费用、输出速度；第六行是当前对话的轮数、压缩次数与今天的全局计数；第七行只给出当前建议（继续或先 `/compact`），不预测轮数。需要查看较长对比时使用 `/deepseek advice`；`/deepseek` 详情还会显示 skill 与 MCP 的上下文占用、上轮使用列表、上轮与会话累计耗时以及 server tool 记录。

## 价格

单位：人民币元 / 百万 tokens。价格档位与节假日配置位于 `hooks/pricing.ts`。

| 模型 | 输入（缓存命中） | 输入（未命中） | 输出 |
| --- | ---: | ---: | ---: |
| deepseek-flash 高峰 / 空闲 | ¥0.04 / ¥0.02 | ¥2 / ¥1 | ¥8 / ¥4 |
| deepseek-v4-pro 高峰 / 空闲 | ¥0.30 / ¥0.15 | ¥9 / ¥4.5 | ¥27 / ¥13.5 |

DeepSeek 高峰时段为北京时间周一至周五 09:00–12:00、14:00–18:00，中国大陆法定节假日全天除外；其余时间按半价计费。跨年或调价后，需要更新 `hooks/pricing.ts` 中的价格与节假日。

## 已知边界

- 插件加载之前的请求不会回填，只统计加载之后观察到的请求。
- 费用覆盖插件看到的模型请求：主会话、子代理、压缩。DeepSeek Search / Fetch 的按次费用（¥5 / 1,000 次）未计入；Claude Code 内部绕过 `turn.step` 的调用也可能漏计。
- Claude Code 自带的成本栏使用 Anthropic 价格，本插件显示 DeepSeek 价格。
- 插件只做观测；状态计算失败不会阻挡对话。
- 思考、回答、工具耗时按流式片段到达时间归属，受网络抖动影响，精度约为 0.1 秒；等待权限确认的时间计入总耗时，不计入思考、回答或工具。
- `skill` 只记录最近一次，不累计完整列表；`skill占用` 来自 `/context` 的技能列表分类，不是调用后读入的技能正文。

## 开发

```bash
claude plugin test /path/to/deepseek-status
claude plugin validate /path/to/deepseek-status
```

## 许可

MIT，见 [LICENSE](LICENSE)。
