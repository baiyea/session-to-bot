# Session to Bot 开发者指南

Session to Bot 在本机桥接钉钉与 Codex。机器人与已有的 Codex 会话一对一绑定。后台按绑定的执行模式选择原会话或从它派生的项目会话，再把回复发回消息来源。安装和绑定步骤见 [README.md](README.md)。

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
| [src/core](src/core) | `main.ts` 装配后台，`runtime.ts` 处理管理命令和渠道生命周期，`bridge.ts` 调度消息，`store.ts` 管理 SQLite。共享契约在 `contracts.ts`，控制协议在 `control-protocol.ts`。 |
| [src/channels](src/channels) | `dingtalk/stream.ts` 建立 Stream 连接，`event.ts` 将钉钉事件转为通用消息，`channel.ts` 管理确认、重连和回复。渠道通过 `ChannelAdapter` 接入后台。 |
| [src/agents](src/agents) | `codex/executable.ts` 查找本机 Codex，`app-server.ts` 收发 JSON-RPC，`agent.ts` 列出会话并执行轮次。`project-agent.ts` 管理独立项目会话。桌面共享由 `desktop-readiness.ts` 核验持锁进程和权限，`desktop-queue.ts` 提交消息并查回同轮结果。 |
| [src/tray](src/tray) | `launch.cts` 是打包入口，`main.ts` 处理托盘事件，`menu.ts` 生成状态菜单，`browser.ts` 调用系统默认浏览器。 |
| [src/cli](src/cli) | `main.ts` 提供桥接控制、绑定管理、执行模式切换和项目会话发信。CLI、托盘与 Next.js 服务端共用 `requestControl`。 |
| [src/web](src/web) | `app/page.tsx` 是管理界面，`app/api` 负责引导登录、就绪检查和转发管理命令，`admin-session.ts` 管理浏览器会话和 CSRF。后台的 `core/web-server.ts` 管理 Web 子进程。 |
| [scripts](scripts) 和 [docs](docs) | `scripts/package.ts` 组装 macOS DMG 和 Windows x64 ZIP。`docs` 保存设计、实施计划与实机验收记录。 |

## 架构图

```mermaid
flowchart TD
    Tray["原生托盘"]
    CLI["session-to-bot CLI"]
    Browser["默认浏览器"]
    Web["Next.js 管理服务"]
    Core["Node.js 后台 · runtime / bridge"]
    DB[("SQLite")]
    Channel["钉钉渠道适配器"]
    DingTalk["钉钉单聊 / 群聊"]
    Agent["Codex Agent 适配器"]
    Codex["应用启动的 Codex App Server"]
    Original["绑定的原会话"]
    Project["独立项目会话"]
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
    Core <--> Agent
    Agent <-->|"stdio JSON-RPC"| Codex
    Codex -->|"direct · 直接续接"| Original
    Codex -->|"project · 独立数据目录"| Project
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

### Codex 执行模式

绑定中的 `session.sessionId` 始终指向原会话。新绑定默认使用 `direct`。切换模式会更新绑定版本，后台按该模式执行，遇到写锁冲突或权限校验失败时返回提示。

| 模式 | 执行位置与条件 |
| --- | --- |
| 直接续接 `direct` | 应用通过 `thread/resume` 和 `turn/start` 在原会话执行。其他进程持锁时返回 `session_in_use`。 |
| 项目会话 `project` | 首次启用时用 `thread/fork` 派生会话，在独立的 `CODEX_HOME` 中保存，后续复用 `projectSessionId`。新轮次只写入项目会话，Desktop 原会话中看不到这些消息。 |
| 桌面共享 `desktop-queue` | 当前限 macOS 和 Desktop 内置 Codex。原会话须由 Desktop 后台加载并持锁，且受管权限文件 `/private/etc/codex/requirements.toml` 和运行时权限均须通过校验。应用提交队列，由 Desktop 在原会话执行。 |

桌面共享会检查持锁进程、权限和会话状态。原会话未加载时返回 `not_loaded`，权限无法核实时返回 `policy_unverified`。冷态入队后主动调用 `thread/resume` 属于实验路径，尚未接入日常共享模式。 [桌面共享验收记录](docs/verification/codex-desktop-shared-queue.md)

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
    Ready -->|"是"| Mode{"绑定的执行模式"}
    Mode -->|"direct"| Resume["应用续接原会话"]
    Mode -->|"project"| Fork["应用续接独立项目会话"]
    Mode -->|"desktop-queue"| Check{"桌面共享就绪？"}
    Check -->|"是"| Shared["提交原会话队列，按关联 ID 查回轮次并复核权限"]
    Check -->|"否"| Error["生成状态提示"]
    Resume --> Current{"回包前绑定仍有效？"}
    Fork --> Current
    Shared --> Current
    Error --> Current
    Current -->|"否"| Superseded
    Current -->|"是"| Reply["发回原钉钉聊天并记录结果"]
```

单聊和群聊沿用机器人在钉钉侧的可用范围。SQLite 按机器人和钉钉消息 ID 去重，在 `deliveries` 中跟踪任务。Stream 确认表示事件已接收。回复按原消息的回包地址分段发送，每段经钉钉 API 确认提交后才记入消息历史。

后台重启后可继续处理未过期的待执行任务。执行中的任务（`running`）和正在回包的共享任务（`shared_sending`）标为 `uncertain`。对于已提交、仍在等待结果的共享任务，后台按保存在 SQLite 中的 `clientUserMessageId` 查回对应轮次。 [桌面共享流程](docs/superpowers/specs/2026-11-25-codex-desktop-shared-queue-design.md)

## 开发与验证

在仓库根目录运行以下命令。

```sh
pnpm install --frozen-lockfile
pnpm test
pnpm run typecheck
pnpm run build:node
pnpm run build:web
pnpm run tray
```

- 在 macOS 上用 `pnpm run dist:mac` 生成本机架构的 DMG。在 macOS 或 Windows x64 上用 `pnpm run dist:win` 生成 Windows x64 ZIP。两条命令均自动构建 Node 和 Web，产物与 SHA-256 写入 `release/`。原有 `pnpm run package` 仍可用。
- 源码构建后的 CLI 入口为 `node dist/cli/main.js`。macOS 安装包的入口在应用内的 `Contents/Resources/app/bin/session-to-bot`，Windows 使用解压目录的 `session-to-bot.cmd`。常用命令有 `start`、`stop`、`status --json`、`bind` 和 `unbind`，参数可用 `--help` 查看。
- `execution-mode --robot <机器人ID>` 查询绑定的执行模式。加 `--mode <模式>` 可切换，启用 `project` 或 `desktop-queue` 时还需 `--accept-shared-context`，确认机器人可用范围内的成员可共享会话上下文。
- `project-send --session <原会话ID> --text <消息>` 按原会话 ID 查找已启用项目模式的绑定，在派生会话执行，结果以 JSON 返回本机调用方。
- 源码和安装版使用相同控制地址时会复用同一个后台。验收新构建前，用 `status --json` 返回的 PID 核对进程入口和启动时间，确认正在运行待验收的版本。
- 本机验收可用 `SESSION_TO_BOT_HOME` 指向隔离目录，将控制地址和 SQLite 与日常实例分开。用 `SESSION_TO_BOT_CODEX` 指定 Codex 可执行文件的绝对路径。

[设计](docs/superpowers/specs/2026-11-23-session-to-bot-design.md) · [实施计划](docs/superpowers/plans/2026-11-23-session-to-bot-mvp.md) · [实机验收](docs/verification/mvp.md)
