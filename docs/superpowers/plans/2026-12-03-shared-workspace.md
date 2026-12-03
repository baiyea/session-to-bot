# 三栏管理页 Implementation Plan

> For agentic workers, use superpowers:executing-plans to implement this plan task by task.

**目标** 将[已确认的三栏规范](../../design/界面风格与开发规范.md)接入管理后台。沿用 Next.js、React、Node 24、SQLite 和现有控制 IPC。

## 桌面版修订与验证

本节取代下方历史记录中的手机布局与直接替换绑定。管理页只有从 Agent 中栏选中会话才能新增绑定。机器人页可以查看会话、解除绑定和维护机器人资料。命令行保留绑定入口。旧的替换请求会被拒绝。

本轮 81 项测试、类型检查、Node 与 Web 构建通过。隔离的 Chromium、IPC 和 SQLite 验证了 900、1024、1440 px 桌面三栏，双窗口争用、解绑后清空旧对话、扫码展示与取消、新增机器人后保留原会话，以及命令行绑定和冲突拒绝。外部渠道、凭据与 Agent 使用替身。离线原型另行走查三档宽度。正式安装包、真实消息收发及读屏尚未验收。

## 历史实施与验收

- [x] 在 store、bridge 和 control 测试中覆盖旧绑定校验、冲突回滚和回复来源。沿用 bind 命令，只有显式提供旧绑定 ID 和执行修订号才能替换。SQLite 事务内撤回旧投递并创建新绑定。新增可空来源字段，保留旧记录。
- [x] page.tsx 统一导航、目录状态和绑定弹窗，session-workspace.tsx 复用扫码、执行方式与历史翻页逻辑。按成功、系统和未知来源显示只读消息。样式与图标取自正式原型。
- [x] 用 npm test、npm run typecheck、npm run build:node、npm run build:web 验证。通过隔离后台与浏览器核对真实控制协议、存储、桌面和手机操作。外部平台与 Agent 使用替身。
- [x] 核对现有改动并交用户审核。源码提交与推送需用户确认。

## 历史验证记录

Node.js 24.22.3。81 项自动测试、类型检查、Node 与 Web 构建通过。Chromium 通过一次性登录访问 standalone 管理页，使用隔离 IPC、SQLite 和实际 runtime。渠道、凭据与 Agent 使用替身。

覆盖 1440、1024、736、701、700、375、320 px，含旧库迁移、历史翻页、扫码展示与取消、从会话新增机器人并保留目标、换绑和解绑。双窗口验证绑定变更后清除旧消息、过期确认禁用。实际钉钉收发、Codex 续接和安装包验收待测。
