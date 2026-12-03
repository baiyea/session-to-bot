# 桌面管理页实施计划

执行 Superpowers 的 executing-plans 和 test-driven-development。[设计与边界](../../design/桌面管理页模块设计.md) · [验证记录](../../verification/2026-12-03-desktop-workspace.md)

## 全局约束

基线 6684950，Node 24.22.3、npm 11.21.3。保留现有 Next.js、React、Vitest、SQLite 和 CLI。每项先在原行为上运行新断言并记录失败，再实施、重跑和整理。已通过的既有功能记为回归。提交与推送须经用户审核。

## 任务与完成条件

- [x] 1. Web 命令边界。在 `src/web/app/api/control/route.test.ts` 测真实 POST 和解析，替换 IPC 出口。登录后发信、无版本解绑应为 400 且不调用 IPC，合法绑定与带 ID 的解绑仍转发。修改相邻 `route.ts`，只转发管理页所需的命令。运行 `npm test -- src/web/app/api/control`。
- [x] 2. Core 的扫码与手动绑定。在 `src/core/runtime.test.ts` 模拟缓存命中后会话忙碌、扫码确认时会话消失和解除后再次扫码。断言拒绝不可用会话、凭据可恢复、新邀请 ID 不同。修改 `runtime.ts` 和 `provisioning.ts`，复用会话可用性检查，保留幂等与冲突处理。运行 `npm test -- src/core/runtime.test.ts src/core/provisioning.test.ts`。
- [x] 3. 桌面目录与详情。在 `src/web/app/workspace.test.ts` 用 React 服务端渲染验证同名项 ID、最短可区分的项目路径、分组顺序及绑定操作。抽出 `robot-workspace.tsx`，在 `workspace-ui.tsx` 共用目录行。更新 `session-list.tsx`、`page.tsx` 和同目录样式。运行 `npm test -- src/web/app/workspace.test.ts`。
- [x] 4. 只读历史。在 `src/web/app/session-history.test.ts` 覆盖跨绑定、过期游标、重复消息、最新页不重叠和保留期。将合并逻辑从 `session-workspace.tsx` 提到 `session-history.ts`。最新页以当前绑定为准，旧页只接受发起请求时的游标。运行 `npm test -- src/web/app/session-history.test.ts`。
- [x] 5. 整体验收。将独立浏览器用例与后台夹具放入 `scripts/verification/`，避免生产进程、真实凭据和平台发送。复核目录、按钮坐标、悬停、键盘、只读模式、双窗口争用和 CLI。运行 `npm test`、`npm run typecheck`、`npm run build:node`、`npm run build:web`、`python3 scripts/verification/desktop.py` 和 `git diff --check`。独立代码审核后逐项在验证记录中给出证据。

重点复核同名误选、旧窗口解绑、扫码时状态变化、历史翻页响应乱序、浏览器与 CLI 的权限区别。

审核追加了两项回归。旧扫码邀请按过期处理。绑定弹窗固定会话摘要，Web 提交目录，Core 核验可选的 `expectedCwd`，CLI 用法保持不变。两项均已通过测试。
