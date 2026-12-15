# 飞书渠道开发指南

## 同步更新规则

修改 `src/channels/feishu/` 的实现或测试，或在其他目录改动飞书接入、绑定、收发或验收时，必须先阅读本文件和[根目录开发指南](../../../AGENTS.md)，并在同一次改动中同步更新本文件。

- 对照代码差异更新接口、字段、权限、错误处理和验证步骤。仅重构或补测试时，写明保持不变的行为和验证方法。
- 共用逻辑影响钉钉时，同时更新钉钉渠道指南。架构或消息流变化时同步更新根目录的两张图。
- 用户操作变化时更新 [README](../../../README.md)。管理页改动遵循[原型与开发清单规则](../../../docs/design/AGENTS.md)。实机结果另记入[验收记录](../../../docs/verification/feishu-win.md)，区分模拟、隔离实例和日常安装版。

## 接入边界

支持中国大陆飞书企业自建应用。应用可用范围和群成员由飞书管理，本机不设发送人或群白名单。一个机器人绑定一个已有 Codex 或 Claude Code 会话。单聊与各群共享原会话上下文和本机执行权限，群回复对群成员可见。绑定前核对应用范围、群成员、Agent、会话 ID 和项目目录。

| 入口 | 职责 |
| --- | --- |
| [adapter.ts](adapter.ts) | `feishuPort` 实现 `ChannelPort`，通道 ID 为 `feishu`。校验凭据，查询名称，管理连接、重连和关闭。 |
| [provisioning.ts](provisioning.ts) | 将 SDK 的注册回调和最终回执接入共用扫码流程。 |
| [event.ts](event.ts) | `parseText` 校验来源和群内 @，生成 `InboundMessage` 与原消息回包目标。 |
| [http.ts](http.ts) | 用 Node 原生 `fetch` 获取令牌、机器人信息和长连接地址，分段回复原消息。 |
| [sdk.ts](sdk.ts) · [打包脚本](../../../scripts/bundle-feishu.ts) | 只导出 `registerApp`、`WSClient`、`EventDispatcher`，生成精简模块及第三方许可证。 |

[registry](../../bootstrap/registry.ts) 装配通道。[runtime](../../application/runtime.ts) 管理连接和绑定，[dispatcher](../../application/dispatcher.ts) 调度原会话，[SQLite store](../../infrastructure/sqlite/store.ts) 记录投递和历史。通道遵守 [ports](../../core/ports.ts) 和 [models](../../core/models.ts) 的契约，不直接访问数据库或调用 Agent。

## 扫码、手动接入与绑定

1. 从飞书分组的「＋」进入只保存机器人。从会话选择「创建飞书机器人」会在保存时复核会话和目录并绑定。绑定已有机器人时核对通道和 App ID，不凭显示名称判断身份。
2. 扫码使用 `registerApp`，设置 `createOnly: true` 和 `addons.preset: false`。用户在手机飞书核对组织、名称和权限后亲自确认。已有应用走手动接入，填写 App ID、App Secret 和名称。
3. 两种方式都需启用机器人、通过长连接订阅 `im.message.receive_v1`，按组织要求完成发布或审批。无需公网回调地址、飞书 CLI 或个人登录态。

| 应用身份权限 | 用途 |
| --- | --- |
| `im:message.p2p_msg:readonly` | 接收用户单聊 |
| `im:message.group_at_msg:readonly` | 接收群内用户 @ 机器人 |
| `im:message:send_as_bot` | 以机器人身份回复 |

不申请全群消息、通讯录或个人身份权限。二维码地址仅允许 `https://open.feishu.cn` 和 `https://accounts.feishu.cn` 两个来源，禁止夹带用户名或密码。获取二维码限时 15 秒，有效期取平台返回值，最长 1 小时。取消或过期后丢弃迟到回执。

扫码回执的 `client_id` 和 `client_secret` 映射为内部字段 `appKey` 和 `appSecret`。App ID 为 `cli_` 加 16 位十六进制字符。按通道和 App ID 的 SHA-256 摘要识别账号，绑定使用本机 `robotId`。邀请和待保存回执必须保留原通道。切换通道前先取消申请或处理回执，禁止串用凭据。

[凭据库](../../infrastructure/sqlite/credentials.ts) 使用 AES-256-GCM 和本机 `credentials.key` 加密，关联机器人 ID。跨实例迁移时用目标实例的密钥重新加密，保留原实例备份。日志、截图、样例和仓库不得包含真实密钥、令牌、授权二维码或带票据的长连接地址。

## 连接与收发

飞书与微信共用 [fragments](../../lib/fragments.ts) 的 3000 字节分段规则。飞书仍只记录已确认提交的分段，不参与微信待补发。历史的 `delivery_state` 保持空值。运行 `pnpm exec vitest run src/application/windowed-replies.test.ts src/channels/feishu` 核对旧库升级和原路回复。该升级测试使用构造的 v1 数据库。真实旧库副本升级、收发及备份恢复见 [Issue #26](https://github.com/baiyea/session-to-bot/issues/26)。

1. **连接和身份。** HTTP 请求固定发往 `https://open.feishu.cn`，拒绝重定向。通过 `/open-apis/auth/v3/tenant_access_token/internal` 获取令牌，缓存到到期前 60 秒。通过 `/open-apis/bot/v3/info` 读取名称和机器人 `open_id`。待确认名称可重试，自定义名称保留。缺少有效机器人 ID 时拒绝群消息。
2. **连接状态。** 向 `/callback/ws/endpoint` 请求网关，只接受飞书子域的安全 WebSocket 地址。首次连接最长 20 秒，收到 `onReady` 才标为在线。重连成功后唤醒待办，永久失败时移除失效连接并标记错误。重试不打断已在线的机器人。关闭后拒绝旧连接的迟到事件。
3. **筛选。** 校验 `app_id`、真人发送人、聊天 ID、消息 ID 和非空文本。单聊接受 `p2p`。群聊仅在 `mentions[].id.open_id` 匹配本机器人且正文含对应占位符时接受，只移除匹配的占位符。普通群消息、仅 @ 他人或所有人、机器人消息和附件不触发任务。
4. **入库和确认。** 用 `chat_id` 标识聊天，按 `(robot_id, message_id)` 去重。有效事件必须等待 `onMessage` 完成 SQLite 事务。入库失败向 SDK 抛出异常，使其返回失败确认。重复事件成功确认但不重复执行。事件确认不等待 Agent 完成。
5. **原路回复。** `ReplyTarget.id` 使用原 `message_id`。调用 `POST /open-apis/im/v1/messages/{message_id}/reply`，有 `thread_id` 时设置 `reply_in_thread`。禁止改用聊天 ID 或向别处补发。按 Unicode 码点切分，每段最多 3000 个 UTF-8 字节，取令牌前后均复核绑定和连接。
6. **记录结果。** HTTP 成功、业务码为 0 且返回有效的 `data.message_id`，才调用 `onSent` 记录该段。消息历史不单独保存回复 ID。中途解绑或发送结果不明时停止后续分段，保留已确认的内容，不盲目重发。

升级暂停期间，新收到的有效消息返回失败确认，平台可重投。已开始的任务或回复分段可完成当前操作，已入库的待执行任务和待发送结果保留到桥接恢复。暂停前发起的保存或重连完成后，新消息仍返回失败确认。排空超时继续使用原连接。候选版本执行健康检查时不会建立飞书长连接。

## 打包与验证

SDK 和 esbuild 是构建依赖。只在后台首次扫码或建立飞书连接时动态导入 `./sdk.js`。托盘、管理页和仅使用钉钉的后台不应加载 SDK。升级依赖或改动打包时，检查产物含精简模块和 `LICENSES.txt`，可脱离完整 SDK 运行，不含完整 API 客户端、类型声明或构建工具。

在仓库根目录运行下列命令，无需真实机器人。

```sh
pnpm exec vitest run src/channels/feishu tests/feishu-bundle.test.ts src/application/{combinations,dispatcher,runtime}.test.ts src/infrastructure/ipc/control.test.ts
pnpm run check:boundaries
pnpm run typecheck
```

改动共用注册、绑定、事务或调度时运行 `pnpm test`。构建或 SDK 变化时运行 `pnpm run build:node`，并在目标平台检查实际安装产物。回归覆盖扫码取消与恢复、错误身份、群内 @、入库失败和重投、永久连接错误后的重试、解绑和部分回复。

### 候选安装包

Actions 用包内运行时执行[共用验证脚本](../../../scripts/verification/feishu-sdk.mjs)。脚本从可执行文件的位置定位模块和许可证，限制第三方模块解析，拦截 fetch 和 TCP 连接。检查三个导出并实例化事件分发器和长连接客户端，不联网、不扫码。检查仅针对候选包，升级用的基准包可以没有飞书。任一平台文件缺失或验证失败都会导致汇总检查失败。

```mermaid
flowchart LR
  W["Windows · 安装候选 Setup.exe"] --> S["包内 Node SEA"]
  M["macOS · 从候选 DMG 复制应用"] --> S
  S --> V["离线加载 SDK，检查许可证与导出"]
  V --> P["Package verification"]
```

### 真实单聊与群聊

记录主分支提交、构建运行和包的 SHA-256。扫码回执已到但会话暂不可用时，先核对原会话及项目目录，再重试保存。Desktop 未加载会话时先打开原会话，确认共享状态为 `ready` 后再发送。不要重复扫码或绕过绑定检查。各构建的实测范围见[Windows 验收记录](../../../docs/verification/feishu-win.md)。

1. 获得发送授权，核对机器人、专用测试群、绑定 ID、原会话 ID 和目录。用 `status --json` 的 PID 核对程序路径。隔离目录不能阻止同一 App ID 在多个后台分流消息。切换前先处理在途任务并停掉旧连接。
2. 单聊发送带唯一编号的无副作用口令，要求只把 IN 改成 OUT。群里先发普通文本，记录观察时长、投递数和原会话最新轮次。再从飞书的 @ 列表选择本机器人，换一个编号发送。普通消息不应触发，@ 消息应只执行一次。
3. 核对 SQLite 的完成投递和收发分段。Codex 按 `clientUserMessageId` 对照原会话的同轮最终答复。Claude 核对原目录、会话 ID 和最终文本。到原单聊或原群确认回复实际可见，群聊核对被引用的消息。
4. 恢复约定的绑定，复查连接、会话就绪状态和其他机器人。记录实测范围、结果与未覆盖项。连接成功、入队成功和平台确认提交均不能单独证明端到端收发成功。
