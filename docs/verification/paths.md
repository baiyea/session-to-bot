# 跨平台路径验证

路径按来源解释。环境变量、RPC 和 SQLite 中的字符串在使用边界校验。IPC 地址算法和数据库中的原始 cwd 保持不变。

```mermaid
flowchart TD
    Input["原始字段"] --> Mac["macOS 权限记录"]
    Input --> Local["本机文件或工作目录"]
    Input --> Other["IPC 地址或命令名"]
    Mac --> Posix["PosixPath · 校验父目录和名称"]
    Local --> Native["NativePath · 按本机规则解析"]
    Native --> Source["导入源 · 解析真实路径，确认属于原会话目录"]
    Native --> Target["快照目标 · 逐级检查目录，拒绝链接"]
    Other --> Adapter["由对应的平台模块处理"]
```

## 开发约定

- [路径 API](../../src/lib/path.ts) 的两个构造器均要求绝对路径。Windows 本机路径须带盘符或 UNC 共享名。POSIX 权限路径须采用规范写法。拼接时逐个传入名称，不能包含目录分隔符、盘符或父目录引用。
- 子路径函数按路径段判断，根目录本身不算子项。文件读写经 [本机 IO 接口](../../src/lib/fs.ts)。判断现有文件的实际归属时，须先对根和候选路径调用 realpath。导入快照时对目标目录逐级调用 lstat。这些检查不保证文件系统在检查和使用之间保持不变。
- [ESLint](../../eslint.config.mjs) 检查业务源码的路径导入、类型断言和带路径类型的 startsWith。命令查找、浏览器启动、SEA 入口和 IPC 保留各自的平台适配。测试夹具和打包脚本可以直接使用 Node API。
- `pnpm run typecheck` 会编译[路径类型反例](../../tests/path-types.ts)，不会执行其中的 IO 调用。

## 本机与 CI

开发依赖安装完成后，`prepare` 会配置本仓库的 Husky 钩子。运行 `git config --local --get core.hooksPath` 应显示 `.husky/_`。如果安装时使用了 `--ignore-scripts`，可以手动运行 `pnpm run prepare`。Git 所在环境须能找到项目指定的 Node.js 和 pnpm。

```mermaid
flowchart LR
    Commit["提交 · pre-commit"] --> Staged["暂存源码 · 路径 lint"]
    Staged --> Format["Prettier 格式化后重新暂存"]
    Format --> Push["推送 · pre-push"]
    Push --> Local["当前平台 · 类型检查、全量 lint 和 Vitest"]
    Local --> PR["PR · Windows 和 macOS 分别复查并构建"]
```

提交时，`src` 下暂存的 TS、TSX 和 CTS 文件先运行 ESLint，再由 Prettier 格式化。路径违规需手动修正。测试文件跳过路径 lint，仍会格式化，包括 `tests` 下的 TS 文件。

lint-staged 会暂时隐藏同一文件中未暂存的修改，格式化整个暂存版本并重新暂存，再恢复未暂存的修改。首次提交旧文件可能产生较多排版差异。若恢复时发生冲突，请检查钩子输出和暂存区。[Prettier 配置](../../.prettierrc.json) 启用分号，目标行宽为 100 列。格式化会统一使用 LF，包括原本采用 CRLF 的文件。

手动运行时指定文件或带引号的 glob。第一条命令只检查，第二条会改写指定文件的工作区内容。

```sh
pnpm run format:check src/lib/path.ts
pnpm run format src/lib/path.ts
```

推送时检查当前工作目录，包括未提交的修改。CI 对 PR 版本独立运行检查。推送和 CI 均不要求所有历史源码已格式化。

紧急情况使用 `--no-verify` 或 `HUSKY=0` 时，请在 PR 描述中注明跳过了哪项检查、原因和补验结果。要阻止未通过检查的 PR 合并，仓库管理员须在目标分支规则中将两个平台的检查设为必需。

```sh
pnpm run lint
pnpm run typecheck
pnpm test
pnpm run build:node
pnpm run build:web
```

Windows 必跑目录联接（junction）用例。仅当创建普通文件或目录符号链接返回 `EPERM` 时，本机可跳过该项。运行 `pnpm test project-agent --reporter=verbose` 可查看跳过原因。创建成功后，任何导入或断言错误都会使测试失败。

托管 CI 设置 `STB_REQUIRE_SYMLINKS=1`，两类符号链接都必须创建成功。macOS 始终严格执行。项目导入测试使用临时文件和模拟 Codex RPC，不连接日常机器人。
