# Session to Bot 共享 Codex Desktop 会话 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在同一台电脑上让钉钉单聊、群聊和 Codex Desktop 共用原会话及其桌面后台，解决共享会话争抢写锁的问题。

**Architecture:** 把桌面共享做成现有一对一绑定的执行方式。桥接经本机 Codex 协议提交带稳定 ID 的队列项，由原桌面后台执行，并从原会话按 ID 查回最终答复。SQLite 保存关联和投递阶段，执行前验证权限和桌面状态，回复前再次确认绑定版本。

**Tech Stack:** TypeScript、Node.js `>=24.15 <25`、pnpm 10.31.0、`node:sqlite`、Codex App Server 本机 stdio JSON-RPC、Vitest、现有 Next.js 管理页和 Commander CLI。

**Spec:** [共享 Codex Desktop 会话设计](../specs/2026-11-25-codex-desktop-shared-queue-design.md)

**实施进度（2026-11-27）** 适配器、投递恢复、执行方式控制和管理页已接入。源码测试 18 个文件、75 项通过，Node 与 Web 类型检查及构建通过。当前先验收本机 macOS 源码运行，Windows 和双平台安装包继续按任务 5 验收。实机结果以[验收记录](../../verification/codex-desktop-shared-queue.md)为准。

## Global Constraints

- 用户已确认共享上下文范围，以及只在可验证受限策略的环境中启用。绑定者决定钉钉侧可用范围，单聊和群聊无需再单独授权。服务与凭据保留在本机，无需 SSH。
- Codex Desktop 必须运行并载入原会话。桌面未载入或无法验证权限时，结束本次投递。已确认桌面忙碌可以在桥接内等待最多 30 秒。队列观察沿用现有 30 分钟执行预算，撤回请求最多等待 5 秒。
- 保留原 `sessionId`、工作目录、一对一绑定和 90 天消息留存。共享模式不获取第二把写锁，也不使用 `thread/resume`、`turn/start` 或 `turn/interrupt`。旧绑定默认 `direct`。
- 受限策略约束所有能接手原会话的进程，包括重启后的执行。任务 0 验证失败时，该平台的共享方式不可启用。扩大日常桌面权限配置的影响范围需要单独确认。
- macOS arm64 与 Windows x64 的发布验收以各自支持的稳定 Codex 版本和实际安装包为准。前次 Alpha 实验只作为机制试验记录。

## Review Focus

- 同 PID 的旧证据、后台重启或权限变化都不能放行一次提交。任务 0、1。
- 桌面手工发送同文和两条钉钉同文同时出现时，每条回复仍有唯一归属。任务 1、3、5。
- Codex 已收件但回执丢失时，重启只能查已有投递。任务 2、3。
- 绑定执行方式切换、停止和远端完成乱序时，旧轮次不能回包，撤回结果必须有明确证据。任务 2、3。
- 升级旧库或旧 CLI 继续调用 `bind` 时，旧投递只沿原路径处理，已有共享设置不会被重复绑定请求覆盖。任务 2、4。

## Files

| 路径 | 职责 |
| --- | --- |
| `src/agents/codex/desktop-queue.ts`、`desktop-queue.test.ts` | 队列请求和严格的轮次身份匹配。`src/agents/codex/app-server.ts` 区分 RPC 明确拒绝与传输中断。权限与持锁进程的检查放在 `src/agents/codex/desktop-readiness.ts` 及其测试中，依据任务 0 的证据实现。 |
| `src/core/contracts.ts`、`store.ts`、`store.test.ts` | 执行模式及其版本、可恢复队列状态和 SQLite 迁移。 |
| `src/core/bridge.ts`、`bridge.test.ts`、`runtime.ts`、`runtime.test.ts`、`main.ts` | 按绑定选择执行路径，装配共享适配器，协调停止、撤回和恢复。 |
| `src/core/control-protocol.ts`、`control.test.ts`、`src/cli/main.ts`、`main.test.ts` | 本机控制协议校验、执行模式设置和状态读取。 |
| `src/web/app/session-workspace.tsx`、`README.md` | 现有会话详情中的执行方式、共享说明和状态。托盘沿用现有状态与启停命令。 |
| `docs/verification/codex-desktop-shared-queue.md` | 协议、权限、安装包和真实钉钉往返的实测证据。 |

---

### Task 0 · 验证执行权限与队列关联

**执行状态（2026-11-25）** macOS 协议与重启实验已完成，受管权限待验证。Windows 未实测。详见[验收记录](../../verification/codex-desktop-shared-queue.md)，任务 1 暂未开始。

**当前 Mac 复核（2026-11-26）** 已用日常 Codex 用户目录读回原会话的两轮验收记录。受管配置未生效，管理员认证及重启后的验证仍待完成。后续继续使用当前 Mac。

**受管策略预检（2026-11-26）** 在当前 Mac 上已验证临时受管配置可阻止项目外读写、命令联网及提升权限。原桌面后台在观察窗口内未退出，跨重启执行仍待验证。已验证配置和回滚任务清理完成。

**桌面重启复验（2026-11-26）** 新桌面后台已加载只读受管策略。原「会话测试」的验收消息已入队，观察窗口内该会话未载入，消息随后撤回。系统配置及当前桌面权限已恢复，任务 0 仍待原会话接手证据。

**原会话接手复验（2026-11-26）** 当前 Mac 上，旧桌面已退出，新桌面后台持锁并按关联 ID 完成了原「会话测试」的队列轮次。轮次维持受管只读，重启后项目外读写、命令联网和权限放宽均被拒绝。测试结束后已恢复系统配置和桌面权限。此项验证通过，产品接入、受管模式下的真实渠道复验及 Windows 验收仍待完成。

**产出** `docs/verification/codex-desktop-shared-queue.md`，按系统记录桌面端及 CLI 版本、支持的 RPC、真实持锁进程的识别依据、策略作用域、可重现的阻断测试和结果。用合成会话、专用项目目录和测试机器人，保护日常会话及凭据。

- [ ] 在两个平台分别用 `codex --version` 和 `codex app-server generate-ts --experimental --out <临时目录>` 核对 `ThreadQueueAddParams`、`ThreadQueueListResponse`、`ThreadQueueDeleteResponse`、`ThreadTurnsListParams` 和 `ThreadItem`。确认 `clientUserMessageId`、`clientId`、`itemsView: 'full'` 和 `deleted`。记录每个平台实机可用性。
- [ ] 用独立协议进程向桌面已载入的合成会话提交自定 UUID。从同一会话的归档轮次读回等值的 `userMessage.clientId` 和 `turnId`。同时提交两条同文消息，并让桌面手工发送同文，确认只得到两个可关联、各自独立的机器人轮次。前后核对原会话唯一写入者仍为同一桌面后台。
- [ ] 用受保护的 Codex 管理策略测试实际执行。验证正常文本成功，合成项目外的哨兵文件读写和命令联网尝试被拒绝，未批准的 MCP、插件、钩子、浏览器或桌面工具无法提供替代路径。以实际策略执行结果证明边界，不用另一进程的用户配置或历史权限记录代替。
- [ ] 记录如何从本机可读证据识别真实持锁桌面后台、目标工作目录及有效策略。重启桌面，重测无策略、不同身份、相同 PID 的过期证据、手动切换权限和旧队列被新进程接手。只有全部可能接手的进程仍受约束，才可记录为通过。普通权限的测试只核对提交被阻止，不向该后台发送验收命令。
- [ ] 验证 `thread/queue/delete` 能撤回指定未开始队列项。对已开始轮次、回执不足和超时分别记录结果，确认撤回判断不依赖提示文本。
- [x] 每个平台分别标记 `passed`、`blocked` 或 `not_tested`。仅曾通过 Alpha 或无法证明权限时，保持对应平台共享能力禁用。若两个平台都没有通过证据，停在能力验证并带实测结果回到方案选择。若只有一个通过，可在其上开发和测试通用实现，完整发布仍需双平台通过。

### Task 1 · 实现受控的 Codex 桌面队列适配器

**文件** `src/core/contracts.ts`、`src/agents/codex/app-server.ts`、`desktop-queue.ts`、`desktop-readiness.ts` 和后两者的 `.test.ts`。

**接口** `DesktopQueueReadiness = 'ready' | 'busy' | 'not_loaded' | 'unsupported' | 'policy_unverified'`。`QueueRef = { session: SessionRef; clientUserMessageId: string; queueItemId?: string }`。`DesktopQueueAdapter` 提供 `check(session: SessionRef, signal: AbortSignal): Promise<DesktopQueueReadiness>`、`submit(ref: QueueRef, text: string, maySubmit: () => boolean, signal: AbortSignal): Promise<QueueSubmission>`、`observe(ref: QueueRef, signal: AbortSignal): Promise<QueueObservation>`、`withdraw(ref: QueueRef, signal: AbortSignal): Promise<'withdrawn' | 'unconfirmed'>`。`QueueSubmission` 的 `kind` 为 `accepted`（带 `queueItemId`）、`rejected`、`uncertain` 或 `blocked`（带 `readiness`，包含 `revoked`）。`QueueObservation` 的 `kind` 为 `queued`（带 `queueItemId`）、`running`（带 `turnId`）、`completed`（带 `turnId` 和 `text`）、`failed`（带 `turnId`）或 `unresolved`。

- [ ] 写 `denies_unverified_or_stale_owner`、`relates_only_one_user_item_to_a_reply`、`withdraws_only_the_exact_queued_message`、`classifies_lost_receipts_as_uncertain`。断言 `queueAddCalls === 0` 覆盖权限未知、后台更替和 `maySubmit() === false`，同文及多输入轮次不能错误返回 `completed`，`deleted: false` 返回 `unconfirmed`，发送后关闭连接返回 `uncertain`。
- [ ] 运行 `pnpm test src/agents/codex/desktop-queue.test.ts src/agents/codex/desktop-readiness.test.ts`，确认新增测试因实现缺失失败。
- [ ] 实现 `checkDesktopReadiness(session: SessionRef, signal: AbortSignal): Promise<DesktopQueueReadiness>`，只启用任务 0 实证通过的构建与策略组合。策略证据一旦无法绑定当前进程、会话或策略世代，返回 `policy_unverified`。没有对应平台能力时返回 `unsupported`。
- [ ] 让 `openAppServer` 用 `CodexRpcResponseError` 保留结构化 RPC 错误码，继续保留现有 `CodexActiveWriterError`。只有任务 0 证实未入队的明确拒绝才映射为 `rejected`，传输中断或其他不确定结果映射为 `uncertain`。
- [ ] 实现 `createDesktopQueue(executable: string, check: DesktopQueueAdapter['check'], createRpc = openAppServer): DesktopQueueAdapter`。复用 `Rpc`，在该实例初始化时请求实验协议，提交前重新检查条件并在发送请求前同步调用 `maySubmit`。用 `thread/turns/list` 的完整项读取和不透明游标查找单用户输入轮次，从该已完成轮次中只取最终答复。用 `thread/queue/list` 找待执行项，`thread/queue/delete` 前核对消息 ID 与队列项 ID。超时和取消均关闭本次辅助连接。
- [ ] 复跑本任务测试及 `pnpm test src/agents/codex/agent.test.ts`、`pnpm run typecheck`，通过后提交 `feat: add verified Codex Desktop queue adapter`。

### Task 2 · 保存执行版本和投递阶段

**文件** `src/core/contracts.ts`、`store.ts`、`store.test.ts`。

**接口** `ExecutionMode = 'direct' | 'desktop-queue'`。`SessionBinding` 增加 `executionMode` 和 `executionRevision: number`。Store 增加 `setExecutionMode(robotId: string, bindingId: string, expectedRevision: number, mode: ExecutionMode): SessionBinding | undefined`。共享投递扩展 `pendingFor` 的记录，返回状态、`clientUserMessageId?`、`queueItemId?` 和 `observeUntil?`。Store 增加 `beginSharedSubmission(id: number, clientUserMessageId: string, observeUntil: number): boolean`、`recordQueueReceipt(id: number, queueItemId: string): void`、`beginSharedReply(id: number): boolean` 和 `requestQueueWithdrawal(id: number): void`。

- [ ] 写 `migrates_legacy_bindings_without_changing_identity`、`advances_execution_revision_only_on_a_change`、`recovers_queue_receipts_without_replaying_sending`、`late_receipt_does_not_undo_withdrawal`。断言老数据读出 `direct` 和版本 `0`，同模式更新不增加版本，过期版本更新返回 `undefined`。无回执的 `shared_submitting`、已收件的 `shared_observing` 和待撤回的 `shared_withdrawing` 能重新查回，`shared_sending` 重启后为 `uncertain`，迟到的回执可补齐队列项 ID，但不能撤销停止回包的状态。
- [ ] 运行 `pnpm test src/core/store.test.ts`，确认新增测试因字段和阶段缺失失败。
- [ ] 在现有迁移事务里为 `session_bindings` 增加模式和版本列，为 `deliveries` 增加消息 ID、队列项 ID、观察截止时间。兼容老 JSON，已有会话绑定使用 `direct` / `0` 默认，老聊天投递也只能匹配该初始版本。继续按 `(robot_id, message_id)` 去重，以显式列写入兼容数据库升级。
- [ ] 实现状态读写。外部提交前原子写入 `shared_submitting` 及消息 ID，在仍处于该阶段时回执推进到 `shared_observing`，第一段回包前标记 `shared_sending`。撤回意图写入 `shared_withdrawing`。扩展 `pendingSessions` 和 `pendingFor`，让恢复工作先处理同会话的在途共享记录，再处理新消息。保留 `recordSent` 按片段去重和过期正文清理，普通 `running` 在重启后仍变为 `uncertain`。
- [ ] 复跑本任务测试和 `pnpm run typecheck`，通过后提交 `feat: persist desktop queue delivery state`。

### Task 3 · 接入恢复、撤回及原路回复

**文件** `src/core/bridge.ts`、`bridge.test.ts`、`runtime.ts`、`runtime.test.ts`、`main.ts`。

**接口** `createBridge({ ..., desktopQueue?: DesktopQueueAdapter })` 和 `createRuntime({ ..., desktopQueue?: DesktopQueueAdapter })` 复用任务 1 的执行状态与任务 2 的持久化接口。现有 `AgentAdapter.continueSession` 服务 `direct` 模式。

- [ ] 写 `deduplicates_while_waiting_for_the_desktop`、`recovers_queue_submission_without_a_second_submit`、`expires_busy_without_enqueuing_later`、`stops_and_rebinds_without_a_late_group_reply`。断言重投与恢复后 `submit` 最多一次，假时钟推进 30 秒后不再提交，撤回未确认时终态为 `uncertain`，歧义结果不发送，原路由收到且仅收到匹配轮次结果。补 `crash_after_first_reply_chunk_keeps_the_confirmed_chunk`，断言恢复后的 `sendText` 未调用。
- [ ] 运行 `pnpm test src/core/bridge.test.ts src/core/runtime.test.ts`，确认新增共享路径断言失败。
- [ ] 在 `drain` 按绑定执行方式分发。共享路径使用已有会话 worker。共享提交前写关联 ID，`busy` 在本地有限等待，其他不可用状态结束本次投递。回执缺失和重启都只用观测查找同一 ID。无匹配或多轮符合时到期记 `uncertain`，切勿回到 `direct`。超时、停止、切换模式和解绑时先持久化撤回意图，再用独立的 5 秒撤回预算处理，撤回不等待渠道在线。相同会话的旧版本退出前，worker 不启动第二次共享提交。开始或完成的桌面轮次不发送中断命令。
- [ ] 在发送第一段前调用 `beginSharedReply`。沿用渠道在线检查、绑定校验和原 `ReplyTarget`。回包失败或结果未知时保留已确认片段。状态消息区分「请在 Codex Desktop 打开该会话后重发」「会话仍忙，请稍后重发」「当前环境无法验证 Codex 权限」和「本次结果未知，请在桌面查看」。
- [ ] 在 `startDaemon` 使用同一 Codex 可执行路径配好共享适配器，并传入 `createRuntime`。复跑 `pnpm test src/core/bridge.test.ts src/core/runtime.test.ts src/core/store.test.ts` 和 `pnpm run typecheck`，通过后提交 `feat: route shared bindings through the Desktop queue`。

### Task 4 · 提供本机启用入口和可读状态

**文件** `src/core/contracts.ts`、`control-protocol.ts`、`control.test.ts`、`runtime.ts`、`runtime.test.ts`、`src/cli/main.ts`、`src/cli/main.test.ts`、`src/web/app/session-workspace.tsx`、`README.md`。

**接口** 新增经现有 IPC 鉴权的 `{ command: 'setExecutionMode'; robotId: string; bindingId: string; expectedRevision: number; mode: ExecutionMode; acceptSharedContext?: true }`。`WorkspaceBinding` 返回模式和版本，`SessionWorkspace` 增加 `desktopReadiness?: DesktopQueueReadiness`。CLI 新增 `execution-mode --robot <id> [--mode <direct|desktop-queue>] [--accept-shared-context]`。省略 `--mode` 时读取现状。

- [ ] 写 `requires_explicit_shared_context_consent`、`rejects_stale_binding_and_preserves_robot_status`、`keeps_old_bind_cli_behavior`。断言缺少确认时不修改绑定，非整数或陈旧版本失败，权限不可验证不会切换模式，机器人保持 `connected` 但共享执行状态可为 `not_loaded`。CLI 开启前读取当前版本，普通 `bind` 不发送模式变更。
- [ ] 运行 `pnpm test src/core/control.test.ts src/core/runtime.test.ts src/cli/main.test.ts`，确认新增命令因缺少实现失败。
- [ ] 在 `parseControlRequest` 验证模式和非负安全整数，启用共享要求 `acceptSharedContext: true`。在现有串行管理队列里核对绑定及版本，验证已载入桌面和权限后切换。关闭共享可在桌面离线时操作。切换后唤醒 worker 处理旧版本的撤回。保留扫码自动绑定到原会话的流程。
- [ ] 在已绑定会话详情增加「桌面共享」设置。首次启用提示「Codex 可能在回复中引用这条桌面会话的历史，以及此前来自其他钉钉聊天的内容。请确认机器人可用范围内的成员可以共享这些上下文。」本机接受后才提交。继续分别显示渠道连接状态和桌面执行状态。用真实浏览器验收启用、拒绝和关闭，确认切换会话后迟到响应不会改写当前详情。CLI 通过同一命令和版本检查操作。
- [ ] 更新 README 的启用条件和异常处理。复跑本任务测试及 `pnpm run typecheck`、`pnpm run build:web`，通过后提交 `feat: expose desktop queue mode in local controls`。

### Task 5 · 双平台安装与实机验收

**文件** `docs/verification/codex-desktop-shared-queue.md`。复用 `scripts/package.ts` 生成安装包。

- [ ] 按仓库 Node 版本运行 `pnpm install --frozen-lockfile`、`pnpm test`、`pnpm run typecheck`。在 macOS arm64 和 Windows x64 分别运行 `pnpm run package`，记录产物 SHA-256。交叉构建可作为构建证据，实际 Windows 验收使用本机 Windows 安装包。
- [ ] 用隔离的 `SESSION_TO_BOT_HOME` 和测试机器人安装复验。保持桌面载入合成验收会话，通过 DWS 分别发单聊、测试群 @。预存验收词只出现在目标会话。读回原聊天及桌面原会话 ID、turn ID、写入进程和投递状态，核对每个来源都正确。
- [ ] 验收桌面同文并发、渠道重投、桥接重启、桌面重新载入、回执丢失、解绑、停止桥接、托盘退出及回包中断。核对已提交的旧消息只有在确认撤回后才显示撤回，迟到回复和本机独立轮次不会发往钉钉。用现有 `direct` 绑定走一次旧包升级对照。
- [ ] 分平台记录源码测试、安装包、真实收发、权限负例、待验证项。两平台均通过才可标记完整交付。提交验收记录 `docs: record shared Desktop queue acceptance`。
