import type { Context, SessionRef } from "@opencode/plugin/gui"
import { acquireLock, archivePrompt, dispatchAction, releaseLock, type Change, type DispatchOptions } from "./board.ts"

/** 開啟看板；沒有 session 或 host 沒真的開起來時提供可見提示。 */
export function openBoard<S>(context: {
  id: string
  sessions: { current: () => S | undefined }
  layout: {
    open: (key: string, session: S, options: { tab: "select" }) => void
    state: (key: string, session: S) => string
  }
  toast: { show: (input: { title: string; variant: "default" }) => void }
}): void {
  const session = context.sessions.current()
  if (!session) {
    context.toast.show({ title: "請先進入一個 session", variant: "default" })
    return
  }
  const key = `${context.id}:board`
  context.layout.open(key, session, { tab: "select" })
  // 面板註冊或 host key 不相容時不會拋錯，這裡留一次可見的失敗訊號。
  setTimeout(() => {
    try {
      if (context.layout.state(key, session) !== "closed") return
      console.error("[openspec-board] panel did not open", { id: context.id, key })
      context.toast.show({ title: "無法開啟 OpenSpec 面板，請重開 Desktop 後再試", variant: "default" })
    } catch {}
  }, 250)
}

/** 確認與非同步準備之後重檢 session、skill 與最新 change，避免送到已切換的工作。 */
export async function runGuiAction(
  context: Pick<Context, "sessions" | "toast" | "dialogs">,
  session: SessionRef,
  current: () => Change | undefined,
  scope: DispatchOptions["scope"],
  refresh: () => Promise<void>,
): Promise<boolean> {
  const key = session.key
  const id = session.id
  const data = session.server.data
  const client = session.server.client
  const location = session.location
  const available = () => {
    try {
      return !!location && context.sessions.current()?.key === key && !session.pending &&
        session.location?.directory === location.directory && session.location?.workspaceID === location.workspaceID &&
        session.server.data === data && session.server.client === client &&
        data.session.status(id) === "idle" && data.session.pending.list(id).length === 0
    } catch {
      return false
    }
  }
  const notify = (title: string, variant: "success" | "warning") => {
    context.toast.show({ title, variant: variant === "warning" ? "default" : "success" })
  }
  if (!available()) {
    notify("請切回原 session 並等待目前工作完成", "warning")
    return false
  }
  const change = current()
  if (!change) {
    notify("這張 change 已不存在，請重新整理", "warning")
    return false
  }
  // 確認文案依當下完成度產生，mtime 未變才代表使用者確認的內容仍然成立。
  const unchanged = (next: Change | undefined) => next && next.name === change.name && next.mtime === change.mtime &&
    (scope !== "all" || !!next.next)
  if (scope === "all" && !change.next) {
    notify("沒有未完成任務", "warning")
    return false
  }

  try {
    const title = scope === "all" ? "整張做完？" : scope === "archive" ? "封存 change？" : "更新這張 change？"
    const description = scope === "all" ? `${change.name}：${change.total} 個任務全部執行？`
      : scope === "archive" ? archivePrompt(change)
        : `${change.name}：重新調整 proposal／specs／design／tasks？`
    if (!await context.dialogs.confirm({ title, description, confirm: "繼續", danger: scope === "archive" })) return false
    if (!available() || !unchanged(current())) {
      notify("session 或 change 狀態已變更，未送出操作", "warning")
      return false
    }
    const root = location.directory
    const owner = { session: key, pid: process.pid, at: Date.now() }
    const lock = acquireLock(root, change.name, owner)
    if (lock.ok === false) {
      notify(`change 正由 ${lock.holder.session} 執行，請稍後再試`, "warning")
      return false
    }
    try {
      return await dispatchAction({
        change,
        scope,
        notify,
        send: async (skill, text) => {
          await data.location.skill.sync(location)
          if (!available() || !data.location.skill.list(location).some((item) => item.id === skill)) {
            throw new Error("目前無法使用此 skill")
          }
          // 不只依賴事件快取：確認期間 tasks.md 可能已變更但通知尚未抵達。
          await refresh()
          if (!available() || !unchanged(current())) throw new Error("session 或 change 狀態已變更")
          await client.session.prompt({ sessionID: id, text, skills: [{ id: skill }] })
        },
      })
    } finally {
      releaseLock(root, change.name, owner.session)
    }
  } catch {
    notify("無法準備操作，請重新整理後再試", "warning")
    return false
  }
}
