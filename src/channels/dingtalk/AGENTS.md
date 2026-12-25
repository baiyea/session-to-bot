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

公开渠道描述的 `bindingHint` 用于创建并绑定、选择已有机器人和查看会话详情，提示共享原会话上下文与本机执行权限及群回复可见性。接入和编辑均保留手动凭据测试。详情显示自动重连进度或连接失败提示。桥接运行且有失败项时，桥接菜单的「重试所有失败的连接」只重新建立失败的连接，保留自动重连中的连接和绑定。用 `scripts/verification/desktop.py` 的模拟连接验证。

管理页「更多操作 → 机器人历史」按机器人读取跨绑定记录。创建成功后若绑定失败，只刷新并重试绑定，避免重复创建。

从机器人列表创建只保存。从会话创建后另行绑定，`expectedCwd` 携带确认时的目录，目录变化或会话变为忙碌、不可用时拒绝新绑定。管理页预览和只读对话按 `robotId` 和 `bindingId` 在分页前过滤。解绑或重新绑定保留 JSONL，未指定绑定的查询仍返回该机器人全部历史。使用 `src/core/backend/ipc/control.test.ts`、`bind.test.ts`、`storage/messages.test.ts` 与 `scripts/verification/desktop.py` 的模拟渠道验证。

断线重连后增加连接代次，阻止旧调用使用新连接提交。见[首版离线验收](../../../docs/verification/stb-first.md)。

### Codex 分阶段回执

钉钉连接启用 `executionReceipts`，仅与提供接收回执的 Codex 适配器组合生效。有效消息先独立发起聊天回执，再立即转发给 Agent。Stream 回调确认使用原帧 ID，和聊天回执分别处理。不同消息独立转发，桥接器不安排执行顺序。

以 Desktop 确认接收本条消息的时刻开始计时。满 10 秒仍未结束时，核对本条消息的客户端标识，只从同轮已保存的公开进度提取一条可识别阶段，使用固定措辞生成摘要。缺少可识别进度或暂时读不到时，提示继续监测。拒绝转发和无法确认接收的轮次不发进度。

同轮确认完成、失败或中断时直接回复。同一检查中先处理终态。独立进程读取到 `interrupted` 且没有结束时间时继续观察。只在确认失败和结束时间并有连接失败的结构化证据时报告服务连接失败。超时保留结果未知提示，不自动重发。回执和结果每次提交前均核对原绑定、原连接代次和原聊天目标。平台确认提交的回执与结果按原规则写入历史。

用 `pnpm exec vitest run tests/codex-receipts.test.ts` 验证八种场景、10 秒边界、重试恢复与耗尽、真假中断、并发、换绑和进度防重。真实钉钉送达另行验收。

桌面设计预览另用 `python3 docs/design/prototype/verify.py` 检查手填凭据、重复应用、修改后重测、绑定冲突和解绑确认。验证窄窗口中的键盘焦点、自动重连提示与桥接菜单的失败重试。预览只操作内存示例，正式管理页的独立保存和绑定步骤仍按上文验证。

## 客户端整包更新

检查和下载期间按原协议收发。安装交接通过后台的在途计数核对已接收消息、Agent 调用、原路回复和历史写入，忙时延期。空闲时先使当前连接失效并断开，再退出后台。升级和回滚后由用户主动启动桥接。用 `src/core/backend/ipc/control.test.ts` 验证忙时延期、恢复空闲后退出和候选后台禁止收件。
