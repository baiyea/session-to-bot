# Session to Bot MVP Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 用 macOS 和 Windows 托盘管理钉钉机器人，让钉钉单聊或群聊续接一个已保存、当前空闲的 Codex 会话。

**Architecture:** Node.js 后台负责连接、路由与持久化。托盘、CLI 和 Next.js 管理后台通过同一套本机控制接口访问后台。Next.js 按需启动，由默认浏览器打开。

**Tech Stack:** TypeScript、Node.js 24 LTS（最低 24.15）、pnpm 10.31.0、Vitest、SQLite（`node:sqlite`）、DingTalk Stream、Codex App Server、`@trayjs/trayjs`、Commander、Next.js App Router。

**Spec:** [首版设计](../specs/2026-11-23-session-to-bot-design.md)

**验收记录**见 [Session to Bot 首版验证](../../verification/mvp.md)。

## 验收状态

- [x] macOS arm64 实机验收通过（2026-11-24）。覆盖 DMG 安装副本、原生托盘四项操作、默认浏览器、本机管理与 CLI、真实钉钉单聊和群聊续接同一个 Codex Desktop 会话，以及停桥、退出和重启恢复。对应任务 1、2、4、5、6、7 的 macOS 验收项。
- [ ] Windows x64 实机验收。便携 ZIP 已交叉打包，仍需在 Windows 核对桌面入口、托盘、默认浏览器、凭据存储和真实钉钉收发。

## 全局约束

- 首版交付钉钉与 Codex 的文本收发。Claude Code、飞书、微信、活动会话双端同步、流式卡片及附件留到后续。
- 产品代码用 TypeScript。安装包携带 Node.js 与对应平台的托盘组件。仅用系统默认浏览器呈现页面。
- 本机单用户管理，Web 只监听 `127.0.0.1`。同一用户只运行一个后台实例。
- 后台是 SQLite、系统凭据存储和渠道连接的唯一所有者。每个机器人和聊天组合最多有一个目标会话。Agent 按会话串行。
- 始终保存原 Codex 会话 ID。续接失败时报告错误，避免静默新建或自动重放结果不确定的任务。
- 先验证 macOS 和 Windows 的发行入口与桌面来源的 Codex 会话，再实现和验收完整产品。实机阻塞需记录原平台及复现条件。

## 审查重点

- Windows 安装后从桌面启动时，托盘可用且没有控制台窗口或闪窗。任务 1、7。
- Codex 桌面端创建的会话可被发现并以同一 ID 继续。旧会话不可用或需要审批时，原聊天收到可处理的结果。任务 2、4、7。
- 重复事件与崩溃交叠时，只有尚未交给 Agent 的任务可自动继续。任务 3、4。
- 重新绑定与原任务完成交叠时，旧结果不会发到新绑定的聊天。任务 3。
- 浏览器跨站请求和本机其他用户无法触发管理命令。服务启动期间端口冲突时，托盘只打开本应用实例。任务 5、6。

## 文件分工

| 路径 | 文件与职责 |
| --- | --- |
| `src/core/` | `contracts.ts` 定义运行接口，`store.ts` 持久化数据，`bridge.ts` 编排会话，`credentials.ts` 对接系统凭据，`control.ts`、`control-client.ts` 提供管理协议，`web-server.ts` 管理 Next.js 进程，`main.ts` 装配运行时。 |
| `src/channels/dingtalk/` | `channel.ts` 管理 Stream 与消息 API，`event.ts` 解析钉钉事件和原聊天回复地址。 |
| `src/agents/codex/` | `app-server.ts` 管理 stdio JSON-RPC，`agent.ts` 负责列出和续接 Codex 会话。 |
| `src/cli/` | `main.ts` 实现 Commander 命令、人可读输出及 `--json`。 |
| `src/tray/` | `main.ts` 实现菜单和浏览器入口，`menu.ts` 根据后台状态生成菜单，`launch.ts` 为桌面启动入口。 |
| `src/web/` | `next.config.ts` 配置独立构建，`app/` 实现页面与管理路由，`admin-session.ts` 管理浏览器登录态。 |
| 根目录与 `scripts/` | `package.json`、锁文件、TS 编译配置和构建忽略项放在根目录。`scripts/package.ts` 组装安装产物。测试放在被测模块旁。 |

`src/web` 是 Next.js 项目根，运行 `next dev src/web`、`next build src/web`。将 `outputFileTracingRoot` 指向仓库根，使 Web 可引用 `core/control-client.ts`。Web 构建与 Node CLI、托盘、桥接服务的 TS 编译分开。 [Next CLI 目录参数](https://nextjs.org/docs/app/api-reference/cli/next)、[standalone 文件追踪](https://nextjs.org/docs/app/api-reference/config/next-config-js/output)

## 接口约定

- `ChatRef` 由 `robotId`、`chatId` 标识，`SessionRef` 由 `agent`、`sessionId`、`cwd` 标识。`InboundMessage` 包含 `chat: ChatRef`、`messageId`、`senderId`、`text` 和渠道可序列化的 `replyTarget`。`Binding` 包含 `chat`、`session`、`allowedSenderIds` 和变更时更新的 `revision`。
- `ChannelAdapter.connect(onMessage: (message: InboundMessage) => Promise<void>): Promise<void>`。接收回调成功后才确认平台事件。`disconnect(): Promise<void>`。`sendText(target: InboundMessage['replyTarget'], text: string): Promise<void>`。
- `AgentAdapter.listSessions(): Promise<SessionSummary[]>`。`continueSession(session: SessionRef, text: string, signal: AbortSignal): Promise<TurnResult>`。`SessionSummary` 在 `SessionRef` 上增加 `title`。`TurnResult` 用 `completed`、`approval_required`、`session_unavailable`、`interrupted`、`failed` 区分结果，成功时返回文本。
- `requestControl(request: ControlRequest): Promise<ControlResponse>` 由托盘、CLI 和 Next.js 共用。`ControlRequest` 按 `command` 区分 `status`、`start`、`stop`、`shutdown`、`openWeb`、`listRobots`、`testRobot`、`saveRobot`、`listChats`、`listSessions`、`listBindings`、`bind`、`unbind`；`ControlResponse` 为 `{ ok: true, data }` 或 `{ ok: false, code, message }`。`openWeb` 仅供本地可信入口调用，由后台返回已就绪的管理后台 URL。
- `bind` 接收 `chat`、`session: Pick<SessionRef, 'agent' | 'sessionId'>` 和 `allowedSenderIds`，后台根据已发现的聊天和已列出的会话校验后补齐工作目录并生成 `revision`。单聊授权对象是已发现的对端用户，群聊授权对象由管理者从观察到的成员中选择。`unbind` 只接收 `chat`。CLI 对应 `bind --robot <id> --chat <id> --session <id> [--allow-sender <id>...]` 和 `unbind --robot <id> --chat <id>`。`status` 返回 `state`、`pid`、机器人连接状态和最近处理结果。服务未启动时 CLI 本地报告 `stopped`。

## Task 1 · 验证双平台托盘与安装入口

**文件** `package.json`、`pnpm-lock.yaml`、`tsconfig.json`、`.gitignore`、`src/tray/launch.ts`、`src/tray/main.ts`、`scripts/package.ts`。

- [ ] 定义 `pnpm test` 为 `vitest run`，`pnpm run typecheck` 检查 Node 源码，`pnpm run build:node` 编译到 `dist`。为目标平台固定 Node.js 24 LTS 的同一可用补丁版本和 `@trayjs/trayjs` 的已验证版本。
- [ ] 写桌面验收用例 `launch_installed_tray`。双击已安装入口，预期只出现原生托盘。菜单能打开默认浏览器中的本机测试页，退出后托盘和本应用测试服务消失。Windows 从资源管理器启动，全程没有控制台或闪窗。记录首次跑用例的缺项。
- [ ] 做最小可安装样例。用 `trayjs` 建立菜单，通过系统默认浏览器命令打开本机服务 URL。Windows 子进程以隐藏窗口启动。发布入口单独打包，优先验证 Node SEA 启动器加随包 Node.js。Windows 验证 GUI subsystem 入口，派生进程使用 `windowsHide: true`。这一步选择安装入口，Next.js 留到任务 6。
- [ ] 在 macOS 与 Windows 用安装产物复跑用例。记录系统版本、CPU 架构、安装体积、冷启动与控制台表现。两端入口通过后提交，任一端失败时记录具体阻塞，同时继续独立的 Codex 接入验证。 [Node SEA](https://nodejs.org/api/single-executable-applications.html)、[Windows 子系统](https://learn.microsoft.com/en-us/cpp/build/reference/subsystem-specify-subsystem)

## Task 2 · 续接 Codex 桌面会话

**文件** `src/core/contracts.ts`、`src/agents/codex/app-server.ts`、`src/agents/codex/agent.ts`、`src/agents/codex/agent.test.ts`。

- [ ] 写失败用例 `continues_requested_session`、`reports_missing_session`、`declines_local_approval`。断言 `expect(resume.threadId).toBe('existing-session')`、`expect(rpcMethods).not.toContain('thread/start')`、`expect(result.kind).toBe('approval_required')`。用 stdio 协议替身验证审批被拒绝且进程可继续接收后续请求。
- [ ] 运行 `pnpm test src/agents/codex/agent.test.ts`，确认首次因适配器未实现而失败。
- [ ] 实现 `AppServerClient` 和 `createCodexAgent(executable: string): AgentAdapter`。通过 `spawn` 运行本机 Codex，以 stdio JSON Lines 握手和通信。用 `thread/list` 分页找会话，`thread/resume` 后按固定 ID `turn/start`，按 turn ID 收集最终文本。遇审批按协议回复拒绝并结束本轮，失效时返回 `session_unavailable`。
- [x] 复跑测试。在桌面端创建的测试会话预存合成验收词。释放写锁后，分别从真实钉钉单聊与群聊续接原 ID 并核对回包。Codex 版本、写锁复现条件及结果见验收记录。 [Codex App Server](https://github.com/openai/codex/blob/main/codex-rs/app-server/README.md)

## Task 3 · 持久化绑定与消息路由

**文件** `src/core/store.ts`、`src/core/bridge.ts`、`src/core/bridge.test.ts`。

- [ ] 用临时 SQLite 和渠道、Agent 替身写覆盖 `ignores_duplicate_events`、`serializes_same_session`、`rejects_unbound_or_unapproved_sender`、`drops_reply_after_rebind`、`recovers_pending_without_replaying_in_flight` 的失败用例。断言 `expect(agentCalls).toHaveLength(1)`、`expect(maxConcurrentForSession).toBe(1)`、`expect(replyCalls).toEqual([])`。重启时断言待执行消息被继续处理、执行中消息标为不确定。
- [ ] 运行 `pnpm test src/core/bridge.test.ts`，确认首次因存储或路由未实现而失败。
- [ ] 实现 `openStore(path: string): BridgeStore`、`createBridge(options: BridgeOptions): Bridge`。`Bridge.accept(message: InboundMessage): Promise<void>` 同事务更新聊天发现和投递记录，唯一键为 `(robotId, messageId)`，绑定唯一键为 `(robotId, chatId)`。提交后唤醒该会话队列。领取消息时保存处理状态和绑定版本，执行前、回复前核对仍是原绑定。临时权限失败可通过管理状态查看，未知结果保留错误状态供人工处理。
- [ ] 复跑同一测试并跑 `pnpm run typecheck`。确认并发、重启与换绑测试通过后提交。

## Task 4 · 接通钉钉单聊与群聊

**文件** `src/channels/dingtalk/event.ts`、`src/channels/dingtalk/channel.ts`、`src/channels/dingtalk/channel.test.ts`、`src/core/credentials.ts`。

- [ ] 写失败用例 `acknowledges_after_durable_accept`、`sends_to_original_direct_or_group_target`、`stops_when_disconnected`、`redacts_secrets_on_connection_error`。断言 `expect(calls).toEqual(['accept', 'ack'])`。发送测试分别断言单聊用户 ID、群聊 `openConversationId`，并用已过期的会话回复地址验证仍能按原聊天路由。
- [ ] 运行 `pnpm test src/channels/dingtalk/channel.test.ts`，确认适配器尚未实现。
- [ ] 实现 `createDingTalkChannel(config: DingTalkConfig): ChannelAdapter`，按钉钉 Stream 协议通过 Node.js WebSocket 接入机器人回调，并使用钉钉机器人发送 API。按事件生成原会话回复地址，单聊用允许的用户 ID，群聊用群会话 ID。连接失败返回可读结果。用 `CredentialStore.get/set/delete(robotId)` 封装 macOS Keychain 和 Windows Credential Manager，优先验证 `@napi-rs/keyring` 的预编译包。配置库只存凭据引用。
- [ ] 复跑测试和类型检查。用真实钉钉机器人测试单聊、群聊、断线恢复和凭据存取。借用 `open-im` 源码时记录来源提交并保留许可。提交通过的任务。 [钉钉 Stream](https://opensource.dingtalk.com/developerpedia/docs/learn/stream/overview/)、[机器人发送接口参考](https://github.com/DingTalk-Real-AI/dingtalk-channel-sdk-python/blob/main/SPEC.zh-CN.md)、[凭据库](https://www.npmjs.com/package/@napi-rs/keyring)

## Task 5 · 后台服务、本机控制、托盘与 CLI

**文件** `src/core/control.ts`、`src/core/control-client.ts`、`src/core/main.ts`、`src/core/control.test.ts`、`src/tray/menu.ts`、`src/tray/main.ts`、`src/cli/main.ts`、`src/cli/main.test.ts`。

- [ ] 写失败用例 `concurrent_launch_uses_one_service`、`rejects_unauthenticated_ipc`、`stop_keeps_management_alive`、`shutdown_releases_owned_processes`。断言并发启动返回同一 PID，缺失鉴权请求收到 `unauthorized`，停止桥接后 `status` 仍返回 `stopped`。添加 CLI 用例验证 `status --json` 的 stdout 只有一条合法 JSON。
- [ ] 运行 `pnpm test src/core/control.test.ts src/cli/main.test.ts`，确认控制协议和 CLI 尚未实现。
- [ ] 实现 `startControlServer(handler: ControlHandler)`、`requestControl` 和后台服务入口。采用 Unix socket / Windows named pipe，验证当前用户隔离和受当前用户保护的鉴权令牌。CLI `start` 可启动单实例后台，`stop` 停止渠道、取消本应用运行中的回合，`shutdown` 关闭本应用拥有的进程。暂停期间保留尚待执行的消息，重启后按当前绑定决定是否继续。未启动时 `stop` 幂等成功，`status --json` 输出 `stopped`。绑定与解绑复用同一命令。连接状态由托盘读取，菜单显示真实状态。
- [ ] 复跑测试与类型检查。分别在 macOS、Windows 验证真实的 IPC 启停、失效地址恢复以及双启动。提交通过的任务。

## Task 6 · Next.js 本机管理后台

**文件** `src/web/next.config.ts`、`src/web/tsconfig.json`、`src/web/admin-session.ts`、`src/web/admin-session.test.ts`、`src/web/app/layout.tsx`、`src/web/app/page.tsx`、`src/web/app/api/bootstrap/route.ts`、`src/web/app/api/control/route.ts`、`src/core/web-server.ts`、`src/core/web-server.test.ts`。

- [ ] 写失败用例 `bootstrap_is_single_use`、`rejects_foreign_origin_or_host`、`rejects_unauthenticated_action`、`opens_only_verified_server_when_port_is_taken`。断言 `expect(secondRedemption.status).toBe(401)`、`expect(foreignPost.status).toBe(403)`。端口冲突时托盘 URL 必须属于通过本应用就绪校验的实例。
- [ ] 运行 `pnpm test src/web/admin-session.test.ts src/core/web-server.test.ts`，确认首次因管理会话或 Web 启动器未实现而失败。
- [ ] 实现 `ensureAdminWeb(): Promise<URL>`，让后台按需启动 Next.js standalone，严格绑定 `127.0.0.1`。用短期一次性口令建立 HttpOnly、SameSite 管理会话。管理 Route Handler 校验 Host、Origin 和会话后再调用 `requestControl`，只暴露页面用的命令。按设计实现机器人配置与测试、已发现聊天和授权成员、会话选择、绑解绑及处理状态。
- [ ] 复跑测试和类型检查，运行 `pnpm run build:web`，该命令执行 `next build src/web`。启动独立产物并通过默认浏览器走完配置、绑定、打开第二次及停止桥接后继续管理。提交通过的任务。

## Task 7 · 打包及端到端验收

**文件** `scripts/package.ts`、`package.json`、`README.md`、`docs/verification/mvp.md`。

- [x] 组装 macOS arm64 DMG 和 Windows x64 便携 ZIP。随附 Node.js、对应平台的托盘与凭据组件、应用编译文件和 Next.js standalone，包含静态资源。记录各产物的架构、签名和 SHA-256。
- [x] 运行 `npm ci`、`npm test`、`npm run typecheck`、`npm run build:node`、`npm run build:web`，均通过。
- [x] 用 macOS 安装产物验收真实钉钉单聊与群聊。核对同一 Codex Desktop 会话的上下文、会话 ID 和原聊天回包，覆盖网页关闭后回复、停止与退出、重启恢复、已解绑及未授权群成员。用托盘实际点按打开管理后台、停止和启动桥接以及退出。结果见验收记录。
- [ ] 用 Windows x64 便携 ZIP 在实机复跑桌面启动、托盘、管理页、关闭后清理、IPC、Credential Manager 和真实钉钉收发。应用使用随包 Node.js，Codex 由本机安装并完成授权。
