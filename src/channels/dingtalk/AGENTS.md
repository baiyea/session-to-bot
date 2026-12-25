# 钉钉渠道开发指南

## 同步更新规则

修改 `src/channels/dingtalk/` 下的实现或测试时，必须在同一次改动中同步更新本文件。其他目录的改动影响钉钉接入、绑定、收发或验收时，也适用此规则。

- 动手前阅读本文件和[根目录开发指南](../../../AGENTS.md)。按改动更新对应的接口、字段、流程、错误处理或验证步骤。
- 仅重构或补测试时，说明保持不变的行为及其验证方法。提交前对照代码差异核对文档，删除过时说明。
- 涉及用户操作时同步更新 [README](../../../README.md)。涉及管理页时另按[原型与开发清单规则](../../../docs/design/AGENTS.md)执行。

## 接入边界

SessionToBot 使用企业应用机器人。Node.js 通过钉钉 Stream 接收文本，用机器人 HTTP API 回复原聊天，无需公网回调地址。DWS 用于可选的名称查询和人工验收，日常收发不依赖 DWS 登录。

通过应用 App Key、App Secret 接入，可选填名称。先验证访问令牌。未填名称时使用 DWS 核对应用以及机器人代码。查不到名称时保留待确认名称。40000 需核对组织、应用可见性和权限。Windows 可通过 npm 的 dws.cmd 定位原生程序。配置 dws-profiles.json 时以 App Key 的 SHA-256 对应 DWS profile，不切换默认组织。

开通 Stream 和机器人发送权限后发布。群内需添加机器人并 @ 它。订阅 CALLBACK /v1.0/im/bot/messages/get，仅接受有效非空文本。响应 ping，按 disconnect 关闭，每 5 秒检查断线。用帧头 messageId 确认，正文 msgId 仅记录。通过 sampleText 回复，优先原 robotCode，缺省使用 App Key。

| `conversationType` | 回包接口 | 目标字段 |
| --- | --- | --- |
| `1` 单聊 | `/v1.0/robot/oToMessages/batchSend` | `userIds: [senderStaffId]` |
| `2` 群聊 | `/v1.0/robot/groupMessages/send` | `openConversationId: conversationId` |

按 Unicode 码点分段，每段最多 3000 个 UTF-8 字节。每段获取令牌前后都检查 `isCurrent()`。只有返回 `processQueryKey`、未明确失败且无无效或限流收件人时，才调用 `onSent` 记录该段。中途失败保留已提交分段，不盲目重发。平台确认提交后，仍需在原聊天核对实际送达。

## stb 首版

修改本渠道或共用接入、收发和验收行为时同步更新本指南。按 channels/index.ts 手动注册，schema.ts 声明输入，auth.ts 处理授权，connection.ts 包装协议连接。授权独立于绑定，凭据在用户专用配置明文保存，严禁打印。接收回调转交后即可确认，不等历史写入或 Agent。每次投递独立处理，发送上下文随调用传入。只记录提交成功的分段，失败或未知停止，不补发。用 pnpm exec vitest run src/channels src/agents 离线验证。真实扫码与收发另需授权。

macOS 安装版正常启动时自动请求启动桥接并打开管理页，已绑定的机器人随桥接连接。再次双击运行中的应用只打开管理页，手动停止后保持停止。更新助手重启时不自动连接。用空数据目录运行 `scripts/verification/package.py` 验证启动和再次打开。

只有开启桥接并存在绑定时创建连接。解绑先使旧代次失效，更新凭据须匹配原账户。用 core/backend 的 robots 和 bind 测试验证。

验证 bridge.test.ts 的在途换绑、重复并发和部分提交。入站历史异常不阻断转发，重启不恢复任务。

正式管理页按 `setup: manual` 只提供手动接入。机器人响应的 `appId` 来自渠道公开的 App Key，不返回 App Secret、令牌或账户摘要。`channel.robot.validate` 使用与保存相同的字段校验和身份检查，成功只返回空值，不保存或启动连接。保存仍需核验，写入时再次检查账户唯一性。同一应用更名后仍返回 `duplicate`，更新时必须使用原账户。

管理页「更多操作 → 机器人历史」按机器人读取跨绑定记录。创建成功后若绑定失败，只刷新并重试绑定，避免重复创建。

从机器人列表创建只保存。从会话创建后另行绑定，`expectedCwd` 携带确认时的目录，目录变化或会话变为忙碌、不可用时拒绝新绑定。管理页预览和只读对话按 `robotId` 和 `bindingId` 在分页前过滤。解绑或重新绑定保留 JSONL，未指定绑定的查询仍返回该机器人全部历史。使用 `src/core/backend/ipc/control.test.ts`、`bind.test.ts`、`storage/messages.test.ts` 与 `scripts/verification/desktop.py` 的模拟渠道验证。

断线重连后增加连接代次，阻止旧调用使用新连接提交。见[首版离线验收](../../../docs/verification/stb-first.md)。

桌面设计预览另用 `python3 docs/design/prototype/verify.py` 检查模拟二维码过期、网页授权、凭据重测、绑定冲突及解绑确认。另检查不同高度下的左右扫码布局、手动接入测试后的焦点、重复应用提示始终可见及更改应用标识后重测。预览只操作内存示例，未调用真实渠道。正式管理页的独立保存和绑定步骤仍按上文验证。

## 客户端整包更新

检查和下载期间按原协议收发。安装交接通过后台的在途计数核对已接收消息、Agent 调用、原路回复和历史写入，忙时延期。空闲时先使当前连接失效并断开，再退出后台。升级和回滚后由用户主动启动桥接。用 `src/core/backend/ipc/control.test.ts` 验证忙时延期、恢复空闲后退出和候选后台禁止收件。
