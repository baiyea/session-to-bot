# stb 命令与本地文件存储设计

2026-12-08 · 待评审 · 基线 `c579f7a`。[配套实施计划](../plans/2026-12-08-stb-cli-jsonl.md)

## 使用者看到的变化

`stb` 是正式 CLI，沿用 Commander.js。第一段 `channel` 管消息平台、机器人、接入和绑定，`agents` 管 AI Agent 及其原会话。托盘、管理 HTTP 和终端把输入翻译为同一种结构化命令，常驻后台执行一次。示例：

```sh
stb agents session list --agent codex
stb channel robot list --platform feishu
stb channel bind --robot R1 --agent codex --session S1
stb channel binding list
stb channel message list --robot R1
```

所有平台默认使用 `~/.session-to-bot/`。配置及机器人凭据明文写入 `.session-to-bot.config.json`，渠道聊天和桥接投递进度写入 JSONL。Agent 通过自己的数据源提供原会话；用户直接在 Codex 或 Claude 中发送的消息继续留在原会话。管理 WebSocket 留给后续 Web 设计。

## 目录与依赖

```text
src/
  cli/                 main.ts 注册 Commander 命令；channel/、agents/ 翻译参数和结果
  tray/                菜单、桌面错误提示、调用系统浏览器
  web/                 app/ 页面与 HTTP；admin-session.ts 登录；server/ 管理 Next.js 子进程
  core/
    commands.ts        各入口共用的管理命令与响应
    models.ts          消息、绑定、会话、历史游标
    ports.ts           渠道、Agent、存储、管理页生命周期契约
    messages/          receive.ts → execute.ts → reply.ts；按 Agent 和会话串行调度
    backend/           启动、装配、绑定和接入管理；ipc/ 本机控制；storage/ JSON 与 JSONL
  channels/            dingtalk/、feishu/、weixin/ 实现平台收件、回包与确认
  agents/              codex/、claude/ 实现原会话查询、执行及可证明的恢复
  lib/                 路径、分段等通用工具；version.ts 继续位于 src 根目录
```

`core` 顶层契约只含类型。通用消息代码只依赖契约和通用工具。后台启动入口显式装配平台与文件存储；CLI、托盘、Web 的进程入口装配本机控制客户端。入口的业务代码面向控制契约。文件归属与进程归属可以不同：Web 子进程控制器由 `web/server/` 实现，由后台持有其生命周期。

```mermaid
flowchart LR
  IN["channels · 接收并解析"] --> R["core/messages/receive · 去重、保存绑定快照"]
  R --> E["execute · 按会话串行"]
  E -->|"通过 AgentPort 取得结果"| P["reply · 复核绑定与连接"]
  E -. "执行原会话" .-> A["agents"]
  P --> OUT["channels · 按原目标逐段发送"]
  R -. "入站" .-> J["core/backend/storage · 渠道 JSONL"]
  E -. "尝试与结果" .-> J
  P -. "分段回执" .-> J
```

### 托盘打开管理页

```mermaid
sequenceDiagram
  participant T as tray
  participant B as core/backend 与 ipc
  participant W as web/server
  participant H as web/app 与 admin-session
  T->>B: 确保后台在线，提交 openWeb
  B->>W: open()
  W->>H: 首次启动或恢复时探测 /api/ready
  W-->>B: 本机 URL 和新的一次性口令
  B-->>T: 返回 URL
  T->>H: 校验本机地址，打开默认浏览器
  H->>H: 清除 URL 片段，POST /api/bootstrap 换取 Cookie 和 CSRF
```

### CLI 与 Web 绑定机器人

```mermaid
flowchart TD
  C["cli/channel · 解析 bind 参数"] --> Q["core/commands · bind"]
  W["web/app · 确认机器人、会话和项目目录"] --> H["web/app/api/control · 鉴权、CSRF、解析请求"]
  H --> Q
  Q --> I["core/backend/ipc · 提交同一结构化命令"]
  I --> B["core/backend · 串行校验机器人、通道、原会话及待处理授权"]
  B --> S["storage · 原子保存一对一绑定"]
  S --> O["同一成功结果或错误码，由原入口呈现"]
  B -->|"校验失败"| O
```

相同绑定重复提交返回原 ID；机器人或会话已绑定其他对象时返回冲突。提交了 `expectedCwd` 就复核目录；提交了解绑的 `bindingId` 就复核绑定代次。Web 继续要求解绑带 ID。CLI 保留按机器人解绑的旧行为，提供显式 ID 供脚本防止误解绑。

## 管理命令表

以下列出目标命令。现状为基线的 6 个子命令及 20 种管理 HTTP 命令。HTTP 通过已有 `POST /api/control` 白名单，CLI 和托盘直接使用本机 IPC，每种入口保留自己的身份校验和错误展示。

| stb 命令 | 共用后台请求 | 现状与入口范围 |
|---|---|---|
| `start / stop / status [--json]`、`--version` | start、stop、status；版本亦可本地读 | CLI、托盘已有；HTTP 可控制已启动后台 |
| `web open / daemon shutdown` | openWeb、shutdown | 补 CLI；托盘已有打开和退出，退出额外关托盘 |
| `channel list / agents list` | capabilities | 补 CLI，分别投影 channels、agents |
| `channel robot list [--platform …]` | listRobots 或 status.robots | 补独立列表；HTTP 已能用 status |
| `channel robot test / save / app-id / retry-name` | testRobot、saveRobot、getRobotAppId、retryRobotName | 补 CLI；HTTP 已有，遵循渠道扫码限制 |
| `channel provision start / status / pin / retry / cancel / discard` | startProvisioning、provisioningStatus、submitProvisioningPin、retryProvisioning、cancelProvisioning、discardProvisioning | 补 CLI；HTTP 已有。请求 ID 串联操作 |
| `channel bind / unbind / binding list` | bind、unbind、listBindings | 迁入现有 bind、unbind，补列表；HTTP 已有 |
| `agents session list / show` | listWorkspaceSessions、getSessionWorkspace | 补按 Agent/会话直接查询；HTTP 已有 |
| `channel message list --robot …` | 按机器人读取消息历史的新请求；已有 listRobotMessages 接收会话键 | 后台在同一次读取中核验 robotId、bindingId 并分页；保留已有 HTTP 按会话查询 |
| 旧 `execution-mode --robot …` | listBindings、getSessionWorkspace | 建议保留为兼容命令；旧顶层 bind、unbind 及旧启动脚本作为兼容别名 |

`quiesce` 属于升级维护；`listChats`、默认 Agent 的 `listSessions` 保留原内部语义。浏览器登录和就绪探测仍用专有 HTTP 路由。终端可查询注册渠道与 Agent 的公开能力；机器人列表、状态、错误和命令输出只返回公开字段。

## 落盘格式

```text
~/.session-to-bot/
  .session-to-bot.config.json
  channel/<平台>/<机器人键>/chats/<聊天键>.jsonl
  channel/<平台>/<机器人键>/legacy.jsonl        仅转换旧库时，保存无法还原聊天 ID 的历史和去重键
```

`SESSION_TO_BOT_HOME` 继续支持隔离运行。机器人键与聊天键建议分别用原 ID 的 UTF-8 SHA-256 小写十六进制，以统一处理大小写、斜杠、Windows 保留名和超长 ID。记录保留原 ID；平台目录来自已验证的注册标识。运行时可创建锁、鉴权及原子替换用的临时文件。产品运行路径使用 JSON/JSONL，无 SQLite、AES 凭据文件或 Agent 历史副本。

下面的配置仅为虚构示例。渠道决定 credentials 对象的具体字段。`executionRevision` 沿用既有绑定版本。

```json
{
  "schemaVersion": 1,
  "robots": [{"id":"R1","channelId":"dingtalk","name":"示例机器人","account":"demo-account","credentials":{"appKey":"example","appSecret":"example-only"}}],
  "bindings": [{"id":"B1","robotId":"R1","session":{"agent":"codex","sessionId":"S1","cwd":"D:/Example"},"executionMode":"desktop-queue","executionRevision":0}],
  "pendingRegistrations": [],
  "channelState": {}
}
```

对于旧库中无法定位原聊天的历史，legacy.jsonl 保存原绑定、历史 ID、聊天显示名、方向、时间、发送状态及可证明的投递关联，标明聊天身份未知。查询可按已证实的绑定合并这些记录；按聊天过滤时单列未归属记录。历史或去重键不触发外发，缺少身份的在途任务须冻结。

配置保存身份与账户唯一性、绑定、已持久化的扫码预留及回执、每机器人游标和按绑定隔离的限时回复上下文。仅存内存的一次性 PIN 和临时登录口令继续按生命周期失效。既有 Agent 发现机制和微信启用开关沿用当前行为。配置的明文字段可供当前用户读取；公开响应、日志、验收报告使用脱敏视图。配置临时文件与主文件使用同样的用户访问范围。

下面六行展示一条普通渠道投递。示例使用虚构且缩短的长回复与分段，末行之后进程退出，只能确认第一段已提交。`seq` 是数据根内单调的事件序号，`deliveryId` 在接收时分配，此后保持稳定。时间为 Unix 毫秒，分段从 0 开始。

```jsonl
{"v":1,"seq":1,"at":1800000000000,"kind":"accepted","deliveryId":1,"channelId":"dingtalk","robotId":"R1","chatId":"C1","messageId":"M1","senderId":"U1","senderName":"小林","chatName":"项目群","text":"进展如何？","replyTarget":{"type":"group","id":"C1"},"binding":{"id":"B1","robotId":"R1","session":{"agent":"codex","sessionId":"S1","cwd":"D:/Example"},"executionMode":"desktop-queue","executionRevision":0}}
{"v":1,"seq":2,"at":1800000000010,"kind":"executionStarted","deliveryId":1,"attemptId":"A1","checkpoint":{"version":1,"clientUserMessageId":"A1","observeUntil":1800001800010}}
{"v":1,"seq":3,"at":1800000000300,"kind":"checkpoint","deliveryId":1,"attemptId":"A1","patch":{"queueItemId":"Q1"}}
{"v":1,"seq":4,"at":1800000000400,"kind":"resultSaved","deliveryId":1,"outcome":"completed","text":"第一段。第二段。"}
{"v":1,"seq":5,"at":1800000000410,"kind":"replyStarted","deliveryId":1}
{"v":1,"seq":6,"at":1800000000420,"kind":"submitted","deliveryId":1,"part":0,"text":"第一段。"}
```

普通渠道在整次发送前持久化 replyStarted，平台确认回调记录真实分段。微信在结果保存时确定分段，每段发送前另写 sendStarted。示例表达持久化边界，普通渠道的历史只展示入站和已提交段，微信继续展示待发及未知状态。为保留现有分页 API，历史条目有稳定的数值 ID，按 `(occurredAt,id)` 排序；已迁移条目保留旧 ID。历史查询增加 `listRobotHistory({robotId, expectedBindingId?, before?})`。后台在同一个快照中选定绑定、校验绑定并查询，返回 bindingId。后续页必须携带第一页的 bindingId，换绑返回 binding_changed；旧 Web 的按会话查询兼容原请求，也允许携带 expectedBindingId，Web 翻页采用该字段。

## 持久化与故障恢复

- **单写者。** 后台在打开存储前取得数据根的独占写权，IPC/UI/CLI 统一提交给它。锁持有者异常退出后由操作系统释放或验证进程身份后接管。配置写同目录临时文件、刷盘、原子替换。机器人、预留凭据、绑定等同一次配置更新一并提交。格式未知或中部损坏时报告路径和位置，停止写入并保留原件。
- **收件去重。** 以 `(robotId,messageId)` 跨聊天去重。单条 accepted 同时保存消息和绑定快照，无绑定写 ignored。完整一行持久化后方可确认平台收件；重投只确认既有记录。若微信回复上下文需要跨文件写入，先把该入站专属的上下文版本写配置，随后在 accepted 引用并激活；崩溃后孤立版本可回收，重投不会刷新窗口。整批有效入站均已提交后才持久化游标。
- **重启重放。** 按 seq 重放事件恢复状态，再按现有队列规则挑任务：held 阻断同一会话，恢复执行、撤销和重新就绪的回复优先于新 pending，同级按原投递 ID；解绑令执行中的任务进入撤销。到期的 pending、reply_ready、reply_waiting 置 expired。终止的半行只隔离并修复尾部，已完整的前缀保持；内部索引可以从文件重建。调用 Agent 前持久化 attemptId 与初始 checkpoint。Codex 保存后续队列标识，按同一关联查回；Claude 已启动却无确定结果时标为 uncertain。结果落盘后进入回包，重启后不会重新执行。
- **外部发送。** 钉钉和飞书用整次 replyStarted 防止重发，成功回调才写 submitted，中断后结束该次回复并标 uncertain。微信使用逐段 sendStarted 防止重发，微信仅在同绑定本人新消息重新激活窗口后补确定未尝试的后续段，未知段不重发。发送前仍复核绑定、连接和回复目标。
- **清理与查询。** 继续保留 90 天可见消息，压缩按聊天写临时文件并原子替换；未决任务和维持去重所需的最小标记单独保留。跨聊天重建时维持去重键、稳定历史游标及序号高水位；高水位可写入配置并预留号码段，允许空号。配置变更与日志追加共用写入顺序，已记录的任务始终使用其绑定快照。

## 升级和选择依据

旧版 Windows 默认根为 `%LOCALAPPDATA%/SessionToBot`，macOS 已使用目标根；旧 DB 为 `bridge.sqlite`，解密旧凭据需匹配的 `credentials.key`。建议在切换前使用独立离线转换工具读取停机快照并在目标根写入主配置作为最后的启用标记；SQLite 读取和旧凭据解密只存在于转换工具，工具与旧格式样本排除在新产品包以外。转换产物先写暂存区，校验通过再启用；旧库与密钥备份作为回滚依据。详细映射和切换条件见[实施计划](../plans/2026-12-08-stb-cli-jsonl.md)。

| 已讨论的方案 | 取舍与选择 |
|---|---|
| HTTP 调 CLI 子进程；各入口调用结构化命令 | 选后者。命令语义一致，各入口保留自身的认证与表现，常驻后台复用同一份校验 |
| 顶层分 application、bootstrap、infrastructure；通用逻辑集中到 core | 选后者。目录直接表达接收、执行、回包，具体平台行为留在 agents 和 channels |
| SQLite 与加密凭据；明文 JSON 配置和分渠道 JSONL | 用户选文件方案。相应承担锁、刷盘、去重、恢复、索引与升级校验 |
| 本地再建 agent 会话 JSONL；读取原生会话 | 选原生会话。渠道日志仅保存桥接执行与投递所需的关联、结果及状态 |

兼容别名、路径键编码、事件字段和离线转换工具是本设计给出的实现选择。发布验收需要验证 Windows/macOS 安装版、旧数据转换和隔离运行；真实平台收发按仓库既有授权边界单独记录。
