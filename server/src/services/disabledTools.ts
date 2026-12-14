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

export function installDisabledTools(server: McpServer): void {
  const disabled = readDisabledTools();
  if (disabled.size === 0) return;
  const inner = server.registerTool.bind(server) as (...a: any[]) => any;
  (server as any).registerTool = (name: string, config: any, cb: any) => {
    const tool = inner(name, config, cb);
    if (disabled.has(name)) tool.remove();
    return tool;
  };
}
