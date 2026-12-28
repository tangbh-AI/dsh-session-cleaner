# DSH 会话清理插件

`@local/dsh-session-cleaner` 为 DeepSeek Harness（DSH）侧栏的会话菜单补上真正意义上的**永久删除会话**：不只隐藏或归档 Web 记录，也会删除该会话保存的历史、派生缓存与恢复记录。

**V2.1 已适配 DSH `0.4.0-rc.1`（`engines.dsh: ^0.4.0-rc.1`）。** 从 V2.0 起，正在打开或运行中的会话也能直接删除，不需要先退出会话或重启 DSH。

## V2.1 变更

- 改用 DSH 0.4 的正式 API `workspaceRegistry.deleteSession(sessionId)` 执行删除。由 DSH 负责持久化写入锁、停止通知、删除权限检查，以及删除会话的 **subagent 和旁支对话**；不再由插件直接操作 JSONL 路径或调用 `fs.rm`。
- 保留对已加载 Agent 的停止流程：先通过 Agent 循环自己的生命周期清理等待当前回合和日志写入器结束，再调用正式删除 API，避免被 Session 写入锁阻塞。
- 在停止运行中的会话之前先检查持久化后端的 `capabilities().delete`；不支持永久删除的后端不会被动过。子会话如果仍有父会话，也会在停止前被拒绝。
- 将 DSH 0.4 的删除错误（不支持删除、仍是别人的子会话、等待释放超时、写入占用、部分删除失败）转换成稳定的插件错误码和中文/英文提示。
- Windows 上 DSH 的 JSONL 删除会先重命名会话目录；如果杀毒软件、索引服务或备份工具短暂占用该目录，会返回 `EPERM`/`EACCES`/`EBUSY`。插件会对同一个官方删除操作做有限自动重试（累计等待 12.6 秒），而不是立即把这类瞬时失败交给用户；重试前还会保留完整的待删除成员集合，避免部分删除后漏清级联成员的缓存。
- 删除确认框会说明其子会话和旁支对话会一并删除，成功后也会报告级联删除的数量。
- 测试迁移到 0.4 的服务形状，覆盖级联、对账、Windows 瞬时失败自动重试、重试上限与错误映射，当前 27 项全部通过。

V2.0 的能力仍然保留：活跃会话可直接删除；删除当前页面后会通过 `uiWorkspace.startSession()` 离开被删视图并打开新的空白会话；清除 `dsh-session-auto-resume` 的中断恢复标记与恢复卡片。

## 使用

1. 在 DSH 侧栏找到要删除的会话。
2. 右键该会话，选择 **删除会话**（英文界面为 **Delete session**）。当前正打开的会话也可以这样删除。
3. 阅读确认对话框，点击 **永久删除**。如果会话正在运行，当前回合会被中止，插件会等待它退出后再删除；这一步可能需要一点时间。
4. 若删除的是当前主视图，界面会切到同工作区的新空白会话（或最近的会话），原来的会话行消失。

删除时会处理：

- 已加载的 Agent / Session：调用它自己的 `agentLoop.lifecycle(<session-id>)` 清理效应，取消回合、等待结束、关闭写入器，并从运行中的 Agent / Session 表摘除；
- 会话历史：调用 `workspaceRegistry.deleteSession()`，由 DSH 的持久化后端删除该会话及其级联成员的磁盘历史；
- 级联成员：DSH 一并删除该会话的 subagent 和旁支对话历史，并清理它们的工作区引用、归档和置顶记录；
- 会话投影缓存：通过 `storageDomain` 的 `session_projcache` 表删除该会话及返回的级联成员的缓存；
- 自动恢复状态：若安装了 `sessionAutoResume`，清除对应运行标记并关闭同进程的中断恢复卡片；
- 侧栏状态：对删除范围中的每个 Session 发出 `api-session/removed`，随后由 DSH 侧栏刷新。

操作有二次确认和不可撤销提示；如果日志已经删除但附属记录清理失败，插件会明确报告 `cleanup-incomplete`，可在同一进程内重试，重试仍会继续清理级联成员。

## 安全边界

- **运行中的会话会先停止再删除。** 插件通过 Agent 循环登记的 `agentLoop.lifecycle(<session-id>)` 清理效应中止当前回合，并等待它完成。若当前 DSH 版本没有可识别的生命周期函数，返回 `teardown-unavailable` 且不删除任何文件；若清理后会话仍被加载，返回 `teardown-failed`，同样不调用删除 API。
- **删除通过 DSH 官方 Workspace 服务完成。** 插件不根据客户端传来的 Session id 拼接路径，不直接 `fs.rm` 文件，也不执行 shell 命令。DSH 的 `deleteSession` 负责其自己的锁、归属和持久化细节。
- **不会删除项目文件。** 工作目录、代码文件、Git 工作树不在此插件处理范围内。
- **子会话和旁支对话随父会话删除。** 独立创建的会话和带独立日志的分叉会话不会被误删。单独删除一个仍存在父会话的 subagent 会返回 `delete-origin`；应改为删除它的父会话。
- **不会删除附件。** DSH 的图片/文件附件按内容寻址并可能被多个会话共享，没有引用计数，因此这里不会擅自删除共享对象。
- **不向模型暴露删除入口。** 插件没有注册 Agent 工具；删除只能由本机会话侧栏中的用户确认操作发起。
- **共享搜索索引是派生数据。** 如 `dsh-session-search-sqlite` / `dsh-session-query-sqlite` 这类共享 SQLite 索引，本插件不直接修改数据库；DSH 按其索引维护逻辑在刷新、对账或下次查询时移除已删除会话的内容。

## 实现

- `index.js`：Host 半。在 `ctx.webServer` 注册 `POST /api/dsh-session-cleaner/delete`，`auth: 'required'`，只接受最大 4 KiB 的 JSON 请求。Host 依赖包括 `workspaceRegistry`、`sessionPersistence`、`sessions`、`agents`。
- `cleanup.js`：删除核心。校验 id → 读取持久化快照（含子会话归属预检）→ 检查 `capabilities().delete` → 停止已加载的根会话 → 刷新快照 → 记录待删除成员集合 → 调用 `workspaceRegistry.deleteSession()`（遇 Windows 文件瞬时占用时有限重试）→ 对根及级联成员清理投影缓存、自动恢复状态和残留侧栏记录 → 通知客户端。错误码包含 `unsupported-runtime`、`unsupported-storage`、`delete-origin`、`delete-timeout`、`session-in-use`、`delete-failed`、`teardown-unavailable`、`teardown-failed`、`cleanup-incomplete` 等。
- `agent-teardown.js`：小型、带形状校验的 Cordis 适配器，从运行中的 fiber 副作用中定位 Agent 循环登记的生命周期清理函数；不会直接删除注册表条目。
- `client.js`：Client 半。通过 DSH 正式扩展槽 `sidebar.workspaces.session.menu.item` 加入菜单项，通过 `shell.overlay` 渲染确认/进度/成功/错误对话框；跟随 DSH 的明暗主题和中文/英文界面语言。删除当前主视图后会调用 `uiWorkspace.startSession()` 切到新空白会话。
- `cordis.patch.yml`：Bundle 挂载行，由 DSH 的 bundle 机制自动加载。

## 开发验证

```powershell
$env:ELECTRON_RUN_AS_NODE = '1'
& $env:DSH_NODE_EXECUTABLE --test --test-isolation=none .\test\cleanup.test.mjs
```

当前测试覆盖：DSH 0.4 Workspace API 调用与级联成员清理、已加载会话停止及其失败回滚、删除能力检查、子会话归属预检、错误映射、缺失会话的幂等清理、Windows 文件瞬时占用自动重试及重试上限、部分删除后仍能清理级联成员缓存、缓存/恢复记录失败后的重试、并发拒绝、agent 生命周期定位、Host 路由鉴权与请求校验。`--test-isolation=none` 适合已在 DSH 沙箱中的验证环境；普通终端也可以直接运行 `pnpm test`。

## 已知限制

- 活跃会话的停止依赖 DSH 当前 Cordis fiber 与 `dsh-agent-loop` 的内部生命周期登记方式。DSH 升级后如果格式变化，插件会安全地返回 `teardown-unavailable`（不删文件）；需要同步更新本插件后才能删除活跃会话。
- 插件依赖 DSH 0.4 的 `workspaceRegistry.deleteSession`。旧版 DSH 不提供该 API，会返回 `unsupported-runtime`。
- 清理失败后的再次清理依靠同一插件进程记住待删除的级联成员（调用官方删除前会预扫描一次）；插件进程重启后，DSH 官方删除仍已完成，但无法凭根 id 再找到那批级联成员的残余派生记录。
- 不提供“删除全部会话”或批量删除；共享附件不做垃圾回收。
- DSH 官方删除后，共享搜索索引的清除可能按 DSH 自己的延迟策略进行，而不一定在本次确认框关闭前立即完成。

## License

MIT
