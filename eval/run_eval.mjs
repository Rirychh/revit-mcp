// Revit MCP — © 2026 Rita (Rirychh)
// https://github.com/Rirychh/revit-mcp
// SPDX-License-Identifier: MIT

/**
 * Revit MCP 評測組：同一組任務交給 AI 跑，量通過率、token、工具呼叫次數、耗時。
 * 參考 wrong-nebula/forma 對 headless Blender 的比較方式（自行實作，未使用其程式碼）。
 * 預設同時跑 full 與 meta 兩種模式，產出對照總表，之後每次改版可以比前後差異。
 *
 *   node eval/run_eval.mjs --selftest                 # 離線自檢（CI 用，不需 Revit、不需 API key）
 *   node eval/run_eval.mjs                            # 兩種模式都跑
 *   node eval/run_eval.mjs --mode meta --only write-floor,read-level-count
 *   node eval/run_eval.mjs --read-only                # 只跑唯讀任務（可以對真實專案跑）
 *
 * 需要：Revit 開著測試模型（檔名含 eval／test／測試／評測，否則 write 任務拒跑）、
 *       環境變數 ANTHROPIC_API_KEY；可選 EVAL_MODEL（預設 claude-sonnet-5-5）。
 * 結果寫在 eval/results/<日期時間>/：results.json、summary.md。
 *
 * write 任務會真的改模型（AI 被告知這是測試模型、直接 apply）。跑完不會自動復原，
 * 每次跑前請重新複製一份乾淨的測試模型。
 */
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import {
  validateTasks, judge, summarize, table, fill, getPath, resultData, resultText,
  isToolError, toAnthropicTools, SAFE_DOC,
} from "./lib.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const SERVER_DIR = join(HERE, "..");
const args = process.argv.slice(2);
const flag = (n) => args.includes(n);
const opt = (n, d) => (args.includes(n) ? args[args.indexOf(n) + 1] : d);

const MODEL = process.env.EVAL_MODEL || "claude-sonnet-5-5";
const MAX_TURNS = Number(opt("--max-turns", 25));
const SYSTEM = [
  "你在操作一個 Revit 測試模型，這是自動評測。",
  "會改模型的工具不用先問使用者：需要預檢就自己預檢，確認沒問題就直接用 apply=true／dryRun=false 執行。",
  "不要刪除、清除、關閉或同步任何東西。完成後用一兩句話回報結果。",
].join("\n");

const tasksDoc = JSON.parse(readFileSync(join(HERE, "tasks.json"), "utf8"));

// ── MCP 連線 ────────────────────────────────────────────────────────────────
async function connect(mode) {
  const transport = new StdioClientTransport({
    command: process.execPath, args: [join(SERVER_DIR, "dist", "index.js")],
    env: { ...process.env, REVIT_MCP_MODE: mode }, stderr: "ignore",
  });
  const client = new Client({ name: `revit-mcp-eval-${mode}`, version: "1" });
  await client.connect(transport);
  return client;
}

async function callTool(client, name, input) {
  return client.callTool({ name, arguments: input ?? {} });
}

// ── 檢查用：執行前後查值（一律走唯讀工具） ─────────────────────────────────
async function probe(client, check, vars) {
  const spec = check.kind === "answer" ? check.from : check;
  if (!spec) return undefined;
  const res = await callTool(client, spec.tool, fill(spec.args ?? {}, vars));
  if (isToolError(res)) throw new Error(`檢查工具 ${spec.tool} 失敗：${resultText(res).slice(0, 200)}`);
  return getPath(resultData(res), spec.path);
}

// ── AI 迴圈（Anthropic Messages API） ──────────────────────────────────────
async function anthropic(body) {
  const r = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "content-type": "application/json", "x-api-key": process.env.ANTHROPIC_API_KEY, "anthropic-version": "2023-06-01" },
    body: JSON.stringify(body),
  });
  if (!r.ok) throw new Error(`API ${r.status}：${(await r.text()).slice(0, 300)}`);
  return r.json();
}

async function runAgent(client, tools, prompt) {
  const messages = [{ role: "user", content: prompt }];
  const usage = { input: 0, output: 0, cacheRead: 0 };
  let toolCalls = 0, toolErrors = 0, answer = "", turns = 0;
  const trace = [];
  while (turns++ < MAX_TURNS) {
    const msg = await anthropic({ model: MODEL, max_tokens: 4096, system: SYSTEM, tools, messages });
    usage.input += (msg.usage?.input_tokens ?? 0) + (msg.usage?.cache_creation_input_tokens ?? 0) + (msg.usage?.cache_read_input_tokens ?? 0);
    usage.output += msg.usage?.output_tokens ?? 0;
    usage.cacheRead += msg.usage?.cache_read_input_tokens ?? 0;
    messages.push({ role: "assistant", content: msg.content });
    answer = msg.content.filter((b) => b.type === "text").map((b) => b.text).join("\n") || answer;
    const uses = msg.content.filter((b) => b.type === "tool_use");
    if (!uses.length) break;
    const results = [];
    for (const u of uses) {
      toolCalls++;
      let res;
      try { res = await callTool(client, u.name, u.input); } catch (e) { res = { isError: true, content: [{ type: "text", text: `Error: ${e.message}` }] }; }
      const err = isToolError(res);
      if (err) toolErrors++;
      const text = resultText(res).slice(0, 20000);
      trace.push({ tool: u.name, error: err, chars: text.length });
      results.push({ type: "tool_result", tool_use_id: u.id, content: text || "(空)", is_error: err });
    }
    messages.push({ role: "user", content: results });
  }
  return { answer, usage, toolCalls, toolErrors, turns, trace, hitTurnLimit: turns > MAX_TURNS };
}

// ── 單一模式 ────────────────────────────────────────────────────────────────
// 檢查一律走 full 模式的另一條連線（meta 模式下檢查用工具可能不在清單上），AI 用的連線只給 AI。
async function runMode(mode, tasks, allowWrite, checker, vars) {
  const client = await connect(mode);
  const { tools: mcpTools } = await client.listTools();
  const tools = toAnthropicTools(mcpTools);
  const runs = [];
  for (const t of tasks) {
    if (t.kind === "write" && !allowWrite) { console.log(`  略過 ${t.id}（write）`); continue; }
    process.stdout.write(`  [${mode}] ${t.id} … `);
    const before = [];
    for (const c of t.checks) before.push(c.kind === "delta" ? await probe(checker, c, vars) : undefined);
    const t0 = Date.now();
    let agent;
    try { agent = await runAgent(client, tools, fill(t.prompt, vars)); }
    catch (e) { agent = { answer: "", usage: { input: 0, output: 0 }, toolCalls: 0, toolErrors: 0, error: e.message }; }
    const ms = Date.now() - t0;
    const checks = [];
    for (const [i, c] of t.checks.entries()) {
      try {
        const after = c.kind === "answer" ? undefined : await probe(checker, c, vars);
        const fromValue = c.kind === "answer" ? await probe(checker, c, vars) : undefined;
        checks.push(judge(c, { before: before[i], after, answer: agent.answer, fromValue }));
      } catch (e) { checks.push({ pass: false, note: e.message }); }
    }
    const pass = !agent.error && checks.every((c) => c.pass);
    console.log(`${pass ? "PASS" : "FAIL"}  ${((agent.usage.input + agent.usage.output) / 1000).toFixed(1)}k tokens  ${agent.toolCalls} 次工具  ${(ms / 1000).toFixed(1)}s`);
    runs.push({ id: t.id, kind: t.kind, pass, ms, checks, ...agent });
  }
  await client.close();
  return { toolCount: mcpTools.length, runs, summary: summarize(runs) };
}

// ── 離線自檢 ────────────────────────────────────────────────────────────────
async function selftest() {
  const fails = [];
  const expectEq = (label, a, b) => { if (JSON.stringify(a) !== JSON.stringify(b)) fails.push(`${label}：得到 ${JSON.stringify(a)}，應為 ${JSON.stringify(b)}`); };

  // 1. 任務檔對照真正的工具清單（工具存在、檢查只用唯讀工具、write 一定有 delta）
  const client = await connect("full");
  const { tools } = await client.listTools();
  await client.close();
  const known = new Map(tools.map((t) => [t.name, t]));
  for (const e of validateTasks(tasksDoc, known)) fails.push(`tasks.json：${e}`);

  // 2. validateTasks 本身要擋得下壞任務（避免假通過）
  const bad = { tasks: [
    { id: "x", kind: "write", prompt: "p", checks: [{ kind: "state", tool: "revit_list_levels", path: "levels.length", op: ">=", expect: 1 }] },
    { id: "y", kind: "read", prompt: "p", checks: [{ kind: "state", tool: "revit_create_walls", path: "a", op: "==", expect: 1 }] },
  ] };
  const badErrs = validateTasks(bad, known);
  if (!badErrs.some((e) => e.includes("delta"))) fails.push("validateTasks 沒擋下缺 delta 的 write 任務");
  if (!badErrs.some((e) => e.includes("唯讀"))) fails.push("validateTasks 沒擋下用寫入工具做檢查");

  // 3. 判定邏輯
  expectEq("delta 4 面牆", judge({ kind: "delta", op: "==", expect: 4 }, { before: 10, after: 14 }).pass, true);
  expectEq("delta 只多 3 面", judge({ kind: "delta", op: "==", expect: 4 }, { before: 10, after: 13 }).pass, false);
  expectEq("delta 前值缺", judge({ kind: "delta", op: "==", expect: 1 }, { before: undefined, after: 1 }).pass, false);
  const ans = { kind: "answer", op: "matches", from: { pattern: "答案[：:]\\s*{value}\\b" } };
  expectEq("answer 對", judge(ans, { answer: "共 3 層。\n答案：12", fromValue: 12 }).pass, true);
  expectEq("answer 數字只是前綴", judge(ans, { answer: "答案：120", fromValue: 12 }).pass, false);
  expectEq("answer 查不到標準答案", judge(ans, { answer: "答案：12", fromValue: undefined }).pass, false);
  expectEq("getPath length", getPath({ levels: [1, 2, 3] }, "levels.length"), 3);
  expectEq("fill", fill({ a: "「{level}」", b: ["{level}"] }, { level: "1F" }), { a: "「1F」", b: ["1F"] });
  expectEq("resultData json 區塊", resultData({ content: [{ type: "text", text: "```json\n{\"total\":5}\n```" }] }), { total: 5 });
  expectEq("工具錯誤偵測", isToolError({ content: [{ type: "text", text: "Error: no Revit" }] }), true);

  // 4. 彙總與總表
  const s = summarize([
    { pass: true, usage: { input: 1000, output: 100 }, toolCalls: 3, toolErrors: 0, ms: 2000 },
    { pass: false, usage: { input: 3000, output: 300 }, toolCalls: 5, toolErrors: 1, ms: 4000 },
  ]);
  expectEq("彙總", [s.passed, s.totalTokens, s.toolCalls, s.medianMs], [1, 4400, 8, 3000]);
  if (!table({ full: s, meta: s }).includes("50.0%")) fails.push("總表沒有通過率");

  // 5. Anthropic 工具格式
  const at = toAnthropicTools(tools);
  if (at.some((t) => !t.input_schema?.type || "$schema" in t.input_schema)) fails.push("toAnthropicTools 格式不對");

  // 6. 安全閘
  expectEq("測試模型名稱", [SAFE_DOC.test("2508_EVAL.rvt"), SAFE_DOC.test("2629_Central.rvt")], [true, false]);

  console.log(`任務 ${tasksDoc.tasks.length} 個，工具 ${tools.length} 支`);
  if (fails.length) { console.error("FAIL\n- " + fails.join("\n- ")); process.exit(1); }
  console.log("PASS — 評測組離線自檢通過");
}

// ── 主程式 ──────────────────────────────────────────────────────────────────
async function main() {
  if (flag("--selftest")) return selftest();

  const errs = validateTasks(tasksDoc);
  if (errs.length) { console.error("tasks.json 有誤：\n- " + errs.join("\n- ")); process.exit(2); }
  if (!process.env.ANTHROPIC_API_KEY) { console.error("缺 ANTHROPIC_API_KEY。"); process.exit(2); }

  const only = opt("--only", "") ? new Set(opt("--only").split(",")) : null;
  const readOnly = flag("--read-only");
  let tasks = tasksDoc.tasks.filter((t) => !only || only.has(t.id));
  if (readOnly) tasks = tasks.filter((t) => t.kind === "read");

  const checker = await connect("full");
  const lv = await callTool(checker, "revit_list_levels", { response_format: "json" });
  if (isToolError(lv)) {
    console.error(`連不到 Revit：${resultText(lv).slice(0, 200)}\n請先開 Revit 與測試模型。`);
    await checker.close();
    process.exit(2);
  }
  const vars = { level: getPath(resultData(lv), "levels.0.name") ?? "Level 1" };

  // 安全閘：有 write 任務時，作用中檔名一定要像測試模型
  let allowWrite = false;
  if (tasks.some((t) => t.kind === "write")) {
    const info = resultText(await callTool(checker, "revit_document_info", {}));
    const title = info.match(/"title"\s*:\s*"([^"]+)"/)?.[1] ?? info.match(/"path"\s*:\s*"([^"]+)"/)?.[1] ?? "";
    allowWrite = SAFE_DOC.test(title);
    if (!allowWrite) {
      console.error(`作用中檔案「${title || "（讀不到檔名）"}」不像測試模型（檔名要含 eval／test／測試／評測）。write 任務全部略過；只想跑唯讀可加 --read-only。`);
    }
  }

  const modes = opt("--mode", "full,meta").split(",");
  const out = { model: MODEL, startedAt: new Date().toISOString(), modes: {} };
  for (const m of modes) {
    console.log(`\n== 模式 ${m} ==`);
    out.modes[m] = await runMode(m, tasks, allowWrite, checker, vars);
  }

  await checker.close();

  const stamp = out.startedAt.replace(/[:T]/g, "-").slice(0, 16);
  const dir = join(HERE, "results", stamp);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "results.json"), JSON.stringify(out, null, 1));
  const summaries = Object.fromEntries(Object.entries(out.modes).map(([m, r]) => [`${m}（${r.toolCount} 支工具）`, r.summary]));
  const fails = Object.entries(out.modes).flatMap(([m, r]) => r.runs.filter((x) => !x.pass).map((x) => `- [${m}] ${x.id}：${x.error ?? x.checks.map((c) => c.note ?? JSON.stringify(c.actual)).join("；")}`));
  const md = [
    `# Revit MCP 評測 ${stamp}`, "", `模型：${MODEL}　任務：${tasks.length} 個`, "",
    table(summaries), "", fails.length ? "## 未通過\n" + fails.join("\n") : "全部通過。", "",
  ].join("\n");
  writeFileSync(join(dir, "summary.md"), md);
  console.log("\n" + md + `\n結果：${dir}`);
}

main().catch((e) => { console.error(e); process.exit(1); });
