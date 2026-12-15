# stb 架构实施计划

> 执行本计划时使用 Superpowers 的 executing-plans 逐项推进。每个复选框记录一次可核对的工作。

**目标**　从空目录启动 `stb`，用终端或 Web 添加机器人、绑定原会话，并在原聊天收到答复。

**架构**　三个管理入口共用 Zod 和本机 IPC。后台负责配置与桥接，渠道负责接入与收发，Agent 负责执行。按依赖顺序先构建可单测的模块，再切换入口。

**技术栈**　Node.js 24（仓库 `.node-version`）、pnpm 10.31.0、TypeScript、Vitest、Commander.js、Zod、React、Vite、Tailwind CSS、shadcn/ui、Hono 和 `@hono/node-server`。

**设计依据**　[stb 架构设计](../specs/2026-12-08-stb-cli-jsonl-design.md) · 2026-12-15 修订，执行记录见各阶段末尾。

## 统一约束

- 只实现首版新安装。构建、测试和运行路径都移除 SQLite、凭据加密、Next.js 和全局工具目录，不写升级工具。
- `src/core/` 生产文件采用设计第 2 节的 11 个文件。根目录只放契约。后台使用接口，装配入口读取两个手动注册表。禁止在通用模块按厂商名分支。
- 任务 1–5 可独立验证新模块。新旧入口切换期间保持基线代码可编译，任务 6–8 切换消费者后清理废弃实现。只保留一套正式运行路径。
- 测试采用临时 `SESSION_TO_BOT_HOME`、虚构凭据、模拟网络和 Agent。不得使用日常机器人做自动化验收。真实扫码、收发另按授权执行。
- 每项先写失败用例，运行该项验证命令确认失败原因，再实现、复跑并单独提交相关文件。涉及实际渠道行为前阅读对应 `src/channels/<id>/AGENTS.md`，同次同步更新。涉及正式界面前阅读 `docs/design/AGENTS.md` 和对应每日清单。

## 1. 先确定契约和模块依赖

**文件**　`src/core/{commands,models,ports}.ts`、`src/core/commands.test.ts`、`package.json`、`pnpm-lock.yaml`、`scripts/verification/dependencies.mjs`。

- [x] 用 `pnpm add zod` 引入运行依赖。在 `commands.test.ts` 验证正常请求、缺字段、无效命令和错误响应形状。先运行 `pnpm exec vitest run src/core/commands.test.ts`。

```ts
const bind = { command: 'channel.bind', data: { robotId: 'R1', agent: 'codex', sessionId: 'S1' } }
expect(controlRequest.safeParse(bind).success).toBe(true)
expect(controlRequest.safeParse({ ...bind, data: { agent: 'codex' } }).success).toBe(false)
expect(controlRequest.safeParse({ command: 'channel.provision' }).success).toBe(false)
```

- [x] 根据设计第 3、4 节建立 `controlRequest` 和逐命令响应 Schema。命令名以点连接 CLI 路径，`--version` 和帮助仅本地执行。另列接入过程中的内部授权请求。由 `z.infer` 推导类型，在响应 Schema 排除机器人凭据、PIN 及私有回复上下文。
- [x] 将设计第 6 节的 `Agent`、`AgentResult`、`ChannelAuth`、`ChannelConnection` 及 Web 生命周期契约放入 `ports.ts`。`models.ts` 定义 `Session`、机器人、绑定、入站事件、仅内存使用的 `ReplyTarget`、聊天历史行和分页游标。约定历史字段见设计第 8 节。
- [x] 在边界检查中加入合法装配和非法跨模块导入样例。复跑契约测试及 `pnpm run check:boundaries`。提交 `feat: 定义共享命令与适配器契约`。

验证记录　基线 293 项通过。两个新增用例因运行时契约缺失失败，补齐后通过。依赖边界与 tsc --noEmit 通过。

## 2. 区分必须保存的配置与尽力写入的历史

**文件**　新增 `src/core/backend/storage/{config,messages}.ts` 和同名 `.test.ts`。

- [x] 在临时空目录启动两个写进程，验证只有一个获得锁。模拟配置损坏、临时文件刷盘失败及原子替换失败，断言原文件和可见内存状态均不变。运行 `pnpm exec vitest run src/core/backend/storage`。
- [x] `config.ts` 实现 `readConfig()` 与串行 `updateConfig(change)`。每次基于最新快照执行变更，写同目录临时文件、刷盘、替换后再更新内存。默认根 `~/.session-to-bot/`，文件 `.session-to-bot.config.json`，明文凭据和渠道私有状态限当前用户读取。
- [x] `messages.ts` 提供 `appendMessage(row)` 和 `listMessages({ robotId, before, limit })`。`channels/<channelId>/<robotId>/<chatId>.jsonl` 的后两级 ID 安全编码。按文件串行追加，合并多聊天历史时使用时间、文件键和行偏移分页。缺失文件视为空历史，写入错误上报桥接层，不把错误吞成写入成功。
- [x] 覆盖相同平台消息 ID 连续两次、同毫秒跨聊天翻页、换绑前后混合、解绑后查询、超长 ID、路径分隔符及超过 90 天的记录。断言条目都可读且不因重启删除。复跑存储测试。提交 `feat: 实现 JSON 配置和按聊天追加的永久历史`。

验证记录　缺失模块导致两组用例失败，新增存储后 4 项通过，含跨进程争锁、两处写入故障与历史分页。tsc --noEmit 通过。

## 3. 手动注册渠道和 Agent

**文件**　`src/channels/index.ts`、`src/agents/index.ts`，三个渠道各自的 `index.ts`、`schema.ts`、`auth.ts`、`connection.ts` 和私有适配器，`src/agents/{codex,claude}/`。测试在各模块旁边。

- [x] 用假模块测试重复注册、未启用 SDK 惰性加载和公开描述。运行 `pnpm exec vitest run src/channels src/agents`。完成后再用相同命令验证。
- [x] 两个 `index.ts` 手动列出模块，删除对自动发现步骤的需求。渠道公开名称、接入方式及序列化字段描述，私有 Schema 负责最终校验。授权通过 `start/status/submitPin/cancel` 中适用的方法完成。模拟扫码过期、取消、验证码错误、成功和凭据不外泄。
- [x] 钉钉验证应用凭据、Stream ACK 和群聊目标。飞书验证结构化 @、原消息话题和分段回调。微信验证本人、游标、回复窗口、未知回执及新入站不再补发。三个渠道各自维护重连、心跳或轮询。发送前逐段复核当前消息关联，成功后报告实际提交的段。用同一连接并发处理两个聊天，确认不会串用目标。
- [x] 按 `Agent` 契约实现本地 `listSessions/getSession` 与 `sendMessage`。模拟 Desktop 离线时仍能查到 Codex 原会话，执行时检查持锁者、入原队列并查回同轮结果。模拟 Claude 忙碌与返回错误会话 ID。失败只暴露安全的 `code/message`，并发策略由各自实现决定。
- [x] 同步三份渠道指南。增加模拟平台和 Agent，只改对应目录和手动注册项，确认能列出、调用且 `core` 不需要变化。提交 `feat: 将授权连接和执行策略归还各适配器`。

验证记录　注册表入口缺失时两组失败，补齐后 16 个文件 92 项通过。模拟注册、协议收发与离线会话通过，未实发。

## 4. 机器人与绑定独立管理

**文件**　新增 `src/core/backend/{robots,bind}.ts` 和同名测试，替换 `src/application/{runtime,provisioning}.ts` 中相应职责。

- [x] 使用模拟连接和真实临时配置，先运行 `pnpm exec vitest run src/core/backend/robots.test.ts src/core/backend/bind.test.ts`。覆盖创建、查询、测试、更新、删除、重复绑定、双向冲突和并发申请同一会话。
- [x] `robots.ts` 调用渠道授权，成功只保存机器人和凭据。授权失败不留下半个机器人。测试连接不收件。更新时拒绝更换平台或账户。保存成功再更新连接集合，连接失败与配置失败分别返回。
- [x] `bind.ts` 的 `bind({ robotId, agent, sessionId })` 先查询原会话，再在 `updateConfig` 里复核机器人和两个唯一键。相同绑定返回原 ID。`unbind({ robotId, bindingId? })` 核验可选代次，删除机器人时一并删除绑定。重绑生成新 ID。
- [x] `robots.ts` 以 `bridgeRunning && hasBinding` 决定连接，失效时先让旧连接无法提交再断开。验证管理后台单独启动时零连接，运行中绑定只连接一次，解绑立即断开，旧 ID 无权解绑新绑定。复跑两组测试。提交 `feat: 分离机器人接入和会话绑定`。

验证记录　两个模块缺失时失败，补齐实现并让模拟断开返回 Promise 后两组通过。覆盖双向冲突、代次和收件条件。

## 5. 用一个 bridge.ts 完成收发

**文件**　新增 `src/core/backend/bridge.ts`、`bridge.test.ts`。将 `src/application/{dispatcher,combinations,recovery,windowed-replies}.test.ts` 中仍适用的场景迁入新测试。

- [x] 用可手动完成的 Agent Promise 模拟在途解绑。`fixture` 提供已开启桥接的 R1、已有会话 S1 和指向 C1 的消息，`started` 在 `sendMessage` 被调用时兑现。运行 `pnpm exec vitest run src/core/backend/bridge.test.ts`。

```ts
const job = fixture.receive()
await fixture.started
await fixture.unbind()
await fixture.bindSameSession()
fixture.resolveAgent({ success: true, text: '旧结果' })
await job
expect(fixture.sendReply).not.toHaveBeenCalled()
```

- [x] `bridge.ts` 捕获绑定 ID、连接实例和回复目标。入站历史追加捕获错误，调用 Agent 前复核，按 `AgentResult` 选择正文或公开提示。把每次调用的有效性检查和已提交段回调随回复上下文传给渠道，不在连接实例上共享当前请求。
- [x] 断言同一消息两次投递调用 Agent 两次，第二次可在第一次结束前交给适配器。历史写失败仍执行并回复。未提交即解绑不执行，已提交则不取消。第二段失败或结果未知，历史只有首段，重启和下条入站均不补发。
- [x] 复跑桥接测试，验证无任务日志、历史重放或公共队列。提交 `feat: 简化桥接及按绑定复核的原路回复`。

验证记录　bridge 缺失时失败，补齐后 4 项通过。模拟重复并发、换绑、历史失败及未知回执。

## 6. 装配后台、本机 IPC 和托盘

**文件**　`src/core/backend/main.ts`、`src/core/backend/ipc/{client,server}.ts`、`src/tray/{main.ts,launch.cts,browser.ts}` 中对应入口，测试 `src/core/backend/ipc/control.test.ts` 和 `src/tray/`。

- [x] 从 `src/infrastructure/ipc/` 迁入本机身份校验和进程竞争测试。先运行 `pnpm exec vitest run src/core/backend/ipc src/tray`。对每个命令记录后台启动次数、收件连接数和实际分发次数。
- [x] `requestControl(request)` 按设计第 3 节选择是否拉起后台。区分尚未建立连接和发送后连接中断，后者禁止自动重发。`server.ts` 在鉴权和 Schema 校验后用 `switch` 直接分发。未知命令、非法输入和鉴权失败均不得进入业务函数。
- [x] 将 `src/bootstrap/daemon.ts` 的装配和进程生命周期移到 `main.ts`，注入两个注册表、存储和 Web 生命周期端口。`start` 开启收件，`stop` 只停止桥接，`daemon shutdown` 同时退出后台与 Web。托盘打开页面前复核本机 URL，退出等待在途启动。
- [x] 验证空目录并发调用只产生一个后台，`status` 不唤起后台，打开管理页不触发收件。复跑 IPC 和托盘测试。提交 `feat: 接入按需启动和直接分发的本机管理服务`。

验证记录　IPC 服务端缺失时失败，接入后 IPC 与托盘 13 项通过。编译版隔离冷启动 PID 24416，仅查询保持 running=false，随后退出。Web 入口随第 8 阶段切换。

## 7. Commander.js 命令树

**文件**　`src/cli/main.ts`、`src/cli/channel/{bind,unbind}.ts`、`src/cli/channel/robot/`、`src/cli/agents/`、`src/cli/main.test.ts`、根 `package.json`。

- [x] 注入模拟 `requestControl` 与终端输入输出，先运行 `pnpm exec vitest run src/cli`。比对设计第 3 节的完整帮助树，缺少 `--robot` 时请求次数必须为零。
- [x] `new Command('stb')` 注册命令，`cli/channel/bind.ts` 直接提交 `channel.bind`。实现 `channel list`、`robot list/add/show/update/remove/test`、`bind/unbind`、`binding list`、`message list` 和 `agents list/session list/session show`。查询支持 `--json`，失败返回非零退出码。
- [x] `robot add` 交互输入和 `--config` 产生相同请求。验证敏感字段不回显、无效配置不写入、扫码显示二维码、PIN 和取消走内部授权步骤。`--version` 读取根包版本。复跑测试。提交 `feat: 提供完整 stb 命令树`。

验证记录　原命令树与两个接入测试均失败。实现后 4 项通过，含中止授权。编译版 --version 为 0.1.3，status --json 未启动后台。

## 8. 复用管理页组件，切换到 Vite 和 Hono

**文件**　`src/web/client/index.html`、`src/web/client/components/`、`src/web/server/{main,ready,bootstrap,control}.ts`、同目录会话和启动器模块、Vite 配置、`package.json`、`pnpm-lock.yaml`、`scripts/package.ts`。

- [x] 迁移 `src/web/app/` 页面和组件测试。先运行 `pnpm exec vitest run src/web`。断言添加成功但绑定冲突时机器人仍可查询，未绑定及换绑后均可按机器人查看历史。
- [x] React + Tailwind CSS 组合 shadcn/ui 的基础组件。`channel-form.tsx`、`channel-qrcode.tsx`、`channel-pin.tsx` 消费公开描述，新增同类模拟平台无需定制页面。保留错误提示、加载与取消状态，避免每个平台重复写表单。
- [x] 用 Hono 和 `@hono/node-server` 在 `127.0.0.1` 启动同源服务。实现设计第 7 节的三个路由，拒绝错误就绪签名、重放口令、非法来源、错误 CSRF、越权命令和缺少绑定 ID 的 Web 解绑。模拟 IPC 断言拒绝时调用次数为零。
- [x] Vite 输出 `dist/web/client/`，打包服务入口到 `dist/web/server/main.js`。更新开发、构建和安装版寻址，移除 Next.js 相关依赖与 standalone 复制。复跑 Web 测试及 `pnpm run build:web`，按管理页规则记录实际验证结果。提交 `feat: 复用接入组件并提供本机 Hono 管理页`。

验证记录　两个新入口缺失时失败。Web 6 项、类型、构建、隔离 Chromium 多窗口、CLI 与 Web 添加绑定和历史回归通过。详见 12 月 15 日管理页清单。

## 9. 清理旧实现，核对安装产物

**文件**　`src/{application,bootstrap,infrastructure,lib}/`、`scripts/{package.ts,verification/}`、`eslint.config.mjs`、`tsconfig.paths.json`、`tests/`、`README.md`、`AGENTS.md`、渠道指南和受影响的 CI 配置。

- [x] 先以 `rg -n 'node:sqlite|robot_credentials|credentials\.key|next/|/lib/|/application/|/bootstrap/|/infrastructure/' src scripts tests` 列出剩余依赖。将路径规则与分段函数移到其消费者旁，保留边界测试。删除旧入口、存储、任务恢复、待补发实现与失效夹具。同步更新根指南的架构图、消息流图及命令示例。
- [x] 更新 Windows `stb.cmd` 和 macOS `bin/stb`，保留渠道私有资源和许可证。验证安装程序不依赖开发机工作目录。对干净检出执行以下检查，预期全部退出码为 0。

```sh
pnpm install --frozen-lockfile
pnpm run check:boundaries
pnpm run lint
pnpm test
pnpm run typecheck
pnpm run build:node
pnpm run build:web
```

- [x] Windows x64 执行 `pnpm run dist:win:setup`。在空根运行 `stb --version`、`stb status --json`、`stb agents session list --agent codex`。核对实际 PID、入口、版本和数据根，确认查询未开启收件。
- [x] 从托盘两次打开管理页，确认同一服务、不同口令。用模拟渠道覆盖添加、绑定、启动、两段回复、历史、解绑和退出。在相同平台、架构和压缩条件下对比包体、前端资源和首次显示状态耗时。标明未测项，分开记录离线、安装版与真实平台结果。
- [x] 复核设计第 9 节，确认源码边界、帮助、文档与产物一致。提交 `refactor: 清理旧运行路径并验证首版产物`。
- [ ] macOS 执行 pnpm run dist:mac，挂载 DMG，在空数据根核对 bin/stb 版本、status --json、agents session list --agent codex、PID 与桥接关闭状态。当前环境为 Windows 11。

验证记录　清理前查到旧运行路径和失效夹具，清理后扫描无命中。干净快照 179 项通过。Windows 安装包与 ZIP 的应用文件一致，包内程序通过隔离验收，实际系统安装、macOS 与真实平台未测。详见[首版离线验收](../../verification/stb-first.md)。
