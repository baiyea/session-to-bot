# 通道与 Agent 解耦实施计划

> 供执行者使用。计划确认后按 `superpowers:executing-plans` 逐项实施。若用户选择委派，则使用 `superpowers:subagent-driven-development`。已验证的条目已勾选。

**目标**　现有 Codex 机器人继续使用原会话，新增钉钉机器人独立绑定 Claude Code。新增通道或 Agent 无需修改核心模型及通用调度。

**架构**　`core` 只声明模型和接口。`application` 编排业务，`bootstrap` 注入通道、Agent、存储和系统服务。

**技术栈**　Node.js 24.22.3、pnpm 10.31.0、TypeScript、node:sqlite、Vitest、Next.js、Windows 11 / pwsh。

**依据**　[已确认的模块边界](../specs/2026-12-05-channel-agent-decoupling-design.md)。实施结果和未覆盖的故障演练见[升级验收](../../verification/channel-agent-upgrade.md)。

## 1. 约束与基线

- 工作区基线为 `a21e86a` 加未提交改动，含安装程序、管理页、托盘和先前的 Claude 草稿。保留用户改动，不直接以 HEAD 覆盖。实施前保存差异和未跟踪文件清单，分任务核对文件与补丁。只在允许提交时逐任务提交本次改动。
- 2026-12-05 只读抽查 Windows 安装版，后台 PID 12056，SQLite 使用 WAL，`user_version=0`。1 台机器人，1 个 `codex / desktop-queue` 绑定，版本 0，1 条凭据，4 个 `completed`，8 条消息，旧聊天绑定和待注册记录均为 0。未读取消息正文或解密凭据。正式切换以停机快照为准。
- 旧安装入口对应源码 `a21e86a:src/core/main.ts` 在启动时恢复中断并清理过期消息。旧桥接 `a21e86a:src/core/bridge.ts` 在 stop 时请求撤回。存储 `a21e86a:src/core/store.ts` 的 finish 会清空 message 和 binding。**预检禁止调用旧 openStore、后台启动或恢复函数。**
- 迁移不发网络请求、不执行 Agent、不改变钉钉成员范围。保持 Codex Desktop 独占原会话队列，禁止退回 resume、turn/start 或 fork。Claude 禁止自动放宽权限。测试工程使用合成数据，不提交真实会话 ID、密钥、授权码或聊天内容。
- 本次允许短暂重连。首次切换遇到在途避让或故障时，允许延期，不强杀任务。安装包仅本地验证，不发布。

## 2. 评审重点

| 风险 | 验收断言 | 任务 |
|---|---|---|
| 同会话 ID 或同平台账户标识撞名 | 不同 Agent 或通道互不占用，错误通道无法冒充另一台机器人 | 1、3、5 |
| 旧后台停机撤回和迟到的队列回执 | 不用停机前快照覆盖停机后的终态，撤回状态不退回观察 | 4、5、9 |
| 提交成功但回执未落盘 | 重启后 `start` 调用 0 次，只按原关联标识查回 | 4、5、6 |
| 分段发送中途崩溃或解绑 | 已确认分段保留，不重发，不向新绑定泄露旧回复 | 4、5、7 |
| 旧模式、密钥异常或授权尚未保存 | 不激活旧直接执行，不重新生成密钥，不丢失预留身份 | 3、4、7 |

## 3. 接口与文件归属

以下是拟定的接口约定。所有实现及校验在 core 之外。新增适配器在 bootstrap 注册，客户端不加载服务端实现。Web 展示资源单独维护。

| 文件 | 输入 / 输出契约 |
|---|---|
| `src/core/models.ts` | `SessionKey={agentId,sessionId}`、`SessionRef=SessionKey & {cwd}`、`Robot={id,channelId,account,name}`、`Binding={id,robotId,session,modeId,revision}`。ID 为独立字符串字段 |
| `src/core/ports.ts` | `AgentPort.listSessions(signal)`、`inspect(session,signal)`、`prepare(session,modeId,attemptId)`、`start(task,context)`、可选 `recover(task,context)` 和 `cancel(task,context)`。prepare 无外部副作用，返回版本化 JSON，start 和 recover 异步返回 `Outcome`，cancel 返回 `confirmed / unknown` |
| 同上 | `Task={session,modeId,text,attemptId,checkpoint}`，`Context={signal,isCurrent,saveCheckpoint}`。保存检查点需等待持久化成功。`Outcome` 包含完成文本或通用状态码及可公开提示。只有适配器解析恢复数据 |
| 同上 | `ChannelPort` 提供描述、接入和 `connect(robot,credentials,onInbound,signal)`。连接提供 `send(address,text,canSend,onConfirmed)` 与 `disconnect()`。地址是带版本的 JSON，只有原通道解析。onInbound 提交后才允许 ACK |
| 同上 | `DeliveryRepository` 提供 `accept`、`next`、`compareAndSet`、`recordPart`。`BindingRepository` 提供绑定查询和版本校验。`CredentialVault` 保存不透明 JSON，加密实现不解释字段。注册提交通过同库事务协调凭据和绑定 |
| `src/application/registry.ts` | `createRegistry(channels,agents)` 返回只读注册表。重复 ID 拒绝启动，未知 ID 禁止回退默认值。`sessionKey(ref)` 用 `JSON.stringify([agentId,sessionId])` |
| `src/application/{runtime,bindings,provisioning,dispatcher}.ts` | 管理命令、绑定和授权编排、串行调度。只能访问注入的接口，不导入具体实现，不识别平台或模式字面量 |
| `src/agents/{codex,claude}/adapter.ts` | 管理自身模式、占用检查和执行恢复。Codex 专用队列类型移至 `agents/codex/contracts.ts` |
| `src/channels/dingtalk/adapter.ts` | 包装现有 Stream、HTTP、二维码、名称查询。保管平台字段结构、账户摘要算法、回包地址解释和平台错误文案 |
| `src/infrastructure/{sqlite,ipc,web}/` | 迁移、SQLite、AES-GCM、本机鉴权和 Web 生命周期。旧厂商数据转换仅出现在版本化迁移及兼容入口 |
| `src/bootstrap/{daemon,registry}.ts` | 创建已打包实例并注入应用。迁移和离线校验结束前不启动调度、清理、授权轮询或通道 |

## 4. 现有绑定与数据迁移

建议采用显式版本 `0 → 1`。当前库无版本标记，先识别实际表结构，不能把所有版本 0 都当作同一种库。迁移器在离线副本执行 `BEGIN IMMEDIATE`，最终验证成功才设置 `PRAGMA user_version=1` 并提交。失败回滚，版本 1 重跑零修改，未知新版本拒绝写入。空库直接建版本 1。

| 表 / 数据 | 转换和校验 |
|---|---|
| `robots` | 已识别旧版回填 `channel_id=dingtalk`。保留 id、name、account 原值。事务重建表以移除 account 单列唯一约束，改为 `UNIQUE(channel_id,account)`。账户仍为钉钉原 App Key 的 SHA-256 |
| `session_bindings` | 保留 id、robot_id、agent、session_id、cwd、chat_managed、execution_revision。DB 继续使用已有字段名，仓储映射领域模型。保留机器人唯一及 `UNIQUE(agent,session_id)`。去掉 execution_mode 的厂商默认值，新建时显式提供 |
| 执行模式 | 当前 Codex 原样写回 `desktop-queue`。确认是旧版缺列时按其有效行为补模式和版本 0。已知旧 `direct` 绑定只允许转为桌面队列，单列报告，旧 direct 待办禁止自动执行。识别草稿 `claude-resume` 后保留。未知组合保留记录并禁用对应路由，禁止套用默认值 |
| `bindings` 旧逐聊天记录 | 只有不存在 `session_bindings` 的历史库才合并。相同机器人、Agent、会话和目录合并一次，保存旧 revision 到新绑定 ID 的映射。旧机器人缺失、权限范围不同或一对一冲突列入预检，阻止自动启用。已有新表时不得复活已解绑记录 |
| `robot_credentials` 和 `credentials.key` | 逐字节保留密文和原密钥，AES-GCM 的附加认证数据是 robotId。检查密钥长度 32 字节、权限、摘要及内存解密，钉钉校验凭据身份后只返回通过或失败。密钥缺失或不匹配立即中止，不重新生成 |
| `pending_registrations`、`registration_directories` | 保留预留 ID、Agent、会话、原目录及已存凭据，补通道身份，保留会话唯一约束。无机器人行的预留凭据合法。内存票据不能迁移，等待保存中的操作结束。已保存凭据走原 ID 恢复确认，未收到凭据的票据失效后重新扫码，不擅自重复创建 |
| `deliveries` | 保留主键和 `UNIQUE(robot_id,message_id)`，新增 agent_id、channel_id、attempt_id、checkpoint、result 和 legacy_status。调度索引为 `(agent_id,session_id,status,id)`。活动记录从自己的绑定快照取身份，不能用当前绑定猜。草稿的 `claude:` 前缀仅在快照匹配时去除。终态缺快照可留空 agent_id |
| `chats`、`senders`、`robot_messages` | 不重编号，保留 binding_id、delivery_id、分段号、方向、origin、时间及自增序列。已解绑的历史记录合法，不强制关联当前绑定。90 天保留期从原时间计算，比较通过前不清理 |

**事务验收**　对照逐表计数、主键集合、绑定及版本、密文摘要、历史分段摘要、活动任务映射、外键与索引。执行 `PRAGMA integrity_check` 和 `PRAGMA foreign_key_check`。报告只显示数量、状态及脱敏差异。未解释的差异、唯一性冲突或损坏的活动快照阻断切换。

## 5. 在途任务逐项处置

停机后的数据库是迁移来源。先转换状态，激活后才处理外部任务。同一会话先处理未决旧任务，再按 delivery ID 升序处理待办。不同 Agent 的同名会话可并行。

| 旧状态 | 新状态 | 允许的操作 |
|---|---|---|
| `pending` | `pending` / `expired` / `binding_changed` | 不刷新旧时间。超过或达到 90 天直接过期。绑定 ID、版本、Agent、会话、目录和模式匹配，且原通道在线，才可首次执行。旧直接执行或缺安全证明的待办暂停待核，不能借迁移获得权限 |
| `shared_submitting` | `executing` | 保留原 client_user_message_id、可空 queue_item_id 和绝对 observe_until。即使没有回执也只查回，绝不再次入队 |
| `shared_observing` | `executing` | 查原队列与轮次，唯一匹配原 clientId，确认完成及最终回答，复核 Desktop 持锁与绑定。原期限已过则按原引用尝试撤回，不延长 30 分钟期限 |
| `shared_withdrawing` | `cancelling` | 只对原队列项尝试撤回。迟到回执只能补队列 ID。确认后 `withdrawn`，否则 `uncertain`，不能执行或发送旧答案 |
| `running` | `uncertain` | 旧任务或 Claude CLI 可能已产生副作用，不能重跑或拿最后一条对话充当答案 |
| `shared_sending` | `uncertain` | 保留已确认分段，无法证明最后一段是否送达，不自动续发、重发或重新执行 |
| 已知终态 | 原状态 | 保留去重键、历史和状态。含 completed、ignored、failed、expired、uncertain、withdrawn、binding_changed 及已知旧错误状态 |
| 未识别状态、无效 checkpoint | `held` 或阻断迁移 | 身份可验证时保留原字段并冻结该会话，其他会话可运行。身份不明、快照损坏或一条记录匹配多个任务时阻断切换，报告 ID 待人工核对 |

执行中的任务若已解绑，仅允许按旧引用撤回，不向任一聊天发送答案。缺关联 ID、期限或不能证明撤回时标记 `uncertain`。未知模式和 `held` 的解除要求人工核对原会话及原聊天，记录结论后关闭旧任务，不把它重置为 pending。

### 新任务的持久化顺序

```mermaid
flowchart LR
 P["pending<br/>事务完成后确认收件"] --> X["executing<br/>先存 attemptId 和 checkpoint"]
 X -->|结果已保存| R["reply_ready"]
 X -->|解绑或超时| C["cancelling"]
 R -->|先记录发送意图| S["sending"]
 S -->|每段确认| F["completed 或错误终态"]
 S -->|中断| U["uncertain"]
 C --> W["withdrawn 或 uncertain"]
```

- `pending → executing` 用带状态条件的原子更新，只有成功者可调用 start。prepare 只生成标识。执行前、提交前和每段发送前复核快照与授权。运行时回执按 attemptId 和当前状态条件写入，迟到回调不得覆盖取消或终态。
- Codex 用原关联 ID 作 attemptId，检查点格式 `{version:1,clientUserMessageId,queueItemId?,observeUntil}`，由 Codex 解析。保留 30 秒忙碌等待和 30 分钟观察上限，撤回等待最多 15 秒。恢复时只调用 recover。Claude 无查回能力，进程中断后置 uncertain。
- `reply_ready` 保存待发文本和结果状态。机器人离线时等待，重启后复核绑定和有效期，仅发送结果，不重新执行。`sending` 必须在首个外部发送之前提交。最后一段确认与本地终态之间崩溃也按 uncertain 处理。
- 终态清除临时正文、回包地址及无用恢复载荷，保留最小审计信息和已确认历史。待核记录中的敏感正文也受 90 天清理限制，清理不解除冻结。平台 ACK 与本机事务无法原子提交，不承诺外部执行或发送恰好一次。

## 6. 实施任务与测试

任务 1–8 只使用隔离环境。每项先写列出的断言，运行该项命令观察预期失败，再实现并复跑至通过。旧测试随文件迁移，保留既有断言。每项记录测试结果及差异，最终移除临时兼容路径。以下路径相对仓库根目录。

### 任务 1　建立接口与依赖检查

- [x] 新建 `src/core/{models,ports}.ts` 和 `src/application/registry.ts`，实现第 3 节契约。迁移 `src/core/contracts.ts` 的类型，常量、workerKey 和队列协议分别移出。
- [x] `src/application/registry.test.ts` 验证 `sessionKey(A,x) ≠ sessionKey(B,x)`、含分隔符的 ID 不碰撞、重复注册拒绝、未知 ID 拒绝。运行 `pnpm exec vitest run src/application/registry.test.ts`。
- [x] 新建 `scripts/verification/dependencies.mjs` 用 TypeScript AST 检查导入、转出及动态加载。core 仅含类型和接口，禁止运行时语句及外部依赖。application 禁止具体适配器、SQLite 和进程调用。通道与 Agent 不得互引。新增 `package.json` 检查命令，先验证能发现当前违规，任务 8 要求零违规。

### 任务 2　迁出后台入口和基础设施

- [x] `src/core/main.ts` 移到 `src/bootstrap/daemon.ts`。`control.ts`、`control-client.ts`、`daemon-client.ts` 移至 `src/infrastructure/ipc/`。`control-protocol.ts` 拆为核心命令 DTO、IPC 校验及路径 / 鉴权。`web-auth.ts`、`web-server.ts` 移至 `src/infrastructure/web/`。
- [x] 改 `src/tray/{main,browser}.ts`、`src/cli/main.ts`、`src/web/admin-session.ts` 和 `src/web/app/api/{ready,control}/route.ts`。更新 daemon 启动路径、`scripts/migrate-credentials.mjs` 和 `scripts/verification/{desktop-fixture.mjs,live.mjs,package.py}`。读取旧安装包的历史路径只留在兼容脚本里。
- [x] 保留控制地址、鉴权、CSRF、一次性口令、请求体边界。旧 CLI 无 agent 参数时，由入口转换为 Codex。`pnpm exec vitest run src/infrastructure/ipc src/infrastructure/web src/tray src/cli` 验证未鉴权拒绝、双启动只复用同版本实例、不同安装版本提示切换且不接管。

### 任务 3　迁移绑定与凭据

- [x] `src/core/{store,credentials}.ts` 拆至 `src/infrastructure/sqlite/{store,credentials,migrate-v1}.ts`。拟定 `inspectLegacy(db): MigrationReport` 只读和 `migrateV1(db): MigrationReport` 离线事务入口。报告列出源版本、表计数、冲突、冻结项和转换计数。落实第 4 节。
- [x] `src/infrastructure/sqlite/migrate-v1.test.ts` 与 store、credentials 和 legacy-deliveries 测试一起使用临时数据库覆盖空库、真实旧表结构、旧逐聊天合并、唯一性冲突、缺列、草稿前缀、待注册凭据、缺密钥、错误 ID 和未知版本。两次迁移后的逻辑摘要相同，中途注入失败后 schema、版本和原记录一致。
- [x] 运行 `pnpm exec vitest run src/infrastructure/sqlite/migrate-v1.test.ts`。对合成凭据验证密文完全相同、原 ID 可解密、换 ID 失败。同账户不同通道允许，同通道重复拒绝。

### 任务 4　迁移投递及实现恢复

- [x] 新建 `src/infrastructure/sqlite/legacy-deliveries.ts`，在任务 3 的同一事务中按第 5 节转换。旧专属字段转为版本化载荷，保留原列供迁移核对。启动恢复和过期清理在验证通过后执行。
- [x] `src/infrastructure/sqlite/legacy-deliveries.test.ts` 为每个旧状态建一条样本。断言旧期限和关联 ID 不变、90 天边界正确、历史主键与已确认分段未变。注入缺回执、解绑重绑、退回旧模式、损坏 JSON、重复迁移及进程重启。
- [x] 运行 `pnpm exec vitest run src/infrastructure/sqlite`。迁移和离线核验期间 `start / recover / cancel / send` 的调用数全为 0。

### 任务 5　通用调度与回包

- [x] `src/core/bridge.ts` 拆成 `src/application/dispatcher.ts` 和任务 6 的执行适配器。`createDispatcher({registry,deliveries,bindings,connections})` 提供 accept、start、quiesce、stop。quiesce 停止接新活并等候当前任务，升级暂停与主动撤回分开。
- [x] 扩展 `src/application/dispatcher.test.ts`，两通道 × 两 Agent 全组合。同机器人重复消息只执行一次，同名会话跨 Agent 并行，同会话串行。来自错误连接的 robotId 拒绝入库，提交失败不 ACK。
- [x] `src/application/recovery.test.ts` 注入四个崩溃点，即执行意图后、提交后未保存回执、结果已存未发送、分段发送后。断言恢复时 start 调用 0 次，reply_ready 只发送，sending 不能重发。解绑、离线、迟到回执及取消失败各有断言。运行 `pnpm exec vitest run src/application/dispatcher.test.ts src/application/recovery.test.ts`。

### 任务 6　独立实现两个 Agent

- [x] `src/agents/codex/{adapter,contracts}.ts` 收纳队列协议、占用检查、超时、查回、撤回和提示。复用 `desktop-queue.ts`、`desktop-readiness.ts`、`app-server.ts`。测试断言恢复不再次提交、相似文本或其他轮次不能匹配、持锁者变化不能回包。
- [x] 改 `src/agents/claude/agent.ts` 并新增 `adapter.ts`。识别本机 CLI 与唯一会话、核对原目录和活动会话。明确拒绝占用、未知状态和命令输入。通过 stdin 传文本，使用参数数组、`--resume`、`--print`、`--output-format json` 和 `--permission-mode dontAsk`。验证返回会话 ID、成功终态、非空回答及权限拒绝。
- [x] `src/agents/claude/agent.test.ts` 用假 CLI 验证目录变化、错 ID、占用、需授权、取消、15 分钟超时、异常退出与中断后不重启。错误码区分 `approval_required` 和 `uncertain`，不输出原始 stderr。运行 `pnpm exec vitest run src/agents`。

### 任务 7　独立实现通道与管理流程

- [x] `src/channels/dingtalk/adapter.ts` 接管验证码、名称、账户标识、凭据校验、平台错误、单聊 / 群聊地址。`src/core/{runtime,provisioning}.ts` 的编排移至 `src/application/{runtime,bindings,provisioning}.ts`。同一事务保存接入结果与目标绑定，提交前重核预留 ID、协议版本、目录和会话占用。
- [x] `src/bootstrap/registry.ts` 静态注册通道和两个 Agent。未知 ID 不执行，能力查询失败只影响相应适配器。绑定写入明确的 modeId。为“新建”增加只接收全新账户的约束，若扫码返回既有 App Key，停止保存，不更新旧凭据或重绑。
- [x] `pnpm exec vitest run src/channels src/application`。验证原错误提示、凭据冲突、扫码重入、保存中断恢复、注册取消、原机器人拒绝跨通道接入。断言 Agent 输入无回包地址和凭据，通道输入无会话信息。

### 任务 8　管理页、CLI 和构建验收

- [x] 实施前阅读 `docs/design/AGENTS.md` 及已有清单。按实施当天日期记录用户原话和验收条目，验证后勾选。保留现有离线原型，修改范围为正式管理页。
- [x] 在 `src/web/app/{page,robot-workspace,session-workspace,workspace-ui,session-list}.tsx` 使用注册描述。选择 Agent → 按项目、标题或 ID 搜索 → 选择机器人或扫码新建 → 核对原目录与权限 → 查看连接、状态和历史。机器人详情反向跳回所属 Agent。所有缓存、选择及异步响应按 Agent + 会话隔离。
- [x] 在 `src/cli/main.ts` 支持 `bind --agent claude`，旧参数默认 Codex。控制端按注册表检验 ID。用户输入不能指定可执行文件、模式越权项或回包地址。`execution-mode` 保留既有 Codex 查询语义，Claude 返回自己的就绪信息。
- [x] `pnpm exec vitest run src/web src/cli`。浏览器在隔离实例验证同名同 ID、切换期间迟到的响应、扫码目标、权限提示、图标与历史归属。通过后更新 README 和 AGENTS 的对应段落，保留其他改动。
- [x] 清洁构建目录生成安装包，确认没有旧 `dist/core/main.js` 或失效入口残留。只处理隔离构建产物。依次运行下列命令，预期全部退出码 0，归档安装包摘要。真实上线前必须在隔离数据目录测试安装版，源码检查不代替安装版验证。

```powershell
node --version
pnpm --version
pnpm install --frozen-lockfile
node scripts/verification/dependencies.mjs
pnpm test
pnpm run typecheck
pnpm run lint
pnpm run build:node
pnpm run build:web
pnpm run dist:win:setup
```

### 任务 9　离线演练、正式迁移与回滚

- [x] 新建 `scripts/verification/upgrade-bridge.mjs`，设计 `inspect / rehearse / stage / verify / activate` 五个显式步骤。inspect 只读，rehearse 仅操作私有临时副本，stage 与 verify 仅允许停机，activate 要求匹配已验证摘要。禁止脚本默认连接平台。
- [x] `src/infrastructure/sqlite/upgrade.test.ts` 及独立离线演练在临时目录注入 WAL 未合并、存储不足、部分替换、并发启动、迁移失败与启用后回滚。执行 `pnpm exec vitest run src/infrastructure/sqlite/upgrade.test.ts`，预期原库或新库有且仅有一份可运行，任一中断都不能自动启用未核验版本。
- [x] 依第 7 节执行。证据写入 `docs/verification/channel-agent-upgrade.md`，只记录脱敏计数、版本、SHA-256、PID、时间、状态和差异。真实备份留在限当前用户访问的本机目录，禁止进入仓库或上传。

## 7. Windows 正式切换操作单

```mermaid
flowchart TD
 A["只读盘点与离线副本演练"] --> B{"旧实例仍在执行、发送或保存授权？"}
 B -->|是| W["等待自然结束，必要时延期"]
 W --> B
 B -->|否| C["旧托盘和后台正常退出，复查最终状态"]
 C --> D["一致性备份，事务迁移副本"]
 D --> E{"核对绑定、任务和凭据通过？"}
 E -->|否| R["保留或恢复停机版本，禁止激活"]
 E -->|是| F["先写激活标记，再启用新版"]
 F --> G["验证原 Codex 绑定和连接"]
 G --> H["新建机器人并绑定 Claude，验证原会话和原聊天"]
```

1. **盘点与演练。** 用安装版 `status --json` 核对后台 PID、进程路径、启动时间、版本和数据目录。录下绑定摘要与任务状态分布。用 SQLite 在线备份 API 生成一致性快照，保留 WAL 已提交内容。生产副本只用于离线迁移校验，绝不以真实凭据启动第二个通道或执行里面的任务。联网演练用合成数据和隔离 `SESSION_TO_BOT_HOME`。
2. **等待空闲。** 旧版没有 quiesce。选择无新消息时段，暂停人工发消息、绑定和扫码，连续两次检查执行、发送、撤回及授权保存均已结束。正在观察的 Codex 任务让其自然完成。等不到空闲则延期。旧版无法原子地封住新入站，两次检查不能保证零竞态。
3. **正常退出并对账。** 关闭旧托盘的自动拉起路径，正常退出托盘及后台，等待 IPC 和进程退出。仅用 `stop` 会保留后台进程，`shutdown` 也会触发旧撤回逻辑。比较退出前后的新任务和状态变化。若出现 withdrawn / uncertain，记录并核对原会话，不恢复先前的排队状态。有不明差异则暂停。意外崩溃遗留的记录按第 5 节恢复，禁止为了迁移而强杀旧进程。
4. **冷备与独占。** 锁定本机维护窗口，确认没有实例写库。保存旧安装目录或确切安装包、停机后的 SQLite 一致性备份、原 credentials.key 和控制密钥，验证完整性、权限和摘要。原始 WAL 如仍存在，先经 SQLite 备份和检查点处理，禁止只复制主库或混用不同快照的 WAL。没有可验证的恢复副本就不继续。
5. **暂存与验证。** 在同卷私有暂存区迁移停机副本。运行第 4 节校验，生成状态转换清单，解释所有差异。新二进制预置为维护模式，禁止安装器自动启动。新启动器检查维护标记，旧程序不识别标记或版本号，必须退出并隔离旧启动入口。无法排除并发写入时中止。
6. **替换与激活。** 用持久化维护记录列明原库、新库和程序摘要及替换进度。所有连接关闭后切换同卷数据库文件，旧日志文件不得附着到新库，不假设程序与数据库能一起原子替换。重启时若替换未完成，仅允许恢复或继续离线校验。核对最终目录、密钥及版本后，**先持久化激活标记，再开放通道、任务恢复和自动调度**。
7. **业务验收。** 核对新 PID 和程序路径，原机器人已连接、绑定及历史未变、没有旧任务被重复提交。保持 Codex 原绑定，禁止把测试文本发往无关会话。扫码创建独立钉钉应用，核对账户与原机器人不同，选择用户指定的 UUID 和原目录后保存。由用户完成平台授权，并在新机器人私聊发唯一测试文本。核对同一 Claude 会话新增一次输入和对应回答、投递完成、原聊天收到回复。只见 API 成功或 CLI 成功不得标为端到端通过。

### 回滚决策

| 时点 | 处理 |
|---|---|
| 迁移失败、尚未替换 | 丢弃失败的候选副本，旧库不变。确认为正常停机且无疑点时可重启旧版 |
| 已替换、尚未激活 | 停止候选进程，恢复停机数据库、成套密钥与旧程序，核对摘要和去重键后再启动。停机快照仍有在途任务时先核对旧版本恢复行为 |
| 已激活或不确定是否已激活 | 暂停接入和调度，保全最新一致性快照、去重键、已确认分段、检查点和新增绑定。优先修复新版。禁止直接恢复旧快照或让旧程序读新库，以免重复执行、丢新消息或把 Claude 当作 Codex |
| 新机器人单独验收失败 | 隔离该机器人，保留旧机器人、新平台应用及预留记录，查清身份和授权状态后重试。不得重复新建、删除应用或回滚整个数据库 |

**完成条件**　依赖检查零违规，全部测试和安装版演练通过，迁移差异可解释，旧绑定保持原 ID 和版本，无自动重放，新机器人完成原会话及原聊天双向核对。未完成平台授权或实机回包时，单列为待验收。
