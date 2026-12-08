# stb 命令与本地文件存储实施计划

> 执行者按任务逐项勾选。实施可选 Superpowers 的 executing-plans 或 subagent-driven-development。本稿供评审，所有复选框表示未来工作。

**目标**　交付 Commander.js 的 `stb` 入口，使用明文配置和渠道 JSONL 承接真实升级、收件、执行和回包。

**架构**　CLI、托盘与管理 HTTP 翻译同一套结构化命令。单个后台独占数据根；按绑定把渠道入站交给原 Agent 会话，执行及回包证据保存在渠道日志。

**技术栈**　TypeScript、仓库 `.node-version` 指定的 Node 24、pnpm 10.31.0、现有 Commander.js 14、Vitest、Next.js、Windows/macOS SEA 打包。

**设计依据**　[架构、字段样例与流程图](../specs/2026-12-08-stb-cli-jsonl-design.md)。基线 `c579f7a`。

## 全局约束

- 正式入口是 `stb agents …` 和 `stb channel …`。保留现有管理 HTTP、IPC 鉴权、CSRF 和渠道/Agent 原会话语义。
- 默认根 `~/.session-to-bot/`，保留隔离根环境变量。唯一主配置 `.session-to-bot.config.json`，凭据明文。消息按渠道、机器人、聊天组织 JSONL。
- 运行包、常规测试及新安装流程去除 SQLite 和加密凭据依赖；旧格式转换工具及专用迁移测试隔离运行。Agent 原生会话继续由 Agent 管理；管理 WebSocket 属于后续 Web 工作。
- 重构期保持当前一对一绑定、队列顺序、90 天历史、各渠道确认规则和未知结果处理。每个任务先用对应入口复现缺口，完成后运行所列测试并单独提交。

## 评审关注点

| 可能破坏现有行为的情况 | 对应任务和判据 |
|---|---|
| Windows 旧根和新根指向两个后台，或两个进程抢同一文件 | 2、6、7：并发启动只产生一个写者，切换期只允许一个版本工作 |
| 配置替换失败、日志半行、相同消息 ID 在两个聊天重投 | 2、3：状态可重建、原配置有效、只产生一次执行 |
| 平台接受发送或 Agent 接受执行后断电 | 3、4：Codex 查原轮次；Claude 和未知发送均不重复提交 |
| 刚改绑、目录已变，或待保存的扫码回执撞上新绑定 | 2、4、5：拒绝冲突，原身份和回执保留 |
| 路径大小写冲突、旧库历史与聊天映射缺失、同毫秒历史分页 | 3、6：可验证的记录原样保留；歧义明示，分页稳定且不串聊天 |

## 文件归属与迁移顺序

| 现有位置 | 目标位置 / 验证入口 |
|---|---|
| `src/core/{models,ports,commands}.ts` | 原位保留契约；共享请求解码随 IPC 移入 `core/backend/ipc/`，严格类型检查继续覆盖 |
| `src/application/{runtime,provisioning,registry}.ts`、`src/bootstrap/{daemon,registry}.ts` | `src/core/backend/` 管理命令、注册及装配；共享绑定入口 `bind.ts` |
| `src/application/dispatcher.ts` | `src/core/messages/{receive,execute,reply}.ts`，保留单个按会话串行的调度入口 |
| `src/infrastructure/{ipc,sqlite}/` | `src/core/backend/ipc/`、`src/core/backend/storage/`；旧 SQL 读取仅在离线工具中 |
| `src/infrastructure/web/{web-server,web-auth}.ts` | `src/web/server/`；浏览器会话继续由 `src/web/admin-session.ts` 管理 |
| `src/cli/main.ts`、`src/tray/{main,browser}.ts`、`src/web/app/api/` | 各入口通过装配注入控制能力；命令分组在 `src/cli/{channel,agents}/` |
| `scripts/package.ts`、`scripts/windows-setup.nsi`、`scripts/verification/` | 安装版启动脚本、迁移与平台验收；同步根及渠道开发指南、README 和仍在使用的命令示例 |

### 任务 1 · 建立新模块边界，保持现有行为

- [ ] 在 `scripts/verification/dependencies.mjs` 为 `core/messages` 增加层级识别，用临时违规导入证明渠道、Agent、SQL/文件实现和平台常量会被拦住。共享 IPC 解码仍归 backend/ipc，顶层 commands.ts 只声明请求类型。保留顶层契约只能是类型的检查；bootstrap 文件可引用具体适配器。
- [ ] 按上表迁移后台、IPC、Web 服务控制器及测试。以 `ControlHandler` 和 `{open(): Promise<URL>; close(): Promise<void>}` 注入入口能力。先保留旧存储作为过渡实现。拆分 dispatcher 时迁移原串行队列和恢复次序，不新增工作队列。
- [ ] 核对 TypeScript 构建是否实际输出 `web/server/` 的 Node 入口，明确 Node build 与 Next standalone 两份构建的包含范围。同步管理页根路径、`import.meta.url`、ESLint 白名单、验收脚本和旧 dist 路径。
- [ ] 运行 `pnpm run check:boundaries`、`pnpm test`、`pnpm run typecheck`、`pnpm run build:node`、`pnpm run build:web`。在干净输出目录验证托盘打开本机管理页，进入后能读取后台状态。

### 任务 2 · 数据根、单写者与原子配置

- [ ] 新增 `src/core/backend/storage/{home,config}.ts` 和对应测试。`resolveDataHome(override?: string): string` 默认使用用户 home，隔离根、同一路径不同大小写的 Windows 客户端和后台定位一致。获取独占资格后才开放控制请求和存储写入。
- [ ] 提供 `readConfig(home): ConfigV1`、`updateConfig(change): void`。后者由后台串行执行“复制、修改、校验、同目录写临时文件、刷盘并替换、发布内存版本”；任何失败继续读到上次成功提交的配置。所有凭据、账户唯一性、绑定 ID/版本、预留及回执在同一次变更内一致；损坏或未知版本返回明确错误。
- [ ] 用旧 `Repository`、凭据读写接口作为过渡，提供同一个配置仓储实现。将此前拆成多次写入的“领用凭据并创建绑定”“取消预留和回执”等改为一次逻辑提交。对外应只序列化公开机器人视图。用虚构明文验证落盘可读，状态/API/CLI 错误输出均不含它。
- [ ] 测试 `config.test.ts`：并发争抢、相同绑定重复提交、相同会话被另一机器人占用、注入磁盘写入/替换失败、崩溃重启和保留历史 schema 错误。运行 `pnpm exec vitest run src/core/backend/storage/config.test.ts`，所有断言通过。

### 任务 3 · 渠道 JSONL、重建与保留期

- [ ] 在 `src/core/backend/storage/{chat-log,history}.ts` 实现 `appendEvent(chat,event)`、`rebuildIndexes(home)`、`compactHistory(now)`。追加以换行作提交边界，完成写入和刷盘再发布内存索引；写入异常且结果不明时先封住写者并重读，防止在破损尾部继续追加。
- [ ] 接收入站时以 `(robotId,messageId)` 去重，将消息、投递 ID、绑定快照和聊天元数据作为一次事件。分配稳定数值 ID，保持现有 `(occurredAt,id)` 游标。原 ID 存记录，磁盘键按规范化编码；不同聊天、机器人及绑定的分页相互隔离。
- [ ] 为微信回复上下文实现两阶段可恢复引用：配置先按入站 ID 保存候选版本，唯一 committed accepted 激活该版本；孤立版本不生效。批量接收全部成功后更新持久游标，重放既有消息不刷新窗口。压缩先保留活跃引用、未决任务、终态去重标记和高水位，再原子替换聊天文件。
- [ ] 在 `chat-log.test.ts` 和 `history.test.ts` 验证尾部撕裂、中部损坏、跨聊天重复消息、非法/大小写差异文件名、同毫秒多页、90 天清理、压缩中断及重启后不复用 ID。用独立临时目录运行 `pnpm exec vitest run src/core/backend/storage`。

### 任务 4 · 执行、确认与中断恢复切到文件存储

- [ ] 以 `DeliveryRepository` 的现有输入输出为兼容面，将 attemptId、checkpoint、结果、发送前标记和分段回执映射为事件。新后端成为 `src/core/backend/` 的默认仓储，替换现有 sqlite/vault 注入；所有渠道与 Agent 组合走同一通用流程。
- [ ] 普通渠道整次发送前刷盘 replyStarted，成功回调记录已确认段，中断将该次回复标 uncertain。微信已有逐段 claim，改成该段 sendStarted 刷盘成功才调用发送。微信保留本人验证、24 小时窗口、每段最多 3000 UTF-8 字节和同绑定新入站补发；上下文不进入普通聊天展示。
- [ ] 在 `src/core/messages/recovery.test.ts` 直接从磁盘重开一个新的后台：①入站落盘前失败不确认；②重复事件只执行一次；③Codex 保留原关联 ID，Claude 中断转 uncertain；④结果已存只回包；⑤第一段已提交、第二段未知时不重发两者；⑥同绑定新入站只激活后续未尝试段；⑦解绑后旧结果不回新聊天；⑧held 阻断同会话、已开始任务和待回包任务优先于 pending，撤销与过期处理保持既有语义。断言模拟 Agent 调用次数、平台发送次数和原目标。
- [ ] 迁移既有组合、接入和补发测试，移除常规测试的 `DatabaseSync` 夹具。执行 `pnpm exec vitest run src/core src/channels src/agents`。同步钉钉、飞书、微信各自 AGENTS.md 中的确认时点、存储位置与可用测试命令。

### 任务 5 · stb 命令、托盘与 HTTP 对齐

- [ ] 在 `src/cli/main.test.ts` 以注入的请求函数记录准确的 ControlRequest；断言 `stb agents session list --agent codex` 调用 listWorkspaceSessions，`stb channel bind --robot R1 --agent codex --session S1` 调用 bind；覆盖帮助、未知参数、过期目录、共享错误码及非零退出状态。
- [ ] `src/cli/main.ts` 使用 `new Command('stb')`；`src/cli/channel/index.ts` 与 `src/cli/agents/index.ts` 注册设计中的整棵命令树。列表可输出 JSON；会话 ID、平台 ID 和消息 ID 保留原字符串。`channel robot test/save --platform <id> --file <path|->` 接收渠道字段；`agents session show --agent <id> --session <id>` 按原会话寻址；`channel bind --robot <id> --agent <id> --session <id>` 提交绑定。验证码按指定请求提交。旧命令兼容测试覆盖顶层 bind、unbind 与 execution-mode。
- [ ] 在 `core/backend/bind.ts` 保持单一绑定处理。CLI 支持可选 `--expected-cwd` 和 `--binding-id`；Web 保持会话/CSRF 校验和原有参数。新增 listRobotHistory，请求含 robotId、可选 expectedBindingId 与 before；有 before 便要求绑定 ID。在后台同一次读取中解析当前绑定、核验 ID 并读历史，返回 bindingId。旧的 listRobotMessages(key) 继续工作，为其增加可选 expectedBindingId；Web 翻页也要传。测试模拟 R1 解绑后同一会话绑定 R2，CLI/Web 下一页均拒绝旧游标且不泄露 R2 消息。扫码开始、状态、PIN、重试、取消、放弃各自使用既有命令契约。
- [ ] `package.json` 的 bin、打包生成的 Windows `stb.cmd`/macOS `bin/stb`、帮助、README 及验收脚本一起更新。验证安装版命令发现路径；需要 PATH 才能裸调用时，在安装说明中提供实际目录及配置方式。执行 `pnpm exec vitest run src/cli src/tray src/web/app/api`，用真实 CLI 进程与隔离 HTTP 客户端对同一后台提交相同绑定，核对 ID 与冲突码。

### 任务 6 · 离线迁移、切换与回滚

- [ ] 独立提供 `scripts/migration/export-legacy.mjs`，通过支持 `node:sqlite` 的 Node 24 单独运行，不从新应用启动入口引用。提供 `--source <旧根> --target <新根> --dry-run` 预检及去掉 dry-run 的离线转换。新安装发现旧库而缺少已验证的新配置时应提示转换命令并停止启动桥接。macOS 及显式覆盖根支持源、目标相同。
- [ ] 先 quiesce、停止并核实旧后台已退出；记录原 PID、数据根与版本，禁止两个根各起一个后台。制作数据库一致性快照及匹配密钥的备份；覆盖 WAL 中已提交数据。旧 schema 升级或读取只操作快照。无密钥、有歧义的身份、未知格式明确失败；报告只含计数、脱敏 ID 和问题，不含凭据。
- [ ] 将下表作为迁移断言，用合成旧库和旧 key 自动测试。转换中禁止连接平台、调用 Agent 或推送回包。

| 旧数据 | 目标与验证 |
|---|---|
| robots、robot_credentials、预留及目录 | 主配置中保存渠道身份、账户、明文凭据、待确认回执；区分机器人凭据、游标与按绑定的回复上下文，验证内容等价 |
| session_bindings、旧 per-chat bindings | 保留绑定 ID、模式、revision、cwd、会话；旧绑定快照保持原限制，身份冲突阻断激活 |
| chats、senders、deliveries | 原聊天/成员名、机器人和消息 ID、绑定快照、队列次序、状态和尝试关联进入渠道事件；保留 ignored、held 及去重墓碑 |
| robot_messages | 保留原方向、ID、时间、origin、part、发送状态及 bindingId；按绑定核对条数及分页边界 |
| pending/executing/cancelling | 仅未执行的可新提交；已执行者沿原引用查回或撤回；缺乏执行证据时按现有 uncertain/held 语义处理 |
| reply_ready/sending/reply_waiting 与终态 | 只发送可证明未尝试的段；提交及未知记录不重发；重新核对绑定、连接及窗口 |
| 已清理或无绑定且缺 chatId 的旧投递 | 已知机器人或可从 delivery_id 证实机器人时，写该机器人的 `legacy.jsonl`；保留原 bindingId、历史 ID、文字、回执、去重键及可确定的关联。绑定历史包含这些记录，绝不猜测其聊天；跨机器人归属不明时阻断切换，活跃任务缺聊天身份时冻结。测试两个同名群及已解绑的历史 |

- [ ] 在同卷暂存目录生成并验证新文件，比较机器人、绑定、去重键、已知消息、任务、各分段状态、凭据读回、ID 高水位和恢复后模拟发送次数。写入转换清单和源快照指纹用于安全重跑。新根为空或旧新根相同时，先发布渠道文件，最后原子替换主配置作为启用标记；部分发布由转换清单恢复，目标含不相关现有数据时停止合并。
- [ ] 用 `node --test scripts/migration/export-legacy.test.mjs` 演练不同根、同根、写盘中断重跑、缺 key、WAL、已有目标数据和不完整旧记录。启用前回滚直接使用未改动的旧根/快照；新后台已经产生外部效果后，先停两端并保存新事件和当前旧库，按消息与尝试 ID 对账，再决定恢复或前滚，避免重放新阶段已执行的任务。

### 任务 7 · 打包验收与交付

- [ ] 更新 `scripts/verification/{desktop-fixture.mjs,desktop.py,windows-web.mjs,windows-setup.ps1,upgrade-bridge.mjs,package.py}` 和旧凭据迁移脚本的入口说明。清除运行包中旧 SQL 模块、旧 dist 路径及失效凭据命令；检查新包依赖图和解包后的文件清单。
- [ ] 干净检出执行 `pnpm install --frozen-lockfile`、`pnpm run check:boundaries`、`pnpm test`、`pnpm run typecheck`、`pnpm run build:node`、`pnpm run build:web`。显式检查 `rg -n 'node:sqlite|better-sqlite3|sqlite3' src` 对运行源和常规测试为零。全新隔离根只产生设计的数据文件与正常运行控制文件。
- [ ] Windows x64 执行 `pnpm run dist:win:setup`，macOS 执行 `pnpm run dist:mac`。在各自平台用安装产物运行 `stb --version`、`stb agents session list --agent codex`，验证新后台 PID、程序路径、IPC 和隔离根。走两条实际链路：托盘打开页面并完成登录；CLI/Web 使用合成机器人绑定同一会话并返回一致结果。使用模拟渠道验收崩溃恢复，记录真实平台未测项。
- [ ] 完成旧安装 → 生成停机快照 → 新安装转换 → 恢复与卸载保留数据的演练；记录 Windows 与 macOS 分别实际完成的验收。README、根/渠道 AGENTS.md 和安装说明与最终产物一致。资料交付和真实收发、发布分开授权。

## 完成条件

每个任务可以由对应测试和产物单独复核。整体验收看四件事：部署的命令名确为 stb，复用原 Agent 会话，配置与渠道日志能完整重建状态，升级中断和重试不会造成二次执行或二次回包。未取得的安装版或真实聊天证据明确标出。
