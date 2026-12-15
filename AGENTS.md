# SessionToBot 开发者指南

SessionToBot 在本机将钉钉、飞书和可选的微信机器人接入 Codex 或 Claude Code。每个机器人与一个已有会话一对一绑定。后台按绑定调用 Agent，再通过原机器人回复原聊天。安装和绑定步骤见 [README.md](README.md)。

## 技术栈

| 领域 | 实现 |
| --- | --- |
| 语言与运行时 | TypeScript、Node.js 24（具体版本见 [.node-version](.node-version)）、pnpm 10.31.0 |
| 桌面入口 | 单个 Node.js SEA 可执行文件供托盘、CLI、后台和管理页共用，`@trayjs/trayjs` 提供原生菜单 |
| 管理页 | Next.js App Router、React、standalone 构建，按需监听 `127.0.0.1` |
| CLI 和 IPC | Commander。macOS 用 Unix socket，Windows 用 named pipe，本机请求经鉴权 |
| 消息通道 | 钉钉使用原生 WebSocket 接收 Stream 事件。飞书按需加载精简的官方 SDK 进行扫码和长连接收件。微信按需加载腾讯插件模块，通过 iLink 扫码和长轮询收件。各通道各自调用平台 HTTP API 回复。 |
| Agent | Codex App Server 使用 stdio JSON-RPC。Claude Code CLI 在原目录续接已有会话。 |
| 存储与测试 | `node:sqlite` 存储配置、投递与凭据。专表 `robot_credentials` 使用 AES-256-GCM 加密，密钥保存在本机数据目录的 `credentials.key`。Vitest 测试。 |

## 目录与模块边界

| 目录 | 职责及入口 |
| --- | --- |
| [src/core](src/core) | 只声明模型、接口和命令类型。 |
| [src/application](src/application) | runtime 管理绑定和接入，dispatcher 按 Agent 和会话 ID 串行执行任务。 |
| [src/bootstrap](src/bootstrap) | daemon 启动后台，registry 静态装配适配器。 |
| [src/infrastructure](src/infrastructure) | SQLite 事务与迁移、凭据加密、本机 IPC、管理页进程。 |
| [src/channels](src/channels) | [钉钉](src/channels/dingtalk)、[飞书](src/channels/feishu)和[微信](src/channels/weixin)分别实现 `ChannelPort`，创建实现 `ChannelAdapter` 的连接。各通道解析事件、生成回包目标、管理连接和发送确认。 |
| [src/agents](src/agents) | [Codex](src/agents/codex) 核验持锁进程，通过 App Server 提交队列并查回同轮结果。[Claude Code](src/agents/claude) 核对原目录、会话占用和 CLI 返回的会话 ID。 |
| [src/tray](src/tray) | `launch.cts` 是打包入口，`main.ts` 处理托盘事件，`menu.ts` 生成状态菜单，`browser.ts` 调用系统默认浏览器。 |
| [src/cli](src/cli) | `main.ts` 提供桥接控制、绑定管理、桌面共享状态查询。CLI、托盘与 Next.js 服务端共用 `requestControl`。 |
| [src/web](src/web) | `app/page.tsx` 是管理界面，`app/api` 负责引导登录、就绪检查和转发管理命令，`admin-session.ts` 管理浏览器会话和 CSRF。后台的 `infrastructure/web/web-server.ts` 管理 Web 子进程。 |
| [scripts](scripts) 和 [docs](docs) | `scripts/bundle-feishu.ts` 和 `scripts/bundle-weixin.ts` 打包渠道所需模块及许可证。`scripts/package.ts` 组装 macOS DMG、Windows x64 ZIP 和安装包。`docs` 保存设计、实施计划与实机验收记录。 |

## 架构图

```mermaid
flowchart TD
    Tray["原生托盘"]
    CLI["session-to-bot CLI"]
    Installer["独立升级助手"]
    Browser["默认浏览器"]
    Web["Next.js 管理服务"]
    Core["Node.js 后台 · runtime 与 dispatcher"]
    DB[("SQLite · 绑定、凭据、投递和历史")]

    Tray -->|"启动与控制 IPC"| Core
    CLI -->|"控制 IPC"| Core
    Tray -->|"用户确认安装"| Installer
    Installer -->|"升级锁 · 鉴权 IPC"| Core
    Tray -->|"打开管理页"| Browser
    Browser -->|"本机 HTTP · POST /api/control"| Web
    Web -->|"鉴权后转发控制 IPC"| Core
    Core -->|"按需启动与关闭"| Web
    Core <--> DB
    Core <--> Channels["通道接口 · ChannelPort"]
    Channels <--> DT["钉钉适配器"]
    Channels <--> FS["飞书适配器 · 按需加载 SDK"]
    DT <-->|"Stream 收件 · HTTP 回复"| DingTalk["钉钉单聊与群聊"]
    FS <-->|"长连接收件 · HTTP 回复"| Feishu["飞书单聊与群内 @"]
    Channels <--> WX["微信适配器 · 腾讯插件 · 默认关闭"]
    WX <-->|"iLink 长轮询 · HTTP 回复"| Weixin["微信 ClawBot 本人单聊"]
    Core <--> Agents["会话接口 · AgentPort"]
    Agents <--> Codex["Codex 适配器"]
    Agents <--> Claude["Claude Code 适配器"]
    Codex <-->|"stdio JSON-RPC"| Server["Codex App Server"]
    Server -->|"原会话队列"| Desktop["Desktop 持锁后台"]
    Desktop --> Original["Codex 原会话"]
    Claude <-->|"原目录续接"| ClaudeCLI["Claude Code CLI"]
    ClaudeCLI --> ClaudeSession["Claude 原会话"]
```

托盘和 CLI 的 `start` 命令通过 `ensureDaemon` 按需启动或复用后台。打开管理页时，后台确认 Web 子进程就绪后发出一次性登录口令，浏览器通过 `POST /api/bootstrap` 换取管理会话。托盘退出会等待在途的后台启动，然后通知后台关闭桥接、控制入口和 Web 子进程。

### 管理页的数据来源

Next.js 提供浏览器访问的 HTTP 接口。`POST /api/control` 校验管理会话、CSRF 和命令格式，通过本机 IPC 转发给 `runtime.handle`，再将结果以 JSON 返回。CLI 是并列的管理入口。常驻后台独立处理已装配通道的消息。

| 管理页内容 | 后台数据来源 |
| --- | --- |
| Codex 会话列表和绑定 | 本机 Codex App Server 的 `thread/list` 与 SQLite 的 `session_bindings` |
| Claude Code 会话列表和绑定 | 本机 Claude 会话记录、占用状态与 SQLite 的 `session_bindings` |
| 机器人与桥接状态 | 后台已装配的通道、SQLite 的 `robots`、后台运行状态和各机器人连接状态 |
| 机器人消息 | 按当前绑定查询 SQLite 的 `robot_messages`，保留 90 天。钉钉、飞书展示入站和已提交分段。微信另保留未提交段及发送状态。手动对话在对应 Agent 的原会话查看。 |

### Codex 桌面共享

Windows 和 macOS 都只使用 Codex 原会话队列。会话必须由运行中的官方 Desktop 后台加载并持锁。Windows 按锁文件定位进程并核对包身份，macOS 核对进程路径与签名。入队前复核持锁者和绑定。后台不调用 `thread/resume`、`turn/start` 或 `thread/fork`。任务继承 Desktop 当前权限。

## 消息处理流程图

```mermaid
flowchart TD
    DT["钉钉 Stream<br/>单聊或群聊文本"] --> Parse["通道筛选事件并生成 InboundMessage"]
    FS["飞书长连接<br/>真人单聊或群内 @ 本机器人"] --> Parse
    WX["微信 iLink 长轮询<br/>本人单聊文本"] --> Parse
    Parse -->|"不支持或不匹配"| Ignore["忽略并确认事件"]
    Parse -->|"有效文本"| Gate{"正在升级暂停？"}
    Gate -->|"允许入库"| Save["SQLite 事务去重并记录投递和聊天信息"]
    Save -->|"失败"| Retry["钉钉不确认 · 飞书返回失败 · 微信不推进游标"]
    Gate -->|"暂停收件"| Retry
    Save -->|"提交成功"| Ack["向来源平台确认接收"]
    Save -->|"仅新消息且已有绑定"| Queue["按 Agent 和原会话 ID 串行调度"]
    Queue --> Ready{"连接在线且绑定有效？"}
    Ready -->|"离线"| Wait["等待连接恢复"]
    Wait --> Queue
    Ready -->|"绑定已变更"| Superseded["记录绑定已变更"]
    Ready -->|"就绪 · Claude Code"| Resume["核对占用并在原目录续接<br/>核对返回的会话 ID"]
    Ready -->|"就绪 · Codex"| Shared["核验 Desktop 持锁后入队<br/>按关联 ID 查回同轮结果"]
    Resume --> Result["保存答复或状态提示"]
    Shared --> Result
    Result --> Current{"逐段复核绑定和连接"}
    Current -->|"失效"| Stop["停止发送"]
    Current -->|"钉钉"| DTReply["发给原单聊用户或原群"]
    Current -->|"飞书"| FSReply["按原消息 ID 回复，保留话题"]
    Current -->|"微信"| Check{"有本人回复凭据且未超窗？"}
    Check -->|"否"| Deferred["未尝试的段标记待补发"]
    Deferred -->|"同绑定本人新入站"| Current
    Check -->|"是"| WXReply["预记结果未知，再发送一段"]
    WXReply -->|"无冲突错误且返回成功码或有效消息 ID"| Submitted["更新该段为已提交"]
    WXReply -->|"回执不明"| Unknown["当前段不重发，后续未发段等待新消息"]
    DTReply --> Sent["平台确认提交后记录该段"]
    FSReply --> Sent
```

应用可用范围和群成员由各平台管理。同一机器人的单聊和群聊共享原会话上下文，群回复对群成员可见。飞书群消息必须通过结构化 @ 匹配本机器人。

SQLite 按 `(robot_id, message_id)` 去重。重复消息不再执行，无绑定的新消息记为 `ignored`。事务提交后即可确认接收，不等待 Agent 完成。钉钉入库失败时不发 Stream 确认，飞书通过 SDK 返回失败。平台确认回复提交后，仍需在原聊天核对实际送达。

后台重启后可继续处理未过期的待办。执行前保存尝试 ID 和检查点。Codex 按原关联 ID 查回，Claude 中断后标记结果未知。已存结果只回包，发送中断不重发。升级先备份数据库和密钥，参阅[迁移计划](docs/superpowers/plans/2026-12-05-channel-agent-decoupling.md)。

升级暂停让已在执行的工作完成当前操作，保留 SQLite 中的待办和待回包结果。排空超时恢复原桥接。助手持有升级锁时，管理端仅能查看状态。候选版本先校验本机 IPC、数据库和加密凭据，确认安装后才恢复清理和原桥接状态。维护窗口回归见 [dispatcher.test.ts](src/application/dispatcher.test.ts)、[runtime.test.ts](src/application/runtime.test.ts) 和 [control.test.ts](src/infrastructure/ipc/control.test.ts)。

微信将完整答复分段写入消息历史。共用调度器先处理重新就绪的答复，再执行新任务。补发失败停止当前答复，后续新消息继续执行。修改微信接入或补发前阅读并同步[微信渠道指南](src/channels/weixin/AGENTS.md)。

## 开发与验证

按 [GitHub 开发流程](docs/github-pr.md) 提交任务。除非用户要求保留分支，智能体从主工作区推送并创建或更新正式 PR 后，自动执行 `node scripts/pr-cleanup.mjs handoff <PR编号>`。核验未通过时报告原因，不强删。返工时从干净的 `main` 执行 `node scripts/pr-cleanup.mjs resume <PR编号>`，继续更新原 PR。合并仍须另获授权。不要清理原始开发分支或其他工作区。

修改 `src/channels/feishu/` 的实现或测试，或在其他目录改动飞书接入、绑定、收发或验收时，必须先阅读[飞书渠道开发指南](src/channels/feishu/AGENTS.md)，并在同一次改动中同步更新该指南。共用逻辑影响两个通道时，两份指南都要更新。

修改 `src/channels/dingtalk/` 的实现或测试，或在其他目录修改影响钉钉接入、绑定、收发或验收的行为时，先阅读[钉钉渠道开发指南](src/channels/dingtalk/AGENTS.md)，并在同一次改动中同步更新该文档。

修改管理页原型或实现正式管理页需求时，先阅读[原型与开发清单规则](docs/design/AGENTS.md)，按规则更新对应的[每日清单](docs/design/Plan/)。

在仓库根目录运行以下命令。

```sh
pnpm install --frozen-lockfile
pnpm run check:boundaries
pnpm test
pnpm run typecheck
pnpm run build:node
pnpm run build:web
pnpm run tray
```

- 在 macOS 上用 `pnpm run dist:mac` 生成本机架构的 DMG。在 macOS 或 Windows x64 上用 `pnpm run dist:win` 生成 Windows x64 ZIP。两条命令均自动构建 Node 和 Web，产物与 SHA-256 写入 `release/`。原有 `pnpm run package` 仍可用。
- 源码构建后的 CLI 入口为 `node dist/cli/main.js`。macOS 安装包的入口在应用内的 `Contents/Resources/app/bin/session-to-bot`，Windows 使用解压目录的 `session-to-bot.cmd`。常用命令有 `start`、`stop`、`status --json`、`bind` 和 `unbind`，参数可用 `--help` 查看。
- `execution-mode --robot <机器人ID>` 查询桌面共享状态。
- 源码和安装版使用相同控制地址时会复用同一个后台。验收新构建前，用 `status --json` 返回的 PID 核对进程入口和启动时间，确认正在运行待验收的版本。
- 本机验收可用 `SESSION_TO_BOT_HOME` 指向隔离目录，将控制地址和 SQLite 与日常实例分开。

[设计](docs/superpowers/specs/2026-11-23-session-to-bot-design.md) · [实施计划](docs/superpowers/plans/2026-11-23-session-to-bot-mvp.md) · [实机验收](docs/verification/mvp.md)
