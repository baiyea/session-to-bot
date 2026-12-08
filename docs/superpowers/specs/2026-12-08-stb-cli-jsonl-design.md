# stb 命令与本地文件存储设计

2026-12-08 · 待评审 · 基线 `c579f7a`。[配套实施计划](../plans/2026-12-08-stb-cli-jsonl.md)

## 首版使用方式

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
  web/client/          React 页面、图标、样式与 Vite 浏览器入口
  web/server/          Hono 本机 HTTP 服务、登录会话、IPC 转发与子进程生命周期
  core/
    commands.ts        各入口共用的管理命令与响应
    models.ts          消息、绑定、会话、历史游标
    ports.ts           渠道、Agent、存储、管理页生命周期契约
    messages/          receive.ts → execute.ts → reply.ts；按 Agent 和会话串行调度
    backend/           启动、装配、绑定和接入管理；ipc/ 本机控制；storage/ JSON 与 JSONL
  channels/            dingtalk/、feishu/、weixin/ 实现平台收件、回包与确认
  agents/              codex/、claude/ 实现原会话查询、执行及可证明的恢复
```

应用版本号统一从仓库根目录的 `package.json` 的 `version` 字段读取。

跨模块共用的是消息、命令与端口契约。进程入口装配具体实现，业务模块按接口协作。Web 服务控制器放在 `web/server/`，后台持有其生命周期。

**工具归调用它的模块。** 两个模块今天恰好用同一种算法，可以各留一份小实现和测试。源码不设顶层 `lib/`，也不把这些函数集中搬进 `core/utils` 或 `shared/`。

| 目前集中的内容 | 首版归属 |
|---|---|
| 路径与文件读写（path、path-rules、fs） | Codex、Claude 各自处理原会话路径；钉钉处理名称查询所需的本地文件；IPC、配置存储和 Web 服务各自负责本机路径。优先直接用 Node 标准库。确实需要区分本机与 POSIX 路径的模块，保留私有类型和边界测试。 |
| 回复文本分段（fragments） | 飞书和微信各自实现本平台字节限制。微信在发送前需要固定分段：由适配器按端口返回实际段文本，后台原样持久化并恢复这些段。分段函数不会成为存储层依赖。 |
| 会话键、业务错误和保留期（identity） | 跨模块传结构化会话键和明确的结果码（如 `binding_conflict`、`expired`）；Map 的字符串键仅在使用它的模块内生成。90 天消息历史由存储执行，Web 读过滤后的结果；微信按自身收件协议校验消息年龄。 |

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

### 新增一个渠道或 Agent，要改哪些文件

首版要达到的验收条件：已有契约能表达该平台时，增加一个渠道只提交 `src/channels/<id>/`，增加一个 Agent 只提交 `src/agents/<id>/`。重新构建后 CLI、管理页和后台都能发现并使用它。这个约定针对随产品构建的模块；安装后热加载不属于本设计。

| 已接入渠道 | 模块自己决定 | 交给后台的约定 |
|---|---|---|
| 钉钉 | Stream 事件解析及 ACK；区分单聊用户与原群，调用对应 HTTP API；名称查询与凭据校验 | 入站持久化成功后才确认。回包目标原样传回适配器，普通发送按成功回调记录已提交段 |
| 飞书 | SDK 长连接事件；群内按结构化 @ 匹配本机器人；按原消息 ID 回复并保留话题；分段、确认响应及 SDK 许可证 | 同一入站接口，保存失败向 SDK 返回失败。后台无需识别飞书消息 ID 或拼接话题 |
| 微信 | iLink 扫码与长轮询、本人/凭据校验、批次游标、24 小时窗口、UTF-8 分段和回执判定 | 选择逐段持久化能力。模块给出不透明回复上下文、有效期和可发送决定；后台提交日志、复核绑定和期限、冻结未知段。游标在整批入站提交后前移 |

**分工用微信验证。** 回复凭据、本人身份和窗口怎样算由微信判断；“这一段从未尝试、已经提交还是结果未知”由公共投递状态机保存。新渠道可以声明即时发送或带窗口的逐段发送，无需在存储层增加 `channelId === '…'`。Agent 同理：模块自己查询原会话、执行任务、解释 checkpoint 并声明能否恢复；后台只保管关联并调用端口。

**注册与构建。** 每个模块提供 `module.ts`，导出稳定 ID、公开描述和惰性创建端口的工厂。构建时按 `src/channels/*/module.ts`、`src/agents/*/module.ts` 生成静态清单到构建输出，后台按清单装配；同类 ID 重复时构建失败。私有 SDK、资源、许可证和必要构建步骤归模块目录；使用新第三方依赖时可在模块内带独立依赖清单和锁文件，由统一构建入口以锁定版本装包。生成清单不作为需要手改的源码。未启用模块不初始化 SDK。

**CLI 与 Web。** `capabilities` 返回注册 ID、启用状态、名称、接入方式、公开表单字段、可选操作及会话执行能力。CLI 按注册 ID 校验 `--platform`、`--agent`；Web 按描述渲染列表、已有表单和操作，图标缺省时使用通用图标。后台只向界面传公开描述，模块私有凭据和 SDK 留在服务端。

```mermaid
flowchart LR
  M["channels 或 agents 下的新模块"] --> G["构建时发现 module.ts"]
  G --> B["后台按端口装配"]
  B --> C["capabilities"]
  C --> CLI["stb 命令"]
  C --> WEB["管理页"]
```

若需求引入全新的产品能力，例如现有文本消息模型之外的文件传输，需要先决定相应的通用契约、持久化和展示语义，不能承诺只改适配器。实现同一能力的另一家平台继续走目录内扩展。

### 管理页采用 React + Vite + Hono

管理界面是本机单页应用，数据来自管理命令。React 负责交互，Vite 在构建期生成 HTML、JS、CSS 和图标，Hono 在运行时通过 `@hono/node-server` 提供同源静态资源和三个 HTTP 接口。后台通过管理页生命周期端口按需启动、复用、关闭子进程。Web 框架依赖限于 `src/web/`。

| 入口 | 归属与行为 |
|---|---|
| `GET /` 和页面资源 | `web/client/` 产出静态文件，`web/server/main.ts` 只从构建好的前端目录提供文件。未知 API 返回 HTTP 错误。 |
| `GET /api/ready` | `web/server/ready.ts` 校验 Host 和启动器发来的随机挑战。启动器验证响应签名后才发登录口令。 |
| `POST /api/bootstrap` | `web/server/bootstrap.ts` 与同目录会话模块校验来源、有效期和单次使用，设置 HttpOnly、SameSite=Strict、Path=/api 的 Cookie，返回 CSRF 令牌。 |
| `POST /api/control` | `web/server/control.ts` 校验 Host、Origin、会话、CSRF、请求格式与命令白名单，通过现有 IPC 客户端转发并返回结构化结果。 |

Hono 仅监听 `127.0.0.1`，为页面和接口保留 `X-Frame-Options: DENY`、`X-Content-Type-Options: nosniff`、`Referrer-Policy: no-referrer`，登录和控制响应使用 `Cache-Control: no-store`。React 客户端通过同源相对路径发请求，渠道和 Agent 的公开信息仍来自 `capabilities`。

开发及打包都验证同一套 Hono 路由。目标产物为 `dist/web/client/`（Vite 静态资源）和 `dist/web/server/main.js`（可独立启动、含所需运行依赖的 Node 服务入口）。安装版从自身所在路径定位这两项产物。替换 Next.js 后实际节省的空间和启动时间以安装包测量为准。

### 托盘打开管理页

```mermaid
sequenceDiagram
  participant T as tray
  participant B as core/backend 与 IPC
  participant L as web/server 启动器
  participant H as Hono 本机子进程
  participant R as 浏览器与 React 页面
  T->>B: 确保后台在线，提交 openWeb
  B->>L: open()
  L->>H: 按需启动，首次就绪时核验 GET /api/ready 签名
  L-->>B: 本机 URL，片段携带新的一次性口令
  B-->>T: 返回 URL
  T->>R: 校验本机地址，打开默认浏览器
  R->>H: GET / 并加载静态资源
  R->>R: 读取口令并清除 URL 片段
  R->>H: POST /api/bootstrap 换取 Cookie 和 CSRF
  R->>H: POST /api/control 查询状态
  H->>B: 通过 IPC 转发 status 并返回结果
```

### CLI 与 Web 绑定机器人

```mermaid
flowchart TD
  C["cli/channel · 解析 bind 参数"] --> Q["core/commands · bind"]
  W["web/client · 确认机器人、会话和项目目录"] --> H["web/server/control · Hono 鉴权、CSRF、解析请求"]
  H --> Q
  Q --> I["core/backend/ipc · 提交同一结构化命令"]
  I --> B["core/backend · 串行校验机器人、通道、原会话及待处理授权"]
  B --> S["storage · 原子保存一对一绑定"]
  S --> O["同一成功结果或错误码，由原入口呈现"]
  B -->|"校验失败"| O
```

相同绑定重复提交返回原 ID；机器人或会话已绑定其他对象时返回冲突。提交了 `expectedCwd` 就复核目录；提交了解绑的 `bindingId` 就复核绑定代次。Web 继续要求解绑带 ID。CLI 可按机器人解绑，脚本可显式提供绑定 ID 防止误解绑。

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

首次启动时，后台在空数据根创建配置，第一条渠道事件到达时创建对应聊天日志。浏览器登录和就绪探测仍用专有 HTTP 路由。终端可查询注册渠道与 Agent 的公开能力；机器人列表、状态、错误和命令输出只返回公开字段。

## 落盘格式

```text
~/.session-to-bot/
  .session-to-bot.config.json
  channel/<平台>/<机器人键>/chats/<聊天键>.jsonl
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

普通渠道在整次发送前持久化 replyStarted，平台确认回调记录真实分段。微信在结果保存时确定分段，每段发送前另写 sendStarted。示例表达持久化边界，普通渠道的历史只展示入站和已提交段，微信继续展示待发及未知状态。历史条目使用稳定的数值 ID，按 `(occurredAt,id)` 排序。历史查询增加 `listRobotHistory({robotId, expectedBindingId?, before?})`。后台在同一个快照中选定绑定、校验绑定并查询，返回 bindingId。后续页必须携带第一页的 bindingId，换绑返回 binding_changed；Web 按会话翻页时同样提交 expectedBindingId。

## 持久化与故障恢复

- **单写者。** 后台在打开存储前取得数据根的独占写权，IPC/UI/CLI 统一提交给它。锁持有者异常退出后由操作系统释放或验证进程身份后接管。配置写同目录临时文件、刷盘、原子替换。机器人、预留凭据、绑定等同一次配置更新一并提交。格式未知或中部损坏时报告路径和位置，停止写入并保留原件。
- **收件去重。** 以 `(robotId,messageId)` 跨聊天去重。单条 accepted 同时保存消息和绑定快照，无绑定写 ignored。完整一行持久化后方可确认平台收件；重投只确认既有记录。若微信回复上下文需要跨文件写入，先把该入站专属的上下文版本写配置，随后在 accepted 引用并激活；崩溃后孤立版本可回收，重投不会刷新窗口。整批有效入站均已提交后才持久化游标。
- **重启重放。** 按 seq 重放事件恢复状态，再按现有队列规则挑任务：held 阻断同一会话，恢复执行、撤销和重新就绪的回复优先于新 pending，同级按原投递 ID；解绑令执行中的任务进入撤销。到期的 pending、reply_ready、reply_waiting 置 expired。终止的半行只隔离并修复尾部，已完整的前缀保持；内部索引可以从文件重建。调用 Agent 前持久化 attemptId 与初始 checkpoint。Codex 保存后续队列标识，按同一关联查回；Claude 已启动却无确定结果时标为 uncertain。结果落盘后进入回包，重启后不会重新执行。
- **外部发送。** 钉钉和飞书用整次 replyStarted 防止重发，成功回调才写 submitted，中断后结束该次回复并标 uncertain。微信使用逐段 sendStarted 防止重发，微信仅在同绑定本人新消息重新激活窗口后补确定未尝试的后续段，未知段不重发。发送前仍复核绑定、连接和回复目标。
- **清理与查询。** 继续保留 90 天可见消息，压缩按聊天写临时文件并原子替换；未决任务和维持去重所需的最小标记单独保留。跨聊天重建时维持去重键、稳定历史游标及序号高水位；高水位可写入配置并预留号码段，允许空号。配置变更与日志追加共用写入顺序，已记录的任务始终使用其绑定快照。

## 首版验收

1. 在空的隔离目录分别从托盘和 CLI 启动，确认只有一个写者，默认配置可读；打开管理页并读取状态。
2. 创建机器人、选择 Agent 原会话并绑定。CLI 和 Web 获取相同的绑定 ID 与冲突结果；公开响应中仅包含公开字段。
3. 用一条入站消息及两段回复核对渠道 JSONL。终止并重新启动同一版本，验证去重、已保存结果和发送回执仍然有效。
4. 构建产物、测试及运行配置中消除对全局工具目录的引用。更改飞书的分段策略，只需运行和修改飞书实现及其测试；微信的策略与已记录分段保持独立。

路径键编码和事件字段属于本设计的实现选择。验收分别记录 Windows/macOS 安装版与实际运行的平台。详见[实施计划](../plans/2026-12-08-stb-cli-jsonl.md)。
