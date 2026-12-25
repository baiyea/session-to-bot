<h1 align="center">
  <img src="docs/images/sessiontobot-logo.svg" width="48" height="48" align="absmiddle" alt="">
  SessionToBot
</h1>

<p align="center"><strong>在钉钉或飞书里继续电脑上的 Codex 或 Claude Code 会话，直接收到回复。</strong></p>

<p align="center">
  <strong>简体中文</strong> · <a href="README.en.md" lang="en">English</a>
</p>

<p align="center">
  <a href="#为什么选择-sessiontobot">为什么选择</a> ·
  <a href="#界面预览">界面预览</a> ·
  <a href="#下载安装">下载安装</a> ·
  <a href="#快速开始">快速开始</a> ·
  <a href="#功能特性">功能特性</a> ·
  <a href="#贡献开发与来源">贡献、开发与来源</a> ·
  <a href="#license">License</a>
</p>

## 为什么选择 SessionToBot？

你在电脑上和 Codex 讨论了两种上线方案。出门后，打开钉钉问「发布助手」一句 **「刚才那两个方案，哪个更方便回滚？」** 它就能接着原来的讨论回答。回到电脑前，你还可以在同一条 Codex 会话里继续。

- **保留原来的工作现场。** 机器人绑定的是你选定的那条会话。之前讨论过的取舍、项目目录和执行权限都能沿用，手机上不用重新贴代码和聊天记录。
- **把不同任务交给不同机器人。** 让钉钉「发布助手」接着 Codex 的发布评审，让飞书「文档助手」接着 Claude Code 的文案校对。每个机器人只对应一个会话。
- **一台电脑就能运行。** 托盘负责启停，用系统浏览器管理。钉钉和飞书通过长连接收消息，无需租服务器、申请域名或开放公网端口。

## 界面预览

第一张展示飞书扫码接入，后三张以钉钉「发布助手」为例。截图使用模拟数据，二维码仅供演示。点击图片可放大。

|                                            ① 扫码添加飞书机器人                                             |                                            ② 选择 Agent，核对项目和原会话                                             |
| :---------------------------------------------------------------------------------------------------------: | :-------------------------------------------------------------------------------------------------------------------: |
| [![飞书机器人授权二维码，提示在手机上确认授权](docs/images/create-robot.png)](docs/images/create-robot.png) |     [![在 Codex 会话列表中选中「发布方案评审」](docs/images/select-session.png)](docs/images/select-session.png)      |
|                                            **③ 启动前测试连接**                                             |                                            **④ 启动桥接后查看提问和回复**                                             |
|  [![连接测试通过，桥接仍处于停止状态](docs/images/check-connection.png)](docs/images/check-connection.png)  | [![发布助手已连接，聊天记录显示回滚方案的提问和答复](docs/images/robot-messages.png)](docs/images/robot-messages.png) |

## 下载安装

**[下载最新正式版](https://github.com/baiyea/session-to-bot/releases/latest)** · [全部版本与校验文件](https://github.com/baiyea/session-to-bot/releases)

在发布页的 **Assets** 中按文件名末尾选择。可用同名 `.sha256` 文件核对下载包。

| 操作系统             | 选择的文件            | 安装与启动                                                       |
| -------------------- | --------------------- | ---------------------------------------------------------------- |
| macOS · Apple 芯片   | `darwin-arm64.dmg`    | 打开 DMG，将 `SessionToBot.app` 拖到「应用程序」，再从那里启动。 |
| Windows x64 · 安装版 | `win32-x64-Setup.exe` | 运行安装向导，从开始菜单启动 SessionToBot。                      |
| Windows x64 · 便携版 | `win32-x64.zip`       | 完整解压到可写目录，双击 `SessionToBot.exe`。                    |

**客户端和服务端一起安装。** 托盘程序自带本机桥接服务，管理页仅监听 `127.0.0.1`。使用时让这台电脑保持联网、唤醒并运行 SessionToBot。你还需要在电脑上准备好以下任意一种 Agent。

- **Codex** — 可以先绑定状态未知的会话。收发前请在官方 Desktop 中打开并保留原会话，避免其他进程占用。
- **Claude Code** — 安装并登录 Claude Code CLI，保留原项目目录，确保目标会话空闲。

> 本页介绍 0.2.0 起的管理界面和 `stb` 命令。使用 v0.1.3 请看[对应版本说明](https://github.com/baiyea/session-to-bot/blob/v0.1.3/README.md)。首次切换到新版请退出旧版，手动安装并使用空数据目录。新版不会导入旧配置、凭据或历史。请勿让两个实例同时连接同一机器人。

## 快速开始

1. **打开管理页。** 在 Mac 上双击 SessionToBot，应用启动时会自动启动桥接并用默认浏览器打开管理后台。应用运行时再次双击只打开管理后台，手动停止的桥接会保持停止。也可在菜单栏或 Windows 系统托盘中选择「打开管理后台」。
2. **添加一个机器人。** [钉钉](src/channels/dingtalk/AGENTS.md)先启用机器人、Stream 和发送权限并发布，再填写 App Key 和 App Secret。新增[飞书](src/channels/feishu/AGENTS.md)应用可扫码或打开授权页，启用机器人并通过长连接订阅 `im.message.receive_v1`，按组织要求发布。已有飞书应用暂时无法编辑或重新授权。
3. **绑定原会话。** 从左栏打开 Codex 或 Claude，选中原会话，点击「绑定已有机器人」。核对会话 ID、项目目录和共享权限，选择空闲机器人并点击「确认绑定」。
4. **发第一条消息。** 如果桥接已停止，在右上角桥接状态菜单中点击「启动桥接」。等机器人显示「已连接」后，单聊发送「只回复 OK」。钉钉和飞书也可将机器人加入群后 @它发同样的内容。在原聊天里收到 `OK` 即可。

> **绑定前请确认谁能使用机器人。** 钉钉和飞书的单聊与群聊共用原会话上下文和本机执行权限，群回复对群成员可见。微信仅允许扫码本人通过文字单聊使用原会话及其本机执行权限。

## 功能特性

| 功能         | 对你有什么用                                                                                                                        |
| ------------ | ----------------------------------------------------------------------------------------------------------------------------------- |
| 原会话续接   | 按标题、目录或 ID 查找会话。Codex 核对 Desktop 持有的会话及本轮结果，Claude Code 在原目录续接。                                     |
| 一对一绑定   | 一个机器人只绑定一个会话，同一会话也只绑定一个机器人。换绑前先解绑，旧任务的结果不会发给新绑定。                                    |
| 原路回复     | 钉钉回复发起人或原群。飞书回复原消息，保留话题。                                                                                    |
| 独立启停     | 打开管理页、查看会话或测试连接都不会启动桥接。只有已绑定的机器人才收件。「停止桥接」断开机器人，「退出」同时关闭本机后台。          |
| 本机聊天记录 | 最近消息和只读对话仅显示当前绑定的收发记录。解绑后仍可在机器人「更多操作」中查看「机器人历史」。                                                                    |
| 可选微信     | 在后台启动前设置 `SESSION_TO_BOT_WEIXIN=1`，用本人微信扫码。仅支持本人文字单聊，详见[微信接入限制](src/channels/weixin/AGENTS.md)。 |
| 脚本与更新   | 用 `stb` 查询 JSON 状态、管理绑定和控制启停。托盘可检查新版并校验完整安装包。                                                       |

<details>
<summary>本机数据、权限与收发故障</summary>

- 默认目录为 `~/.session-to-bot/`，可用 `SESSION_TO_BOT_HOME` 指定专用目录。`.session-to-bot.config.json` **明文保存机器人凭据**。仅允许当前用户访问，避免共享或同步该目录。
- 历史写在 `channels/<平台>/<机器人摘要>/<聊天摘要>.jsonl`，不会自动过期。写入失败不影响桥接。平台确认提交后，请在原聊天核对实际送达。
- 平台重复投递可能导致任务重复执行，并发回复可能乱序。发送失败或结果未知时停止发送，不自动补发。退出后不恢复在途任务。
- 钉钉绑定 Codex 时，原聊天会收到桥接器的接收回执。Desktop 确认接收后满 10 秒仍未结束时，机器人会发送一次可用进度摘要或继续监测提示。确认失败或中断时直接通知。
- 连接失败时，核对机器人状态、凭据、平台权限和发布范围。桥接运行时，可在右上角菜单选择「重试所有失败的连接」，或执行 `stb start`。正在自动重连的连接会继续等待恢复。
- 会话列表读取失败时可点击「重试」。已有列表、搜索和选择会保留，并提示当前显示的是上次成功读取的会话。选中的机器人被其他窗口移除时，管理页保留搜索并提示重新选择。
- 若配置损坏导致后台无法启动，请先备份原文件，再检查格式和目录权限。

</details>

<details>
<summary>客户端更新与恢复</summary>

托盘启动时检查一次 GitHub Releases，之后每 6 小时检查一次。仅在版本索引请求失败时通过 `https://gh-proxy.com/` 再请求一次。检查或验签失败时只显示当前版本。

出现新版号后，等消息、授权及配置写入完成，再点「立即更新」。客户端复验已有完整包，或从 GitHub 下载并核对大小与 SHA-256。下载期间可继续收发。下载或校验失败不自动重试，旧版继续运行。

安装助手自动重启程序，保留配置和聊天历史。若安装中断，重新打开托盘或重新登录以恢复。更新或回滚后需重新点击「启动桥接」或执行 `stb start`。Windows 便携版用户请按提示核对旧目录中的个人文件。

</details>

<details>
<summary>终端操作与脚本示例</summary>

Windows 在安装目录运行 `.\stb.cmd`，macOS 使用应用包内的 `Contents/Resources/app/bin/stb`。源码构建后运行 `node dist/cli/main.js`。下面用 `stb` 代指对应入口。按需选用命令，将 `R1`、`S1` 换成实际机器人和会话 ID。

```sh
stb --version
stb status --json
stb channel list --json
stb agents list
stb agents session list --agent codex
stb agents session show --agent codex --session S1
stb channel robot add --platform dingtalk
stb channel robot list
stb channel robot show --robot R1
stb channel robot test --robot R1
stb channel bind --robot R1 --agent codex --session S1
stb channel binding list
stb start
stb channel message list --robot R1 --limit 50 --json
stb stop
stb channel unbind --robot R1
stb daemon shutdown
```

用 `stb channel robot add --platform dingtalk --config ./robot.json` 读取字段，示例为 `{"appKey":"example","appSecret":"example-only","name":"工作助手"}`。请保护配置文件，避免把密钥放入命令行或提交到仓库。更新凭据用 `stb channel robot update --robot R1 --platform dingtalk`，只接受原账户。删除用 `stb channel robot remove --robot R1`，同时解除绑定。翻页时将返回的 `nextCursor` 对象序列化为 JSON 传给 `--before`。

</details>

## 贡献、开发与来源

欢迎在 [Issues](https://github.com/baiyea/session-to-bot/issues) 分享使用场景或报告问题。请附上系统、应用与 Agent 版本、复现步骤和脱敏后的错误信息。不要上传密钥、授权二维码或私人对话。

SessionToBot 是非官方开源项目。[渠道适配器](src/channels/)负责平台接入和回复，[Agent 适配器](src/agents/)通过 Codex Desktop 自带的 App Server 或 Claude Code CLI 续接会话。依赖及版本见 [package.json](package.json) 和 [pnpm-lock.yaml](pnpm-lock.yaml)。

### 从源码运行与打包

使用 [.node-version](.node-version) 指定的 Node.js 24 和 pnpm 10.31.0。在仓库根目录运行以下命令。

```sh
pnpm install --frozen-lockfile
pnpm run build:node
pnpm run build:web
pnpm run tray
```

macOS 安装 Xcode 命令行工具后，用 `pnpm run dist:mac` 构建本机架构 DMG。Windows x64 用 `pnpm run dist:win:setup` 生成安装包和 ZIP，仅需 ZIP 用 `pnpm run dist:win`。产物和校验文件位于 `release/`。

### macOS 公证安装包

1. 在钥匙串中准备本团队的 [Developer ID Application 证书](https://developer.apple.com/help/account/certificates/create-developer-id-certificates)及配套私钥。运行 `security find-identity -v -p codesigning` 核对。若同一团队有多个有效证书，用 `APPLE_SIGNING_IDENTITY` 指定其中一个证书的 SHA-1 指纹。
2. 在仓库根目录的 `.env` 配置 `APPLE_ID`、`APPLE_TEAM_ID` 和 `APPLE_APP_SPECIFIC_PASSWORD`（Apple 账户的 App 专用密码）。也可通过环境变量提供，环境变量优先。不要提交凭据。
3. 运行 `pnpm run dist:mac:notarized`。命令签名应用及 DMG，提交到 Apple，等待批准并装订票据。通过票据、镜像和 Gatekeeper 检查后，最终 DMG 和 SHA-256 校验文件写入 `release-notarized/`。普通打包与 GitHub 发布流程保持独立。

若已取得提交编号后中断或等待超过 30 分钟，保留对应编号的子目录，在相同版本和架构下运行 `pnpm run dist:mac:notarized --resume <提交编号>`。这会继续等待和验证，不会重复上传。如被拒绝，使用 [Apple 公证日志](https://developer.apple.com/documentation/security/customizing-the-notarization-workflow)排查后重新打包。

提交 Pull Request 前请阅读[开发指南](AGENTS.md)和[协作流程](docs/github-pr.md)。验收范围见[首版记录](docs/verification/stb-first.md)和[更新验证](docs/verification/github-release-update.md)。

## License

本项目遵循 [MIT License](LICENSE)。Copyright © 2026 德高。分发时请保留版权与许可声明。桌面包内附 Node.js 许可文件 `LICENSE-Node`。
