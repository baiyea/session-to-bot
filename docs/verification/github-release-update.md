# stb 整包更新实机验收

2026-12-15 · macOS arm64 · Node.js 24.22.3 · pnpm 10.31.0

基线为 `75c5d56`，包含 `codex/stb-updater` 工作区的未提交改动。目标包 `session-to-bot-0.2.0-darwin-arm64.dmg` 为 46,802,224 字节，SHA-256 为 `9c6f8a50805b01bc764f232d798098a094289cd28d1c7d847253bad61370d4c5`。回执中的 `local-worktree` 仅标记本地构建。

## 验收结果

| 验证范围 | 实际结果 |
| --- | --- |
| 静态检查和构建 | 模块边界、类型检查、ESLint、actionlint、Node 与 Web 构建、DMG 打包通过。 |
| Vitest | 211 项通过，7 项跳过。覆盖签名和格式校验、缺少受信公钥、缓存复用、维护命令鉴权、处理中延期和候选后台只读检查。 |
| 桌面端 | 源码及 DMG 内应用端到端测试通过。覆盖 CLI、托盘、管理页双窗口、绑定冲突、分段与历史查询、扫码取消和 PIN 流程。 |
| 0.0.1 → 0.2.0 | 程序已替换时强制中断隔离安装助手。重启恢复到 0.0.1，验证程序签名结构及数据，用原缓存离线重试后升级成功。 |
| 0.0.2 → 0.2.0 | 下载校验后选择稍后安装，断开测试下载源，再使用已缓存的 DMG 安装成功。 |
| 数据及运行状态 | 核对配置、控制密钥、JSONL 文件的 SHA-256，回读测试绑定和消息，均与基线一致。新版本桥接保持停止，手动启动后核对版本和运行状态，再停止。确认移除恢复登录项及已用安装缓存。 |

## 复测范围

在使用 Node.js 24 且已安装依赖的独立工作区复测。以下命令按本地空公钥集生成回执，使用空的 `release/` 输出目录。正式候选包由[发版流程](../github-pr.md#5-按版本发布)生成回执。

```sh
STB_RELEASE_PUBLIC_KEYS='{}' pnpm run dist:mac
node --input-type=module -e "import {recordCandidate} from './scripts/verification/release.mjs'; await recordCandidate('release','macos','0.2.0',{sha:'local-worktree'},'{}')"
node scripts/verification/update-native.mjs
```

脚本以隔离的安装目录和 `SESSION_TO_BOT_HOME` 执行，测试用的两个起始版本从同一套代码重新构建，内置临时测试公钥。未验证历史公开版直接升级或旧 SQLite 数据迁移。

[测试入口](../../scripts/verification/update-handoff.mjs)调用包内托盘菜单回调，用本地签名索引和实际 DMG 替代网络响应，执行真实的校验、安装交接、程序替换和恢复。未人工点击系统菜单，未连接真实机器人或业务账号。消息处理中延期由自动化测试覆盖。

本次未运行 Windows 实机、GitHub Actions、真实 GitHub Release 下载、生产签名或公证。目标 DMG 未嵌入生产发布公钥，只供本地验收。公开分发前须配置发布密钥并重新构建，复验正式候选包。
