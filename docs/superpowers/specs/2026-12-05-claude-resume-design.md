# Claude Code 原会话绑定

通过本机 Claude Code CLI 在原目录恢复指定 UUID。用户选择更新现有后台，允许短暂重连。复用钉钉扫码新建及一对一绑定，保留 Codex Desktop 队列。独立运行需要额外维护一个后台。接管交互终端或另建会话无法满足可验证的原会话续接。

```mermaid
flowchart LR
  Web["管理页 Claude 入口 / CLI"] --> Runtime["core/runtime.ts"]
  Runtime --> QR["钉钉授权与绑定"]
  QR --> Store["core/store.ts"]
  Store --> Bridge["core/bridge.ts"]
  Bridge --> Claude["agents/claude/agent.ts · CLI resume"]
  Bridge --> Codex["agents/codex · Desktop 队列"]
  Claude --> Reply["校验绑定后回复原聊天"]
  Codex --> Reply
```

逐条执行，检查占用、项目目录、返回 ID 及授权拒绝。中断后不重放已启动任务。占用检查是快照，不保证与外部终端互斥。
