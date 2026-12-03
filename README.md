# Session to Bot

**在钉钉里继续电脑上的 Codex 会话。**

离开电脑时，可以从钉钉发一条消息，请 Codex 继续刚才的工作。Session to Bot 会找到你绑定的原会话，把消息交给电脑上的 Codex，再把最终答复发回原来的单聊或群聊。

例如，你在电脑上已经让 Codex 分析了几种方案。出门后，可以在钉钉里接着问「刚才那几个方案，哪个改动最小？」Codex 会在同一个会话里回答。

## 为什么用它

- **沿用已有上下文。** 直接绑定已保存的 Codex 会话，省去重新说明项目背景和前面的讨论。
- **从常用聊天入口继续工作。** 手机和电脑都可以用钉钉发消息。群聊中通过 @机器人发起。可以在钉钉侧管理机器人的可用范围。
- **随用随管。** 桥接在电脑上通过托盘常驻。设置页按需用默认浏览器打开，关掉浏览器后仍能收发消息。
- **本机管理。** 设置页只供这台电脑访问，机器人凭据加密存入本机 SQLite。发给机器人和机器人回复的文本会经过钉钉。

## 安装前准备

- **安装包。** macOS Apple Silicon 使用 `session-to-bot-0.1.2-darwin-arm64.dmg`，复制其中的 `SessionToBot.app` 到「应用程序」。Windows x64 使用 `session-to-bot-0.1.2-win32-x64.zip`，解压后启动 `Session to Bot.exe`。Windows 便携包实机验收待完成。
- **一个 Codex 会话。** 在运行 Session to Bot 的电脑上安装并登录 Codex，先完成一轮对话。电脑需要开机联网，目标会话需要能被续接。
- **一个钉钉机器人。** 可在管理页扫码创建或关联钉钉机器人，也可使用已启用 Stream 并开通发送消息权限的企业应用机器人。要在群里用时，先把机器人加入目标群。

## 升级与备份

从 0.1.2 起，App Key 和 App Secret 用 AES-256-GCM 加密，按机器人 ID 存入 `bridge.sqlite` 的 `robot_credentials` 表。解密需要同一目录里的 `credentials.key`。默认目录是 Mac 的 `~/.session-to-bot` 或 Windows 的 `%LOCALAPPDATA%\SessionToBot`。退出应用后分别安全备份数据库和密钥。丢失密钥将无法解密，能读取两个文件的人也能解密。

旧版用户升级前先完成待处理的扫码。新版不会自动读取系统凭据。可在管理页编辑原机器人，填回同一应用的凭据并测试保存，原绑定保持不变。

已有源码的 0.1.1 用户也可在替换旧应用前迁移。先运行 `pnpm run build:node`，用旧版 CLI 的 `status --json` 查看机器人 ID。用旧版主程序运行[迁移脚本](scripts/migrate-credentials.mjs)，每个机器人执行一次。Mac 命令如下，将 `ROBOT_ID` 替换为实际 ID。

```sh
/Applications/SessionToBot.app/Contents/MacOS/SessionToBot scripts/migrate-credentials.mjs ROBOT_ID
```

迁移可能需要一次系统授权。脚本核对应用身份和写入结果，跳过已有凭据，保留旧系统条目供回退。迁移期间请勿编辑机器人。新安装包不包含该脚本或系统凭据库依赖。

## 第一次绑定

1. 启动 Session to Bot。在 macOS 菜单栏或 Windows 系统托盘点「打开管理后台」。
2. 点左栏「Codex」，在中栏选中原会话。右栏可点「钉钉扫码创建」并扫码确认，或点「绑定已有机器人」，选择空闲机器人并确认。尚未录入的机器人可在弹窗内添加，测试连接并保存后，再确认绑定。
3. 点右上角桥接状态，选择「启动桥接」。显示「已连接」后，在钉钉单聊里发文本任务，或在可用群里 @机器人。钉钉送达的文本进入原 Codex 会话，最终答复发回原聊天。

## 日常操作

### 使用项目会话

在机器人绑定详情点「查看会话」，将鼠标移到「详情」，选择「启用项目会话」。Session to Bot 会以原会话历史创建一个由本机项目后台执行的分支。钉钉机器人使用该分支，管理页展示只读对话，Codex Desktop 可以继续使用原会话。

### 与 Codex Desktop 共用原会话

在已绑定会话的详情中选择「启用桌面共享」。确认机器人可用范围内的成员可以共享原桌面会话和此前的钉钉消息后，保持原会话在 Codex Desktop 中打开。钉钉回复仍发回原单聊或原群聊。关闭共享可恢复原来由桥接续接的方式。

**Windows 11** 使用原会话的 Desktop 权限，包括完全访问。能通过钉钉向机器人送达有效文本的成员都能发起任务，共享原会话上下文。应用不限制发送人、不添加逐条审批，也不会修改 Codex 权限。请在钉钉管理机器人可用范围。

桌面共享通过 Windows Restart Manager 查询会话写锁，从同一用户的官方 Desktop 包进程获取内置 Codex 的实际路径。每次操作重新定位，入队前复核进程身份。无需配置安装目录，桌面共享不使用 `PATH` 或 `SESSION_TO_BOT_CODEX` 指定的程序。更新后请在 Desktop 打开原会话。没有持锁者、无法识别唯一 Desktop 后台或队列协议不可用时，不自动切换执行模式。当前支持包系列 `OpenAI.Codex_2p2nqsd0c76g0`，需要系统自带的 Windows PowerShell 和 CIM。

**macOS** 共享执行目前只接受实测的 Codex Desktop `26.1111.71025`。管理员需先部署项目专用的受管只读策略，并完全重启 Codex Desktop。源码构建后可用下列命令打印策略模板。请将工作目录替换为绑定会话的真实路径，由管理员审核并部署到 `/etc/codex/requirements.toml`。模板以该工作目录为唯一允许读取的项目，会约束同机加载此策略的 Codex 会话。

```sh
node --input-type=module -e "import { desktopQueuePolicy } from './dist/agents/codex/desktop-readiness.js'; console.log(desktopQueuePolicy('/absolute/project/path'))"
```

受管策略应由管理员持有，普通用户不可写。每次重启桌面后，在原会话完成一轮简短的桌面对话，桥接才能核对新后台的权限。只有确认共享队列已排空后才可移除策略。桥接报告结果未知时，先查看桌面原会话，避免重复执行。 [Codex CLI 队列文档](https://learn.chatgpt.com/docs/cli/reference#codex-queue)

| 你想做什么 | 怎么操作 |
| --- | --- |
| 暂停钉钉收发 | 在托盘或管理页点「停止桥接」。配置和绑定会保留。 |
| 恢复收发 | 点「启动桥接」。 |
| 绑定机器人 | 从 Codex 中栏选中未绑定会话，在右栏完成绑定。已有绑定须先解除。命令行也可用 `bind --robot <id> --session <id>`。 |
| 让机器人停止触发 Codex | 在「机器人」中选中机器人，点「解除绑定」并确认。 |
| 结束本机服务 | 在托盘点「退出」，托盘、桥接后台和管理页服务都会关闭。 |

首版支持钉钉与 Codex 的文本收发。收到本机审批提示时，到电脑上的 Codex 处理。使用桥接续接时，若 Codex Desktop 持有会话写锁，等桌面端释放后再发一条消息。

需要脚本控制或从源码构建时，参见 [开发者指南](AGENTS.md)。

[跨平台检查](.github/workflows/check.yml) 在每个 PR 的 Windows 和 macOS runner 上执行 lint、类型检查、Vitest 和两项构建，也可手动触发。路径类型、目录边界和本机符号链接权限的测试规则见 [跨平台路径验证](docs/verification/paths.md)。

源码回归运行 `pnpm run test:e2e`。真实钉钉单聊另有独立入口，默认只检查环境。测试范围、发送条件和失败后的恢复步骤见 [E2E 测试](docs/verification/e2e.md)。

本地或 CI 打包前，使用 [.node-version](.node-version) 指定的 Node.js 和 pnpm 10.31.0 运行 `pnpm install --frozen-lockfile`。之后选择一条命令，安装包和 SHA-256 校验文件会写入 `release/`。

| 命令 | 构建机 | 产物 |
|---|---|---|
| `pnpm run dist:mac` | macOS | 本机架构的 DMG |
| `pnpm run dist:win` | macOS 或 Windows x64 | Windows x64 ZIP |

在 GitHub Actions 手动运行 [Package desktop apps](.github/workflows/dist.yml)，可在同一台 Mac 上生成两个平台的安装包。工作流检查测试、类型和产物完整性后上传到本次运行的 Artifacts，不发布 Release。
