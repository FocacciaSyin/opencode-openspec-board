import { strict as assert } from "node:assert"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, before, describe, test } from "node:test"
import {
  boardRows,
  charWidth,
  createRootResolver,
  archivePrompt,
  dispatchAction,
  footerLines,
  formatFooter,
  gauge,
  loadBoard,
  parseContext,
  parseTasks,
  previewTasks,
  nextUp,
  openChanges,
  resolveSelection,
  retainExpanded,
  resolveRoot,
  rowKey,
  startsTaskGroup,
  stepIndex,
  taskGroupHeader,
  textWidth,
  watchBoard,
  watchConfig,
  wrapText,
  type Change,
  type BoardState,
} from "./board.ts"

function change(name: string, total: number, done = 0): Change {
  const tasks = Array.from({ length: total }, (_, index) => ({
    id: `1.${index + 1}`,
    title: `task ${index + 1}`,
    done: index < done,
  }))
  return { name, tasks, total, done, next: tasks.find((task) => !task.done), mtime: 0 }
}

describe("parseTasks", () => {
  test("reads checked and unchecked tasks with ids", () => {
    const tasks = parseTasks("- [ ] 1.1 第一個\n- [x] 1.2 第二個\n- [X] 1.3 第三個")
    assert.deepEqual(tasks.map((task) => [task.id, task.done]), [["1.1", false], ["1.2", true], ["1.3", true]])
  })

  test("ignores headings, bullets without checkboxes and workflow follow-up", () => {
    const tasks = parseTasks("## 1. 群組\n- 不是任務\n- [ ] 2.1 真任務\n- 專案審查通過後封存")
    assert.equal(tasks.length, 1)
    assert.equal(tasks[0].id, "2.1")
  })

  test("strips ANSI escapes and control characters from titles", () => {
    const tasks = parseTasks("- [ ] 1.1 \u001b[31m紅色\u001b[0m\u0007 任務")
    assert.equal(tasks[0].title, "紅色 任務")
  })

  // 任務記下所在的 `##` 標題；`#` 文件標題與 `###` 細節標題不改變所屬大項。
  test("records the level-two heading each task belongs to", () => {
    const tasks = parseTasks("# Tasks\n\n## 1. 基礎建設\n- [x] 1.1 a\n### 細節\n- [ ] 1.2 b\n\n## 2. \u001b[31mAPI\u001b[0m\n- [ ] 2.1 c")
    assert.deepEqual(tasks.map((task) => task.group), ["1. 基礎建設", "1. 基礎建設", "2. API"])
  })

  // 沒寫 `##` 標題的 tasks.md 不帶 group 欄位，維持原本的資料形狀。
  test("omits the group field when tasks have no heading", () => {
    const tasks = parseTasks("- [ ] 1.1 a\n## 2. 有標題\n- [ ] 2.1 b")
    assert.equal("group" in tasks[0], false)
    assert.equal(tasks[1].group, "2. 有標題")
  })
})

describe("loadBoard", () => {
  let root = ""

  before(() => {
    root = mkdtempSync(join(tmpdir(), "openspec-board-"))
  })

  after(() => {
    rmSync(root, { recursive: true, force: true })
  })

  test("no openspec directory", () => {
    assert.equal(loadBoard(join(root, "empty")).kind, "no-openspec")
  })

  test("openspec without changes", () => {
    const dir = join(root, "no-changes")
    mkdirSync(join(dir, "openspec", "changes"), { recursive: true })
    assert.equal(loadBoard(dir).kind, "no-changes")
  })

  // 同次讀取保留所有任務的順序與完成狀態供 TUI／GUI 顯示，且不改變進度、下一項與封存排除行為。
  test("counts tasks, finds next and skips archive", () => {
    const dir = join(root, "project")
    const changes = join(dir, "openspec", "changes")
    mkdirSync(join(changes, "alpha"), { recursive: true })
    mkdirSync(join(changes, "beta"), { recursive: true })
    mkdirSync(join(changes, "archive", "old"), { recursive: true })
    mkdirSync(join(changes, "draft"), { recursive: true })
    writeFileSync(join(changes, "alpha", "tasks.md"), "- [ ] 1.1 a\n- [x] 1.2 b\n- [ ] 1.3 c\n")
    writeFileSync(join(changes, "beta", "tasks.md"), "- [x] 2.1 done\n")
    writeFileSync(join(changes, "archive", "old", "tasks.md"), "- [ ] 9.9 ignored\n")

    const state = loadBoard(dir)
    assert.equal(state.kind, "ready")
    if (state.kind !== "ready") return
    assert.equal(state.changes.length, 3)
    assert.equal(state.done, 2)
    assert.equal(state.total, 4)

    const alpha = state.changes.find((item) => item.name === "alpha")
    assert.equal(alpha?.done, 1)
    assert.equal(alpha?.total, 3)
    assert.equal(alpha?.next?.id, "1.1")
    assert.deepEqual(alpha?.tasks, [
      { id: "1.1", title: "a", done: false },
      { id: "1.2", title: "b", done: true },
      { id: "1.3", title: "c", done: false },
    ])

    const beta = state.changes.find((item) => item.name === "beta")
    assert.equal(archivePrompt(beta!), "beta：移到 archive 並更新主 spec？")
    assert.deepEqual(beta?.tasks, [{ id: "2.1", title: "done", done: true }])
    // RPC 在 JSON 編碼前驗證，不能保留 next: undefined。
    assert.equal(Object.hasOwn(beta!, "next"), false)

    const draft = state.changes.find((item) => item.name === "draft")
    assert.equal(archivePrompt(draft!), "draft：移到 archive 並更新主 spec？")
    assert.deepEqual(draft?.tasks, [])
    assert.equal(Object.hasOwn(draft!, "next"), false)

    // 未完成優先、空 change 次之、全部完成沉底。
    assert.deepEqual(state.changes.map((item) => item.name), ["alpha", "draft", "beta"])
  })
})

describe("board ordering helpers", () => {
  const task = (id: string, done = false) => ({ id, title: id, done })
  const change = (name: string, tasks: ReturnType<typeof task>[], mtime = 0): Change => ({
    name,
    tasks,
    done: tasks.filter((item) => item.done).length,
    total: tasks.length,
    ...(tasks.find((item) => !item.done) ? { next: tasks.find((item) => !item.done) } : {}),
    mtime,
  })

  // 跨 change 找出第一個未完成任務，空 change 跳過。
  test("nextUp skips empty and completed changes", () => {
    const values = [
      change("empty", []),
      change("done", [task("1.1", true)]),
      change("alpha", [task("1.1", true), task("1.2")]),
      change("beta", [task("2.1")]),
    ]
    assert.equal(nextUp(values)?.change.name, "alpha")
    assert.equal(nextUp(values)?.task.id, "1.2")
    assert.equal(nextUp([change("empty", []), change("done", [task("1.1", true)])]), undefined)
  })

  // 只看未完成：隱藏全部完成，保留未完成與空 change。
  test("openChanges keeps unfinished and empty changes", () => {
    const values = [
      change("empty", []),
      change("done", [task("1.1", true)]),
      change("alpha", [task("1.1")]),
    ]
    assert.deepEqual(openChanges(values).map((item) => item.name), ["empty", "alpha"])
  })
})

describe("board tasks", () => {
  // 預覽依原始順序取前三個，已完成任務與長標題不被篩除或截斷。
  test("previews the first three tasks including completed tasks", () => {
    const item = change("alpha", 5, 2)
    item.tasks[0].title = "很長的中文任務與 C:/very/long/path/without/spaces ".repeat(10)
    const original = structuredClone(item)
    assert.deepEqual(previewTasks(item, false), item.tasks.slice(0, 3))
    assert.deepEqual(previewTasks(item, false).map((task) => task.done), [true, true, false])
    assert.deepEqual(previewTasks(item, true), item.tasks)
    assert.deepEqual(item, original)
  })

  // 零至三項不遺漏，四項以上只限制預覽數；全部完成仍能展開閱讀。
  test("previews zero to five tasks even when all are completed", () => {
    for (let total = 0; total <= 5; total++) {
      const item = change("alpha", total, total)
      assert.equal(previewTasks(item, false).length, Math.min(3, total))
      assert.deepEqual(previewTasks(item, true), item.tasks)
      assert.equal(item.total - previewTasks(item, false).length, Math.max(0, total - 3))
    }
  })

  // 量表依完成比例填入格數；百分比四捨五入，完成數超出範圍時夾住。
  test("gauge computes filled cells and percent", () => {
    assert.deepEqual(gauge(2, 5, 10), { filled: 4, empty: 6, percent: 40 })
    assert.deepEqual(gauge(0, 5, 10), { filled: 0, empty: 10, percent: 0 })
    assert.deepEqual(gauge(5, 5, 10), { filled: 10, empty: 0, percent: 100 })
    assert.deepEqual(gauge(99, 5, 10), { filled: 10, empty: 0, percent: 100 })
    assert.deepEqual(gauge(-3, 5, 10), { filled: 0, empty: 10, percent: 0 })
  })

  test("gauge rounds cells and handles empty totals or widths", () => {
    assert.deepEqual(gauge(1, 3, 10), { filled: 3, empty: 7, percent: 33 })
    assert.deepEqual(gauge(2, 3, 10), { filled: 7, empty: 3, percent: 67 })
    assert.deepEqual(gauge(0, 0, 10), { filled: 0, empty: 10, percent: 0 })
    assert.deepEqual(gauge(2, 5, 0), { filled: 0, empty: 0, percent: 40 })
  })

  // 大項編號改變時才分段：首項與同大項不留白，1.x 接 2.1、2.x 接 10.1 都視為新大項。
  test("starts a new group only when the major task number changes", () => {
    const tasks = parseTasks("- [x] 1.1 a\n- [x] 1.2 b\n- [ ] 2.1 c\n- [ ] 2.2 d\n- [ ] 10.1 e")
    assert.deepEqual(tasks.map((_, index) => startsTaskGroup(tasks, index)), [false, false, true, false, true])
    assert.equal(startsTaskGroup(tasks, 5), false)
  })

  // 收起時底部只有主要操作與「? 快捷鍵」，寬度足夠時維持一行。
  test("footer shows only primary actions and the help hint when collapsed", () => {
    assert.deepEqual(footerLines(false, 60), [["a 執行", "u 更新", "x 封存", "? 快捷鍵"]])
  })

  // 展開後列出全部快捷鍵並以「? 收起」結尾；主要操作固定獨佔第一段。
  test("footer lists every shortcut when help is open", () => {
    const lines = footerLines(true, 200)
    assert.deepEqual(lines[0], ["a 執行", "u 更新", "x 封存"])
    assert.equal(lines.length, 2)
    assert.equal(lines[1].at(-1), "? 收起")
    assert.ok(lines[1].includes("q/Esc 關閉"))
  })

  // 窄面板時依顯示寬度換行，每個「按鍵＋說明」不拆開，每行都不超過寬度。
  test("footer wraps by display width without splitting a shortcut", () => {
    const lines = footerLines(true, 24)
    for (const line of lines) assert.ok(textWidth(line.join("  ")) <= 24 || line.length === 1)
    assert.deepEqual(lines.flat().slice(0, 3), ["a 執行", "u 更新", "x 封存"])
    assert.ok(lines.length > 2)
  })

  // 有標題時以標題切分：同一標題下編號跳號不分段，標題改變即使編號相同也分段。
  test("splits groups by heading when headings exist", () => {
    const tasks = parseTasks("## A\n- [ ] 1.1 a\n- [ ] 2.1 b\n## B\n- [ ] 2.2 c")
    assert.deepEqual(tasks.map((_, index) => startsTaskGroup(tasks, index)), [false, false, true])
  })

  // 標題列顯示在大項第一筆上方，完成數涵蓋整個大項；沒有標題或不是第一筆時不顯示。
  test("reports the heading and progress for the first task of each group", () => {
    const tasks = parseTasks("## 1. 基礎\n- [x] 1.1 a\n- [ ] 1.2 b\n## 2. API\n- [x] 2.1 c\n- [x] 2.2 d\n- [ ] 2.3 e")
    assert.deepEqual(tasks.map((_, index) => taskGroupHeader(tasks, index)), [
      { title: "1. 基礎", done: 1, total: 2 },
      undefined,
      { title: "2. API", done: 2, total: 3 },
      undefined,
      undefined,
    ])
    const plain = parseTasks("- [ ] 1.1 a\n- [ ] 2.1 b")
    assert.deepEqual(plain.map((_, index) => taskGroupHeader(plain, index)), [undefined, undefined])
  })

  const ready = (...changes: Change[]): BoardState => ({ kind: "ready", changes, done: 0, total: 0 })

  // 每張 change 狀態獨立，重新讀取、排序與縮減任務不改變仍存在的展開意圖。
  test("retains expansion by name across reloads reorder and task count changes", () => {
    const expanded = new Set(["alpha"])
    const reloaded = retainExpanded(expanded, ready(change("beta", 5), change("alpha", 2)))
    assert.deepEqual([...reloaded], ["alpha"])
    assert.equal(reloaded.has("beta"), false)
    assert.deepEqual([...retainExpanded(reloaded, ready(change("alpha", 6), change("beta", 5)))], ["alpha"])
    assert.deepEqual([...expanded], ["alpha"])
  })

  // 封存／刪除立即清理，重新建立同名 change 時不能帶回舊狀態。
  test("forgets removed changes before a same-name change is recreated", () => {
    const remaining = retainExpanded(new Set(["alpha", "beta"]), ready(change("beta", 5)))
    assert.deepEqual([...remaining], ["beta"])
    assert.deepEqual([...retainExpanded(remaining, ready(change("alpha", 5), change("beta", 5)))], ["beta"])
  })

  // 專案切換先清空 state；所有非 ready 狀態均重設，避免跨專案同名 change 混用。
  test("resets expansion when project state is cleared or unavailable", () => {
    const states: BoardState[] = [
      { kind: "no-openspec" },
      { kind: "no-changes" },
      { kind: "unresolved", message: "Unknown store" },
    ]
    for (const state of states) {
      const cleared = retainExpanded(new Set(["alpha"]), state)
      assert.equal(cleared.size, 0)
      assert.equal(retainExpanded(cleared, ready(change("alpha", 5))).size, 0)
    }
  })
})

describe("wrapText", () => {
  // 英文以空白斷行，不在單字中間切開。
  test("wraps English at spaces without splitting words", () => {
    assert.deepEqual(wrapText("hello world again", 11), ["hello world", "again"])
    assert.deepEqual(wrapText("internationalization", 6), ["intern", "ationa", "lizati", "on"])
  })

  // 中文沒有空白，逐字斷行且不超過寬度。
  test("wraps CJK per character and respects display width", () => {
    assert.deepEqual(wrapText("管理員專區擋下一般使用者", 10), ["管理員專區", "擋下一般使", "用者"])
  })

  // 混合內容：英文單字不拆，前後中文可逐字填滿。
  test("mixes CJK and English without breaking words", () => {
    assert.deepEqual(wrapText("登入成功後導向首頁並記住 session", 20), ["登入成功後導向首頁並", "記住 session"])
    assert.deepEqual(wrapText("a 中 b", 3), ["a", "中", "b"])
  })

  test("handles spaces, empty values and zero width", () => {
    assert.deepEqual(wrapText("", 10), [""])
    assert.deepEqual(wrapText("abc", 0), [""])
    assert.deepEqual(wrapText("a  b", 10), ["a  b"])
  })

  // 寬度計算以 CJK 兩欄為準，底層函式也要維持一致。
  test("measures CJK as two columns", () => {
    assert.equal(charWidth("中"), 2)
    assert.equal(charWidth("a"), 1)
    assert.equal(textWidth("中a"), 3)
  })
})

describe("parseContext", () => {
  let root = ""

  before(() => {
    root = mkdtempSync(join(tmpdir(), "openspec-context-"))
  })

  after(() => {
    rmSync(root, { recursive: true, force: true })
  })

  const project = (name: string, withOpenSpec: boolean) => {
    const dir = join(root, name)
    mkdirSync(withOpenSpec ? join(dir, "openspec") : dir, { recursive: true })
    return dir
  }

  test("local root", () => {
    const dir = project("local", true)
    assert.deepEqual(parseContext(dir, JSON.stringify({ root: { path: dir, source: "nearest" } })), { path: dir })
  })

  test("store root keeps the store id", () => {
    const dir = project("store", true)
    const store = join(root, "store-specs")
    assert.deepEqual(
      parseContext(dir, JSON.stringify({ root: { path: store, source: "declared", store_id: "demo" } })),
      { path: store, storeId: "demo" },
    )
  })

  test("unregistered store becomes unresolved with the CLI message", () => {
    const dir = project("bad-store", true)
    const message = "Unknown store 'nope'."
    assert.deepEqual(parseContext(dir, JSON.stringify({ root: null, status: [{ code: "unknown_store", message }] })), {
      unresolved: message,
    })
  })

  test("directory without openspec stays hidden", () => {
    const dir = project("plain", false)
    assert.equal(parseContext(dir, JSON.stringify({ root: null, status: [{ message: "none" }] })), null)
  })

  // 已有 OpenSpec 的專案遇到無效輸出時，必須顯示偵測失敗，不得誤報專案不存在。
  test("invalid JSON in an OpenSpec project reports a detection failure", () => {
    assert.deepEqual(parseContext(project("broken-json", true), "not json"), {
      unresolved: "OpenSpec context 回傳無效的 JSON",
    })
  })

  // 真正沒有 OpenSpec 的一般目錄，仍不因 CLI 輸出異常顯示提示。
  test("invalid JSON without an OpenSpec directory stays hidden", () => {
    assert.equal(parseContext(project("plain-broken-json", false), "not json"), null)
  })
})

describe("resolveRoot", () => {
  let root = ""
  before(() => { root = mkdtempSync(join(tmpdir(), "openspec-runner-")) })
  after(() => { rmSync(root, { recursive: true, force: true }) })

  test("stops at Git roots, including worktrees, but accepts their own external store", async () => {
    for (const kind of ["repo", "worktree"]) {
      const parent = join(root, kind)
      const repo = join(parent, "inner")
      const child = join(repo, "src")
      mkdirSync(join(parent, "openspec", "changes"), { recursive: true })
      mkdirSync(child, { recursive: true })
      if (kind === "repo") mkdirSync(join(repo, ".git"))
      else writeFileSync(join(repo, ".git"), "gitdir: ../metadata")
      let calls = 0
      const run = async () => {
        calls++
        return JSON.stringify({ root: { path: parent } })
      }
      assert.equal(await resolveRoot(child, run), null)
      assert.equal(calls, 0)
      mkdirSync(join(repo, "openspec"))
      writeFileSync(join(repo, "openspec", "config.yaml"), "store: external\n")
      assert.deepEqual(await resolveRoot(child, run), { path: parent })
      assert.equal(calls, 1)
    }
  })

  // CLI 不可用時，非 OpenSpec 專案仍保持隱藏。
  test("runner failure stays hidden without an OpenSpec directory", async () => {
    assert.equal(await resolveRoot(root, async () => { throw new Error("missing") }), null)
  })

  // 真實逾時與找不到 CLI 都會拒絕 Promise；已有 OpenSpec 時兩者都必須顯示失敗。
  test("runner failure reports unresolved for an existing OpenSpec project", async () => {
    const dir = join(root, "project")
    mkdirSync(join(dir, "openspec"), { recursive: true })
    const failures = [new Error("spawn openspec ENOENT"), Object.assign(new Error("Command failed"), { killed: true, signal: "SIGTERM" })]
    for (const failure of failures) {
      assert.deepEqual(await resolveRoot(dir, async () => { throw failure }), {
        unresolved: "OpenSpec root 偵測失敗，請確認 openspec context --json 可正常執行",
      })
    }
  })
})

describe("createRootResolver", () => {
  let base = ""
  before(() => { base = mkdtempSync(join(tmpdir(), "openspec-resolver-")) })
  after(() => { rmSync(base, { recursive: true, force: true }) })
  /** 建立一個含 openspec/config.yaml 的專案目錄，CLI 才會被呼叫。 */
  const project = (name: string) => {
    const dir = join(base, name)
    mkdirSync(join(dir, "openspec"), { recursive: true })
    writeFileSync(join(dir, "openspec", "config.yaml"), "schema: spec-driven\n")
    return dir
  }

  test("caches per directory and forget re-runs", async () => {
    const a = project("a")
    let calls = 0
    const resolver = createRootResolver(async (dir) => {
      calls += 1
      return JSON.stringify({ root: { path: dir } })
    })

    assert.deepEqual(await resolver.resolve(a), { path: a })
    assert.deepEqual(await resolver.resolve(a), { path: a })
    assert.equal(calls, 1)

    resolver.forget(a)
    await resolver.resolve(a)
    assert.equal(calls, 2)
  })

  // 「沒有 OpenSpec」不快取：專案之後才初始化時，下一次解析就會執行 CLI。
  test("does not cache a missing root", async () => {
    const later = join(base, "later")
    mkdirSync(later, { recursive: true })
    let calls = 0
    const resolver = createRootResolver(async (dir) => {
      calls += 1
      return JSON.stringify({ root: { path: dir } })
    })

    assert.equal(await resolver.resolve(later), null)
    assert.equal(calls, 0)
    project("later")
    assert.deepEqual(await resolver.resolve(later), { path: later })
    assert.equal(calls, 1, "a missing root must be resolved again")
  })

  // OpenSpec CLI 的全域資料夾也叫 openspec，但裡面沒有專案設定，不能讓底下的目錄被當成 OpenSpec 專案。
  test("ignores an openspec folder without project markers", async () => {
    const home = join(base, "home")
    mkdirSync(join(home, "openspec", "stores"), { recursive: true })
    const inside = join(home, "work")
    mkdirSync(inside, { recursive: true })
    let calls = 0
    const resolver = createRootResolver(async () => {
      calls += 1
      return JSON.stringify({ root: null })
    })
    assert.equal(await resolver.resolve(inside), null)
    assert.equal(calls, 0)
  })

  // 目錄與所有上層都沒有 openspec/ 時（例如一般的非 OpenSpec repo），不執行 CLI，直接視為沒有 OpenSpec。
  test("skips the CLI when no openspec directory exists up the tree", async () => {
    const plain = join(base, "plain-repo", "src")
    mkdirSync(plain, { recursive: true })
    let calls = 0
    const resolver = createRootResolver(async () => {
      calls += 1
      return JSON.stringify({ root: { path: "should-not-run" } })
    })
    assert.equal(await resolver.resolve(plain), null)
    assert.equal(calls, 0)
  })

  // 在專案子資料夾開 session 時，上層的 openspec/ 仍會讓 CLI 執行。
  test("runs the CLI from a subfolder of an OpenSpec project", async () => {
    const sub = join(project("nested"), "src", "feature")
    mkdirSync(sub, { recursive: true })
    let calls = 0
    const resolver = createRootResolver(async () => {
      calls += 1
      return JSON.stringify({ root: { path: "store-root" } })
    })
    assert.deepEqual(await resolver.resolve(sub), { path: "store-root" })
    assert.equal(calls, 1)
  })

  test("does not cache an unresolved store", async () => {
    const dir = mkdtempSync(join(tmpdir(), "openspec-unresolved-"))
    mkdirSync(join(dir, "openspec"), { recursive: true })

    let calls = 0
    const resolver = createRootResolver(async () => {
      calls += 1
      return JSON.stringify({ root: null, status: [{ message: "Unknown store 'nope'." }] })
    })

    const first = await resolver.resolve(dir)
    assert.ok(first !== null && "unresolved" in first)
    await resolver.resolve(dir)
    assert.equal(calls, 2, "an unresolved root must be resolved again")
    rmSync(dir, { recursive: true, force: true })
  })

  test("a slower earlier request does not win", async () => {
    const pending = new Map<string, (value: string) => void>()
    const resolver = createRootResolver((dir) => new Promise((resolve) => pending.set(dir, resolve)))
    const slow = project("slow")
    const fast = project("fast")

    const first = resolver.resolve(slow)
    const second = resolver.resolve(fast)

    pending.get(fast)!(JSON.stringify({ root: { path: fast } }))
    assert.deepEqual(await second, { path: fast })

    pending.get(slow)!(JSON.stringify({ root: { path: slow } }))
    assert.equal(await first, undefined)
  })
})

describe("stepIndex", () => {
  test("wraps in both directions", () => {
    assert.equal(stepIndex(0, 1, 3), 1)
    assert.equal(stepIndex(2, 1, 3), 0)
    assert.equal(stepIndex(0, -1, 3), 2)
    assert.equal(stepIndex(1, -1, 3), 0)
  })

  test("stays at zero without changes", () => {
    assert.equal(stepIndex(5, 1, 0), 0)
  })
})

describe("board rows", () => {
  // 只有展開的 change 會把每個任務列為可選取列；收合或零任務的 change 只有標題列。
  test("lists task rows only for expanded changes", () => {
    const alpha = change("alpha", 5, 2)
    const beta = change("beta", 2)
    const rows = boardRows([alpha, beta], new Set(["alpha", "beta"]))
    assert.deepEqual(rows.map(rowKey), [
      "alpha", "alpha\u00001.1", "alpha\u00001.2", "alpha\u00001.3", "alpha\u00001.4", "alpha\u00001.5",
      "beta", "beta\u00001.1", "beta\u00001.2",
    ])
    assert.equal(rows[1].task, alpha.tasks[0])
    assert.deepEqual(boardRows([alpha, beta], new Set()).map(rowKey), ["alpha", "beta"])
    assert.deepEqual(boardRows([change("empty", 0)], new Set(["empty"])).map(rowKey), ["empty"])
  })

  // 重新載入後依 key 找回原選取列；任務消失（如收合）退回所屬 change 標題，change 消失則夾在範圍內。
  test("resolves the selection by key with fallbacks", () => {
    const alpha = change("alpha", 5)
    const rows = boardRows([alpha, change("beta", 1)], new Set(["alpha"]))
    assert.equal(resolveSelection(rows, "alpha\u00001.3", 0), 3)
    assert.equal(resolveSelection(rows, "beta", 0), 6)

    const collapsed = boardRows([alpha, change("beta", 1)], new Set())
    assert.equal(resolveSelection(collapsed, "alpha\u00001.3", 3), 0)
    assert.equal(resolveSelection(collapsed, "gone", 9), 1)
    assert.equal(resolveSelection(collapsed, undefined, 0), 0)
    assert.equal(resolveSelection([], "alpha", 4), 0)
  })
})

describe("watchBoard", () => {
  test("notifies after a change and stops after dispose", async () => {
    const dir = mkdtempSync(join(tmpdir(), "openspec-watch-"))
    const changeDir = join(dir, "openspec", "changes", "one")
    mkdirSync(changeDir, { recursive: true })
    const file = join(changeDir, "tasks.md")
    writeFileSync(file, "- [ ] 1.1 a\n")

    let calls = 0
    const stop = watchBoard(dir, () => {
      calls += 1
    })

    writeFileSync(file, "- [x] 1.1 a\n")
    await new Promise((resolve) => setTimeout(resolve, 800))
    assert.ok(calls >= 1, "watcher should notify after a change")

    stop()
    const afterStop = calls
    writeFileSync(file, "- [ ] 1.1 a\n")
    await new Promise((resolve) => setTimeout(resolve, 400))
    assert.equal(calls, afterStop, "watcher should stop after dispose")

    rmSync(dir, { recursive: true, force: true })
  })
})

describe("watchConfig", () => {
  test("notifies when openspec appears after attach", async () => {
    const dir = mkdtempSync(join(tmpdir(), "openspec-late-config-"))
    let calls = 0
    const stop = watchConfig(dir, () => {
      calls += 1
    })

    mkdirSync(join(dir, "openspec"), { recursive: true })
    await new Promise((resolve) => setTimeout(resolve, 800))
    assert.ok(calls >= 1, "watcher should notice a new openspec directory")

    stop()
    const afterStop = calls
    writeFileSync(join(dir, "openspec", "config.yaml"), "schema: spec-driven\n")
    await new Promise((resolve) => setTimeout(resolve, 400))
    assert.equal(calls, afterStop, "watcher should stop after dispose")

    rmSync(dir, { recursive: true, force: true })
  })
})

describe("watchBoard late directories", () => {
  test("re-attaches when the changes directory appears after attach", async () => {
    const dir = mkdtempSync(join(tmpdir(), "openspec-late-board-"))
    mkdirSync(join(dir, "openspec"), { recursive: true })

    let calls = 0
    const stop = watchBoard(dir, () => {
      calls += 1
    })

    const changeDir = join(dir, "openspec", "changes", "one")
    mkdirSync(changeDir, { recursive: true })
    const file = join(changeDir, "tasks.md")
    writeFileSync(file, "- [ ] 1.1 a\n")
    await new Promise((resolve) => setTimeout(resolve, 800))
    assert.ok(calls >= 1, "watcher should notice a new changes directory")
    assert.equal(loadBoard(dir).kind, "ready")

    const attached = calls
    writeFileSync(file, "- [x] 1.1 a\n")
    await new Promise((resolve) => setTimeout(resolve, 800))
    assert.ok(calls > attached, "watcher should re-attach to the new changes directory")

    stop()
    rmSync(dir, { recursive: true, force: true })
  })

  // changes 目錄本身被刪除後重建（如切換分支），watcher 仍要接回新目錄並通知後續的勾選。
  test("re-attaches when the changes directory is removed and recreated", async () => {
    const dir = mkdtempSync(join(tmpdir(), "openspec-recreate-board-"))
    const changes = join(dir, "openspec", "changes")
    mkdirSync(join(changes, "one"), { recursive: true })
    writeFileSync(join(changes, "one", "tasks.md"), "- [ ] 1.1 a\n")

    let calls = 0
    const stop = watchBoard(dir, () => {
      calls += 1
    })

    try {
      rmSync(changes, { recursive: true })
      await new Promise((resolve) => setTimeout(resolve, 800))
      assert.ok(calls >= 1, "watcher should notice the removed changes directory")

      mkdirSync(join(changes, "two"), { recursive: true })
      writeFileSync(join(changes, "two", "tasks.md"), "- [ ] 1.1 b\n")
      await new Promise((resolve) => setTimeout(resolve, 800))
      const recreated = calls

      writeFileSync(join(changes, "two", "tasks.md"), "- [x] 1.1 b\n")
      await new Promise((resolve) => setTimeout(resolve, 800))
      assert.ok(calls > recreated, "watcher should re-attach to the recreated changes directory")
    } finally {
      stop()
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe("formatFooter", () => {
  test("hides when there is nothing to show", () => {
    assert.equal(formatFooter({ kind: "no-openspec" }), undefined)
    assert.equal(formatFooter({ kind: "no-changes" }), undefined)
    assert.equal(formatFooter({ kind: "unresolved", message: "Unknown store" }), "openspec ?")
  })

  test("formats progress", () => {
    assert.equal(formatFooter({ kind: "ready", changes: [change("a", 15), change("b", 18)], done: 2, total: 33 }), "openspec 2/33 (2)")
  })
})

describe("dispatchAction", () => {
  // 整張執行只帶 change 名稱，不再限定單一任務。
  test("sends the whole change through the apply skill", async () => {
    const calls: string[][] = []
    const ok = await dispatchAction({
      change: change("alpha", 2),
      scope: "all",
      send: async (name, text) => {
        calls.push([name, text])
      },
      notify: () => {},
    })
    assert.equal(ok, true)
    assert.deepEqual(calls, [["openspec-apply-change", "alpha"]])
  })

  // 未完成任務數須寫進封存確認文案，讓使用者知道會帶著未完成任務封存。
  test("archive prompt reports remaining tasks", () => {
    assert.equal(archivePrompt(change("alpha", 3, 1)), "alpha：還有 2 個任務未完成，仍要移到 archive 並更新主 spec？")
    assert.equal(archivePrompt(change("beta", 2, 2)), "beta：移到 archive 並更新主 spec？")
  })

  test("falls back to the skill name when sending fails", async () => {
    const notes: string[] = []
    const ok = await dispatchAction({
      change: change("beta", 3),
      scope: "all",
      send: async () => {
        throw new Error("unavailable")
      },
      notify: (message) => notes.push(message),
    })
    assert.equal(ok, false)
    assert.deepEqual(notes, ["openspec-apply-change beta"])
  })

  test("does not send when there is no next task", async () => {
    const notes: string[] = []
    const ok = await dispatchAction({
      change: change("gamma", 1, 1),
      scope: "all",
      send: async () => {},
      notify: (message) => notes.push(message),
    })
    assert.equal(ok, false)
    assert.deepEqual(notes, ["沒有未完成任務"])
  })

  test("sends the update skill", async () => {
    const calls: string[][] = []
    const ok = await dispatchAction({
      change: change("alpha", 2),
      scope: "update",
      send: async (name, text) => {
        calls.push([name, text])
      },
      notify: () => {},
    })
    assert.equal(ok, true)
    assert.deepEqual(calls, [["openspec-update-change", "alpha"]])
  })

  // 封存不檢查完成度，未完成的 change 也照樣送出。
  test("sends the archive skill even with incomplete tasks", async () => {
    const calls: string[][] = []
    const ok = await dispatchAction({
      change: change("done", 2, 1),
      scope: "archive",
      send: async (name, text) => {
        calls.push([name, text])
      },
      notify: () => {},
    })
    assert.equal(ok, true)
    assert.deepEqual(calls, [["openspec-archive-change", "done"]])
  })
})
