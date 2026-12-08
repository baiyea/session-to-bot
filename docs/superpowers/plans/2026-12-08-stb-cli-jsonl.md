# stb 命令与本地文件存储实施计划

2026-12-08 · 待评审 · [配套设计与流程图](../specs/2026-12-08-stb-cli-jsonl-design.md)

**目标**　从空数据目录交付可用的 `stb`。CLI、托盘和 Web 共享管理命令；机器人配置与凭据写入明文 JSON，渠道消息和投递状态写入 JSONL，AI 会话由对应 Agent 自己管理。

**实施环境**　使用仓库 `.node-version` 指定的 Node 24、pnpm 10.31.0、Commander.js 14、Vitest、React、Vite 和 Hono（Node 适配器）。以下任务均为待实施项，可依次验收。

## 1. 建立目录边界，拆掉全局 lib

- [ ] `src/core/{commands,models,ports}.ts` 只声明跨模块数据和接口。原 `src/application/dispatcher.ts` 按接收、执行、回复拆到 `src/core/messages/`；原 runtime、provisioning、registry、daemon 归到 `src/core/backend/`。进程入口装配具体实现。
- [ ] 逐个处理 `src/lib/path.ts`、`path-rules.ts`、`fs.ts` 的消费者，包括两个 Agent、钉钉名称查询、后台 IPC 和 `web/server/`。可直接表达的操作用 Node 标准库；需要语义校验时仅在调用模块旁保留所用函数。将 `path.test.ts`、`tests/path-types.ts` 的相关用例分配给实际消费者，覆盖本机/POSIX 路径区分、Windows 路径和目录包含判断。
- [ ] `src/lib/fragments.ts` 的逻辑分别归 `channels/feishu/` 和 `channels/weixin/`。为需要在首次发送前固定分段的渠道，在 `core/ports.ts` 声明可选能力 `prepareReplyParts(text: string): string[]`；微信自己实现，后台保存返回值并在恢复时直接读取。飞书仍可在实际发送时按本平台策略分段。分别验证中文和 emoji 在 3000 UTF-8 字节边界处完整。
- [ ] 拆分 `src/lib/identity.ts`。调度器、注册表和仓储按需各自实现本地查找键；接口传 `SessionKey`。将跨模块的 `RegistrationExpired`、`BindingConflictError` 判断改成端口声明的稳定结果码。存储负责历史保留期，微信负责入站时间，Web 从后台分页结果决定展示。逐个核对生产实现与测试中的 `instanceof`、常量和导入引用。
- [ ] 清除 `src/lib/` 及其导入。更新 `eslint.config.mjs`、`tsconfig.paths.json`、`scripts/verification/dependencies.mjs`、渠道指南及路径测试。边界检查覆盖跨模块私有路径、重导出与动态导入，允许装配入口导入适配器；用一个违规样例和两份合法的同名私有函数验证规则。执行 `pnpm run check:boundaries`、`pnpm run lint`、`pnpm run typecheck`。

- [ ] 增加通用模块发现构建步骤，以 `src/channels/*/module.ts`、`src/agents/*/module.ts` 为唯一发现入口；生成输出内的静态清单、校验同类 ID 唯一，按需加载。把现有三渠道和两个 Agent 的工厂、启用条件、依赖和可选打包步骤移入各自目录；替换 `src/bootstrap/{registry,daemon}.ts` 中的具名装配以及根构建脚本逐个点名 SDK 的做法。核验模块私有资源和许可证进入 Windows/macOS 产物。

## 2. 从空目录创建主配置

- [ ] 实现 `core/backend/storage/home.ts` 和 `config.ts`。Windows/macOS 默认根均为 `~/.session-to-bot/`，`SESSION_TO_BOT_HOME` 可覆盖。数据根不存在时创建目录，取得独占写权后初始化 `.session-to-bot.config.json`。默认机器人、绑定、接入预留为空；已有的有效配置在正常重启时重新读取。
- [ ] 提供 `readConfig(home)` 与串行 `updateConfig(change)`。同目录临时文件刷盘后原子替换，成功后再发布内存版本。绑定唯一性、凭据与接入预留在一次配置变更内落盘。CLI/HTTP 的公开视图和日志剔除凭据。
- [ ] 在 `config.test.ts` 验证首次启动、两个进程竞争同一根、重复绑定返回同一 ID、冲突绑定、替换失败后仍能读取前次配置、损坏配置被保留并报错。用虚构凭据验证明文配置可读，公开状态不泄露它。

## 3. 实现渠道 JSONL 和按绑定分页

- [ ] 在 `core/backend/storage/{chat-log,history}.ts` 实现事件追加、重建索引、压缩。路径为 `channel/<平台>/<机器人键>/chats/<聊天键>.jsonl`。机器人及聊天键分别取原 ID 的 UTF-8 SHA-256 小写十六进制。先写完整行并刷盘，再更新内存索引和确认收件。重启时只修复尾部半行；中段损坏报告位置并保留原件。
- [ ] 按 `(robotId,messageId)` 去重，一条 accepted 同时保存入站和绑定快照。无绑定记 ignored。跨聊天重建时维持全局事件序号、稳定历史 ID、去重键及未决任务。压缩按聊天原子替换，保留 90 天可见历史及恢复所需的最小状态。
- [ ] 在同一次读取中按 robotId 解析绑定并查询历史；以 `(occurredAt,id)` 分页，后续页复核第一页的 bindingId。换绑后 CLI 和 Web 均返回 binding_changed。验证同毫秒分页、同名群隔离、非法文件名、跨聊天重复消息和压缩中断。
- [ ] 微信对收到的回复上下文在配置中先写候选版本，持久化新 accepted 后才激活；孤立候选和重复入站都不能刷新窗口。整批有效入站提交后再保存游标。运行 `pnpm exec vitest run src/core/backend/storage`。

## 4. 接通平台与 Agent，验证日常中断恢复

- [ ] 文件仓储接入唯一后台。删除 `src/infrastructure/sqlite/` 的运行实现，将开发测试夹具改为临时 JSON/JSONL 数据根；同步移除项目中仅服务于 SQLite 或加密凭据的脚本、测试和构建引用。
- [ ] 在调用 Agent 前写 attemptId、checkpoint。Codex 按原关联查回；Claude 已执行而结果无法确认时标 uncertain。结果落盘后只进入回包。held 阻断同会话，恢复中任务和重新就绪的回包优先于新任务。
- [ ] 普通渠道先记 replyStarted，经平台确认后逐段记 submitted。微信先持久化尚未尝试的分段，每段外发前记 sendStarted；只有同绑定本人新消息可以激活待发段。持久化失败则停止对应的外部动作。
- [ ] 在 `src/core/messages/recovery.test.ts` 用模拟端口断言执行与发送次数：入站失败不确认、同一消息仅执行一次、结果落盘后中断不再执行、第二段回执未知不重发、解绑后的旧答复不发到新聊天。分别验证两个 Agent 与三种渠道，更新渠道指南中的存储边界和测试命令。运行 `pnpm exec vitest run src/core src/channels src/agents`。

## 5. 提供 stb 命令、托盘与管理页

- [ ] `src/cli/main.ts` 注册 `new Command('stb')`。在 `cli/channel/`、`cli/agents/` 实现设计中的命令树；`stb agents session list --agent codex` 发送 listWorkspaceSessions，`stb channel bind --robot R1 --agent codex --session S1` 发送 bind。验证帮助、必填参数、列表 JSON、冲突和失败退出码。
- [ ] 共用绑定处理放到 `core/backend/bind.ts`；CLI 支持可选 expectedCwd、bindingId，Web 保留登录态、CSRF、项目目录校验和解绑代次核对。CLI 与 Web 绑定同一机器人/会话得到同一绑定 ID；冲突和换绑分页用两个实际入口验证。
- [ ] 将 React 页面、样式、图片和组件测试移到 `src/web/client/`，以 `index.html`、React 挂载入口和 Vite 配置输出 `dist/web/client/`。页面标题和图标移入 HTML，图片使用 Vite 资源 URL。浏览器继续从 URL 片段读取登录口令，清除片段，再按同源路径请求接口。
- [ ] 在 `src/web/server/{main,bootstrap,control,ready}.ts` 组装 Hono 路由和静态服务，同目录维护登录会话和生命周期控制器。沿用 Host/Origin、一次性口令、Cookie、CSRF、命令白名单、就绪签名及安全响应头。路由测试覆盖正常登录、口令重放、跨来源、错误 CSRF、非法命令、错误就绪证明及未知 API 路径；用注入的 IPC 客户端断言被拒请求不会提交到后台。
- [ ] 更新 `package.json`、锁文件和 TypeScript 构建范围。用 Vite 构建前端，用 Node 目标打包 Hono 入口及运行依赖至 `dist/web/server/main.js`。更新 `dev:web`、`build:web`、`scripts/package.ts` 和 Web 子进程寻址，清除 Next.js 依赖、配置、standalone 复制及相关构建检查。在开发目录与解包产物分别验证静态资源和三个 API。
- [ ] 更新 `package.json` 的 bin、Windows `stb.cmd`、macOS `bin/stb`、README 和开发指南。用独立 CLI 进程确认命令发现方式与退出状态；覆盖 `channel robot`、`channel provision`、`channel message list` 及 `agents session show` 各分支。运行 `pnpm exec vitest run src/cli src/tray src/web`。

- [ ] CLI 从 capabilities 读取可用 ID；Web 从同一响应生成选项、配置字段和操作。消除固定 Agent choices、硬编码平台分组，以及 IPC 解码、存储和调度中以厂商名选择行为的分支。用未知名称但能力已知的模块验证默认图标、字段、错误与回包。

## 6. 全新安装验收

- [ ] 将 `scripts/verification/`、包检查及 CI 的输入改为新建隔离根或本版生成的合成文件。同步清理指向已删除脚本、全局工具文件和 SQLite 夹具的配置。检查产物依赖及入口名称，正式安装包只携带本版运行所需文件。
- [ ] 干净检出依次执行 `pnpm install --frozen-lockfile`、`pnpm run check:boundaries`、`pnpm run lint`、`pnpm test`、`pnpm run typecheck`、`pnpm run build:node`、`pnpm run build:web`。检查 `src/lib` 目录不存在，应用导入和构建产物无全局工具或 SQLite 依赖。
- [ ] Windows x64 执行 `pnpm run dist:win:setup`，macOS 执行 `pnpm run dist:mac`。各自全新安装并运行 `stb --version`、`stb agents session list --agent codex`。记录实际后台 PID、程序路径和数据根。用模拟机器人验收绑定、收发分段与同一版本重启；安装版结果和真实平台结果分别记录。

- [ ] 在安装版从托盘打开管理页：核验本机监听和就绪证明，加载页面、图标与样式，换取 Cookie 并成功读取状态。再次打开复用同一个服务并签发新口令，后台退出时子进程随之关闭。用相同平台、架构、压缩方式和其余依赖的基线对比包体与 Web 资源体积；在相同机器和初始状态下记录从点击到首次成功显示状态的耗时。分别报告测量值和未测平台。
- [ ] 在临时源码副本做两次独立的目录扩展验收。第一次只添加 `src/channels/demo/module.ts` 及其同目录测试和资源，用原有 Agent 完成收件回包；第二次只添加 `src/agents/demo/module.ts` 和同目录文件，用原有渠道完成列表、绑定与执行。每次均重新构建，核对 CLI 能力列表、Web 表单或会话选择、离线产物发现及投递次数。比较源文件清单与内容，断言模块目录以外零手改；另测重复 ID 构建失败、未启用模块 SDK 不初始化。钉钉 ACK、飞书群 @ 与原消息回复、微信窗口和未知段各有独立回归。

**完成条件**　从空目录可启动、绑定、处理消息并查看历史；同一版本中断重启可恢复且不重复执行或发送。符合现有契约的新渠道或 Agent 仅需提交其目录中的文件。设计、命令帮助和实际安装产物一致。
