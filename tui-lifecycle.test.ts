import { strict as assert } from "node:assert"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import ts from "typescript"
import * as board from "./board.ts"

// 只替換宿主、檔案監聽與 CLI，執行實際的 TUI setup，不啟動終端機。
const source = readFileSync(new URL("./tui.tsx", import.meta.url), "utf8")
test("同一看板 layer 的導覽鍵只能註冊一次，避免宿主先攔截其他分頁的命令", () => {
  const layer = source.slice(source.indexOf("context.keymap.layer"), source.indexOf("bindings: ["))
  const keys = [...layer.matchAll(/bind:\s*"([^"]+)"/g)].flatMap(m => m[1].split(","))
  for (const key of ["up", "down", "return", "escape", "pageup", "pagedown"]) {
    assert.equal(keys.filter(value => value === key).length, 1, key)
  }
})
const { outputText } = ts.transpileModule(source, {
  fileName: "tui.tsx",
  compilerOptions: { target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
})

function mount() {
  const base = process.cwd()
  const other = join(base, "openspec")
  let directory = base
  let active = 0
  const starts: string[] = []
  const configs: string[] = []
  const slots = new Map()
  const watch = () => {
    active++
    return () => { active-- }
  }
  const modules = {
    "./documents.ts": { documents: () => { throw new Error("啟動不應讀取文件") } },
    "@opentui/solid/jsx-runtime": { jsx() {} },
    "@opencode/plugin/tui": { Plugin: { define: (plugin) => plugin } },
    "solid-js": {
      createSignal: (value) => [() => value, (next) => { value = typeof next === "function" ? next(value) : next }],
      createEffect: (run) => run(),
      untrack: (read) => read(),
    },
    "./debug.ts": { debugLog() {}, debugCount() {}, startHeartbeat: () => () => {} },
    "./board.ts": {
      ...board, watchConfig: (path) => { configs.push(path); return watch() }, watchBoard: watch,
      runContext: async (path) => {
        starts.push(path)
        return JSON.stringify({ root: { path } })
      },
    },
  }
  const exports = {}
  const evaluate = new Function("exports", "require", outputText.replaceAll("import.meta.url", JSON.stringify(import.meta.url)))
  evaluate(exports, (id) => modules[id] ?? process.getBuiltinModule(id))
  const dispose = exports["default"].setup({
    location: { directory: base },
    data: { session: { get: () => ({ location: { directory } }) }, location: { default: () => ({ directory: base }) } },
    ui: {
      router: { current: () => ({ type: "session", sessionID: "s" }) },
      slot: ({ append, render }) => slots.set(append, render),
    },
  })
  return {
    dispose, starts, configs, active: () => active,
    follow(next: string) {
      directory = next
      slots.get("prompt.footer.status")({ sessionID: "s" })
    },
    home: () => slots.get("home.footer.status")(),
    base, other,
  }
}

const flush = () => new Promise<void>((resolve) => setImmediate(resolve))

test("unloading while resolving and switching cannot recreate watchers", async () => {
  for (let i = 0; i < 10; i++) {
    const plugin = mount()
    plugin.follow(plugin.base)
    await Promise.resolve()
    plugin.follow(plugin.other)
    plugin.dispose()
    await flush()
    assert.equal(plugin.active(), 0)
    assert.deepEqual(plugin.starts, [plugin.base])
  }
})

test("missing session location never scans the launch directory or keeps old watchers", async () => {
  const plugin = mount()
  try {
    plugin.follow(undefined)
    await flush()
    assert.deepEqual(plugin.configs, [])
    assert.deepEqual(plugin.starts, [])
    plugin.follow(plugin.other)
    await flush()
    assert.deepEqual(plugin.starts, [plugin.other])
    plugin.follow(undefined)
    await flush()
    assert.equal(plugin.active(), 0)
    assert.deepEqual(plugin.configs, [plugin.other])
  } finally {
    plugin.dispose()
  }
})

test("latest session wins even when returning to the current directory or rendering home", async () => {
  const plugin = mount()
  try {
    plugin.follow(plugin.other)
    plugin.follow(plugin.base)
    await flush()
    assert.deepEqual(plugin.starts, [plugin.base])
    plugin.follow(plugin.other)
    await flush()
    plugin.home()
    await flush()
    assert.deepEqual(plugin.starts, [plugin.base, plugin.other])
    assert.deepEqual(plugin.configs, [plugin.base, plugin.other])
    assert.equal(plugin.active(), 2)
  } finally {
    plugin.dispose()
  }
})
