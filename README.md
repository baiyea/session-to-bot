<div align="center">

# <img src="docs/images/sessiontobot-logo.svg" width="40" height="40" align="absmiddle" alt=""> SessionToBot

### 在钉钉或飞书里继续电脑上的 Codex 或 Claude Code 会话

**把钉钉或飞书机器人绑定到已有会话。单聊发消息或在群里 @机器人，电脑上的 Agent 接着处理，答复回到原聊天。**

**[界面预览](#界面预览) · [下载安装](#下载安装) · [开始使用](#开始使用) · [功能特性](#功能特性)**

[![三组一对一绑定示例。钉钉「发布助手」连接 Codex「版本发布检查」，钉钉「代码助手」连接 Claude Code「代码审查」，飞书「文档助手」连接 Claude Code「文档校对」。](docs/images/sessiontobot-overview.png)](docs/images/sessiontobot-overview.png)

图中央的 SessionToBot 在本机把助手与 Agent 会话一对一绑定。每一行展示一组绑定，助手昵称和会话标题均为示例。

**钉钉、飞书均支持绑定 Codex 和 Claude Code 原会话。**

微信 ClawBot 默认关闭。需要试用时，在启动后台前设置 `SESSION_TO_BOT_WEIXIN=1`。从「机器人」选择微信，用本人微信扫码，按手机提示确认或输入验证码，再绑定已有会话。授权失效时重新扫码。登录和收发使用随应用打包的腾讯插件模块，无需运行 OpenClaw 网关或填写应用 ID。旧版直连身份不能沿用，请先解绑再扫码。平台准入及公开分发条件仍待确认。

微信只接收本人文字单聊，任务继承原会话权限。入站后超过 24 小时仍未提交的答复保留在本机，下次本人给同一机器人发文字时补发。发送结果未知的段不重发，已提交不保证手机已收到。正文保留 90 天，凭据加密保存。详见[微信接入限制](src/channels/weixin/AGENTS.md)。

</div>

## 为什么选择 SessionToBot？

出门前，你和 Codex 讨论了几种改法。路上想追问「刚才哪个方案改动最小？」打开手机钉钉，直接问绑定了这个会话的机器人就行。

- **接着原来的讨论。** Codex 沿用会话里的项目背景和对话历史，回到电脑后还能在原会话继续。
- **让问题和答复留在同一个聊天里。** 单聊的答复发给提问者，群里的提问就在原群回复。
- **在一台电脑上管理多个项目。** 给不同会话绑定不同的机器人，在本机管理页查看连接状态和收发记录。
- **关掉网页也能用。** 安装包自带运行环境。只要电脑在线、桌面会话就绪、桥接运行，就能继续收发。

## 界面预览

<table>
  <tr>
    <td width="50%" align="center" valign="bottom">
      <a href="docs/images/select-session.png">
        <img src="docs/images/select-session.png" width="100%" alt="按标记依次选择 Codex、项目下的会话，再绑定或创建机器人">
      </a>
      <br>
      <strong>选择项目和原会话</strong>
    </td>
    <td width="50%" align="center" valign="bottom">
      <a href="docs/images/create-robot.png">
        <img src="docs/images/create-robot.png" width="47%" alt="弹窗顶部列出绑定目标，下方提供钉钉二维码、授权页和手动填写 App Key 的入口">
      </a>
      <br>
      <strong>扫码、网页授权或手动接入</strong>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center" valign="bottom">
      <a href="docs/images/check-connection.png">
        <img src="docs/images/check-connection.png" width="100%" alt="右上角为桥接总状态，点击会话详情可查看钉钉已连接和桌面共享就绪">
      </a>
      <br>
      <strong>检查钉钉连接和桌面共享</strong>
    </td>
    <td width="50%" align="center" valign="bottom">
      <a href="docs/images/robot-messages.png">
        <img src="docs/images/robot-messages.png" width="100%" alt="右侧是研发群成员的提问，左侧是 Codex 经发布助手发回原群的答复">
      </a>
      <br>
      <strong>查看机器人收发记录</strong>
    </td>
  </tr>
</table>

*点击图片可查看大图。截图来自当前管理页，使用示例数据。蓝色标记指示操作位置，图中二维码不可用于授权。*

## 下载安装

打开 [GitHub Actions 的 Package desktop apps](https://github.com/baiyea/session-to-bot/actions/workflows/dist.yml)，选择一次成功的运行，在 **Artifacts** 下下载并解压对应的 `session-to-bot-mac` 或 `session-to-bot-win`，再按下表选择安装包。

| 你的电脑 | 安装包 | 如何启动 |
| --- | --- | --- |
| Windows x64 安装版 | `session-to-bot-<版本号>-win32-x64-Setup.exe` | 运行向导，从桌面或开始菜单启动 SessionToBot。 |
| Windows x64 便携版 | `session-to-bot-<版本号>-win32-x64.zip` | 完整解压，双击 `SessionToBot.exe`。较早的包中名称为 `Session to Bot.exe`。 |
| Apple Silicon Mac | `session-to-bot-<版本号>-darwin-arm64.dmg` | 打开 DMG，把 `SessionToBot.app` 拖到「应用程序」后启动。 |

从 [Releases](https://github.com/baiyea/session-to-bot/releases) 下载维护者已公开的安装包。从 v0.1.4 起，每个稳定版提供上表的三个包和 `update-v1.json`，其中记录三个包的大小和 SHA-256，并由发布方签名。v0.1.3 及更早版本沿用随包的 `.sha256`。版本标签触发双平台原生构建和验收，自动生成草稿，实机验收后由维护者公开。详见[发版流程](docs/github-pr.md#5-按版本发布)。当前源码版本见 [package.json](package.json)。尚无公开版本时，可[从源码运行或打包](#从源码运行与打包)。

Windows 安装版仅为当前用户安装，默认目录为 `%LOCALAPPDATA%\Programs\SessionToBot Desktop`，可改为其他可写的空目录。无需管理员权限。两版默认共用 `%LOCALAPPDATA%\SessionToBot` 下的配置、凭据、消息和同一个后台。手动切换版本或运行安装程序前，先在托盘退出旧版，升级时选原安装目录。在 Windows「已安装的应用」中卸载会保留用户数据。当前安装包未签名。

覆盖升级会先运行旧卸载器，按旧包清单移除程序文件。卸载后若安装目录中仍有自建文件，会在当前用户的注册表中记住该目录，方便原地重装。重装时如果自建文件与新包中的路径冲突，安装器会停止，请先移走冲突文件。安装成功后会清除这条目录记录。

带更新器的 Windows 安装包、卸载器和更新助手按当前账户互斥。已经发布的旧 Setup 和旧卸载器不识别这把锁。手动升级或降级前，请关闭已打开的安装向导和卸载器。若托盘更新中断，请先打开已安装应用完成恢复，再手动安装或卸载。

### 从托盘更新

客户端启动时自动检查一次 GitHub Releases，之后每 6 小时检查一次。发现新版本后，托盘会在当前版本号右侧显示新版号，并在下一行显示「立即更新」。检查时先访问 GitHub，网络失败后经 `https://gh-proxy.com/` 再查一次。两路都失败或索引验证失败时，托盘只显示当前版本号。

点击「立即更新」后，客户端会按当前安装方式选择完整包，校验通过后自动重启安装。已缓存的完整包会先复验。下载失败时本次更新结束，旧版继续运行。网络恢复后可再次点击「立即更新」。

使用 0.1.3 的用户需先手动安装一次带更新器的版本。下载期间可继续使用桥接。安装前，客户端等待在途任务结束，再进行备份和替换。Windows 便携版会保留原目录，便于取回自己放入的文件。

## 开始使用

### Claude Code

1. 安装并登录本机 Claude Code CLI。当前验证版本为 2.1.337，需要支持 `claude agents --json`。在原项目内先完成一轮会话，再退出占用该会话的终端。
2. 打开管理页，选择「Claude」，按目录或 UUID 搜索。核对会话详情后选择「创建机器人」并授权新应用，也可绑定已接入的空闲机器人。CLI 使用 `bind --agent claude --robot <机器人ID> --session <会话UUID>`。
3. 在新机器人私聊发送一条普通文本。检查机器人回复，再在原项目运行 `claude --resume <会话UUID>` 查看记录。手动查看后退出该终端。

机器人可读取共享会话上下文。CLI 使用 `dontAsk`，仅允许本机规则已授权的操作，需要额外权限时请在本机处理。占用检查无法锁住外部终端，请勿同时操作。若显示结果未知，请先核对原会话，避免重复执行。

### Codex Desktop

> [!WARNING]
> **只向可信成员开放机器人。** 同一机器人的单聊和各个群聊共用同一个 Agent 会话。能向机器人发送有效消息的人都能利用原会话上下文发起任务。Codex 任务继承 ChatGPT Desktop 当前权限，包括完全访问。SessionToBot 不额外限制发送人或逐条审批。绑定前请检查机器人在平台的可用范围、群成员和 Desktop 权限。

### 第一步　打开原会话

在电脑上登录官方 ChatGPT Desktop，打开要继续的 Codex 会话，先完成一轮对话。使用期间保持电脑开机联网、Desktop 运行并加载该会话。

从 Windows 系统托盘或 macOS 菜单栏选择「打开管理后台」。点击左栏「Codex」，在中栏按项目选择会话。遇到同名会话，点标题右侧的 ⓘ 核对项目目录和会话 ID。

### 第二步　选择钉钉或飞书机器人

| 你的情况 | 操作 |
| --- | --- |
| 已在本机保存机器人 | 点「绑定机器人」，选一个未绑定的机器人，再点「确认绑定」。 |
| 想用钉钉授权 | 点「创建钉钉机器人」，用手机钉钉扫描管理页中的二维码，或点「打开钉钉授权页」。在钉钉确认后，管理页会自动更新。 |
| 已有 App Key 和 App Secret | 点「创建钉钉机器人」→「手动填写 App Key」。填写机器人名称、App Key 和 App Secret，点「测试连接」，通过后点「保存并绑定」。 |

**看弹窗顶部确认绑定目标。** 从会话进入时会显示「创建后自动绑定到」以及会话标题、目录和 ID。从左栏「机器人」列表的「＋」进入时只保存机器人，之后还要回到对应的 Agent 选择会话并绑定。

手动接入钉钉前，请在钉钉开放平台启用企业应用机器人和 Stream 模式，开通发送消息权限。要在群聊中使用，先把机器人加入目标群。

#### 飞书企业自建应用

选择「创建飞书机器人」，用手机飞书扫码，核对组织、名称、权限与应用可用范围后确认创建。已有应用请手动填写 App ID 和 App Secret。飞书通道使用内置的官方 SDK，无需安装飞书 CLI，也不需要公网回调地址。

在飞书开放平台核对机器人能力，以长连接方式订阅 `im.message.receive_v1`。应用身份需要 `im:message.p2p_msg:readonly`、`im:message.group_at_msg:readonly` 和 `im:message:send_as_bot`。如需审批或发布，完成后再测试实际收发。连接测试只能验证连接。

把机器人加入可信群后，使用飞书的 @ 选择本机器人。群成员能看到回复。只处理真人文本，普通群消息、@ 其他人和附件不会触发任务。应用范围由飞书管理。请勿同时在两台机器连接同一应用，以免消息分流。

### 第三步　启动桥接

点击管理页右上角「桥接已停止」→「启动桥接」，也可以从托盘启动。随后点会话标题右侧的 ⓘ，确认两项状态。

| 在「会话详情」里看什么 | 应显示 |
| --- | --- |
| 当前机器人的连接状态 | 钉钉已连接或飞书已连接 |
| 原会话的桌面共享状态 | 就绪 |

未添加机器人时也能启动桥接，之后添加的机器人会自动尝试连接。「桥接运行中」是总状态，不能单凭它判断某个机器人是否可用。已配置的机器人全部离线时，管理页会提示「连接异常」。

### 第四步　试发一条消息

在钉钉或飞书单聊中发给机器人，或在群里 **@机器人** 后发送以下文本。

> 请只回复「连接成功」。

确认 **绑定的原会话出现这一轮问答，原聊天也收到「连接成功」**。管理页的「对话记录」可用来核对收发内容。Desktop 中手动进行的对话仍在原会话查看。

### 日常管理与常见问题

<details>
<summary>暂停收发、更换绑定或退出应用</summary>

| 你想做什么 | 怎么操作 |
| --- | --- |
| 暂停或恢复全部机器人 | 在托盘或管理页选择「停止桥接」或「启动桥接」。配置和绑定会保留。 |
| 查看或更换绑定 | 在「机器人」中选中机器人，点「查看会话」核对原会话。要更换时，先「解除绑定」→「确认解绑」，再从对应的 Agent 选择新会话。 |
| 更新凭据 | 在「机器人」中选中原机器人，点「编辑」，重新填写同一应用的凭据，测试连接后保存。 |
| 关闭本机服务 | 在托盘点「退出」，托盘、桥接后台和管理页服务都会关闭。 |

</details>

<details>
<summary>找不到会话、授权失败或没收到回复</summary>

| 现象 | 排查步骤 |
| --- | --- |
| 找不到会话或无法绑定 | 确认 Desktop 登录了目标账号，会话已保存且当前任务已结束。点「刷新」，按项目目录或会话 ID 搜索，检查双方是否已有绑定。 |
| 「请在桌面打开会话」或「会话忙碌」 | 在官方 Desktop 打开原会话，等当前任务结束，再检查「桌面共享」。仅在 Codex CLI 打开会话无法满足共享要求。 |
| 「当前平台或版本暂不支持」 | 确认官方 Desktop 正在运行且支持原会话队列。更新或重启 Desktop 后重新打开原会话。 |
| 「钉钉连接失败」或群里没有响应 | 核对当前机器人的凭据、Stream 模式、发送权限和可用范围。确认机器人已入群，并在群里 @ 它发送文本。 |
| 二维码过期，或授权后保存失败 | 过期时点对应通道的「获取二维码」。如果已授权，保持后台运行，按提示核对应用、密钥和项目目录后重试保存。 |
| 「执行结果不确定」或「回复失败」 | **先查看 Desktop 原会话，再决定是否重发**，避免重复执行。点右上角桥接状态可查看最近处理结果。若 Desktop 正等待审批，在电脑上处理。 |

桥接通过会话写锁识别正在使用原会话的 Desktop 后台，入队前再次核对其身份。Windows 使用系统自带的 Windows PowerShell、CIM 和 Restart Manager，识别官方包系列 `OpenAI.Codex_2p2nqsd0c76g0`。macOS 核对应用路径和 OpenAI 签名。识别失败时，桥接不会另开会话执行任务。

</details>

<details>
<summary>扫码后显示「钉钉机器人（名称待确认）」</summary>

后台会通过本机的钉钉命令行工具 [DWS](https://open.dingtalk.com/dingtalk-dev/wiki) 按 App Key 查询机器人名称。此功能可选。后台进程的 `PATH` 需要能找到 `dws`，当前登录账号需要有权读取该应用及机器人配置。多组织用户可以在启动后台前把 `SESSION_TO_BOT_DWS_PROFILE` 设置为 `dws profile list` 中对应组织的 `profile`。查询不向 DWS 传递 App Secret。

Windows 支持 PATH 中的 `dws.exe` 和 npm 全局安装的 `dingtalk-workspace-cli`。需要按应用指定组织时，在本机数据目录的 `dws-profiles.json` 中保存 JSON 对象，以 App Key 的 SHA-256 小写十六进制摘要为键，对应的 DWS profile 为值。该配置优先于环境变量，只用于对应应用的名称查询，不切换默认账号。

查不到时，机器人详情会显示「名称待确认」和失败原因，收发不受影响。遇到 `40000` 时先核对组织是否能读取该应用。修正登录或配置文件后点击「重试」即可。若更改了环境变量，请先退出托盘和后台再启动。已补齐的名称和自定义名称保留，钉钉侧后续改名可在管理页手动编辑。

</details>


## 功能特性

| 功能 | 你可以用它做什么 |
| --- | --- |
| 会话搜索与绑定 | 按标题、项目目录或会话 ID 查找 Codex 或 Claude Code 会话，与钉钉或飞书机器人一对一绑定 |
| 多机器人管理 | 扫码、网页授权或手动填写凭据，分别查看连接状态、编辑机器人和解除绑定 |
| 桌面共享 | 将任务加入 Desktop 原会话队列，按每条消息的关联 ID 查回该轮最终答复 |
| 钉钉和飞书单聊与群聊 | 接收文本，回复原聊天，长答复自动分段发送 |
| 只读对话记录 | 查看当前绑定最近 90 天的来信和平台 API 已确认提交的回复分段。微信另显示待补发或结果未知的分段。 |
| 本机管理 | 从托盘、浏览器或命令行管理桥接，管理页仅监听本机地址 |

目前支持**钉钉和飞书文本、Codex 和 Claude Code**。机器人凭据在本机加密保存，收发文本会经过对应聊天平台，并以明文存入本机数据库。

<details>
<summary>查看一条消息从钉钉到 Codex 再回到原聊天的流程</summary>

```mermaid
sequenceDiagram
    participant D as 钉钉单聊或群聊
    participant B as 本机 SessionToBot
    participant C as ChatGPT Desktop
    D->>B: 发文本给机器人
    B->>C: 将任务加入绑定的原会话队列
    C->>C: 沿用会话上下文和当前权限执行
    B->>C: 查询这条消息对应的轮次
    C-->>B: 返回该轮最终答复
    B-->>D: 回复原聊天，长文本分段发送
```

</details>

## 贡献、开发与来源

欢迎在 [Issues](https://github.com/baiyea/session-to-bot/issues) 反馈问题或使用场景，也欢迎提交 Pull Request 改进代码和文档。反馈时请附上系统、SessionToBot 和 Desktop 版本、复现步骤及脱敏后的错误信息。请勿上传应用密钥、授权二维码或私人对话。

SessionToBot 是非官方开源项目。[钉钉适配器](src/channels/dingtalk/) 通过 Stream 接收消息，通过机器人 HTTP API 回复。[Codex 适配器](src/agents/codex/) 调用 Desktop 自带的 Codex App Server，将任务提交给原会话。项目依赖和版本见 [package.json](package.json) 与 [pnpm-lock.yaml](pnpm-lock.yaml)。

### 从源码运行与打包

使用 [.node-version](.node-version) 指定的 Node.js 和 pnpm 10.31.0。在仓库根目录运行以下命令启动托盘。

```sh
pnpm install --frozen-lockfile
pnpm run build:node
pnpm run build:web
pnpm run tray
```

打包命令会自动构建 Node 和 Web，安装包及对应的 `.sha256` 校验文件写入 `release/`。

| 命令 | 构建机 | 产物 |
| --- | --- | --- |
| `pnpm run dist:mac` | macOS | 本机架构的 DMG |
| `pnpm run dist:win` | macOS 或 Windows x64 | Windows x64 ZIP |
| `pnpm run dist:win:setup` | macOS 或 Windows x64，需 NSIS 3 | Windows x64 安装向导和便携 ZIP |

制作安装版需安装 [NSIS](https://nsis.sourceforge.io/Download)。macOS 可运行 `brew install nsis`。若未找到编译器，将环境变量 `MAKENSIS` 设为编译器的完整路径。Windows 上可运行 `pwsh -File scripts/verification/windows-setup.ps1` 验证安装、覆盖安装和卸载。测试使用临时目录和当前用户的快捷方式及卸载登记，发现同名入口会停止。

跨构建验证时，先把旧安装包另存到其他目录。v0.1.3 及更早版本把对应的 `.sha256` 放在同一目录。从 v0.1.4 起，把 `update-v1.json` 放在旧安装包旁，并将发布公钥配置到 `STB_RELEASE_PUBLIC_KEYS`，格式见[发版流程](docs/github-pr.md#5-按版本发布)。构建新版后，在没有安装 SessionToBot 的 Windows 测试账户下运行 `pwsh -File scripts/verification/windows-setup.ps1 -PreviousSetup "旧安装包的完整路径"`。脚本要求两个包的 Next.js 构建 ID 不同，并验证旧资源清理、用户文件保留和原目录重装。见[实测记录](docs/verification/2026-12-05-windows-upgrade.md)。

<details>
<summary>命令行管理与隔离测试</summary>

Windows 在安装或解压后的程序目录运行 `.\session-to-bot.cmd`。macOS 的入口是 `/Applications/SessionToBot.app/Contents/Resources/app/bin/session-to-bot`。源码构建后使用 `node dist/cli/main.js`。

在入口后加以下命令。机器人 ID 取自 `status --json` 输出的 `robots[].id`，会话 ID 取自管理页「会话详情」。

| 命令 | 用途 |
| --- | --- |
| `status --json` | 查看后台 PID、桥接状态、机器人和最近一次投递 |
| `start` / `stop` | 启动或停止桥接 |
| `bind --robot <id> --session <id>` | 绑定机器人和会话 |
| `execution-mode --robot <id>` | 查询已绑定会话的桌面共享状态 |
| `unbind --robot <id>` | 解除绑定 |

安装版与源码版默认共用本机后台和数据。测试另一份构建时，先将 `SESSION_TO_BOT_HOME` 设为独立目录，再用 `status --json` 的 PID 核对后台进程。

</details>

### 开发与验证

- [开发者指南](AGENTS.md) 介绍模块、Desktop 进程身份校验和消息处理流程。
- [跨平台检查](.github/workflows/check.yml) 在 Windows 和 macOS 上执行 lint、类型检查、Vitest 和两项构建。符号链接权限等要求见[跨平台路径验证](docs/verification/paths.md)。
- `pnpm run test:e2e` 使用隔离实例，另需 Python 3、Playwright 和 Chromium。真实钉钉单聊使用 `pnpm run test:e2e:live`，默认只检查环境。发送条件和恢复步骤见 [E2E 测试](docs/verification/e2e.md)。

## License

本项目遵循 [MIT License](LICENSE)。Copyright © 2026 德高。分发时请保留版权与许可声明。桌面包内附 Node.js 的许可文件 `LICENSE-Node`。
