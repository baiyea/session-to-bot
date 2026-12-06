# Session to Bot 开发者指南

Session to Bot 在本机桥接钉钉与 Codex 或 Claude Code。机器人与已有会话一对一绑定。后台按绑定调用 Agent，再把回复发回消息来源。安装和绑定步骤见 [README.md](README.md)。

## 技术栈

| 领域 | 实现 |
| --- | --- |
| 语言与运行时 | TypeScript、Node.js 24（具体版本见 [.node-version](.node-version)）、pnpm 10.31.0 |
| 桌面入口 | 单个 Node.js SEA 可执行文件供托盘、CLI、后台和管理页共用，`@trayjs/trayjs` 提供原生菜单 |
| 管理页 | Next.js App Router、React、standalone 构建，按需监听 `127.0.0.1` |
| CLI 和 IPC | Commander。macOS 用 Unix socket，Windows 用 named pipe，本机请求经鉴权 |
| 消息和 Agent | 钉钉 Stream WebSocket 入站、钉钉机器人 HTTP API 回包、Codex App Server 的 stdio JSON-RPC |
| 存储与测试 | `node:sqlite` 存储配置、投递与凭据。专表 `robot_credentials` 使用 AES-256-GCM 加密，密钥保存在本机数据目录的 `credentials.key`。Vitest 测试。 |

## 目录与模块边界

| 目录 | 职责及入口 |
| --- | --- |
| [src/core](src/core) | 只声明模型、接口和命令类型。 |
| [src/application](src/application) | runtime 管理绑定和接入，dispatcher 按 Agent 和会话 ID 串行执行任务。 |
| [src/bootstrap](src/bootstrap) | daemon 启动后台，registry 静态装配适配器。 |
| [src/infrastructure](src/infrastructure) | SQLite 事务与迁移、凭据加密、本机 IPC、管理页进程。 |
| [src/channels](src/channels) | `dingtalk/stream.ts` 建立 Stream 连接，`event.ts` 将钉钉事件转为通用消息，`channel.ts` 管理确认、重连和回复。渠道通过 `ChannelAdapter` 接入后台。 |
| [src/agents](src/agents) | agent.ts 列出会话，desktop-readiness.ts 和 windows-desktop.ts 定位持锁进程，desktop-queue.ts 通过 app-server.ts 提交队列并查回同轮结果。 |
| [src/tray](src/tray) | `launch.cts` 是打包入口，`main.ts` 处理托盘事件，`menu.ts` 生成状态菜单，`browser.ts` 调用系统默认浏览器。 |
| [src/cli](src/cli) | `main.ts` 提供桥接控制、绑定管理、桌面共享状态查询。CLI、托盘与 Next.js 服务端共用 `requestControl`。 |
| [src/web](src/web) | `app/page.tsx` 是管理界面，`app/api` 负责引导登录、就绪检查和转发管理命令，`admin-session.ts` 管理浏览器会话和 CSRF。后台的 `infrastructure/web/web-server.ts` 管理 Web 子进程。 |
| [scripts](scripts) 和 [docs](docs) | `scripts/package.ts` 组装 macOS DMG 和 Windows x64 ZIP。`docs` 保存设计、实施计划与实机验收记录。 |

## 架构图

```mermaid
flowchart TD
    Tray["原生托盘"]
    CLI["session-to-bot CLI"]
    Browser["默认浏览器"]
    Web["Next.js 管理服务"]
    Core["Node.js 后台 · application / dispatcher"]
    DB[("SQLite")]
    Channel["钉钉渠道适配器"]
    DingTalk["钉钉单聊 / 群聊"]
    Agent["Codex Agent 适配器"]
    Codex["应用启动的 Codex App Server"]
    Original["绑定的原会话"]
    Desktop["Desktop 持锁后台"]

    Tray -->|"启动与控制 IPC"| Core
    CLI -->|"控制 IPC"| Core
    Tray -->|"打开管理页"| Browser
    Browser -->|"本机 HTTP · POST /api/control"| Web
    Web -->|"鉴权后转发控制 IPC"| Core
    Core -->|"按需启动与关闭"| Web
    Core <--> DB
    Core <--> Channel
    Channel <-->|"Stream 入站 / HTTP 回包"| DingTalk
    Core <--> Claude["Claude Code CLI · 原目录续接"]
    Core <--> Agent
    Agent <-->|"stdio JSON-RPC"| Codex
    Codex -->|"desktop-queue · 原会话队列"| Desktop
    Desktop -->|"执行队列消息"| Original
```

托盘和 CLI 的 `start` 命令通过 `ensureDaemon` 按需启动或复用后台。打开管理页时，后台确认 Web 子进程就绪后发出一次性登录口令，浏览器通过 `POST /api/bootstrap` 换取管理会话。托盘退出会等待在途的后台启动，然后通知后台关闭桥接、控制入口和 Web 子进程。

### 管理页的数据来源

Next.js 提供浏览器访问的 HTTP 接口。`POST /api/control` 校验管理会话、CSRF 和命令格式，通过本机 IPC 转发给 `runtime.handle`，再将结果以 JSON 返回。CLI 是并列的管理入口。钉钉收发由常驻后台独立处理。

| 管理页内容 | 后台数据来源 |
| --- | --- |
| Codex 会话列表和绑定 | 本机 Codex App Server 的 `thread/list` 与 SQLite 的 `session_bindings` |
| 机器人与桥接状态 | SQLite 的 `robots`、后台运行状态和钉钉 Stream 连接状态 |
| 机器人消息 | 按当前绑定查询 SQLite 的 `robot_messages`，保留 90 天。仅展示桥接收到的输入和已提交给钉钉的回复分段，Desktop 手动聊天另存于 Codex。 |

### Codex 桌面共享

两个平台都只使用原会话队列。会话必须由运行中的官方 Desktop 后台加载并持锁。Windows 按锁文件定位进程并核对包身份，macOS 核对进程路径与签名。入队前复核持锁者和绑定。后台不调用 thread/resume、turn/start 或 thread/fork。发送人范围由钉钉管理，任务继承 Desktop 当前权限。

## 消息处理流程图

```mermaid
flowchart TD
    Incoming["钉钉 Stream 文本事件"] --> Parse["渠道转换为 InboundMessage"]
    Parse --> Save["SQLite 事务记录消息及聊天发现信息"]
    Save --> Ack["事务成功后确认 Stream 事件"]
    Save --> Eligible{"新消息且机器人存在有效绑定？"}
    Eligible -->|"否"| Skip["跳过重复消息或记录已忽略"]
    Eligible -->|"是"| Queue["按绑定的原会话 ID 串行取任务"]
    Queue --> Ready{"机器人已连接且绑定版本匹配？"}
    Ready -->|"离线"| Wait["等待连接恢复"]
    Wait --> Queue
    Ready -->|"绑定已变更"| Superseded["记录绑定已变更"]
    Ready -->|"Claude Code"| Resume["核对原目录、占用和返回 ID"]
    Resume --> Current
    Ready -->|"Codex"| Check{"桌面共享就绪？"}
    Check -->|"是"| Shared["提交原会话队列，按关联 ID 查回轮次并复核共享状态"]
    Check -->|"否"| Error["生成状态提示"]
    Shared --> Current{"回包前绑定仍有效？"}
    Error --> Current
    Current -->|"否"| Superseded
    Current -->|"是"| Reply["发回原钉钉聊天并记录结果"]
```

单聊和群聊沿用机器人在钉钉侧的可用范围。SQLite 按机器人和钉钉消息 ID 去重，在 `deliveries` 中跟踪任务。Stream 确认表示事件已接收。回复按原消息的回包地址分段发送，每段经钉钉 API 确认提交后才记入消息历史。

后台重启后可继续处理未过期的待办。执行前保存尝试 ID 和检查点。Codex 按原关联 ID 查回，Claude 中断后标记结果未知。已存结果只回包，发送中断不重发。升级先备份数据库和密钥，参阅[迁移计划](docs/superpowers/plans/2026-12-05-channel-agent-decoupling.md)。

## 开发与验证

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
