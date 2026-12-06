# Windows x64 正式安装包覆盖升级验证

2026-12-06 在当前 Windows 账号原安装目录运行两个正式安装包，参数均为 /S。保留新版 0.1.2，修复提交 b04e66b。未创建或切换账号。日常后台测试前已停止，测试后保持停止。

新版以旧版 ZIP 为底包，仅替换重新编译的 Claude 模块，保留安装版已有的名称查询等功能。该安装包包含本地工作区的其他改动，无法仅从提交 b04e66b 复现。安装包和应用均未签名。

## 安装和数据

| 安装顺序 | 正式 Setup SHA-256 | 退出码 | 与对应 ZIP 一致的文件数 |
|---|---|---:|---:|
| 旧版 | 0119f93363c4879d30ad4e1ce4e3c2c7c4b0eb199663f454787f2823d1762cbf | 0 | 1854 |
| 新版 | f40ee25008ff5381a1ec9d791c260398c9c6dcb07df29ed4b81b47351aa9b589 | 0 | 1854 |

两次安装后均只读核对日常 SQLite，全部表与备份逐项一致，完整性和外键检查通过。两个机器人、两个绑定、9 条已完成任务和 18 条历史完整保留。Codex 当前绑定 2 条、旧绑定 8 条，Claude Code 当前绑定 8 条。凭据密文、密钥和组织配置一致，两套凭据在副本中均可解密。原注册表安装记录及快捷方式属性一致。新版在 Claude 配置路径无效时仍可启动并列出 Codex 会话。

## 中断恢复

日常实例没有在途任务。以下场景用正式安装版的可执行程序、调度器、存储和适配器，分别在独立数据库副本中运行。外部队列、Claude CLI 执行和钉钉发送采用模拟接口。旧版进程在指定位置退出，覆盖升级后重放同一消息，恢复后再次启动并重放，核对跨进程调用次数、关联 ID 和消息行数。未向真实机器人发送消息。

| Agent | 中断位置 | 最终状态 | 累计执行 | 累计发送尝试 |
|---|---|---|---:|---:|
| codex | pending | completed | 1 | 1 |
| codex | executing | completed | 1 | 1 |
| codex | reply_ready | completed | 1 | 1 |
| codex | sending | uncertain | 1 | 1 |
| codex | cancelling | withdrawn | 1 | 0 |
| claude | pending | completed | 1 | 1 |
| claude | executing | uncertain | 1 | 1 |
| claude | reply_ready | completed | 1 | 1 |
| claude | sending | uncertain | 1 | 1 |
| claude | cancelling | uncertain | 1 | 0 |
| codex | queued | completed | 1 | 1 |

11 组均无重复执行或重复回包。发送中断后标为 uncertain，不补发。Claude 执行中断仅发一次核查提示。取消任务没有回包。
