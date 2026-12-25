# 微信 ClawBot / iLink 开发指南

微信默认关闭。在后台启动前显式设置 `SESSION_TO_BOT_WEIXIN=1` 才装配此通道。仅支持本人扫码和单聊文本。无需安装 OpenClaw 网关。旧环境变量 `SESSION_TO_BOT_WEIXIN_APP_ID` 不再启用渠道。腾讯插件自行设置应用身份，SessionToBot 不覆盖请求头。内部测试通过不代表平台许可公开分发。

## 协议与身份

锁定 [腾讯插件 2.4.10](https://www.npmjs.com/package/@tencent-weixin/openclaw-weixin/v/2.4.10)。以发布包中的 `dist/src/auth/login-qr.js`、`dist/src/api/api.js` 和 `src/api/types.ts` 为实现依据。[上游协议说明](https://github.com/Tencent/openclaw-weixin/blob/ffc7ae1686e84da944579af37f4fbef522183688/docs/protocol_zh_CN.md)对应较新代码，不能用来推断当前插件行为或平台准入。

- `http.ts` 仅请求 `https://ilinkai.weixin.qq.com`，拒绝 HTTP 跳转及其他 API 地址。腾讯模块生成版本头和应用 ID，鉴权请求的 `bot_agent` 标识 SessionToBot。每次调用独立注入受限 fetch，禁止全局替换。使用每次调用的取消信号和发送前检查。
- `provisioning.ts` 发起本人绑定，不上传已有 token。展示 `qrcode_img_content`，用独立的 `qrcode` 查状态。展示地址只接受 `weixin.qq.com`、`liteapp.weixin.qq.com`、`ilinkai.weixin.qq.com` 的 HTTPS 链接。跨域路由、已绑定但未发凭据、PIN 被锁及不完整回执均结束本次接入。二维码过期后由用户重新发起。
- 平台要求验证码时，只接收当前扫码请求的 1 至 12 位数字，用于下一次状态查询。取消或到期后废弃。不得记录扫码链接、请求 URL、PIN、响应正文、token、游标或回复凭据。
- `adapter.ts` 用应用 ID、机器人 ID 和扫码人 ID 三元组的 SHA-256 作为身份指纹。刷新 token 不改变身份。应用、机器人或扫码人变化后，旧授权、绑定不可沿用。保存和连接都要求应用 ID 与当前配置完全一致。

## 收件和回复

1. `connect` 启动长轮询。收到可解析的成功响应后才显示在线。临时故障退避重试。HTTP 401/403 或业务码 `-14` 停止该连接，提示重新扫码。
2. 只接受明确来自扫码人且发给本机器人的单条文本。忽略群、聊天室、混合媒体、删除或生成中的消息。要求有效的正 uint64 消息 ID、回复凭据和平台毫秒时间。平台时间比本机快 5 秒以内时取本机时间，避免延长回复窗口。快超过 5 秒、缺失字段或已满 90 天的消息一律拒绝。使用 Node 24 的 JSON 数字原文保留 ID 精度。
3. 整批转交后保存非空游标，失败或停止时保留旧游标。
4. 渠道按本次有效入站的时间计算 24 小时上限。每段最多 3000 UTF-8 字节。调用 HTTP 前即时执行后台提供的绑定、连接和窗口检查。每次只发送一段，只能发给原单聊本人并携带对应的回复凭据。
5. HTTP 成功、无冲突错误且满足下列任一条件时，只调用一次 `onSent`。条件为数值 `ret: 0`，或缺少 `ret` 但有有效的非零 uint64 `message_id`。插件无损解析大整数。非零或类型错误的业务码、明确错误信息优先于消息 ID。请求超时、缺少回执及单独的 `ret: -2` 均不能证明未提交。适配器不重试。平台确认提交后仍需在手机上核对实际送达。

## 构建与升级

[构建脚本](../../../scripts/bundle-weixin.ts)从锁定的 npm 包导出取码、扫码状态、收件与发送函数。账号配置、终端交互和日志由本机替代，避免读取其他账号、上传本地令牌或记录验证码。插件的 OpenClaw peer 依赖仅对此包排除。构建产物是 `dist/channels/weixin/tencent.mjs` 和 MIT 许可证。内部函数及元数据读取方式可能随升级变化，更换版本前必须复查构建脚本和离线测试。

同一应用、机器人和本人身份仍使用原绑定。其他应用 ID 的旧授权不能自动转换，需解绑并重新扫码。历史已记为未知的段保持原样，不回填、不重发。

## stb 首版

修改本渠道或共用接入、收发和验收行为时同步更新本指南。按 channels/index.ts 手动注册，schema.ts 声明输入，auth.ts 处理授权，connection.ts 包装协议连接。授权独立于绑定，凭据在用户专用配置明文保存，严禁打印。接收回调转交后即可确认，不等历史写入或 Agent。每次投递独立处理，发送上下文随调用传入。只记录提交成功的分段，失败或未知停止，不补发。用 pnpm exec vitest run src/channels src/agents 离线验证。真实扫码与收发另需授权。

macOS 安装版正常启动时自动请求启动桥接并打开管理页，已绑定的机器人随桥接连接。再次双击运行中的应用只打开管理页，手动停止后保持停止。更新助手重启时不自动连接。用空数据目录运行 `scripts/verification/package.py` 验证启动和再次打开。

只有开启桥接并存在绑定时创建连接。解绑先使旧代次失效，更新凭据须匹配原账户。用 core/backend 的 robots 和 bind 测试验证。

验证 bridge.test.ts 的在途换绑、重复并发和部分提交。入站历史异常不阻断转发，重启不恢复任务。

正式管理页按 `setup: qr` 提供本人扫码与按需验证码，不声明 `webAuth`，不使用手动凭据测试。机器人响应不提供 `appId`，详情省略 AppID 行。禁止以插件身份、扫码人 ID、账户摘要或令牌代替。公开描述的 `bindingHint` 用于创建并绑定、选中已有机器人和查看会话详情，提示仅扫码本人文字单聊，并沿用原会话上下文和本机执行权限。

用 `scripts/verification/desktop.py` 验证模拟扫码的验证码流程、切换绑定候选时的使用范围说明、已绑定会话详情和 AppID 省略。用 `python3 docs/design/prototype/verify.py` 验证离线原型的对应视图和模拟验证码。

管理页「更多操作 → 机器人历史」按机器人读取跨绑定记录。创建成功后若绑定失败，只刷新并重试绑定，避免重复创建。扫码确认后若明确返回 `config_write_failed`，后台仅在原授权有效期内将回执保存在内存中。点击「重试保存」用原票据调用 `auth.status`，仅重试本机保存，成功、取消或过期即丢弃回执。用 `src/core/backend/robots.test.ts` 验证。

从机器人列表创建只保存。从会话创建后另行绑定，`expectedCwd` 携带确认时的目录，目录变化或会话变为忙碌、不可用时拒绝新绑定。管理页按 `robotId` 和当前 `bindingId` 在分页前过滤对话，解绑和重绑均保留旧 JSONL。按机器人查询全部历史的行为不变，入站有效期和回复窗口不影响历史保留。使用 `src/channels/index.test.ts`、`src/core/backend/bind.test.ts`、`storage/messages.test.ts` 与 `scripts/verification/desktop.py` 的模拟渠道验证。

断线重连后增加连接代次，阻止旧调用使用新连接提交。见[首版离线验收](../../../docs/verification/stb-first.md)。

## 客户端整包更新

检查和下载期间按原协议收发。安装交接通过后台的在途计数核对已接收消息、Agent 调用、原路回复和历史写入，忙时延期。空闲时先使当前连接失效并断开，再退出后台。升级和回滚后由用户主动启动桥接。用 `src/core/backend/ipc/control.test.ts` 验证忙时延期、恢复空闲后退出和候选后台禁止收件。
