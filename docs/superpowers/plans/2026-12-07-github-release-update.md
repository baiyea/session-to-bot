# SessionToBot 整包更新实施计划

> 实施者按任务逐项记录结果。个人执行使用 superpowers:executing-plans，分工执行使用 superpowers:subagent-driven-development。每项以对应测试和可审核的 diff 结束，提交、推送及发布另按用户授权。

**目标**　客户端通过托盘自动检查稳定版本，安全下载和安装与当前安装方式匹配的完整包；macOS 和 Windows 分别原生构建，统一生成签名版本索引。

**架构**　沿用 `stb` 的配置文件和 JSONL 历史。更新器在 `src/tray/update/`，安装助手独立运行。详见[已确认的设计](../specs/2026-12-07-github-file-update-design.md)。

## 实施顺序

1. 在 `release-index.ts` 校验 Ed25519 签名、仓库、版本、`stb-jsonl-v1` 数据格式及三个整包的名称、大小和 SHA-256。用 `release-index.test.ts` 验证拒绝非法索引。
2. 在 `download.ts` 实现索引请求的一次代理回退。整包只从 GitHub 直接下载一次，先复验整包缓存，再决定是否下载。用 `download.test.ts` 核对超时、中断清理、并发及缓存。
3. 在 `src/tray/main.ts` 接入启动检查和退出取消。由 `update/menu.ts` 每 6 小时检查，交给 `src/tray/menu.ts` 展示当前版本、新版号和唯一的「立即更新」操作。用菜单测试覆盖弱网和重复点击。
4. 用安装锁及鉴权 IPC 检查后台空闲状态。安装助手替换程序，候选后台只读检查配置，失败回滚程序和安装信息。测试恢复后配置、控制密钥和聊天历史不变，并检查手动启动桥接。
5. macOS 和 Windows 从同一标签原生构建并分别验收。由 `scripts/verification/release.mjs` 在草稿任务中汇总三个包和签名索引。任一平台缺包时停止发布。

## 验收

运行模块边界、类型检查、ESLint、Vitest、Node 和 Web 构建。使用 `scripts/verification/update-native.mjs` 分平台验证签名索引、下载中断、缓存复用、程序替换与回滚。实际完成范围见[验收记录](../../verification/github-release-update.md)，正式发布步骤见[发版流程](../../github-pr.md#5-按版本发布)。
