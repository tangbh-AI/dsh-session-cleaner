/**
 * Browser half of @local/dsh-session-cleaner.
 *
 * The UI uses the declared sidebar Session menu slot for discovery and the
 * frame-wide shell.overlay slot for a themed confirmation dialog. It calls one
 * authenticated Host route and never reads or writes another plugin's DOM.
 */

window.__ModuleLoader__.load({
  id: '@local/dsh-session-cleaner',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const NS = 'sessionCleaner'

    const EN = {
      'menu.delete': 'Delete session',
      'title': 'Delete session',
      'desc': 'Permanently delete the local files for “{title}”. If the session is open or running, it is stopped first. This cannot be undone.',
      'remove.logs': 'Session log directory (all stored format versions)',
      'remove.descendants': 'Sub-sessions and side conversations created under this session',
      'remove.cache': 'Session projection cache',
      'remove.sidebar': 'Sidebar, archive, and pin records',
      'keep.title': 'Not deleted',
      'keep.body': 'Project folders, independent or forked sessions, worktrees, and attachments. Shared attachments may still be used by other sessions.',
      'keep.search': 'Full-text search: if you enabled a separate search index, it is derived data and drops this session on its next search.',
      'sessionId': 'Session ID: {id}',
      'cancel': 'Cancel',
      'confirm': 'Delete permanently',
      'deleting': 'Deleting…',
      'retry': 'Retry',
      'done': 'Done',
      'close': 'Close',
      'success.title': 'Session deleted',
      'success.body': 'The local log, projection cache, and related records for “{title}” were permanently deleted.',
      'success.cascade': '“{title}” and {count} related Session records were permanently deleted together with their local logs, projection caches, and related records.',
      'success.already': 'The session files were already gone. Remaining local records were cleaned up.',
      'progress': 'Stopping the session if needed, then deleting logs, cache, and records…',
      'unnamed': 'Untitled session',
      'error.teardownUnavailable': 'This session is open, but this DSH version does not expose a safe way to stop it. No files were deleted. Restart DSH and delete the session without opening it.',
      'error.teardownFailed': 'DSH could not stop the running session. No files were deleted. {message}',
      'error.busy': 'Another deletion is already in progress. Wait a moment and try again.',
      'error.forbidden': 'This connection is not allowed to delete sessions.',
      'error.network': 'Could not reach DSH. Make sure the app is still running and try again.',
      'error.unsupported': 'The current DSH Session storage backend does not support permanent deletion.',
      'error.origin': 'A sub-session is deleted together with the Session that created it. Delete the parent session instead.',
      'error.timeout': 'DSH could not finish releasing the Session in time. Wait for running work to stop, then try again.',
      'error.inUse': 'DSH could not get exclusive write access to the Session. Another DSH process or writer may be using it; try again once it is free.',
      'error.runtime': 'This DSH version does not expose the Session deletion API required by this plugin. Update the plugin or DSH.',
      'error.deleteFailed': 'Could not delete the session. {message}',
      'error.cleanup': 'The session files were deleted, but some local records could not be cleaned up. Retry to finish: {detail}',
      'error.cleanupAbsent': 'The session files were already absent, but some local records could not be cleaned up. Retry to finish: {detail}',
      'error.generic': 'Deletion failed: {message}',
      'error.unexpected': 'Deletion failed for an unexpected reason. The response may have been lost; refresh the sidebar before trying again.',
      'error.badRequest': 'The deletion request was invalid.',
      'error.mediaType': 'The deletion request had an unsupported format.',
      'error.tooLarge': 'The deletion request was too large.',
      'error.method': 'The deletion request used an unsupported method.',
      'error.internal': 'DSH could not complete the deletion because of an internal error.',
      'error.http': 'DSH returned an unexpected HTTP status: {status}.',
      'warning.workspace': 'workspace records — {message}',
      'warning.archive': 'archive records — {message}',
      'warning.pin': 'pin records — {message}',
      'warning.cache': 'projection cache — {message}',
      'warning.resume': 'interrupted-run recovery state — {message}',
      'warning.other': '{step} — {message}',
    }

    const ZH = {
      'menu.delete': '删除会话',
      'title': '删除会话',
      'desc': '永久删除会话“{title}”的本地文件。如果该会话正打开或运行，会先停止它。此操作无法撤销。',
      'remove.logs': '会话日志目录（包含所有已保存的格式版本）',
      'remove.descendants': '此会话下创建的子会话和旁支对话',
      'remove.cache': '会话投影缓存',
      'remove.sidebar': '侧栏、归档和置顶记录',
      'keep.title': '不会删除',
      'keep.body': '项目文件夹、独立的或分叉的会话、工作树以及附件。共享附件可能仍被其他会话使用。',
      'keep.search': '全文搜索：若另行启用了搜索索引，该索引是派生数据，会在下次搜索时移除这个会话。',
      'sessionId': '会话 ID：{id}',
      'cancel': '取消',
      'confirm': '永久删除',
      'deleting': '正在删除…',
      'retry': '重试',
      'done': '完成',
      'close': '关闭',
      'success.title': '已删除会话',
      'success.body': '“{title}”的本地日志、投影缓存和相关记录已永久删除。',
      'success.cascade': '“{title}”及另外 {count} 个相关会话的本地日志、投影缓存和相关记录已一并永久删除。',
      'success.already': '该会话的文件已不存在；残留的本地记录已清理。',
      'progress': '正在按需停止会话，并删除日志、缓存和记录…',
      'unnamed': '未命名会话',
      'error.teardownUnavailable': '该会话处于打开状态，但当前 DSH 版本没有提供安全的停止方式。没有删除任何文件；请重启 DSH，然后不要打开该会话，直接删除它。',
      'error.teardownFailed': 'DSH 未能停止正在运行的会话。没有删除任何文件。{message}',
      'error.busy': '另一个删除操作正在进行，请稍后重试。',
      'error.forbidden': '当前连接无权删除会话。',
      'error.network': '无法连接 DSH。请确认应用仍在运行，然后重试。',
      'error.unsupported': '当前 DSH 会话存储后端不支持永久删除。',
      'error.origin': '子会话只能随创建它的父会话一起删除，请改为删除父会话。',
      'error.timeout': 'DSH 未能在限定时间内停止并释放该会话。请等待正在运行的工作结束后重试。',
      'error.inUse': 'DSH 无法取得该会话的独占写入权。可能有其他 DSH 进程或写入器正在使用它，请稍后再试。',
      'error.runtime': '当前 DSH 版本没有提供本插件所需的会话删除 API。请更新插件或 DSH。',
      'error.deleteFailed': '无法删除会话：{message}',
      'error.cleanup': '会话文件已删除，但部分本地记录未能清理。请点击“重试”继续：{detail}',
      'error.cleanupAbsent': '会话文件已不存在，但部分本地记录未能清理。请点击“重试”继续：{detail}',
      'error.generic': '删除失败：{message}',
      'error.unexpected': '删除因意外原因失败，响应可能已丢失；请先刷新侧栏，再决定是否重试。',
      'error.badRequest': '删除请求无效。',
      'error.mediaType': '删除请求的格式不受支持。',
      'error.tooLarge': '删除请求内容过大。',
      'error.method': '删除请求使用了不受支持的方法。',
      'error.internal': 'DSH 内部错误，未能完成删除。',
      'error.http': 'DSH 返回了意外的 HTTP 状态：{status}。',
      'warning.workspace': '工作区记录 — {message}',
      'warning.archive': '归档记录 — {message}',
      'warning.pin': '置顶记录 — {message}',
      'warning.cache': '投影缓存 — {message}',
      'warning.resume': '中断运行恢复记录 — {message}',
      'warning.other': '{step} — {message}',
    }

    const DIALOG_CSS = `
.dsh-sc-overlay {
  position: fixed;
  inset: 0;
  z-index: 1200;
  pointer-events: auto;
  display: flex;
  align-items: center;
  justify-content: center;
  box-sizing: border-box;
  padding: max(16px, var(--dsh-frame-overlay-top, 16px)) 16px;
  background: var(--dsw-alias-bg-mask-1, color-mix(in srgb, var(--dsw-alias-bg-base) 58%, transparent));
  backdrop-filter: blur(4px);
  animation: dsh-sc-fade .12s ease-out;
}
.dsh-sc-dialog {
  box-sizing: border-box;
  width: min(448px, 100%);
  max-height: calc(100dvh - 32px);
  overflow: auto;
  padding: 22px 24px 20px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 16px;
  background: var(--dsw-alias-bg-overlay);
  color: var(--dsw-alias-label-primary);
  box-shadow: var(--dsh-elevation-prominent, 0 16px 40px color-mix(in srgb, var(--dsw-alias-label-primary) 18%, transparent));
  outline: none;
  animation: dsh-sc-rise .16s ease-out;
}
.dsh-sc-head {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-bottom: 14px;
}
.dsh-sc-badge {
  display: inline-flex;
  flex: none;
  width: 36px;
  height: 36px;
  align-items: center;
  justify-content: center;
  border-radius: 10px;
  background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 14%, transparent);
  color: var(--dsw-alias-state-error-primary);
}
.dsh-sc-badge.ok {
  background: color-mix(in srgb, var(--dsw-alias-state-success-primary) 16%, transparent);
  color: var(--dsw-alias-state-success-primary);
}
.dsh-sc-title {
  margin: 0;
  font-size: 16px;
  line-height: 24px;
  font-weight: 600;
}
.dsh-sc-desc {
  margin: 0 0 14px;
  color: var(--dsw-alias-label-primary);
  font-size: 14px;
  line-height: 22px;
  overflow-wrap: anywhere;
}
.dsh-sc-id {
  margin: -6px 0 12px;
  color: var(--dsw-alias-label-secondary);
  font-family: ui-monospace, SFMono-Regular, Consolas, 'Liberation Mono', monospace;
  font-size: 12px;
  line-height: 18px;
  overflow-wrap: anywhere;
}
.dsh-sc-sub {
  margin: 0 0 16px;
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  line-height: 18px;
}
.dsh-sc-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin: 0 0 14px;
  padding: 12px 14px;
  border: 1px solid var(--dsw-alias-border-l1);
  border-radius: 10px;
  background: color-mix(in srgb, var(--dsw-alias-bg-base) 52%, transparent);
  list-style: none;
  font-size: 13px;
  line-height: 20px;
}
.dsh-sc-list li {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  min-width: 0;
}
.dsh-sc-dot {
  flex: none;
  width: 6px;
  height: 6px;
  margin-top: 7px;
  border-radius: 50%;
  background: var(--dsw-alias-state-error-primary);
}
.dsh-sc-keep {
  margin: 0 0 2px;
  padding: 10px 12px;
  border-left: 2px solid var(--dsw-alias-border-l2);
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  line-height: 18px;
}
.dsh-sc-keep strong {
  display: block;
  margin-bottom: 2px;
  color: var(--dsw-alias-label-primary);
  font-weight: 600;
}
.dsh-sc-keep p {
  margin: 0;
  overflow-wrap: anywhere;
}
.dsh-sc-keep p + p {
  margin-top: 6px;
}
.dsh-sc-sr {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip: rect(0, 0, 0, 0);
  white-space: nowrap;
  border: 0;
}
.dsh-sc-alert {
  margin: 14px 0 0;
  padding: 10px 12px;
  border: 1px solid color-mix(in srgb, var(--dsw-alias-state-error-primary) 40%, transparent);
  border-radius: 10px;
  background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 9%, transparent);
  color: var(--dsw-alias-state-error-primary);
  font-size: 13px;
  line-height: 20px;
  overflow-wrap: anywhere;
}
.dsh-sc-progress {
  margin-top: 16px;
}
.dsh-sc-progress-label {
  margin-bottom: 7px;
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  line-height: 18px;
}
.dsh-sc-track {
  height: 4px;
  overflow: hidden;
  border-radius: 999px;
  background: color-mix(in srgb, var(--dsw-alias-label-primary) 12%, transparent);
}
.dsh-sc-bar {
  width: 30%;
  height: 100%;
  border-radius: inherit;
  background: var(--dsw-alias-state-error-primary);
  animation: dsh-sc-slide 1.15s ease-in-out infinite;
}
.dsh-sc-footer {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  margin-top: 20px;
}
.dsh-sc-btn {
  box-sizing: border-box;
  display: inline-flex;
  min-width: 76px;
  min-height: 34px;
  align-items: center;
  justify-content: center;
  padding: 0 14px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 9px;
  background: transparent;
  color: var(--dsw-alias-label-primary);
  cursor: pointer;
  font: inherit;
  font-size: 13px;
  line-height: 20px;
}
.dsh-sc-btn:hover:not(:disabled),
.dsh-sc-btn:focus-visible:not(:disabled) {
  background: color-mix(in srgb, var(--dsw-alias-label-primary) 7%, transparent);
  outline: none;
}
.dsh-sc-btn:focus-visible {
  box-shadow: 0 0 0 2px var(--dsw-alias-brand-primary);
}
.dsh-sc-btn:disabled {
  cursor: default;
  opacity: .5;
}
.dsh-sc-btn.danger {
  border-color: var(--dsw-alias-state-error-primary);
  background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 7%, transparent);
  color: var(--dsw-alias-state-error-primary);
}
.dsh-sc-btn.danger:hover:not(:disabled),
.dsh-sc-btn.danger:focus-visible:not(:disabled) {
  background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 15%, transparent);
}
@keyframes dsh-sc-fade { from { opacity: 0; } to { opacity: 1; } }
@keyframes dsh-sc-rise { from { opacity: 0; transform: translateY(8px) scale(.985); } to { opacity: 1; transform: translateY(0) scale(1); } }
@keyframes dsh-sc-slide { 0% { transform: translateX(-110%); } 100% { transform: translateX(350%); } }
@media (prefers-reduced-motion: reduce) {
  .dsh-sc-overlay, .dsh-sc-dialog, .dsh-sc-bar { animation: none; }
}
`

    class DeleteRequestError extends Error {
      constructor(code, message, partial) {
        super(message)
        this.name = 'DeleteRequestError'
        this.code = code
        if (partial !== undefined) this.partial = partial
      }
    }

    function createDialogStore() {
      let current = null
      let nextId = 1
      const listeners = new Set()
      const notify = () => {
        for (const listener of [...listeners]) listener()
      }
      return {
        subscribe(listener) {
          listeners.add(listener)
          return () => { listeners.delete(listener) }
        },
        getSnapshot() {
          return current
        },
        open(request) {
          current = { ...request, id: nextId++, phase: 'confirm', result: null, error: null }
          notify()
        },
        patch(id, patch) {
          if (current === null || current.id !== id) return
          current = { ...current, ...patch }
          notify()
        },
        close() {
          if (current === null) return
          current = null
          notify()
        },
      }
    }

    function TrashIcon({ size }) {
      return h(
        'svg',
        {
          viewBox: '0 0 16 16',
          width: size,
          height: size,
          fill: 'none',
          'aria-hidden': true,
          focusable: 'false',
        },
        h('path', {
          d: 'M2.6 4.3h10.8M6.2 4.3V2.6h3.6v1.7M4.2 4.3l.6 8.7c0 .7.5 1.2 1.2 1.2h4c.7 0 1.2-.5 1.2-1.2l.6-8.7M6.6 7v4.3M9.4 7v4.3',
          stroke: 'currentColor',
          strokeWidth: 1.35,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
        }),
      )
    }

    function CheckIcon({ size }) {
      return h(
        'svg',
        {
          viewBox: '0 0 16 16',
          width: size,
          height: size,
          fill: 'none',
          'aria-hidden': true,
          focusable: 'false',
        },
        h('path', {
          d: 'm3.2 8.3 3.1 3.1 6.5-6.8',
          stroke: 'currentColor',
          strokeWidth: 1.7,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
        }),
      )
    }

    function endpointUrl() {
      // Relative resolution preserves reverse-proxy path prefixes and the
      // official desktop shell's dsh-app:// page origin.
      const placeholder = 'http://dsh.internal/'
      let base
      try {
        base = new URL(
          typeof document !== 'undefined' && typeof document.baseURI === 'string' && document.baseURI !== ''
            ? document.baseURI
            : window.location.href,
          placeholder,
        )
      } catch {
        base = new URL(placeholder)
      }
      base.search = ''
      base.hash = ''
      if (!base.pathname.endsWith('/')) base.pathname += '/'
      return new URL('api/dsh-session-cleaner/delete', base.href)
    }

    async function requestDelete(sessionId) {
      let response
      try {
        response = await fetch(endpointUrl().href, {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ sessionId }),
        })
      } catch (error) {
        throw new DeleteRequestError('network', error instanceof Error ? error.message : String(error))
      }

      let payload = null
      try {
        payload = await response.json()
      } catch {
        payload = null
      }

      if (response.ok && payload !== null && payload.ok === true) return payload
      if (response.status === 401 || response.status === 403) {
        throw new DeleteRequestError('forbidden', payload?.error?.message ?? '')
      }
      if (payload !== null && payload.error !== null && typeof payload.error === 'object') {
        throw new DeleteRequestError(
          String(payload.error.code ?? 'http'),
          String(payload.error.message ?? ''),
          payload.partial,
        )
      }
      throw new DeleteRequestError('http', `HTTP ${response.status}`)
    }

    function cleanupDetail(t, partial) {
      const warnings = Array.isArray(partial?.warnings) ? partial.warnings : []
      if (warnings.length === 0) return t('error.unexpected')
      return warnings.map((entry) => {
        const step = String(entry?.step ?? 'other')
        const message = String(entry?.message ?? '')
        const key = `warning.${step}`
        const known = ['workspace', 'archive', 'pin', 'cache', 'resume', 'other'].includes(step)
        return t(known ? key : 'warning.other', { step, message })
      }).join('; ')
    }

    function errorText(t, error) {
      switch (error?.code) {
        case 'teardown-unavailable': return t('error.teardownUnavailable')
        case 'teardown-failed': return t('error.teardownFailed', { message: error?.message || t('error.unexpected') })
        case 'delete-busy': return t('error.busy')
        case 'forbidden': return t('error.forbidden')
        case 'network': return t('error.network')
        case 'unsupported-storage': return t('error.unsupported')
        case 'delete-origin': return t('error.origin')
        case 'delete-timeout': return t('error.timeout')
        case 'session-in-use': return t('error.inUse')
        case 'unsupported-runtime': return t('error.runtime')
        case 'delete-failed': return t('error.deleteFailed', { message: error?.message || t('error.unexpected') })
        case 'cleanup-incomplete':
          return t(error?.partial?.filesRemoved === false ? 'error.cleanupAbsent' : 'error.cleanup', {
            detail: cleanupDetail(t, error.partial),
          })
        case 'bad-request': return t('error.badRequest')
        case 'unsupported-media-type': return t('error.mediaType')
        case 'request-too-large': return t('error.tooLarge')
        case 'method-not-allowed': return t('error.method')
        case 'internal': return t('error.internal')
        case 'http':
          return t('error.http', { status: String(error?.message || 'unknown').replace(/^HTTP\s+/i, '') })
        default:
          return t('error.generic', { message: error?.message || t('error.unexpected') })
      }
    }

    function focusableElements(root) {
      if (root === null) return []
      return [...root.querySelectorAll(
        'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
      )].filter((element) => !element.hasAttribute('hidden'))
    }

    return {
      inject: ['slots', 'locale', 'sessions', 'workspaces', 'uiWorkspace'],
      apply(ctx) {
        const locale = ctx.locale
        const t = locale.bind(NS)
        ctx.effect(() => locale.register(NS, 'en', EN), 'dsh-session-cleaner: en dictionary')
        ctx.effect(() => locale.register(NS, 'zh', ZH), 'dsh-session-cleaner: zh dictionary')

        const subscribeLocale = (listener) => locale.subscribe(listener)
        const getLocaleSnapshot = () => locale.getSnapshot()
        const useLocaleSnapshot = () => React.useSyncExternalStore(
          subscribeLocale,
          getLocaleSnapshot,
          getLocaleSnapshot,
        )

        const store = createDialogStore()
        const subscribeDialog = (listener) => store.subscribe(listener)
        const getDialogSnapshot = () => store.getSnapshot()

        /**
         * Work out, before the Host removes the Session, whether its open view
         * must be left behind and which Workspace should get its replacement.
         * `mainReference` is private to UiWorkspace; its documented ownership
         * count and Workspace snapshot are the public way to observe that.
         */
        function deletionContext(sessionId) {
          let wasCurrent = false
          try {
            const info = ctx.sessions.retainInfo(sessionId).getSnapshot()
            wasCurrent = (info?.retainedBy?.mainView ?? 0) > 0
          } catch (error) {
            console.warn('[dsh-session-cleaner] could not inspect the current Session view', error)
          }
          let workspaceId
          if (wasCurrent) {
            try {
              const items = ctx.workspaces.list.getSnapshot()?.items ?? []
              workspaceId = items.find(
                (item) => Array.isArray(item.sessionIds) && item.sessionIds.includes(sessionId),
              )?.workspaceId
            } catch (error) {
              console.warn('[dsh-session-cleaner] could not locate the current Session Workspace', error)
            }
          }
          return { wasCurrent, workspaceId }
        }

        async function beginDelete(request) {
          // Work this out immediately before deletion: navigation while the
          // dialog is open must not leave a stale answer behind.
          const contextAtDelete = deletionContext(request.sessionId)
          store.patch(request.id, { phase: 'deleting', error: null, ...contextAtDelete })
          try {
            const result = await requestDelete(request.sessionId)
            store.patch(request.id, { phase: 'success', result, error: null })
            if (contextAtDelete.wasCurrent) {
              try {
                // UiWorkspace does not clear its private main reference when a
                // Session disappears. Leaving the deleted view through its
                // public navigation API opens a fresh blank (or the most
                // recent) Session and releases the stale reference. Passing
                // the recorded Workspace keeps the replacement in place.
                ctx.uiWorkspace.startSession(contextAtDelete.workspaceId)
              } catch (error) {
                console.warn('[dsh-session-cleaner] could not leave the deleted Session view', error)
              }
            }
          } catch (error) {
            store.patch(request.id, { phase: 'error', error })
          }
        }

        function SessionDeleteMenuItem(props) {
          useLocaleSnapshot()
          const [highlighted, setHighlighted] = React.useState(false)
          const [, setMenuOpen] = props.useMenuOpenState()
          return h(
            'button',
            {
              type: 'button',
              role: 'menuitem',
              style: {
                boxSizing: 'border-box',
                display: 'flex',
                alignItems: 'center',
                gap: 6,
                width: '100%',
                minHeight: 34,
                padding: '6px 8px',
                border: 'none',
                borderRadius: 8,
                background: highlighted
                  ? 'color-mix(in srgb, var(--dsw-alias-state-error-primary) 10%, transparent)'
                  : 'transparent',
                color: 'var(--dsw-alias-state-error-primary)',
                cursor: 'pointer',
                font: 'inherit',
                fontSize: 13,
                lineHeight: '20px',
                textAlign: 'left',
                outline: 'none',
              },
              onClick: (event) => {
                event.preventDefault()
                event.stopPropagation()
                setMenuOpen(false)
                store.open({ sessionId: props.sessionId, displayTitle: props.displayTitle })
              },
              onMouseEnter: () => { setHighlighted(true) },
              onMouseLeave: () => { setHighlighted(false) },
              onFocus: () => { setHighlighted(true) },
              onBlur: () => { setHighlighted(false) },
            },
            h('span', { 'aria-hidden': true, style: { display: 'inline-flex', flex: 'none' } }, h(TrashIcon, { size: 16 })),
            h('span', { style: { minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, t('menu.delete')),
          )
        }

        function DeleteDialog() {
          useLocaleSnapshot()
          const request = React.useSyncExternalStore(subscribeDialog, getDialogSnapshot, getDialogSnapshot)
          const dialogRef = React.useRef(null)
          const cancelRef = React.useRef(null)
          const retryRef = React.useRef(null)
          const doneRef = React.useRef(null)
          const previousFocusRef = React.useRef(null)
          const idPrefix = React.useId()

          const phase = request?.phase
          React.useLayoutEffect(() => {
            if (request === null) return undefined
            previousFocusRef.current = document.activeElement instanceof HTMLElement
              ? document.activeElement
              : null
            return () => {
              const previous = previousFocusRef.current
              previousFocusRef.current = null
              requestAnimationFrame(() => {
                let target = previous
                if (target === null || !target.isConnected) {
                  const selected = document.querySelector('[role="treeitem"][aria-selected="true"]')
                  target = selected instanceof HTMLElement ? selected : null
                }
                if (target !== null && target.isConnected) target.focus({ preventScroll: true })
              })
            }
          }, [request?.id])

          React.useEffect(() => {
            if (request === null) return
            if (phase === 'confirm') cancelRef.current?.focus()
            else if (phase === 'error') retryRef.current?.focus()
            else if (phase === 'success') doneRef.current?.focus()
            else if (phase === 'deleting') dialogRef.current?.focus()
          }, [request?.id, phase])

          if (request === null) return null

          const titleId = `${idPrefix}-title`
          const descId = `${idPrefix}-desc`
          const displayTitle = request.displayTitle || t('unnamed')
          const deleting = phase === 'deleting'

          function close() {
            if (!deleting) store.close()
          }

          function onKeyDown(event) {
            if (event.key === 'Escape') {
              event.preventDefault()
              event.stopPropagation()
              close()
              return
            }
            if (event.key !== 'Tab') return
            const focusable = focusableElements(dialogRef.current)
            if (focusable.length === 0) {
              event.preventDefault()
              dialogRef.current?.focus({ preventScroll: true })
              return
            }
            const first = focusable[0]
            const last = focusable[focusable.length - 1]
            const active = document.activeElement
            const outside = dialogRef.current === null || !dialogRef.current.contains(active)
            const atEdge = event.shiftKey ? active === first : active === last
            if (outside || active === dialogRef.current || atEdge) {
              event.preventDefault()
              ;(event.shiftKey ? last : first).focus()
            }
          }

          const heading = phase === 'success' ? t('success.title') : t('title')
          const relatedCount = Math.max(0, (Array.isArray(request.result?.deletedSessionIds) ? request.result.deletedSessionIds.length : 1) - 1)
          const successMessage = request.result?.alreadyAbsent
            ? t('success.already')
            : (relatedCount > 0
                ? t('success.cascade', { title: displayTitle, count: relatedCount })
                : t('success.body', { title: displayTitle }))
          const successAnnouncement = phase === 'success'
            ? successMessage
            : ''
          const children = []

          if (phase === 'success') {
            children.push(
              h('p', { key: 'success', id: descId, className: 'dsh-sc-desc' },
                successMessage),
            )
          } else {
            children.push(
              h('div', { key: 'session-id', className: 'dsh-sc-id' },
                t('sessionId', { id: request.sessionId })),
            )
            children.push(
              h('p', { key: 'desc', id: descId, className: 'dsh-sc-desc' },
                t('desc', { title: displayTitle })),
            )
            children.push(
              h('ul', { key: 'list', className: 'dsh-sc-list' },
                [t('remove.logs'), t('remove.descendants'), t('remove.cache'), t('remove.sidebar')].map((text) => h(
                  'li',
                  { key: text },
                  h('span', { className: 'dsh-sc-dot', 'aria-hidden': true }),
                  h('span', null, text),
                )),
              ),
            )
            children.push(
              h('div', { key: 'keep', className: 'dsh-sc-keep' },
                h('strong', null, t('keep.title')),
                h('p', null, t('keep.body')),
                h('p', null, t('keep.search')),
              ),
            )
          }

          if (phase === 'error') {
            children.push(
              h('div', { key: 'error', className: 'dsh-sc-alert', role: 'alert' },
                errorText(t, request.error)),
            )
          }

          if (deleting) {
            children.push(
              h('div', { key: 'progress', className: 'dsh-sc-progress', 'aria-busy': 'true' },
                h('div', { className: 'dsh-sc-progress-label', role: 'status' }, t('progress')),
                h('div', { className: 'dsh-sc-track' }, h('div', { className: 'dsh-sc-bar' })),
              ),
            )
          }

          const buttons = []
          if (phase === 'confirm') {
            buttons.push(h(
              'button',
              { key: 'cancel', ref: cancelRef, type: 'button', className: 'dsh-sc-btn', onClick: close },
              t('cancel'),
            ))
            buttons.push(h(
              'button',
              {
                key: 'confirm',
                type: 'button',
                className: 'dsh-sc-btn danger',
                onClick: () => { void beginDelete(request) },
              },
              t('confirm'),
            ))
          } else if (deleting) {
            buttons.push(h(
              'button',
              { key: 'cancel', type: 'button', className: 'dsh-sc-btn', disabled: true },
              t('cancel'),
            ))
            buttons.push(h(
              'button',
              { key: 'busy', type: 'button', className: 'dsh-sc-btn danger', disabled: true },
              t('deleting'),
            ))
          } else if (phase === 'error') {
            buttons.push(h(
              'button',
              { key: 'close', type: 'button', className: 'dsh-sc-btn', onClick: close },
              t('close'),
            ))
            buttons.push(h(
              'button',
              {
                key: 'retry',
                ref: retryRef,
                type: 'button',
                className: 'dsh-sc-btn danger',
                onClick: () => { void beginDelete(request) },
              },
              t('retry'),
            ))
          } else {
            buttons.push(h(
              'button',
              { key: 'done', ref: doneRef, type: 'button', className: 'dsh-sc-btn', onClick: close },
              t('done'),
            ))
          }

          children.push(h('div', { key: 'footer', className: 'dsh-sc-footer' }, buttons))

          return h(
            React.Fragment,
            null,
            h('style', { key: 'css' }, DIALOG_CSS),
            h(
              'div',
              {
                key: 'overlay',
                className: 'dsh-sc-overlay',
                role: 'presentation',
                onMouseDown: (event) => { if (event.target === event.currentTarget) close() },
              },
              h(
                'div',
                {
                  ref: dialogRef,
                  className: 'dsh-sc-dialog',
                  role: 'dialog',
                  'aria-modal': 'true',
                  'aria-labelledby': titleId,
                  'aria-describedby': descId,
                  'aria-busy': deleting ? 'true' : undefined,
                  tabIndex: -1,
                  onKeyDown,
                },
                h('div', { className: 'dsh-sc-sr', role: 'status', 'aria-live': 'polite', 'aria-atomic': 'true' },
                  successAnnouncement),
                h(
                  'div',
                  { className: 'dsh-sc-head' },
                  h(
                    'span',
                    { className: phase === 'success' ? 'dsh-sc-badge ok' : 'dsh-sc-badge', 'aria-hidden': true },
                    phase === 'success' ? h(CheckIcon, { size: 20 }) : h(TrashIcon, { size: 20 }),
                  ),
                  h('h2', { id: titleId, className: 'dsh-sc-title' }, heading),
                ),
                children,
              ),
            ),
          )
        }

        ctx.slots.inject('sidebar.workspaces.session.menu.item', () => ctx.slots.register(
          {
            name: 'sidebar.workspaces.session.menu.item',
            id: 'dsh-session-cleaner.delete',
            order: 590,
          },
          SessionDeleteMenuItem,
        ))

        ctx.slots.inject('shell.overlay', () => ctx.slots.register(
          {
            name: 'shell.overlay',
            id: 'dsh-session-cleaner.dialog',
            order: 900,
          },
          DeleteDialog,
        ))
      },
    }
  },
})
