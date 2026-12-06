# 微信适配离线验收

2026-12-06，Windows 11 x64，Node.js 24.22.3，pnpm 10.31.0。[Issue #4](https://github.com/baiyea/session-to-bot/issues/4)。本地基线 `5db26fd` 合入了飞书分支，保留远端 main 的 CI 配置和开发指南。

## 可重复的检查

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

## 仍待验收

正式构建尚未真实扫码、调用原会话或收发微信，未测试安装包和 macOS。实际回复窗口、地区路由和公开分发资格仍待核实。经用户明确授权后，用独立目录和无副作用的文本，分别核对本机历史、原会话完成及手机端原单聊可见次数，避免多客户端分流。
