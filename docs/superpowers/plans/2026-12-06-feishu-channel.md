# 飞书机器人通道实施计划

以下勾选记录原飞书构建的实施情况。本次候选包的验收范围见 [Issue #10](https://github.com/baiyea/session-to-bot/issues/10)。

目标是通过飞书与已有会话收发文本，保持钉钉兼容。沿用 ChannelPort、SQLite 和原会话调度。固定 Node 24.22.3、pnpm 10.31.0、SDK 1.77.0。见[已确认设计](../specs/2026-12-06-feishu-channel-design.md)。

## 审阅重点

切换扫码通道不得串用凭据。未 @ 本机器人的群消息不能执行。事务失败不得成功确认。发送中解绑不得发出下一段。未使用飞书的进程不得载入 SDK。

## 实施与验证

每项先运行针对性测试确认失败，再实现并复测。独立模块按下列接口合并，测试通过后提交。

- [x] 在 package.json 和 scripts 中增加构建步骤。src/channels/feishu/sdk.ts 仅重导出 registerApp、WSClient、EventDispatcher，构建时以精简产物替换 dist 对应模块，附许可证。测试产物可脱离 node_modules 加载，且没有完整 Client。
- [x] 在 src/channels/feishu/adapter.ts 实现 feishuPort(provisioner?: ProvisioningProvider)。校验 appKey、appSecret，查询机器人身份，动态加载 SDK。测试真人单聊、结构化群 @、重复事件、事务异常、重连关闭、超时及逐段确认。HTTP 仅访问飞书固定端点。
- [x] 在同目录 provisioning.ts 实现 createFeishuProvisioner()，适配扫码回调与最终回执。测试最小权限、取消、异常地址和迟到结果。在 bootstrap/registry.ts 装配，在 application/runtime.ts 与 core/models.ts 标记邀请通道、公开可用通道，处理取消后的预留和测试连接冲突。用 Vitest 验证双通道切换。
- [x] 修改 src/web/app 和 docs/design/workspace.html，更新当天清单。按通道分组、创建、编辑、绑定和显示状态，恢复邀请时沿用实际通道。测试两种入口、旧记录和权限文案，用浏览器检查真实页面与离线模拟。
- [x] 运行 pnpm test、check:boundaries、lint、typecheck、dist:win:setup。独立审阅并修复问题。用同版本基线对照 Windows 包体，验证安装产物延迟加载。
- [x] 在隔离目录启动新产物，核实 PID。用户扫码后，先测指定 Codex，再测空闲 Claude，最终恢复 Codex。核对双方原始消息、原会话完成和飞书回包，记录真实运行开销和群聊验证范围。更新 README 和 docs/verification，不上传、不覆盖日常实例。

[Windows 验证记录](../../verification/feishu-win.md) 列明实测与模拟覆盖范围。
