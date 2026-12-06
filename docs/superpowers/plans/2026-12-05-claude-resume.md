# Claude Code 接入实施计划

依据[原会话设计](../specs/2026-12-05-claude-resume-design.md)，使用 TypeScript、Node 24、Next.js 和现有 SQLite。保留当前工作区改动与旧绑定。

- [ ] 在 bridge.test.ts 验证分发、去重、重启和撤销，在 agents/claude 验证占用、目录、返回 ID 和权限。先运行 Vitest 确认失败。
- [ ] 扩展 contracts、control-protocol、store、runtime 和 main。按 Agent 缓存会话，CLI bind 默认 Codex。执行前核对会话，运行中断禁止重放。
- [ ] 启用管理页 Claude 标签，核对列表、绑定目标、权限提示、机器人跳转和消息来源。
- [ ] 运行测试、类型检查和构建，在隔离目录验证原会话。备份安装版与配置，更新后台，比较绑定和连接。
- [ ] 通过钉钉授权创建独立机器人，核对新绑定、原会话记录与回包。
