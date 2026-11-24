# Session to Bot

通过原生托盘和本机管理页，将钉钉单聊或群聊绑定到已有的 Codex 会话。从钉钉发送文本，桥接服务续接绑定的会话，再把最终答复发回原聊天。

## 使用

1. 在电脑上安装并登录 Codex。先完成一轮对话，让目标会话处于空闲状态。
2. 在钉钉开放平台创建企业应用机器人，启用 Stream 模式和机器人消息发送权限。将机器人加入目标聊天。
3. 打开 Session to Bot，点托盘「打开管理后台」。输入应用凭证，测试连接，保存机器人并启动桥接。
4. 在目标单聊发一条消息，或在群里 @机器人。管理页会列出已发现的聊天。选择聊天和 Codex 会话，群聊还需选择允许发起任务的成员。
5. 从同一聊天再次发消息，查看钉钉回复和管理页的最近处理状态。关闭浏览器，桥接仍会运行。

托盘「停止桥接」保留配置与管理入口。「退出」会关闭 Session to Bot 的后台和管理服务。Agent 需要本机审批时，该轮会结束并提示在电脑上处理。

Codex Desktop 有时会为已空闲的会话保留写锁。若机器人提示目标会话无法续接，请在桌面端释放该会话后再发一条消息。

## CLI

运行安装包内自带的 CLI。macOS 放在应用包的 `Contents/Resources/app/bin/session-to-bot`，Windows 使用解压目录的 `session-to-bot.cmd`。

```text
session-to-bot start
session-to-bot stop
session-to-bot status --json
session-to-bot bind --robot <id> --chat <id> --session <id> --allow-sender <id>
session-to-bot unbind --robot <id> --chat <id>
```

启动后台时会从本机查找 Codex。通过环境变量 `SESSION_TO_BOT_CODEX` 可以为启动进程指定可执行文件的绝对路径。

## 开发与打包

使用 `.node-version` 中的 Node.js 24 版本及 npm 11.21.3。

```sh
npm ci
npm test
npm run typecheck
npm run build:node
npm run build:web
npm run tray
```

在目标平台执行 `npm run package`。也可以在 macOS 执行 `npm run package -- --win-x64`，交叉生成 Windows x64 便携包。产物和 SHA-256 写入 `release/`。

- macOS 生成 DMG。开发构建使用临时签名，公开发行需提供正式签名和公证。
- Windows 生成便携 ZIP。解压后双击 `Session to Bot.exe` 启动托盘。开发构建的启动器未签名。
- 包内带 Node.js 与对应平台的原生托盘、凭据组件。页面由系统默认浏览器打开。

[设计](docs/superpowers/specs/2026-11-23-session-to-bot-design.md) · [实施计划](docs/superpowers/plans/2026-11-23-session-to-bot-mvp.md) · [验收记录](docs/verification/mvp.md)
