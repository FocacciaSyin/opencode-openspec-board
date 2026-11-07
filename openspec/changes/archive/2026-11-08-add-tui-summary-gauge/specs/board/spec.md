# Spec Delta

## MODIFIED Requirements

### Requirement: opsx 面板顯示所有任務與完成進度

`/opsx` 右側看板 SHALL 先顯示目前專案所有未封存 change 的完成數／總任務數、整體進度量表（含剩餘比例），以及各 change 的完成數／總任務數與量表。任務清單 SHALL 預設收合；使用者展開某張 change 後，才顯示該 change 的全部已完成與未完成 tasks，保留 `tasks.md` 原始順序、任務編號與標題，分別使用 `[x]` 與 `[ ]` 標示；不得只顯示 next 或篩選未完成任務，也不得要求使用者到另一個原生側邊欄尋找。

#### Scenario: 預設只顯示摘要

- **WHEN** 專案有兩張 change，且使用者執行 `/opsx`
- **THEN** 看板顯示整體完成數／總數、整體量表與兩張 change 的完成數／總數與量表，不顯示任何 task 標題

#### Scenario: 顯示混合完成狀態的任務

- **WHEN** 某 change 的三項 tasks 依序為已完成、未完成、已完成，使用者展開該 change
- **THEN** `/opsx` 面板依原始順序顯示三項 tasks，標記依序為 `[x]`、`[ ]`、`[x]`，該 change 進度為 `2/3`

#### Scenario: 總進度包含尚未展開的任務

- **WHEN** 兩張 change 分別完成 `2/5` 與 `1/3`，且兩張清單均為收合狀態
- **THEN** 摘要顯示整體完成 `3/8`，量表剩餘比例不因展開狀態改變

### Requirement: 每張 change 可獨立展開與收合

每張 change SHALL 預設收合，不顯示 tasks。只要該 change 有任務，展開後 SHALL 顯示全部 tasks，並以 `▾` 標示展開狀態；收合後 SHALL 只顯示 change 摘要列並以 `▸` 標示。零任務的 change SHALL 不提供展開控制；操作一張 change 不得改變其他 change 的展開狀態。

#### Scenario: 展開與收合五個任務

- **WHEN** 一張 change 有五個 tasks，使用者依序展開與收合
- **THEN** 初始只顯示摘要列，展開後顯示五項 tasks 且標示為展開，收合後回到只有摘要列

#### Scenario: 三項以內沒有額外控制

- **WHEN** 一張 change 有零至三個 tasks
- **THEN** 不顯示「展開其餘 N 項」控制；有任務時仍可透過標題列展開，零任務顯示「尚無任務」

#### Scenario: 零任務沒有展開控制

- **WHEN** 一張 change 沒有 tasks
- **THEN** 顯示「尚無任務」，不提供展開控制

#### Scenario: 各 change 獨立控制

- **WHEN** 使用者展開 change-a，而 change-b 原本為收合狀態
- **THEN** change-a 顯示所有 tasks，change-b 仍只顯示摘要列

### Requirement: 任務全文依面板寬度換行

展開後的任務標題 SHALL 依面板可用寬度直接換行並顯示全文，不使用省略號或固定行數裁切。續行 SHALL 對齊任務標題起點，核取標記與編號只顯示一次。內容超過畫面高度時 SHALL 能透過面板內同一個捲動區閱讀，不為各 change 建立巢狀捲動區。

#### Scenario: 長中文標題換行

- **WHEN** 任務標題包含中文、英文及長路徑，超過面板寬度
- **THEN** 任務全文換行且不水平溢出，續行對齊標題，所有內容均可閱讀

#### Scenario: 換行不減少預覽任務數

- **WHEN** 展開的 change 第一個任務占用四行，而且該 change 有四個 tasks
- **THEN** 清單顯示全部四個完整任務，不因換行只顯示部分任務

### Requirement: 檔案更新保留任務並同步完成狀態

`tasks.md` 變更後，面板 SHALL 在既有檔案監看更新後重新反映任務內容、完成標記、進度與剩餘項數，不需要重開 TUI。完成任務 SHALL 留在原始位置；更新同一專案時 SHALL 保留既有 change 的展開狀態。已完成 change SHALL 在封存前繼續顯示摘要與可展開的 tasks；封存或刪除 change 後 SHALL 移除該清單及其展開狀態。

#### Scenario: 勾選不移除已完成任務

- **WHEN** 原始第二個任務由 `[ ]` 改成 `[x]`
- **THEN** 該任務仍顯示在第二個位置，標記與完成數更新，不以其他任務替補

#### Scenario: 展開期間新增或移除任務

- **WHEN** 某 change 已展開，且 `tasks.md` 新增、刪除或調整任務
- **THEN** 清單維持展開並依最新檔案順序呈現；若總數降為零，顯示「尚無任務」且不顯示 task 列

#### Scenario: 完成後保留清單直到封存

- **WHEN** change 所有任務完成，之後移到 archive
- **THEN** 封存前顯示 100% 量表、完成色 `N/N` 與可展開的 `[x]` 任務；封存後從面板移除

## ADDED Requirements

### Requirement: TUI 摘要固定在清單上方

`/opsx` 看板 SHALL 將完成數／總任務數與整體進度摘要固定在 change 清單上方，不隨清單捲動；change 清單超過可用高度時 SHALL 只捲動清單。

#### Scenario: 長清單仍可見摘要

- **WHEN** 看板有超過可用高度的 changes，使用者捲動清單
- **THEN** 完成數／總任務數與整體量表持續可見
