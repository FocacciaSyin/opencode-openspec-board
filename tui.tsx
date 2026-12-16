/** @jsxImportSource @opentui/solid */
import { Plugin, usePlugin } from "@opencode/plugin/tui"
import type { PanelInput } from "@opencode/plugin/tui/context"
import type { ScrollBoxRenderable } from "@opentui/core"
import { For, Show, createEffect, createMemo, createSignal, onCleanup, untrack } from "solid-js"
import { existsSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import {
  acquireLock,
  boardRows,
  charWidth,
  createRootResolver,
  archivePrompt,
  dispatchAction,
  footerLines,
  formatFooter,
  gauge,
  loadBoard,
  nextUp,
  openChanges,
  releaseLock,
  startsTaskGroup,
  restoreView, sections, toggleFold, type View, type Section,
  resolveSelection,
  rowKey,
  runContext,
  textWidth,
  wrapText,
  watchBoard,
  watchConfig,
  stepIndex,
  type BoardRow,
  type BoardState,
  type Change,
  type Task,
} from "./board.ts"
import { debugCount, debugLog, startHeartbeat } from "./debug.ts"
import { documents } from "./documents.ts"
import { createLibrary, pages } from "./library.ts"

const PLUGIN_ID = "openspec-board"
const PANEL_NAME = "openspec.board"
const SLASH_NAME = "opsx"
const BAR_FILL = "#a6e3a1"
const BAR_TRACK = "#3b3f54"
const REMAIN = "#eed49f"
const SELECT = "#7aa2f7"

function disabled(): boolean {
  if (process.env.OPENCODE_OPENSPEC_BOARD_DISABLED === "1") return true
  try {
    return existsSync(join(dirname(fileURLToPath(import.meta.url)), "DISABLED"))
  } catch {
    return false
  }
}

/** 路徑比較用；Windows 大小寫不敏感，避免 session 目錄格式不同造成反覆切換。 */
function sameDir(left: string | undefined, right: string | undefined): boolean {
  if (!left || !right) return left === right
  const normalize = (value: string) => {
    const fixed = resolve(value).replace(/\\/g, "/")
    return process.platform === "win32" ? fixed.toLowerCase() : fixed
  }
  return normalize(left) === normalize(right)
}

/** 依終端寬度截斷，避免長標題換行把版面撐開。 */
function fit(value: string, width: number): string {
  if (width <= 1) return ""
  if (textWidth(value) <= width) return value
  let result = ""
  let used = 0
  for (const char of value) {
    const next = used + charWidth(char)
    if (next > width - 1) break
    result += char
    used = next
  }
  return result + "…"
}

function Footer(props: { text: () => string | undefined; onOpen: () => void }) {
  const context = usePlugin()
  const [hover, setHover] = createSignal(false)
  const subdued = () => context.theme.text.muted
  const accent = () => context.theme.text.base

  return (
    <Show when={props.text()}>
      {(line) => (
        <text
          fg={hover() ? accent() : subdued()}
          onMouseOver={() => setHover(true)}
          onMouseOut={() => setHover(false)}
          onMouseDown={props.onOpen}
        >
          {line()}
        </text>
      )}
    </Show>
  )
}

function Board(props: {
  panel: PanelInput
  state: () => BoardState
  follow: (sessionID?: string) => void
  expanded: () => ReadonlySet<string>
  view: () => View
  save: (patch: Partial<View>) => void
  toggle: (name: string) => void
  collapse: () => void
  lockRoot: () => string
  reload: () => Promise<void>
}) {
  const context = usePlugin()
  const docScope = createMemo(() => JSON.stringify([props.panel.sessionID, props.lockRoot(), ["ready","no-changes"].includes(props.state().kind)]))
  const docs = createLibrary(docScope, props.state, async query => {
    if (!["ready","no-changes"].includes(props.state().kind)) throw new Error("尚未載入")
    return documents(props.lockRoot(), query)
  })
  const [cursor, setCursor] = createSignal(0)
  let reader: ScrollBoxRenderable
  createEffect(() => { docs.names(); setCursor(0) })
  const move = (delta: number) => {
    if (docs.item()) return reader?.scrollBy(delta)
    if (!docs.names().length) return
    const i = stepIndex(cursor(), delta, docs.names().length)
    setCursor(i)
    reader?.scrollChildIntoView(`doc-${i}`)
  }
  const back = () => { if (docs.item()) docs.select(""); else docs.open("Changes") }
  const searchDocs = async () => {
    const scope = docScope()
    const term = await context.ui.dialog.prompt({ title: docs.page() === "Specs" ? "搜尋規格全文" : "搜尋封存名稱", value: docs.query() })
    if (term !== undefined && scope === docScope()) docs.search(term)
    props.panel.focus()
  }
  // 以列的 key 記住選取位置，檔案重新載入或展開／收合時仍停在同一張 change 或同一個任務。
  const selectedKey = () => props.view().position
  const setSelectedKey = (position: string) => props.save({ position })
  const folds = createMemo(() => props.view().folds)
  const toggleGroup = (change: Change, s: Section) => {
    props.save({ position: rowKey({ change, section: s }), folds: toggleFold(folds(), s) })
    props.panel.focus()
  }
  const [onlyOpen, setOnlyOpen] = createSignal(false)
  // 底部預設只列主要操作；按 ? 展開完整快捷鍵清單。
  const [showHelp, setShowHelp] = createSignal(false)
  let lastIndex = 0
  let list: ScrollBoxRenderable | undefined

  createEffect(() => props.follow(props.panel.sessionID))
  debugLog("board.mount", { sessionID: props.panel.sessionID })
  onCleanup(() => debugLog("board.unmount", { sessionID: props.panel.sessionID }))
  // 面板沒拿到焦點時方向鍵會被打字區吃掉，開面板就先搶回來
  props.panel.focus()

  const changes = (): Change[] => {
    const current = props.state()
    return current.kind === "ready" ? current.changes : []
  }
  const visible = (): Change[] => onlyOpen() ? openChanges(changes()) : changes()
  const upcoming = () => nextUp(visible())
  const rows = createMemo(() => boardRows(visible(), props.expanded(), folds()))
  const selectedIndex = createMemo(() => {
    lastIndex = resolveSelection(rows(), selectedKey(), lastIndex)
    return lastIndex
  })
  const selectedRow = () => rows()[selectedIndex()]
  const selected = () => selectedRow()?.change
  const isSelected = (change: Change, task?: Task) => {
    const row = selectedRow()
    return row !== undefined && rowKey(row) === rowKey({ change, task })
  }
  const select = (change: Change, task?: Task) => {
    setSelectedKey(rowKey({ change, task }))
    props.panel.focus()
  }
  const expandedRows = (change: Change) => props.expanded().has(change.name) && change.total > 0
  /** 是否為頂部「下一項」指到的任務。 */
  const isUpcoming = (change: Change, task: Task) => {
    const value = upcoming()
    return value !== undefined && value.change.name === change.name && value.task.id === task.id
  }
  const rowId = (row: BoardRow) =>
    row.section ? `openspec-group-${row.section.key}` : row.task ? `openspec-task-${row.change.name}-${row.task.id}` : `openspec-header-${row.change.name}`
  let revealPending = false
  const revealAfterLayout = () => {
    debugCount("board.renderBefore")
    if (!revealPending) return
    revealPending = false
    const current = selectedRow()
    if (current && list && !list.isDestroyed) list.scrollChildIntoView(rowId(current))
  }
  const revealSelected = () => {
    debugCount("board.revealSelected")
    const current = selectedRow()
    if (!current || revealPending) return
    // 繪製前已有本次排版座標，不依賴可能略過的 frame 完成事件。
    revealPending = true
    context.renderer.requestRender()
  }
  createEffect(() => { if (docs.page() === "Changes") { props.expanded(); revealSelected() } })
  // 左側留 1 欄、右側留 3 欄；width() 對齊可視內容寬度，量表與完成數一起內縮。
  const width = () => Math.max(24, props.panel.width - 6)
  const remaining = () => {
    const current = props.state()
    return current.kind === "ready" ? current.total - current.done : 0
  }
  const noTasks = () => {
    const current = props.state()
    return current.kind === "ready" && current.total === 0
  }
  /** 標題右側的總進度：完成數與百分比合在同一行。 */
  const doneLabel = () => {
    const current = props.state()
    if (current.kind !== "ready") return ""
    if (current.total === 0) return `${current.done}/${current.total}`
    return `${current.done}/${current.total} · ${Math.round((current.done / current.total) * 100)}%`
  }
  const allComplete = () => {
    const current = props.state()
    return current.kind === "ready" && current.total > 0 && current.done === current.total
  }
  const summary = () => {
    const current = props.state()
    if (current.kind !== "ready" || current.total === 0) return undefined
    // 百分比已移到標題列，總量表占滿整行。
    return { cells: gauge(current.done, current.total, width()) }
  }
  const message = () => {
    const current = props.state()
    return current.kind === "unresolved" ? current.message
      : current.kind === "no-changes" ? "目前沒有進行中的 change"
      : current.kind === "no-openspec" ? "尚無可顯示的 OpenSpec 任務" : undefined
  }
  // 完成數對齊右緣；名稱至少留 20 欄，放不下才將量表移到下一行。
  const countWidth = createMemo(() =>
    Math.max(0, ...visible().filter((item) => item.total > 0).map((item) => textWidth(`${item.done}/${item.total}`))))
  const inlineBar = () => width() >= 4 + 20 + 2 + 12 + 2 + countWidth()
  const changeLine = (item: Change) => {
    const marker = item.total === 0 ? "–" : item.done === item.total ? "✓" : expandedRows(item) ? "▾" : "▸"
    const right = item.total === 0 ? textWidth("尚無任務") : inlineBar() ? 12 + 2 + countWidth() : 0
    const prefix = `${marker} `
    const available = width() - 2 - textWidth(prefix) - right
    const name = fit(item.name, available - (right ? 2 : 0))
    return prefix + name + (right ? " ".repeat(Math.max(0, available - textWidth(name))) : "")
  }
  /** 選取中的列在最左側顯示選取色的 ┃，未選取時留同寬的空白，讓內容不跳動。 */
  const selectBar = (active: boolean) => (
    <text fg={SELECT} wrapMode="none" flexShrink={0}>{active ? "┃ " : "  "}</text>
  )
  const changeBar = (item: Change) => {
    if (item.total === 0) return undefined
    const count = `${item.done}/${item.total}`.padStart(countWidth())
    const barWidth = inlineBar() ? 12 : Math.max(1, width() - 4 - 2 - count.length)
    return { cells: gauge(item.done, item.total, barWidth), count }
  }
  const toast = (message: string, variant: "success" | "warning" | "info") =>
    context.ui.toast.show({ message, variant, duration: 4000 })

  const running = () => {
    try {
      return context.data.session.status(props.panel.sessionID) !== "idle"
    } catch {
      return true
    }
  }

  const send = async (scope: "all" | "archive" | "update", current: Change) => {
    // 另一個入口（TUI／GUI／其他視窗）可能同時對同一 change 送出。
    const owner = { session: props.panel.sessionID, pid: process.pid, at: Date.now() }
    const lock = acquireLock(props.lockRoot(), current.name, owner)
    if (lock.ok === false) {
      toast(`change 正由 ${lock.holder.session} 執行，請稍後再試`, "warning")
      return
    }
    try {
      // 確認期間 tasks.md 可能已被改動；送出前以磁碟現況再驗一次。
      const latest = (() => {
        try {
          const next = loadBoard(props.lockRoot())
          return next.kind === "ready" ? next.changes.find((item) => item.name === current.name) : undefined
        } catch {
          return undefined
        }
      })()
      if (!latest || latest.mtime !== current.mtime || (scope === "all" && !latest.next)) {
        toast("change 已變更，請重新確認", "warning")
        return
      }
      const sent = await dispatchAction({
        change: current,
        scope,
        send: (skill, text) =>
          context.client.session
            .prompt({
              sessionID: props.panel.sessionID,
              text,
              skills: [{ id: skill } as never],
            })
            .then(() => undefined),
        notify: (message, variant) => toast(message, variant),
      })

      if (sent && props.panel.presentation === "fullscreen") props.panel.close()
    } finally {
      releaseLock(props.lockRoot(), current.name, owner.session)
    }
  }

  /** a：把整張 change 交給 apply-change 執行。 */
  const apply = async () => {
    const current = selected()
    if (!current) return
    if (running()) {
      toast("執行中，請稍候", "warning")
      return
    }
    if (!current.next) {
      toast(current.total === 0 ? "尚無任務，用 openspec-propose" : "沒有未完成任務", "info")
      return
    }

    const confirmed = await context.ui.dialog.confirm({
      title: "整張做完？",
      message: `${current.name}：${current.total} 個任務全部執行？`,
      label: { confirm: "開始", cancel: "取消" },
    })
    if (!confirmed) {
      props.panel.focus()
      return
    }

    await send("all", current)
  }

  /** u：把這張 change 送進 update-change 流程改規劃。 */
  const update = async () => {
    const current = selected()
    if (!current) return
    if (running()) {
      toast("執行中，請稍候", "warning")
      return
    }

    const confirmed = await context.ui.dialog.confirm({
      title: "更新這張 change？",
      message: `${current.name}：重新調整 proposal／specs／design／tasks？`,
      label: { confirm: "更新", cancel: "取消" },
    })
    if (!confirmed) {
      props.panel.focus()
      return
    }

    await send("update", current)
  }

  const archive = async () => {
    const current = selected()
    if (!current) return
    if (running()) {
      toast("執行中，請稍候", "warning")
      return
    }

    // 未完成也允許封存，確認框會列出剩餘任務數。
    const confirmed = await context.ui.dialog.confirm({
      title: "封存 change？",
      message: archivePrompt(current),
      label: { confirm: "封存", cancel: "取消" },
    })
    if (!confirmed) {
      props.panel.focus()
      return
    }

    await send("archive", current)
  }

  context.keymap.layer(() => ({
    mode: "base",
    priority: 20,
    commands: [
      ...pages.map((p, i) => ({ id: `openspec-board.page-${i}`, bind: String(i + 1), run: () => docs.open(p) })),
      { id: "openspec-board.doc-page-up", bind: "pageup", run: () => reader?.scrollBy(-reader.viewport.height) },
      { id: "openspec-board.doc-page-down", bind: "pagedown", run: () => reader?.scrollBy(reader.viewport.height) },
      { id: "openspec-board.doc-search", bind: "/", run: () => { if (!docs.item()) void searchDocs() } },
      {
        id: "openspec-board.up",
        bind: "up",
        enabled: () => docs.page() !== "Changes" || rows().length > 0,
        run: () => {
          if (docs.page() !== "Changes") return move(-1)
          setSelectedKey(rowKey(rows()[stepIndex(selectedIndex(), -1, rows().length)]))
        },
      },
      {
        id: "openspec-board.down",
        bind: "down",
        enabled: () => docs.page() !== "Changes" || rows().length > 0,
        run: () => {
          if (docs.page() !== "Changes") return move(1)
          setSelectedKey(rowKey(rows()[stepIndex(selectedIndex(), 1, rows().length)]))
        },
      },
      {
        id: "openspec-board.toggle-tasks",
        bind: "return",
        enabled: () => docs.page() === "Changes" ? (selected()?.total ?? 0) > 0 : !!docs.names()[cursor()],
        // 在任務列按 Enter 會收合所屬 change，游標退回該 change 標題。
        run: () => {
          if (docs.page() !== "Changes") {
            const name = docs.names()[cursor()]
            if (name) docs.select(name)
            return
          }
          const current = selected()
          if (!current) return
          const section = selectedRow()?.section
          if (section) return toggleGroup(current, section)
          setSelectedKey(rowKey({ change: current }))
          props.toggle(current.name)
        },
      },
      {
        id: "openspec-board.collapse-all",
        bind: "c",
        enabled: () => rows().length > 0,
        // 收合所有展開的 change，游標停在目前 change 標題。
        run: () => {
          const current = selected()
          props.collapse()
          if (current) setSelectedKey(rowKey({ change: current }))
        },
      },
      {
        id: "openspec-board.next-up",
        bind: "g",
        enabled: () => !!upcoming(),
        // 跳到跨 change 的第一個未完成任務，必要時先展開該 change。
        run: () => {
          const value = upcoming()
          if (!value) return
          if (!props.expanded().has(value.change.name)) props.toggle(value.change.name)
          const section = sections(value.change, folds()).find(s => s.folded && value.change.tasks.slice(s.start, s.start + s.total).includes(value.task))
          if (section) toggleGroup(value.change, section)
          setSelectedKey(rowKey({ change: value.change, task: value.task }))
        },
      },
      {
        id: "openspec-board.filter",
        bind: "f",
        enabled: () => changes().length > 0,
        // 只看未完成；全部完成與空 change 的顯示狀態由 openChanges 決定。
        run: () => setOnlyOpen((value) => !value),
      },
      {
        id: "openspec-board.reload",
        bind: "r",
        run: () => void props.reload().then(() => toast("已重新載入", "info")),
      },
      {
        id: "openspec-board.update",
        bind: "u",
        run: () => void update(),
      },
      { id: "openspec-board.all-tasks", bind: "a", run: () => void apply() },
      { id: "openspec-board.archive", bind: "x", run: () => void archive() },
      { id: "openspec-board.close", bind: "q,escape", run: () => docs.page() === "Changes" ? props.panel.close() : back() },
      // 有些終端機按 ? 時會連同 Shift 一起回報，所以三種寫法都綁（與 OpenCode 內建的 diff.help 相同）。
      { id: "openspec-board.help", bind: "?,shift+?,shift+/", run: () => setShowHelp((value) => !value) },
    ],
    bindings: [
      ...pages.map((_, i) => `openspec-board.page-${i}`),
      ...(docs.page() !== "Changes" && docs.item() ? ["openspec-board.doc-page-up", "openspec-board.doc-page-down"] : []),
      "openspec-board.up",
      "openspec-board.down",
      "openspec-board.toggle-tasks",
      "openspec-board.close",
      ...(docs.page() !== "Changes" ? ["openspec-board.doc-search"] : [
      "openspec-board.collapse-all",
      "openspec-board.next-up",
      "openspec-board.filter",
      "openspec-board.reload",
      "openspec-board.update",
      "openspec-board.all-tasks",
      "openspec-board.archive",
      "openspec-board.help",
      ]),
    ],
  }))

  const footerRows = () => footerLines(showHelp(), width())
  /** 一組快捷鍵：按鍵用一般文字色、說明用淡色，一眼分出哪個是按鍵。 */
  const keyGroup = (group: string, gap: string) => {
    const split = group.indexOf(" ")
    return (
      <>
        {/* 空字串的 text 仍佔一欄，沒有間隔時不渲染，避免整行往右偏一格。 */}
        <Show when={gap.length > 0}><text fg={context.theme.text.muted} wrapMode="none">{gap}</text></Show>
        <text fg={context.theme.text.base} wrapMode="none">{group.slice(0, split)}</text>
        <text fg={context.theme.text.muted} wrapMode="none">{group.slice(split)}</text>
      </>
    )
  }

  return (
    <box flexDirection="column" width="100%" height="100%" minHeight={0} paddingTop={1} paddingBottom={1} paddingLeft={1} paddingRight={3}>
      <box flexDirection="row" flexShrink={0} flexWrap="wrap" marginBottom={1}>
        <For each={pages}>{(p,i) => <text fg={docs.page() === p ? SELECT : context.theme.text.muted} onMouseDown={() => { props.panel.focus(); docs.open(p) }}>{`${i()+1} ${p}  `}</text>}</For>
      </box>
      <Show when={docs.page() === "Changes"} fallback={
        <>
          <text flexShrink={0} fg={context.theme.text.muted}>{docs.stats() || docs.item()}</text>
          <Show when={!docs.item()}><text fg={SELECT} onMouseDown={() => void searchDocs()}>{`/ 搜尋 ${docs.query()}`}</text></Show>
          <scrollbox ref={el => { reader = el }} flexGrow={1} flexShrink={1} minHeight={0} scrollX={false} contentOptions={{ flexDirection: "column" }}>
            <Show when={docs.message()}><text>{docs.message()}</text></Show>
            <For each={docs.names()}>{(name, i) => <text id={`doc-${i()}`} flexShrink={0} fg={cursor() === i() ? SELECT : context.theme.text.base} onMouseDown={() => docs.select(name)}>{name}</text>}</For>
            <Show when={docs.text()}><text flexShrink={0} wrapMode="word">{docs.text()}</text></Show>
          </scrollbox>
          <text fg={context.theme.text.muted} onMouseDown={back}>{docs.item() ? "↑↓ 捲動  PgUp/PgDn 翻頁  Esc 返回" : "↑↓ 選取  Enter 閱讀  Esc 返回"}</text>
        </>
      }>
      {/* 面板上方留一行空白，標題才不會緊貼 OpenCode 的分頁列；頂部以空行與清單分開，不再加分隔線。 */}
      <box flexDirection="column" flexShrink={0} marginBottom={1}>
        {/* 寬度與下方量表相同，右側的總進度才會和量表右緣對齊。 */}
        <box flexDirection="row" height={1} width={width()} justifyContent="space-between">
          <text fg={context.theme.text.base} wrapMode="none" truncate>
            {fit("OpenSpec Tasks", Math.max(6, width() - textWidth(doneLabel()) - 1))}
          </text>
          <Show when={props.state().kind === "ready"}>
            <text fg={allComplete() ? BAR_FILL : context.theme.text.muted} wrapMode="none" flexShrink={0}>{doneLabel()}</text>
          </Show>
        </box>
        <Show when={summary()}>
          {(value) => (
            <box flexDirection="row" height={1}>
              {/* 空字串的 text 仍佔一欄，格數為 0 的段落不渲染，避免量表錯位。 */}
              <Show when={value().cells.filled > 0}><text fg={BAR_FILL}>{"━".repeat(value().cells.filled)}</text></Show>
              <Show when={value().cells.empty > 0}><text fg={BAR_TRACK}>{"─".repeat(value().cells.empty)}</text></Show>
            </box>
          )}
        </Show>
        <Show when={noTasks()}>
          <text fg={context.theme.text.muted}>尚無任務</text>
        </Show>
        <Show when={upcoming()}>
          {(value) => (
            <box flexDirection="row" height={1} marginTop={1}>
              <text fg={context.theme.text.muted} wrapMode="none" flexShrink={0}>{"下一項  "}</text>
              <text fg={context.theme.text.base} wrapMode="none" truncate>
                {fit(`${value().change.name} · ${value().task.id}${onlyOpen() ? "   f 顯示全部" : ""}`, Math.max(6, width() - 8))}
              </text>
            </box>
          )}
        </Show>
        <Show when={onlyOpen() && !upcoming()}>
          <box marginTop={1}><text fg={context.theme.text.muted}>沒有未完成的 change</text></box>
        </Show>
      </box>
      {/* shortcut: 停用離屏裁切以更新標題座標；大量任務造成延遲時改用離屏排版座標定位。 */}
      <scrollbox
        ref={(value) => { list = value }}
        flexGrow={1} flexShrink={1} minHeight={0} scrollX={false}
        viewportCulling={false}
        contentOptions={{ flexDirection: "column" }}
        onSizeChange={revealSelected}
        renderBefore={revealAfterLayout}
      >
        <Show when={message()}>{(text) => <text fg={context.theme.text.muted} wrapMode="word">{text()}</text>}</Show>
        <For each={visible()}>
          {(item) => (
            <box
              id={`openspec-change-${item.name}`} flexDirection="column" flexShrink={0} width="100%"
              marginBottom={expandedRows(item) ? 1 : 0}
            >
              <box
                id={`openspec-header-${item.name}`} flexDirection={inlineBar() ? "row" : "column"} flexShrink={0}
                onMouseDown={() => {
                  select(item)
                  if (item.total > 0) props.toggle(item.name)
                }}
              >
                <box flexDirection="row" height={1} flexShrink={0}>
                  {selectBar(isSelected(item))}
                  <text
                    fg={isSelected(item) ? SELECT : item.total > 0 && item.done === item.total ? BAR_FILL : context.theme.text.base}
                    wrapMode="none" truncate
                  >
                    {changeLine(item)}
                  </text>
                  <Show when={item.total === 0}>
                    <text fg={context.theme.text.muted} wrapMode="none">尚無任務</text>
                  </Show>
                </box>
                <Show when={changeBar(item)}>
                  {(value) => (
                    <box flexDirection="row" height={1} flexShrink={0}>
                      <Show when={!inlineBar()}>
                        {selectBar(isSelected(item))}
                        <text fg={context.theme.text.muted}>{"  "}</text>
                      </Show>
                      <Show when={value().cells.filled > 0}><text fg={BAR_FILL}>{"━".repeat(value().cells.filled)}</text></Show>
                      <Show when={value().cells.empty > 0}><text fg={BAR_TRACK}>{"─".repeat(value().cells.empty)}</text></Show>
                      {/* 未完成用淡色，只有全部完成才用完成色。 */}
                      <text fg={item.done === item.total ? BAR_FILL : context.theme.text.muted} wrapMode="none" flexShrink={0}>{`  ${value().count}`}</text>
                    </box>
                  )}
                </Show>
              </box>
              <For each={rows().filter(r => r.change === item && (r.task || r.section))}>
                {(row) => (
                  <>
                    {/* 有標題時直接用標題分組，省去額外空行。 */}
                    <Show when={row.section}>
                      {(header) => (
                        <box id={rowId(row)} flexDirection="row" height={1} flexShrink={0} onMouseDown={() => toggleGroup(item, header())}>
                          {(() => {
                            const count = `${header().done}/${header().total}`
                            const title = fit(header().title, Math.max(6, width() - 4 - count.length - 1))
                            const pad = Math.max(1, width() - 4 - textWidth(title) - count.length)
                            return (
                              <>
                                <text fg={selectedRow() === row ? SELECT : context.theme.text.base} wrapMode="none">{`${selectedRow() === row ? "┃" : " "} ${header().folded ? "▸" : "▾"} ${title}${" ".repeat(pad)}`}</text>
                                <text fg={header().done === header().total ? BAR_FILL : context.theme.text.muted} wrapMode="none" flexShrink={0}>{count}</text>
                              </>
                            )
                          })()}
                        </box>
                      )}
                    </Show>
                    {/* 同一大項內的任務緊接排列；沒有標題的大項只以一行空白分開。 */}
                    {/* 只有展開後的任務可被選取；選中時左側顯示選取色條，記號與標題同色。 */}
                    <Show when={row.task} keyed>{task => <box
                      id={rowId(row)}
                      flexDirection="row" alignItems="flex-start" flexShrink={0} width="100%"
                      marginTop={!task.group && startsTaskGroup(item.tasks, item.tasks.indexOf(task)) ? 1 : 0}
                      onMouseDown={() => select(item, task)}
                    >
                      {selectBar(isSelected(item, task))}
                      {/* 已完成 ✓ 用淡色、未完成 · 用一般文字色；頂部「下一項」指到的任務用提示色。 */}
                      <text
                        fg={isSelected(item, task) ? SELECT : isUpcoming(item, task) ? REMAIN : task.done ? context.theme.text.muted : context.theme.text.base}
                        flexShrink={0}
                      >
                        {`  ${task.done ? "✓" : "·"} ${task.id} `}
                      </text>
                      <box flexGrow={1} flexShrink={1} minWidth={0} flexDirection="column">
                        <For each={wrapText(task.title, Math.max(8, width() - 7 - task.id.length))}>
                          {(text) => (
                            <text
                              fg={isSelected(item, task) ? SELECT : task.done ? context.theme.text.muted : context.theme.text.base}
                              wrapMode="none"
                            >{text}</text>
                          )}
                        </For>
                      </box>
                    </box>}</Show>
                  </>
                )}
              </For>
            </box>
          )}
        </For>
      </scrollbox>
      {/* 底部以空行與清單分開；收起時只有一行，「? 快捷鍵」靠右。 */}
      <box flexDirection="column" flexShrink={0} marginTop={1}>
        <For each={footerRows()}>
          {(row) => (
            <box flexDirection="row" height={1}>
              <Show
                when={!showHelp() && footerRows().length === 1}
                fallback={<For each={row}>{(group, index) => keyGroup(group, index() > 0 ? "  " : "")}</For>}
              >
                <For each={row.slice(0, -1)}>{(group, index) => keyGroup(group, index() > 0 ? "  " : "")}</For>
                {keyGroup(row[row.length - 1], " ".repeat(Math.max(2, width() - textWidth(row.join("  ")) + 2)))}
              </Show>
            </box>
          )}
        </For>
      </box>
      </Show>
    </box>
  )
}

export default disabled()
  ? { id: PLUGIN_ID, setup() {} }
  : Plugin.define({
      id: PLUGIN_ID,
      setup(context) {
        const baseDir = context.location?.directory ?? process.cwd()
        const [dir, setDir] = createSignal<string>()
        const [boardRoot, setBoardRoot] = createSignal(baseDir)
        const [state, setState] = createSignal<BoardState>({ kind: "no-openspec" })
        const [expanded, setExpanded] = createSignal<ReadonlySet<string>>(new Set())
        const [view, setView] = createSignal<View>({ expanded: [], folds: {} })
        const memory = new Map<string, View>()
        const storage = (() => {
          try { return context.storage?.store<Record<string, View>>("board-view", { initial: {} }) }
          catch { return undefined }
        })()
        const scope = () => JSON.stringify([dir(), boardRoot()])
        const save = (patch: Partial<View>) => {
          const key = scope()
          const next = { ...view(), ...patch }
          setView(next)
          memory.set(key, next)
          void storage?.[1](draft => { draft[key] = next }).catch(() => {})
        }
        const stopHeartbeat = startHeartbeat()
        debugLog("setup", { baseDir })
        // 記錄每次執行 openspec context --json 的耗時；它最多等 30 秒，是可能卡住的地方之一。
        const resolver = createRootResolver(async (target) => {
          debugCount("context.spawn")
          const started = Date.now()
          try {
            return await runContext(target)
          } finally {
            debugLog("context.done", { target, ms: Date.now() - started })
          }
        })
        /** 讀取 tasks.md 並記錄耗時。 */
        const timedLoad = (root: string) => {
          debugCount("loadBoard")
          const started = Date.now()
          const next = loadBoard(root)
          const ms = Date.now() - started
          if (ms > 200) debugLog("loadBoard.slow", { root, ms })
          return next
        }

        const updateState = (next: BoardState) => {
          if (next.kind === "ready" || next.kind === "no-changes") {
            const key = scope()
            const restored = restoreView(memory.get(key) ?? untrack(() => storage?.[0][key]), next.kind === "ready" ? next.changes : [])
            setExpanded(new Set(restored.expanded))
            save(restored)
          } else setExpanded(new Set<string>())
          setState(next)
        }

        const toggleTasks = (name: string) => {
          const current = state()
          if (current.kind !== "ready" || !current.changes.some((item) => item.name === name && item.total > 0)) return
          const next = new Set(expanded())
          if (next.has(name)) next.delete(name)
          else next.add(name)
          setExpanded(next)
          save({ expanded: [...next] })
        }

        const collapseTasks = () => {
          setExpanded(new Set<string>())
          save({ expanded: [] })
        }

        let stopChanges: (() => void) | undefined
        let stopConfig: (() => void) | undefined
        let disposed = false
        let switchPending = false

        const stopWatching = () => {
          stopChanges?.()
          stopChanges = undefined
        }

        /** 解析 root 後才讀 changes 並建立 watcher；undefined 代表已被較新的切換取代。 */
        const boot = async (target: string) => {
          if (disposed) return
          debugCount("boot")
          const started = Date.now()
          const root = await resolver.resolve(target)
          if (disposed) return
          debugLog("boot.resolved", {
            target,
            ms: Date.now() - started,
            result: root === undefined ? "superseded" : root === null ? "no-openspec" : "unresolved" in root ? "unresolved" : root.path,
          })
          if (root === undefined || !sameDir(target, dir())) return

          if (root === null) {
            stopWatching()
            updateState({ kind: "no-openspec" })
            return
          }
          if ("unresolved" in root) {
            stopWatching()
            updateState({ kind: "unresolved", message: root.unresolved })
            return
          }

          setBoardRoot(root.path)
          updateState(timedLoad(root.path))
          stopWatching()
          stopChanges = watchBoard(root.path, () => {
            debugCount("watch.changes")
            if (sameDir(target, dir())) updateState(timedLoad(root.path))
          })
        }

        const watchDir = (target: string) => {
          stopConfig = watchConfig(target, () => {
            debugCount("watch.config")
            resolver.forget(target)
            void boot(target)
          })
        }

        const switchDir = (next: string | undefined) => {
          if (disposed || sameDir(next, dir())) return
          debugCount("switchDir")
          debugLog("switchDir", { from: dir(), to: next })
          stopWatching()
          stopConfig?.()
          stopConfig = undefined
          updateState({ kind: "no-openspec" })
          setDir(next)
          if (!next) return
          setBoardRoot(next)
          watchDir(next)
          void boot(next)
        }

        const sessionDir = (sessionID?: string) => {
          if (!sessionID) return undefined
          try {
            return context.data.session.get(sessionID)?.location?.directory
          } catch {
            return undefined
          }
        }

        const activeDir = () => {
          const route = context.ui.router.current()
          // Session 資料尚未載入時先停用看板，不以啟動目錄代替。
          if (route.type === "session") return sessionDir(route.sessionID) || undefined
          try {
            return context.data.location.default()?.directory || baseDir
          } catch {
            return baseDir
          }
        }

        const reload = async () => {
          const target = activeDir()
          if (!target || !sameDir(target, dir())) return
          resolver.forget(target)
          await boot(target)
        }

        const follow = (sessionID?: string) => {
          if (disposed) return
          debugCount("follow")
          const route = context.ui.router.current()
          if (route.type === "session" ? sessionID !== route.sessionID : !!sessionID) return
          // 追蹤當前位置，但執行時重新確認，避免套用過期的切換。
          if (sameDir(activeDir(), untrack(dir)) || switchPending) return
          switchPending = true
          queueMicrotask(() => {
            switchPending = false
            if (!disposed) switchDir(activeDir())
          })
        }

        const sessionState = (sessionID: string): BoardState => {
          const route = context.ui.router.current()
          return route.type === "session" && route.sessionID === sessionID
            && dir() && sameDir(sessionDir(sessionID), dir()) ? state() : { kind: "no-openspec" }
        }

        const openBoard = async () => {
          const target = activeDir()
          if (!target || !sameDir(target, dir())) {
            context.ui.toast.show({ message: "正在取得專案目錄，請稍後再試", variant: "info" })
            return
          }
          let current = state()
          // 專案可能是外掛啟動後才初始化，或 store 後來才修好；先重問一次再判斷。
          if (current.kind === "no-openspec" || current.kind === "unresolved") {
            await reload()
            if (disposed || !sameDir(target, activeDir()) || !sameDir(target, dir())) return
            current = state()
          }
          if (current.kind === "no-openspec") {
            context.ui.toast.show({ message: "這個專案沒有 OpenSpec", variant: "info" })
            return
          }
          if (current.kind === "unresolved") {
            context.ui.toast.show({ message: current.message, variant: "warning" })
            return
          }
          if (current.kind !== "ready") {
            context.ui.toast.show({ message: "目前沒有進行中的 change", variant: "info" })
            return
          }
          if (!context.ui.panel.open(PANEL_NAME)) {
            context.ui.toast.show({ message: "請先進入一個 session", variant: "warning" })
          }
        }

        context.ui.slot({
          append: "prompt.footer.status",
          render: (input) => {
            createEffect(() => follow(input.sessionID))
            return <Footer text={() => formatFooter(input.sessionID ? sessionState(input.sessionID) : state())} onOpen={openBoard} />
          },
        })

        context.ui.slot({
          append: "home.footer.status",
          render: () => {
            createEffect(() => follow())
            return <Footer text={() => formatFooter(state())} onOpen={openBoard} />
          },
        })

        context.ui.slot({
          append: "session.panel",
          render: (panel) => (
            <Show when={panel.name === PANEL_NAME}>
              <Board panel={panel} state={() => sessionState(panel.sessionID)} follow={follow} view={view} save={save} expanded={expanded} toggle={toggleTasks} collapse={collapseTasks} lockRoot={boardRoot} reload={reload} />
            </Show>
          ),
        })

        context.ui.slot({
          append: "app",
          render: () => {
            context.keymap.layer(() => ({
              mode: "global",
              priority: 10,
              commands: [
                {
                  id: "openspec-board.open",
                  title: "OpenSpec 任務看板",
                  group: "OpenSpec",
                  slash: { name: SLASH_NAME },
                  palette: true,
                  run: () => openBoard(),
                },
              ],
              bindings: ["openspec-board.open"],
            }))
            return <></>
          },
        })

        return () => {
          disposed = true
          debugLog("dispose")
          stopHeartbeat()
          stopWatching()
          stopConfig?.()
        }
      },
    })
