<div align="center">

# <img src="docs/images/sessiontobot-logo.svg" width="40" height="40" align="absmiddle" alt=""> SessionToBot

### 在钉钉或飞书里继续电脑上的 Codex 或 Claude Code 会话

**把钉钉或飞书机器人绑定到已有会话。单聊发消息或在群里 @机器人，电脑上的 Agent 接着处理，答复回到原聊天。**

[![三组一对一绑定示例。钉钉「发布助手」连接 Codex「版本发布检查」，钉钉「代码助手」连接 Claude Code「代码审查」，飞书「文档助手」连接 Claude Code「文档校对」。](docs/images/sessiontobot-overview.png)](docs/images/sessiontobot-overview.png)

图中央的 SessionToBot 在本机把助手与 Agent 会话一对一绑定。每一行展示一组绑定，助手昵称和会话标题均为示例。

**钉钉、飞书均支持绑定 Codex 和 Claude Code 原会话。**

</div>

## 开始使用

这是 `stb` 的首版数据格式。请使用空数据目录。程序不会导入旧版配置、凭据或聊天记录。请避免两个实例同时连接同一机器人。

Windows 在安装目录执行 `.\stb.cmd`，macOS 在应用内执行 `Contents/Resources/app/bin/stb`。以下示例使用 `stb` 代指该入口。从源码运行时使用 `node dist/cli/main.js`。

1. 从托盘选择「打开管理后台」，或运行 `stb web open`。浏览器只连接本机。打开页面和查询会话均不会开启收件。
2. 添加机器人。[钉钉](src/channels/dingtalk/AGENTS.md)填写 App Key 和 App Secret，启用机器人、Stream 和发送权限。[飞书](src/channels/feishu/AGENTS.md)通过扫码授权并配置接收事件。可选的[微信](src/channels/weixin/AGENTS.md)需要在后台启动前设置 `SESSION_TO_BOT_WEIXIN=1`，仅支持扫码本人文字单聊。
3. 选择机器人，点击「绑定会话」，核对 Agent、原会话 ID、目录和权限。机器人和会话一对一绑定。绑定冲突会保留已添加的机器人。更换会话前先解绑。
4. 点击「启动桥接」。Codex 执行时需由官方 Desktop 打开并持有原会话。Claude Code 执行时需装好 CLI，原目录存在且会话空闲。平台可用范围内的成员共享原会话上下文和权限，群回复可被群成员看到。
5. 「停止桥接」仅断开机器人。退出托盘会同时关闭后台和管理服务。

## 客户端更新

首次使用新版架构时手动安装带更新器的版本（从 0.2.0 开始），使用空数据目录。托盘启动时检查一次 GitHub Releases，之后每 6 小时检查一次。只有版本索引请求失败时，才通过 `https://gh-proxy.com/` 再请求一次。检查失败或验签未通过时只显示当前版本。

发现可用新版后，当前版本右侧会显示新版号。点击下方的「立即更新」，客户端会复验已有完整包，或直接从 GitHub 下载一次，核对大小和 SHA-256 后自动重启安装。下载期间可继续收发。下载或校验失败不会自动重试，旧版继续运行。

若消息、授权或配置写入正在处理，等操作完成后再点击「立即更新」。安装助手替换程序，保留原配置和聊天历史。若安装中断，重新打开托盘或重新登录以恢复。更新成功或回滚后，点击「启动桥接」或执行 `stb start` 再收件。Windows 便携版更新后请按提示核对旧目录中的个人文件。

## 终端操作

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

将 R1、S1 换成实际 ID。用 `stb channel robot add --platform dingtalk --config ./robot.json` 读取字段，示例为 `{"appKey":"example","appSecret":"example-only","name":"工作助手"}`。请保护配置文件，避免把密钥放入命令行或提交到仓库。更新凭据用 `stb channel robot update --robot R1 --platform dingtalk`，只接受原账户。删除用 `stb channel robot remove --robot R1`，同时解除绑定。翻页时将返回的 nextCursor 对象序列化为 JSON 传给 `--before`。

## 本机数据与故障处理

- 默认根目录为 `~/.session-to-bot/`，可用 `SESSION_TO_BOT_HOME` 指定专用目录。配置文件 `.session-to-bot.config.json` **明文保存机器人凭据**。仅允许当前用户访问。不要在共享目录中运行。日志、备份和截图需要脱敏。
- 历史保存于 `channels/<平台>/<机器人摘要>/<聊天摘要>.jsonl`，记录入站文本及平台已确认提交的分段。解绑和换绑后仍能按机器人查询。历史不自动过期，写入失败不阻断桥接。
- 平台重复投递会重复执行，并发结果可能乱序。退出后不恢复在途任务。发送失败或结果未知时停止，后续新消息不会触发补发。请在原聊天核对实际送达。
- 连接失败时通过机器人列表检查状态，核对凭据和授权后重新执行 `stb start`。配置损坏会阻止后台启动，请先备份原文件，再检查格式和目录权限。

## 贡献、开发与来源

欢迎在 [Issues](https://github.com/baiyea/session-to-bot/issues) 反馈问题或使用场景，也欢迎提交 Pull Request 改进代码和文档。反馈时请附上系统、SessionToBot 和 Desktop 版本、复现步骤及脱敏后的错误信息。请勿上传应用密钥、授权二维码或私人对话。

SessionToBot 是非官方开源项目。[钉钉适配器](src/channels/dingtalk/) 通过 Stream 接收消息，通过机器人 HTTP API 回复。[Codex 适配器](src/agents/codex/) 调用 Desktop 自带的 Codex App Server，将任务提交给原会话。项目依赖和版本见 [package.json](package.json) 与 [pnpm-lock.yaml](pnpm-lock.yaml)。

### 从源码运行与打包

使用 [.node-version](.node-version) 指定的 Node.js 和 pnpm 10.31.0。

```sh
pnpm install --frozen-lockfile
pnpm run build:node
pnpm run build:web
pnpm run tray
```

Windows x64 用 `pnpm run dist:win:setup` 生成 ZIP 和 NSIS 安装包。仅需 ZIP 时使用 `pnpm run dist:win`。macOS 用 `pnpm run dist:mac` 生成本机架构 DMG。产物和校验文件保存在 release 目录。参阅[开发指南](AGENTS.md)和[首版验收](docs/verification/stb-first.md)。

## License

本项目遵循 [MIT License](LICENSE)。Copyright © 2026 德高。分发时请保留版权与许可声明。桌面包内附 Node.js 的许可文件 `LICENSE-Node`。
