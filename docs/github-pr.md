# SessionToBot 的 GitHub 开发与发布流程

日常开发从 `main` 开短期分支，一个 PR 解决一个问题。**合并前审查代码和测试结果，发布前验收用户将收到的安装包。** 多个 PR 可以合在一个版本里发布。

本文以 [GitHub Flow][flow] 为基础。仓库只允许 **Squash and merge**，每个 PR 在 `main` 上保留一条提交。GitHub 强制执行双平台常规检查和安装包汇总检查。维护者决定是否合并，负责该任务的开发者或智能体跟进验收和清理。

## 当前流程

第 1–5 节说明日常操作。PR 按改动范围自动验证安装包。维护者推送版本标签后，Actions 自动生成 Release 草稿。实机验收通过后由维护者公开。第 6 节区分工作流和远端保护规则。

```mermaid
flowchart TD
    A["明确验收标准，从 main 开分支"] --> B["开发、补测试并本机验证"]
    B --> C["推送分支，提交或更新 PR"]
    C --> D["双平台常规检查，按范围验证安装包"]
    C --> T["正式 PR 默认先验本地测试与远端 SHA，再清理本地分支"]
    T --> E["维护者审查差异并记录 PR 最新 SHA"]
    D --> F{"同一提交通过审查和检查？"}
    E --> F
    F -->|需修改| U["从原 PR 恢复分支或继续用保留的分支"]
    U --> B
    F -->|是| G["获准后按审查 SHA 执行 Squash，GitHub 删除远端分支"]
    G --> H["核对 main 自动运行的 SHA 和双平台结果"]
    H -->|失败| I["修复或撤回，暂停发布"]
    H -->|通过| M["将合并提交和运行链接补回 Issue"]
    M --> N["清理失效跟踪引用，快进 main，报告保留项"]
    N -->|准备发版| J["推送版本标签，CI 复核 main 并打包"]
    J --> K["双平台验收通过后 CI 创建草稿，维护者实机复验"]
    K -->|通过| L["维护者确认发布"]
    K -->|失败| I
```

## 1. 明确范围，创建分支

- 长期维护 `main`。默认一次做一个需求，先建 Issue，写清现状、预期行为和验收步骤。用 Issue 跟踪待办，用开放 PR 跟踪正在审查的改动。
- 一个需求用一个短期分支，按 `codex/<Issue 编号>-<简短主题>` 命名。补测试、修 CI 和处理审查意见都继续推到原 PR。下一个需求从最新 `origin/main` 开始。
- 先读[仓库开发指南](../AGENTS.md)和目标目录的规则。按根指南要求同步钉钉渠道文档。涉及管理页时，遵循[原型与每日清单规则](design/AGENTS.md)。
- 先运行 `git status -sb` 和 `git worktree list`。默认复用干净的主工作区。并行开发、已有其他改动或需要隔离时才另建工作区。记录目录和分支，不清空别人的工作区。

工作区干净时，在仓库根目录执行。下面以修复重复回包为例，分支名按任务替换。

```powershell
git fetch origin
git switch --no-track -c codex/123-fix-duplicate-reply origin/main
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
- [ ] `Package verification` 成功。只有已识别为纯文档的 PR 可以跳过安装包任务，汇总检查仍须通过。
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

Squash 会生成新的 SHA。进入 **Actions → Check desktop platforms**，确认 `main` 的 `push` 运行 SHA 等于合并后的 SHA，等待 Windows 和 macOS 均通过。`Package desktop apps` 的推送触发范围是稳定版本标签。需要复验合并后的安装包时，在 `main` 手动触发，核对同一 SHA 并等待 `Package verification` 通过。若 `main` 已前移，不把其他提交的检查计入本次验收。

把合并 SHA、运行链接、触发方式和未测项补回关联 Issue，即使它已自动关闭。没有 Issue 时写在 PR 中。

若自动运行缺失，查明原因并记录缺口。手动补验时点 **Run workflow**，核对实际运行的 SHA。失败时暂停发版，另开修复或撤回 PR。涉及数据库迁移时，单独评估数据恢复，撤回代码不会自动还原数据。

### 任务收尾

仓库已开启 [合并后自动删除远端 PR 分支](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/configuring-pull-request-merges/managing-the-automatic-deletion-of-branches)。本地默认在提交正式 PR 时清理。**只清理当前任务，有疑问就保留。** 合并仍须维护者单独授权。

#### 默认在提交 PR 后清理本地

智能体在创建、更新正式 PR 或把草稿转为待审查后，自动执行以下步骤。手动提 PR 时由开发者运行同一命令。GitHub 上创建 PR 本身不会触发本机脚本。

1. 在主工作区的编号任务分支完成自查，运行 `git push -u origin HEAD`，确认正式 PR 已指向新提交。
2. 执行 `node scripts/pr-cleanup.mjs handoff <PR编号>`。脚本运行 `pnpm test`，核对本地提交、同名跟踪引用、GitHub 分支和开放 PR 的完整 SHA。切回 `main` 后再次核对，再按预期 SHA 删除本地任务分支。无需等待审查，也无需登记合并后清理。
3. CI 失败或审查需要修改时，在干净的 `main` 执行 `node scripts/pr-cleanup.mjs resume <PR编号>`。脚本核对线上最新提交，按需获取并恢复同名跟踪分支。已有本地分支时不覆盖。修复后推到原 PR，再执行第 2 步。
4. 合并后确认 GitHub 已自动删除远端分支。等主分支双平台验收通过，再执行 `git fetch --prune origin` 和 `git merge --ff-only --no-overwrite-ignore origin/main`。此时本地的 `origin/任务名` 跟踪引用也会移除。关闭但未合并的 PR 须先核对独有提交与备份，不能自动删除远端唯一副本。

仅处理本仓库目标为 `main` 的编号任务分支。草稿、未保存或未推送的改动、已有登记、工作区占用、分支依赖、测试失败或无法核实 GitHub 时均保留分支。失败时可能已切回 `main`，先看 `git status -sb` 和 `git branch -vv`。不要并行切换分支、强推或删除远端分支。脚本不删除工作区或安装包。

#### 需要保留本地分支时，改用合并后清理

**登记只授权本地清理，合并仍需单独授权。** 在主工作区安装开发依赖，确认 `git config --get core.hooksPath` 为 `.husky/_`。完成审查后，将下面的占位符替换为 PR 编号、对应任务分支和已审查的 40 位 SHA。分支中的数字是 Issue 编号。

```text
node scripts/pr-cleanup.mjs register <PR编号> codex/<Issue编号>-<简短主题> <已审查SHA>
```

登记保存在本仓库的本地 Git 引用 `refs/session-to-bot/cleanup/` 中。若追加了提交，撤销原登记，重新审查并登记。需要长期保存原始提交时，先按下节备份历史。完成合并与复验后，在干净、空闲的主工作区执行以下命令。任一步失败都应停止。

```sh
git fetch --prune origin
git switch --no-overwrite-ignore main
git merge --ff-only --no-overwrite-ignore origin/main
```

[post-merge 钩子](../.husky/post-merge)在快进后调用[本地清理脚本](../scripts/pr-cleanup.mjs)。无登记时不访问网络。对每条登记，脚本核实同仓 PR 已合入 `main`、远端分支已消失、合并提交可达且文件树与登记版本完全一致，还会核实该 SHA 的 `push` 运行和双平台任务均成功。脚本复查主工作区、分支占用、依赖和 SHA，以同一 Git 事务删除对应的本地分支和登记。它不会推送、合并、删除远端分支、移除工作区或改动安装包。清理期间不要并行切换分支或修改工作区。

| 操作                                          | 在主工作区运行                                |
| --------------------------------------------- | --------------------------------------------- |
| 预览所有登记的核验结果，不删除                | `node scripts/pr-cleanup.mjs preview`         |
| 拒绝继续清理该 PR，保留分支                   | `node scripts/pr-cleanup.mjs cancel <PR编号>` |
| CI 稍后完成、未安装钩子或主分支已是最新时重试 | `node scripts/pr-cleanup.mjs retry`           |

无后台轮询。遇到未通过的检查、离线、API 限流、分支变化或工作区占用时，脚本报告原因并保留分支及登记，已完成的快进不受影响。公开仓库可匿名读取 GitHub API，也可临时提供只读的 `GH_TOKEN` 或 `GITHUB_TOKEN`。需要代理时为当前终端设置 `HTTPS_PROXY` 与 `NODE_USE_ENV_PROXY=1`。不要把令牌写入仓库。解除阻碍后重试，已清理的授权不会重复执行。

如需恢复，用 `git branch <原分支名> <已审查SHA>` 重建本地分支。若本地已回收该对象，可从备份恢复，或运行 `git fetch origin refs/pull/<PR编号>/head`，核对 `FETCH_HEAD` 的 SHA 后再重建。恢复分支不会重新授权清理。

#### 手动核对与例外

1. **核对提交。** 确认 PR 已合入 `main`，记下合并前的 PR 分支 SHA 和合并 SHA。运行 `git fetch --prune origin`，确认合并提交在 `origin/main` 历史中，本地分支仍指向 PR 最后提交。Squash 后不能只凭 `git branch --merged` 判断。对比 PR 末端与合并提交的文件差异，不能解释的差异、额外提交或其他任务的依赖都先保留。
2. **保护文件。** 在目标工作区检查 `git status --short --untracked-files=all` 和 `git status --short --ignored`。有未提交、未跟踪或用途不明的文件就暂停。将需保留的安装包及校验文件复制到工作区之外，核对 SHA-256。需要保留提交历史时用 `git bundle create` 归档指定分支，再用 `git bundle verify` 验证。备份留在本地。
3. **同步与清理。** 主工作区干净且空闲时切回 `main`，用 `git merge --ff-only origin/main` 更新。只对已核准的独立目录执行 `git worktree remove <路径>`，不强制移除。确认分支未被其他工作区使用，复核 SHA 后删除本地分支。若远端分支仍在，确认没有开放 PR 依赖它且 SHA 未变，按预期 SHA 删除。分支变化或快进失败时停止。
4. **处理例外。** 关闭而未合并的测试分支要逐个检查独有提交和最终差异。确认仅用于临时测试、已有备份且获准删除后再清理。原始开发分支中的未合入功能或敏感历史留在本地，不整支推送。
5. **报告结果。** 用 `git branch -vv`、`git ls-remote --heads origin` 和 `git worktree list` 列出剩余分支和工作区，说明保留原因及备份位置。对外记录省去私人路径和凭据。

## 5. 按版本发布

[Package desktop apps](../.github/workflows/dist.yml) 只在推送新的稳定版本标签时自动生成 **Release 草稿**。PR 按范围验证，手动运行始终打包，两者都只保留 Actions 产物。合并到 `main` 不发版。公开发布始终由维护者确认。

在 GitHub Actions 仓库变量 `STB_RELEASE_PUBLIC_KEYS` 中配置 JSON 对象。键为发布密钥 ID，值为 Ed25519 SPKI 公钥 PEM 字符串，换行写成 JSON 的 `\n`。两个平台把这组公钥嵌入启动器，并读取实包中的公钥复核。将活跃密钥 ID 配置为 `STB_RELEASE_KEY_ID` 仓库变量，把对应 Ed25519 PKCS#8 私钥 PEM 保存到 `release` 环境的 `STB_RELEASE_PRIVATE_KEY` 秘密。提前创建该环境并将部署标签限制为 `v*`，把环境管理权限交给发布负责人。轮换时先用旧密钥签发包含新公钥的版本。仍支持只内置旧公钥的版本直接升级期间，继续用旧密钥签名。Windows 基线验收也需要上一公开版本的公钥。

1. **选定提交。** 建议单开一个发版 PR，同时更新 `package.json` 和 `docs/releases/vX.Y.Z.md`。根据上次发版以来的 PR 和关键改动写明用户可见变化、升级步骤和已知限制。合并后确认版本号与计划使用的标签一致，记录已通过主分支检查的完整 SHA。
2. **推送标签。** 从下方命令读取选定提交的版本，不依赖当前工作区。确认该版本尚未使用。只推送一个新标签，不推送所有标签。仓库的 [Protect version tags](https://github.com/baiyea/session-to-bot/settings/rules/28867006) 允许有写权限的人创建 `v*`，禁止更新和删除，未配置绕过者。请只把写权限授予可信维护者，标签触发的工作流取自标签所指提交。

   ```powershell
   $ErrorActionPreference = 'Stop'
   $PSNativeCommandUseErrorActionPreference = $true
   git fetch origin main
   $sha = Read-Host '已通过 main 双平台检查的完整 SHA'
   if ($sha -notmatch '^[0-9a-f]{40}$') { throw '需要完整 SHA' }
   git merge-base --is-ancestor $sha origin/main
   $version = (git show "${sha}:package.json" | Out-String | ConvertFrom-Json).version
   if ($version -notmatch '^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$') { throw '需要稳定版本' }
   $tag = "v$version"
   git tag -a $tag $sha -m "SessionToBot $tag"
   git push origin "refs/tags/$tag"
   ```

3. **等待草稿校验完成。** [发布脚本](../scripts/verification/release.mjs) 在打包前和写入前核对标签保护、版本、标签所指提交、`main` 历史及该 SHA 最近一次 `check.yml` 主分支推送的两个平台结果。只有本次完整的 `Package verification` 成功，`draft` 任务才用内置令牌的 `contents: write` 权限创建草稿。它只取当前运行的两份原生构建，核对平台、标签、提交、运行编号和已验收包的摘要。草稿包含 macOS arm64 DMG、Windows x64 ZIP 和 Setup.exe 以及 Ed25519 签名的 `update-v1.json`，逐项复核四个远端附件的大小与摘要。运行摘要提供草稿链接，草稿含提交 SHA、两次运行链接和 GitHub 自动生成的变更记录。请补充发版 PR 中的升级步骤和已知限制。
4. **验收候选包。** 核对文件哈希、目标架构及签名状态。在对应系统验证安装、启动、托盘和管理页。升级要验证绑定和历史数据保留。把平台、SHA、Actions 运行链接、实测结果和未测项记入[验收记录](verification/)。
5. **确认发布。** 维护者确认标签、安装包和验收记录一致后发布草稿。验收后不重新打包。若文件有变，重新校验并验收。发布后发现严重问题，标明受影响版本，修复后发新版本，不覆盖旧标签或安装包。

**失败恢复。** 主分支检查未完成时，等同 SHA 检查成功再重跑失败任务。某个平台失败时可重跑失败任务，同一运行里已经验收的另一端产物可复用。附件过期时重跑整个标签工作流。已有同标签草稿或正式版时脚本停止，不覆盖附件。上传中断或远端校验失败时不要发布，先检查草稿和运行日志。确认是本次的不完整草稿后，仅删除草稿，保留标签，再重跑。若标签、版本或代码有误，通过新 PR 修正并使用新版本号。手动 Run workflow 不能补发草稿。

### Windows 覆盖升级

候选安装版还须通过[管理页连接测试](../scripts/verification/windows-web.mjs)。用安装目录中的启动器和独立数据目录登录管理页，携带 Cookie 和 CSRF 查询状态，确认 PID、版本与 CLI 一致。只检查页面能打开或 HTTP 返回 200，无法发现后台连接失败。

Actions 为 [Windows 安装验证脚本](../scripts/verification/windows-setup.ps1) 传入 `-PreviousSetup`。基准来自本仓库最新稳定 Release 的 `vX.Y.Z` 标签和配套 Setup.exe。v0.1.3 及更早版本校验同名 `.sha256`，v0.1.4 起依据 `update-v1.json` 的签名、版本、文件大小与 SHA-256 校验。没有稳定 Release 时，从已验证的 [主分支提交 `37dca31`](https://github.com/baiyea/session-to-bot/actions/runs/47615592568) 在独立运行器构建基准包，只报告“两构建升级”。若正式版已发布但附件缺失或校验失败，停止验收。

本机复验时，在干净的 Windows 测试账号或虚拟机中检出候选提交，把候选 Setup.exe、ZIP 和两份校验文件放入仓库根目录的 `release/`。把旧版 Setup.exe 和对应格式的校验文件放在另一目录。若旧版使用签名索引，设置 `STB_RELEASE_PUBLIC_KEYS` 为包含该版本签名公钥的 JSON 对象。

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
| 主分支保护     | 已启用经典分支保护，三项检查均为必需                                                                          | 规则变更后重验单平台失败场景                       |
| macOS 安装包   | [package.py](../scripts/verification/package.py) 验证候选 DMG 内应用的签名完整性、托盘、CLI、后台和管理页     | Apple 公证和真实桌面共享另验                       |
| Windows 安装包 | [dist.yml](../.github/workflows/dist.yml) 验证 ZIP 和从可信旧包覆盖升级                                       | 使用生产数据的迁移与恢复另验                       |
| 安装包汇总     | `Package verification` 报告全量验证或纯文档跳过                                                               | 调整范围规则后复验跳过与失败场景                   |
| 版本发布 | 受保护的稳定版本标签触发双平台打包、验收和 Release 草稿 | 首次标签运行需核实草稿与四个附件，实机验收后人工公开 |

2026-12-06 核对的 `main` 规则要求通过 PR 合并，必需审批数为 0。三项必需检查 `check (windows-latest)`、`check (macos-15)` 和 `Package verification` 均限定来源为 GitHub Actions。规则对管理员生效，禁止强推和删除，未强制 PR 分支与最新 `main` 同步。单平台失败及恢复结果见[验证 PR #3](https://github.com/baiyea/session-to-bot/pull/3)。调整矩阵或任务名称时，同步更新仓库中的必需检查。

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
    H -->|通过| J["按第 4 节记录结果并清理任务分支"]
    J -->|准备发版| I["按第 5 节推送标签、验收草稿和发布"]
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

PR #8 已合入，仓库已将 `Package verification` 设为必需。以后调整任务名称或规则时，先确认所有开放 PR 都能报告新检查，再更新保护规则。不要把纯文档 PR 会跳过的单个平台任务单独列为必需。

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

- **首次发版验收。** 按第 5 节验证真实标签触发、草稿可见性和远端附件摘要。PR 只演练附件校验，无法验证创建草稿的写权限。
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
