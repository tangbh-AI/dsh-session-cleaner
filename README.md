# DSH 会话清理插件

`@local/dsh-session-cleaner` 为 DeepSeek Harness（DSH）侧栏的会话菜单补上真正意义上的**永久删除会话**：不只隐藏或归档 Web 记录，也会删除该会话对应的本地文件与派生记录。

适配运行版本：DSH `0.3.0-rc.3`（`engines.dsh: ^0.3.0-rc.3`）。当前仅支持 DSH 默认的 JSONL 会话持久化后端。

## 使用

1. 在 DSH 侧栏找到要删除的会话。
2. 打开该会话的 `…` 菜单，选择 **删除会话**（英文界面为 **Delete session**）。
3. 阅读确认对话框，点击 **永久删除**。

删除时会处理：

- 会话日志目录：`<DSH_HOME>/sessions/<项目目录>/<会话目录>/`，包含该会话保存的完整日志及历史格式版本文件；
- 会话投影缓存：`<DSH_HOME>/storages/session_projcache/sessions/<session-id>.json`；
- 工作区记录：从所属工作区摘除会话，并清理归档、置顶集合中的该会话；
- 侧栏状态：向已连接的页面发出会话移除通知，并触发工作区更新。

操作有二次确认和不可撤销提示；成功后界面会明确告知已删除，原会话行会自动从侧栏消失。

## 安全边界

- **已加载/运行中的会话不能删除。** Host 会在删除前后检查实时会话表；若发现会话仍在本 DSH 进程内加载，会返回 `live-session`，不会改动任何文件。请重启 DSH 后先直接删除该会话，不要打开它。
- **不会删除项目文件。** 工作目录、代码文件、Git 工作树不在此插件处理范围内。
- **不会删除其他会话。** 分支会话、子会话（subagent）和其它独立会话不会被级联删除。
- **不会删除附件。** DSH 的图片/文件附件按内容寻址并可能被多个会话共享，没有引用计数，因此这里不会擅自删除共享对象。
- **仅支持内置 JSONL 日志。** 若持久化快照未给出 JSONL 日志位置，会拒绝并返回 `unsupported-storage`，不会猜测路径。
- **路径安全校验。** 删除路径只来自 `sessionPersistence.stat()` 返回的已存储位置，不根据客户端传入的 Session id 拼接路径。会校验文件名属于会话日志格式、日志是普通文件、所在会话目录是普通目录且不是符号链接/联接。
- **不用 shell。** Host 通过 Node.js `fs.rm` 删除，不执行 `rm -rf`/`Remove-Item`，不存在命令注入面。
- **不向模型暴露删除入口。** 插件没有注册 Agent 工具；删除只能由本机会话侧栏中的用户确认操作发起。

如果启用了持久化的全文搜索索引（`dsh-session-query-sqlite` 的 SQLite 模式），该索引是从日志派生的：删除日志后，下次搜索会按索引自身的重对账逻辑清掉已删除会话的条目；本插件不会直接打开或修改 SQLite 文件。

## 实现

- `index.js`：Host 半。在 `ctx.webServer` 注册 `POST /api/dsh-session-cleaner/delete`，`auth: 'required'`，只接受最大 4 KiB 的 JSON 请求。
- `cleanup.js`：Host 删除核心。校验会话状态和日志位置，删除日志目录，然后清理投影缓存、工作区记录、归档/置顶集合并发出移除事件。清理步骤可重试：若日志已删除但附属记录清理失败，UI 会明示“文件已删除、记录未清理完”，再次点击重试可继续完成。
- `client.js`：Client 半。通过 DSH 正式扩展槽 `sidebar.workspaces.session.menu.item` 加入菜单项，通过 `shell.overlay` 渲染确认/进度/成功/错误对话框；跟随 DSH 的明暗主题和中文/英文界面语言。
- `cordis.patch.yml`：Bundle 挂载行，由 DSH 的 bundle 机制自动加载。

### 开发验证

```powershell
$env:ELECTRON_RUN_AS_NODE = '1'
& $env:DSH_NODE_EXECUTABLE --test --test-isolation=none .\test\cleanup.test.mjs
```

测试覆盖成功删除、活跃会话拒绝、路径安全校验（含 Windows 目录联接）、非 JSONL 后端拒绝、清理失败重试、幂等性、并发拒绝和 HTTP 路由校验，共 12 项。`--test-isolation=none` 适合已在 DSH 沙箱中的验证环境；普通终端也可以直接运行 `pnpm test`。

## 已知限制

- 删除已加载的会话需要先重启 DSH；当前不尝试在运行中强杀会话。
- 不提供“删除全部会话”或批量删除；如需要可基于同一个 Host 核心扩展入口。
- 共享附件不做垃圾回收；需要时请由独立的、带引用分析的清理工具处理。
- 未来 DSH 若修改持久化路径布局、`Workspace` 接口或侧栏扩展槽，本插件也需要同步适配。

## License

MIT
