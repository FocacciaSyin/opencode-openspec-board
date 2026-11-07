# Tasks

## 1. 資料層與測試

- [x] 1.1 在 `board.ts` 新增 `gauge(done, total, width)` 純函式，回傳填滿格數、未填滿格數與百分比；在 `board.test.ts` 驗證 0 任務、超額完成、四捨五入與寬度 0 的結果
- [x] 1.2 將 `boardRows()` 的任務列條件改為「已展開且總數大於零」，並在 `board.test.ts` 驗證預設不收錄任務列、展開後收錄全部任務列
- [x] 1.3 確認 `previewTasks()` 仍保留給 GUI 使用，執行 GUI 相關測試確認未受影響

## 2. TUI 摘要區

- [x] 2.1 在 `tui.tsx` 的 scrollbox 上方加入固定摘要：完成數／總任務數、整體量表與百分比；以 `npm run typecheck` 與實際 TUI 畫面確認位置固定
- [x] 2.2 處理整體零任務與窄面板：零任務顯示「尚無任務」不畫量表；窄面板空間不足時先隱藏百分比；以終端寬度縮放確認不溢出
- [x] 2.3 確認長 change 清單捲動時摘要仍可見，且底部快捷鍵提示不被摘要遮住

## 3. Change 列與展開行為

- [x] 3.1 將每張 change 改為兩行：標題列（選取前綴、`▸`／`▾`、名稱、`完成/總數`／完成時 `N/N`／`尚無任務`）與量表列（`━`／`─`、百分比，固定欄寬對齊）；以實際 TUI 確認已完成、未完成與零任務三種狀態
- [x] 3.2 移除 TUI 的前三項 tasks 預覽，展開時直接顯示 `change.tasks`；將 `toggleTasks()` 改為任務數大於零即可切換
- [x] 3.3 讓 change 標題列支援滑鼠點擊選取並切換展開；確認 task 列點擊只選取、按 `Enter` 於 task 列會收合並回到標題
- [x] 3.4 確認展開／收合、檔案更新保留展開狀態、選取列自動捲入視窗與 `j/k` 移動在兩行標題下仍正常
- [x] 3.5 更新 README 的 TUI 操作說明（預設收合、Enter／點擊展開、量表），並核對底部提示文字與實際按鍵一致

## 4. 整合驗證

- [x] 4.1 執行 `npm test` 與 `npm run typecheck`，確認全部通過
- [x] 4.2 執行 `npm run build`，確認 GUI bundle 仍可產出且未受 TUI 改動影響
- [x] 4.3 在 TUI 實際驗收 `/opsx`：摘要、量表、預設收合、展開／收合、零任務、完成 change、長清單捲動、檔案即時更新與 `v/n/u/a/x/r/q` 行為；未執行的 Desktop 驗收列為缺口

## Workflow follow-up

- 依 OpenSpec 流程封存 `add-tui-summary-gauge`，並把 delta 需求同步回 `openspec/specs/board/spec.md`。
- 封存後確認主 spec 的 TUI 需求已從「預覽三項」改為「摘要優先、預設收合」。
