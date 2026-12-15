# 飞书渠道开发指南

## 同步更新规则

修改 `src/channels/feishu/` 的实现或测试，或在其他目录改动飞书接入、绑定、收发或验收时，必须先阅读本文件和[根目录开发指南](../../../AGENTS.md)，并在同一次改动中同步更新本文件。

- 对照代码差异更新接口、字段、权限、错误处理和验证步骤。仅重构或补测试时，写明保持不变的行为和验证方法。
- 共用逻辑影响钉钉时，同时更新钉钉渠道指南。架构或消息流变化时同步更新根目录的两张图。
- 用户操作变化时更新 [README](../../../README.md)。管理页改动遵循[原型与开发清单规则](../../../docs/design/AGENTS.md)。实机结果另记入[验收记录](../../../docs/verification/feishu-win.md)，区分模拟、隔离实例和日常安装版。

## 接入边界

支持中国大陆飞书企业自建应用。应用可用范围和群成员由飞书管理，本机不设发送人或群白名单。一个机器人绑定一个已有 Codex 或 Claude Code 会话。单聊与各群共享原会话上下文和本机执行权限，群回复对群成员可见。绑定前核对应用范围、群成员、Agent、会话 ID 和项目目录。

1. 扫码使用 `registerApp`，设置 `createOnly: true` 和 `addons.preset: false`。用户在手机飞书核对组织、名称和权限后亲自确认。
2. 需启用机器人、通过长连接订阅 `im.message.receive_v1`，按组织要求完成发布或审批。无需公网回调地址、飞书 CLI 或个人登录态。

| 应用身份权限 | 用途 |
| --- | --- |
| `im:message.p2p_msg:readonly` | 接收用户单聊 |
| `im:message.group_at_msg:readonly` | 接收群内用户 @ 机器人 |
| `im:message:send_as_bot` | 以机器人身份回复 |

不申请全群消息、通讯录或个人身份权限。二维码地址仅允许 `https://open.feishu.cn` 和 `https://accounts.feishu.cn` 两个来源，禁止夹带用户名或密码。获取二维码限时 15 秒，有效期取平台返回值，最长 1 小时。取消或过期后丢弃迟到回执。

扫码回执的 `client_id` 和 `client_secret` 映射为内部字段 `appKey` 和 `appSecret`。App ID 为 `cli_` 加 16 位十六进制字符。按通道和 App ID 的 SHA-256 摘要识别账号，绑定使用本机 `robotId`。邀请和待保存回执必须保留原通道。切换通道前先取消申请或处理回执，禁止串用凭据。

1. **连接和身份。** HTTP 请求固定发往 `https://open.feishu.cn`，拒绝重定向。通过 `/open-apis/auth/v3/tenant_access_token/internal` 获取令牌，缓存到到期前 60 秒。通过 `/open-apis/bot/v3/info` 读取名称和机器人 `open_id`。缺少有效机器人 ID 时拒绝群消息。
2. **连接状态。** 向 `/callback/ws/endpoint` 请求网关，只接受飞书子域的安全 WebSocket 地址。首次连接最长 20 秒，收到 `onReady` 才标为在线。重试不打断已在线的机器人。关闭后拒绝旧连接的迟到事件。
3. **筛选。** 校验 `app_id`、真人发送人、聊天 ID、消息 ID 和非空文本。单聊接受 `p2p`。群聊仅在 `mentions[].id.open_id` 匹配本机器人且正文含对应占位符时接受，只移除匹配的占位符。普通群消息、仅 @ 他人或所有人、机器人消息和附件不触发任务。
4. **原路回复。** `ReplyTarget.id` 使用原 `message_id`。调用 `POST /open-apis/im/v1/messages/{message_id}/reply`，有 `thread_id` 时设置 `reply_in_thread`。禁止改用聊天 ID 或向别处补发。按 Unicode 码点切分，每段最多 3000 个 UTF-8 字节，取令牌前后均复核绑定和连接。
5. **记录结果。** HTTP 成功、业务码为 0 且返回有效的 `data.message_id`，才调用 `onSent` 记录该段。消息历史不单独保存回复 ID。中途解绑或发送结果不明时停止后续分段，保留已确认的内容，不盲目重发。

## 打包与验证

SDK 和 esbuild 是构建依赖。只在后台首次扫码或建立飞书连接时动态导入 `./sdk.js`。托盘、管理页和仅使用钉钉的后台不应加载 SDK。升级依赖或改动打包时，检查产物含精简模块和 `LICENSES.txt`，可脱离完整 SDK 运行，不含完整 API 客户端、类型声明或构建工具。

## stb 首版

修改本渠道或共用接入、收发和验收行为时同步更新本指南。按 channels/index.ts 手动注册，schema.ts 声明输入，auth.ts 处理授权，connection.ts 包装协议连接。授权独立于绑定，凭据在用户专用配置明文保存，严禁打印。接收回调转交后即可确认，不等历史写入或 Agent。每次投递独立处理，发送上下文随调用传入。只记录提交成功的分段，失败或未知停止，不补发。用 pnpm exec vitest run src/channels src/agents 离线验证。真实扫码与收发另需授权。

管理后台默认不上线。只有开启桥接并存在绑定时创建连接。解绑先使旧代次失效，更新凭据须匹配原账户。用 core/backend 的 robots 和 bind 测试验证。

验证 bridge.test.ts 的在途换绑、重复并发和部分提交。入站历史异常不阻断转发，重启不恢复任务。

管理页按公开字段或扫码步骤接入，保存成功后独立绑定。通过 scripts/verification/desktop.py 的模拟渠道验证绑定冲突和解绑后的历史查询。

断线重连后增加连接代次，阻止旧调用使用新连接提交。见[首版离线验收](../../../docs/verification/stb-first.md)。

## 客户端整包更新

检查和下载期间按原协议收发。安装交接通过后台的在途计数核对已接收消息、Agent 调用、原路回复和历史写入，忙时延期。空闲时先使当前连接失效并断开，再退出后台。升级和回滚后由用户主动启动桥接。用 `src/core/backend/ipc/control.test.ts` 验证忙时延期、恢复空闲后退出和候选后台禁止收件。
