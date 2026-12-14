# revit-cli 與不需要 Revit 的檔案工具

2026-12-14 新增（分支 `feat/learn-1214`）。參考：anomalyco/baku（CLI＋常駐）、chuongmep/ifc-next（IFC 查詢）、
daugf2527/maiyulao-cad（CAD 算量、假尺寸）、puzzbobb/rvt-prt（出圖逐元素比對）。只參考作法，沒有使用這些專案的程式碼。

## 架構

```mermaid
flowchart LR
  Claude[Claude Desktop] -- stdio --> IDX[index.ts]
  CLI[revit-cli 指令列<br/>排程／批次檔] --> D{常駐程序<br/>cli-daemon.json?}
  D -- 有 --> DM[revit-cli daemon<br/>127.0.0.1＋token]
  D -- 沒有 --> LOCAL[本行程直接跑]
  IDX --> S[server.ts<br/>createServer：同一套工具與防呆]
  DM --> S
  LOCAL --> S
  S -- HTTP＋token --> ADDIN[Revit add-in]
  S -. 不經 Revit .-> FILES[(.ifc／.dxf／.dwg／.pdf)]
```

工具的預檢（apply=false）、確認碼、多 Revit 防呆（document）、寫入稽核紀錄，在 CLI 一樣有效。

## revit-cli

| 指令 | 用途 |
|---|---|
| `revit-cli list 關鍵字` | 找工具 |
| `revit-cli describe revit_ifc_query` | 看參數 |
| `revit-cli call 工具 @args.json` | 呼叫一支工具 |
| `revit-cli run pipeline.json` | 跑 revit_run_pipeline 預檢；確認後加 `--apply` |
| `revit-cli daemon` / `stop` | 常駐／結束（實測呼叫約 0.32 秒 → 0.19 秒） |

PowerShell 會吃掉命令列 JSON 裡的引號，參數請寫成檔案再用 `@檔名`。`--json` 輸出原始結果，`--no-daemon` 不走常駐。
退出碼 0 成功、1 工具回報錯誤、2 用法錯誤，排程可依此判斷。

pipeline.json 的格式是 `{ "label", "document", "steps": [ { "tool", "args" } ] }`（也可以只寫 steps 陣列）。
後面的步驟用 `"{{step1.欄位路徑}}"` 引用前一步的回傳值，路徑照前一步實際回傳的欄位寫。

```json
{ "label": "1F 平面門標籤", "document": "2437_AR",
  "steps": [ { "tool": "revit_tag_elements", "args": { "viewId": 123456, "categories": ["Doors"], "skipTagged": true } } ] }
```

## 檔案工具（不用開 Revit）

| 工具 | 讀什麼 | 主要用途 |
|---|---|---|
| `revit_ifc_query` | .ifc（IFC2X3／IFC4／IFC4X3） | summary 結構與數量、elements 篩元件帶屬性、properties 單一元件、sum 依樓層／類型加總數量 |
| `revit_dwg_to_dxf` | .dwg（單檔或資料夾批次） | DWG 轉 DXF；預設只預覽，apply=true 才寫檔；已有 DXF 預設略過；不改動原 DWG |
| `revit_cad_takeoff` | .dxf／.dwg（DWG 自動轉檔） | 圖層統計、圖塊 BOM（可依屬性分組）、曲線長度與封閉面積（凸度弧精確計算）、假尺寸、文字搜尋 |
| `revit_compare_sheet_pdfs` | 兩次出圖的 PDF | 逐張配對（檔名或圖號）、文字與向量差異、變動範圍 mm、紅框標註 PNG；沒有 PyMuPDF 時退回雜湊比對 |

出圖比對流程：

```mermaid
flowchart LR
  A[revit_export_sheets_pdf<br/>上一版資料夾] --> C[revit_compare_sheet_pdfs]
  B[revit_export_sheets_pdf<br/>這一版資料夾] --> C
  C --> R[變動清單：改了哪幾張、哪些字、範圍]
  C --> P[紅框 PNG：新增／變動<br/>藍框：刪除的文字]
```

限制：

- IFC 數量（Qto_*）要在 Revit 匯出 IFC 時勾「匯出基礎數量」才有；沒有時 sum 會回報缺值數。
- DXF 只算模型空間；圖塊內的線不展開計長，圖塊用 blocks 計數。
- PDF 向量比對需要 Python＋PyMuPDF（`pip install pymupdf`）；出圖日期、時間預設忽略。

## DWG 轉 DXF

```mermaid
flowchart LR
  DWG[.dwg] --> F{找轉檔程式}
  F -- 1 環境變數 REVIT_MCP_DWG2DXF --> X[指定的程式]
  F -- 2 有裝 --> ODA[ODA File Converter]
  F -- 3 有裝 --> LD[LibreDWG dwg2dxf<br/>%LOCALAPPDATA%\revit-mcp\tools]
  F -- 都沒有 --> E[回報安裝方式]
  X --> DXF[.dxf] --> T[revit_cad_takeoff]
  ODA --> DXF
  LD --> DXF
```

安裝 LibreDWG（免管理員權限，約 13 MB）：

```powershell
powershell -ExecutionPolicy Bypass -File scripts\install-libredwg.ps1
```

腳本下載 GitHub 官方 release，核對官方 dist.sha256 一致才解壓；不一致就刪掉下載檔、不安裝。
LibreDWG 是 GNU 專案（GPLv3），這裡只當外部程式呼叫，revit-mcp 的程式碼沒有連結或內含它。
2026-12-14 實測：2437 南基地 13 個 DWG（B2～L8）轉出的 DXF，與既有 DXF 的物件數、各圖層長度／面積、圖塊、文字比對結果一致。

## Rhino（不用開 Rhino）

使用 McNeel 官方 rhino3dm（MIT，npm 套件，固定 8.35.0 版）。

```mermaid
flowchart LR
  R[.3dm] -- revit_rhino_takeoff --> Q[圖層／物件數／曲線長／封閉面積／圖塊數／文字點]
  R -- revit_rhino_convert --> X[.dxf R12<br/>圖層＋顏色、Big5 中文]
  C[.dxf／.dwg] -- revit_rhino_convert --> R2[.3dm（預設 Rhino 7 格式）<br/>圖層、顏色、單位、圖塊保留]
  X --> T[revit_cad_takeoff]
```

| 轉換 | 精確 | 近似／不轉 |
|---|---|---|
| 3dm → DXF | 直線、弧、圓、聚合線（水平弧段用凸度）、文字點、網格（3DFACE） | NURBS 曲線取樣成折線；實體預設輸出邊線（solids=mesh 用檔案內存的顯示網格）；一般文字物件（Text）讀不到內容；R12 只有 9 色 |
| DXF／DWG → 3dm | 直線、聚合線（含弧段）、圓、弧（有理 NURBS）、有控制點的 SPLINE、圖塊（巢狀圖塊在定義內展開）、3DFACE | 文字→文字點（TextDot）；橢圓取樣；尺寸標註、填充不轉 |

實測（2026-12-14）：

- sample.dxf → 3dm → DXF → DWG → DXF：長度、面積與原檔一致到小數 3 位。
- 2437 L3.dxf → 3dm：0.4 秒，9,214 張座椅圖塊；A-Step 長度、面積與 DXF 相同；圖塊展開後 A-Seats 總長與 ezdxf 展開結果相同。
- 2629 基地模型 3dm（21 MB）→ DXF：3.6 秒，ezdxf 以 cp950 讀出中文圖層名；道路中心線長度與 3dm 相同。
- 3dm 檔案大小：258 MB 可讀，445 MB 讀取失敗（rhino3dm 在記憶體內整檔讀取）。
- 輸出的 3dm 以 rhino3dm 讀回驗證，檔頭為版本 7；沒有在 Rhino 程式中實際開啟檢查。

## 測試

`node test_file_tools.mjs`：固定樣本（test/fixtures）→ 固定答案，34 項（沒有 DWG 轉檔程式的電腦會略過其中 3 項）。改到讀取或判斷規則後先跑，全部通過才用。
