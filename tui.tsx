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
  taskGroupHeader,
  resolveSelection,
  retainExpanded,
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
function sameDir(left: string, right: string): boolean {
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
  toggle: (name: string) => void
  collapse: () => void
  lockRoot: () => string
  reload: () => Promise<void>
}) {
  const context = usePlugin()
  // 以列的 key 記住選取位置，檔案重新載入或展開／收合時仍停在同一張 change 或同一個任務。
  const [selectedKey, setSelectedKey] = createSignal<string>()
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
  const rows = createMemo(() => boardRows(visible(), props.expanded()))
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
    row.task ? `openspec-task-${row.change.name}-${row.task.id}` : `openspec-header-${row.change.name}`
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
  createEffect(() => { props.expanded(); revealSelected() })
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
  /**
   * 標題列整行留給名稱；只有零任務時在右側標示「尚無任務」。
   * 左側兩欄留給選取色條，接著是狀態記號：零任務 –、全部完成 ✓、已展開 ▾、收合 ▸。
   */
  const changeLine = (item: Change) => {
    const marker = item.total === 0 ? "–" : item.done === item.total ? "✓" : expandedRows(item) ? "▾" : "▸"
    const right = item.total === 0 ? "尚無任務" : ""
    const prefix = `${marker} `
    const nameWidth = Math.max(6, width() - 2 - textWidth(prefix) - (right ? textWidth(right) + 1 : 0))
    const name = fit(item.name, nameWidth)
    const pad = right ? Math.max(1, width() - 2 - textWidth(prefix) - textWidth(name) - textWidth(right)) : 0
    return { prefix, name, pad, right }
  }
  /** 選取中的列在最左側顯示選取色的 ┃，未選取時留同寬的空白，讓內容不跳動。 */
  const selectBar = (active: boolean) => (
    <text fg={SELECT} wrapMode="none" flexShrink={0}>{active ? "┃ " : "  "}</text>
  )
  // 完成數欄寬取所有 change 的最大值，讓各量表右緣對齊。
  const countWidth = createMemo(() =>
    Math.max(0, ...visible().filter((item) => item.total > 0).map((item) => textWidth(`${item.done}/${item.total}`))))
  const changeBar = (item: Change) => {
    if (item.total === 0) return undefined
    const count = `${item.done}/${item.total}`.padStart(countWidth())
    const barWidth = Math.max(10, width() - 4 - 2 - count.length)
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
      {
        id: "openspec-board.up",
        bind: "up",
        enabled: () => rows().length > 0,
        run: () => {
          setSelectedKey(rowKey(rows()[stepIndex(selectedIndex(), -1, rows().length)]))
        },
      },
      {
        id: "openspec-board.down",
        bind: "down",
        enabled: () => rows().length > 0,
        run: () => {
          setSelectedKey(rowKey(rows()[stepIndex(selectedIndex(), 1, rows().length)]))
        },
      },
      {
        id: "openspec-board.toggle-tasks",
        bind: "return",
        enabled: () => (selected()?.total ?? 0) > 0,
        // 在任務列按 Enter 會收合所屬 change，游標退回該 change 標題。
        run: () => {
          const current = selected()
          if (!current) return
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
      { id: "openspec-board.close", bind: "q,escape", run: () => props.panel.close() },
      // 有些終端機按 ? 時會連同 Shift 一起回報，所以三種寫法都綁（與 OpenCode 內建的 diff.help 相同）。
      { id: "openspec-board.help", bind: "?,shift+?,shift+/", run: () => setShowHelp((value) => !value) },
    ],
    bindings: [
      "openspec-board.up",
      "openspec-board.down",
      "openspec-board.toggle-tasks",
      "openspec-board.collapse-all",
      "openspec-board.next-up",
      "openspec-board.filter",
      "openspec-board.reload",
      "openspec-board.update",
      "openspec-board.all-tasks",
      "openspec-board.archive",
      "openspec-board.close",
      "openspec-board.help",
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
    <box flexDirection="column" width="100%" height="100%" minHeight={0} paddingTop={1} paddingLeft={1} paddingRight={3}>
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
          {(item, position) => (
            <box
              id={`openspec-change-${item.name}`} flexDirection="column" flexShrink={0} width="100%"
              marginTop={position() > 0 ? 1 : 0}
            >
              {/* 標題列只放名稱，量表列右側顯示完成數；展開後才列出 tasks。 */}
              <box
                id={`openspec-header-${item.name}`} flexDirection="column" flexShrink={0}
                marginBottom={expandedRows(item) ? 1 : 0}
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
                    {(() => {
                      const line = changeLine(item)
                      return line.prefix + line.name + " ".repeat(line.pad)
                    })()}
                  </text>
                  <Show when={item.total === 0}>
                    <text fg={context.theme.text.muted} wrapMode="none">{changeLine(item).right}</text>
                  </Show>
                </box>
                <Show when={changeBar(item)}>
                  {(value) => (
                    <box flexDirection="row" height={1} flexShrink={0}>
                      {selectBar(isSelected(item))}
                      <text fg={context.theme.text.muted}>{"  "}</text>
                      <Show when={value().cells.filled > 0}><text fg={BAR_FILL}>{"━".repeat(value().cells.filled)}</text></Show>
                      <Show when={value().cells.empty > 0}><text fg={BAR_TRACK}>{"─".repeat(value().cells.empty)}</text></Show>
                      {/* 未完成用淡色，只有全部完成才用完成色。 */}
                      <text fg={item.done === item.total ? BAR_FILL : context.theme.text.muted} wrapMode="none" flexShrink={0}>{`  ${value().count}`}</text>
                    </box>
                  )}
                </Show>
              </box>
              <For each={expandedRows(item) ? item.tasks : []}>
                {(task, taskIndex) => (
                  <>
                    {/* 大項第一筆上方顯示 tasks.md 的 `##` 標題與該大項完成數；大項之間空一行。 */}
                    <Show when={taskGroupHeader(item.tasks, taskIndex())}>
                      {(header) => (
                        <box flexDirection="row" height={1} flexShrink={0} marginTop={taskIndex() > 0 ? 1 : 0}>
                          {(() => {
                            const count = `${header().done}/${header().total}`
                            const title = fit(header().title, Math.max(6, width() - 4 - count.length - 1))
                            const pad = Math.max(1, width() - 4 - textWidth(title) - count.length)
                            return (
                              <>
                                <text fg={context.theme.text.base} wrapMode="none">{`    ${title}${" ".repeat(pad)}`}</text>
                                <text fg={header().done === header().total ? BAR_FILL : context.theme.text.muted} wrapMode="none" flexShrink={0}>{count}</text>
                              </>
                            )
                          })()}
                        </box>
                      )}
                    </Show>
                    {/* 同一大項內的任務緊接排列；沒有標題的大項只以一行空白分開。 */}
                    {/* 只有展開後的任務可被選取；選中時左側顯示選取色條，記號與標題同色。 */}
                    <box
                      id={rowId({ change: item, task })}
                      flexDirection="row" alignItems="flex-start" flexShrink={0} width="100%"
                      marginTop={startsTaskGroup(item.tasks, taskIndex()) && !taskGroupHeader(item.tasks, taskIndex()) ? 1 : 0}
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
                    </box>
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
    </box>
  )
}

export default disabled()
  ? { id: PLUGIN_ID, setup() {} }
  : Plugin.define({
      id: PLUGIN_ID,
      setup(context) {
        const baseDir = context.location?.directory ?? process.cwd()
        const [dir, setDir] = createSignal(baseDir)
        const [boardRoot, setBoardRoot] = createSignal(baseDir)
        const [state, setState] = createSignal<BoardState>({ kind: "no-openspec" })
        const [expanded, setExpanded] = createSignal<ReadonlySet<string>>(new Set())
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
          setState(next)
          setExpanded((previous) => retainExpanded(previous, next))
        }

        const toggleTasks = (name: string) => {
          const current = state()
          if (current.kind !== "ready" || !current.changes.some((item) => item.name === name && item.total > 0)) return
          setExpanded((previous) => {
            const next = new Set(previous)
            if (next.has(name)) next.delete(name)
            else next.add(name)
            return next
          })
        }

        const collapseTasks = () => setExpanded(new Set<string>())

        let stopChanges: (() => void) | undefined
        let stopConfig: (() => void) | undefined

        const stopWatching = () => {
          stopChanges?.()
          stopChanges = undefined
        }

        /** 解析 root 後才讀 changes 並建立 watcher；undefined 代表已被較新的切換取代。 */
        const boot = async (target: string) => {
          debugCount("boot")
          const started = Date.now()
          const root = await resolver.resolve(target)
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

          updateState(timedLoad(root.path))
          setBoardRoot(root.path)
          stopWatching()
          stopChanges = watchBoard(root.path, () => {
            debugCount("watch.changes")
            if (sameDir(target, dir())) updateState(timedLoad(root.path))
          })
        }

        const watchDir = (target: string) => {
          stopConfig?.()
          stopConfig = watchConfig(target, () => {
            debugCount("watch.config")
            resolver.forget(target)
            void boot(target)
          })
        }

        const switchDir = (next: string) => {
          if (!next || sameDir(next, dir())) return
          debugCount("switchDir")
          debugLog("switchDir", { from: dir(), to: next })
          stopWatching()
          updateState({ kind: "no-openspec" })
          setDir(next)
          setBoardRoot(next)
          watchDir(next)
          void boot(next)
        }

        watchDir(baseDir)
        void boot(baseDir)

        /** r：重新解析 root、重讀 tasks 並重建 watcher，作為自動更新失效時的手動補救。 */
        const reload = async () => {
          resolver.forget(dir())
          await boot(dir())
        }

        const sessionDir = (sessionID?: string) => {
          if (!sessionID) return undefined
          try {
            return context.data.session.get(sessionID)?.location?.directory
          } catch {
            return undefined
          }
        }

        const follow = (sessionID?: string) => {
          debugCount("follow")
          const route = context.ui.router.current()
          if (sessionID && (route.type !== "session" || route.sessionID !== sessionID)) return
          // 在 session 畫面時，沒有 sessionID 的呼叫者（例如首頁的輸入框）不能把目錄拉回啟動目錄，
          // 否則會和 session 的呼叫者互相切來切去。
          if (!sessionID && route.type === "session") return
          const next = sessionDir(sessionID) ?? baseDir
          // 不追蹤 dir()：只在路由或 session 資料改變時重新判斷，避免「切換目錄又觸發切換」的循環。
          if (!sameDir(next, untrack(dir))) {
            debugLog("follow.switch", { sessionID, from: untrack(dir), to: next })
            queueMicrotask(() => switchDir(next))
          }
        }

        /** 首頁沒有 sessionID，改跟隨預設 location；它也是 Solid signal，換專案會重算。 */
        const followLocation = () => {
          let next: string | undefined
          try {
            next = context.data.location.default()?.directory
          } catch {
            next = undefined
          }
          if (next && !sameDir(next, untrack(dir))) {
            debugLog("followLocation.switch", { from: untrack(dir), to: next })
            queueMicrotask(() => switchDir(next))
          }
        }

        const sessionState = (sessionID: string): BoardState => {
          const route = context.ui.router.current()
          return route.type === "session" && route.sessionID === sessionID
            && sameDir(sessionDir(sessionID) ?? baseDir, dir()) ? state() : { kind: "no-openspec" }
        }

        const openBoard = async () => {
          let current = state()
          // 專案可能是外掛啟動後才初始化，或 store 後來才修好；先重問一次再判斷。
          if (current.kind === "no-openspec" || current.kind === "unresolved") {
            resolver.forget(dir())
            await boot(dir())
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
            followLocation()
            return <Footer text={() => formatFooter(state())} onOpen={openBoard} />
          },
        })

        context.ui.slot({
          append: "session.panel",
          render: (panel) => (
            <Show when={panel.name === PANEL_NAME}>
              <Board panel={panel} state={() => sessionState(panel.sessionID)} follow={follow} expanded={expanded} toggle={toggleTasks} collapse={collapseTasks} lockRoot={boardRoot} reload={reload} />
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
          debugLog("dispose")
          stopHeartbeat()
          stopWatching()
          stopConfig?.()
        }
      },
    })
