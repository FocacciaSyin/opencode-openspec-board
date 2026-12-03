import { strict as assert } from "node:assert"
import { mkdirSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, test } from "node:test"
import { acquireLock, type Change, type DispatchOptions } from "./board.ts"
import { openBoard, runGuiAction } from "./gui-actions.ts"

const roots: string[] = []

after(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true })
})

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "gui-action-"))
  mkdirSync(join(root, "openspec"), { recursive: true })
  roots.push(root)
  const tasks = [{ id: "1.1", title: "第一項", done: false }]
  let change: Change | undefined = { name: "alpha", tasks, done: 0, total: 1, next: tasks[0], mtime: 1 }
  const sent: unknown[] = []
  const notes: string[] = []
  let activeKey = "server\nsession-a"
  let status = "idle"
  let pending = 0
  let skills = ["openspec-apply-change", "openspec-update-change", "openspec-archive-change"]
  let confirm: (input?: unknown) => Promise<boolean> = async () => true
  let sync = async () => {}
  let refresh = async () => {}
  const data = {
    session: { status: () => status, pending: { list: () => Array(pending).fill({}) } },
    location: { skill: { sync: () => sync(), list: () => skills.map((id) => ({ id })) } },
  }
  const client = { session: { prompt: async (input: unknown) => { sent.push(input) } } }
  const session = { key: activeKey, id: "session-a", pending: false, location: { directory: root }, server: { data, client } }
  const context = {
    sessions: { current: () => ({ key: activeKey }) },
    dialogs: { confirm: (input: unknown) => confirm(input) },
    toast: { show: ({ title }: { title: string }) => { notes.push(title) } },
  }
  return {
    sent, notes, session, root,
    run: (scope: DispatchOptions["scope"]) => runGuiAction(
      context as unknown as Parameters<typeof runGuiAction>[0],
      session as unknown as Parameters<typeof runGuiAction>[1],
      () => change, scope, () => refresh()),
    setChange: (value: Change | undefined) => { change = value },
    getChange: () => change!,
    setActive: (value: string) => { activeKey = value },
    setStatus: (value: string) => { status = value },
    setPending: (value: number) => { pending = value },
    setSkills: (value: string[]) => { skills = value },
    setConfirm: (value: (input?: unknown) => Promise<boolean>) => { confirm = value },
    setSync: (value: () => Promise<void>) => { sync = value },
    setRefresh: (value: () => Promise<void>) => { refresh = value },
  }
}

// 三個執行動作都以整張 change 為參數，送出正確 skill。
for (const [scope, skill] of [
  ["all", "openspec-apply-change"],
  ["update", "openspec-update-change"],
  ["archive", "openspec-archive-change"],
] as const) {
  test(`${scope} 送至原 session 並攜帶指定 skill`, async () => {
    const f = fixture()
    if (scope === "archive") f.setChange({ ...f.getChange(), done: 1, next: undefined })
    assert.equal(await f.run(scope), true)
    assert.deepEqual(f.sent, [{ sessionID: "session-a", text: "alpha", skills: [{ id: skill }] }])
  })
}

// 忙碌、排隊、沒有未完成任務或 change 消失都不得送出整張執行。
for (const scenario of ["busy", "pending", "no-next", "missing", "new-session"] as const) {
  test(`${scenario} 阻止整張執行`, async () => {
    const f = fixture()
    if (scenario === "busy") f.setStatus("busy")
    if (scenario === "pending") f.setPending(1)
    if (scenario === "no-next") f.setChange({ ...f.getChange(), next: undefined })
    if (scenario === "missing") f.setChange(undefined)
    if (scenario === "new-session") f.session.pending = true
    assert.equal(await f.run("all"), false)
    assert.equal(f.sent.length, 0)
  })
}

// 確認取消、確認後切換 session 或變更任務，都不能繼續原操作。
for (const scenario of ["cancel", "switch", "modified", "removed"] as const) {
  test(`${scenario} 在確認後阻止整張執行`, async () => {
    const f = fixture()
    f.setConfirm(async () => {
      if (scenario === "switch") f.setActive("server\nsession-b")
      if (scenario === "modified") f.setChange({ ...f.getChange(), mtime: 2 })
      if (scenario === "removed") f.setChange(undefined)
      return scenario !== "cancel"
    })
    assert.equal(await f.run("all"), false)
    assert.equal(f.sent.length, 0)
  })
}

// 非同步 skill 同步及最後讀檔後仍須重檢，不能只信任確認前的狀態。
for (const scenario of ["missing-skill", "sync-switch", "refresh-modified", "refresh-done", "restarted", "failed-sync", "failed-refresh"] as const) {
  test(`${scenario} 在準備期間阻止送出`, async () => {
    const f = fixture()
    if (scenario === "missing-skill") f.setSkills([])
    if (scenario === "sync-switch") f.setSync(async () => { f.setActive("server\nsession-b") })
    if (scenario === "refresh-modified") f.setRefresh(async () => { f.setChange({ ...f.getChange(), mtime: 2 }) })
    if (scenario === "refresh-done") f.setRefresh(async () => { f.setChange({ ...f.getChange(), done: 1, next: undefined }) })
    if (scenario === "restarted") f.setSync(async () => { f.session.server.data = { ...f.session.server.data } })
    if (scenario === "failed-sync") f.setSync(async () => { throw new Error("offline") })
    if (scenario === "failed-refresh") f.setRefresh(async () => { throw new Error("offline") })
    assert.equal(await f.run("all"), false)
    assert.equal(f.sent.length, 0)
    assert.ok(f.notes.length > 0)
  })
}

// 未完成或零任務的 change 也可封存，確認框須提示剩餘任務數。
for (const [scenario, description] of [
  ["incomplete", "alpha：還有 1 個任務未完成，仍要移到 archive 並更新主 spec？"],
  ["empty", "alpha：移到 archive 並更新主 spec？"],
] as const) {
  test(`${scenario} 經確認後可封存`, async () => {
    const f = fixture()
    if (scenario === "empty") f.setChange({ ...f.getChange(), total: 0, done: 0, tasks: [], next: undefined })
    const prompts: unknown[] = []
    f.setConfirm(async (input?: unknown) => { prompts.push(input); return true })
    assert.equal(await f.run("archive"), true)
    assert.equal((prompts[0] as { description: string }).description, description)
    assert.deepEqual(f.sent, [{ sessionID: "session-a", text: "alpha", skills: [{ id: "openspec-archive-change" }] }])
  })
}

// 確認封存期間 tasks.md 被改動時，使用者看到的數量已失效，不得送出。
test("確認後任務變動時阻止封存", async () => {
  const f = fixture()
  f.setRefresh(async () => { f.setChange({ ...f.getChange(), done: 1, next: undefined, mtime: 2 }) })
  assert.equal(await f.run("archive"), false)
  assert.equal(f.sent.length, 0)
})

// 另一個 session 已持有同一 change 時不得送出。
test("lock 被其他 session 持有時阻止送出", async () => {
  const f = fixture()
  const held = acquireLock(f.root, "alpha", { session: "server\nsession-b", pid: 1, at: Date.now() })
  assert.equal(held.ok, true)
  assert.equal(await f.run("all"), false)
  assert.equal(f.sent.length, 0)
  assert.ok(f.notes.some((title) => title.includes("另一個 session") || title.includes("session-b")))
})

// 送出行程結束後必須釋放 lock，讓下一個 session 可以接手。
test("送出後釋放 lock", async () => {
  const f = fixture()
  assert.equal(await f.run("all"), true)
  const next = acquireLock(f.root, "alpha", { session: "server\nsession-b", pid: 1, at: Date.now() })
  assert.equal(next.ok, true)
})

// 送出遭拒時保留 skill 與參數供手動接續，不宣告成功。
test("prompt 失敗時顯示手動接續參數", async () => {
  const f = fixture()
  f.session.server.client.session.prompt = async () => { throw new Error("offline") }
  assert.equal(await f.run("all"), false)
  assert.deepEqual(f.notes, ["openspec-apply-change alpha"])
})

function opener(state: "open" | "closed") {
  const session = { key: "server\nsession-a" }
  const calls: unknown[] = []
  const titles: string[] = []
  return {
    session, calls, titles,
    context: {
      id: "openspec-board",
      sessions: { current: () => session as typeof session | undefined },
      layout: {
        open: (key: string, target: typeof session, options: { tab: "select" }) => { calls.push({ key, target, options }) },
        state: () => state,
      },
      toast: { show: (input: { title: string }) => { titles.push(input.title) } },
    },
  }
}

// 沒有 current session 時給提示，不再靜默返回。
test("openBoard 沒有 session 時提示", () => {
  const value = opener("open")
  const context = { ...value.context, sessions: { current: () => undefined } }
  openBoard(context)
  assert.deepEqual(value.titles, ["請先進入一個 session"])
  assert.deepEqual(value.calls, [])
})

// 有 session 時以 select 開啟對應面板。
test("openBoard 以 select 開啟面板", () => {
  const value = opener("open")
  openBoard(value.context)
  assert.deepEqual(value.calls, [{
    key: "openspec-board:board",
    target: value.session,
    options: { tab: "select" },
  }])
  assert.deepEqual(value.titles, [])
})

// host key 不相容時面板仍是 closed，250ms 後提示重開 Desktop。
test("openBoard 面板未開啟時提示", async () => {
  const value = opener("closed")
  openBoard(value.context)
  await new Promise((resolve) => setTimeout(resolve, 300))
  assert.deepEqual(value.titles, ["無法開啟 OpenSpec 面板，請重開 Desktop 後再試"])
})
