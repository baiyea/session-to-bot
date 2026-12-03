# macOS 安装版真实单聊验收

2026-12-03，上海时间。用 [单份 Node.js 的 ARM64 安装包](2026-12-03-package-size.md) 替换本机旧版。旧应用原样备份到 `release/archive/installed-before-single-node-2026-12-03/SessionToBot.app.backup`。未重启 Codex Desktop。

## 运行来源

新旧应用版本号均为 0.1.0。已核对 DMG 的 SHA-256，并逐文件比较只读挂载的应用与 `/Applications/SessionToBot.app`。两者一致，安装版通过本地签名检查。

| 文件 | SHA-256 |
|---|---|
| 新 DMG | `637c4f211d84cdd637bccebe30972a4d5b0bb9ec9ee987639b683740eb4434e6` |
| 已安装的主程序 | `0c3126670f87010ea2b66902b4aeee4f5b78d0c01168a54107b6ab36555a366f` |
| 旧主程序 | `a12c5c24c6e7efdc6e3d734e4fcda86522403e535720780b4bb376c94cb70083` |

原源码后台 PID 57593 退出后，启动安装版托盘和桥接。通过进程映射确认托盘 PID 19873、桥接 PID 19887、管理页 PID 20648 均使用 `/Applications/SessionToBot.app/Contents/MacOS/SessionToBot`。桥接加载包内的 `Contents/Resources/app/dist/core/main.js`。Codex Desktop 主进程 PID 25961 和启动时间均未变。

## 真实投递

运行编号 `1c4fd437-c122-4e06-858a-8125b1dbb16f`。当前账号向钉钉机器人 `sessiontobot` 发了两条单聊，未重发。

| 模式 | 投递 | 钉钉发送 → 收到 | 本机入站至回包 | Codex 完成轮次 |
|---|---:|---|---:|---|
| 项目 | 28 | 20:14:14 → 20:14:24 | 9.601 秒 | `01a23bd3-ae69-76a1-a816-95e81170ec46` |
| 原会话 | 29 | 20:14:45 → 20:14:52 | 6.493 秒 | `01a23bd4-190a-7273-95d2-a373bbc0065f` |

项目线程为 `01a23629-a3bd-7c12-9698-28ceb319af61`。另从 Codex 独立读回[原会话](codex://threads/01a20b77-a0a2-78e1-bda3-bd237de4a48d)的完成轮次。两个线程各收到自己的请求。钉钉原单聊中各有一条精确回显，消息 ID 与 Stream 入站一致。新版管理页显示两组问答和已启用的项目模式。

原绑定及两个线程 ID 未变。执行版本依次为项目 3、直接续接 4、项目 5。最终桥接运行中，机器人已连接，队列空闲。测试消息与轮次保留在历史中。
