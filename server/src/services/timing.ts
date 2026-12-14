// Revit MCP — © 2026 Rita (Rirychh)
// https://github.com/Rirychh/revit-mcp
// SPDX-License-Identifier: MIT

import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

/**
 * 計時記錄：量 AI 操作 Revit 實際花多少時間，和手動做同一件事比較。
 *
 * 兩種紀錄寫進同一個 CSV（%LOCALAPPDATA%\revit-mcp\timing\timing-YYYY-MM.csv，UTF-8 BOM，Excel 可直接開）：
 *  1. 工具呼叫（type=call）：每支 revit_* 工具的開始、結束、耗時秒數、預檢或執行、成功或失敗。
 *     要開啟才記：環境變數 REVIT_MCP_TIMING=on，或 rules.json 加 "timing": true。預設不記。
 *  2. 工作標記（type=mark）：revit_timing_mark 記某件工作的開始／結束，含做法（ai 或 manual）與數量。
 *     手動計時也用同一支工具：開始前請 AI 標記 start、做完標記 end。標記一律寫入，不受開關影響。
 *
 * revit_timing_summary 讀這些 CSV，把同一件工作的 start／end 配對，算出總時間、每單位時間；
 * 同一件工作有 ai 與 manual 兩種紀錄時，依手動抽樣的每單位時間換算 AI 那批數量的手動時間，並標明是換算。
 *
 * 只寫本機檔案，不上傳。寫檔失敗只在 stderr 提示，不影響工具本身的結果。
 * installTiming 必須在 installCompactTools 之後、註冊任何工具之前呼叫；
 * registerTimingTools 在 installMetaMode 之後呼叫，讓這兩支工具在精簡模式也直接列出。
 */

const META_TOOLS = new Set(["revit_find_tools", "revit_describe_tool", "revit_call_read", "revit_call_tool"]);
const TIMING_TOOLS = new Set(["revit_timing_mark", "revit_timing_summary"]);

const HEADER = ["開始", "結束", "耗時秒", "類型", "工具", "工作", "做法", "階段", "數量", "單位", "預檢或執行", "結果", "備註", "session"];

const SESSION = `${Date.now().toString(36)}-${process.pid}`;

export function timingDir(): string {
  const base = process.env.LOCALAPPDATA ?? join(homedir(), "AppData", "Local");
  return join(base, "revit-mcp", "timing");
}

export function readTimingEnabled(): boolean {
  const env = (process.env.REVIT_MCP_TIMING ?? "").trim().toLowerCase();
  if (["on", "1", "true"].includes(env)) return true;
  if (["off", "0", "false"].includes(env)) return false;
  try {
    const base = process.env.LOCALAPPDATA;
    if (base) {
      const cfg = JSON.parse(readFileSync(join(base, "revit-mcp", "rules.json"), "utf8").replace(/^﻿/, ""));
      return cfg?.timing === true || String(cfg?.timing ?? "").toLowerCase() === "on";
    }
  } catch { /* 沒有 rules.json */ }
  return false;
}

const pad = (n: number, w = 2) => String(n).padStart(w, "0");
/** 本機時間 YYYY-MM-DD HH:mm:ss（Excel 可辨識為日期時間）。 */
export function localStamp(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function csvField(v: unknown): string {
  const s = v === undefined || v === null ? "" : String(v);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

type Row = {
  start: Date; end?: Date; seconds?: number; type: "call" | "mark"; tool?: string; job?: string;
  method?: string; phase?: string; quantity?: number; unit?: string; mode?: string; result?: string; note?: string;
};

function writeRow(r: Row): void {
  try {
    const dir = timingDir();
    mkdirSync(dir, { recursive: true });
    const file = join(dir, `timing-${r.start.getFullYear()}-${pad(r.start.getMonth() + 1)}.csv`);
    const line = [
      localStamp(r.start), r.end ? localStamp(r.end) : "", r.seconds !== undefined ? r.seconds.toFixed(1) : "",
      r.type, r.tool, r.job, r.method, r.phase, r.quantity, r.unit, r.mode, r.result, r.note, SESSION,
    ].map(csvField).join(",") + "\r\n";
    const head = existsSync(file) ? "" : "﻿" + HEADER.join(",") + "\r\n";
    appendFileSync(file, head + line, "utf8");
  } catch (e) {
    console.error(`[revit-mcp-server] 計時記錄寫入失敗：${e instanceof Error ? e.message : e}`);
  }
}

function modeOf(args: any): string {
  if (!args || typeof args !== "object") return "";
  if (args.apply === true || args.dryRun === false) return "執行";
  if (args.apply === false || args.dryRun === true) return "預檢";
  return "";
}

/** 包住之後註冊的每支工具：開啟時每次呼叫寫一列。 */
export function installTiming(server: McpServer): void {
  const enabled = readTimingEnabled();
  if (enabled) console.error(`[revit-mcp-server] 計時記錄已開啟：${timingDir()}`);
  const orig = server.registerTool.bind(server) as (...a: any[]) => any;

  (server as any).registerTool = (name: string, config: any, cb: any) => {
    if (!enabled || META_TOOLS.has(name) || TIMING_TOOLS.has(name)) return orig(name, config, cb);
    const hasArgs = config?.inputSchema !== undefined;
    const timed = async (...a: any[]) => {
      const start = new Date();
      const t0 = performance.now();
      const args = hasArgs ? a[0] : undefined;
      let result = "成功";
      let note = "";
      try {
        const res = await cb(...a);
        // 有些工具出錯時只回「Error: …」文字、沒設 isError，一併算失敗
        const texts: string[] = (res?.content ?? []).filter((c: any) => c?.type === "text").map((c: any) => String(c.text ?? ""));
        const err = texts.find((t) => /^(Error|錯誤)[:：]/.test(t.trim()));
        if (res?.isError || err) {
          result = "失敗";
          note = (err ?? texts[0] ?? "").split("\n")[0].slice(0, 120);
        }
        return res;
      } catch (e) {
        result = "失敗";
        note = (e instanceof Error ? e.message : String(e)).split("\n")[0].slice(0, 120);
        throw e;
      } finally {
        writeRow({
          start, end: new Date(), seconds: (performance.now() - t0) / 1000, type: "call", tool: name,
          mode: modeOf(args), result, note,
        });
      }
    };
    return orig(name, config, timed);
  };
}

// ── 讀 CSV 與統計 ─────────────────────────────────────────────────────────────

function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [], f = "", q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"' && text[i + 1] === '"') { f += '"'; i++; }
      else if (c === '"') q = false;
      else f += c;
    } else if (c === '"') q = true;
    else if (c === ",") { row.push(f); f = ""; }
    else if (c === "\n") { row.push(f.replace(/\r$/, "")); rows.push(row); row = []; f = ""; }
    else f += c;
  }
  if (f.length || row.length) { row.push(f); rows.push(row); }
  return rows;
}

function parseStamp(s: string): Date | undefined {
  const m = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})$/.exec(s.trim());
  return m ? new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]) : undefined;
}

type Rec = { start: Date; end?: Date; seconds: number; type: string; tool: string; job: string; method: string; phase: string; quantity?: number; unit: string; mode: string; result: string; note: string };

export function readRecords(dir = timingDir()): Rec[] {
  if (!existsSync(dir)) return [];
  const out: Rec[] = [];
  for (const f of readdirSync(dir).filter((n) => /^timing-\d{4}-\d{2}\.csv$/.test(n)).sort()) {
    const rows = parseCsv(readFileSync(join(dir, f), "utf8").replace(/^﻿/, ""));
    for (const r of rows.slice(1)) {
      const start = parseStamp(r[0] ?? "");
      if (!start) continue;
      const q = r[8] ? Number(r[8]) : undefined;
      out.push({
        start, end: parseStamp(r[1] ?? ""), seconds: Number(r[2] || 0), type: r[3] ?? "", tool: r[4] ?? "",
        job: r[5] ?? "", method: r[6] ?? "", phase: r[7] ?? "", quantity: Number.isFinite(q) ? q : undefined,
        unit: r[9] ?? "", mode: r[10] ?? "", result: r[11] ?? "", note: r[12] ?? "",
      });
    }
  }
  return out.sort((a, b) => a.start.getTime() - b.start.getTime());
}

export type Interval = { job: string; method: string; start: Date; end: Date; minutes: number; quantity?: number; unit: string; calls: number; callSeconds: number };

/** 同一件工作、同一種做法的 start／end 依時間配對；end 的數量優先，沒有就用 start 的。 */
export function pairIntervals(recs: Rec[]): { intervals: Interval[]; open: Rec[] } {
  const open = new Map<string, Rec[]>();
  const intervals: Interval[] = [];
  const calls = recs.filter((r) => r.type === "call");
  for (const r of recs) {
    if (r.type !== "mark") continue;
    const key = `${r.job}\u0000${r.method}`;
    if (r.phase === "start") { open.set(key, [...(open.get(key) ?? []), r]); continue; }
    if (r.phase !== "end") continue;
    const stack = open.get(key);
    const s = stack?.pop();
    if (!s) continue;
    const inside = calls.filter((c) => c.start >= s.start && c.start <= r.start);
    intervals.push({
      job: r.job, method: r.method, start: s.start, end: r.start,
      minutes: (r.start.getTime() - s.start.getTime()) / 60000,
      quantity: r.quantity ?? s.quantity, unit: r.unit || s.unit,
      calls: inside.length, callSeconds: inside.reduce((t, c) => t + c.seconds, 0),
    });
  }
  return { intervals, open: [...open.values()].flat() };
}

const fmtMin = (m: number) => (m < 10 ? m.toFixed(1) : Math.round(m).toString());
const methodZh = (m: string) => (m === "manual" ? "手動" : "AI");

export function summarize(recs: Rec[], job?: string): string {
  const { intervals, open } = pairIntervals(recs);
  const sel = intervals.filter((i) => !job || i.job.includes(job));
  const lines: string[] = [];
  if (!sel.length) lines.push("沒有配對完成（有 start 也有 end）的工作標記。");
  else {
    lines.push("| 工作 | 做法 | 開始 | 總時間（分） | 數量 | 每單位（分） | 工具呼叫 | 工具執行（秒） |");
    lines.push("|---|---|---|---|---|---|---|---|");
    for (const i of sel) {
      const per = i.quantity ? fmtMin(i.minutes / i.quantity) : "";
      lines.push(`| ${i.job} | ${methodZh(i.method)} | ${localStamp(i.start).slice(0, 16)} | ${fmtMin(i.minutes)} | ${i.quantity ?? ""}${i.unit ? " " + i.unit : ""} | ${per} | ${i.method === "manual" ? "" : i.calls} | ${i.method === "manual" ? "" : i.callSeconds.toFixed(0)} |`);
    }
    // 同一件工作兩種做法都有、且都有數量 → 換算
    const jobs = [...new Set(sel.map((i) => i.job))];
    const cmp: string[] = [];
    for (const j of jobs) {
      const agg = (m: string) => {
        const xs = sel.filter((i) => i.job === j && (i.method === "manual") === (m === "manual") && i.quantity);
        const min = xs.reduce((t, i) => t + i.minutes, 0), qty = xs.reduce((t, i) => t + (i.quantity ?? 0), 0);
        return xs.length ? { min, qty, per: min / qty, unit: xs.find((i) => i.unit)?.unit ?? "單位" } : undefined;
      };
      const ai = agg("ai"), man = agg("manual");
      if (!ai || !man) continue;
      const manualForAi = man.per * ai.qty;
      cmp.push(`- ${j}：AI 每${ai.unit} ${fmtMin(ai.per)} 分，手動抽樣每${man.unit} ${fmtMin(man.per)} 分（抽樣 ${man.qty} ${man.unit}）。` +
        `AI 做的 ${ai.qty} ${ai.unit}，依抽樣換算手動約 ${fmtMin(manualForAi)} 分，AI 實際 ${fmtMin(ai.min)} 分，相差約 ${fmtMin(manualForAi - ai.min)} 分（依抽樣換算）。`);
    }
    if (cmp.length) lines.push("", "AI 與手動比較：", ...cmp);
  }
  const openSel = open.filter((o) => !job || o.job.includes(job));
  if (openSel.length)
    lines.push("", "還沒有 end 的標記：", ...openSel.map((o) => `- ${o.job}（${methodZh(o.method)}）${localStamp(o.start)} 開始`));
  lines.push("", `資料夾：${timingDir()}`);
  return lines.join("\n");
}

// ── 工具 ──────────────────────────────────────────────────────────────────────

const text = (t: string) => ({ content: [{ type: "text" as const, text: t }] });

export function registerTimingTools(server: McpServer): void {
  server.registerTool("revit_timing_mark", {
    title: "Mark start/end of a timed job",
    description:
      "計時標記：記某件工作的開始或結束，寫進本機 CSV（%LOCALAPPDATA%\\revit-mcp\\timing）。用來比較 AI 與手動做同一件事的時間。\n" +
      "job 用同一個名稱（例「2437 房間匯入」），phase=start 開始、end 結束；method=ai（預設）或 manual（使用者自己手動做）。\n" +
      "quantity／unit 記這次做了多少（例 20 間房間），在 start 或 end 給都可以。不會改模型。",
    inputSchema: z.object({
      job: z.string().min(1).max(80).describe("工作名稱，start 與 end 要一樣"),
      phase: z.enum(["start", "end"]).describe("start 開始、end 結束"),
      method: z.enum(["ai", "manual"]).default("ai").describe("ai＝AI 操作；manual＝使用者手動"),
      quantity: z.number().positive().optional().describe("這次的數量（例 20）"),
      unit: z.string().max(20).optional().describe("數量單位（例 間、張、道牆）"),
      note: z.string().max(200).optional().describe("備註"),
    }).strict(),
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  }, async ({ job, phase, method, quantity, unit, note }: any) => {
    const now = new Date();
    writeRow({ start: now, type: "mark", job, method, phase, quantity, unit, note });
    if (phase === "start")
      return text(`已記下開始：${job}（${methodZh(method)}）${localStamp(now)}。做完後用 phase=end 結束。` +
        (method === "ai" && !readTimingEnabled() ? "\n工具呼叫的逐筆計時目前沒開（rules.json \"timing\": true 可開）；開始與結束時間照樣記下。" : ""));
    const { intervals } = pairIntervals(readRecords());
    const last = [...intervals].reverse().find((i) => i.job === job && i.method === method);
    if (!last) return text(`已記下結束：${job}（${methodZh(method)}）${localStamp(now)}，但找不到對應的開始標記。`);
    const per = last.quantity ? `，每單位 ${fmtMin(last.minutes / last.quantity)} 分` : "";
    return text(`已記下結束：${job}（${methodZh(method)}）共 ${fmtMin(last.minutes)} 分${per}。` +
      (method === "ai" ? `期間工具呼叫 ${last.calls} 次，工具執行合計 ${last.callSeconds.toFixed(0)} 秒。` : ""));
  });

  server.registerTool("revit_timing_summary", {
    title: "Summarize timed jobs",
    description:
      "計時統計：讀本機計時 CSV，列出每件工作 AI／手動的總時間、數量、每單位時間；同一件工作兩種做法都有數量時，" +
      "依手動抽樣換算 AI 那批的手動時間並比較。job 可用關鍵字篩選。不會改模型。",
    inputSchema: z.object({
      job: z.string().max(80).optional().describe("工作名稱關鍵字"),
    }).strict(),
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  }, async ({ job }: any) => text(summarize(readRecords(), job)));
}
