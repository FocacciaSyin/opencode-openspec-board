# board Specification

## Purpose

讓 TUI 與 Desktop GUI 共用 OpenSpec 任務資料與既有 skill 操作；專案於外掛執行期間才被建立或修復時，仍能自行發現並顯示進度，不需要重啟。

## Requirements

### Requirement: 稍後才出現的 OpenSpec 目錄會自動被偵測

外掛執行期間，若專案的 `openspec/` 或 `openspec/changes/` 比 TUI 啟動時間晚出現，看板狀態 SHALL 在不需要重啟 TUI 的情況下更新。

#### Scenario: 啟動後才初始化 OpenSpec

- **WHEN** TUI 啟動時專案目錄沒有 `openspec/`，之後在同一個目錄執行 `openspec init`
- **THEN** footer 出現 `openspec <完成>/<總數> (<change 數>)`，不需要重開 TUI

#### Scenario: changes 目錄較晚出現

- **WHEN** 專案已有 `openspec/` 但沒有 `openspec/changes/`，之後才建立該目錄與第一個 change
- **THEN** 看板狀態由「沒有進行中的 change」變成列出該 change 與其任務進度

#### Scenario: 專案始終沒有 OpenSpec

- **WHEN** 專案目錄從頭到尾都沒有 `openspec/`
- **THEN** footer 不顯示任何內容，也不出現錯誤訊息

### Requirement: 使用者可以要求重新偵測專案

當看板狀態是「未偵測到 OpenSpec」或「解析失敗」時，執行 `/opsx` SHALL 重新解析目前專案，而不是只顯示提示。

#### Scenario: 手動重試後偵測成功

- **WHEN** 狀態為未偵測到 OpenSpec，使用者執行 `/opsx`，此時 `openspec/` 已存在
- **THEN** 系統重新解析並在成功後開啟任務看板

#### Scenario: 手動重試後仍然失敗

- **WHEN** 使用者執行 `/opsx` 而專案仍然解析不到 OpenSpec
- **THEN** 顯示提示訊息，看板狀態維持原狀

### Requirement: 同一套件提供 Desktop GUI 並保留 TUI

套件 SHALL 保留原有 TUI export、顯示與快捷鍵，並提供 `./gui-experimental` export 指向預先建置的單檔 CommonJS GUI。正式建置 SHALL 不覆寫既有 `dist/gui-experimental.cjs` 實驗檔。

#### Scenario: 安裝套件後載入 GUI

- **WHEN** 使用者在相容的 OpenCode Desktop 全域 server 設定啟用套件
- **THEN** GUI 可從 `/opsx`、命令面板、側欄選單或進度 pill 開啟任務看板，不需要安裝者自行建置

#### Scenario: TUI 操作維持不變

- **WHEN** 同一套件在 TUI 載入
- **THEN** footer、`/opsx`、方向鍵、`u/a/x/q/Esc` 與原有停用方式維持正常

### Requirement: GUI 顯示完整任務並依 location 更新

GUI SHALL 顯示總進度、各 change 完成數、進度條及任務完成狀態；每張預設顯示前 3 項，提供展開／收合，並顯示跨 change 的第一個未完成任務。GUI SHALL 提供「只看未完成」切換與摺疊狀態保存，重開面板後仍保留展開的 change。資料 SHALL 經由 server RPC 取得，事件須區分 directory 與 workspace。

#### Scenario: 任務或設定變更

- **WHEN** 任務檔變更、OpenSpec 目錄較晚建立或 store 設定修復
- **THEN** server 通知對應 location，GUI 更新任務與進度，不套用其他 location 的事件

#### Scenario: 手動恢復讀取

- **WHEN** 使用者按「重新整理」
- **THEN** server 重新解析 root 並回傳目前狀態；讀取失敗顯示提示而不宣告成功

### Requirement: GUI 操作使用既有 skill 並防止誤送

GUI SHALL 為每張 change 提供執行、更新規劃與封存三個操作，皆以整張 change 名稱為參數，不提供限定單一任務的操作。執行動作 SHALL 使用與 TUI 相同的 skill／參數，不直接修改任務或封存檔案。

#### Scenario: 確認與執行限制

- **WHEN** 使用者選擇執行、更新規劃或封存
- **THEN** 先要求確認；執行只允許仍有未完成任務的 change

#### Scenario: 封存未完成的 change

- **WHEN** 使用者對仍有未完成任務或尚無任務的 change 選擇封存
- **THEN** 允許封存；確認框須列出剩餘未完成任務數，由使用者決定是否繼續

#### Scenario: 準備期間狀態改變

- **WHEN** session 忙碌、有待處理訊息、已切換 session、skill 不可用，或確認／準備期間 change 已變更
- **THEN** 不送出操作；送出前須重讀 change，避免只依賴事件快取

#### Scenario: 送出失敗

- **WHEN** skill 工作無法送出
- **THEN** 顯示 skill 名稱與參數供手動接續，不宣告成功

#### Scenario: 以鍵盤收合任務

- **WHEN** GUI 看板取得焦點且有展開的 change，使用者按 `c`
- **THEN** 所有展開的任務清單收合，不送出工作

### Requirement: 同一 change 的動作互斥

看板 SHALL 在送出 apply、update 或 archive 前，於 OpenSpec root 的 `openspec/.board-locks/` 為該 change 取得鎖；另一個 session 已持有時 SHALL 拒絕送出並提示持有者。鎖 SHALL 在送出結束後釋放，超過 30 分鐘未釋放 SHALL 視為過期並可被接手。鎖檔 SHALL 不得放在 `openspec/changes/` 下，以免觸發看板更新。

#### Scenario: 兩個 session 同時操作同一 change

- **WHEN** session A 已持有某 change 的鎖，session B 對同一 change 送出動作
- **THEN** session B 不送出，顯示該 change 正由另一個 session 執行

#### Scenario: 崩潰後接手

- **WHEN** 鎖的建立時間已超過 30 分鐘
- **THEN** 下一個 session 可清除並接手該鎖，不需要手動刪檔

#### Scenario: 確認後任務已變更

- **WHEN** 使用者在 TUI 確認後、送出前，`tasks.md` 已被其他人修改
- **THEN** 不送出動作，提示重新確認

### Requirement: opsx 面板顯示所有任務與完成進度

`/opsx` 右側看板 SHALL 先顯示目前專案所有未封存 change 的完成數／總任務數、整體進度量表（含剩餘比例），以及各 change 的完成數／總任務數與量表。change SHALL 依「未完成優先、空 change 次之、全部完成沉底」排序，同組依最近修改時間與名稱排序。看板 SHALL 顯示跨 change 的第一個未完成任務與 `g` 快速跳轉，並提供 `f` 切換只看未完成。任務清單 SHALL 預設收合；使用者展開某張 change 後，才顯示該 change 的全部已完成與未完成 tasks，保留 `tasks.md` 原始順序、任務編號與標題，分別使用 `[x]` 與 `[ ]` 標示；未開啟篩選時不得只顯示 next 或篩選未完成任務，也不得要求使用者到另一個原生側邊欄尋找。

#### Scenario: 預設只顯示摘要

- **WHEN** 專案有兩張 change，且使用者執行 `/opsx`
- **THEN** 看板顯示整體完成數／總數、整體量表與兩張 change 的完成數／總數與量表，不顯示任何 task 標題，未完成的 change 排在全部完成的 change 之前

#### Scenario: 跳到下一個未完成任務

- **WHEN** 使用者按下 `g`，且至少有一項未完成任務
- **THEN** 游標移到跨 change 的第一個未完成任務，必要時展開該 change，不送出執行請求

#### Scenario: 只看未完成

- **WHEN** 使用者按下 `f`
- **THEN** 看板隱藏全部完成的 change，再按一次恢復顯示全部；進度摘要仍以專案全部任務計算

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

### Requirement: 任務資料唯讀且不額外持久化

面板 SHALL 以目前解析出的 OpenSpec root 內 `openspec/changes/*/tasks.md` 作為唯一任務資料來源。載入、顯示及展開／收合 SHALL 不寫回任務、不送出執行請求、不建立額外任務檔案或資料庫；展開狀態只存在記憶體，重新開啟 TUI 後 SHALL 回到預設收合。既有明確執行任務的動作不受此唯讀呈現規則限制。

#### Scenario: 操作清單不改變任務資料

- **WHEN** 使用者開啟 `/opsx`、展開及收合清單，或點擊任務的核取標記
- **THEN** `tasks.md` 內容不變，不額外儲存待辦，也不觸發 apply、update 或 archive

#### Scenario: 重開後重新讀取現況

- **WHEN** 使用者關閉 TUI，修改 `tasks.md`，再重新開啟 TUI
- **THEN** `/opsx` 面板顯示檔案目前的任務與進度，所有 change 預設收合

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

### Requirement: 面板正確跟隨專案與資料狀態

面板 SHALL 跟隨目前 session 的專案與其解析出的 OpenSpec root，不顯示其他專案的 tasks。切換專案時 SHALL 清除展開狀態與舊任務。執行 `/opsx` 時，沒有 OpenSpec、沒有 change 或 root 解析失敗 SHALL 顯示對應提示；已開啟面板的狀態失效時 SHALL 清除舊任務並顯示提示。零任務 change SHALL 顯示「尚無任務」而非「已完成」。

#### Scenario: 切換至有同名 change 的其他專案

- **WHEN** 專案 A 的 change-a 已展開，使用者切換到專案 B，而 B 也有 change-a
- **THEN** 只顯示 B 的任務，B 的 change-a 預設收合，不沿用 A 的內容或展開狀態

#### Scenario: 不同空狀態有適當提示

- **WHEN** 專案沒有 OpenSpec、沒有進行中 change、某 change 沒有任務，或 root 解析失敗
- **THEN** 分別依上述規則顯示對應訊息或清除舊任務，不把零任務或解析失敗標示成已完成

#### Scenario: 偵測失敗不誤報專案不存在

- **WHEN** 目前專案已有 `openspec/`，但 root 偵測指令執行失敗、逾時或回傳無效 JSON
- **THEN** `/opsx` 顯示偵測失敗提示，不顯示「這個專案沒有 OpenSpec」，並可使用既有重新偵測入口重試

### Requirement: 任務清單沿用面板的操作範圍

任務清單 SHALL 直接使用既有 `/opsx` 面板，不新增原生側邊欄區塊或全域快捷鍵。面板取得焦點時 SHALL 以方向鍵選中 change，再以 Enter 展開／收合，並以 `c` 收合所有展開的 change；滑鼠 SHALL 可點擊展開控制，並選中該 change。檔案更新 SHALL 不搶回輸入焦點。既有 footer、執行、更新、封存與關閉行為 SHALL 保持不變。

#### Scenario: 不用滑鼠也能控制清單

- **WHEN** 使用者在 `/opsx` 面板以方向鍵選取某張超過三項 tasks 的 change，並按 Enter
- **THEN** 該 change 的清單切換展開狀態，不送出任務執行請求

#### Scenario: 對話輸入與既有看板不受影響

- **WHEN** `/opsx` 面板失去焦點後，使用者在輸入框打字，且 tasks 因檔案更新重繪
- **THEN** 輸入框不被任務更新搶走焦點，Enter 仍由輸入框處理，面板取得焦點後原有按鍵正常運作

### Requirement: 看板快捷鍵提示固定於底部

`/opsx` 看板 SHALL 將「a 執行、u 更新、x 封存」與「Enter 展開／收合、c 全部收合、g 下一項、f 只看未完成、↑↓ 上下移動、r 重新載入、q/Esc 關閉」提示固定在看板底部，不隨任務清單捲動；窄面板時 SHALL 換行保留提示，不裁掉按鍵。清單超過可用高度時 SHALL 可捲動，鍵盤選取的 change 標題 SHALL 保持可見，所有既有快捷鍵功能保持不變。

#### Scenario: 長清單中仍可看到底部提示

- **WHEN** 看板有超過可用高度的 changes，使用者以鍵盤移動選取或捲動清單
- **THEN** 選取的 change 標題可見，快捷鍵提示仍留在看板底部，調整終端大小後亦維持置底

### Requirement: TUI 摘要固定在清單上方

`/opsx` 看板 SHALL 將完成數／總任務數與整體進度摘要固定在 change 清單上方，不隨清單捲動；change 清單超過可用高度時 SHALL 只捲動清單。

#### Scenario: 長清單仍可見摘要

- **WHEN** 看板有超過可用高度的 changes，使用者捲動清單
- **THEN** 完成數／總任務數與整體量表持續可見
