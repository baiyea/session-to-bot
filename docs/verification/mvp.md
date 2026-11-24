# Session to Bot 首版验证

日期 2026-11-24。开发机为 Apple Silicon macOS 26.4.1（25E253），运行 Node.js 24.22.3、npm 11.21.3。

| 验证 | 结果 |
| --- | --- |
| 自动化测试 | 27 项通过。覆盖 SQLite 去重、同会话串行、群成员授权、换绑后禁止继续发送、停桥、恢复、本机 IPC、管理鉴权和平台启动命令。 |
| 构建 | `npm ci`、`npm run typecheck`、`npm run build:node` 和 `npm run build:web` 通过。 |
| 桌面安装产物 | macOS arm64 DMG 挂载、复制、SHA-256 和临时签名校验通过。运行副本启动了原生托盘进程和包内 CLI。复测修复了 Next.js 在已签名应用内写入缓存的问题，首次访问和 Chromium 操作后均通过 `codesign --verify --deep --strict`。 |
| 浏览器流程 | 安装版的浏览器启动函数打开了系统默认 Edge，显示已连接机器人和绑定。用管理页完成实际群聊绑定、发起成员选择和停桥，用包内 CLI 完成单聊绑定。一次性登录、鉴权、静态资源及退出后的管理服务关闭也已验证。托盘菜单实际点按待验。 |
| macOS Keychain | 独立的测试凭据完成写入、读取和清理。 |
| Codex App Server | 本机 App Server 可以列出并绑定指定的 Codex Desktop 测试会话。用 Codex CLI 创建的测试会话已验证同 ID 续接。 |
| 钉钉 | 安装版连接了 DevOps 机器人「会话桥接验收」的真实 Stream，收到了单聊和「AI对接群」的真实消息。 |
| Windows | 在 macOS 交叉生成 Windows x64 便携 ZIP，核对了 ZIP 完整性、x64 GUI 启动器、SEA 数据和平台依赖。当前无 Windows 实机，双击启动、控制台闪窗、默认浏览器和 Credential Manager 待验。 |

## 产物

- `session-to-bot-0.1.0-darwin-arm64.dmg` · SHA-256 `a360c38ed681318a5470166228a16455f3985173508f0bdf55ba6cc2bfe95872`
- `session-to-bot-0.1.0-win32-x64.zip` · SHA-256 `94578f9e122d9d7b3c141a72ceaa1289f5631023a88429b320cfdf1c9d11e087`

## DevOps 真实单聊验收

2026-11-24 10:28（北京时间），「会话桥接验收」机器人版本 `1.0.0` 已发布，应用仅对测试账号可见。DWS 确认测试消息送达机器人，本机 Stream 收到消息，经桥接服务续接由 Codex CLI 创建的已有测试会话，并把原会话保存的验收词 `cobalt-violet-7421` 发回原单聊。DWS 回读同一聊天中的测试请求和机器人答复，发送与回复时间分别为 10:28:38 和 10:28:46。

## macOS 安装版复测

- 使用 DevOps 测试群「AI对接群」，群中唯一人类成员是当前测试账号。测试机器人已在群。DWS 回执和安装版 SQLite 投递记录确认单聊和群聊消息到达。
- 在隔离的安装版数据目录解绑单聊，并在群聊绑定中临时用合成成员替换授权名单。原测试账号发出的两条真实消息均记录为 `ignored`，没有关联 Codex 会话。测试后恢复了绑定。
- 管理页停桥后仍可访问。停桥期间钉钉确认送达的测试消息未进入桥接队列。退出后 Web 端口和控制 socket 均不可用。关闭浏览器后，用安装包内的 CLI 重启，确认原机器人重新连接且两条绑定恢复。
- 保持浏览器关闭，临时使用先前由 CLI 创建的测试会话验证实际回复。群聊和单聊均通过安装版桥接读取同一会话原有的 `cobalt-violet-7421`。SQLite 记录均为 `completed`，DWS 分别在 11:10:01 和 11:10:59 从原聊天回读到机器人回复。之后恢复指定桌面会话的绑定。
- Codex Desktop 提供的测试会话可从管理页选中，桌面接口显示空闲。同一 ID 通过 App Server 的 `thread/resume` 时返回 `already has an active writer`，本机确认锁由 Codex Desktop 的后台进程持有。
