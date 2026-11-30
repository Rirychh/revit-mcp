// Revit MCP — © 2026 Rita (Rirychh)
// https://github.com/Rirychh/revit-mcp
// SPDX-License-Identifier: MIT

import { AsyncLocalStorage } from "node:async_hooks";
import { appendFile, mkdir } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { hostname, userInfo } from "node:os";
import { join } from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

/**
 * 寫入稽核紀錄：每個送進 Revit 的非 GET 請求記一行 JSON。
 *
 *  - 位置：%LOCALAPPDATA%\revit-mcp\audit\YYYY-MM.jsonl（一個月一檔，可用 Excel／記事本開）。
 *  - 內容：時間、Windows 帳號、電腦名稱、port、檔名、工具名、路由、模式（apply／preview／未指定）、
 *    成功與否、耗時、回傳資料裡找得到的元件 id（最多 200 個）、錯誤訊息。
 *  - 不記參數全文，只記參數名稱，避免把專案資料整份寫進 log。
 *  - REVIT_MCP_AUDIT=off 可關閉。寫檔失敗一律忽略，不影響工具本身。
 *
 * 工具名稱用 AsyncLocalStorage 從 registerTool 的 callback 帶到 revitRequest。
 */

const toolContext = new AsyncLocalStorage<{ tool: string; changes: unknown[] }>();

/**
 * 在最內層包一次 registerTool，讓 callback 執行期間拿得到工具名稱。必須最先安裝。
 * 同時把 add-in 回報的變更清單（見 noteChanges）接在工具結果後面。
 */
export function installAuditContext(server: McpServer): void {
  const inner = server.registerTool.bind(server) as (...a: any[]) => any;
  (server as any).registerTool = (name: string, config: any, cb: any) =>
    inner(name, config, (...args: any[]) => {
      const store = { tool: name, changes: [] as unknown[] };
      return toolContext.run(store, async () => appendChanges(await cb(...args), store.changes));
    });
}

/**
 * add-in 在會改模型的回應最上層附的 changes（Handlers/ChangeTracker.cs）：
 * Revit 自己回報這次請求新增／修改／刪除了哪些元件。由 revitRequest 記到目前的工具呼叫上。
 */
export function noteChanges(changes: unknown): void {
  if (changes && typeof changes === "object") toolContext.getStore()?.changes.push(changes);
}

type Section = { count?: number };
type DocChange = { added?: Section; modified?: Section; deleted?: Section };

/** 把變更清單接成工具結果的最後一段文字。各工具自己的輸出格式不動。 */
function appendChanges(result: any, changes: unknown[]): any {
  if (!changes.length || !result || !Array.isArray(result.content)) return result;
  const blocks = changes.map((c) => {
    const o = c as { rolledBack?: boolean; documents?: DocChange[] };
    const sum = (k: keyof DocChange) => (o.documents ?? []).reduce((n, d) => n + (d[k]?.count ?? 0), 0);
    const head = o.rolledBack
      ? "套用時會變更的元件（已回滾，模型沒有變更）"
      : "Revit 回報的實際變更（含連帶被改到的元件）";
    return `${head}：新增 ${sum("added")}、修改 ${sum("modified")}、刪除 ${sum("deleted")}\n` +
           "```json\n" + JSON.stringify(c, null, 2) + "\n```";
  });
  return { ...result, content: [...result.content, { type: "text", text: blocks.join("\n") }] };
}

export function currentTool(): string | undefined {
  return toolContext.getStore()?.tool;
}

const ID_KEY = /^(id|ids|elementid|elementids|created\w*|modified\w*|deleted\w*|changed\w*|new\w*ids?)$/i;
const MAX_IDS = 200;

/** 從回傳資料裡收集看起來是元件 id 的整數。 */
function collectIds(data: unknown, out: Set<number>, depth = 0, underIdKey = false): void {
  if (out.size >= MAX_IDS || depth > 6 || data == null) return;
  if (typeof data === "number") {
    if (underIdKey && Number.isInteger(data) && data > 0) out.add(data);
    return;
  }
  if (Array.isArray(data)) {
    for (const v of data) collectIds(v, out, depth + 1, underIdKey);
    return;
  }
  if (typeof data === "object") {
    for (const [k, v] of Object.entries(data as Record<string, unknown>))
      collectIds(v, out, depth + 1, ID_KEY.test(k) || (underIdKey && /^\d+$/.test(k)));
  }
}

function modeOf(body: unknown): "apply" | "preview" | "unspecified" {
  const b = (body ?? {}) as Record<string, unknown>;
  if (b.apply === true || b.dryRun === false) return "apply";
  if (b.apply === false || b.dryRun === true) return "preview";
  return "unspecified";
}

export interface AuditInput {
  method:     string;
  path:       string;
  port:       number;
  body:       unknown;
  ok:         boolean;
  ms:         number;
  data?:      unknown;
  error?:     string;
  document?:  string | null;
}

export async function auditWrite(e: AuditInput): Promise<void> {
  if (e.method === "get" || (process.env.REVIT_MCP_AUDIT ?? "").toLowerCase() === "off") return;
  try {
    const base = process.env.LOCALAPPDATA;
    if (!base) return;
    const dir = join(base, "revit-mcp", "audit");
    await mkdir(dir, { recursive: true });

    const now = new Date();
    const ids = new Set<number>();
    if (e.ok) collectIds(e.data, ids);
    const body = (e.body ?? {}) as Record<string, unknown>;

    const host = safe(() => hostname());
    const line = {
      time:     now.toISOString(),
      user:     safe(() => userInfo().username),
      host,
      person:   host ? lookupPerson(host) : null,
      port:     e.port,
      document: (typeof body.document === "string" && body.document) || e.document || null,
      tool:     currentTool() ?? null,
      route:    `${e.method.toUpperCase()} ${e.path}`,
      mode:     modeOf(body),
      ok:       e.ok,
      ms:       Math.round(e.ms),
      argKeys:  Object.keys(body).filter((k) => k !== "document"),
      elementIds: [...ids],
      ...(e.error ? { error: e.error.slice(0, 500) } : {}),
    };
    const file = join(dir, `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}.jsonl`);
    await appendFile(file, JSON.stringify(line) + "\n", "utf8");
  } catch {
    // 稽核紀錄寫不進去不影響工具本身
  }
}

/**
 * 電腦名稱 → 使用者姓名對照（公司以 CLIENT 編號辨識電腦）。
 * 檔案：環境變數 REVIT_MCP_CLIENTS 指定的路徑（可放 NAS），沒設就用
 * %LOCALAPPDATA%\revit-mcp\clients.csv。每行「電腦名稱,姓名」，# 開頭為註解，大小寫不分。
 * 讀不到檔或對不到就記 null，不影響其他欄位。檔案只讀一次。
 */
let clients: Map<string, string> | null = null;

function lookupPerson(host: string): string | null {
  if (clients === null) {
    clients = new Map();
    try {
      const file = process.env.REVIT_MCP_CLIENTS
        || (process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, "revit-mcp", "clients.csv") : "");
      if (file) {
        // Excel 在中文 Windows 另存 CSV 預設是 Big5；UTF-8 解出亂碼（U+FFFD）時改用 Big5 讀。
        const bytes = readFileSync(file);
        let text = new TextDecoder("utf-8").decode(bytes);
        if (text.includes("�")) {
          try { text = new TextDecoder("big5").decode(bytes); } catch { /* 沒有 Big5 解碼器就維持 UTF-8 */ }
        }
        for (const raw of text.replace(/^﻿/, "").split(/\r?\n/)) {
          const row = raw.trim();
          if (!row || row.startsWith("#")) continue;
          const [h, ...rest] = row.split(",");
          const name = rest.join(",").trim();
          if (h && name) clients.set(h.trim().toUpperCase(), name);
        }
      }
    } catch { /* 沒有對照檔 */ }
  }
  return clients.get(host.toUpperCase()) ?? null;
}

function safe(f: () => string): string | null {
  try { return f(); } catch { return null; }
}
