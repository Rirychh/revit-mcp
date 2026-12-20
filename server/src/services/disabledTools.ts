// Revit MCP — © 2026 Rita (Rirychh)
// https://github.com/Rirychh/revit-mcp
// SPDX-License-Identifier: MIT

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

/**
 * %LOCALAPPDATA%\revit-mcp\rules.json 的 disabledTools 列出的工具一律不提供：
 * 註冊後立刻移除，所以 tools/list 看不到，精簡模式的 revit_find_tools／revit_call_tool 也找不到。
 * add-in 端另有一層（addin/Handlers/RouteGuards.cs），Revit 內對話面板同樣會擋。
 *
 * 必須在 installTargetGuard／installCompactTools 之後、所有工具註冊之前安裝（這層在最外面）。
 */

/** rules.json 的 disabledTools；檔案不存在或格式不對就當成沒有。 */
export function readDisabledTools(): Set<string> {
  try {
    const base = process.env.LOCALAPPDATA;
    if (!base) return new Set();
    const cfg = JSON.parse(readFileSync(join(base, "revit-mcp", "rules.json"), "utf8").replace(/^﻿/, ""));
    return new Set(Array.isArray(cfg?.disabledTools) ? cfg.disabledTools.map(String) : []);
  } catch {
    return new Set();
  }
}

/**
 * 唯讀模式：環境變數 REVIT_MCP_READONLY=1（on／true）或 rules.json 的 "readOnly": true。
 * 會改模型的工具（annotations.readOnlyHint 不是 true）一律不列出，精簡模式的 revit_call_tool 也一起拿掉。
 * add-in 端（RouteGuards）另外會擋下所有寫入與寫檔，Revit 內對話面板同樣生效。
 */
export function readReadOnly(): boolean {
  const env = (process.env.REVIT_MCP_READONLY ?? "").trim().toLowerCase();
  if (env) return env === "1" || env === "on" || env === "true";
  try {
    const base = process.env.LOCALAPPDATA;
    if (!base) return false;
    const cfg = JSON.parse(readFileSync(join(base, "revit-mcp", "rules.json"), "utf8").replace(/^\uFEFF/, ""));
    return cfg?.readOnly === true;
  } catch {
    return false;
  }
}

/**
 * 唯讀模式仍保留：切換目標 Revit、計時標記（只寫本機 CSV），以及開啟／切換文件、改選取、截圖這類不改模型內容的工具。
 * 和 add-in 的 RouteGuards.ReadOnlyAllowed 一致。
 */
const READONLY_KEEP = new Set([
  "revit_list_instances", "revit_use_instance", "revit_timing_mark",
  "revit_open_document", "revit_activate_document", "revit_select_elements",
  "revit_screenshot_view", "revit_labeled_snapshot",
]);

export function installDisabledTools(server: McpServer): void {
  const disabled = readDisabledTools();
  const readOnly = readReadOnly();
  if (disabled.size === 0 && !readOnly) return;
  if (readOnly) console.error("[revit-mcp-server] 唯讀模式：會改模型的工具不列出");
  const inner = server.registerTool.bind(server) as (...a: any[]) => any;
  (server as any).registerTool = (name: string, config: any, cb: any) => {
    const tool = inner(name, config, cb);
    const writes = config?.annotations?.readOnlyHint !== true && !READONLY_KEEP.has(name);
    if (disabled.has(name) || (readOnly && writes)) tool.remove();
    return tool;
  };
}
