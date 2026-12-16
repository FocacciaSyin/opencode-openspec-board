/** @jsxImportSource solid-js */
import { Command, ComposerPill, MenuItem, Panel, Plugin, Style, createKeyed } from "@opencode/plugin/gui"
import { For, Show, createSignal, createEffect, createMemo, onCleanup } from "solid-js"
import { boardRows, restoreView, rowKey, toggleFold, formatFooter, gauge, nextUp, openChanges, startsTaskGroup, type View, type BoardState, type Change, type DispatchOptions } from "./board.ts"
import { openBoard, runGuiAction } from "./gui-actions.ts"
import { BoardRpc } from "./rpc.ts"
import { createLibrary, pages } from "./library.ts"
import type { Library } from "./documents.ts"

export default Plugin.define({
  setup(context) {
    const ui = context.ui
    const [state, setState] = createSignal<BoardState>({ kind: "no-openspec" })
    const [sessionKey, setSessionKey] = createSignal("")
    const [loading, setLoading] = createSignal(false)
    const [sending, setSending] = createSignal(false)
    const [expanded, setExpanded] = createSignal(new Set<string>())
    const [onlyOpen, setOnlyOpen] = createSignal(false)
    let directory = ""
    let refresh = async (_force = false): Promise<void> => {}

    const [view, setView] = createSignal<View>({ expanded: [], folds: {} })
    const memory = new Map<string, View>()
    let scope = ""
    const save = (patch: Partial<View>) => {
      if (!scope) return
      const next = { ...view(), ...patch }
      setView(next)
      memory.set(scope, next)
      try { localStorage.setItem(scope, JSON.stringify(next)) } catch {}
    }
    const saveExpanded = (value: ReadonlySet<string>) => save({ expanded: [...value] })
    const open = () => openBoard(context)

    createKeyed(() => {
      const session = context.sessions.current()
      if (session?.location) return {
        key: session.key,
        client: session.server.client,
        location: session.location,
        connected: session.server.connected,
      }
    }, (target) => {
      setSessionKey(target.key)
      directory = target.location.directory
      setState({ kind: "no-openspec" })
      scope = ""
      setExpanded(new Set<string>())
      const controller = new AbortController()
      let request = 0
      const read = async (force = false) => {
        const sequence = ++request
        setLoading(true)
        try {
          const next = await target.client.rpc(BoardRpc).read({ refresh: force }, {
            location: target.location,
            signal: controller.signal,
          }) as BoardState
          if (controller.signal.aborted || sequence !== request) return
          if (next.kind === "ready" || next.kind === "no-changes") {
            scope = "openspec-board:view:" + JSON.stringify([directory, target.location.workspaceID, (next as {root?:string}).root])
            let raw: unknown = memory.get(scope)
            try { raw ??= JSON.parse(localStorage.getItem(scope) ?? localStorage.getItem(`openspec-board:expanded:${directory}`) ?? "null") } catch {}
            const restored = restoreView(raw, next.kind === "ready" ? next.changes : [], true)
            setExpanded(new Set(restored.expanded))
            save(restored)
          }
          setState(next)
        } catch {
          if (controller.signal.aborted || sequence !== request) return
          setState({ kind: "unresolved", message: "無法讀取 OpenSpec 看板；請確認目前 server 已載入此外掛，再按重新整理。" })
          setExpanded(new Set<string>())
        } finally {
          if (!controller.signal.aborted && sequence === request) setLoading(false)
        }
      }
      refresh = read
      const unsubscribe = target.client.rpc(BoardRpc).events.on("changed", (event) => {
        // SDK 的公開 location 只有 directory；workspace 由本外掛的事件資料補足。
        if (event.location.directory === target.location.directory && (event.data as { workspaceID?: string }).workspaceID === target.location.workspaceID) {
          void read()
        }
      })
      void read()
      onCleanup(() => {
        controller.abort()
        unsubscribe()
        if (refresh === read) refresh = async () => {}
      })
    }, {
      equals: (left, right) => left.key === right.key && left.client === right.client && left.connected === right.connected &&
        left.location.directory === right.location.directory && left.location.workspaceID === right.location.workspaceID,
      otherwise: () => {
        setSessionKey("")
        directory = ""
        setState({ kind: "no-openspec" })
        setExpanded(new Set<string>())
        setLoading(false)
      },
    })

    context.add(Command, { id: "open", title: "OpenSpec 任務看板", group: "OpenSpec", slash: { name: "opsx" }, run: open })
    context.add(Command, {
      id: "collapse",
      title: "收合所有任務",
      group: "OpenSpec",
      bind: "c",
      scope: ".opsx-changes",
      hidden: true,
      run: () => {
        const next = new Set<string>()
        setExpanded(next)
        saveExpanded(next)
      },
    })
    context.add(MenuItem, { menu: "session.panel", id: "board", title: "OpenSpec 任務看板", icon: "file-tree", run: open })
    context.add(ComposerPill, {
      id: "progress",
      show: ({ session }) => {
        if (session.key !== sessionKey()) return
        const label = loading() ? "OpenSpec 偵測中…" : formatFooter(state())
        return label ? { label, title: "開啟 OpenSpec 任務看板", run: open } : undefined
      },
    })

    const tab = { id: "board", title: "OpenSpec Tasks", closable: "compact" as const }
    context.add(Panel, {
      id: "board",
      region: "side",
      mobile: { title: "OpenSpec Tasks", order: 45, kind: "menu", icon: "file-tree" },
      list: ({ open }) => open.includes("board") ? [tab] : [],
      render: (props) => {
        const root = () => (state() as { root?: string }).root
        const docs = createLibrary(() => `${sessionKey()}:${root()}`, state, async query => {
          const session = context.sessions.current()
          if (!session?.location || session.key !== props.session.key || !root()) throw new Error("無法讀取")
          return await session.server.client.rpc(BoardRpc).documents({ root: root()!, ...query }, { location: session.location }) as Library | string
        })
        const changes = () => {
          const current = state()
          return props.session.key === sessionKey() && current.kind === "ready" ? current.changes : []
        }
        const visible = () => onlyOpen() ? openChanges(changes()) : changes()
        const upcoming = () => nextUp(changes())
        const message = () => {
          const current = state()
          return current.kind === "unresolved" ? current.message
            : current.kind === "no-changes" ? "目前沒有進行中的 change"
              : current.kind === "no-openspec" ? "這個專案沒有 OpenSpec" : ""
        }
        const busy = () => sending() || loading() || props.session.key !== sessionKey() || props.session.pending ||
          props.session.server.data.session.status(props.session.id) !== "idle" ||
          props.session.server.data.session.pending.list(props.session.id).length > 0
        const act = async (change: Change, scope: DispatchOptions["scope"]) => {
          if (busy()) return
          const session = props.session
          const read = refresh
          setSending(true)
          try {
            await runGuiAction(context, session,
              () => !loading() && session.key === sessionKey() ? changes().find((item) => item.name === change.name) : undefined,
              scope, read)
          } finally {
            setSending(false)
          }
        }
        const toggle = (name: string) => {
          const next = new Set(expanded())
          if (next.has(name)) next.delete(name)
          else next.add(name)
          setExpanded(next)
          save({ expanded: [...next], position: name })
        }

        const folds = createMemo(() => view().folds)
        let list: HTMLDivElement
        createEffect(() => {
          if (docs.page() !== "Changes" || loading() || !changes().length) return
          requestAnimationFrame(() => {
            if (!list?.isConnected || !view().position) return
            const anchor = Array.from(list.querySelectorAll<HTMLElement>("[data-anchor]")).find(el => el.dataset.anchor === JSON.stringify(view().position))
            if (anchor) list.scrollTop += anchor.getBoundingClientRect().top - list.getBoundingClientRect().top
          })
        })

        return (
          <section class="opsx-board" classList={{ "opsx-changes": docs.page() === "Changes" }} aria-label="OpenSpec 任務看板" tabIndex={0}>
            <nav class="opsx-actions" aria-label="OpenSpec">
              <For each={pages}>{p => <button aria-pressed={docs.page() === p} onClick={() => docs.open(p)}>{p}</button>}</For>
            </nav>
            <Show when={docs.page() === "Changes"} fallback={
              <>
                <Show when={docs.item()} fallback={
                  <input type="search" placeholder={docs.page() === "Specs" ? "搜尋規格全文" : "搜尋封存名稱"} aria-label="搜尋" value={docs.query()} onInput={e => docs.search(e.currentTarget.value)} />
                }>
                  <button onClick={() => docs.select("")}>‹ 返回 · {docs.item()}</button>
                </Show>
                <p class="opsx-stats">{docs.stats()}</p>
                <div class="opsx-list" role="status">
                  {docs.message()}
                  <For each={docs.names()}>{name => <button class="opsx-doc" onClick={() => docs.select(name)}>{name}</button>}</For>
                  <Show when={docs.text()}><pre>{docs.text()}</pre></Show>
                </div>
              </>
            }>
            <header class="opsx-row">
              <h2>OpenSpec Tasks</h2>
              <Show when={changes().length > 0}>
                <ui.Button size="small" variant="ghost" icon={onlyOpen() ? "bullet-list" : "checklist"} onClick={() => setOnlyOpen((value) => !value)}>
                  {onlyOpen() ? "顯示全部" : "只看未完成"}
                </ui.Button>
              </Show>
              <span class="opsx-hint">c 收合</span>
              <ui.Button size="small" variant="ghost" icon="refresh" busy={loading()} onClick={() => void refresh(true)}>重新整理</ui.Button>
            </header>
            <Show when={state().kind === "ready"}><p>{formatFooter(state())}</p></Show>
            <Show when={upcoming()}>
              {(value) => <p class="opsx-hint">下一項 {value().change.name} · {value().task.id}</p>}
            </Show>
            <Show when={onlyOpen() && !upcoming()}><p class="opsx-hint">沒有未完成的 change</p></Show>
            <Show when={!loading()} fallback={<ui.Loader />}>
              <div class="opsx-list" ref={list} onScroll={event => {
                const box = event.currentTarget
                const top = box.getBoundingClientRect().top
                const anchor = Array.from(box.querySelectorAll<HTMLElement>("[data-anchor]")).find(el => el.getBoundingClientRect().bottom > top)
                if (anchor) save({ position: JSON.parse(anchor.dataset.anchor!) })
              }}>
                <Show when={message()}><p role="status">{message()}</p></Show>
                <For each={visible()}>{(change) => (
                  <article class="opsx-change" aria-label={change.name}>
                    <div class="opsx-row" data-anchor={JSON.stringify(change.name)}><h3>{change.name}</h3><span>{change.done}/{change.total}</span></div>
                    <Show when={change.total > 0}>
                      <div class="opsx-progress" role="progressbar" aria-valuemin={0} aria-valuemax={change.total} aria-valuenow={change.done}>
                        <span style={{ width: `${gauge(change.done, change.total, 100).percent}%` }} />
                      </div>
                    </Show>
                    <Show when={change.total === 0}><p>尚無任務</p></Show>
                    <ul class="opsx-tasks">
                      <For each={boardRows([change], expanded(), folds(), true).slice(1)}>{row => {
                        const anchor = JSON.stringify(rowKey(row))
                        const s = row.section
                        if (s) return <li class="opsx-group-title" data-anchor={anchor}>
                          <button aria-expanded={!s.folded} onClick={() => {
                            if (s.folded && change.total > 3 && !expanded().has(change.name)) toggle(change.name)
                            save({ folds: toggleFold(folds(), s), position: rowKey(row) })
                            Array.from(list.querySelectorAll("button")).find(el => el.parentElement?.dataset.anchor === anchor)?.focus()
                          }}>{s.folded ? "▸" : "▾"} {s.title}</button><span>{s.done}/{s.total}</span>
                        </li>
                        const task = row.task!
                        return <li data-anchor={anchor} classList={{ "opsx-group-start": !task.group && startsTaskGroup(change.tasks, change.tasks.indexOf(task)) }}><span class="opsx-mark" classList={{ "opsx-done": task.done }} role="img" aria-label={task.done ? "已完成" : "未完成"}><ui.Icon name={task.done ? "circle-check" : "dash"} size="small" /></span><span>{task.id} {task.title}</span></li>
                      }}</For>
                    </ul>
                    <Show when={change.total > 3}>
                      <ui.Button size="small" variant="ghost" icon={expanded().has(change.name) ? "chevron-right" : "chevron-down"} onClick={() => toggle(change.name)}>
                        {expanded().has(change.name) ? "收合" : `展開其餘 ${change.total - 3} 項`}
                      </ui.Button>
                    </Show>
                    <div class="opsx-actions">
                      <ui.Button size="small" icon="arrow-right" disabled={busy() || !change.next} onClick={() => void act(change, "all")}>執行</ui.Button>
                      <ui.Button size="small" icon="pencil-line" disabled={busy()} onClick={() => void act(change, "update")}>更新規劃</ui.Button>
                      <ui.Button size="small" icon="archive" disabled={busy()} onClick={() => void act(change, "archive")}>封存</ui.Button>
                    </div>
                  </article>
                )}</For>
              </div>
            </Show>
            </Show>
          </section>
        )
      },
    })
    context.add(Style, `
      .opsx-board{height:100%;min-height:0;display:flex;flex-direction:column;gap:12px;padding:16px;color:inherit;font:inherit}
      .opsx-board h2,.opsx-board h3,.opsx-board p{margin:0;font-size:inherit}.opsx-board h2,.opsx-board h3{font-weight:600}
      .opsx-row{display:flex;align-items:center;justify-content:space-between;gap:12px}.opsx-row h3{min-width:0;overflow-wrap:anywhere}.opsx-row>span{white-space:nowrap}
      .opsx-hint{color:color-mix(in srgb,currentColor 55%,transparent);font-size:11px}
      .opsx-progress{height:4px;border-radius:2px;overflow:hidden;background:color-mix(in srgb,currentColor 18%,transparent);margin-top:6px}
      .opsx-progress>span{display:block;height:100%;background:#a6e3a1}
      .opsx-list{overflow:auto;min-height:0;flex:1}.opsx-change{padding:12px 0;border-bottom:1px solid color-mix(in srgb,currentColor 18%,transparent)}
      .opsx-tasks{list-style:none;padding:0;margin:12px 0}.opsx-tasks li{display:flex;gap:8px;margin:8px 0}.opsx-tasks li>span:last-child{min-width:0;overflow-wrap:anywhere;white-space:pre-wrap}.opsx-tasks li.opsx-group-start{margin-top:16px}
      .opsx-tasks li.opsx-group-title{justify-content:space-between;font-weight:600}.opsx-tasks li.opsx-group-title>span:last-child{flex:none;font-weight:400;color:color-mix(in srgb,currentColor 55%,transparent)}
      .opsx-mark{flex:none;display:inline-flex;align-items:center;height:1lh;color:color-mix(in srgb,currentColor 45%,transparent)}.opsx-mark.opsx-done{color:#a6e3a1}
      .opsx-actions{display:flex;flex-wrap:wrap;gap:8px;margin-top:12px}
      .opsx-board nav.opsx-actions{margin:0;gap:16px;border-bottom:1px solid color-mix(in srgb,currentColor 15%,transparent)}
      .opsx-board nav button{padding:6px 0;opacity:.65}.opsx-board nav button[aria-pressed=true]{border-bottom:2px solid currentColor;opacity:1}
      .opsx-board button{cursor:pointer;overflow-wrap:anywhere}.opsx-board input{padding:8px;border:1px solid currentColor;border-radius:6px}
      .opsx-board pre,.opsx-stats{white-space:pre-wrap;overflow-wrap:anywhere;font:inherit;line-height:1.6}
      .opsx-doc{display:block;text-align:left;width:100%;padding:10px 0}.opsx-doc:hover{text-decoration:underline}
    `)
  },
})
