# 微信本人单聊验收记录

[Issue #4](https://github.com/baiyea/session-to-bot/issues/4) 的实现已随 [PR #22](https://github.com/baiyea/session-to-bot/pull/22) 合入主线 [7456efb](https://github.com/baiyea/session-to-bot/commit/7456efbf8579a15bcf2306da1f3555cb89edc2f1)。截至 2026-12-06，正式适配器已在 Windows 上复用已有授权，完成一次 Codex 原会话收发。首次扫码、Claude Code 和安装版收发另行验收。

## Windows 正式适配器实测

以下结果来自 Issue #4 记录的 `ea74e09`。该版本与主线 `7456efb` 的微信运行代码、插件构建脚本及依赖锁文件一致。测试使用隔离目录，核对进程路径和桌面队列。单轮脚本加载正式 Node 构建，只放行本轮口令和一次发送，未运行 OpenClaw 网关。

1. 复用本人授权和原 Codex 绑定。原会话 ID 不变，该轮完成。
2. 微信发送一次。HTTP 200，含消息 ID，无 `ret` 或冲突错误。退出后只读复查 SQLite，本轮入站、出站各一条，投递为 `completed`，回复为 `submitted`。
3. 本人在手机原单聊确认只收到一次。此前结果未知的回复未重发，原绑定保留。

## 主线离线复测

2026-12-06，Windows 11 x64，Node.js 24.22.3，pnpm 10.31.0。在 `7456efb` 上通过模块边界检查和全部 289 项测试（43 个文件）。单独复跑下列微信专项测试，29 项全部通过。这次复测未扫码或发送真实消息。

```sh
pnpm exec vitest run src/channels/weixin src/bootstrap/weixin.test.ts src/application/windowed-replies.test.ts tests/weixin-bundle.test.ts
```

[微信适配器](../../src/channels/weixin/adapter.test.ts)拒绝非本人和群消息。[共用调度器](../../src/application/dispatcher.test.ts)验证未绑定时不执行、重复入站只执行一次、改绑后停止旧回复。[授权测试](../../src/application/runtime.test.ts)验证同身份更新需确认、不同身份不能覆盖原绑定。[分段与迁移测试](../../src/application/windowed-replies.test.ts)覆盖解绑、超时、重启、跨窗及钉钉和飞书的 v1 测试库。

[主线 Windows 和 macOS 检查](https://github.com/baiyea/session-to-bot/actions/runs/47645200957)和 [PR #22 安装包检查](https://github.com/baiyea/session-to-bot/actions/runs/47643752678)均通过。安装包检查未操作微信账号。

## 合入前的离线检查

```sh
pnpm install --frozen-lockfile --offline
pnpm run check:boundaries
pnpm run lint
pnpm run typecheck
pnpm test
pnpm run build:node
pnpm run build:web
```

初版 `19a282f` 通过上述检查，共 40 个文件、270 项测试。以下记录对应当时的独立客户端实现。核心场景可单独运行。

```sh
pnpm exec vitest run src/application/windowed-replies.test.ts src/bootstrap/weixin.test.ts src/channels/weixin
```

- 模拟本人发送一条消息，生成三段答复。首段被平台接受后时间跨过 24 小时，剩余两段待补发。外人和重复事件无效。本人新消息触发第二段，模拟平台返回 `ret=-2`，记为未知。本人再次发消息只补第三段。新任务各执行一次。
- 发送前持久化该段为未知。模拟退出并重新打开磁盘数据库，检查已提交与未知段均未重发。解绑、改绑及 90 天清理后，旧答复不再发送。旧版 v1 测试库升级只增加可空的历史状态列，钉钉、飞书的凭据、绑定及待办保留。
- 模拟 PIN、过期、取消、身份不符及停用通道。切换应用 ID 后，待保存的授权可以丢弃，不能继续使用。
- Edge 对正式管理页使用模拟数据，见[每日清单](../design/Plan/2026-12-06.md)和[截图](images/weixin-offline.png)。另用空白的隔离数据目录启动源码托盘和 CLI，核对后台 PID、启动时间及 `dist/bootstrap/daemon.js` 入口。三种渠道可见，无机器人，本机管理页返回 200。测试结束后关闭隔离进程。

## 腾讯插件接入与回执回归

同日，本机临时对照程序使用腾讯插件 2.4.10 成功扫码并通过 Codex 原会话回复。手机端确认原单聊只收到一次。接口返回 HTTP 200 和消息 ID，未返回 `ret`，旧实现记为未知。此记录保持原状。正式适配器的以下验证全部使用模拟数据。

- 正式构建提取腾讯插件的扫码、轮询和发送模块，沿用 SessionToBot 的绑定、调度和历史。上述检查通过，共 41 个文件、271 项测试。另见 `tests/weixin-bundle.test.ts`。
- 将 Node 构建产物复制到独立目录，离线安装生产依赖，确认未安装 OpenClaw 和插件包。模拟扫码、绑定、重复入站、原聊天回复和仅含最大 uint64 消息 ID 的回执。只调度一次、发送一次，历史记为已提交。
- 有效消息 ID 且无错误时，缺少 `ret` 仍可确认提交。空回执、无效 ID 且缺少 `ret`、冲突错误和网络超时均不自动重发。三段回复跨窗后只补发确定未发出的部分。

## 后续验收

- [#23 管理页首次扫码、重新授权、换号隔离与凭据保护](https://github.com/baiyea/session-to-bot/issues/23)
- [#24 Windows 和 macOS 安装版的 Codex、Claude Code 原会话收发](https://github.com/baiyea/session-to-bot/issues/24)
- [#25 平台回复时限、断网恢复与真实跨窗补发](https://github.com/baiyea/session-to-bot/issues/25)
- [#26 旧库副本升级、钉钉和飞书收发及备份恢复](https://github.com/baiyea/session-to-bot/issues/26)
- [#27 地区路由和腾讯插件公开分发资格](https://github.com/baiyea/session-to-bot/issues/27)

真实扫码和收发需另获授权。隔离数据目录与账号连接，核对后台 PID、程序路径、原会话、本机历史和手机端可见次数，避免多客户端分流。
