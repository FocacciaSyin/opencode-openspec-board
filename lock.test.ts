import { strict as assert } from "node:assert"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, test } from "node:test"
import { acquireLock, lockPath, releaseLock, type LockOwner } from "./board.ts"

const roots: string[] = []

function project(): string {
  const root = mkdtempSync(join(tmpdir(), "openspec-lock-"))
  mkdirSync(join(root, "openspec"), { recursive: true })
  roots.push(root)
  return root
}

function owner(session: string, at = Date.now()): LockOwner {
  return { session, pid: 1, at }
}

after(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true })
})

// 同一個 change 只能有一個持有者，第二次要拿到 holder 資訊。
test("acquire 同一 change 第二次失敗並回持有者", () => {
  const root = project()
  assert.deepEqual(acquireLock(root, "alpha", owner("session-a")), { ok: true })
  const second = acquireLock(root, "alpha", owner("session-b"))
  assert.equal(second.ok, false)
  if (!second.ok) assert.equal(second.holder.session, "session-a")
  releaseLock(root, "alpha", "session-a")
  assert.deepEqual(acquireLock(root, "alpha", owner("session-b")), { ok: true })
})

// 不同 change 互不影響。
test("不同 change 可同時持有", () => {
  const root = project()
  assert.equal(acquireLock(root, "alpha", owner("session-a")).ok, true)
  assert.equal(acquireLock(root, "beta", owner("session-b")).ok, true)
})

// 超過 TTL 的 lock 可被接手，檔案會換成新持有者。
test("過期 lock 可接手", () => {
  const root = project()
  mkdirSync(join(root, "openspec", ".board-locks"), { recursive: true })
  const stale = owner("session-a", Date.now() - 31 * 60_000)
  writeFileSync(lockPath(root, "alpha"), JSON.stringify(stale))
  assert.deepEqual(acquireLock(root, "alpha", owner("session-b")), { ok: true })
  assert.equal(JSON.parse(readFileSync(lockPath(root, "alpha"), "utf8")).session, "session-b")
})

// 壞掉的 JSON 不應永久卡住該 change。
test("壞檔視為可接手", () => {
  const root = project()
  mkdirSync(join(root, "openspec", ".board-locks"), { recursive: true })
  writeFileSync(lockPath(root, "alpha"), "{not json")
  assert.deepEqual(acquireLock(root, "alpha", owner("session-b")), { ok: true })
})

// release 只刪自己的 lock；重複釋放不拋錯。
test("release 只清自己的 lock", () => {
  const root = project()
  acquireLock(root, "alpha", owner("session-a"))
  releaseLock(root, "alpha", "session-b")
  assert.equal(acquireLock(root, "alpha", owner("session-c")).ok, false)
  releaseLock(root, "alpha", "session-a")
  releaseLock(root, "alpha", "session-a")
  assert.equal(acquireLock(root, "alpha", owner("session-c")).ok, true)
})

// lock 不能放在 changes/ 下，否則會觸發看板 watcher 與改動 lastModified。
test("lock 路徑不在 changes 目錄", () => {
  const path = lockPath("C:/project", "alpha")
  assert.equal(path.includes(`${join("openspec", "changes")}`), false)
  assert.equal(path.endsWith(join("openspec", ".board-locks", "alpha.json")), true)
})
