# Proposal

## Why

長清單中完成的群組占用閱讀空間，重開看板又要重新定位。偶爾需要核對規格與歷史時，使用者也得離開看板尋找檔案。

## What Changes

- TUI 與 Desktop 允許獨立收合任務群組，自動收合已完成群組，依專案記住展開狀態與閱讀位置。
- 預設開啟 Changes，按需載入唯讀 Specs 與 Archive，支援搜尋、閱讀及專案統計。
- 維持既有執行、更新、封存流程，不增加 Verify。

## Capabilities

### New Capabilities

### Modified Capabilities

- `board`：調整展開、重開與跳轉行為，增加規格與歷史導覽。

## Impact

涉及 board.ts、index.ts、rpc.ts、tui.tsx、gui.tsx、測試、README 與 Desktop 發行檔。只保存介面偏好，沿用專案現有相依套件。
