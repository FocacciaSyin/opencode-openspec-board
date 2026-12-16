import { createEffect, createMemo, createSignal, onCleanup } from "solid-js"
import type { Library, Query } from "./documents.ts"
import type { BoardState } from "./board.ts"

export const pages = ["Changes", "Specs", "Archive"] as const
export type Page = typeof pages[number]

export function createLibrary(scope: () => string, state: () => BoardState, load: (q: Query) => Promise<Library | string>) {
  const [page, setPage] = createSignal<Page>("Changes")
  const [query, search] = createSignal("")
  const [item, select] = createSignal("")
  const [data, setData] = createSignal<Library>()
  const [text, setText] = createSignal("")
  const [status, setStatus] = createSignal("")
  const open = (next: Page) => {
    select("")
    search("")
    setPage(next)
  }
  const currentScope = createMemo(scope)
  createEffect(() => {
    currentScope()
    open("Changes")
  })
  createEffect(() => {
    const tab = page()
    const name = item()
    const term = query()
    setData(undefined)
    setText("")
    if (tab === "Changes") return
    let active = true
    setStatus("讀取中…")
    const timer = setTimeout(async () => {
      try {
        const result = await load(name ? tab === "Specs" ? { spec: name } : { archive: name } : { search: term })
        if (!active) return
        if (typeof result === "string") setText(result || "空白文件")
        else setData(result)
        setStatus("")
      } catch {
        if (active) setStatus("讀取失敗，請返回 Changes 重新整理")
      }
    }, term && !name ? 150 : 0)
    onCleanup(() => { active = false; clearTimeout(timer) })
  })
  const names = createMemo(() => {
    const lib = data()
    if (!lib) return []
    return page() === "Specs" ? lib.matches : lib.archive.filter(name => name.toLowerCase().includes(query().trim().toLowerCase()))
  })
  const stats = () => {
    const lib = data()
    if (!lib) return ""
    const s = state()
    const tasks = s.kind === "ready" ? `${s.changes.length} 變更 · ${s.done}/${s.total} 任務` : "0 變更 · 0/0 任務"
    return `${tasks}\n${lib.specs.length} 規格 · ${lib.requirements} 需求 · ${lib.archive.length} 封存`
  }
  return { page, open, query, search, item, select, names, stats, text, message: () => status() || (!item() && !names().length ? "沒有符合的項目" : "") }
}
