# Session to Bot 三栏会话管理 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 交付按平台和会话浏览、扫码自动建立一对一绑定、查看两端状态及最近 90 天机器人消息的本机管理页。

**Architecture:** 复用本机 IPC、Next.js 管理鉴权、SQLite 和系统凭据库。一个机器人与一个 Agent 会话的绑定是路由主记录，单聊和群聊准入沿用聊天授权，历史正文保存在独立表。先在 Codex 与已配置的钉钉机器人上交付本机功能，再实测扫码和新增适配器。

**Tech Stack:** TypeScript、Node.js 24.22.3、pnpm 10.31.0、React、Next.js App Router、`node:sqlite`、Vitest。

**Spec:** [三栏会话管理设计](../specs/2026-11-24-session-workspace-design.md)

## Global Constraints

- 保留 `127.0.0.1` 管理入口、现有鉴权和系统凭据库，生产验证分别覆盖 macOS arm64 和 Windows x64。
- 每个会话最多一个机器人，每个机器人最多一个会话。扫码创建成功后自动绑定发起当时的目标会话。
- 机器人消息仅保存在本机，按每条消息的收发时间起算，保留 90 天，到期自动清理。界面只读展示经机器人收发的文本。
- 保留原聊天回包、发送者授权、重复投递去重、按会话串行和本机审批行为。旧数据迁移使用隔离副本验证。
- 阶段一使用当前可验收的 Codex 与钉钉。真实扫码、飞书、Claude 各自按实测结果开放。

## Review Focus

- 同一机器人已有单聊和群聊路由时，两条原路由进入同一绑定，授权和回包目标各自保留。任务 1。
- 钉钉分段发送中途失败，只记录服务端已经确认的片段。任务 2。
- 切换会话时，前一会话迟到的状态和历史响应不能覆盖右栏。任务 3。
- 同一扫码结果重复返回，或扫码期间切换会话，同一机器人仍只写入原目标一次。任务 4。
- 两个平台恰好返回同一个会话 ID 时，队列、历史和适配器仍按平台区分。任务 6。

---

## 第一阶段 · 三栏与本机历史

### Task 1 · 一对一绑定与旧数据迁移

**文件** `src/core/contracts.ts`、`src/core/store.ts`、`src/core/runtime.ts`、`src/core/bridge.ts`、`src/core/store.test.ts`、`src/core/bridge.test.ts`。

**接口** 定义 `SessionKey = Pick<SessionRef, 'agent' | 'sessionId'>` 和 `SessionBinding = { id: string; robotId: string; session: SessionRef }`。Store 提供 `getSessionBinding(key: SessionKey)`、`getRobotBinding(robotId: string)` 和 `bindSession(robotId: string, session: SessionRef): SessionBinding`。相同配对返回原绑定，任一端已有另一配对时返回明确的 `binding_conflict`。

- [x] 写测试 `migrates_two_chats_to_one_session_binding`、`rejects_both_sides_of_conflict`、`does_not_change_db_on_legacy_conflict` 和 `recovers_pending_from_legacy_database`。断言两条旧授权聊天保留、同配对返回同一 ID、冲突事务回滚、有效旧队列仍能回到原聊天。
- [x] 运行 `npm test -- src/core/store.test.ts src/core/bridge.test.ts`，确认新增用例因缺少约束和迁移而失败。
- [x] 新建 `session_bindings` 表，用 `UNIQUE(robot_id)` 和 `UNIQUE(agent, session_id)` 强制一对一。迁移前扫描旧 `bindings` 中的关系。归并相同机器人和会话的授权聊天，保留每条旧路由的 `revision`。冲突时列出对应机器人和目标会话，保持原库可由旧版本处理。
- [x] 让现有 `bind(chat, session, allowedSenderIds)` 在同事务查验或创建主绑定，再写该聊天的授权。旧 `unbind(chat)` 只撤销对应的聊天授权。为最后一个兼容授权撤销时保留既有解绑语义，扫码建立的主绑定独立存在。桥接发前同时校验主绑定和当前路由授权。
- [x] 更新换绑回归为先显式解绑再绑定新会话，断言进行中的回复仍被拦截。复跑本任务测试、`npm test -- src/core/runtime.test.ts src/cli/main.test.ts` 和 `npm run typecheck`。

### Task 2 · 本机消息记录与 90 天清理

**文件** `src/core/store.ts`、`src/core/bridge.ts`、`src/core/contracts.ts`、`src/core/main.ts`、`src/core/runtime.ts`、`src/channels/dingtalk/channel.ts` 及对应测试。

**接口** 定义 `RobotMessage = { id: number; direction: 'in' | 'out'; text: string; speaker: string; chatName: string; occurredAt: number }`、`RobotMessageCursor = Pick<RobotMessage, 'occurredAt' | 'id'>` 和 `RobotMessagePage = { items: RobotMessage[]; nextCursor?: RobotMessageCursor }`。Store 提供 `listRobotMessages(bindingId: string, before?: RobotMessageCursor): RobotMessagePage`、`recordSent(deliveryId: number, part: number, text: string, occurredAt: number): void` 和 `purgeExpiredMessages(now: number): void`。渠道 `sendText` 增加可选确认回调 `onSent?: (part: number, text: string, occurredAt: number) => void`。

- [x] 写测试 `archives_authorized_inbound_only_once`、`archives_only_acknowledged_outbound_parts`、`cleans_up_at_exact_90_day_boundary`、`filters_previous_binding_history`。断言重投只有一条、未获授权事件无正文记录、仅第一段成功时只显示第一段、90 天整时清理、换绑后查询只返回当前绑定记录。
- [x] 运行 `npm test -- src/core/store.test.ts src/core/bridge.test.ts src/channels/dingtalk/channel.test.ts`，确认新增用例失败。
- [x] 新建 `robot_messages`，按绑定 ID 查询，按 `(occurred_at, id)` 倒序分页，按 `occurred_at` 清理。入站与去重队列同事务插入。已确认出站片段按投递 ID 与分段序号幂等写入。渠道确认之后若本机记录失败，保留结果不确定的状态供排查，恢复时沿用不重放的语义。
- [x] 在查询和定期清理中使用 90 × 24 × 60 × 60 × 1,000 毫秒。同一截止时间同时用于过期记录移除和读侧过滤。启动时、后台每小时各清理一次，进程退出清理定时器。未开始处理且已满 90 天的旧队列正文清空，保留投递状态供诊断。
- [x] 每页最多返回 50 条，按最旧一条的时间和 ID 生成下一页游标。对现有 IPC 帧大小设置响应字节预算，达到预算时提前返回下一页游标。复跑本任务测试和 `npm run typecheck`。

### Task 3 · 三栏管理页与只读详情

**文件** `src/web/app/page.tsx`、`src/web/app/style.css`、`src/core/control-protocol.ts`、`src/core/runtime.ts`、`src/core/control.test.ts`、`src/core/runtime.test.ts`。

**接口** 新增 `listWorkspaceSessions(agent: SessionKey['agent'])`、`getSessionWorkspace(key: SessionKey)`、`listRobotMessages(key: SessionKey, before?: RobotMessageCursor)` 三个控制命令。会话列表项包含 `SessionSummary` 和可选 `binding` 摘要。详情返回会话状态 `available | busy | unavailable | unknown` 及适用的机器人连接状态。历史命令在后台使用会话键解析当前绑定。

- [x] 写测试 `rejects_invalid_agent_and_history_cursor`、`reads_only_active_binding_history` 和 `returns_connection_status_independently_of_agent`。记录浏览器复现步骤 `ignores_late_response_after_session_switch`，断言右栏标题、两端状态、消息都属于切换后的会话。
- [x] 运行 `npm test -- src/core/control.test.ts src/core/runtime.test.ts src/web/admin-session.test.ts`，确认新增命令尚不可用。
- [x] 通过现有 `/api/control` 接入三项读操作。列表失败、会话不可用、状态未知分别显示，使用实际 Agent 结果和本机队列判断。保持托盘启停、旧控制命令和已配置机器人的管理能力。
- [x] 按确认的三栏原型调整管理页。未绑定时按后台能力显示钉钉、飞书及扫码可用性，已绑定时显示两端状态和时间顺序的只读消息。切换时废弃前一请求结果。右栏历史按需翻页，按文本渲染消息。
- [x] 运行本任务测试、`npm run typecheck`、`npm run build:web`。用隔离后台和测试数据在 Chromium 检查桌面三栏、窄屏、切换竞态、未绑定与已绑定状态、历史分页。

### 第一阶段验证记录

- 2026-11-24 使用 Node.js 24.22.3、npm 11.21.3 执行应用测试，共 46 项通过。类型检查、Node 构建、Web 构建通过。
- 在隔离数据库运行编译后的 CLI，确认一对一迁移冲突能经启动入口返回。合成旧库用例验证原绑定、授权与有效待处理消息保留。
- 用构建后的本机管理服务、Chromium 和合成消息检查三栏、窄屏、已有机器人配置、两端状态和 56 条消息翻页。延迟前一会话响应后切换会话，确认旧响应无法覆盖当前详情。再挂起较早消息响应，注入一页以上的新消息，确认迟到的旧响应保留当前翻页游标。
- 实测范围为本机 IPC、浏览器、SQLite 与渠道协议替身。真实扫码、飞书、Claude 和安装包验收列在第二阶段。

## 第二阶段 · 真实扫码与新增适配器

### Task 4 · 钉钉扫码创建和自动绑定

**文件** `src/core/provisioning.ts`、`src/core/provisioning.test.ts`、`src/core/control-protocol.ts`、`src/core/runtime.ts`、`src/channels/dingtalk/provisioning.ts`、`src/web/app/page.tsx`、`docs/verification/session-workspace.md`。

**接口** `startProvisioning(channel: 'dingtalk' | 'feishu', session: SessionKey)` 返回 `{ id, verificationUrl, expiresAt }`，`provisioningStatus(id: string)` 返回 `pending | bound | expired | cancelled | failed`，成功包含绑定摘要。`cancelProvisioning(id: string)` 取消待确认任务，供「更换渠道」调用。渠道实现提供 `begin(signal: AbortSignal)` 和 `waitForRobot(handle, signal: AbortSignal)`，后者只在后台返回应用标识、凭据和可验证的账户标识。服务端保留扫码开始时的会话键。

- [ ] 在获授权的测试组织核实钉钉的实际接入入口。采集去敏的二维码开始、扫码确认、创建成功、机器人凭证可用、扫码人身份与入站事件身份对应等证据，记录入口、版本和该组织权限。成功标准是使用本项目的管理页完成扫码并取回同一任务结果。 [钉钉官方连接器](https://github.com/DingTalk-Real-AI/dingtalk-openclaw-connector) · [DWS 机器人创建说明](https://github.com/DingTalk-Real-AI/dingtalk-workspace-cli/blob/main/docs/robot-quickstart.md)
- [x] 用渠道替身写 `deduplicates_parallel_qr_requests`、`binds_original_session_after_navigation`、`retry_reuses_created_robot`、`expires_without_binding`、`cancelled_attempt_ignores_late_confirmation`、`authorizes_verified_scanner_only`。断言唯一关系、过期或取消保持未绑定、已有凭证重试可恢复、仅获授权的发送者触发。
- [x] 运行 `npm test -- src/core/provisioning.test.ts src/core/runtime.test.ts src/core/bridge.test.ts`，确认新增用例失败。
- [x] 在后台按会话键管理进行中的扫码任务。验证渠道返回的授权地址和二维码结果，归档到发起任务；把平台凭据写入系统凭据库，再按 Task 1 的唯一约束保存绑定。写入失败时保留可安全重试的任务对象与已创建机器人引用。
- [x] 将右栏接入扫码状态和二维码。显示创建成功、等待连接或待授权等状态。已确认的创建结果直接转到原会话详情。「更换渠道」先取消当前待确认任务，随后显示可选渠道。
- [ ] 复跑本任务测试和 `pnpm run typecheck`。真实扫码在隔离配置完成一次创建、连接、原 ID 续接和只读历史验证。记录失效二维码与无企业权限的实际表现。

DevOps 关联已有机器人后，自动绑定原 Codex 会话、DWS 单聊收发和只读历史接口均已实测通过。真实新建后的自动绑定、失效二维码和无企业权限仍待现场复验。见 [验证记录](../../verification/session-workspace.md)。

### Task 5 · 飞书渠道

**文件** `src/channels/feishu/provisioning.ts`、`src/channels/feishu/channel.ts`、`src/channels/feishu/channel.test.ts`、`src/core/credentials.ts`、`src/core/runtime.ts`、`src/core/main.ts`、`package.json`、`pnpm-lock.yaml`。

**接口** 复用 Task 4 的扫码契约和 `ChannelAdapter`。在现有入站结构中保留飞书消息 ID、机器人 ID、发送者标识及原聊天回复目标。凭据库在老数据兼容读取钉钉 App Key，新条目按渠道区分。

- [ ] 核实飞书官方扫码流程用于本项目时的授权结果、机器人事件权限、入站身份和发布条件。用官方 Node SDK 验证长连接、断线重连和发送回执，记录能否按本项目要求在落库后确认事件。 [飞书官方扫码说明](https://www.feishu.cn/content/article/7613711414611463386) · [飞书 Node.js 长连接](https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/server-side-sdk/nodejs-sdk/handling-events)
- [ ] 写 `dispatches_only_authorized_text_to_its_bound_session`、`replies_to_the_original_feishu_chat`、`reconnects_without_duplicate_history`。断言归一 ID、原聊天目标和平台重投去重。
- [ ] 运行 `pnpm test src/channels/feishu/channel.test.ts src/core/provisioning.test.ts`，确认新增用例失败。
- [ ] 接入所验证的飞书官方 SDK 和扫码入口，沿用钉钉已验收的持久化和授权约束。将飞书渠道能力连到右栏，令牌和正文分别走凭据库和本机存储。
- [ ] 复跑测试和两项构建，用测试租户验证扫码、续接、原聊天回包、消息留存和重连。授权依赖尚未满足时记录具体阶段和条件。

### Task 6 · Claude 会话适配器

**文件** `src/agents/claude/agent.ts`、`src/agents/claude/agent.test.ts`、`src/core/contracts.ts`、`src/core/main.ts`、`src/core/runtime.ts`、`src/core/bridge.ts`、`src/core/store.ts` 及对应测试。

**接口** 扩展 `SessionRef['agent']` 到 `'codex' | 'claude'`。`createClaudeAgent(options): AgentAdapter` 实现现有 `listSessions()` 和 `continueSession(session, text, signal)`。桥接 Worker 及持久化队列按 `SessionKey` 识别目标。

- [ ] 验证从官方 SDK 取得本机已有会话 ID 与 cwd，并用允许的鉴权方式续接。记录 SDK 的权限回调、允许的品牌名称及所需 API Key，真实调用使用获授权的测试账户。在实测前保持右栏可明确显示平台尚未可用。 [TypeScript SDK](https://code.claude.com/docs/en/agent-sdk/typescript) · [SDK 鉴权及产品命名](https://code.claude.com/docs/en/agent-sdk/overview)
- [ ] 写 `resumes_exact_claude_session`、`reports_permission_request_without_auto_approval`、`does_not_start_new_session_when_resume_fails` 和 `routes_equal_session_ids_to_different_agents`。断言 SDK 收到原会话 ID 与 cwd、审批保持拒绝或中止、同 ID 的跨平台消息进入各自适配器和绑定。
- [ ] 运行 `pnpm test src/agents/claude/agent.test.ts src/core/bridge.test.ts src/core/runtime.test.ts`，确认新增用例失败。
- [ ] 用验证过的 SDK 接入会话列表和原 ID 续接。将现有 Codex 会话无损纳入复合队列键，并将选中会话的平台传给适配器选择、绑定和历史查询。
- [ ] 复跑本任务测试和 `pnpm run typecheck`。用已存在的本机 Claude 会话验证端到端收发、权限和失败恢复，核对会话 ID 不变。

### Task 7 · 安装产物验收

**文件** `README.md`、`docs/verification/session-workspace.md`。

- [ ] 运行 `pnpm test`、`pnpm run typecheck`、`pnpm run build:node` 和 `pnpm run build:web`，确认命令全部退出 0。安装包使用现有 `pnpm run package`。
- [ ] 在各目标系统用安装版及隔离的 `SESSION_TO_BOT_HOME` 验证托盘、鉴权、停桥、重启和旧库迁移。
- [ ] 按已开放的 Agent 与渠道组合验收真实扫码、原会话 ID、原聊天回包及机器人消息记录。用测试时钟复验 90 天边界。现场记录安装包版本、平台和结果，将实测、模拟以及待验范围写入验收文档。

## 实施起点

先完成任务 1–3，使现有 Codex 与钉钉用户可以使用三栏和只读历史。任务 4 的渠道实测与阶段一的工作可以分别推进。进入产品修改前先按项目约定确认实施范围。


## 2026-11-25 · 绑定即生效

按钉钉机器人的可用范围处理消息。扫码和手动绑定均只建立机器人与原会话的一对一关系。

- [x] 先在存储和运行时测试覆盖首次单聊与群聊、解绑失效和旧队列读取，复现扫码绑定后首条消息被忽略。
- [x] 对齐后台 IPC、管理页和 CLI，移除绑定后的聊天授权步骤并保留解绑。
- [x] 运行测试和构建，重启本机桥接。确认原会话写锁已释放，用 DWS 向现有机器人发一条不含验收词的测试消息，在同一单聊回读并核对原会话 ID。
