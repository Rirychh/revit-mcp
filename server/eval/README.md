# Revit MCP 評測組

同一組 Revit 任務交給 AI 跑，量 **通過率、token、工具呼叫次數、耗時**，完整模式（full）與精簡模式（meta）並排比較。每次改工具描述、改精簡模式、換模型後重跑一次，就能看出改版前後的差異。

```mermaid
flowchart LR
  T[tasks.json<br/>9 個任務] --> R[run_eval.mjs]
  R -->|每個任務| B[執行前<br/>用唯讀工具查值]
  B --> A[AI 迴圈<br/>Anthropic API + MCP 工具]
  A --> C[執行後<br/>再查一次]
  C --> J{判定}
  J -->|delta：前後差值| P[PASS / FAIL]
  J -->|answer：回答對照實際值| P
  P --> S[results/日期/<br/>summary.md 對照表]
```

## 怎麼跑

1. 複製一份乾淨的測試模型，檔名要含 `eval`、`test`、`測試` 或 `評測`（例：`2508_EVAL.rvt`），用 Revit 開啟。檔名不符時，會改模型的任務一律略過。
2. 在 `server/` 資料夾：

```powershell
npm run build
$env:ANTHROPIC_API_KEY = "<金鑰>"
node eval/run_eval.mjs                       # full 與 meta 都跑
node eval/run_eval.mjs --mode meta           # 只跑精簡模式
node eval/run_eval.mjs --only write-floor    # 只跑指定任務（逗號分隔）
node eval/run_eval.mjs --read-only           # 只跑唯讀任務，可對真實專案跑
```

可選：`EVAL_MODEL` 換模型（預設 `claude-sonnet-5-5`）、`--max-turns` 調每題回合上限（預設 25）。

3. 結果在 `eval/results/<日期時間>/`：`summary.md` 是對照表，`results.json` 有每題的工具呼叫紀錄。`results/` 不進版控。

**write 任務會真的改模型，跑完不會復原。** 每次重跑前換一份新的測試模型，否則前一次留下的牆與樓層會讓座標重疊。

## 判定方式

| 檢查 | 用途 | 例子 |
|---|---|---|
| `delta` | 會改模型的任務：執行後的數量 − 執行前的數量 | 畫矩形牆 → 該層牆數要剛好 +4 |
| `answer` | 唯讀任務：AI 最後回答的數字要等於實際查到的值 | 「答案：12」對照 `revit_list_levels` 的樓層數 |
| `state` | 執行後的某個值直接比對 | 備用 |

規則（`run_eval.mjs --selftest` 會檢查，CI 也會跑）：

- write 任務至少要一個 `delta` 檢查，只看工具沒報錯不算通過。
- 檢查只能用唯讀工具（`readOnlyHint: true`），檢查本身不能改模型。
- 檢查一律透過另一條 full 模式連線，AI 那條連線只給 AI 用，所以 meta 模式下也查得到。

## 新增任務

在 `tasks.json` 加一筆：`id`（小寫英數與 -）、`kind`（read／write）、`prompt`、`checks`。座標放在 (100000, 100000) mm 以外的空地，避開既有任務用過的範圍。`{level}` 會換成模型第一個樓層名稱。加完先跑 `node eval/run_eval.mjs --selftest`。

## 跟 schema 預算的關係

`schema_budget.mjs` 量的是每個對話一開始固定要付的工具定義成本；評測組量的是完成任務實際花的總 token。精簡模式開頭便宜，但 AI 要多做幾次查找，總 token 不一定較少，要看評測結果才知道。
