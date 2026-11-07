# Design

## Context

目前 TUI 的 `/opsx` 看板固定顯示每張 change 的前三個 tasks，選取列由 `boardRows()` 依「已展開且任務數大於三」組合而成。摘要只有一行 `完成/總數`，change 一多時看不到整體剩餘量。GUI 另外使用 `previewTasks()` 顯示前三項，這次不動。

本次只改 TUI；資料仍來自既有的 `loadBoard()` 與檔案監看，不新增 RPC 或持久化。

## Goals / Non-Goals

**Goals:**

- 看板頂部固定顯示剩餘任務總數、整體量表、完成數與百分比。
- 每張 change 以「標題＋剩餘量」與「量表＋百分比」兩行呈現，預設不顯示 tasks。
- 任務清單只在該 change 展開後出現，展開狀態仍沿用現有記憶體中的 `expanded` set。
- 量表使用 `█`／`░` 區段，視覺語言對齊 quota 面板。
- 保留既有鍵盤、滑鼠、footer 與自動更新行為。

**Non-Goals:**

- 不修改 Desktop GUI、server RPC、事件格式或 `tasks.md` 寫入。
- 不新增搜尋、排序、篩選或跨專案彙總。
- 不改變 change 的排序規則與 archive 判斷。

## Decisions

### 1. 摘要固定在清單上方

看板結構改為：

```
OpenSpec Tasks                 11/14
━━━━━━━━━━━━━━━━────  79%
────────────────────────────────────
▸ add-task-overview            5/11
  ━━━━━━━━━───────────  45%
▸ refactor-board-source        6/9
  ━━━━━━━━━━━━━───────  67%
```

摘要放在既有 `scrollbox` 之外，和目前的標題列一樣固定；只有 change 清單捲動。理由：使用者要求「先看到還剩多少」，摘要若放在清單內會隨捲動消失。

替代方案是把摘要當清單第一列，實作較少，但長清單時看不到總量，不採用。

### 2. 每張 change 使用兩行，對齊 quota 的 label＋bar 結構

- 第一行：選取前綴、`▸`／`▾`、change 名稱、右側剩餘量。
- 第二行：量表與完成百分比。
- 右側文字一律顯示 `完成/總數`；全部完成時名稱、數字與百分比整列轉為完成色；零任務顯示 `尚無任務`。不另寫「剩」或「完成」字樣。
- 已完成 change 仍可展開閱讀 `[x]` tasks。

quota 面板也是「名稱＋時間」一行、「量表＋百分比」一行；沿用相同節奏，窄側欄比單行擠入名稱、量表與百分比更可讀。

替代方案是單行 `名稱 [bar] 45% 6 剩`，但 change 名稱稍長就會擠壓量表，不採用。

### 3. 量表由共用 helper 計算，TUI 分色渲染

在 `board.ts` 新增純函式：

```ts
export function gauge(done: number, total: number, width: number) {
  // 回傳 filled / empty / percent；total <= 0 時 filled = 0
}
```

TUI 用兩個 `text` 節點分別上色：

- 填滿：`━`（細線），`#a6e3a1`（和現有 `#7aa2f7` 一樣沿用既有硬編碼色）
- 未填滿：`─`（細線），`#3b3f54`
- 百分比：`context.theme.text.muted`，全部完成時改用 `#a6e3a1`
- 未完成 `N/M`：`#eed49f`；全部完成的名稱、`N/N` 與百分比：`#a6e3a1`

百分比欄固定四格，讓各 change 的量表與右緣一致；完成數與總數只顯示在標題列，量表列不再重複。

量表本身以填滿與未填滿區段區分，不另加圖例文字，避免佔用側欄高度。

替代方案是整條量表單色；但填滿與未填滿同色時，只剩長度可辨識，弱化了「還剩多少」的對比。

### 4. 預設收合，移除前三項預覽

- `boardRows()` 的任務列條件由 `expanded && total > 3` 改為 `expanded && total > 0`。
- TUI 不再呼叫 `previewTasks()`；展開時直接渲染 `change.tasks`。
- `toggleTasks()` 由「總數大於三」改為「總數大於零」才允許切換。
- 收合控制就是 change 標題列：`Enter` 或滑鼠點擊切換；`▸`／`▾` 顯示狀態，不另外保留「展開其餘 N 項」文字。
- 在 task 列按 `Enter` 仍收合所屬 change 並把游標移回標題，沿用現行行為。

`previewTasks()` 保留給 GUI，不刪除。`expanded` set 仍由 `retainExpanded()` 在重新載入時保留；檔案更新不搶焦點。

### 5. 零任務與空狀態

- 單張 change 零任務：只顯示標題列與 `尚無任務`，不顯示量表、不允許展開。
- 整體 `total === 0`：摘要顯示 `0 剩` 與 `尚無任務`，不畫空量表。
- 既有 `no-openspec`、`unresolved`、`no-changes` 訊息與 `emptyLabel()` 行為不變。

### 6. 測試與文件

- `board.test.ts`：新增 `gauge()` 的邊界測試（0、超出範圍、四捨五入、寬度 0）；更新 `boardRows()` 的預設收合與展開測試。
- TUI 沒有現成元件測試，維持以資料層測試＋實際 TUI 驗收；README 更新操作說明。
- 不新增依賴。

## Risks / Trade-offs

- [既有使用者習慣按「展開其餘 N 項」] → change 標題列本身可點擊，且 `Enter` 行為不變；README 與底部提示明確寫出「Enter 展開／收合」。
- [窄面板量表過短] → 量表最少保留 4 格，空間不足時先隱藏百分比；摘要文字用既有 `fit()` 截斷。
- [移除三項預覽後，一眼看不到下一項] → `v` 仍可看下一項全文；摘要的剩餘量已提供優先順序。若後續需要，可再討論是否顯示 next 一行。
- [兩行 change 列讓清單變高] → 每張 change 從「標題＋三項 tasks」變成兩行，預設反而更短；展開後才恢復原本高度。
- [GUI 與 TUI 呈現不一致] → 本次明確只改 TUI；`previewTasks()` 與 GUI 不動，後續另開 change 同步。

## Migration Plan

無資料遷移。更新 README 與封存時同步 `board` spec；若需回退，還原 `tui.tsx`、`board.ts` 與測試即可，`tasks.md` 與 RPC 未受影響。
