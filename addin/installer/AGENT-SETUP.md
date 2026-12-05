# Revit MCP：給 AI 代理的安裝說明

> **給使用者**：把這份檔案交給你的 AI（Claude Code、Codex、或能在這台電腦執行 PowerShell 的 Claude），對它說：
>
> 「讀 AGENT-SETUP.md 全文，照著幫我把 Revit MCP 裝好。」
>
> 不想用 AI 裝，也可以照「安裝說明.txt」雙擊 `_雙擊我_RevitMCP安裝.hta`，結果相同。

---

## 給 AI 代理：先讀完這段規則再動手

1. **不要關 Revit。** 安裝時 Revit 必須是關閉的；如果 Revit 開著，請使用者自己存檔、關閉，等他回覆再繼續。不可以用 `Stop-Process`、工作管理員或任何方式替他結束 Revit，未存檔的模型會遺失。
2. **不要要求系統管理員權限**，除非安裝腳本明確回報需要（只會發生在 Revit 2022 有舊版裝在 ProgramData 的情況），而且要先徵得使用者同意。
3. **只動 `revit` 這一項設定。** Claude Desktop 設定檔裡的其他 `mcpServers` 一律保留；腳本會自動先備份成 `claude_desktop_config.json.bak_revitmcp_<時間>`。
4. **用安裝包裡的腳本**，不要自己複製檔案、自己改設定檔、或從網路下載其他版本。
5. 每一步做完把結果用一句話告訴使用者；失敗時引用錯誤訊息原文，不要猜。

## 流程

```mermaid
flowchart TD
  A[1 確認環境<br/>Windows、有 Revit 2022–2027、有 Claude Desktop] --> B{Revit 開著嗎？}
  B -- 開著 --> B1[請使用者存檔並關閉 Revit<br/>等他回覆] --> B
  B -- 已關閉 --> C[2 找到安裝包資料夾<br/>含 install_revitmcp.ps1 與 payload]
  C --> D[3 執行安裝腳本<br/>-Mode install]
  D --> E{讀進度檔最後一行}
  E -- DONE --> F[4 請使用者重開 Revit<br/>並完全結束再開 Claude Desktop]
  E -- FAIL --> G[對照下方錯誤表處理<br/>處理不了就停下來回報]
  F --> H[5 驗收：在 Claude Desktop 說<br/>「列出 Revit 裡的樓層」]
  H --> I[6 選用：開精簡模式]
```

### 1　確認環境

在 PowerShell 執行，全部結果回報給使用者：

```powershell
# 這台電腦有哪些 Revit 版本
2022..2027 | Where-Object { Test-Path "C:\Program Files\Autodesk\Revit $_\Revit.exe" }
# Revit 是否開著（有輸出＝開著）
Get-Process -Name Revit -ErrorAction SilentlyContinue | Select-Object Id, MainWindowTitle
# Claude Desktop 設定資料夾是否存在（一般版或 Microsoft Store 版其一）
Test-Path "$env:APPDATA\Claude"
Get-ChildItem "$env:LOCALAPPDATA\Packages" -Filter "Claude_*" -ErrorAction SilentlyContinue | Select-Object Name
```

- 沒有任何 Revit 版本：停下來告訴使用者，這個工具需要 Revit 2022–2027。
- 找不到 Claude Desktop 設定資料夾：請使用者先安裝 Claude Desktop 並開過一次。
- Revit 開著：照規則 1 處理。

### 2　找到安裝包

安裝包是一個資料夾，裡面同時有 `install_revitmcp.ps1` 與 `payload\`（`payload\node\node.exe`、`payload\server\dist\index.js`、各版本的 `RevitMcpAddin.dll`）。

- 使用者給的是 zip：先解壓縮到 `$env:TEMP\RevitMCP-setup`，不要在 zip 裡直接執行。
- 使用者沒說位置：問他安裝包在哪裡（公司內部版通常放在共用資料夾），不要自己到處搜尋磁碟。

```powershell
$Setup = "<安裝包資料夾>"
Test-Path "$Setup\install_revitmcp.ps1"; Test-Path "$Setup\payload\server\dist\index.js"
Get-Content "$Setup\payload\version.txt" -ErrorAction SilentlyContinue   # 要安裝的版本
Get-Content "$env:LOCALAPPDATA\Rirychh\RevitMCP\version.txt" -ErrorAction SilentlyContinue   # 已安裝的版本（沒有＝第一次裝）
```

**更新安裝（已經裝過）時**：Claude Desktop 開著會鎖住 MCP server 檔案。請使用者完全結束 Claude Desktop（系統匣圖示也要按結束）再執行步驟 3。如果你自己就是在 Claude Desktop 裡執行，把步驟 3 的指令交給使用者在獨立的 PowerShell 視窗貼上執行。

### 3　執行安裝腳本

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File "$Setup\install_revitmcp.ps1" -Mode install *> "$env:TEMP\revitmcp_install.log"
$P = "$env:TEMP\revitmcp_progress.txt"
Get-Content $P -Encoding Unicode | Select-Object -Last 3
```

進度檔每一行的意思：

| 行 | 意思 |
|---|---|
| `STEP3|2024,2025` | Revit add-in 已裝到這些版本 |
| `STEP4|server` | MCP server 與內建 Node 已複製到 `%LOCALAPPDATA%\Rirychh\RevitMCP\` |
| `STEP5|claude` | Claude Desktop 設定已寫入 `revit` 一項 |
| `DONE|…` | 全部完成 |
| `FAIL|訊息` | 失敗，訊息原文照抄給使用者，再看下方錯誤表 |

只看到 `START` 沒有後續：腳本可能被防毒或執行原則擋下，請使用者改用雙擊 HTA 安裝。

### 4　重新啟動

告訴使用者：

1. 開啟 Revit（任何一個模型），功能區應出現 Revit MCP 頁籤。
2. 完全結束 Claude Desktop（系統匣圖示按右鍵 → 結束），再重新開啟。

### 5　驗收

請使用者在 Claude Desktop 新對話說「列出 Revit 裡的樓層」。看到樓層清單就是成功。

如果你能在這台電腦直接呼叫 MCP server，可以自己驗收（Revit 要開著）：

```powershell
$Dir = "$env:LOCALAPPDATA\Rirychh\RevitMCP"
'{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"setup-check","version":"1"}}}' |
  & "$Dir\node\node.exe" "$Dir\server\dist\index.js" | Select-Object -First 1
```

回應裡有 `"serverInfo"` 就代表 server 能啟動。

### 6　選用：精簡模式

完整模式約 170 支工具，每個對話開頭要先載入約 6.3 萬 tokens 的工具定義；精簡模式只放 10 支，約 2.7 千 tokens，其他工具需要時再查（數字見 `server/schema-budget.json`）。只有使用者同意才設定：

```powershell
$Cfg = "$env:LOCALAPPDATA\revit-mcp"; New-Item -ItemType Directory -Force $Cfg | Out-Null
$F = "$Cfg\rules.json"
$J = if (Test-Path $F) { Get-Content $F -Raw | ConvertFrom-Json } else { [pscustomobject]@{} }
$J | Add-Member -NotePropertyName mode -NotePropertyValue "meta" -Force
$J | ConvertTo-Json -Depth 10 | Set-Content $F -Encoding UTF8
```

設定後要重開 Claude Desktop。改回完整模式：把 `"mode"` 改成 `"full"`。

## 錯誤處理

| `FAIL|` 訊息包含 | 原因 | 處理方式 |
|---|---|---|
| Revit 還開著 | 有 Revit.exe 在執行 | 請使用者存檔並關閉所有 Revit，等他回覆後重跑步驟 3 |
| 找不到 Revit 2022–2027 | 這台沒有支援的 Revit | 停下來回報 |
| 安裝包裡沒有符合這台電腦 Revit 版本的檔案 | 安裝包缺該版本的 dll | 回報缺哪個版本，請使用者向提供安裝包的人要新版 |
| 需要系統管理員權限 | Revit 2022 舊版裝在 ProgramData | 徵得同意後，請使用者在 HTA 上按右鍵「以系統管理員身分執行」 |
| 複製 MCP server 失敗（robocopy） | Claude Desktop 開著鎖住檔案 | 請使用者完全結束 Claude Desktop 後重跑 |
| 找不到 Claude Desktop 的設定資料夾 | 沒裝或沒開過 Claude Desktop | 請使用者安裝並開過一次 |
| Claude 設定檔不是有效的 JSON | 設定檔被手動改壞 | 不要自己修；把檔案路徑告訴使用者，請他確認內容或還原備份 |

詳細紀錄在 `%TEMP%\revitmcp_install.log`（步驟 3 的指令會寫入；雙擊 HTA 安裝也寫在同一處），回報問題時附上最後 30 行。

## 其他 AI 工具（選用）

安裝腳本只設定 Claude Desktop。使用者要求時才幫他加 Gemini CLI 或 Codex CLI，設定內容見「安裝說明.txt」的【搭配 Gemini CLI 或 Codex CLI】。合併進既有設定檔，不要覆蓋整個檔案；改之前先備份。

## 移除

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File "$Setup\install_revitmcp.ps1" -Mode uninstall
```

同樣要先關閉 Revit 與 Claude Desktop。移除只會刪 Revit MCP 自己的檔案與 `revit` 這一項設定。
