# 飞书 Windows 实机验收

## 主分支复验 · 2026-12-06

[Issue #16](https://github.com/baiyea/session-to-bot/issues/16) 复验 [主分支提交 `f37a8b281c4f49ea4f2a4d0f7b5340c00b99f672`](https://github.com/baiyea/session-to-bot/commit/f37a8b281c4f49ea4f2a4d0f7b5340c00b99f672) 的飞书接入。实机使用 Windows 11 x64、Codex Desktop 和新建的测试机器人。

### 构建与隔离

- [手动打包运行](https://github.com/baiyea/session-to-bot/actions/runs/47635300971)的 SHA 与上述提交一致。[Windows 升级](https://github.com/baiyea/session-to-bot/actions/runs/47635300971/job/146037999288)、[macOS 启动](https://github.com/baiyea/session-to-bot/actions/runs/47635300971/job/146037999313)和安装包汇总检查通过。
- 下载后核对 Actions 归档摘要及内附的校验文件。`session-to-bot-0.1.2-win32-x64.zip` 的 SHA-256 为 `4b4f56fca88ba16b1aa7ad79742db24b1807d21bd9c3be25c3f3dde0fe9f089a`。
- 解压便携包，设置独立的 `SESSION_TO_BOT_HOME`，核对后台 PID、可执行文件路径和启动入口。日常后台未运行，测试机器人与日常机器人账号不同。

### 扫码与绑定

通过包内控制接口申请飞书扫码新建，仅在本机显示二维码。用户在飞书确认后，后台收到了授权回执。首次保存时会话列表暂不可用。核对原目录并重试保存，最终连接成功，无需重新扫码。用户打开原会话后，确认 Desktop 持锁、共享状态为 `ready`，绑定的会话和目录均正确。

### 收发与恢复

单聊、群聊及结束后的状态复查待完成。

## 原飞书分支历史验收

2026-12-06 的原飞书构建通过了以下 Windows 检查。该构建另含 Windows 上枚举多个 Codex 进程的优化。本次仅移入飞书功能，未移入该优化。启动多个 Codex 进程时，查询会话仍可能超时。

- 用户在隔离实例的管理页扫码新建机器人。飞书单聊分别调用已绑定的 Codex 和 Claude Code 原会话，并在原聊天看到回复。最后恢复了 Codex 绑定。
- 测试群普通文本未触发任务。群内 @ 机器人仅产生一次投递，机器人引用原消息回复。测试前后绑定不变。
- 当时的日常安装版升级后验证了飞书单聊、群内 @ 和钉钉单聊。
- 历史包中精简模块为 421,559 字节，许可证为 58,887 字节。后台启动和列会话未载入 SDK，首次扫码时载入。

飞书接入首次合入主分支时的双平台离线验证见 [Issue #10](https://github.com/baiyea/session-to-bot/issues/10)。上述历史结果仅适用于当时的构建。复测步骤见[飞书渠道指南](../../src/channels/feishu/AGENTS.md#真实单聊与群聊)。
