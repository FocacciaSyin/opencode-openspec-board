import { appendFileSync, existsSync, mkdirSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

/**
 * 追查 TUI 卡住用的診斷紀錄，預設關閉。
 * 設定環境變數 OPENCODE_OPENSPEC_BOARD_DEBUG=1，或在外掛資料夾放一個 DEBUG 檔即啟用。
 * 用同步寫入，確保卡住前的最後一筆已經寫到磁碟。
 */
const enabled = (() => {
  if (process.env.OPENCODE_OPENSPEC_BOARD_DEBUG === "1") return true
  try {
    return existsSync(join(dirname(fileURLToPath(import.meta.url)), "DEBUG"))
  } catch {
    return false
  }
})()

export const DEBUG_LOG_FILE = join(homedir(), ".local", "share", "opencode", "log", "openspec-board-debug.log")

const counts = new Map<string, number>()

/** 寫一筆事件，附上時間與 process id；寫檔失敗不影響外掛本身。 */
export function debugLog(event: string, detail?: Record<string, unknown>): void {
  if (!enabled) return
  try {
    mkdirSync(dirname(DEBUG_LOG_FILE), { recursive: true })
    appendFileSync(DEBUG_LOG_FILE, `${new Date().toISOString()} pid=${process.pid} ${event}${detail ? ` ${JSON.stringify(detail)}` : ""}\n`)
  } catch {}
}

/** 記一次高頻事件；次數併在下一筆心跳裡輸出，避免每次都寫檔。 */
export function debugCount(name: string): void {
  if (enabled) counts.set(name, (counts.get(name) ?? 0) + 1)
}

/**
 * 每秒寫一筆心跳，帶上這一秒內各事件的次數。
 * 心跳停了代表 JavaScript 被卡死；心跳還在但畫面不動，看哪個次數暴增。
 */
export function startHeartbeat(): () => void {
  if (!enabled) return () => {}
  const timer = setInterval(() => {
    debugLog("heartbeat", Object.fromEntries(counts))
    counts.clear()
  }, 1000)
  timer.unref?.()
  return () => clearInterval(timer)
}
