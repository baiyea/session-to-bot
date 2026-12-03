# SessionToBot 项目会话实施计划

**目标** 在同一台电脑上，通过钉钉和本机管理页续接同一个项目会话。原 Codex Desktop 会话可以继续打开。

**架构** SessionToBot 在独立的 Codex 数据目录中建立历史分支，由自己的 App Server 持有该分支。机器人现有绑定保留原会话标识和历史记录，通过持久化的分支 ID 路由请求。管理页和钉钉共用项目后台队列。

**技术栈** TypeScript、Node.js、Codex App Server stdio、SQLite、Next.js、Vitest。

```mermaid
flowchart LR
    Desktop["原 Codex Desktop 会话"] -->|"启用时复制历史"| Project["项目会话"]
    DingTalk["钉钉单聊和群 @"] <-->|"原聊天回包"| Bridge["SessionToBot 后台"]
    Browser["本机管理页"] <-->|"发送和接收结果"| Bridge
    Bridge <-->|"串行执行"| Server["独立 Codex App Server"]
    Server <--> Project
```

1. 验证 App Server 可以在独立目录中从原会话建立分支，并读回仅存在于原会话的合成验收词。
2. 给绑定增加项目模式和分支 ID。验证模式切换不清空历史，旧绑定继续可读。
3. 将钉钉和管理页输入接入同一个项目后台。验证并发和重启后继续使用同一分支，原会话写锁不影响执行。
4. 用 DWS 验证单聊和「AI对接群2」群 @ 原路回包。读回实际项目分支和后台执行记录，确认没有写锁冲突。
