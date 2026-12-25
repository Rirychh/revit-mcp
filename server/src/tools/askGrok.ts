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
 * ask_grok／ask_gemini：讓接這個 MCP 的 AI（通常是 Claude）把一段問題或子任務交給其他模型，拿回答案。
 * 兩家都走 OpenAI 相容的 Chat Completions。只傳文字，對方不會直接操作 Revit。
 *
 * Grok：金鑰 XAI_API_KEY 或 %LOCALAPPDATA%\revit-mcp\xai-key.txt；模型 GROK_MODEL（預設 grok-4.5）；端點 XAI_BASE_URL。
 * Gemini：金鑰 GEMINI_API_KEY 或 %LOCALAPPDATA%\revit-mcp\gemini-key.txt；模型 GEMINI_MODEL（預設 gemini-2.5-pro）；
 *         端點 GEMINI_BASE_URL（預設 https://generativelanguage.googleapis.com/v1beta/openai）。
 * 沒有金鑰的那一家就不註冊，不佔工具清單。
 */
const TIMEOUT_MS = Number(process.env.GROK_TIMEOUT_MS ?? process.env.ASK_TIMEOUT_MS ?? 120_000);

interface Provider {
  tool: string;
  label: string;      // 顯示名稱
  vendor: string;     // 資料送往哪家
  keyEnv: string;
  keyFileName: string;
  modelEnv: string;
  defaultModel: string;
  baseEnv: string;
  defaultBase: string;
}

const PROVIDERS: Provider[] = [
  { tool: "ask_grok", label: "Grok", vendor: "xAI", keyEnv: "XAI_API_KEY", keyFileName: "xai-key.txt",
    modelEnv: "GROK_MODEL", defaultModel: "grok-4.5", baseEnv: "XAI_BASE_URL", defaultBase: "https://api.x.ai/v1" },
  { tool: "ask_gemini", label: "Gemini", vendor: "Google", keyEnv: "GEMINI_API_KEY", keyFileName: "gemini-key.txt",
    modelEnv: "GEMINI_MODEL", defaultModel: "gemini-2.5-pro", baseEnv: "GEMINI_BASE_URL",
    defaultBase: "https://generativelanguage.googleapis.com/v1beta/openai" },
];

function keyFile(p: Provider): string {
  const base = process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
  return path.join(base, "revit-mcp", p.keyFileName);
}

function readKey(p: Provider): string | null {
  const env = process.env[p.keyEnv]?.trim();
  if (env) return env;
  try {
    const k = fs.readFileSync(keyFile(p), "utf8").trim();
    return k || null;
  } catch {
    return null;
  }
}

export function registerAskGrokTools(server: McpServer): void {
  for (const p of PROVIDERS) if (readKey(p)) registerAsk(server, p);
}

function registerAsk(server: McpServer, p: Provider): void {
  const DEFAULT_MODEL = p.defaultModel;
  server.registerTool(p.tool, {
    title: `Ask ${p.label} (${p.vendor})`,
    description:
      `把問題或子任務交給 ${p.vendor} 的 ${p.label}，回傳它的回答（第二意見、查核、改寫、分工）。` +
      `只傳你寫進 prompt／context 的文字，${p.label} 不會直接操作 Revit。內容會送到 ${p.vendor}，機密資料先問使用者。`,
    inputSchema: z.object({
      prompt: z.string().min(1).max(20_000).describe("要它做的事或問題"),
      context: z.string().max(60_000).optional().describe("附上的背景資料（例如元件清單、檢討結果）"),
      model: z.string().max(60).optional().describe(`模型 ID，預設 ${DEFAULT_MODEL}`),
    }).strict(),
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: true },
  }, async ({ prompt, context, model }: any) => {
    const key = readKey(p);
    if (!key)
      return { isError: true, content: [{ type: "text" as const, text: `找不到 ${p.vendor} 金鑰（${p.keyEnv} 或 ${keyFile(p)}）。` }] };
    const base = (process.env[p.baseEnv] ?? p.defaultBase).replace(/\/+$/, "");
    const useModel = model || process.env[p.modelEnv] || DEFAULT_MODEL;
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
      if (!text) return { isError: true, content: [{ type: "text" as const, text: `${p.label} 沒有回傳內容：${JSON.stringify(r.data).slice(0, 500)}` }] };
      return { content: [{ type: "text" as const, text: `【${p.label}（${useModel}）的回答】\n${text}` }] };
    } catch (err) {
      let msg = err instanceof Error ? err.message : String(err);
      if (err instanceof AxiosError && err.response)
        msg = `${p.vendor} API 錯誤 ${err.response.status}：${JSON.stringify(err.response.data).slice(0, 500)}`;
      else if (err instanceof AxiosError && err.code === "ECONNABORTED")
        msg = `等 ${p.label} 回應超過 ${Math.round(TIMEOUT_MS / 1000)} 秒。`;
      return { isError: true, content: [{ type: "text" as const, text: msg }] };
    }
  });
}
