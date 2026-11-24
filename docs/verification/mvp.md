# Session to Bot 首版验证

日期 2026-11-24。开发机为 Apple Silicon macOS，运行 Node.js 24.22.3、npm 11.21.3。

| 验证 | 结果 |
| --- | --- |
| 自动化测试 | 27 项通过。覆盖 SQLite 去重、同会话串行、群成员授权、换绑后禁止继续发送、停桥、恢复、本机 IPC、管理鉴权和平台启动命令。 |
| 构建 | `npm ci`、`npm run typecheck`、`npm run build:node` 和 `npm run build:web` 通过。 |
| 桌面安装产物 | macOS arm64 DMG 挂载、复制和临时签名校验通过。运行副本启动原生托盘进程和打包内 CLI，验证后台就绪、静态资源、一次性登录、鉴权状态、停桥后继续访问管理页及退出清理。 |
| 浏览器流程 | 在 Chromium 使用隔离测试数据验证新增机器人、测试连接、启停、群聊授权、绑定、模拟收发和解绑。截图数据来自测试替身。 |
| macOS Keychain | 独立的测试凭据完成写入、读取和清理。 |
| Codex App Server | 本机 App Server 可以列出历史会话。用 Codex CLI 创建的测试会话续接同一 ID，并返回只有原会话知道的测试词。Codex 桌面客户端创建的会话待验，当前桌面操作工具无法访问该客户端。 |
| 钉钉 | 模拟事件覆盖持久化后确认、失败重投和原单聊或群聊目标。DevOps 测试机器人已通过真实单聊闭环，群聊待验。 |
| Windows | 在 macOS 交叉生成 Windows x64 便携 ZIP，核对了 ZIP 完整性、x64 GUI 启动器、SEA 数据和平台依赖。当前无 Windows 实机，双击启动、控制台闪窗、默认浏览器和 Credential Manager 待验。 |

## 产物

- `session-to-bot-0.1.0-darwin-arm64.dmg` · SHA-256 `ebef4c6679b0cfd2350d0e6c8e295b0ccdf79d4be8ac3981e5e2ef46c877aa88`
- `session-to-bot-0.1.0-win32-x64.zip` · SHA-256 `94578f9e122d9d7b3c141a72ceaa1289f5631023a88429b320cfdf1c9d11e087`

## DevOps 真实单聊验收

2026-11-24 10:28（北京时间），「会话桥接验收」机器人版本 `1.0.0` 已发布，应用仅对测试账号可见。DWS 确认测试消息送达机器人，本机 Stream 收到消息，经桥接服务续接由 Codex CLI 创建的已有测试会话，并把原会话保存的验收词 `cobalt-violet-7421` 发回原单聊。DWS 回读同一聊天中的测试请求和机器人答复，发送与回复时间分别为 10:28:38 和 10:28:46。

## 待验的真实收发

先在 Codex 桌面创建测试会话，留下一条仅该会话可知的测试信息并等它空闲。使用真实钉钉机器人从单聊和群聊各请求一次该信息，核对回复和会话 ID。关闭实际管理页后再发一条消息。Windows 从解压后的桌面入口重复该流程。
