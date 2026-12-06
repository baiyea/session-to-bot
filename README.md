# Session to Bot

**在钉钉里继续电脑上的 Codex 或 Claude Code 会话。**

离开电脑时，可以从钉钉发一条消息，请 Codex 继续刚才的工作。Session to Bot 会找到你绑定的原会话，把消息交给电脑上的 Codex，再把最终答复发回原来的单聊或群聊。

例如，你在电脑上已经让 Codex 分析了几种方案。出门后，可以在钉钉里接着问「刚才那几个方案，哪个改动最小？」Codex 会在同一个会话里回答。

## 为什么用它

- **沿用已有上下文。** 直接绑定已保存的 Codex 会话，省去重新说明项目背景和前面的讨论。
- **从常用聊天入口继续工作。** 手机和电脑都可以用钉钉发消息。群聊中通过 @机器人发起。可以在钉钉侧管理机器人的可用范围。
- **随用随管。** 桥接在电脑上通过托盘常驻。设置页按需用默认浏览器打开，关掉浏览器后仍能收发消息。
- **本机管理。** 设置页只供这台电脑访问，机器人凭据加密存入本机 SQLite。发给机器人和机器人回复的文本会经过钉钉。

## 接入 Claude Code

1. 安装并登录本机 Claude Code CLI。当前验证版本为 2.1.337，需要支持 `claude agents --json`。在原项目内先完成一轮会话，再退出占用该会话的终端。
2. 打开管理页，选择「Claude」，按目录或 UUID 搜索。核对会话详情后选择「创建机器人」并授权新应用，也可绑定已接入的空闲机器人。CLI 使用 `bind --agent claude --robot <机器人ID> --session <会话UUID>`。
3. 在新机器人私聊发送一条普通文本。检查钉钉回复，再在原项目运行 `claude --resume <会话UUID>` 查看记录。手动查看后退出该终端。

机器人可读取共享会话上下文。CLI 使用 `dontAsk`，仅允许本机规则已授权的操作，需要额外权限时请在本机处理。占用检查无法锁住外部终端，请勿同时操作。若显示结果未知，请先核对原会话，避免重复执行。

## Codex 安装前准备

- **安装包。** macOS Apple Silicon 使用 `session-to-bot-0.1.2-darwin-arm64.dmg`，复制其中的 `SessionToBot.app` 到「应用程序」。Windows x64 使用 `session-to-bot-0.1.2-win32-x64.zip`，解压后启动 `Session to Bot.exe`。
- **一个 Codex 会话。** 在运行 Session to Bot 的电脑上启动并登录 ChatGPT Desktop，打开目标 Codex 会话，先完成一轮对话。保持电脑开机联网。
- **一个钉钉机器人。** 可在管理页扫码创建或关联钉钉机器人，也可使用已启用 Stream 并开通发送消息权限的企业应用机器人。要在群里用时，先把机器人加入目标群。

## 升级与备份

从 0.1.2 起，App Key 和 App Secret 用 AES-256-GCM 加密，按机器人 ID 存入 `bridge.sqlite` 的 `robot_credentials` 表。解密需要同一目录里的 `credentials.key`。默认目录是 Mac 的 `~/.session-to-bot` 或 Windows 的 `%LOCALAPPDATA%\SessionToBot`。退出应用后分别安全备份数据库和密钥。丢失密钥将无法解密，能读取两个文件的人也能解密。

旧版用户升级前先完成待处理的扫码。新版不会自动读取系统凭据。可在管理页编辑原机器人，填回同一应用的凭据并测试保存，原绑定保持不变。

已有源码的 0.1.1 用户也可在替换旧应用前迁移。先运行 `pnpm run build:node`，用旧版 CLI 的 `status --json` 查看机器人 ID。用旧版主程序运行[迁移脚本](scripts/migrate-credentials.mjs)，每个机器人执行一次。Mac 命令如下，将 `ROBOT_ID` 替换为实际 ID。

```sh
/Applications/SessionToBot.app/Contents/MacOS/SessionToBot scripts/migrate-credentials.mjs ROBOT_ID
```

迁移可能需要一次系统授权。脚本核对应用身份和写入结果，跳过已有凭据，保留旧系统条目供回退。迁移期间请勿编辑机器人。新安装包不包含该脚本或系统凭据库依赖。

## 第一次绑定 Codex

1. 启动 Session to Bot。在 macOS 菜单栏或 Windows 系统托盘点「打开管理后台」。
2. 点左栏「Codex」，在中栏选中原会话。点「绑定机器人」选择空闲机器人，或点「创建机器人」扫码、打开钉钉授权页，或展开「手动填写 App Key」并测试连接。从会话创建会自动绑定，从机器人列表的「＋」创建只保存机器人。
3. 点右上角桥接状态，选择「启动桥接」。显示「钉钉已连接」后，在钉钉单聊里发文本任务，或在可用群里 @机器人。钉钉送达的文本进入原 Codex 会话，最终答复发回原聊天。

### 扫码机器人的名称

后台会通过本机的钉钉命令行工具 [DWS](https://open.dingtalk.com/dingtalk-dev/wiki) 按 App Key 查询机器人名称。此功能可选。后台进程的 `PATH` 需要能找到 `dws`，当前登录账号需要有权读取该应用及机器人配置。多组织用户可以在启动后台前把 `SESSION_TO_BOT_DWS_PROFILE` 设置为 `dws profile list` 中对应组织的 `profile`。查询不向 DWS 传递 App Secret。

查不到时显示「钉钉机器人（名称待确认）」，可按 AppID 区分，收发不受影响。确认账号和权限后，在空闲时停止再启动桥接即可重试。若更改了环境变量，请先退出托盘和后台再启动。已补齐的名称和自定义名称保留，钉钉侧后续改名可在管理页手动编辑。

## 日常操作

### 与 ChatGPT Desktop 共用原会话

Windows 和 macOS 都只使用桌面共享。打开原会话后绑定机器人，启动桥接即可。会话详情显示共享状态。钉钉消息进入原会话队列，Desktop 执行后，桥接按消息关联 ID 查回该轮最终回复，发回原单聊或群聊。

**机器人可用范围由钉钉管理。** 能向机器人送达有效文本的人都能共享原会话历史并发起任务。任务按 Desktop 当前权限执行，包括完全访问。应用不添加发送人限制、逐条审批或权限配置。

桥接从运行中的 Desktop 查找内置 Codex。每次投递按原会话的写锁定位唯一后台，入队前复核进程身份。Windows 使用系统自带的 Windows PowerShell、CIM 和 Restart Manager，支持官方包系列 `OpenAI.Codex_2p2nqsd0c76g0`。macOS 核对进程所属应用和 OpenAI 签名。无需设置 Codex 路径，更新后请重新打开原会话。若当前客户端不支持队列或进程无法识别，桥接会提示暂不可用。

| 你想做什么 | 怎么操作 |
| --- | --- |
| 暂停钉钉收发 | 在托盘或管理页点「停止桥接」。配置和绑定会保留。 |
| 恢复收发 | 点「启动桥接」。 |
| 绑定机器人 | 从 Codex 中栏选中未绑定会话，在右栏完成绑定。已有绑定须先解除。命令行也可用 `bind --robot <id> --session <id>`。 |
| 让机器人停止触发 Codex | 在「机器人」中选中机器人，点「解除绑定」并确认。 |
| 结束本机服务 | 在托盘点「退出」，托盘、桥接后台和管理页服务都会关闭。 |

首版支持钉钉与 Codex 的文本收发。收到本机审批提示时，到电脑上的 Codex 处理。若提示结果未知，先查看 Desktop 原会话，避免重复执行。

需要脚本控制或从源码构建时，参见 [开发者指南](AGENTS.md)。

[跨平台检查](.github/workflows/check.yml) 在每个 PR 的 Windows 和 macOS runner 上执行 lint、类型检查、Vitest 和两项构建，也可手动触发。路径类型、目录边界和本机符号链接权限的测试规则见 [跨平台路径验证](docs/verification/paths.md)。

源码回归运行 `pnpm run test:e2e`。真实钉钉单聊另有独立入口，默认只检查环境。测试范围、发送条件和失败后的恢复步骤见 [E2E 测试](docs/verification/e2e.md)。

本地或 CI 打包前，使用 [.node-version](.node-version) 指定的 Node.js 和 pnpm 10.31.0 运行 `pnpm install --frozen-lockfile`。之后选择一条命令，安装包和 SHA-256 校验文件会写入 `release/`。

| 命令 | 构建机 | 产物 |
|---|---|---|
| `pnpm run dist:mac` | macOS | 本机架构的 DMG |
| `pnpm run dist:win` | macOS 或 Windows x64 | Windows x64 ZIP |

在 GitHub Actions 手动运行 [Package desktop apps](.github/workflows/dist.yml)，可在同一台 Mac 上生成两个平台的安装包。工作流检查测试、类型和产物完整性后上传到本次运行的 Artifacts，不发布 Release。
