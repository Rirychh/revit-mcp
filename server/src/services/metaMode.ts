// Revit MCP — © 2026 Rita (Rirychh)
// https://github.com/Rirychh/revit-mcp
// SPDX-License-Identifier: MIT

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { normalizeObjectSchema, safeParseAsync, getParseErrorMessage } from "@modelcontextprotocol/sdk/server/zod-compat.js";
import { toJsonSchemaCompat } from "@modelcontextprotocol/sdk/server/zod-json-schema-compat.js";
import { z } from "zod";
import { readReadOnly } from "./disabledTools.js";
/** 公開版沒有工具分組（toolsets），group 篩選與分組標示一律略過。 */
const toolGroupOf = (_name: string): string | undefined => undefined;

/**
 * 精簡模式（meta）：tools/list 只放少數常用工具＋4 支查找／呼叫工具，其餘工具需要時再查。
 * 參考 mpomav/sutra-revit-mcp 的 Code Mode 構想自行實作（未使用其程式碼）。
 *
 * 為什麼：全開約 200 支工具，tools/list 約 20 萬字元；每個對話都要先付這筆 context，
 * 工具一多 AI 也比較容易選錯。精簡模式下 AI 先 revit_find_tools 找、revit_describe_tool 看參數，
 * 再用 revit_call_read（唯讀）或 revit_call_tool（會改模型）呼叫。
 *
 * 開啟方式（任一）：
 *  - 環境變數 REVIT_MCP_MODE=meta
 *  - %LOCALAPPDATA%\revit-mcp\rules.json 加 "mode": "meta"
 * 預設 full（與舊版相同）。環境變數優先。
 *
 * 呼叫被收起來的工具時走同一個 handler：targetGuard（多 Revit 防呆、document 參數）、
 * 稽核紀錄、變更清單、apply=false 預檢一律照舊；參數用該工具自己的 schema 驗證。
 * rules.json 停用的工具已被移除，這裡找不到也叫不到。
 *
 * 必須在所有工具註冊完之後呼叫。
 */

/** 精簡模式下仍直接放在 tools/list 的工具。 */
const KEEP = new Set([
  "revit_list_instances", "revit_use_instance", "revit_document_info",
  "revit_list_elements", "revit_get_element", "revit_screenshot_view",
  
]);
const META = new Set(["revit_find_tools", "revit_describe_tool", "revit_call_read", "revit_call_tool"]);

export function readMode(): "meta" | "full" {
  const env = (process.env.REVIT_MCP_MODE ?? "").trim().toLowerCase();
  if (env === "meta" || env === "full") return env;
  try {
    const base = process.env.LOCALAPPDATA;
    if (base) {
      const cfg = JSON.parse(readFileSync(join(base, "revit-mcp", "rules.json"), "utf8").replace(/^﻿/, ""));
      if (String(cfg?.mode ?? "").toLowerCase() === "meta") return "meta";
    }
  } catch { /* 沒有 rules.json */ }
  return "full";
}

type Reg = {
  description?: string; title?: string; inputSchema?: any; annotations?: any;
  handler: (...a: any[]) => any; enabled: boolean; disable(): void;
};

const text = (t: string) => ({ content: [{ type: "text" as const, text: t }] });
const firstLine = (s?: string) => (s ?? "").split("\n").map((l) => l.trim()).find(Boolean)?.slice(0, 160) ?? "";
const isRead = (t: Reg) => t.annotations?.readOnlyHint === true;

/** 中文關鍵字 → 工具名稱／英文說明裡的對應字（很多工具說明是英文，單一中文詞會找不到）。 */
const ZH: Record<string, string[]> = {
  "牆": ["wall"], "樓板": ["floor"], "地板": ["floor"], "柱": ["column"], "梁": ["framing", "beam"], "樑": ["framing", "beam"],
  "門": ["door"], "窗": ["window"], "門窗": ["door", "window"], "屋頂": ["roof"], "天花": ["ceiling"], "樓梯": ["stair"],
  "欄杆": ["railing"], "帷幕": ["curtain"], "開口": ["opening"], "樓層": ["level"], "軸線": ["grid"], "房間": ["room"],
  "面積": ["area"], "圖紙": ["sheet"], "圖框": ["sheet", "titleblock"], "視圖": ["view"], "樣板": ["template"],
  "剖面": ["section"], "立面": ["elevation"], "詳圖": ["callout", "detail", "drafting"], "尺寸": ["dimension"],
  "標籤": ["tag"], "文字": ["text"], "明細表": ["schedule"], "修訂": ["revision"], "雲形": ["cloud"], "雲線": ["cloud"],
  "族群": ["family"], "族": ["family"], "類型": ["type"], "參數": ["parameter"], "材料": ["material"], "材質": ["material"],
  "匯出": ["export"], "匯入": ["import", "link"], "連結": ["link"], "刪除": ["delete"], "移動": ["move"], "複製": ["copy", "duplicate"],
  "旋轉": ["rotate"], "鏡射": ["mirror"], "陣列": ["array"], "釘選": ["pin"], "截圖": ["screenshot", "snapshot"],
  "同步": ["sync"], "中央": ["central"], "儲存": ["save"], "存檔": ["save"], "開啟": ["open"], "關閉": ["close"],
  "警告": ["warning"], "清除": ["purge"], "碰撞": ["clash"], "數量": ["quantit", "takeoff"], "工作集": ["workset"],
  "設計選項": ["design option"], "地形": ["topo", "toposolid"], "基地": ["site"], "地界線": ["property line"],
  "風管": ["duct"], "水管": ["pipe"], "管": ["pipe", "duct"], "群組": ["group"], "篩選": ["filter"], "顏色": ["color"],
  "可見性": ["visibility"], "隱藏": ["hide", "visibility"], "剖面框": ["section box"], "座椅": ["seat"], "掃掠": ["sweep"],
  "量體": ["mass"], "輪廓": ["profile"], "選取": ["select"], "元件": ["element"], "專案": ["project"],
  "建立": ["create"], "新增": ["create", "add"], "列出": ["list"], "查詢": ["list", "get"], "修改": ["modify", "set", "edit"],
  "設定": ["set"], "放置": ["place"], "檢查": ["check", "inspect", "audit"], "視圖樣板": ["view template"],
};

/** 連寫的中文詞（如「視圖樣板」「匯出明細表」）拆成對照表裡的詞；拆不完整就維持原樣。 */
function splitZh(term: string): string[] {
  if (ZH[term] || !/[\u4e00-\u9fff]/.test(term)) return [term];
  const keys = Object.keys(ZH).sort((a, b) => b.length - a.length);
  const parts: string[] = [];
  let rest = term;
  while (rest) {
    const k = keys.find((x) => rest.startsWith(x));
    if (!k) return [term];
    parts.push(k);
    rest = rest.slice(k.length);
  }
  return parts;
}

/** 一個關鍵字可接受的字串：原字＋中文對照的英文。 */
function variants(term: string): string[] {
  return [term, ...(ZH[term] ?? [])];
}

/** 簡單關鍵字評分：名稱命中權重高，描述命中次之；每個關鍵字（或其對照字）都要命中。 */
function score(name: string, t: Reg, terms: string[]): number {
  const n = name.toLowerCase();
  const d = `${t.title ?? ""}\n${t.description ?? ""}`.toLowerCase();
  let s = 0;
  for (const term of terms) {
    let best = 0;
    for (const v of variants(term)) {
      if (n.includes(v.replace(/ /g, "_"))) best = Math.max(best, 5);
      else if (d.includes(v)) best = Math.max(best, 1 + Math.min(2, d.split(v).length - 2));
    }
    if (!best) return 0;
    s += best;
  }
  // 名稱越短越通用（create_walls 排在 create_wall_dimension_chains 前面）
  return s - n.length / 1000;
}

export function installMetaMode(server: McpServer): void {
  if (readMode() !== "meta") return;
  const tools = (server as any)._registeredTools as Record<string, Reg>;
  // 繞過 toolsets／targetGuard 等包裝層：meta 工具本身不打 Revit，被呼叫的工具 handler 已經包好。
  const register = (McpServer.prototype.registerTool as any).bind(server);

  const hidden = () => Object.entries(tools).filter(([n]) => !META.has(n));
  for (const [name, t] of hidden()) if (!KEEP.has(name) && t.enabled) t.disable();

  register("revit_find_tools", {
    title: "Find Revit tools",
    description:
      "精簡模式：大部分 revit_* 工具沒有直接列出，用這支依關鍵字找。關鍵字用空白分隔、全部都要命中（中英文皆可，例：\"wall dimension\"、\"明細表 匯出\"）。" +
      "找到後用 revit_describe_tool 看參數，再用 revit_call_read／revit_call_tool 呼叫。",
    inputSchema: z.object({
      query: z.string().max(200).optional().describe("關鍵字，空白分隔"),
            limit: z.number().int().min(1).max(50).default(15),
    }).strict(),
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  }, async ({ query, limit }: { query?: string; limit: number }) => {
    const group: string | undefined = undefined;
    const terms = (query ?? "").toLowerCase().split(/\s+/).filter(Boolean).flatMap(splitZh);
    const rows = hidden()
      .filter(([n]) => !group || toolGroupOf(n) === group)
      .map(([n, t]) => ({ n, t, s: terms.length ? score(n, t, terms) : 1 }))
      .filter((r) => r.s > 0)
      .sort((a, b) => b.s - a.s || a.n.localeCompare(b.n))
      .slice(0, limit);
    if (!rows.length) return text("找不到符合的工具。換個關鍵字（例如英文名詞 wall、sheet、tag）。");
    return text(rows.map((r) =>
      `- ${r.n}［${toolGroupOf(r.n) ? toolGroupOf(r.n) + "｜" : ""}${isRead(r.t) ? "唯讀→revit_call_read" : "會改模型→revit_call_tool"}${r.t.enabled ? "｜已直接列出" : ""}］${firstLine(r.t.description)}`
    ).join("\n"));
  });

  register("revit_describe_tool", {
    title: "Describe a Revit tool",
    description: "精簡模式：回傳某支 revit_* 工具的完整說明與參數 JSON Schema。呼叫前先看這個，參數名稱與單位照它填。",
    inputSchema: z.object({ name: z.string().regex(/^revit_[a-z0-9_]+$/) }).strict(),
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  }, async ({ name }: { name: string }) => {
    const t = tools[name];
    if (!t || META.has(name)) return text(`沒有 ${name} 這支工具（可能被 rules.json 停用）。先用 revit_find_tools 找。`);
    const obj = normalizeObjectSchema(t.inputSchema);
    const schema = obj ? toJsonSchemaCompat(obj, { strictUnions: true, pipeStrategy: "input" }) : {};
    return text(
      `${name}（${isRead(t) ? "唯讀，用 revit_call_read" : "會改模型，用 revit_call_tool"}）\n\n${t.description ?? ""}\n\n參數 JSON Schema：\n` +
      "```json\n" + JSON.stringify(schema, null, 1) + "\n```"
    );
  });

  const call = (readOnly: boolean) => async ({ name, args }: { name: string; args?: Record<string, unknown> }, extra: any) => {
    const t = tools[name];
    if (!t || META.has(name)) return { ...text(`沒有 ${name} 這支工具（可能被 rules.json 停用）。先用 revit_find_tools 找。`), isError: true };
    if (readOnly && !isRead(t))
      return { ...text(`${name} 會改模型，revit_call_read 不能呼叫；改用 revit_call_tool（記得先 apply=false 預檢）。`), isError: true };
    let parsed: unknown = args ?? {};
    if (t.inputSchema) {
      const schema = normalizeObjectSchema(t.inputSchema) ?? t.inputSchema;
      const r = await safeParseAsync(schema, args ?? {});
      if (!r.success)
        return { ...text(`${name} 參數不符：${getParseErrorMessage((r as any).error)}\n先用 revit_describe_tool 看正確參數。`), isError: true };
      parsed = r.data;
    }
    return await (t.inputSchema ? t.handler(parsed, extra) : t.handler(extra));
  };
  const callSchema = z.object({
    name: z.string().regex(/^revit_[a-z0-9_]+$/).describe("工具名稱"),
    args: z.record(z.unknown()).optional().describe("該工具自己的參數（名稱照 revit_describe_tool）"),
  }).strict();

  register("revit_call_read", {
    title: "Call a read-only Revit tool",
    description: "精簡模式：呼叫唯讀的 revit_* 工具（查詢、清單、截圖、檢查）。會改模型的工具會被拒絕，請改用 revit_call_tool。",
    inputSchema: callSchema,
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  }, call(true));

  // 唯讀模式（disabledTools.ts）：不提供會改模型的呼叫入口
  if (!readReadOnly()) register("revit_call_tool", {
    title: "Call any Revit tool (may modify the model)",
    description:
      "精簡模式：呼叫任何 revit_* 工具，包含會改模型的。會改模型的工具照舊預設只預檢：先 apply=false（或 dryRun=true）看回報，確認後再 apply=true。" +
      "多個 Revit 開著時在 args 帶 document。刪除、清除、關檔、同步前先問使用者。",
    inputSchema: callSchema,
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
  }, call(false));

  console.error(`[revit-mcp-server] 精簡模式：直接列出 ${Object.values(tools).filter((t) => t.enabled).length} 支，其餘 ${hidden().filter(([, t]) => !t.enabled).length} 支用 revit_find_tools 查找。`);
}
