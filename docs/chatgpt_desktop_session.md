# 独立 Node.js 读写 Desktop 原会话的可行性验证

2026-12-03 在 macOS 实测通过。与托盘后台相同的 Node.js 运行时，可以通过本机 Codex App Server 列出当前项目的会话，并从已有会话读出最终回复。此项作为备用能力记录，产品尚未接入。

## 测试环境

- 在仓库根目录 `/Users/zeelin/WorkCode/session-to-bot` 单独启动安装版随包的 Node.js `v24.22.3`。用 `env -i` 清空继承环境，只传入当前用户的 `HOME`、临时目录和系统 `PATH`，使用该用户默认的 Codex 数据目录。
- 检查 Node.js 中的 `globalThis.tools?.mcp__codex_app__list_threads` 和 `globalThis.tools?.mcp__codex_app__read_thread`，两者的类型都是 `undefined`。这说明普通 Node.js 进程没有 Desktop 会话内注入的这两个函数。本次测试没有调查其他宿主接口。
- Node.js 复用项目的 [openAppServer](../src/agents/codex/app-server.ts) 和 [initializeCodex](../src/agents/codex/agent.ts)，以子进程启动 ChatGPT.app 内置的 Codex CLI `0.169.0-alpha.11.1`，参数为 `app-server --listen stdio://`。所有查询走子进程标准输入输出，无需 SSH 或托盘管理服务。

## 查询步骤和结果

| 步骤 | 请求和校验 | 实际结果 |
| --- | --- | --- |
| 列出当前项目 | `thread/list` 传入仓库根目录作为 `cwd`，限定当前账号、未归档会话和项目现用的来源类型。每页 3 条，按 `nextCursor` 翻页，对每条结果核对 `cwd` | 共 2 页、4 个不同的会话 ID，包含「会话测试」 |
| 验证目录筛选 | 保持其他条件相同，将 `cwd` 换成仓库内一个无会话的子目录 | 0 条 |
| 确认读取目标 | 在枚举结果中匹配已知 UUID 和标题，再用 `thread/read`、`includeTurns: false` 核对 ID 和目录 | 「会话测试」，`01a20b77-a0a2-78e1-bda3-bd237de4a48d` |
| 读取实际回复 | 调用 `thread/turns/list`，按倒序取 1 轮，`itemsView: "full"`。提取最终助手消息并与上次编号逐字比较 | 轮次 `01a23a08-98d0-75d3-97ee-2ea7d9f8407f` 已完成，读回 `STB-DESKTOP-K3NSO5NT` |

测试只读取目标会话历史，没有发送消息、续接会话或启动新轮次。独立进程在查询完成后关闭了自己的 App Server 并等待子进程退出。

## 复验入口

在仓库根目录使用已有的 Node 构建产物。独立进程的启动命令如下，探针 JavaScript 从标准输入传入。

```sh
env -i HOME="$HOME" TMPDIR="$TMPDIR" PATH=/usr/bin:/bin \
  '/Applications/SessionToBot.app/Contents/Resources/app/runtime/node' --input-type=module
```

下面是复验用的最小查询。测试编号来自上一次 Desktop 跨会话测试。按已知轮次 ID 核对回复，因此以后「会话测试」有新消息时仍可复验。

```js
import assert from 'node:assert/strict'
import { openAppServer } from './dist/agents/codex/app-server.js'
import { initializeCodex } from './dist/agents/codex/agent.js'

const cwd = process.cwd()
const threadId = '01a20b77-a0a2-78e1-bda3-bd237de4a48d'
const turnId = '01a23a08-98d0-75d3-97ee-2ea7d9f8407f'
const cli = '/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex'
const rpc = openAppServer(cli)
try {
  await initializeCodex(rpc)
  let cursor = null
  let found = false
  do {
    const page = await rpc.request('thread/list', {
      cwd, cursor, limit: 3, archived: false, currentAccountOnly: true,
      sourceKinds: ['cli', 'vscode', 'appServer', 'unknown'],
    })
    assert.ok(page.data.every(thread => thread.cwd === cwd))
    found = page.data.some(thread => thread.id === threadId && thread.name === '会话测试')
    cursor = page.nextCursor
  } while (!found && cursor)
  assert.ok(found, '当前项目列表未找到目标会话')

  const { thread } = await rpc.request('thread/read', { threadId, includeTurns: false })
  assert.equal(thread.cwd, cwd)
  cursor = null
  let turn
  do {
    const page = await rpc.request('thread/turns/list', {
      threadId, cursor, limit: 1, sortDirection: 'desc', itemsView: 'full',
    })
    turn = page.data.find(row => row.id === turnId)
    cursor = page.nextCursor
  } while (!turn && cursor)
  assert.ok(turn, '未找到验收轮次')
  const reply = turn.items.find(item => item.type === 'agentMessage' && item.phase === 'final_answer')
  assert.equal(reply?.text, 'STB-DESKTOP-K3NSO5NT')
  console.log(reply.text)
} finally {
  rpc.close()
  await rpc.waitForExit()
}
```

## 适用范围

本次验证覆盖同一 macOS 用户、同一本机 Codex 数据目录，以及工作目录与仓库根目录完全一致的会话。App Server 的 `cwd` 精确匹配与 Desktop 的 `projectId` 分组是两种口径。子目录、关联 worktree、归档会话及其他平台均未纳入本次验收。

若以后接入机器人，建议从绑定记录取得项目目录，每次读正文前重新核对目标 ID 和目录。`thread/list` 的目录条件只筛选列表，后续读取方法接受会话 ID。本次没有把会话查询或正文开放给钉钉。

## 2026-12-03 · 向已打开的原会话发消息

**通过。** 独立 Node.js 进程向原「会话测试」提交一条消息。日常 Desktop 的同一窗口自动显示了输入和回复，发送进程随后从对应轮次读回相同回复。以下为北京时间。

| 时间 | 观察点 | 结果 |
| --- | --- | --- |
| 12:12:52 | 投递前，对 Desktop 窗口正文做 OCR | 标题为「会话测试」，输入和回复编号均未出现 |
| 12:13:09.564 | 独立进程调用一次 `thread/queue/add` | 队列返回提交回执，回执中的消息关联 ID 与请求一致 |
| 12:13:12 | 同一窗口首次识别到输入 | `STB-IN-43837949` 出现一次，回复编号仍未出现 |
| 12:13:14 | 同一窗口首次识别到回复 | 输入编号和 `STB-OUT-43837949` 各出现一次 |
| 12:13:14.581 | 发送进程按消息关联 ID 查询原会话 | 轮次已完成，含一条匹配请求原文的用户消息和一条最终回复，回复为 `STB-OUT-43837949` |

发送前仅导航一次，打开原会话 `01a20b77-a0a2-78e1-bda3-bd237de4a48d`。从基线到看到回复，观察器持续采样日常 ChatGPT Desktop（PID `25961`）的同一窗口（ID `93708`），只截图识别，没有刷新、切换或重开。测试消息要求将编号中的 `IN` 改为 `OUT`，输入正文没有包含完整的回复编号，因此两个标记可以分别判定。

发送进程沿用上文的随包 Node.js 和 stdio App Server。以 `initializeCodex(rpc, true)` 初始化，再通过 `thread/read` 核对会话 ID、标题和项目目录。入队时传入随机 `clientUserMessageId`，随后轮询 `thread/turns/list`，用用户消息的 `clientId` 匹配本次投递，再取同轮次的 `final_answer`。本次关联 ID 为 `9ac3fba8-fc65-459f-aef7-321372b1cad3`，队列项为 `01a23a1b-2e3b-7a81-a387-e2d58050a930`，完成轮次为 `01a23a1b-371a-7df3-99c6-7c7424318be6`。读回成功后关闭测试子进程。

本次覆盖的是同一 macOS 用户、日常 Desktop 已打开原会话、发送一条固定验收消息的场景。钉钉桥接、未加载会话的唤起和跨重启的执行权限均未在本轮测试。此路径仅作为备用方案，未接入托盘或修改现有绑定。

## 2026-12-03 · 切离原会话后的后台投递

**后台执行和重开可见性通过，冷唤起尚未验证。** 日常 Desktop 主窗口切到另一条会话超过 5 分钟后，独立 Node.js 进程只提交了一条编号消息。打开原「会话测试」之前就已从同一轮读回回复。执行期间主窗口一直停留在其他会话。以下为北京时间。

| 时间 | 核对点 | 实测结果 |
| --- | --- | --- |
| 12:15:24 至 12:20:42 | 切离原会话，检查窗口、Desktop 会话状态和写锁 | 窗口 ID 为 `93708`，两次基线采样均未显示目标标题或新编号。发送前 Desktop 报告 `idle`，原后台 PID `26448` 仍持有目标会话写锁 |
| 12:20:49.308 | 独立进程通过 `thread/queue/add` 提交一次 | 请求携带独立的 `clientUserMessageId`，队列回执匹配。输入要求把 `STB-IN-33847726` 的 IN 改为 OUT |
| 12:20:55.034 | 通过 `thread/turns/list` 按关联 ID 读回 | 同一已完成轮次中只有一条用户输入和一条最终回复 `STB-OUT-33847726`。此时持锁 PID 仍为 `26448` |
| 12:20:49 至 12:20:56 | 连续采样主窗口 | 12 次采样均未识别到目标会话标题或两个编号，后台完成回复时窗口没有自动跳转 |
| 12:21:25 | 主动打开原会话后检查窗口正文 | 先调用 Desktop 导航，OCR 尚未识别到目标标题。随后用 ChatGPT.app 打开原会话深链，窗口 `93708` 显示「会话测试」，输入和回复编号各识别到一次。期间没有刷新或重发 |

原会话 ID 为 `01a20b77-a0a2-78e1-bda3-bd237de4a48d`。本次消息关联 ID 为 `6b2742e3-9abe-4103-b879-023c6edffbcb`，队列项为 `01a23a22-321b-71f1-82e9-5535261e0310`，完成轮次为 `01a23a22-3bfd-7480-930e-dd2c529f5482`。

这次投递没有调用 `thread/resume` 或使用 `--resume`。若要判断单纯入队能否唤起已卸载的原会话，下一次应在发送前同时确认 Desktop 报告 `notLoaded` 且没有进程持有该会话的写锁，再重复一次相同流程。本次保留了日常 Desktop 进程、配置和现有桥接实现。

## 2026-12-03 · 主动卸载后的冷唤起

**冷态下仅入队，2 分钟内未执行。应用侧显式续接后，原消息执行成功，Desktop 重开可见。** 本轮仅提交一条消息。归档用于准备测试条件，日常投递无需先归档。

### 哪一端能释放写锁

12:24 切离原「会话测试」后，至 13:29 Desktop 仍报告 `idle`，后台 PID `26448` 持有写锁。按用户要求停止等待，改用临时归档并立即恢复。自然卸载的耗时和结果未验证。下表区分了三个实际操作。

| 操作方 | 操作前的写锁 | 归档与恢复结果 |
| --- | --- | --- |
| Desktop 会话工具 | Desktop 持锁 | 成功释放，恢复后原 ID 保留，状态为 `notLoaded` |
| 安装版 SessionToBot 模块，投递前 | 无持锁进程 | `thread/archive` 和 `thread/unarchive` 成功，原 ID 在未归档列表中，仍为 `notLoaded` |
| 安装版 SessionToBot 模块，重开并切离后 | Desktop 持锁 | `thread/archive` 返回 `CodexActiveWriterError`。复查原会话仍在未归档列表 |

因此，本轮最初的写锁由 Desktop 自己释放。独立应用侧归档无法释放 Desktop 已持有的写锁。应用侧测试使用 `/Applications/SessionToBot.app/Contents/Resources/app/` 下的 `runtime/node` 和 `dist/agents/codex/` 中的 `openAppServer`、`initializeCodex`，通过临时脚本运行。托盘菜单和日常桥接没有接入该操作。

### 单条消息的执行与显示

以下为北京时间。发送前核对原会话 ID、项目目录、标题、空队列、Desktop 的 `notLoaded` 状态，以及无人持锁。两个独立进程分别负责投递并观察、显式续接。后者仅在原消息仍是唯一队列项且无人持锁时调用 `thread/resume`，模型请求使用进程级临时代理 `127.0.0.1:7890`。

| 时间 | 操作或观察 | 结果 |
| --- | --- | --- |
| 13:31:04.393 | 调用一次 `thread/queue/add` | 输入要求把 `STB-IN-98857956` 中的 IN 改为 OUT |
| 13:33:05.252 | 原会话保持关闭，累计采样 68 次 | 消息仍在队列，无持锁进程、无匹配轮次。随后 Desktop 再次报告 `notLoaded` |
| 13:33:27.203 | 应用侧调用 `thread/resume`，仅传入原 ID 和 `excludeTurns: true` | 临时 App Server PID `90107` 获得写锁，消费原队列项。没有再次入队或调用 `turn/start` |
| 13:33:34 至 13:33:36 | 续接进程完成后退出，投递进程独立读回 | 写锁释放。同一轮次为 `completed`，只有一条匹配的用户输入和一条最终回复 `STB-OUT-98857956` |
| 13:33:43 至 13:34:09 | 用随包 Node.js 打开原会话深链 | Desktop 后台重新持锁。首次导航后窗口 OCR 未识别到目标标题，再次打开同一链接后标题和两个编号均可见，各编号出现一次 |

原会话 ID 为 `01a20b77-a0a2-78e1-bda3-bd237de4a48d`，消息关联 ID 为 `ac431895-8745-4060-acf0-865d40795fa0`，队列项为 `01a23a62-8348-7a60-a4cb-cc07da524e39`，完成轮次为 `01a23a64-b871-7962-a1e0-a99a59cfc81c`。

独立观察进程曾短暂读到 `interrupted`，随后同一轮次变为 `completed`。判断结果时应按消息关联 ID 持续核对，避免重复投递。作为储备，已有 Desktop 持锁时可沿用队列，无人持锁时可尝试显式续接。实际接入前仍需验证写锁竞争和执行权限约束。本轮只处理固定测试文本，未改现有实现、绑定或全局配置。
