# Proposal

## Why

`/opsx` 目前每張 change 預設就展開前三項任務，change 一多時整個面板被待辦清單佔滿，使用者反而看不到「還剩多少工作」。TUI 應該先回答總量與各 change 的剩餘量，再讓使用者按需展開細節。

## What Changes

- TUI 的 `/opsx` 看板改為摘要優先：頂部固定顯示完成數／總任務數與整體進度量表，清單只列出各 change 的完成數／總任務數與量表。
- 所有 change 預設收合，不再顯示前三個任務；按 `Enter` 或點擊 change 標題才展開全部任務。
- 已完成的 change 以完成色顯示 `N/N` 與 100% 量表；零任務的 change 顯示「尚無任務」，不計入完成。
- 保留既有 `j/k`、`v`、`n`、`u`、`a`、`x`、`r`、`q/Esc` 行為與底部快捷鍵提示。
- 摘要區固定在清單上方，任務清單過長時只捲動 change 清單。
- GUI 不在本次範圍，維持現行行為。

## Capabilities

### New Capabilities

無。

### Modified Capabilities

- `board`: TUI 任務看板的預設呈現改為摘要與量表，任務清單預設收合，展開後才顯示全部任務。

## Impact

- `tui.tsx`：看板版面、change 列、展開與點擊行為、底部提示。
- `board.ts`：新增或調整剩餘任務、進度百分比與量表所需的共用計算；`boardRows` 的展開條件改為「已展開且有任務」。
- `board.test.ts`、`tui` 相關測試：補上摘要、預設收合、展開後任務列與零任務狀態。
- `README.md` 與 `openspec/specs/board/spec.md`（封存時同步）：更新 TUI 使用說明與需求。
- 不動 `rpc.ts`、`gui.tsx`、server 事件與 `tasks.md` 寫入行為。
