// Revit MCP — © 2026 Rita (Rirychh)
// https://github.com/Rirychh/revit-mcp
// SPDX-License-Identifier: MIT

/**
 * 評測組的純函式：讀任務、比對檢查、彙總分數。不碰 Revit、不碰網路，selftest 直接測這裡。
 */

export const OPS = ["==", "!=", ">=", "<=", ">", "<", "includes", "matches"];
export const CHECK_KINDS = ["state", "delta", "answer"];

/** 取 structuredContent（或 JSON 文字）裡的值；path 用點分隔，支援 length 與數字索引。 */
export function getPath(obj, path) {
  if (!path) return obj;
  let cur = obj;
  for (const key of path.split(".")) {
    if (cur == null) return undefined;
    cur = key === "length" && (Array.isArray(cur) || typeof cur === "string") ? cur.length : cur[key];
  }
  return cur;
}

export function compare(actual, op, expected) {
  switch (op) {
    case "==": return actual === expected;
    case "!=": return actual !== expected;
    case ">=": return typeof actual === "number" && actual >= expected;
    case "<=": return typeof actual === "number" && actual <= expected;
    case ">": return typeof actual === "number" && actual > expected;
    case "<": return typeof actual === "number" && actual < expected;
    case "includes": return String(actual ?? "").includes(String(expected));
    case "matches": return new RegExp(expected, "i").test(String(actual ?? ""));
    default: throw new Error(`未知的比較運算 ${op}`);
  }
}

/** 把 MCP tool 回傳轉成可查值的物件：優先 structuredContent，其次 ```json``` 區塊或整段 JSON 文字。 */
export function resultData(res) {
  if (res?.structuredContent) return res.structuredContent;
  const text = resultText(res);
  const m = text.match(/```json\n([\s\S]*?)\n```/);
  try { return JSON.parse(m ? m[1] : text); } catch { return { text }; }
}

export function resultText(res) {
  return (res?.content ?? []).filter((c) => c.type === "text").map((c) => c.text).join("\n");
}

export const isToolError = (res) => res?.isError === true || /^Error:/.test(resultText(res).trim());

/** 把 {level} 這類佔位字換成執行前查到的值。 */
export function fill(value, vars) {
  if (typeof value === "string") return value.replace(/\{(\w+)\}/g, (all, k) => (k in vars ? String(vars[k]) : all));
  if (Array.isArray(value)) return value.map((v) => fill(v, vars));
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, fill(v, vars)]));
  return value;
}

/** 驗證任務檔；回傳錯誤清單（空陣列＝合格）。knownTools 給的話會檢查檢查用工具存在且唯讀。 */
export function validateTasks(doc, knownTools) {
  const errs = [];
  if (!Array.isArray(doc?.tasks) || !doc.tasks.length) return ["tasks 必須是非空陣列"];
  const ids = new Set();
  for (const t of doc.tasks) {
    const where = `任務 ${t.id ?? "(沒有 id)"}`;
    if (!t.id || !/^[a-z0-9-]+$/.test(t.id)) errs.push(`${where}：id 只能用小寫英數與 -`);
    if (ids.has(t.id)) errs.push(`${where}：id 重複`);
    ids.add(t.id);
    if (!t.prompt) errs.push(`${where}：缺 prompt`);
    if (!["read", "write"].includes(t.kind)) errs.push(`${where}：kind 要是 read 或 write`);
    if (!Array.isArray(t.checks) || !t.checks.length) errs.push(`${where}：至少要一個檢查`);
    for (const [i, c] of (t.checks ?? []).entries()) {
      const cw = `${where} 檢查 #${i + 1}`;
      if (!CHECK_KINDS.includes(c.kind)) errs.push(`${cw}：kind 要是 ${CHECK_KINDS.join("/")}`);
      if (!OPS.includes(c.op)) errs.push(`${cw}：op 要是 ${OPS.join(" ")}`);
      if (c.kind !== "answer" || c.from) {
        const tool = c.kind === "answer" ? c.from?.tool : c.tool;
        if (!tool) errs.push(`${cw}：缺 tool`);
        else if (knownTools) {
          const k = knownTools.get(tool);
          if (!k) errs.push(`${cw}：工具 ${tool} 不存在`);
          else if (k.annotations?.readOnlyHint !== true) errs.push(`${cw}：檢查只能用唯讀工具，${tool} 會改模型`);
        }
      }
      if (c.kind === "answer" && c.from && c.expect !== undefined) errs.push(`${cw}：answer 檢查用 from 時不要再給 expect`);
      if (c.kind !== "answer" && c.expect === undefined) errs.push(`${cw}：缺 expect`);
    }
    if (t.kind === "read" && t.checks?.some((c) => c.kind === "delta"))
      errs.push(`${where}：read 任務不該有 delta 檢查（唯讀任務不會改模型，改用 state 或 answer）`);
    if (t.kind === "write" && !t.checks?.some((c) => c.kind === "delta"))
      errs.push(`${where}：write 任務至少要一個 delta 檢查，確認模型真的被改到（不能只看沒報錯）`);
  }
  return errs;
}

/**
 * 判定一個檢查。
 *  - state：執行後查值，直接比 expect
 *  - delta：執行後的值 − 執行前的值，比 expect
 *  - answer：AI 最後的回答文字；有 from 時，expect 改成從工具查到的值（例如樓層數）
 */
export function judge(check, { before, after, answer, fromValue }) {
  if (check.kind === "state") return { pass: compare(after, check.op, check.expect), actual: after };
  if (check.kind === "delta") {
    if (typeof before !== "number" || typeof after !== "number") return { pass: false, actual: { before, after }, note: "前後值不是數字" };
    const d = after - before;
    return { pass: compare(d, check.op, check.expect), actual: d };
  }
  if (check.from && fromValue === undefined) return { pass: false, actual: (answer ?? "").slice(0, 120), note: "查不到標準答案" };
  const expected = !check.from ? check.expect
    : check.from.pattern ? check.from.pattern.replace("{value}", String(fromValue)) : fromValue;
  return { pass: compare(answer, check.op, expected), actual: (answer ?? "").slice(0, 120), expected };
}

/** 彙總一個模式的所有任務結果（Forma 式總表用的數字）。 */
export function summarize(runs) {
  const n = runs.length;
  const sum = (f) => runs.reduce((s, r) => s + (f(r) ?? 0), 0);
  const median = (xs) => {
    const a = [...xs].sort((x, y) => x - y);
    return a.length ? (a.length % 2 ? a[(a.length - 1) / 2] : (a[a.length / 2 - 1] + a[a.length / 2]) / 2) : 0;
  };
  return {
    tasks: n,
    passed: runs.filter((r) => r.pass).length,
    passRate: n ? runs.filter((r) => r.pass).length / n : 0,
    inputTokens: sum((r) => r.usage?.input),
    outputTokens: sum((r) => r.usage?.output),
    totalTokens: sum((r) => (r.usage?.input ?? 0) + (r.usage?.output ?? 0)),
    toolCalls: sum((r) => r.toolCalls),
    toolErrors: sum((r) => r.toolErrors),
    medianMs: median(runs.map((r) => r.ms ?? 0)),
  };
}

/** 兩個模式的總表（markdown）。 */
export function table(summaries) {
  const modes = Object.keys(summaries);
  const pct = (x) => `${(x * 100).toFixed(1)}%`;
  const rows = [
    ["通過率", (s) => `${pct(s.passRate)}（${s.passed}/${s.tasks}）`],
    ["總 tokens（輸入＋輸出）", (s) => s.totalTokens.toLocaleString("en-US")],
    ["輸入 tokens", (s) => s.inputTokens.toLocaleString("en-US")],
    ["輸出 tokens", (s) => s.outputTokens.toLocaleString("en-US")],
    ["工具呼叫次數", (s) => String(s.toolCalls)],
    ["工具回報錯誤", (s) => String(s.toolErrors)],
    ["每題耗時中位數", (s) => `${(s.medianMs / 1000).toFixed(1)} s`],
  ];
  const out = [`| 指標 | ${modes.join(" | ")} |`, `|---|${modes.map(() => "---:").join("|")}|`];
  for (const [label, f] of rows) out.push(`| ${label} | ${modes.map((m) => f(summaries[m])).join(" | ")} |`);
  return out.join("\n");
}

/** MCP 工具 → Anthropic Messages API 的 tools 參數。 */
export function toAnthropicTools(tools) {
  return tools.map((t) => {
    const { $schema, ...schema } = t.inputSchema ?? { type: "object", properties: {} };
    return { name: t.name, description: (t.description ?? "").slice(0, 10000), input_schema: schema };
  });
}

/** 文件標題看起來像測試模型才允許跑會改模型的任務。 */
export const SAFE_DOC = /eval|test|測試|評測/i;
