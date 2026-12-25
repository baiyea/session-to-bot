# SessionToBot 开发者指南

SessionToBot 在本机将钉钉、飞书和可选的微信机器人接入 Codex 或 Claude Code。每个机器人与一个已有会话一对一绑定。后台按绑定调用 Agent，再通过原机器人回复原聊天。安装和绑定步骤见 [README.md](README.md)。

## 目录与约束

使用 Node.js 24、pnpm 10.31.0、TypeScript 和 Vitest。以[首版架构设计](docs/superpowers/specs/2026-12-08-stb-cli-jsonl-design.md)和[实施计划](docs/superpowers/plans/2026-12-08-stb-cli-jsonl.md)为准。使用空数据目录，无旧库迁移。

- src/core 根目录仅有 commands、models、ports 三份生产契约。Zod 严格校验输入和逐命令响应。禁止返回私有凭据、验证码或原始异常。
- src/core/backend/main.ts 读取手动注册表、启动本机服务并注入存储和 Web 生命周期。通用流程不按平台 ID 分支。厂商实现和工具留在各自模块，禁止全局工具目录。
- 新渠道在 src/channels 下提供公开字段、私有 Schema、授权和连接工厂，注册到 channels/index.ts。新 Agent 在 src/agents 实现会话查找与执行，注册到 agents/index.ts。未启用的 SDK 不初始化。
- src/cli 使用 Commander，src/tray 使用 TrayJS，src/web 使用 Vite、React、Tailwind CSS 和 Hono。Node SEA 共用入口为 tray/launch.cts，根 package.json 是唯一版本来源。

## 管理流程

```mermaid
flowchart TD
  CLI[stb 终端] --> IPC[requestControl]
  Tray[原生托盘] --> IPC
  Mac[macOS 应用正常启动] -->|start 和 web.open| Tray
  Reopen[macOS 再次双击] -->|仅 web.open| Tray
  Tray --> Update[整包更新助手]
  Update -->|检查后台和空闲退出| IPC
  Browser[React 管理页] -->|同源 POST| Web[Hono 会话与 CSRF]
  Web --> IPC
  IPC -->|本机双向鉴权| Server[IPC 校验与直接分发]
  Server --> Robots[robots 接入与连接]
  Server --> Bind[bind 双向唯一检查]
  Server -->|web.open| Launcher[启动或复用 Web 并签发一次性口令]
  Launcher --> Web
  Robots --> Config[独占写者 · JSON 原子替换]
  Bind --> Config
  Server -->|按机器人查询| History[永久 JSONL]
```

status、stop、daemon shutdown 不拉起后台。其他管理查询只需要管理后台，start 才开启桥接。管理页仅监听 127.0.0.1。进入页面先清除地址片段，再兑换一次性口令。Web 不能退出后台或签发新口令，解绑必须提交 bindingId。已提交的 IPC 写请求断线时不重试。

## 消息流程

```mermaid
flowchart TD
  Input[平台事件] --> Channel[渠道解析原聊天与私有回复目标]
  Channel -->|独立确认或推进游标| Platform[来源平台]
  Channel --> Bridge[bridge 捕获绑定与连接代次]
  Bridge -.入站.-> History[按聊天追加 JSONL]
  Bridge -.在途计数.-> Maintenance[安装前检查空闲]
  History -.追加中.-> Maintenance
  Bridge --> Check{绑定与连接有效}
  Check -->|是| Agent[Agent 执行原会话]
  Check -.渠道和 Agent 均支持时发接收回执.-> Reply
  Agent -.确认转发满 10 秒时检查一次进度.-> Reply
  Agent --> Reply{逐段复核原绑定与连接}
  Reply -->|通过| Send[原路提交]
  Send --> Platform
  Send -.已确认段.-> History
  Check -->|否| End[结束]
  Reply -->|失效或发送未知| End
```

渠道只连接已绑定且桥接开启的机器人。钉钉按单聊用户或原群回复，飞书按原消息回复并保留话题，微信核对本人、回复凭据和时间窗口。更换绑定不取消已交出的 Agent 调用，旧结果不可提交。重复投递独立执行。历史尽力写入，不去重、不恢复、不补发。Codex 在适配器内核对 Desktop 身份、持锁和同轮结果。Claude Code 核验原目录、占用与会话 ID。

分阶段回执由渠道连接与 Agent 共同启用。目前仅用于钉钉绑定 Codex。接收回执独立于转发。确认提交后满 10 秒检查本轮保存的进展，结果优先。终态与网络错误的判定留在 Agent 适配器。

## 客户端整包更新

更新器及其平台实现归 `src/tray/update/`。签名索引含 `dataFormat: stb-jsonl-v1`。安装助手在程序目录外运行，用 `requestControl` 提交 `update.health` 和 `update.shutdown`，两者仅供本机维护，要求匹配本次安装锁和可执行文件。后台忙时延期，候选后台只读核对配置，恢复仅切换程序和安装信息。升级后手动启动桥接。发布密钥和验收入口见[发版流程](docs/github-pr.md#5-按版本发布)和 [Mac 隔离升级验收](docs/verification/github-release-update.md)。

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

修改微信接入或收发前阅读并同步[微信渠道指南](src/channels/weixin/AGENTS.md)。仅用临时 SESSION_TO_BOT_HOME、模拟渠道和 Agent 自动验收。真实扫码、实发消息、推送、合并和发布需另获相应授权。使用 `pnpm run test:e2e` 运行隔离浏览器回归，需要 Python Playwright 与 Chromium。

Windows 用 `pnpm run dist:win:setup` 构建安装包与 ZIP，macOS 用 `pnpm run dist:mac`。CLI 入口分别为 stb.cmd、Contents/Resources/app/bin/stb 和源码构建的 node dist/cli/main.js。用 `stb status --json` 核对 PID 和版本，示例见 [README](README.md)。验收需区分模拟、包内程序、系统安装和实际送达。
