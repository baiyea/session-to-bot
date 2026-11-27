# Session to Bot 开发者指南

Session to Bot 是运行在桌面上的钉钉与 Codex 会话桥接应用。后台按机器人查找绑定，续接指定的已有会话，并把结果发回原聊天。面向使用者的安装和绑定步骤见 [README.md](README.md)。

## 技术栈

| 领域 | 实现 |
| --- | --- |
| 语言与运行时 | TypeScript、Node.js 24（具体版本见 [.node-version](.node-version)）、npm 11.21.3 |
| 桌面入口 | Node.js SEA 启动器、随包 Node.js、`@trayjs/trayjs` 原生菜单 |
| 管理页 | Next.js App Router、React、standalone 构建，按需监听 `127.0.0.1` |
| CLI 和 IPC | Commander。macOS 用 Unix socket，Windows 用 named pipe，本机请求经鉴权 |
| 消息和 Agent | 钉钉 Stream WebSocket 入站、钉钉机器人 HTTP API 回包、Codex App Server 的 stdio JSON-RPC |
| 存储与测试 | `node:sqlite` 存储配置与投递，`@napi-rs/keyring` 将凭据保存在 macOS Keychain 或 Windows Credential Manager，Vitest 测试 |

## 目录与模块边界

| 目录 | 职责及入口 |
| --- | --- |
| [src/core](src/core) | `main.ts` 装配后台，`runtime.ts` 处理管理命令和渠道生命周期，`bridge.ts` 调度消息，`store.ts` 管理 SQLite。共享契约在 `contracts.ts`，控制协议在 `control-protocol.ts`。 |
| [src/channels](src/channels) | `dingtalk/stream.ts` 建立 Stream 连接，`event.ts` 将钉钉事件转为通用消息，`channel.ts` 管理确认、重连和回复。渠道通过 `ChannelAdapter` 接入后台。 |
| [src/agents](src/agents) | `codex/executable.ts` 查找本机 Codex，`app-server.ts` 收发 JSON-RPC，`agent.ts` 直接续接原会话。桌面共享由 `desktop-readiness.ts` 核验桌面后台和权限，`desktop-queue.ts` 提交队列并按消息 ID 查回结果。 |
| [src/tray](src/tray) | `launch.cts` 是打包入口，`main.ts` 处理托盘事件，`menu.ts` 生成状态菜单，`browser.ts` 调用系统默认浏览器。 |
| [src/cli](src/cli) | `main.ts` 提供启停、状态查询、绑定和解绑。和托盘、管理页共用 `requestControl`。 |
| [src/web](src/web) | `app/page.tsx` 是管理界面，`app/api` 负责引导登录、就绪检查和转发管理命令，`admin-session.ts` 管理浏览器会话和 CSRF。后台的 `core/web-server.ts` 管理 Web 子进程。 |
| [scripts](scripts) 和 [docs](docs) | `scripts/package.ts` 组装 macOS DMG 和 Windows x64 ZIP。`docs` 保存设计、实施计划与实机验收记录。 |

## 架构图

```mermaid
flowchart TD
    Tray["原生托盘"]
    CLI["CLI"]
    Browser["默认浏览器"]
    Web["Next.js 管理服务"]
    Core["Node.js 后台 · runtime / bridge"]
    DB[("SQLite")]
    Keyring["系统凭据库"]
    Channel["钉钉渠道适配器"]
    DingTalk["钉钉单聊 / 群聊"]
    Agent["Codex Agent 适配器"]
    Codex["本机 Codex App Server"]

    Tray -->|"启动与控制 IPC"| Core
    CLI -->|"控制 IPC"| Core
    Tray -->|"打开管理页"| Browser
    Browser -->|"本机 HTTP"| Web
    Web -->|"鉴权后转发控制 IPC"| Core
    Core -->|"按需启动与关闭"| Web
    Core <--> DB
    Core <--> Keyring
    Core <--> Channel
    Channel <-->|"Stream 入站 / HTTP 回包"| DingTalk
    Core <--> Agent
    Agent <-->|"stdio JSON-RPC"| Codex
```

托盘和 CLI 通过 `ensureDaemon` 按需启动后台。打开管理页时，后台验证 Web 子进程就绪后发出一次性登录口令，浏览器用它交换管理会话。托盘退出会等待在途的后台启动，然后发送关闭命令。后台负责关闭桥接、控制入口和 Web 子进程。

## 消息处理流程图

```mermaid
flowchart TD
    Incoming["钉钉 Stream 文本事件"] --> Parse["渠道转换为 InboundMessage"]
    Parse --> Save["SQLite 事务记录消息及聊天发现信息"]
    Save --> Ack["事务成功后确认 Stream 事件"]
    Save --> Eligible{"新消息且机器人存在有效绑定？"}
    Eligible -->|"否"| Skip["跳过重复消息或记录已忽略"]
    Eligible -->|"是"| Queue["按 Codex 会话 ID 排队"]
    Queue --> Ready{"机器人已连接且绑定版本匹配？"}
    Ready -->|"离线"| Wait["等待连接恢复"]
    Wait --> Queue
    Ready -->|"绑定已变更"| Superseded["记录绑定已变更"]
    Ready -->|"是"| Resume["续接原 Codex 会话"]
    Resume --> Current{"发送前绑定仍有效？"}
    Current -->|"否"| Superseded
    Current -->|"是"| Reply["发回原钉钉聊天并记录结果"]
```

同一会话串行处理消息。钉钉通过 Stream 送达的文本沿用机器人在钉钉侧的可用范围。SQLite 用机器人和消息 ID 去重。后台重启时，仍在队列中的任务可继续处理，已开始且结果未知的直接续接任务标为 `uncertain`。共享执行由持锁的桌面后台接手，桥接在 SQLite 保留消息关联 ID，恢复后据此查回轮次。 [桌面共享流程](docs/superpowers/specs/2026-11-25-codex-desktop-shared-queue-design.md)

## 开发与验证

在仓库根目录运行以下命令。

```sh
npm ci
npm test
npm run typecheck
npm run build:node
npm run build:web
npm run tray
```

- 用 `npm run package` 组装当前平台的安装包。macOS 上可用 `npm run package -- --win-x64` 生成 Windows x64 ZIP。产物与 SHA-256 写入 `release/`。
- 源码构建后的 CLI 入口为 `node dist/cli/main.js`。macOS 安装包的入口在应用内的 `Contents/Resources/app/bin/session-to-bot`，Windows 使用解压目录的 `session-to-bot.cmd`。常用命令有 `start`、`stop`、`status --json`、`bind` 和 `unbind`，参数可用 `--help` 查看。
- 本机验收可用 `SESSION_TO_BOT_HOME` 指向隔离目录，将控制地址和 SQLite 与日常实例分开。用 `SESSION_TO_BOT_CODEX` 指定 Codex 可执行文件的绝对路径。

[设计](docs/superpowers/specs/2026-11-23-session-to-bot-design.md) · [实施计划](docs/superpowers/plans/2026-11-23-session-to-bot-mvp.md) · [实机验收](docs/verification/mvp.md)
