# SessionToBot 整包更新实施计划

> 实施者按任务逐项记录结果。个人执行使用 superpowers:executing-plans，分工执行使用 superpowers:subagent-driven-development。每项以对应测试和可审核的 diff 结束，提交、推送及发布另按用户授权。

**目标**　客户端通过托盘自动检查稳定版本，安全下载和安装与当前安装方式匹配的完整包；macOS 和 Windows 分别原生构建，统一生成签名版本索引。

**架构**　发布端和客户端共用一个索引协议。托盘持有下载状态，安装目录外的独立进程负责停服、备份、安装和恢复，现有 daemon 提供受控的维护与健康检查入口。GitHub Actions 在两个平台完成实包验收之后汇总草稿。

**技术栈**　Node.js 24（.node-version）、pnpm 10.31.0、TypeScript、node:crypto、node:sqlite、Vitest、NSIS 和 GitHub Actions。

**规格**　[已确认的设计](../specs/2026-12-07-github-file-update-design.md)

## 全局约束

- 仅稳定仓库 baiyea/session-to-bot、标签 vX.Y.Z、macOS arm64 和 Windows x64。完整 DMG、Setup.exe、ZIP 与 update-v1.json 共四个公开附件。
- 启动及每 6 小时自动检查，索引请求失败后以 https://gh-proxy.com/ 拼接原 URL 再查一次，失败时静默隐藏新版。点击「立即更新」后发起一次普通 GET，整包验 SHA-256 后自动安装。
- 网页管理端无需新增更新 API；安装级维护控制只接受受信本地调用。临时缓存、程序备份和托管的机器人数据各有独立目录。
- 当前工作区有微信功能的未提交改动。实施前以干净基线建立独立工作区并带入本设计与计划。涉及钉钉、飞书、微信共用收发暂停与恢复的实现或测试时，先阅读三份渠道 AGENTS.md 并同步维护相关指南。
- 首个带更新器的版本通过完整包引导安装。发布密钥由发布负责人配置；测试使用临时密钥，真实私钥不进入仓库、平台构建任务或 PR 任务。

## 执行状态 · 2026-12-07

已在独立工作树完成协议、缓存下载、维护窗口、安装助手、托盘与发布工作流。勾选项表示对应实现及本机验证已完成。涉及真实鼠标操作、Windows 原生执行及发布环境的项目保留待验。实测版本、故障位置与恢复结果见[验收记录](../../verification/github-release-update.md)。

## 审核重点

| 条件 | 必须观察到 | 所属任务 |
| --- | --- | --- |
| 代理返回被改动的索引 | 隐藏新版提示，安装包请求数为零 | 1、2 |
| 下载中断、并发点击、缓存被改写 | 同时只有一个有效下载，半包删除，重新验证后才能安装 | 2、5 |
| 升级遇到正在执行的消息 | 不撤回在途任务，超时恢复原桥接状态，待办仍可执行 | 3 |
| Windows 旧卸载器已完成，此时崩溃 | 程序、注册表、快捷方式及数据仍能从安装目录之外恢复 | 4、7 |
| 本次运行只有一端产物、混入另一提交或任务重跑 | 不生成可发布索引，不覆盖已发布资产 | 6 |

## 1. 定义和验证统一索引

**文件**　新增 src/lib/release-index.ts、src/lib/release-index.test.ts；签名工具放在 scripts/verification/release.mjs 并扩展其现有测试。发布、检查和下载共享 kind 到精确资产名的映射。

- [x] 先写三种安装包联合签名用例，以及改动 payload、未知 keyId、重复 kind、错误仓库、版本格式异常和资产文件名越界用例。运行 `pnpm exec vitest run src/lib/release-index.test.ts`，记录尚缺失的协议实现。
- [x] 实现 `verifyReleaseIndex(bytes: Uint8Array, keys: ReadonlyMap<string, KeyObject>): ReleaseIndex`，以及按三段整数比较的版本函数。ReleaseIndex 为设计中的 schema、repo、version 和 assets；asset 含 kind、name、size、sha256。对原始 payload 字节验证签名再解析，约束 JSON 大小与数字安全范围。客户端从随构建固定的公钥集合取 keyId；签名端签名后须使用同一随包公钥验证。测试密钥不能作为正式构建的默认值。
- [x] 用签名器生产的临时测试索引运行同一组客户端测试，要求原件通过、改动单字节失败，0.10.0 正确大于 0.9.0。

## 2. 实现版本检查、选包与整包缓存

**文件**　新增 src/infrastructure/update/download.ts 和 download.test.ts。输入使用任务 1 的 ReleaseIndex 和 ReleaseAsset。向托盘提供 `checkUpdate(currentVersion, installKind)` 返回可用版本及所选资产或已最新，`preparePackage(version, asset, cacheDir)` 返回经重新校验的本地文件路径。

- [x] 用本机 HTTP 测试服务或注入 fetch 模拟直连成功、直连超时/非成功状态后代理成功、双失败和错误签名。断言请求次序、完整代理 URL、错误类型和次数；测试同版本和低版本。执行 `pnpm exec vitest run src/infrastructure/update/download.test.ts` 观察失败。
- [x] 在 download.ts 仅从固定仓库和精确模板生成 URL。为索引设置请求时限、为包体设置无数据超时；处理中途读流失败、HTTP 错误、取消与校验失败。缓存原子落盘，校验失败、半包或超过声明大小的文件安全清理。下载锁保护同一目标，安装前复验大小和哈希。
- [x] 测试下载中断后无临时包、重试从完整 GET 开始、安装失败重试复用完整包、被改动的缓存触发重下、旧请求完成不会覆盖新的状态。断言所有下载无 Range 请求头，缓存命中时无安装包 GET。重跑本节测试。

## 3. 给后台提供可恢复的维护窗口

**文件**　调整 src/core/commands.ts、src/application/runtime.ts、src/application/dispatcher.ts、src/bootstrap/daemon.ts 与 src/infrastructure/ipc/control-protocol.ts，以及对应 runtime、dispatcher、IPC 测试。核查 src/web/app/api/control/route.ts 的允许命令范围。

- [x] 先写“暂停升级等待正在执行的任务，超时撤销暂停后能继续收件”“升级退出保留已入库待办”“维护启动期间无外部收发、清理或管理写入”三组回归；运行 `pnpm exec vitest run src/application/dispatcher.test.ts src/application/runtime.test.ts src/infrastructure/ipc/control.test.ts`。
- [x] 复用 quiesce 的自然排空路径，提供升级专用退出和恢复原状态的控制语义；普通 shutdown 保持现有行为。助手记录原状态，避免把升级退出送进会撤回投递的普通 stop。给目标进程增加限定事务身份的维护启动路径，在升级锁存在时支持数据库、凭据、进程路径、版本及鉴权 IPC 健康检查；提交前不开放业务。管理页拒绝转发升级专用命令。
- [x] 加入维护中并发 start、旧令牌及其他安装路径误连测试，重跑本节测试和 `pnpm run check:boundaries`。按仓库规则同步渠道指南及测试说明。

## 4. 实现独立助手和三个安装入口

**文件**　新增 src/infrastructure/update/install.ts、helper.ts、install.test.ts；复用 scripts/verification/upgrade-bridge.mjs 的 SQLite backup、密钥配对和锁检查经验。对照 scripts/windows-setup.nsi 的卸载顺序及实际 HKCU 项。

- [x] 定义助手入口 `runInstall(transactionPath: string): Promise<void>`，事务记录旧版、目标版、安装种类、规范化程序与数据目录、原桥接状态、备份位置和阶段。先写按阶段模拟进程死亡的测试，并以 `pnpm exec vitest run src/infrastructure/update/install.test.ts` 取得失败用例。
- [x] 把助手及其所需运行时放到安装树之外，确保旧目录移动、Windows 卸载或断电之后助手仍能再次启动。使用用户私有目录及排他锁，验证所有路径及安装归属。先登记下次登录恢复入口，再暂停业务。使用同卷暂存或备份，保留 SQLite 及密钥的一致恢复点，检查剩余空间与文件占用。
- [x] macOS 挂载只读 DMG，验证包身份及代码签名后替换应用；Windows 便携版验证 ZIP 路径及链接后解压，完整保留旧目录供用户处理；Setup 版在调用原安装器前备份程序、卸载注册信息和快捷方式。各平台路径均要处理目录含空格、启动器所在卷只读及数据目录嵌套。
- [ ] 实现提交前回滚、提交后向前恢复；遇原件身份不明或回滚失败时保存现场。用故障注入覆盖每次改名、卸载结束、健康检查和提交标记前后。二次运行同一恢复记录必须得出同样的终态；保留额外用户文件，保留安装失败时已校验整包。

## 5. 接通托盘与安装版入口

**文件**　src/tray/main.ts、menu.ts 及其现有测试，按需调整打包入口 src/tray/launch.cts、scripts/package.ts。托盘根据检查、下载和安装状态展示相应动作；源码模式禁止将开发目录视作安装目录。

- [x] 用定时器和菜单测试覆盖启动及每 6 小时检查、当前版本右侧显示新版、点击「立即更新」直接下载并安装、检查失败后隐藏旧提示，以及下载失败后继续使用旧版。
- [x] 根据平台、架构、安装路径和 Windows HKCU InstallLocation 选包；合法的另一处 Setup 与当前便携版可以并存。集成任务 2、4；不支持的平台、目录归属不明时给出可理解的提示。检查或下载时不打断桥接。
- [ ] 执行 `pnpm exec vitest run src/tray/menu.test.ts src/tray/main.test.ts`，在真实托盘确认菜单状态和用户确认动作。用打包后的 SEA 验证助手可以从独立位置运行。

## 6. 分别原生构建、验收后汇总签名

**文件**　.github/workflows/dist.yml、scripts/verification/package-check.mjs、release.mjs、windows-setup.ps1 及 release、package-check 测试；README.md 记录新旧格式。Windows 旧版基线包继续使用对应发布当时的校验格式。

- [x] 在现有测试中固定四个公开附件的文件名、字节大小和哈希；覆盖错误平台、缺包、标签或提交不一致、非发布事件访问签名步骤以及草稿重跑。执行 `pnpm exec vitest run scripts/verification/release.test.mjs scripts/verification/package-check.test.mjs`，先观察失败。
- [x] 将候选构建分为 macOS 原生 DMG 与 Windows x64 原生 ZIP/Setup 两个 job，各自检出同一 SHA，在对应 OS 验收后上传各自构建产物。Windows 安装 NSIS，执行 ZIP 可运行性及 Setup 升级/重装验收；保留旧基线验证和文档专用 PR 跳过构建规则。同步 package-check.mjs 的具体 job 名与预期结果。
- [x] Ubuntu 汇总任务只读本次 run 的已验收产物，核对两个平台的来源和标签，按实际字节生成、签名并验签索引。只有受保护稳定标签的草稿任务可读取签名私钥；PR 上使用临时公钥/私钥或测试夹具验证格式。将四个公开附件传入现有草稿逻辑，核验远端名称、大小和 digest，保留人工发布。
- [x] 用 v0.1.3 格式夹具验证旧版 Setup 的 .sha256 路径；新格式验收从签名索引取得摘要。通过记录首个支持版本明确分界，新格式缺索引或验签失败即失败。分别模拟仅一端成功、另一端取消、两端都成功及已存在草稿，校验发布条件与回执。

## 7. 实际安装验收与交付

**文件**　扩展 scripts/verification/package.py、windows-setup.ps1，补充 docs/verification/github-release-update.md。记录安装来源、构建 SHA、版本、平台、故障阶段和实际结果。

- [x] 运行 `pnpm run check:boundaries`、`pnpm test`、`pnpm run typecheck`、`pnpm run build:node`、`pnpm run build:web` 及任务 6 的发布测试。
- [ ] 在隔离数据目录和测试账号上，用真实安装包及测试签名索引依次验收 macOS arm64、Windows x64 Setup、Windows x64 ZIP。覆盖 0.1.3 手动引导、两个带更新器的源版本跳至同一目标、离线缓存、安装失败重试和远端不可达。验证包身份、原机器人配置与绑定、消息记录、待办及 Windows 卸载。
- [ ] 在相应平台分别注入升级关键点中断并重启独立助手，核验 SQLite 完整性、凭据可读、日志阶段、原桥接状态及外部投递次数。区分模拟进程退出与实际操作系统重启。把未执行的环境逐项标明，实机与 CI 的可核验证据随 diff 提交给用户审核。
