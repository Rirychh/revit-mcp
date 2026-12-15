// Revit MCP — © 2026 Rita (Rirychh)
// https://github.com/Rirychh/revit-mcp
// SPDX-License-Identifier: MIT

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import axios, { AxiosError } from "axios";
import * as fs from "node:fs";
import * as path from "node:path";
import * as os from "node:os";

/**
 * ask_grok：讓接這個 MCP 的 AI（通常是 Claude）把一段問題或子任務交給 xAI 的 Grok，拿回 Grok 的回答。
 * 只傳文字，Grok 不會直接操作 Revit；要 Grok 動模型，請讓 Grok Build 自己接 Revit MCP。
 *
 * 金鑰：環境變數 XAI_API_KEY，或 %LOCALAPPDATA%\revit-mcp\xai-key.txt。沒有金鑰就不註冊這支工具。
 * 模型：GROK_MODEL（預設 grok-4.5）。端點：XAI_BASE_URL（預設 https://api.x.ai/v1，測試用）。
 */
const DEFAULT_MODEL = "grok-4.5";
const TIMEOUT_MS = Number(process.env.GROK_TIMEOUT_MS ?? 120_000);

export function grokKeyFile(): string {
  const base = process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
  return path.join(base, "revit-mcp", "xai-key.txt");
}

export function readGrokKey(): string | null {
  const env = process.env.XAI_API_KEY?.trim();
  if (env) return env;
  try {
    const k = fs.readFileSync(grokKeyFile(), "utf8").trim();
    return k || null;
  } catch {
    return null;
  }
}

export function registerAskGrokTools(server: McpServer): void {
  if (!readGrokKey()) return;   // 沒設金鑰：不列出，不佔工具清單

  server.registerTool("ask_grok", {
    title: "Ask Grok (xAI)",
    description:
      "把問題或子任務交給 xAI 的 Grok，回傳 Grok 的回答（第二意見、查核、改寫、分工）。" +
      "只傳你寫進 prompt／context 的文字，Grok 不會直接操作 Revit。內容會送到 xAI，機密資料先問使用者。",
    inputSchema: z.object({
      prompt: z.string().min(1).max(20_000).describe("要 Grok 做的事或問題"),
      context: z.string().max(60_000).optional().describe("附給 Grok 的背景資料（例如元件清單、檢討結果）"),
      model: z.string().max(60).optional().describe(`模型 ID，預設 ${DEFAULT_MODEL}`),
    }).strict(),
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: true },
  }, async ({ prompt, context, model }: any) => {
    const key = readGrokKey();
    if (!key)
      return { isError: true, content: [{ type: "text" as const, text: `找不到 xAI 金鑰（XAI_API_KEY 或 ${grokKeyFile()}）。` }] };
    const base = (process.env.XAI_BASE_URL ?? "https://api.x.ai/v1").replace(/\/+$/, "");
    const useModel = model || process.env.GROK_MODEL || DEFAULT_MODEL;
    const messages = [
      { role: "system", content: "你在協助另一個 AI 助理處理 Autodesk Revit 建築模型的工作。回答精簡、具體，用繁體中文。" },
      { role: "user", content: context ? `${prompt}\n\n--- 背景資料 ---\n${context}` : prompt },
    ];
    try {
      const r = await axios.post(`${base}/chat/completions`, { model: useModel, messages }, {
        timeout: TIMEOUT_MS,
        headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      });
      const text: string = r.data?.choices?.[0]?.message?.content ?? "";
      if (!text) return { isError: true, content: [{ type: "text" as const, text: `Grok 沒有回傳內容：${JSON.stringify(r.data).slice(0, 500)}` }] };
      return { content: [{ type: "text" as const, text: `【Grok（${useModel}）的回答】\n${text}` }] };
    } catch (err) {
      let msg = err instanceof Error ? err.message : String(err);
      if (err instanceof AxiosError && err.response)
        msg = `xAI API 錯誤 ${err.response.status}：${JSON.stringify(err.response.data).slice(0, 500)}`;
      else if (err instanceof AxiosError && err.code === "ECONNABORTED")
        msg = `等 Grok 回應超過 ${Math.round(TIMEOUT_MS / 1000)} 秒。`;
      return { isError: true, content: [{ type: "text" as const, text: msg }] };
    }
  });
}
