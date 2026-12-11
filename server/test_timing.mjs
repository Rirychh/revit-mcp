// 計時記錄測試：不需要 Revit。用暫存的 LOCALAPPDATA，跑標記、一次會失敗的工具呼叫（沒開 Revit）、統計。
// 用法：npm run build 後 node test_timing.mjs
import { mkdtempSync, readFileSync, readdirSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const base = mkdtempSync(join(tmpdir(), "revit-mcp-timing-"));
const dir = join(base, "revit-mcp", "timing");
// 先放一筆假的歷史資料：AI 做 40 間花 20 分；手動抽樣 10 間花 30 分
mkdirSync(dir, { recursive: true });
const H = "﻿開始,結束,耗時秒,類型,工具,工作,做法,階段,數量,單位,預檢或執行,結果,備註,session\r\n";
writeFileSync(join(dir, "timing-2026-01.csv"), H +
  "2026-01-05 09:00:00,,,mark,,範例 房間匯入,ai,start,,,,,,x\r\n" +
  "2026-01-05 09:05:00,2026-01-05 09:05:12,12.0,call,revit_create_rooms,,,,,,執行,成功,,x\r\n" +
  "2026-01-05 09:20:00,,,mark,,範例 房間匯入,ai,end,40,間,,,,x\r\n" +
  "2026-01-06 10:00:00,,,mark,,範例 房間匯入,manual,start,10,間,,,,x\r\n" +
  "2026-01-06 10:30:00,,,mark,,範例 房間匯入,manual,end,,,,,,x\r\n", "utf8");

const env = { ...process.env, LOCALAPPDATA: base, REVIT_MCP_TIMING: "on", REVIT_MCP_AUDIT: "off", REVIT_PORT_RANGE_START: "48990", REVIT_PORT_RANGE_COUNT: "1" };
const t = new StdioClientTransport({ command: process.execPath, args: ["dist/index.js"], env, stderr: "pipe" });
const c = new Client({ name: "t", version: "1" });
await c.connect(t);
const { tools } = await c.listTools();
const names = tools.map((x) => x.name);
const call = async (name, args) => {
  const r = await c.callTool({ name, arguments: args });
  console.log(`--- ${name} isError=${!!r.isError}\n${r.content.map((x) => x.text).join("\n")}`);
  return r;
};
let fail = 0;
const check = (ok, msg) => { console.log(`${ok ? "PASS" : "FAIL"} ${msg}`); if (!ok) fail++; };

check(names.includes("revit_timing_mark") && names.includes("revit_timing_summary"), "兩支計時工具有列出");
await call("revit_timing_mark", { job: "測試 工作", phase: "start" });
await call("revit_list_levels", {});
await call("revit_timing_mark", { job: "測試 工作", phase: "end", quantity: 3, unit: "張" });
const s = await call("revit_timing_summary", {});
await c.close();

const files = readdirSync(dir).filter((f) => f.endsWith(".csv"));
const now = new Date();
const cur = `timing-${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}.csv`;
check(files.includes(cur), `寫出本月檔 ${cur}`);
const body = readFileSync(join(dir, cur), "utf8");
check(body.startsWith("﻿開始,"), "有 BOM 與表頭");
check(/,call,revit_list_levels,.*,失敗,/.test(body), "工具呼叫有記成一列（沒開 Revit 所以失敗）");
check((body.match(/,mark,/g) ?? []).length === 2, "兩筆標記");
const st = s.content[0].text;
check(st.includes("範例 房間匯入") && st.includes("相差約"), "統計有 AI 與手動比較");
check(st.includes("AI 每間 0.5 分") && st.includes("手動抽樣每間 3.0 分") && st.includes("換算手動約 120 分"), "換算數字正確（40×3＝120 分）");
console.log(fail ? `\n${fail} 項失敗` : "\n全部通過");
process.exit(fail ? 1 : 0);
