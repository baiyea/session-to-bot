# 钉钉渠道开发指南

## 同步更新规则

修改 `src/channels/dingtalk/` 下的实现或测试时，必须在同一次改动中同步更新本文件。其他目录的改动影响钉钉接入、绑定、收发或验收时，也适用此规则。

- 动手前阅读本文件和[根目录开发指南](../../../AGENTS.md)。按改动更新对应的接口、字段、流程、错误处理或验证步骤。
- 仅重构或补测试时，说明保持不变的行为及其验证方法。提交前对照代码差异核对文档，删除过时说明。
- 涉及用户操作时同步更新 [README](../../../README.md)。涉及管理页时另按[原型与开发清单规则](../../../docs/design/AGENTS.md)执行。

## 接入边界

SessionToBot 使用企业应用机器人。Node.js 通过钉钉 Stream 接收文本，用机器人 HTTP API 回复原聊天，无需公网回调地址。DWS 用于可选的名称查询和人工验收，日常收发不依赖 DWS 登录。

机器人可用范围由钉钉管理。单聊和群聊共用该机器人绑定的 Agent 会话。渠道不按发送人或组织添加白名单，不代替 Agent 审批任务。若以后增加应用侧授权，在 runtime 或 dispatcher 处理。

| 入口 | 职责 |
| --- | --- |
| [adapter.ts](adapter.ts) | `dingTalkPort` 实现 `ChannelPort`，校验凭据、生成账号摘要、提供名称查询和连接工厂。渠道 ID 为 `dingtalk`。 |
| [provisioning.ts](provisioning.ts) | 发起钉钉注册，校验授权地址，轮询凭据回执。 |
| [name.ts](name.ts) | 选择 DWS 组织，按应用身份读取机器人名称，提供可公开的错误提示。 |
| [stream.ts](stream.ts) | 申请网关连接、订阅机器人回调、处理心跳和发送确认。 |
| [event.ts](event.ts) | 将钉钉文本事件转换为 `InboundMessage` 和 `ReplyTarget`。 |
| [channel.ts](channel.ts) | 管理连接与重连、确认时机、令牌缓存和分段回包。 |

[daemon](../../bootstrap/daemon.ts) 注入注册和名称查询实现，[registry](../../bootstrap/registry.ts) 装配渠道。渠道依赖 [ports](../../core/ports.ts) 和 [models](../../core/models.ts) 的共享契约。[runtime](../../application/runtime.ts) 管理绑定与连接，[dispatcher](../../application/dispatcher.ts) 调度 Agent，[SQLite store](../../infrastructure/sqlite/store.ts) 负责去重和投递状态。不要在渠道里直接读写数据库、调用 Codex 或 Claude Code。

## 创建或接入机器人

双通道管理页中选择「创建钉钉机器人」或钉钉分组的「＋」。扫码邀请和待保存回执保留原渠道，切换前先取消未完成申请或处理回执。测试同一应用的在线凭据会复用现有连接，测试变更的凭据前先停止桥接。部分机器人连接失败时可重试失败的连接，已在线的机器人继续工作。通道切换和重复连接回归见 [combinations.test.ts](../../application/combinations.test.ts) 和 [runtime.test.ts](../../application/runtime.test.ts)。

1. 在管理页选择目标会话，核对 Agent、原会话 UUID 和项目目录。已有机器人可以绑定。新机器人可扫码、打开授权页或手动填写凭据。
2. 扫码走 `https://oapi.dingtalk.com/app/registration/` 下的 `init → begin → poll`。使用 `DING_DWS_CLAW` 模板，用 nonce 换取设备码和授权地址。只接受 `https://open-dev.dingtalk.com/openapp/registration/openClaw`。用户在钉钉选择组织并确认创建或关联。按平台间隔轮询，支持取消、超时和网络退避。
3. 只有 `SUCCESS` 且同时返回 `client_id` 和 `client_secret` 才接受回执。它们分别对应 App Key 和 App Secret。回执不能证明新建或关联，也不证明可用范围。需要核实时查看钉钉已上线版本。
4. 手动接入时，先在钉钉启用机器人、选择 Stream、开通发送权限并发布。群聊还需添加机器人并 @ 它。管理页测试连接后保存并核对绑定。连接测试只验证 Stream，收发需单独验收。

本机 `robotId` 是绑定和去重使用的 ID。App Key 标识钉钉应用，账号摘要为 `SHA-256(App Key)`。[凭据存储](../../infrastructure/sqlite/credentials.ts) 使用 AES-256-GCM 加密。不要在日志、截图、测试样例或仓库中保存真实密钥、令牌、设备码、网关 ticket 或带授权参数的链接。

### 名称查询与多组织

后台仅自动补齐待确认名称，保留自定义名称。先用 `dws dev app get --app-key` 核对 App Key 并取得 `unifiedAppId`，再用 `dws dev app robot get --unified-app-id` 核对应用 ID、`configured` 和 `robotCode`，读取机器人名称。不要按同名应用猜测身份，也不要把 App Secret 传给 DWS。

组织选择依次使用数据目录中 `dws-profiles.json` 的对应项、`SESSION_TO_BOT_DWS_PROFILE`、DWS 当前账号。配置文件以 App Key 的 SHA-256 小写十六进制摘要为键，以 `dws profile list --format json` 返回的 profile 为值。无需切换全局账号。

查不到名称时保留「钉钉机器人（名称待确认）」并允许重试，不影响收发。遇到 `40000` 先核对组织和应用读取权限。Windows 遇到 `ENOENT` 时检查后台的 `PATH`。后台直接运行 `dws.exe`，也支持通过 npm 的 `dws.cmd` 定位安装包内的原生程序。

## 消息收发

可选微信通道接入后，钉钉继续使用原 Stream 确认和发送逻辑。钉钉不刷新微信回复窗口，不参与待补发。历史的 `delivery_state` 保持空值。运行 `pnpm exec vitest run src/application/windowed-replies.test.ts` 核对升级前后的绑定、凭据和消息记录。该升级测试使用构造的 v1 数据库。真实旧库副本升级、收发及备份恢复见 [Issue #26](https://github.com/baiyea/session-to-bot/issues/26)。

1. **建立连接。** 请求 `POST https://api.dingtalk.com/v1.0/gateway/connections/open`，订阅 `CALLBACK /v1.0/im/bot/messages/get`。只连接钉钉子域的 `wss:` 地址，响应系统 ping，按 disconnect 指令关闭。首次连接成功后每 5 秒检查断线，避免并发重连。断开时取消在途连接，忽略旧连接的回调。
2. **解析与入库。** 只接收 `msgtype=text` 且正文非空的有效事件。保留 `conversationId`、`senderStaffId`、`msgId` 和可选的 `robotCode`。runtime 核对连接来源，dispatcher 将消息交给 SQLite，按 `(robot_id, message_id)` 去重。
3. **确认接收。** 有效消息在入库成功后用帧头 `headers.messageId` 确认。业务去重用正文 `msgId`，两者不可互换。入库失败不确认，等待平台重投。无法解析或不支持的回调正文跳过并确认。确认不代表 Agent 已完成。
4. **回复原聊天。** 通过 `POST /v1.0/oauth2/accessToken` 获取令牌，缓存到到期前 60 秒。使用 `sampleText` 和原事件的 `robotCode`，缺省时用 App Key。两类请求均发往 `https://api.dingtalk.com`。

| `conversationType` | 回包接口 | 目标字段 |
| --- | --- | --- |
| `1` 单聊 | `/v1.0/robot/oToMessages/batchSend` | `userIds: [senderStaffId]` |
| `2` 群聊 | `/v1.0/robot/groupMessages/send` | `openConversationId: conversationId` |

按 Unicode 码点分段，每段最多 3000 个 UTF-8 字节。每段获取令牌前后都检查 `isCurrent()`。只有返回 `processQueryKey`、未明确失败且无无效或限流收件人时，才调用 `onSent` 记录该段。中途失败保留已提交分段，不盲目重发。平台确认提交后，仍需在原聊天核对实际送达。

升级暂停期间，新的有效 Stream 消息会被拒绝入库，回调不确认，平台可重投。已经开始的任务或回复分段可完成当前操作，已入库的待执行任务和待发送结果在升级退出后继续保留。暂停前发起的保存或重连即使在暂停后完成，新消息仍不入库。排空超时恢复原连接并继续处理。候选版本通过健康检查时尚未连接钉钉。

## 验证

在仓库根目录运行以下命令。单元测试使用模拟 Stream、HTTP 和 DWS，无需真实机器人。

```sh
pnpm exec vitest run src/channels/dingtalk src/application/{dispatcher,runtime}.test.ts src/infrastructure/ipc/control.test.ts
pnpm run check:boundaries
pnpm run typecheck
```

修改注册、绑定、事务或调度时再运行 `pnpm test`。重点覆盖错误凭据、注册取消、名称不匹配、入库失败不确认、重复事件、断线重连、多字节分段、绑定变更和部分回包失败。

### 真实单聊验收

Windows 安装版在配置机器人前先验证管理页与 CLI 连接同一个后台。CI 的[安装验证](../../../scripts/verification/windows-setup.ps1)用隔离目录登录管理页，核对状态、版本和 PID，无需钉钉凭据。渠道绑定、Stream 和回包行为保持不变。

1. 获得发送授权后，选专用机器人和会话。用 `status --json` 查看后台 PID 和连接状态，按 PID 核对进程入口，在管理页核对机器人、Agent 和会话 ID。隔离的 `SESSION_TO_BOT_HOME` 只隔离本机数据，不能防止两个后台同时连接同一 App Key。切换实例前确认没有在途任务。
2. 在目标组织用 `dws chat +bot-find` 找到唯一机器人。以用户身份向其 `openDingTalkId` 发一条带随机编号的文本，例如「STB-IN-12345678 请把 IN 改成 OUT，只回复完整编号，无需使用工具」。发送状态未知时先查原单聊，不重复提交。
3. 核对原单聊输入 ID 与 Stream 的 `msgId` 一致，SQLite 只有一笔完成投递。核对绑定会话的同轮最终回复和 `robot_messages` 已提交分段，再用 `dws chat +chat-messages` 从原单聊读回同一编号。Codex 桌面共享另按 `clientUserMessageId` 核对轮次。验证窗口自动更新需观察原窗口。
4. 记录实际覆盖的 Agent、平台和聊天类型。恢复临时调整的桥接状态，保留绑定和历史。单聊通过后，群聊仍需单独验收。
