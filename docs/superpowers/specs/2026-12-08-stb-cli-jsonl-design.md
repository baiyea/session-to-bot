# stb 架构设计

2026-12-08 初稿 · 2026-12-15 修订 · [实施计划](../plans/2026-12-08-stb-cli-jsonl.md)

本文定义首版目标。现有源码基线为 `c579f7a`，从空数据目录开始开发，不做旧库迁移或旧命令兼容。

## 1. 从两个入口看系统

**管理命令**从终端、托盘或浏览器发起。三个入口使用同一套 Zod 请求与响应契约，各自调用 `requestControl()`，常驻后台通过本机 IPC 接收请求。Web 和托盘无需启动 CLI 子进程。命令名称和含义以 `stb` 为准。

**机器人消息**由 Channel 直接交给后台的 `bridge.ts`。它根据绑定找到 Agent，将结果交还原机器人。处理消息不经过管理 IPC。Channel 管平台协议，Agent 管执行，后台只协调两者。

## 2. 目录与依赖

```text
src/
├── cli/
│   ├── main.ts                    Commander.js 注册、帮助、版本、退出码
│   ├── channel/
│   │   ├── bind.ts                解析绑定参数，调用 requestControl，展示结果
│   │   └── robot/                 添加、更新、测试等命令及交互
│   └── agents/                    Agent 和原会话查询
├── tray/                          菜单、托盘状态、默认浏览器
├── web/
│   ├── client/                    React、Vite、Tailwind CSS
│   │   └── components/
│   │       ├── ui/                按需复用 shadcn/ui
│   │       ├── channel-form.tsx   通用字段表单
│   │       ├── channel-qrcode.tsx 扫码
│   │       └── channel-pin.tsx    验证码
│   └── server/                    Hono 路由、浏览器会话、Web 子进程控制
├── core/
│   ├── commands.ts                Zod 请求与响应 Schema、推导类型
│   ├── models.ts                  机器人、会话、绑定、入站消息、历史记录
│   ├── ports.ts                   Channel、Agent、Web 生命周期接口
│   └── backend/
│       ├── main.ts                启动、装配、桥接开关、退出
│       ├── bridge.ts              从入站到回包的完整流程
│       ├── robots.ts              机器人管理、调用授权接口、持有连接实例
│       ├── bind.ts                绑定与解绑规则
│       ├── ipc/
│       │   ├── client.ts          requestControl、按需启动后台
│       │   └── server.ts          本机鉴权、校验、直接分发
│       └── storage/
│           ├── config.ts          数据根写锁、配置读写与原子替换
│           └── messages.ts        聊天记录追加、查询和分页
├── channels/
│   ├── index.ts                   手动注册渠道
│   ├── dingtalk/
│   ├── feishu/
│   └── weixin/
└── agents/
    ├── index.ts                   手动注册 Agent
    ├── codex/
    └── claude/
```

`core/` 根目录只定义契约，`core/backend/` 实现通用流程。`main.ts` 装配注册表和 Web 生命周期实现，其余后台模块面向接口。各平台互不导入，通用代码不按厂商 ID 分支。工具归使用者，小函数允许各自实现，不设全局 `lib/`、`shared/` 或 `core/utils/`。应用版本号统一读取根 `package.json` 的 `version`。

## 3. stb 命令与后台生命周期

```text
stb
├── --version
├── start
├── stop
├── status
├── daemon shutdown
├── web open
├── channel
│   ├── list
│   ├── robot
│   │   ├── list
│   │   ├── add
│   │   ├── show
│   │   ├── update
│   │   ├── remove
│   │   └── test
│   ├── bind
│   ├── unbind
│   ├── binding list
│   └── message list
└── agents
    ├── list
    ├── session list
    └── session show
```

查询命令统一支持 `--json`。`status` 展示整体状态，`channel robot list` 返回机器人与连接状态，`channel binding list` 列出绑定关系。`channel list`、`agents list` 各自展示注册表中的公开能力。`channel message list` 是唯一的聊天历史查询入口。

```sh
stb agents session list --agent codex
stb channel robot add --platform dingtalk
stb channel robot add --platform dingtalk --config ./dingtalk.json
stb channel robot add --platform feishu
stb channel bind --robot R1 --agent codex --session S1
stb start
stb channel message list --robot R1 --json
stb channel unbind --robot R1
```

| 操作 | 后台未运行时 | 对机器人收件的影响 |
|---|---|---|
| `--help`、`--version` | 本地处理 | 无 |
| `status`、`stop`、`daemon shutdown` | 返回已停止，不拉起后台 | 运行时 `stop` 断开连接并保留后台，`daemon shutdown` 同时关闭 Web 和后台 |
| `agents …`、`channel …`、`web open` | 启动管理后台 | 不开启桥接。已在运行的桥接随绑定变化更新连接 |
| `start` | 启动或复用管理后台 | 开启桥接，连接所有已有绑定的机器人 |

`requestControl` 按命令选择是否启动后台。并发启动复用同一数据根的唯一写者。一次查询、打开管理页或重启后台都不会自动开启收件。连接条件为 `bridgeRunning && hasBinding`，无需持久化独立的机器人启停开关。测试连接只做临时校验，不把收件事件交给 Agent。

## 4. 管理命令如何执行

### 入口与请求对照

下表列出目标操作。Web 列均经同源 `POST /api/control`，托盘走本机 IPC。“—”表示该入口不提供此操作。请求名以点连接命令路径，授权步骤只供添加或更新流程内部使用。

| stb 命令 | 结构化请求 | 托盘 | Web |
|---|---|---|---|
| `--version` | 本地读根包版本 | 版本展示 | — |
| `start`、`stop`、`status` | `start`、`stop`、`status` | 启动、停止、状态 | 桥接开关与状态 |
| `web open` | `web.open` | 打开管理页 | — |
| `daemon shutdown` | `daemon.shutdown` | 退出时调用 | — |
| `channel list`、`agents list` | `channel.list`、`agents.list` | — | 平台和 Agent 选项 |
| `channel robot list / show` | `channel.robot.list`、`channel.robot.show` | — | 机器人列表与详情 |
| `channel robot add / update / remove / test` | `channel.robot.add`、`channel.robot.update`、`channel.robot.remove`、`channel.robot.test` | — | 机器人操作 |
| `channel bind / unbind / binding list` | `channel.bind`、`channel.unbind`、`channel.binding.list` | — | 绑定、解绑、关系查询 |
| `channel message list` | `channel.message.list` | — | 按机器人查看历史 |
| `agents session list / show` | `agents.session.list`、`agents.session.show` | — | 原会话列表与详情 |

### CLI 与 Web 绑定已有机器人

```mermaid
flowchart TD
  T["stb channel bind"] --> C["cli/channel/bind.ts · Commander 解析参数"]
  W["web/client · 确认绑定"] --> H["web/server/control.ts · Hono 鉴权、CSRF、白名单"]
  C --> I["core/backend/ipc/client.ts · requestControl"]
  H --> I
  I -->|"本机 IPC"| S["core/backend/ipc/server.ts · 鉴权、Zod 校验、分发"]
  S --> B["core/backend/bind.ts · 核对机器人、会话与一对一关系"]
  B -->|"有效的新绑定"| F["storage/config.ts · 原子保存"]
  F --> R["robots.ts · 桥接运行时建立连接"]
  B -->|"同一绑定或冲突"| O["原入口呈现绑定 ID 或错误码"]
  R --> O
```

`commands.ts` 提供数据约定，不参与运行时转发。以 `channel.bind` 为例，两个入口提交相同的请求。

```json
{"command":"channel.bind","data":{"robotId":"R1","agent":"codex","sessionId":"S1"}}
```

IPC 服务端按命令用 Zod 校验输入，通过 `switch` 直接调用处理函数，按对应响应 Schema 输出公开数据。客户端校验返回值，TypeScript 类型由 `z.infer` 推导。CLI 缺少必填参数时在本地报错。Web 拒绝未授权请求时不调用 IPC。Windows 使用 named pipe，macOS 使用 Unix socket，保留本机双向身份校验。通信中断不能自动重试已发出的写请求。

1. `bind.ts` 核对机器人存在、渠道已启用、Agent 已注册，通过 `getSession(sessionId)` 确认原会话存在。只读本地会话信息即可，Agent 未启动或正忙均可绑定。查询失败与会话不存在分别报错。
2. 机器人 ID 和 `(agent, sessionId)` 分别唯一。写配置时串行复核两个方向。同一对重复提交返回原 ID，冲突返回 `binding_conflict`，更换对象先解绑。配置保存成功后才更新运行状态。连接失败单独展示，已保存的绑定仍然有效。
3. 解绑立即使旧绑定失效并断开连接。Web 携带当前 `bindingId`，CLI 可按机器人解绑或显式指定 ID。代次不匹配返回 `binding_changed`。删除机器人时同一次配置更新移除其绑定。
4. 每次重绑生成新的 `bindingId`，包括绑定回原会话。尚未交给 Agent 的消息停止转发，已交给 Agent 的任务继续执行，旧结果不得发给新绑定。平台已经接收的发送请求无法撤回。

### 托盘打开管理页

```mermaid
sequenceDiagram
  participant T as tray/main.ts
  participant I as ipc/client.ts
  participant B as ipc/server.ts
  participant L as web/server 启动器
  participant H as Hono
  participant R as web/client
  T->>I: requestControl 提交 web.open
  I->>B: 确保后台在线并提交命令
  B->>L: 打开管理页
  L->>H: 启动或复用，核验就绪签名
  L-->>B: 返回含一次性口令的本机 URL
  B-->>I: URL
  I-->>T: URL
  T->>R: tray/browser.ts 校验本机地址并打开
  R->>H: 加载页面，清除 URL 片段后 POST /api/bootstrap
  H-->>R: 会话 Cookie 与 CSRF 令牌
  R->>H: POST /api/control 查询状态
  H->>I: web/server/control.ts 调用 IPC 客户端
  I->>B: status
  B-->>I: 桥接状态
  I-->>H: 校验响应
  H-->>R: 显示状态
```

`stb web open` 复用同一后台操作。每次打开签发新口令。托盘退出先等待在途启动结束，再关闭后台及 Web 子进程。

## 5. 机器人消息如何流转

```mermaid
flowchart TD
  C["channels/平台 · 校验来源、解析文本和回复目标"] --> B["backend/bridge.ts · 取得当前绑定 ID 和连接"]
  B --> V{"桥接运行且绑定和连接有效？"}
  V -->|"否"| X["结束，不再转发或外发"]
  V -->|"是"| A["agents/实现 · sendMessage"]
  B -.->|"入站历史"| L["storage/messages.ts · 尽力追加 JSONL"]
  A --> D["bridge.ts · 选择答复或公开错误提示"]
  D --> K{"仍是原绑定和原连接？"}
  K -->|"否"| X
  K -->|"是"| R["channels/平台 · 按原目标回复，逐段复核"]
  R -.->|"每个已确认提交的段"| L
  R -->|"发送失败或结果未知"| E["记错误，停止本次回复"]
```

- 入站时保留原机器人、聊天、回复目标、连接实例和 `bindingId`。在调用 Agent 前和每段外发前检查当前状态。断开后重连也不能让旧实例继续回包。平台专用回复上下文只交还原适配器。
- `bridge.ts` 不排队、不去重、不调度并发。每次有效投递都独立交给 Agent。重复投递可能重复执行，并发消息可能乱序完成。Channel 按平台协议确认收件或推进游标，历史落盘和 Agent 完成均不作为 ACK 条件。
- Agent 自行管理并发、排队和忙碌反馈。解绑后不再提交新任务，也不向 Agent 发送撤销请求。重启不恢复桥接任务，已收消息可能未执行或没有回包。
- 外发失败或结果未知时只记错误，不重发、不补发。分段发送保留已确认的段。成功表示平台确认提交，实际送达需在原聊天核对。历史写入失败只记脱敏日志，不阻断后续处理。

## 6. 契约与模块扩展

### Agent

```ts
type AgentResult =
  | { success: true; text: string }
  | { success: false; code: string; message: string }

interface Agent {
  id: string
  name: string
  listSessions(): Promise<Session[]>
  getSession(id: string): Promise<Session>
  sendMessage(sessionId: string, text: string): Promise<AgentResult>
}
```

`Session` 至少有 ID 和可展示名称。`getSession` 找不到会话时返回明确的查询错误。执行时，`bridge.ts` 发送成功结果的 `text` 或失败结果的用户可见 `message`，记录 `code`。未预期的异常统一转换为安全提示，原始异常不发往聊天。

Codex 从已有会话数据查询，执行时复核 Desktop 持锁身份，提交原会话队列，按关联 ID 查回同轮结果。Claude Code 从原目录续接，核对占用与返回的会话 ID。执行方式和必要的临时关联留在各自目录。后台不管理 Agent 任务，也不复制原会话文件。

### Channel

每个渠道在 `channels/<id>/` 导出稳定 ID、名称、公开接入方式、Zod 字段 Schema、授权接口和连接工厂。工厂接收机器人配置与入站回调，创建连接。授权成功时，`robots.ts` 只把凭据交给配置存储，向入口返回公开的机器人信息。

```ts
interface ChannelAuth {
  start(input?: unknown): Promise<AuthResult>
  status?(id: string): Promise<AuthResult>
  submitPin?(id: string, pin: string): Promise<AuthResult>
  cancel?(id: string): Promise<void>
}

interface ChannelConnection {
  connect(): Promise<void>
  disconnect(): Promise<void>
  isConnected(): boolean
  sendMessage(target: ReplyTarget, text: string): Promise<void>
}
```

`AuthResult` 表达等待扫码、需要验证码、成功、失败、过期或取消。渠道在内部维护请求 ID、轮询、超时和验证码，只向入口公开当前步骤需要的字段。`ReplyTarget` 是渠道产生的原回复目标。发送时由适配器使用当前消息对应的发送上下文，在每段提交前复核有效性、成功后通知后台记录实际文本。上下文按调用隔离，不能用连接级的“最后一条消息”指代目标。

| 渠道 | 私有实现 | 必须保持的行为 |
|---|---|---|
| 钉钉 | 应用凭据校验、Stream、心跳、重连和 ACK | 区分单聊用户与原群，按原目标回复 |
| 飞书 | 扫码授权、SDK 长连接、事件响应和分段 | 群内按结构化 @ 匹配本机器人，按原消息 ID 回复并保留话题 |
| 微信 | iLink 扫码、验证码、长轮询、批次游标、回复凭据和窗口 | 只处理本人消息，发送前检查身份与窗口。过窗、失败或结果未知均停止，新消息不触发旧答复补发 |

### 添加机器人与扩展模块

`robot add` 支持交互输入和 `--config` 读取字段。两者走同一授权和最终校验流程。扫码渠道仍需平台授权，终端显示二维码，必要时提示验证码。扫码、轮询、验证码和取消使用内部结构化请求，CLI 不单列 `provision` 命令组。PIN 和一次性口令不落盘。

```mermaid
flowchart TD
  C["CLI 交互或配置文件"] --> R["backend/robots.ts · 调用渠道授权"]
  W["Web 表单、扫码或验证码"] --> R
  R --> A["channels/平台/auth.ts · 校验或完成授权"]
  A --> S["storage/config.ts · 仅保存机器人和凭据"]
  S --> U["新机器人未绑定，保持离线"]
  U -->|"用户另行选择会话"| B["backend/bind.ts · 独立绑定"]
  B -->|"绑定失败"| F["保留机器人，提示重新选择"]
  B -->|"绑定成功"| K["robots.ts · 按桥接状态决定是否连接"]
```

图中省略了各入口共用的 IPC。添加机器人不需要会话，不预留会话，也不因后续绑定失败回滚机器人。Web 可以把两个操作串成向导。更新凭据时核对原平台和账户身份，切换账户应添加新机器人。

新模块在自己的目录实现契约，在 `channels/index.ts` 或 `agents/index.ts` 手动注册一次。重复 ID 报错，未启用模块不初始化私有 SDK。不扫描目录或生成注册文件。沿用现有能力时无需修改 `core`、CLI 或 Web。新依赖、资源和许可证按打包需求处理。

## 7. Web 管理页

React + Vite 构建静态页面，Tailwind CSS 管理样式。优先复用 shadcn/ui 的输入、按钮、对话框、表格等组件。业务组件组合基础组件，表单、扫码、验证码各复用一套。服务端将渠道 Zod Schema 转为公开描述，包含字段名、标签、类型、必填、敏感输入标记和接入方式。CLI 和页面按描述渲染，后台使用原 Schema 最终校验，不传递 SDK、私有 Schema 函数或已保存的凭据。

Hono 通过 `@hono/node-server` 在 `127.0.0.1` 提供同源静态资源和三个接口。管理 WebSocket 不在首版范围。构建产物是 `dist/web/client/` 和 `dist/web/server/main.js`，安装版从自身位置定位。

| 接口 | 处理文件 | 行为 |
|---|---|---|
| `GET /api/ready` | `web/server/ready.ts` | 校验 Host 和随机挑战，启动器验证签名后发放口令 |
| `POST /api/bootstrap` | `web/server/bootstrap.ts` | 校验来源、时效和单次使用，设置 HttpOnly、SameSite=Strict、Path=/api 的 Cookie，返回 CSRF 令牌 |
| `POST /api/control` | `web/server/control.ts` | 校验 Host、Origin、会话、CSRF、Schema 和命令白名单，转发允许的请求 |

Web 不允许远程调用退出后台或再次打开管理页等本机操作。未知 API 返回错误，登录和控制响应使用 `Cache-Control: no-store`。保留 `X-Frame-Options: DENY`、`X-Content-Type-Options: nosniff`、`Referrer-Policy: no-referrer`。

## 8. 本地文件

```text
~/.session-to-bot/
├── .session-to-bot.config.json
└── channels/<channelId>/<robotId>/<chatId>.jsonl
```

`SESSION_TO_BOT_HOME` 可覆盖根目录。路径示意中的机器人与聊天 ID 由 `messages.ts` 编为安全文件名，建议取 UTF-8 SHA-256 小写十六进制，原始 ID 留在记录内。渠道 ID 取自已验证的注册表。运行时允许本机鉴权、锁和临时文件。无需 SQLite、加密凭据库或 Agent 历史副本。

### 配置必须可靠保存

```json
{
  "robots": [
    {"id":"R1","channelId":"dingtalk","name":"工作助手","account":"demo","credentials":{"appKey":"example","appSecret":"example-only"}}
  ],
  "bindings": [
    {"id":"B1","robotId":"R1","agent":"codex","sessionId":"S1"}
  ],
  "channelState": {}
}
```

只有后台取得数据根独占写权后才能初始化或修改配置。`config.ts` 串行校验并更新最新快照，同目录临时文件刷盘后原子替换，成功才发布内存状态。写入失败保留前一版并返回错误。配置损坏时报告位置并保留原件。凭据明文保存，主文件及临时文件限制在当前用户范围，日志、状态、列表和报告不含凭据。`channelState` 只保管渠道需要的私有协议状态，例如游标。

### 历史尽力写入，永久保留

```jsonl
{"type":"in","channelId":"dingtalk","robotId":"R1","chatId":"C1","bindingId":"B1","messageId":"M1","time":1800000000000,"text":"检查进度"}
{"type":"out","channelId":"dingtalk","robotId":"R1","chatId":"C1","bindingId":"B1","time":1800000005000,"text":"检查完成"}
```

`messages.ts` 按聊天串行追加完整行，时间为 Unix 毫秒。只记录入站和已确认提交的出站文本。无检查点、任务结果副本、去重索引、自动清理或压缩。平台消息 ID 仅作信息记录。历史缺失不改变消息执行结果。

按机器人跨聊天分页，按时间倒序，同毫秒用聊天文件键和行偏移稳定区分。历史归机器人所有，未绑定及换绑后都能查询。`bindingId` 只标记当时的绑定，翻页不校验当前绑定。重启不从历史重放任务。

## 9. 首版验收

1. 空目录查询会话只拉起管理后台。托盘复用同一进程打开管理页。只有开启桥接且已有绑定的机器人才上线。
2. CLI 和 Web 分别完成添加和绑定。同一绑定返回原 ID，两个方向冲突都拒绝。Agent 离线仍能绑定存在的会话。
3. 在途解绑并重绑同一会话，旧任务继续、旧回复丢弃。重复投递两次会独立转发两次。外发失败或未知均不补发。
4. 配置写失败时操作不生效。历史写失败时继续桥接。换绑、解绑后历史仍按机器人可见。
5. 用模拟渠道和 Agent 验证手动注册及表单复用，核对三平台协议差异。离线测试、安装版检查与真实平台收发分别记录。
