# 单份 Node.js 安装包验收

2026-12-03，版本 0.1.0，macOS ARM64 构建。Node.js 24.22.3，npm 11.21.3。应用继续使用 TypeScript 和 Node.js，未增加构建工具或运行时依赖。

## 实测体积

单位为 MiB。解压后按包内文件字节数合计。百分比按安装包原始字节数计算。

| 产物 | 原版 | 单份 Node.js | 再移除 Sharp / libvips | 安装包降幅 |
|---|---:|---:|---:|---:|
| macOS ARM64 DMG | 97.55 | 56.14 | 47.74 | 51.06% |
| Windows x64 ZIP | 81.50 | 48.02 | 39.69 | 51.30% |
| macOS 解压后 | 271.67 | 154.77 | 136.44 | — |
| Windows 解压后 | 221.02 | 131.43 | 111.38 | — |

原版保存在 `release/archive/before-single-node-2026-12-03/`。最终产物及 SHA-256 文件在 `release/`。两轮优化均保留原来的压缩格式。

## 实现与验证

[桌面入口](../../src/tray/launch.cts)不带脚本参数时打开托盘。CLI 和子进程通过同一个 Node.js SEA 可执行文件运行脚本。CLI 入口路径不变，包内原来的独立 `runtime/node` 不再提供。

管理页直接显示静态图标和二维码。[Next.js 配置](../../src/web/next.config.ts)关闭图片优化，[打包脚本](../../scripts/package.ts)移除可选的 Sharp / libvips。开发环境中 Next.js 仍可安装这些可选依赖。若以后启用服务端图片转换，需要重新评估打包依赖。

在临时源码副本执行 `npm run test:e2e`，114 项 Vitest 测试、类型检查、两项构建和四种桌面宽度的浏览器回归通过。复用这两项构建制作最终包。两端通过 SHA-256 和包内容检查。

从只读 DMG 启动原生托盘，检查辅助进程退出后入口正常退出。在空配置下启动后台，确认 CLI 提示先添加机器人。使用包内运行时、代码和 Web 服务再跑桌面回归，图标和二维码解码成功，图片优化接口返回 404。包内回归使用隔离 SQLite、模拟平台和 Agent，未向真实聊天发消息。

Mac 应用通过本地签名校验，未经 Apple 公证。Windows ZIP 校验了完整性、x64 文件、GUI 子系统和 CLI 路径，未实机运行。建议在 Windows 复测托盘、命令行输出和退出码。

## 复核最终包

从仓库根目录执行。先只读挂载 DMG，再将实际挂载路径传给[包验证脚本](../../scripts/verification/package.py)。Mac 测试会短暂启动一个隔离的托盘进程。

```sh
(cd release && shasum -a 256 -c *.sha256)
hdiutil attach -readonly -nobrowse release/session-to-bot-0.1.0-darwin-arm64.dmg
python3 scripts/verification/package.py /Volumes/SessionToBot/SessionToBot.app
hdiutil detach /Volumes/SessionToBot
python3 scripts/verification/package.py release/session-to-bot-0.1.0-win32-x64.zip
```
