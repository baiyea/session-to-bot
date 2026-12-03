# 机器人列表与详情实施计划

**目标**是将已确认的 C 版接入本机管理页。依据为 [方向确认](../../../design-demos/robot-list/direction-approved.md)。

**约束**沿用 React、Next.js、现有的控制接口和机器人凭据表单。已有一对一数据模型继续由后台校验。工作区改动交用户审核。

- [x] 用 Playwright 在本机管理入口验证列表、详情、候选占用、取消解绑及保存后的选中项。先确认原页面缺少「绑定详情」。
- [x] 在 `src/web/app/page.tsx` 将机器人 ID 用作左列表选择，在右侧按绑定记录显示会话标题或已保存的 ID。用 `robot-management.css` 实现宽屏左右布局和窄屏上下布局。通过浏览器抽查手动配置入口和机器人凭据表单。
- [x] 为已有 `unbind` 命令增加可选的 `bindingId`。在 `runtime.test.ts` 复现确认期间机器人被重新绑定的场景，验证后台拒绝过期请求且保留新绑定。原命令无 `bindingId` 时继续可用。
- [x] 运行 `npm test`、`npm run typecheck`、`npm run build:node`、`npm run build:web`，复测浏览器交互并完成独立审查。

Vitest 通过 78 项。Chromium 使用 standalone 构建与模拟管理接口，覆盖标题刷新、占用和冲突、解绑确认与键盘焦点、机器人新增和编辑、从会话页带入选择，以及轮询后保留当前机器人。桌面和 375 px 窄屏通过布局检查。真实钉钉收发待实机验收。
