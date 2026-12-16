import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, symlinkSync } from "node:fs"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { documents } from "./documents.ts"
import { boardRows, parseTasks, restoreView, rowKey, sections, toggleFold } from "./board.ts"

test("同名群組獨立，完成後焦點退回組名，手動展開可還原", () => {
  const tasks = parseTasks("- [ ] 0 intro\n## A\n- [ ] 1 first\n## A\n- [x] 2 second")
  const c = { name: "a", tasks, done: 1, total: 3, mtime: 0 }
  const [a, b] = sections(c, {})
  assert.notEqual(a.key, b.key)
  const rows = boardRows([c], new Set(["a"]))
  const hidden = toggleFold({}, a)
  assert.deepEqual(toggleFold(hidden, sections(c, hidden)[0]), {})
  assert.equal(restoreView({ position: rowKey(rows[3]) }, [c], true).position, rowKey(rows[3]))
  assert.deepEqual(rows.map(r => r.task?.id ?? r.section?.title), [undefined,"0","A","1","A"])
  tasks[1].done = true
  const view = restoreView({ expanded: ["a"], position: rowKey(rows[3]), folds: { [b.key]: false } }, [c])
  assert.equal(view.position, rowKey(rows[2]))
  assert.deepEqual(sections(c, view.folds).map(s => s.folded), [true, false])
  assert.deepEqual(restoreView(["a"], [c]).expanded, ["a"])
  assert.deepEqual(restoreView(view, []).expanded, [])
})

test("規格全文搜尋、歷史排序與缺件、拒絕越界或連結", async t => {
  const root = mkdtempSync(join(tmpdir(), "opsx-doc-"))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const specs = join(root, "openspec/specs")
  const archive = join(root, "openspec/changes/archive")
  mkdirSync(join(specs, "a/b"), { recursive: true })
  writeFileSync(join(specs, "a/b/spec.md"), "### Requirement: one\n#### Scenario: FindMe")
  symlinkSync(root, join(specs, "link"), "junction")
  const names = ["2026-10-01-b", "2025-01-01-a", "older"]
  for (const name of names) mkdirSync(join(archive, name), { recursive: true })
  writeFileSync(join(archive, names[0], "design.md"), "only")
  assert.deepEqual(await documents(root, { search: "findme" }), { specs: ["a/b"], matches: ["a/b"], requirements: 1, archive: names })
  assert.equal(await documents(root, { archive: names[0] }), "design.md\n\nonly")
  await assert.rejects(documents(root, { spec: "link/openspec/specs/a/b" }))
  await assert.rejects(documents(root, { archive: ".." }))
})
