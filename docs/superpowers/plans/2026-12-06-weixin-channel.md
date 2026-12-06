# 微信文字单聊 Implementation Plan

> 执行时采用 superpowers:executing-plans 或 superpowers:subagent-driven-development。需求见 [Issue #4](https://github.com/baiyea/session-to-bot/issues/4)。

目标是让本人通过 ClawBot 使用已绑定的原会话。基于 Node.js 24、TypeScript、Next.js 和 SQLite，复用 ChannelPort、dispatcher 与 robot_messages。直连 iLink 不需要 OpenClaw。应用身份和真实送达待验证，未配置时关闭。禁止扫码、真实收发和改动日常实例。

## 审查重点

重复事件不能刷新窗口，跨账号不能继承授权，重启不能重发在途段，分段不能拆开 Unicode 码点，解绑与 90 天清理都应阻止补发。

## 实施顺序

各项先运行对应 Vitest 用例观察失败，再实现并复跑。协议与管理页按共享接口独立开发。

- [x] 在 src/application/windowed-replies.test.ts 模拟超窗、分段与重启。在 src/infrastructure/sqlite/store.ts 为历史段增加可空状态，微信在保存结果时写入全部分段，其他渠道保留提交后写入的逻辑。用原凭据库保存本人回复凭据和收件游标。
- [x] 在 src/core/ports.ts 声明可恢复的分段发送接口。在 src/application/dispatcher.ts 复用会话工作队列。发送前持久化未知状态，提交后确认，未尝试的段等待本人下次新消息。执行 pnpm exec vitest run src/application/windowed-replies.test.ts。
- [x] 在 src/channels/weixin 实现 weixinPort(appId, cursors)。模拟扫码、PIN、错误身份、授权失败、长轮询、入库失败与模糊回执。通过 src/bootstrap/registry.ts 按显式配置装配。运行 pnpm exec vitest run src/channels/weixin。
- [x] 在共用扫码流程增加可选 submitPin(ticket, pin)，在 src/web 展示微信入口、授权和逐段状态。回归已绑定账号重新授权及原渠道。同步每日清单。
- [x] 更新渠道指南及两张流程图。按 docs/github-pr.md 执行本机检查，区分离线结果和待授权的实测。飞书尚未合入 main，提交 PR 前先对齐基线，避免夹带飞书开发历史。

以上是开发时的计划。实现已随 [PR #22](https://github.com/baiyea/session-to-bot/pull/22) 合入。Windows 正式适配器已复用已有授权完成 Codex 单聊实测。后续验收见[微信验收记录](../../verification/weixin-offline.md)。
