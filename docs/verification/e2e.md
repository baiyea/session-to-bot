# E2E 测试

## 日常回归

在仓库根目录使用 [.node-version](../../.node-version) 指定的 Node.js、pnpm 10.31.0 和安装了 Playwright、Chromium 的 Python 3。首次安装项目依赖运行 `pnpm install --frozen-lockfile`。之后只需运行以下命令。

```sh
pnpm run test:e2e
```

缺少浏览器测试环境时，在 Python 虚拟环境中安装 `python3 -m pip install playwright==1.58.0` 和 `python3 -m playwright install chromium`。

自动执行 Vitest、类型检查、两项构建、桌面原型和管理页验收。使用临时 SQLite、本机 IPC 和无界面浏览器，平台与 Agent 用替身。绑定、解绑、争用、扫码和凭据编辑均在临时实例测试。构建会刷新当前源码目录的产物。如果日常桥接正从该目录运行，请在源码副本中执行回归。[覆盖清单](2026-12-03-desktop-workspace.md)

## 真实单聊

目标固定为 [会话测试](codex://threads/01a20b77-a0a2-78e1-bda3-bd237de4a48d) 和钉钉机器人 `sessiontobot`。需运行已构建的桥接、登录 Codex 和 DWS，在 Desktop 中保持原会话打开。不要在另一个窗口同时测试或改绑定。原会话应由 Desktop 持锁且空闲。

| 命令 | 操作 |
|---|---|
| `pnpm run test:e2e:live` | 核对本机绑定、连接状态、原会话记录、DWS 当前身份以及唯一匹配的机器人单聊。不发消息、不切模式。 |
| `pnpm run test:e2e:live --send` | 明确同意向该机器人发一条真实单聊。只在专用测试窗口运行。 |
| `pnpm run test:e2e:live --verify RUN_ID` | 按原运行编号重查证据，不发消息、不修改绑定。适用于当前绑定、会话日志和近期单聊记录仍保留时。 |

```mermaid
flowchart LR
  P[核对身份和原会话绑定] --> R[发一条钉钉单聊]
  R --> V[逐条核对投递、Codex 轮次、钉钉回读和管理页]
```

### 通过条件

每次运行生成新 UUID，用于标记原会话中的测试问答。只要求模型回显，不要求工具或文件访问。真实消息和轮次会保留在平台与会话历史中。

1. 从当前登录账号、已发现的单聊和既有 Stream 记录匹配机器人。拒绝群聊、身份不明和多候选。默认不重启后台、不创建或解除绑定。
2. 同一绑定的每条输入只有一笔完成投递，一条来源为 Agent 的精确回包。关联 Codex 指定线程内同一轮的输入和完成事件。
3. 从原单聊最近 20 条消息中独立读取输入和机器人答复，核对身份、消息 ID 和标记。超出窗口的旧运行无法通过复核。
4. 通过一次性登录打开真实管理页，搜索原会话，核对模式、只读状态和本轮问答。只输出运行编号、线程、轮次、投递编号和时间，不输出登录口令或完整聊天记录。

### 故障处理

先保留运行编号并检查状态。发送回执未知时不自动重发。原会话被占用时不抢锁、不重启 Desktop。核对后台状态、原会话和钉钉单聊。脚本不会修改绑定。

[旧版实测记录](2026-12-03-live-e2e.md) · [测试脚本](../../scripts/verification/live.mjs) · [浏览器检查](../../scripts/verification/live-ui.py)

安装包的复核命令与体积对比见[单份 Node.js 安装包验收](2026-12-03-package-size.md)。
