import { execFile } from "node:child_process"
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, unlinkSync, watch, writeFileSync, type FSWatcher } from "node:fs"
import { dirname, join, resolve } from "node:path"

export type Task = {
  id: string
  title: string
  done: boolean
  /** 任務所屬的 `##` 標題文字（如「1. 基礎建設」）；tasks.md 沒寫標題時不帶此欄位。 */
  group?: string
  groupStart?: boolean
}

export type Change = {
  name: string
  tasks: Task[]
  done: number
  total: number
  next?: Task
  mtime: number
}

export type BoardState =
  | { kind: "no-openspec" }
  | { kind: "unresolved"; message: string }
  | { kind: "no-changes" }
  | { kind: "ready"; changes: Change[]; done: number; total: number }

/** CJK 字元在終端佔兩欄；對齊與截斷都以顯示寬度計算。 */
export function charWidth(char: string): number {
  const code = char.codePointAt(0) ?? 0
  return (code >= 0x2e80 && code <= 0x9fff) || (code >= 0xf900 && code <= 0xfaff) ||
    (code >= 0xff00 && code <= 0xff60) ? 2 : 1
}

export function textWidth(value: string): number {
  let width = 0
  for (const char of value) width += charWidth(char)
  return width
}

/** 英文單字不拆、中文逐字斷行；混合內容依寬度貪婪填充。 */
export function wrapText(value: string, width: number): string[] {
  if (width <= 1) return [""]
  const lines: string[] = []
  let line = ""
  let used = 0
  const flush = () => {
    lines.push(line.replace(/ +$/, ""))
    line = ""
    used = 0
  }
  const chars = [...value]
  let index = 0
  while (index < chars.length) {
    const char = chars[index]
    if (char === " ") {
      if (used + 1 > width) flush()
      else {
        line += char
        used += 1
      }
      index += 1
      continue
    }
    const isWord = charWidth(char) === 1 && /[A-Za-z0-9_./:%,+-]/.test(char)
    if (isWord) {
      let word = ""
      while (index < chars.length && charWidth(chars[index]) === 1 && /[A-Za-z0-9_./:%,+-]/.test(chars[index])) {
        word += chars[index]
        index += 1
      }
      const wordWidth = textWidth(word)
      if (used + wordWidth > width && used > 0) flush()
      if (wordWidth <= width) {
        line += word
        used += wordWidth
      } else {
        // 超長單字硬切，避免撐破版面。
        for (const piece of word) {
          if (used + 1 > width) flush()
          line += piece
          used += 1
        }
      }
      continue
    }
    const charW = charWidth(char)
    if (used + charW > width && used > 0) flush()
    line += char
    used += charW
    index += 1
  }
  if (line) flush()
  return lines.length > 0 ? lines : [""]
}

/** 解析結果：null 代表這個目錄根本不是 OpenSpec 專案。 */
export type ResolvedRoot = { path: string; storeId?: string } | { unresolved: string } | null

export type ContextRunner = (dir: string) => Promise<string>

const TITLE_ESCAPE = /\x1B\[[0-?]*[ -/]*[@-~]/g
const TITLE_CONTROL = /[\u0000-\u001f\u007f-\u009f]/g

function cleanTitle(value: string): string {
  return value.replace(TITLE_ESCAPE, "").replace(TITLE_CONTROL, "").trim()
}

/** 解析 tasks.md 的核取方塊；id 沿用 OpenSpec 的 `1.1` 格式，並記下任務所在的 `##` 標題。 */
export function parseTasks(markdown: string): Task[] {
  const tasks: Task[] = []
  let group: string | undefined
  let headingChanged = false
  for (const line of markdown.split(/\r?\n/)) {
    // 只認第二層標題；`#` 是整份文件標題，`###` 以下視為大項內的細節。
    const heading = /^##\s+(.+)$/.exec(line)
    if (heading) {
      group = cleanTitle(heading[1]) || undefined
      headingChanged = true
      continue
    }
    const match = /^-\s*\[([^\]]*)\]\s+(\S+)\s+(.*)$/.exec(line)
    if (!match) continue
    tasks.push({
      id: match[2],
      title: cleanTitle(match[3]),
      done: match[1].trim().toLowerCase() === "x",
      ...(group ? { group } : {}),
      ...(headingChanged && group && tasks.at(-1)?.group === group ? { groupStart: true } : {}),
    })
    headingChanged = false
  }
  return tasks
}

export function hasOpenSpec(dir: string): boolean {
  return existsSync(join(dir, "openspec"))
}

/** 解析 `openspec context --json`；root 為 null 時要區分「非 OpenSpec 專案」與「宣告錯誤」。 */
export function parseContext(dir: string, stdout: string): ResolvedRoot {
  let payload: unknown
  try {
    payload = JSON.parse(stdout)
  } catch {
    return hasOpenSpec(dir) ? { unresolved: "OpenSpec context 回傳無效的 JSON" } : null
  }

  const data = payload as {
    root?: { path?: unknown; store_id?: unknown } | null
    status?: Array<{ message?: unknown }>
  }

  const path = data?.root?.path
  if (typeof path === "string" && path.length > 0) {
    const storeId = data.root?.store_id
    return typeof storeId === "string" && storeId.length > 0 ? { path, storeId } : { path }
  }

  // 沒有 openspec/ 的專案到處都是，不要在那裡顯示問號。
  if (!hasOpenSpec(dir)) return null

  const message = (data?.status ?? []).find((entry) => typeof entry?.message === "string")?.message
  return { unresolved: typeof message === "string" ? message : "無法解析 OpenSpec root" }
}

/** 預設 runner；Windows 的 openspec 是 .cmd，必須經 shell。root: null 也是 exit 1，所以看 stdout 不看 exit code。 */
// CLI 冷啟動可能超過五秒，不能把正常但較慢的 root 偵測提早終止。
export function runContext(dir: string, timeout = 30000): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      "openspec",
      ["context", "--json"],
      { cwd: dir, shell: true, timeout, windowsHide: true },
      (error, stdout) => {
        if (stdout && stdout.trim().length > 0) resolve(stdout)
        else reject(error ?? new Error("openspec context 沒有輸出"))
      },
    )
  })
}

/**
 * 這個目錄可能屬於 OpenSpec 專案：目錄本身有 openspec/，或 Git 邊界內的上層 openspec/ 裡有
 * config.yaml、config.yml、changes 或 specs。使用外部 store 的專案也會放 openspec/config.yaml 指向 store，
 * 所以都沒有就一定不是 OpenSpec 專案。
 * 上層要看內容：OpenSpec CLI 的全域資料夾（如 AppData\Local\openspec）也叫這個名字，但不是專案。
 */
export function nearOpenSpec(dir: string): boolean {
  const markers = ["config.yaml", "config.yml", "changes", "specs"]
  let current = resolve(dir)
  if (hasOpenSpec(current)) return true
  for (;;) {
    // 根目錄本身已檢查過；worktree 的 .git 是檔案，也要停止向上找。
    if (existsSync(join(current, ".git"))) return false
    const parent = dirname(current)
    if (parent === current) return false
    current = parent
    if (markers.some((name) => existsSync(join(current, "openspec", name)))) return true
  }
}

export async function resolveRoot(dir: string, run: ContextRunner = runContext): Promise<ResolvedRoot> {
  // 不是 OpenSpec 專案（例如完全沒有 openspec/ 的 repo）就不執行 CLI，省下每次切換 session 都起一個行程。
  if (!nearOpenSpec(dir)) return null
  try {
    return parseContext(dir, await run(dir))
  } catch {
    return hasOpenSpec(dir)
      ? { unresolved: "OpenSpec root 偵測失敗，請確認 openspec context --json 可正常執行" }
      : null
  }
}

export type RootResolver = {
  /** 被較新的解析取代時回傳 undefined，呼叫端應直接忽略。 */
  resolve: (dir: string) => Promise<ResolvedRoot | undefined>
  forget: (dir: string) => void
}

/** 依目錄快取；同時只採納最後一次解析，避免切換專案時舊結果覆蓋新結果。 */
export function createRootResolver(run: ContextRunner = runContext): RootResolver {
  const cache = new Map<string, ResolvedRoot>()
  let latest = 0

  return {
    async resolve(dir) {
      if (cache.has(dir)) return cache.get(dir)
      const request = ++latest
      const result = await resolveRoot(dir, run)
      if (request !== latest) return undefined
      // 否定結果是當下檔案狀態的函式，專案可能接著才初始化，所以不快取。
      if (result !== null && !("unresolved" in result)) cache.set(dir, result)
      return result
    },
    forget(dir) {
      cache.delete(dir)
    },
  }
}

/**
 * 綁定 fs.watch：目標不存在時退到最近存在的上層目錄，目標出現後才改成遞迴監看目標。
 * 只在綁定路徑或目錄本體改變時重綁，避免每次存檔都重建 watcher。
 * 目標本身被刪除時 Windows 的遞迴 watcher 不會發事件，因此另以非遞迴方式監看上層目錄補足。
 */
function watchNearest(target: string, onChange: () => void): () => void {
  const goal = resolve(target)
  let watcher: FSWatcher | undefined
  let parentWatcher: FSWatcher | undefined
  let bound = ""
  let boundIdentity = ""
  let closed = false
  let timer: ReturnType<typeof setTimeout> | undefined

  const nearest = (path: string): string | undefined => {
    let current = resolve(path)
    for (;;) {
      if (existsSync(current)) return current
      const parent = dirname(current)
      if (parent === current) return undefined
      current = parent
    }
  }

  /** 以 dev+ino 辨識目錄本體；同路徑刪除後重建會得到不同值。 */
  const identityOf = (path: string): string => {
    try {
      const stat = statSync(path, { bigint: true })
      return `${stat.dev}:${stat.ino}`
    } catch {
      return ""
    }
  }

  const schedule = () => {
    if (closed) return
    if (timer) clearTimeout(timer)
    timer = setTimeout(() => {
      timer = undefined
      bind()
      onChange()
    }, 150)
  }

  /**
   * Windows 上遞迴監看的目錄本身被刪除後，fs.watch 會無限重複發出 rename 事件，
   * 持續重設 debounce 使 onChange 永遠不觸發；偵測到目錄本體已變就立即關閉舊 watcher。
   */
  const onEvent = () => {
    if (closed) return
    if (watcher && identityOf(bound) !== boundIdentity) {
      watcher.close()
      watcher = undefined
    }
    schedule()
  }

  const open = (path: string, recursive: boolean): FSWatcher | undefined => {
    try {
      const created = watch(path, { recursive }, onEvent)
      // watcher 出錯後即失效，交由下一次重綁接手。
      created.on("error", () => {
        bound = ""
        schedule()
      })
      return created
    } catch {
      return undefined
    }
  }

  const bind = () => {
    const next = nearest(goal) ?? ""
    const identity = next ? identityOf(next) : ""
    if (next === bound && identity === boundIdentity) return
    watcher?.close()
    parentWatcher?.close()
    watcher = undefined
    parentWatcher = undefined
    bound = next
    boundIdentity = identity
    if (!next) return

    watcher = open(next, next === goal)
    if (!watcher) {
      bound = ""
      boundIdentity = ""
      return
    }
    if (next === goal) {
      const parent = dirname(goal)
      if (parent !== goal) parentWatcher = open(parent, false)
    }
  }

  bind()

  return () => {
    closed = true
    if (timer) clearTimeout(timer)
    watcher?.close()
    parentWatcher?.close()
  }
}

/** 只在 config.yaml/config.yml 或 openspec/ 本身出現／消失時通知，避免 tasks.md 的勾選也觸發重新解析。 */
export function watchConfig(dir: string, onChange: () => void): () => void {
  const configDir = join(dir, "openspec")
  const stampOf = () => {
    for (const name of ["config.yaml", "config.yml"]) {
      try {
        return String(statSync(join(configDir, name)).mtimeMs)
      } catch {}
    }
    return existsSync(configDir) ? "dir" : ""
  }

  let stamp = stampOf()
  return watchNearest(configDir, () => {
    const next = stampOf()
    if (next === stamp) return
    stamp = next
    onChange()
  })
}

/** 監看 changes 目錄，150ms debounce；目錄後建也會接上。回傳卸載函式。 */
export function watchBoard(dir: string, onChange: () => void): () => void {
  return watchNearest(join(dir, "openspec", "changes"), onChange)
}

export function loadBoard(dir: string): BoardState {
  if (!hasOpenSpec(dir)) return { kind: "no-openspec" }

  const changesDir = join(dir, "openspec", "changes")
  let entries
  try {
    entries = readdirSync(changesDir, { withFileTypes: true })
  } catch {
    return { kind: "no-changes" }
  }

  const changes: Change[] = []
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name === "archive" || entry.name.startsWith(".")) continue

    const root = join(changesDir, entry.name)
    const file = join(root, "tasks.md")
    let tasks: Task[] = []
    try {
      tasks = parseTasks(readFileSync(file, "utf8"))
    } catch {
      tasks = []
    }

    let mtime = 0
    try {
      mtime = statSync(file).mtimeMs
    } catch {
      try {
        mtime = statSync(root).mtimeMs
      } catch {}
    }

    const done = tasks.filter((task) => task.done).length
    const next = tasks.find((task) => !task.done)
    changes.push({
      name: entry.name,
      tasks,
      done,
      total: tasks.length,
      ...(next ? { next } : {}),
      mtime,
    })
  }

  if (changes.length === 0) return { kind: "no-changes" }

  // 未完成優先、空 change 次之、全部完成沉底；同組依最近修改時間與名稱排序。
  const rank = (change: Change) => change.total === 0 ? 1 : change.done === change.total ? 2 : 0
  changes.sort((left, right) =>
    rank(left) - rank(right) || right.mtime - left.mtime || left.name.localeCompare(right.name))
  return {
    kind: "ready",
    changes,
    done: changes.reduce((sum, change) => sum + change.done, 0),
    total: changes.reduce((sum, change) => sum + change.total, 0),
  }
}

/** GUI 的資料來源綁定單一 location；首次讀取才監看，卸載後不再建立 watcher。 */
// GUI 初讀會與 server 啟動競爭 I/O，容許 CLI 冷啟動；TUI 保留原本 5 秒上限。
export function createBoardSource(dir: string, changed: () => void, run: ContextRunner = (target) => runContext(target, 15000)) {
  const resolver = createRootResolver(run)
  let state: BoardState = { kind: "no-openspec" }
  let rootPath: string | undefined
  let stopConfig: (() => void) | undefined
  let stopChanges: (() => void) | undefined
  let revision = 0
  let disposed = false
  let latestRead: Promise<BoardState>

  const read = (refresh = false): Promise<BoardState> => {
    if (disposed) return Promise.resolve(state)
    stopConfig ??= watchConfig(dir, () => {
      void read(true).then(() => { if (!disposed) changed() })
    })
    if (refresh) resolver.forget(dir)
    const request = ++revision
    latestRead = resolver.resolve(dir).then((root): BoardState | Promise<BoardState> => {
      if (disposed) return state
      // 多視窗或事件同時讀取時，舊請求須等待新結果，不能回傳過期快取供操作使用。
      if (request !== revision) return latestRead
      if (root === undefined) return state

      const nextPath = root && "path" in root ? root.path : undefined
      if (rootPath !== nextPath) {
        stopChanges?.()
        stopChanges = nextPath ? watchBoard(nextPath, changed) : undefined
        rootPath = nextPath
      }
      state = root === null
        ? { kind: "no-openspec" }
        : "unresolved" in root
          ? { kind: "unresolved", message: root.unresolved }
          : loadBoard(root.path)
      return state
    })
    return latestRead
  }

  return {
    read,
    root: () => rootPath,
    dispose() {
      disposed = true
      revision++
      stopConfig?.()
      stopChanges?.()
    },
  }
}

export function formatFooter(state: BoardState): string | undefined {
  if (state.kind === "unresolved") return "openspec ?"
  if (state.kind !== "ready") return undefined
  return `openspec ${state.done}/${state.total} (${state.changes.length})`
}

export function previewTasks(change: Change, expanded: boolean): Task[] {
  return expanded ? change.tasks : change.tasks.slice(0, 3)
}

/** 量表格數與百分比；完成數超出範圍時夾在 0..total。 */
export type Gauge = { filled: number; empty: number; percent: number }

export function gauge(done: number, total: number, width: number): Gauge {
  const cells = Math.max(0, Math.floor(width))
  const completed = Math.min(Math.max(0, done), Math.max(0, total))
  const percent = total > 0 ? Math.round((completed / total) * 100) : 0
  if (total <= 0 || cells === 0) return { filled: 0, empty: cells, percent }
  const filled = Math.max(0, Math.min(cells, Math.round((completed / total) * cells)))
  return { filled, empty: cells - filled, percent }
}

/**
 * 判斷任務是否開啟新的大項，供畫面在大項之間留白或加上標題。
 * 有 `##` 標題時以標題切分；都沒有標題時，以編號的大項數字切分（如 1.x 之後的 2.1）。
 */
export function startsTaskGroup(tasks: readonly Task[], index: number): boolean {
  if (index <= 0 || index >= tasks.length) return false
  const previous = tasks[index - 1]
  const current = tasks[index]
  if (current.groupStart) return true
  if (previous.group !== undefined || current.group !== undefined) return previous.group !== current.group
  return current.id.split(".")[0] !== previous.id.split(".")[0]
}

const FOOTER_ACTIONS = ["a 執行", "u 更新", "x 封存"]
const FOOTER_MORE = ["Enter 展開/收合", "c 全部收合", "g 下一項", "f 只看未完成", "↑↓ 移動", "r 重新載入", "q/Esc 關閉"]

/**
 * 看板底部的快捷鍵，依寬度換行；每個「按鍵＋說明」不拆開，回傳每行的按鍵組。
 * 收起時只列三個主要操作與「? 快捷鍵」；展開時先列主要操作，再列其餘按鍵並以「? 收起」結尾。
 */
export function footerLines(help: boolean, width: number): string[][] {
  const rows = help ? [FOOTER_ACTIONS, [...FOOTER_MORE, "? 收起"]] : [[...FOOTER_ACTIONS, "? 快捷鍵"]]
  const lines: string[][] = []
  for (const row of rows) {
    let current: string[] = []
    for (const group of row) {
      const candidate = [...current, group]
      if (current.length > 0 && textWidth(candidate.join("  ")) > width) {
        lines.push(current)
        current = [group]
      } else {
        current = candidate
      }
    }
    if (current.length > 0) lines.push(current)
  }
  return lines
}

export type TaskGroupHeader = { title: string; done: number; total: number }

/**
 * 回傳這個任務上方要顯示的大項標題與該大項的完成數；不是大項第一筆、或大項沒有標題時回傳 undefined。
 * 完成數以完整任務清單計算，即使畫面只預覽前幾筆也一致。
 */
export function taskGroupHeader(tasks: readonly Task[], index: number): TaskGroupHeader | undefined {
  const first = tasks[index]
  if (!first?.group || (index > 0 && !startsTaskGroup(tasks, index))) return undefined
  let done = 0
  let total = 0
  for (let at = index; at < tasks.length && (at === index || !startsTaskGroup(tasks, at)); at++) {
    total++
    if (tasks[at].done) done++
  }
  return { title: first.group, done, total }
}

/** 存檔保留仍存在的 change；清空專案狀態時一併重設展開清單。 */
export function retainExpanded(expanded: ReadonlySet<string>, state: BoardState): Set<string> {
  const names = new Set(state.kind === "ready" ? state.changes.map((change) => change.name) : [])
  return new Set([...expanded].filter((name) => names.has(name)))
}

/** 封存確認文案；仍有未完成任務時明確提示數量，由使用者決定是否照樣封存。 */
export function archivePrompt(change: Change): string {
  const left = change.total - change.done
  return left > 0
    ? `${change.name}：還有 ${left} 個任務未完成，仍要移到 archive 並更新主 spec？`
    : `${change.name}：移到 archive 並更新主 spec？`
}

export function stepIndex(current: number, delta: number, count: number): number {
  if (count <= 0) return 0
  return (current + delta + count) % count
}

/** 看板上可用方向鍵選取的一列；沒有 task 代表 change 標題列。 */
export type Section = TaskGroupHeader & { key: string; folded: boolean; start: number }
export type BoardRow = { change: Change; task?: Task; section?: Section }
export type View = { expanded: string[]; folds: Record<string, boolean>; position?: string }

export function sections(change: Change, folds: View["folds"]) {
  const counts = new Map<string, number>()
  const result: Section[] = []
  change.tasks.forEach((_, start) => {
    const h = taskGroupHeader(change.tasks, start)
    if (!h) return
    const n = counts.get(h.title) ?? 0
    counts.set(h.title, n + 1)
    const key = JSON.stringify([change.name, h.title, n])
    result.push({ ...h, start, key, folded: folds[key] ?? h.done === h.total })
  })
  return result
}

export function restoreView(raw: unknown, changes: Change[], preview = false): View {
  const view = raw as Partial<View> | null
  const names = Array.isArray(raw) ? raw : view?.expanded
  const expanded = changes.filter(c => c.total && Array.isArray(names) && names.includes(c.name)).map(c => c.name)
  const folds: View["folds"] = {}
  for (const change of changes) {
    for (const s of sections(change, {})) {
      const saved = view?.folds?.[s.key]
      // 只記錄與預設不同的偏好，完成狀態切換後自動失效。
      if (typeof saved === "boolean" && saved !== s.folded) folds[s.key] = saved
    }
  }
  const position = typeof view?.position === "string" ? view.position : undefined
  const rows = boardRows(changes, new Set(expanded), folds, preview)
  const row = rows[resolveSelection(rows, position, 0)]
  return { expanded, folds, position: row && position ? rowKey(row) : undefined }
}

/** 列出可選取列：每張 change 的標題，以及已展開 change（有任務）的每個任務。 */
export function boardRows(changes: readonly Change[], expanded: ReadonlySet<string>, folds: View["folds"] = {}, preview = false): BoardRow[] {
  const rows: BoardRow[] = []
  for (const change of changes) {
    rows.push({ change })
    const open = expanded.has(change.name)
    if (!open && !preview) continue
    const headers = new Map(sections(change, folds).map(s => [s.start, s]))
    let folded = false
    change.tasks.forEach((task, i) => {
      if (!open && i >= 3) return
      const section = headers.get(i)
      if (section) rows.push({ change, section })
      if (section || !task.group) folded = !!section?.folded
      if (!folded) rows.push({ change, task })
    })
  }
  return rows
}

export function toggleFold(folds: View["folds"], section: Section) {
  const next = { ...folds }
  if (section.key in next) delete next[section.key]
  else next[section.key] = !section.folded
  return next
}

/** 選取列的識別值；以 change 名稱與任務 id 組成，檔案重新載入後仍能找回同一列。 */
export function rowKey(row: BoardRow): string {
  if (row.section) return `${row.change.name}\0#${row.section.key}`
  return row.task ? `${row.change.name}\u0000${row.task.id}` : row.change.name
}

/** 依 key 找回選取列；任務列消失時退回所屬 change 標題，change 也消失時把原位置夾在範圍內。 */
export function resolveSelection(rows: readonly BoardRow[], key: string | undefined, fallback: number): number {
  if (rows.length === 0) return 0
  if (key !== undefined) {
    const exact = rows.findIndex((row) => rowKey(row) === key)
    if (exact >= 0) return exact
    const name = key.split("\u0000")[0]
    const group = rows.findIndex(({ change, section }) => change.name === name && section?.folded &&
      change.tasks.slice(section.start, section.start + section.total).some(task => rowKey({ change, task }) === key))
    if (group >= 0) return group
    const header = rows.findIndex((row) => !row.task && row.change.name === name)
    if (header >= 0) return header
  }
  return Math.min(Math.max(0, fallback), rows.length - 1)
}

/** 跨 change 的下一個未完成任務，供看板提示與快速跳轉。 */
export function nextUp(changes: readonly Change[]): { change: Change; task: Task } | undefined {
  for (const change of changes) {
    if (change.next) return { change, task: change.next }
  }
  return undefined
}

/** 只看未完成：保留未完成與空 change，隱藏全部完成的 change。 */
export function openChanges(changes: readonly Change[]): Change[] {
  return changes.filter((change) => change.total === 0 || change.done < change.total)
}

/** 跨 session 的動作鎖：避免兩個入口同時對同一 change 送出 apply/archive。 */
export type LockOwner = { session: string; pid: number; at: number }
export type LockResult = { ok: true } | { ok: false; holder: LockOwner }

// shortcut: 租約制、agent 不續租，超過 TTL 即允許接手。
const LOCK_TTL_MS = 30 * 60_000

export function lockPath(root: string, change: string): string {
  return join(root, "openspec", ".board-locks", `${encodeURIComponent(change)}.json`)
}

function readOwner(file: string): LockOwner | undefined {
  try {
    const value: unknown = JSON.parse(readFileSync(file, "utf8"))
    if (typeof value !== "object" || value === null) return undefined
    const holder = value as Partial<LockOwner>
    if (typeof holder.session !== "string" || typeof holder.pid !== "number" || typeof holder.at !== "number") return undefined
    return { session: holder.session, pid: holder.pid, at: holder.at }
  } catch {
    return undefined
  }
}

/** 原子建立 lock；壞檔或超過 TTL 視為可接手，清掉後重試一次。 */
export function acquireLock(root: string, change: string, owner: LockOwner, now = Date.now()): LockResult {
  const file = lockPath(root, change)
  try {
    mkdirSync(dirname(file), { recursive: true })
  } catch {
    return { ok: false, holder: owner }
  }
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      writeFileSync(file, JSON.stringify(owner), { flag: "wx" })
      return { ok: true }
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (code !== "EEXIST") return { ok: false, holder: readOwner(file) ?? owner }
      const holder = readOwner(file)
      if (!holder || now - holder.at > LOCK_TTL_MS) {
        // Windows 上開著的檔案無法刪除；刪不掉就讓 TTL 接手。
        try { unlinkSync(file) } catch {}
        continue
      }
      return { ok: false, holder }
    }
  }
  return { ok: false, holder: readOwner(file) ?? owner }
}

/** 只釋放自己的 lock；別人的 session 或已消失的檔案都直接忽略。 */
export function releaseLock(root: string, change: string, session: string): void {
  const file = lockPath(root, change)
  const holder = readOwner(file)
  if (!holder || holder.session !== session) return
  try { unlinkSync(file) } catch {}
}

/** 面板動作對應的 OpenSpec skill。 */
export const SKILLS = {
  apply: "openspec-apply-change",
  archive: "openspec-archive-change",
  update: "openspec-update-change",
} as const

export type DispatchOptions = {
  change: Change
  scope: "all" | "archive" | "update"
  send: (skill: string, text: string) => Promise<void>
  notify: (message: string, variant: "success" | "warning") => void
}

/** 以 skill 觸發整張 change 的動作；失敗時退回顯示 skill 名稱與參數。 */
export async function dispatchAction(options: DispatchOptions): Promise<boolean> {
  const skill =
    options.scope === "archive" ? SKILLS.archive : options.scope === "update" ? SKILLS.update : SKILLS.apply
  const text = options.change.name
  if (options.scope === "all" && !options.change.next) {
    options.notify("沒有未完成任務", "warning")
    return false
  }

  try {
    await options.send(skill, text)
    options.notify(`已送出 ${skill} ${text}`, "success")
    return true
  } catch {
    options.notify(`${skill} ${text}`, "warning")
    return false
  }
}
