// Revit MCP — © 2026 Rita (Rirychh)
// https://github.com/Rirychh/revit-mcp
// SPDX-License-Identifier: MIT

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { revitRequest } from "../services/revitClient.js";
import { getClientName } from "../services/clientInfo.js";

interface ActivityEntry {
  id: number;
  time: string;
  client: string;
  tool: string;
  write: boolean;
  ok: boolean;
  error?: string | null;
  ms: number;
  args: string;
}

interface ActivityResult {
  latestId: number;
  count: number;
  entries: ActivityEntry[];
}

/**
 * revit_recent_activity：同一個 Revit 最近的工具呼叫（誰、何時、做了什麼）。
 * Claude、Grok 或 Revit 面板同時操作同一個模型時，用它接手前先看對方剛改了什麼。
 * 在 installMetaMode 之後註冊，精簡模式也直接列出。
 */
export function registerActivityTools(server: McpServer): void {
  server.registerTool("revit_recent_activity", {
    title: "Recent activity on this Revit",
    description:
      "這個 Revit 最近的工具呼叫：時間、呼叫端（Claude、Grok、Revit 面板…）、工具、成敗、參數摘要。" +
      "多個 AI 同時操作時，修改前先查，避免重做或覆蓋別人的修改。Revit 關掉就清空。",
    inputSchema: z.object({
      limit: z.number().int().min(1).max(100).default(20).describe("最多幾筆，新到舊"),
      writes_only: z.boolean().default(false).describe("只列會改模型的工具"),
      since_id: z.number().int().min(0).default(0).describe("只列比這個 id（上次的 latestId）新的"),
    }).strict(),
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  }, async ({ limit, writes_only, since_id }: any) => {
    try {
      const r = await revitRequest<ActivityResult>("get", "/activity", {
        limit, writesOnly: writes_only ? "true" : "false", sinceId: since_id,
      });
      const me = getClientName();
      if (!r.entries.length)
        return { content: [{ type: "text" as const, text: `沒有${since_id ? "新的" : ""}紀錄（latestId ${r.latestId}）。你目前的呼叫端名稱：${me}` }] };
      const lines = r.entries.map((e) => {
        const kind = e.write ? "改" : "讀";
        const st = e.ok ? "成功" : `失敗：${e.error ?? ""}`;
        const args = e.args ? `  ${e.args}` : "";
        return `#${e.id} ${e.time} [${e.client}] ${kind} ${e.tool} ${st}（${e.ms} ms）${args}`;
      });
      return {
        content: [{
          type: "text" as const,
          text: `最近 ${r.count} 筆（新到舊，latestId ${r.latestId}；你目前的呼叫端名稱：${me}）\n` + lines.join("\n"),
        }],
        structuredContent: r as unknown as Record<string, unknown>,
      };
    } catch (err) {
      return { isError: true, content: [{ type: "text" as const, text: err instanceof Error ? err.message : String(err) }] };
    }
  });
}
