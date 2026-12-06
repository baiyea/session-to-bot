# SessionToBot 的 GitHub 开发与发布流程

日常开发从 `main` 开短期分支，一个 PR 解决一个问题。**合并前审查代码和测试结果，发布前验收用户将收到的安装包。** 多个 PR 可以合在一个版本里发布。

本文以 [GitHub Flow][flow] 为基础。仓库只允许 **Squash and merge**，每个 PR 在 `main` 上保留一条提交。GitHub 强制执行双平台检查，维护者负责审查最新改动并决定是否合并。

## 当前流程

第 1–5 节说明日常操作。PR 按改动范围自动验证安装包。正式发版时，维护者从已验证的主分支提交手动打包并创建发布草稿。第 6 节区分工作流和远端保护规则。

```mermaid
flowchart TD
    A["明确验收标准，从 main 开分支"] --> B["开发、补测试并本机验证"]
    B --> C["推送分支，提交或更新 PR"]
    C --> D["双平台常规检查，按范围验证安装包"]
    C --> E["维护者审查差异并记录 PR 最新 SHA"]
    D --> F{"同一提交通过审查和检查？"}
    E --> F
    F -->|否| B
    F -->|是| G["获准后按已审查的 SHA 执行 Squash"]
    G --> H["核对 main 自动运行的 SHA 和双平台结果"]
    H -->|失败| I["修复或撤回，暂停发布"]
    H -->|通过| M["将合并提交和运行链接补回 Issue"]
    M -->|准备发版| J["手动打包，核对提交和校验和"]
    J --> K["创建 Release 草稿，验收同一批安装包"]
    K -->|通过| L["维护者确认发布"]
    K -->|失败| I
```

## 1. 明确范围，创建分支

- 大功能或缺陷先建 Issue，写清现状、预期行为和可复现的验收步骤。小改动直接写在 PR 中。
- 先读[仓库开发指南](../AGENTS.md)和目标目录的规则。按根指南要求同步钉钉渠道文档。涉及管理页时，遵循[原型与每日清单规则](design/AGENTS.md)。
- 先运行 `git status -sb`。有其他任务的改动时，保留原工作区，另建 worktree。不要为了切分支清空工作区。

工作区干净时，在仓库根目录执行。下面以修复重复回包为例，分支名按任务替换。

```powershell
git fetch origin
git switch --no-track -c codex/fix-duplicate-reply origin/main
```

## 2. 开发和本机验证

修缺陷时先写能复现问题的测试，再修复并确认测试通过。功能改动覆盖正常路径和关键失败路径。把无关重构、全仓格式化和依赖升级拆到其他 PR。

使用 [.node-version](../.node-version) 指定的 Node.js 和 [package.json](../package.json) 中 `packageManager` 指定的 pnpm。代码改动在仓库根目录逐项执行，失败后先定位原因。

```powershell
pnpm install --frozen-lockfile
pnpm run check:boundaries
pnpm run lint
pnpm run typecheck
pnpm test
pnpm run build:node
pnpm run build:web
```

| 改动范围           | 额外验证                                                                                                                  |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------- |
| 纯文档             | 检查链接、示例命令和图表预览。可省略本机构建，PR 仍按仓库规则运行检查。                                                   |
| 管理页或托盘       | 使用独立的 `SESSION_TO_BOT_HOME` 启动 `pnpm run tray`，核对进程入口和关键交互。管理页附脱敏截图，完成验证后更新对应清单。 |
| 渠道、Agent 或存储 | 覆盖重复消息、绑定变更和中断恢复等受影响场景。涉及迁移时，用隔离数据验证旧库升级和恢复。                                  |
| 打包或安装         | 用候选安装包验证受影响平台。涉及 Windows 升级时，按第 5 节测试两个不同构建。                                              |

只有获得明确授权后才用测试机器人发送真实消息。记录原会话是否完成、回复是否回到原聊天。无法实测时写明缺口。不要上传凭据、数据库、聊天原文或含密钥的日志。

## 3. 提交 PR

1. 用 `git add -- <文件路径>` 逐项暂存，运行 `git diff --cached --check` 和 `git diff --cached` 核对范围。提交后用 `git push -u origin HEAD` 推送当前任务分支。
2. 在 GitHub 创建 PR，目标分支选 `main`。需要早期反馈时选 **Draft**，完成自查后点 **Ready for review**。
3. 按 [PR 模板](../.github/pull_request_template.md) 填写下列四项。后续修复继续推到同一分支，并更新验证结果。

| 项目             | 填写要点                                                                                                |
| ---------------- | ------------------------------------------------------------------------------------------------------- |
| 问题与关联 Issue | 写明现状和预期。完整解决用 `Closes #123`，仅完成部分工作用 `Refs #123`。没有 Issue 时直接列出验收标准。 |
| 修改方案         | 说明关键改动、选择理由、用户可见的变化和本次不处理的范围。                                              |
| 验证结果         | 对照验收标准列出平台、命令或步骤、实际结果及运行链接。                                                  |
| 风险或未测项     | 列出兼容性、迁移和撤回风险，写明未测原因与补验安排。无则写“无”。                                        |

本机启用 Husky 时，[提交前钩子](../.husky/pre-commit)运行 `lint-staged`，可能修改暂存文件。[推送前钩子](../.husky/pre-push)运行类型检查、lint 和测试。若使用 `--no-verify` 或 `HUSKY=0`，在 PR 中列出跳过的检查、原因和补验结果。

## 4. 检查、审查与合并

[Check desktop platforms](../.github/workflows/check.yml) 在创建、重新打开或更新 PR 时运行，纯文档改动也会触发。Windows 和 macOS 分别安装锁定依赖，执行模块边界检查、lint、类型检查、测试和 Node/Web 构建。同一 PR 的新运行会取消过时运行。不同 PR、主分支推送和手动运行互不取消。

### 作者自查与维护者审查

作者在请求审查前运行 `git fetch origin`，用 `git diff origin/main...HEAD` 通读整个 PR。实质代码改动可参考 [Codex-App-Manager 的审查惯例][cam-review]，用 `codex review --base origin/main` 辅助自查，逐项修复或说明不采纳的原因。

维护者按下面的清单审查，并在 PR 留下结论和已审查的完整提交 SHA。当前仓库要求的 GitHub 审批数为 0，人工审查由维护者执行。智能体自查和 CI 通过均不构成合并授权。

- [ ] PR 已退出草稿状态，改动符合验收标准，没有无关文件或敏感信息。
- [ ] 最新提交对应的两个平台检查均成功。若失败，打开 **Checks → Details** 找到失败步骤，修复后推送并等待新结果。缺失、跳过或取消的检查需查明原因。
- [ ] `Package verification` 成功。只有已识别为纯文档的 PR 可以跳过安装包任务。若汇总检查尚未设为必需，维护者仍须核对该项。
- [ ] 审查意见已处理。若有新提交，复核新增差异和受影响的功能，等待新检查通过，再记录新的 SHA。若 `main` 的新改动影响本 PR，更新分支并重新验证。
- [ ] 高风险改动有验证证据和恢复办法，未测项目已明确列出。

### 按已审查的提交合并

仓库已禁用 Merge commit 和 Rebase and merge。用简明的 PR 标题概括最终变化，保留 PR 编号、关联 Issue 和必要的共同作者署名。

智能体只有在维护者明确授权后才能合并。使用 [GitHub CLI][gh-merge] 时，将下列占位符替换为 PR 编号和审查记录中的完整 SHA。

```text
gh pr merge <PR编号> --repo baiyea/session-to-bot --squash --match-head-commit <已审查的SHA>
```

使用 [GitHub REST API][api-merge] 时，同样指定 `merge_method=squash` 和已审查的 `sha`。若 SHA 不匹配，停止合并并重新审查。不要直接换成最新 SHA 重试、绕过必需检查或启用自动合并。

### 合并后复验

Squash 会生成新的 SHA。进入 **Actions → Check desktop platforms**，确认 `main` 的 `push` 运行 SHA 等于合并后的 SHA，等待 Windows 和 macOS 均通过。把合并 SHA、运行链接和结果补回关联 Issue，即使它已自动关闭。没有 Issue 时写在 PR 中。确认任务分支不再使用后再删除。

若自动运行缺失，查明原因并记录缺口。手动补验时点 **Run workflow**，核对实际运行的 SHA。失败时暂停发版，另开修复或撤回 PR。涉及数据库迁移时，单独评估数据恢复，撤回代码不会自动还原数据。

## 5. 按版本发布

[Package desktop apps](../.github/workflows/dist.yml) 支持 PR 和手动触发。手动运行始终生成 DMG、Windows x64 ZIP 和 Setup.exe，校验后上传，再分别验证打包应用启动和覆盖升级。**成功上传文件后仍须等待 `Package verification` 成功。** 工作流不会创建标签或发布 Release。

1. **选定提交。** 建议单开一个发版 PR，同时更新 `package.json` 和 `docs/releases/vX.Y.Z.md`。根据上次发版以来的 PR 和关键改动写明用户可见变化、升级步骤和已知限制。合并后确认版本号与计划使用的标签一致，记录已通过主分支检查的完整 SHA。
2. **生成候选包。** 在 **Actions → Package desktop apps → Run workflow** 选择 `main`。核对运行 SHA 与选定提交一致。若不同，停止发版，重新选定并验证提交。
3. **准备草稿。** 汇总成功后，下载该次主分支运行的 `session-to-bot` 产物。不要发布测试用的 `previous-setup` 或 PR 产物。为已验证的 SHA 创建版本标签，核对标签指向，再创建 Release 草稿。附上安装包、各自的 `.sha256`、更新说明和已知限制。
4. **验收候选包。** 核对文件哈希、目标架构及签名状态。在对应系统验证安装、启动、托盘和管理页。升级要验证绑定和历史数据保留。把平台、SHA、Actions 运行链接、实测结果和未测项记入[验收记录](verification/)。
5. **确认发布。** 维护者确认标签、安装包和验收记录一致后发布草稿。验收后不重新打包。若文件有变，重新校验并验收。发布后发现严重问题，标明受影响版本，修复后发新版本，不覆盖旧标签或安装包。

### Windows 覆盖升级

Actions 为 [Windows 安装验证脚本](../scripts/verification/windows-setup.ps1) 传入 `-PreviousSetup`。基准来自本仓库最新稳定 Release 的 `vX.Y.Z` 标签和配套 Setup.exe、`.sha256`。没有稳定 Release 时，从已验证的 [主分支提交 `37dca31`](https://github.com/baiyea/session-to-bot/actions/runs/47615592568) 在独立运行器构建基准包，只报告“两构建升级”。若正式版已发布但附件缺失或校验失败，停止验收。

本机复验时，在干净的 Windows 测试账号或虚拟机中检出候选提交，把候选 Setup.exe、ZIP 和两份校验文件放入仓库根目录的 `release/`。旧版 Setup.exe 和同名 `.sha256` 放在另一目录。

```powershell
$previousSetup = Read-Host '上一正式版 Setup.exe 的完整路径'
pwsh -NoProfile -File ./scripts/verification/windows-setup.ps1 -PreviousSetup $previousSetup
```

脚本要求两个不同的 Web 构建。先用旧包初始化隔离数据库，升级后启动新版后台前核对数据库哈希，再检查旧资源清理、用户文件保留、卸载和原目录重装。发现已有安装登记或快捷方式时会拒绝覆盖。真实绑定和历史数据保留需单独验证。

## 6. 分两个 PR 完善 GitHub Actions

### 实现状态

以下的 PR 1、PR 2 是实施顺序。PR 1 对应 [Issue #1](https://github.com/baiyea/session-to-bot/issues/1) 和 [GitHub PR #2](https://github.com/baiyea/session-to-bot/pull/2)。PR 2 对应 [Issue #7](https://github.com/baiyea/session-to-bot/issues/7) 和 [GitHub PR #8](https://github.com/baiyea/session-to-bot/pull/8)。表中“已实现”指此版本包含的配置或脚本。PR #8 合入前，主分支仅支持手动打包。运行结果见相应提交的日志。

| 能力           | 已实现                                                                                                        | 待办                                               |
| -------------- | ------------------------------------------------------------------------------------------------------------- | -------------------------------------------------- |
| 双平台常规检查 | [check.yml](../.github/workflows/check.yml) 支持 PR、主分支推送和手动运行，包含模块边界检查和 PR 过时运行取消 | 每次合并后核对主分支运行                           |
| 主分支保护     | 已启用经典分支保护，两个平台均为必需检查                                                                      | 规则变更后重验单平台失败场景                       |
| macOS 安装包   | [package.py](../scripts/verification/package.py) 验证候选 DMG 内应用的签名完整性、托盘、CLI、后台和管理页     | Apple 公证和真实桌面共享另验                       |
| Windows 安装包 | [dist.yml](../.github/workflows/dist.yml) 验证 ZIP 和从可信旧包覆盖升级                                       | 使用生产数据的迁移与恢复另验                       |
| 安装包汇总     | `Package verification` 报告全量验证或纯文档跳过                                                               | 合入后评估设为必需                                 |
| 版本发布       | 可手动生成安装包和 SHA-256                                                                                    | 发版 PR 可立即采用。标签触发和自动创建草稿另行配置 |

2026-12-06 核对的 `main` 规则要求通过 PR 合并，必需审批数为 0。两项必需检查 `check (windows-latest)` 和 `check (macos-15)` 均限定来源为 GitHub Actions。规则对管理员生效，禁止强推和删除，未强制 PR 分支与最新 `main` 同步。单平台失败及恢复结果见[验证 PR #3](https://github.com/baiyea/session-to-bot/pull/3)。调整矩阵或任务名称时，同步更新仓库中的必需检查。

借鉴 [Codex-App-Manager 的常规 CI][cam-ci]、[macOS 应用测试][cam-mac]和 [Windows 安装包检查][cam-win]，把日常检查与较慢的安装包测试分开。其[发版 PR #530][cam-pr] 和[发布记录][cam-run]展示了如何从发布说明追溯到同一版本的构建。SessionToBot 复用现有 Node.js 和 NSIS 脚本，保留人工发布。

### 两个 PR 完成后的流程

```mermaid
flowchart TD
    A["创建或更新 PR"] --> B["PR 1 · 双平台常规检查"]
    A --> C{"PR 2 · 全部为已知文档？"}
    C -->|否| D["打包并验证 macOS 启动和 Windows 升级"]
    C -->|是| E["记录无需打包的原因"]
    D --> F["汇总安装包检查结果"]
    E --> F
    B --> G{"必需检查和人工审查通过？"}
    F --> G
    G -->|否| A
    G -->|是| H["获准后 Squash 合并，自动检查 main"]
    H -->|通过且准备发版| I["按第 5 节手动打包、验收和发布"]
```

### PR 1 · 自动验证主分支并强制执行常规检查

已完成。[首次主分支运行](https://github.com/baiyea/session-to-bot/actions/runs/47613207341)在 `43774e5` 双平台通过。该提交使用普通 Merge，早于 [Issue #5](https://github.com/baiyea/session-to-bot/issues/5) 的 Squash 限制。下列步骤和清单供调整工作流或保护规则后复验。

**实施步骤**

1. 修改 `check.yml`，保留 `pull_request` 和 `workflow_dispatch`，增加仅针对 `main` 的 `push`。保留现有双平台任务名称。安装依赖后运行 `pnpm run check:boundaries`，再执行原有检查。
2. 设置 `concurrency`。同一工作流内按 PR 编号分组，仅 PR 启用 `cancel-in-progress`。主分支和手动运行使用独立运行 ID，避免漏验合并提交。常规检查不加路径过滤。
3. 保持 `contents: read`，把本次工作流引用的 Action 固定到审核过的完整提交 SHA，旁注版本号。
4. 等两个平台首次运行后，维护者在 **Settings → Rules → Rulesets** 或 **Branches** 核对 `main`。要求通过 PR 合并，按检查面板的实际名称选择两个必需检查，禁止强推和删除。单人维护可设零个必需审批，多人维护建议至少一名其他维护者批准。记录规则生效范围及绕过权限。

**验收标准**

- [ ] 普通代码 PR 和纯文档 PR 都出现两个平台检查，日志中可见模块边界检查。手动运行仍可用。
- [ ] 同一 PR 检查运行中再次推送，旧运行取消，新运行完成。其他 PR 和主分支运行不受影响。
- [ ] 使用独立的非草稿测试 PR，分别让 Windows 和 macOS 单独失败，另一平台须成功。用无绕过权限的账号核对失败项是否列为必需、是否阻止合并。逐次记录提交 SHA、运行链接及合并状态。只有检查失败的日志不能证明分支保护生效。
- [ ] 恢复两个平台成功，确认该阻碍解除。关闭测试 PR，无需合并。规则缺失或无法验证无绕过权限的场景时，明确记录缺口。
- [ ] 合并 PR 1 后，`push` 自动触发双平台检查，运行 SHA 等于合并提交 SHA。附运行链接和规则验证结果。无权核实远端设置时，将该项保留为待验收。

### PR 2 · 高风险 PR 自动验证桌面安装包

**触发范围与配置**

[范围判断和汇总脚本](../scripts/verification/package-check.mjs)只将根目录的 `README.md`、`AGENTS.md`、PR 模板和 `docs/` 下的 Markdown 视为文档。测试样例目录和管理页原型 `docs/design/workspace.html` 仍需打包。删除按原路径判断，重命名同时检查旧路径和新路径。手动运行、空差异和未知路径均执行全量验证。

运行摘要保留候选 SHA、实际检出 SHA 和安装包散列。PR 产物保留 3 天，手动试包沿用仓库默认期限，基准安装包保留 1 天。产物过期后应重新运行完整工作流。

合入后，先确认所有开放 PR 都能报告 `Package verification`，必要时更新分支并重跑。维护者再将这一个汇总任务设为必需，限定来源为 GitHub Actions，保留现有两项常规检查。不要把纯文档 PR 会跳过的单个平台任务单独列为必需。

**维护清单**

1. 扩展 `dist.yml`，保留手动全量运行。PR 先比较目标分支与当前改动，覆盖新增、删除和重命名。首版对 `src/**`、`scripts/**`、`.github/workflows/**`、依赖清单与锁文件、Node.js 版本及构建配置运行双平台打包。纯文档改动可跳过，测试读取的原型或样例除外。无法判断范围时执行全量验证。
2. 增加始终报告结果的汇总任务，例如 `Package verification`。仅在明确无需打包时允许跳过平台任务。需要打包时，构建、macOS 和 Windows 验证必须全部成功。检测失败、任务缺失或意外跳过均不得报成功。验证稳定后，维护者将汇总任务设为必需。避免对整个必需工作流配置 [路径过滤][paths]，否则无关 PR 可能一直等待检查。
3. macOS 安装 Python Playwright 和 Chromium，只读挂载候选 DMG。将其中的 `SessionToBot.app` 复制到临时目录，交给 `scripts/verification/package.py`。无论成败都卸载映像。保留原有哈希、DMG 和 ZIP 检查。
4. Windows 下载同次运行的候选包，按第 5 节调用 `windows-setup.ps1 -PreviousSetup`。旧包优先取上一正式版。无正式版时，由维护者指定已审核的 `main` 提交并构建基准包，记录来源 SHA 和校验和。禁止执行 PR 作者提供的任意下载链接。基准包缺失、校验失败或构建相同时，停止升级验收。
5. PR 使用临时运行器和隔离数据目录，保持只读权限，固定 Action 的完整 SHA。不要传入机器人或签名凭据。若候选版本包含飞书 SDK，增加离线加载测试，确认模块从安装目录解析，不依赖源码目录或外部网络。

**验收标准**

- [ ] 纯文档 PR 报告无需打包，常规检查照常运行。修改安装器、运行时依赖或打包脚本的 PR 自动跑两个平台。手动触发始终跑全量。
- [ ] macOS 从候选 DMG 验证签名完整性、CLI 版本、托盘启动与退出、后台状态和管理页。日志能确认启动的是包内程序。签名完整性检查不代表通过 Apple 公证。
- [ ] Windows 日志列出两个不同的 Web `BUILD_ID` 和清理的旧资源数量。覆盖升级、卸载及原目录重装通过，测试数据库与用户文件保留。用基准构建测试时，将结论标为“两构建升级”，不声称已验证上一正式版。
- [ ] 汇总任务设为必需后，在独立测试 PR 的 Windows 任务中，下载后临时改错候选 Setup.exe 的校验和。确认安装前即报错，汇总检查失败，无绕过权限的账号无法合并。移除测试改动后检查通过，关闭测试 PR。
- [ ] 附运行链接、候选提交 SHA、安装包哈希和脱敏日志。若包含飞书 SDK，附离线加载结果。真实绑定、原会话回复和历史保留仍按第 2、5 节单独验收。

每个 PR 验收后，同步更新本文的状态表、当前流程图和相关手动步骤。合并后才能验证的事项在 PR 评论中补充运行链接。

### 两个 PR 之外的后续配置

- **发布草稿自动化。** 用受保护的 `v*` 标签触发。确认版本、已合入 `main` 的提交 SHA、该 SHA 的检查结果和候选包哈希一致。只给创建草稿的任务写权限，不复用未受信任的 PR 产物。验收后由维护者发布同一批文件。
- **依赖维护。** 参考 [Dependabot 配置][cam-deps]，按周分组更新 GitHub Actions 和 pnpm 依赖，走同一套 PR 检查。镜像同步、Homebrew 和 WinGet 暂不纳入。

## GitHub 官方依据

- [GitHub Flow][flow] 说明分支、PR、审查、合并和清理分支的流程。[PR 状态][pr] 和[合并方式][merge]说明草稿限制及 Squash 等选项。
- [持续集成][ci]说明如何自动构建和测试。[分支保护][protection]说明如何强制执行检查和审批。
- [手动运行工作流][dispatch]、[并发控制][concurrency]和 [Actions 安全指南][security]分别说明手动触发、取消过时运行和权限管理。
- [管理 Release][release]说明草稿和附件的使用。启用不可变发布时，GitHub 明确建议先建草稿、附齐文件再发布。

[flow]: https://docs.github.com/en/get-started/using-github/github-flow
[gh-merge]: https://cli.github.com/manual/gh_pr_merge
[api-merge]: https://docs.github.com/en/rest/pulls/pulls#merge-a-pull-request
[cam-review]: https://github.com/Wangnov/Codex-App-Manager/blob/d481a51fc09032b1dceb7c570679665efbdbd8af/CLAUDE.md
[pr]: https://docs.github.com/en/pull-requests/reference/pull-requests
[merge]: https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/configuring-pull-request-merges/about-merge-methods-on-github
[ci]: https://docs.github.com/en/actions/get-started/continuous-integration
[protection]: https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-protected-branches/about-protected-branches
[dispatch]: https://docs.github.com/en/actions/how-tos/manage-workflow-runs/manually-run-a-workflow
[concurrency]: https://docs.github.com/en/actions/how-tos/write-workflows/choose-when-workflows-run/control-workflow-concurrency
[security]: https://docs.github.com/en/actions/reference/security/secure-use
[release]: https://docs.github.com/en/repositories/releasing-projects-on-github/managing-releases-in-a-repository
[paths]: https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-syntax#onpushpull_requestpull_request_targetpathspaths-ignore
[cam-ci]: https://github.com/Wangnov/Codex-App-Manager/blob/d481a51fc09032b1dceb7c570679665efbdbd8af/.github/workflows/ci.yml
[cam-mac]: https://github.com/Wangnov/Codex-App-Manager/blob/d481a51fc09032b1dceb7c570679665efbdbd8af/.github/workflows/mac-packaged-smoke.yml
[cam-win]: https://github.com/Wangnov/Codex-App-Manager/blob/d481a51fc09032b1dceb7c570679665efbdbd8af/.github/workflows/win-installer-check.yml
[cam-pr]: https://github.com/Wangnov/Codex-App-Manager/pull/530
[cam-run]: https://github.com/Wangnov/Codex-App-Manager/actions/runs/47029543198
[cam-deps]: https://github.com/Wangnov/Codex-App-Manager/blob/d481a51fc09032b1dceb7c570679665efbdbd8af/.github/dependabot.yml
