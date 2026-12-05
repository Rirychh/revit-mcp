// Revit MCP — © 2026 Rita (Rirychh)
// https://github.com/Rirychh/revit-mcp
// SPDX-License-Identifier: MIT

/**
 * 量測每個對話一開始要付的工具定義成本（token），超過預算就失敗。
 * 參考 wrong-nebula/forma 在 README 公開「MCP 工具 schema 預算」的做法（自行實作，未使用其程式碼）。
 *
 *   node schema_budget.mjs              # 量 full 與 meta 兩種模式，對照 schema-budget.json
 *   node schema_budget.mjs --update     # 用這次量到的數字重寫 schema-budget.json 的 baseline（上限不動）
 *   node schema_budget.mjs --json out.json
 *
 * 量法：tools/list 回傳的每個工具（name＋description＋inputSchema＋annotations）序列化成 JSON，
 * 加上 server instructions，用 o200k_base 分詞計數。不同 AI 的分詞器不同，這個數字拿來比較版本前後，
 * 不等於帳單上的精確值。
 *
 * 退出碼：0 通過；1 超過上限；2 讀不到預算檔或 server 起不來。
 * 只做 initialize＋tools/list，不呼叫 Revit，Revit 沒開也能跑（要先 npm run build）。
 */
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { getEncoding } from "js-tiktoken";

const BUDGET = "schema-budget.json";
const args = process.argv.slice(2);
const update = args.includes("--update");
const jsonOut = args.includes("--json") ? args[args.indexOf("--json") + 1] : null;

if (!existsSync(BUDGET)) {
  console.error(`FAIL: 找不到 ${BUDGET}。`);
  process.exit(2);
}
const budget = JSON.parse(readFileSync(BUDGET, "utf8"));
const enc = getEncoding("o200k_base");
const tok = (s) => enc.encode(s).length;

async function measure(mode) {
  // LOCALAPPDATA 指到不存在的地方，避免讀到本機 rules.json 影響結果
  const env = { ...process.env, REVIT_MCP_MODE: mode, LOCALAPPDATA: "/nonexistent-revit-mcp" };
  const transport = new StdioClientTransport({ command: process.execPath, args: ["dist/index.js"], env, stderr: "ignore" });
  const client = new Client({ name: "schema-budget", version: "1" });
  await client.connect(transport);
  const instructions = client.getInstructions() ?? "";
  const { tools } = await client.listTools();
  await client.close();
  const rows = tools
    .map((t) => ({ name: t.name, tokens: tok(JSON.stringify(t)), descTokens: tok(t.description ?? "") }))
    .sort((a, b) => b.tokens - a.tokens);
  const toolTokens = rows.reduce((s, r) => s + r.tokens, 0);
  const instrTokens = tok(instructions);
  return { mode, count: tools.length, toolTokens, instrTokens, total: toolTokens + instrTokens, rows };
}

let results;
try {
  results = [await measure("full"), await measure("meta")];
} catch (e) {
  console.error(`FAIL: server 起不來或 tools/list 失敗（${e.message}）。先跑 npm run build。`);
  process.exit(2);
}

let failed = false;
for (const r of results) {
  const b = budget.modes?.[r.mode] ?? {};
  const base = b.baseline?.total;
  const diff = base ? `${r.total - base >= 0 ? "+" : ""}${r.total - base}（baseline ${base}）` : "（尚無 baseline）";
  console.log(`\n[${r.mode}] ${r.count} 支工具，共 ${r.total} tokens（工具 ${r.toolTokens}＋instructions ${r.instrTokens}）${diff}`);
  console.log(`  平均每支 ${Math.round(r.toolTokens / r.count)} tokens；最大 5 支：`);
  for (const x of r.rows.slice(0, 5)) console.log(`    ${String(x.tokens).padStart(6)}  ${x.name}`);
  if (b.maxTotal && r.total > b.maxTotal) {
    console.error(`  ✗ 超過上限 maxTotal=${b.maxTotal}`);
    failed = true;
  }
  if (b.maxPerTool) {
    const over = r.rows.filter((x) => x.tokens > b.maxPerTool);
    if (over.length) {
      console.error(`  ✗ ${over.length} 支工具超過單支上限 maxPerTool=${b.maxPerTool}：${over.map((x) => `${x.name}(${x.tokens})`).join("、")}`);
      failed = true;
    }
  }
  if (b.maxCount && r.count > b.maxCount) {
    console.error(`  ✗ 工具數 ${r.count} 超過 maxCount=${b.maxCount}`);
    failed = true;
  }
}

if (jsonOut) writeFileSync(jsonOut, JSON.stringify(results, null, 1));
if (update) {
  for (const r of results) {
    budget.modes[r.mode].baseline = { count: r.count, total: r.total, toolTokens: r.toolTokens, instrTokens: r.instrTokens };
  }
  budget.measuredAt = new Date().toISOString().slice(0, 10);
  writeFileSync(BUDGET, JSON.stringify(budget, null, 2) + "\n");
  console.log(`\n已更新 ${BUDGET} 的 baseline。`);
}
console.log(failed ? "\nFAIL" : "\nPASS");
process.exit(failed ? 1 : 0);
