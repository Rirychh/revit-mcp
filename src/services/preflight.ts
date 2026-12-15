// Revit MCP — © 2026 Rita (Rirychh)
// https://github.com/Rirychh/revit-mcp
// SPDX-License-Identifier: MIT

import { z } from "zod";
import { revitRequest } from "./revitClient.js";

/**
 * 早期的建模工具（create_element、create_walls…）在 add-in 端本來沒有預檢開關。
 * 現在由 add-in 的 RouteGuards 統一補上：沒帶 apply=true 就回 { preflight:true, … }，
 * 不進 Handler、不開交易。這裡是 MCP 端對應的參數與回應處理。
 */
export const applyArg = z.boolean().default(false)
  .describe("false（預設）＝只預檢，回報請求內容與檢查結果，模型不變；true＝執行");

type ToolResult = { content: { type: "text"; text: string }[]; structuredContent?: Record<string, unknown> };

/** add-in 回的是預檢結果時，轉成工具回應；不是就回 null，讓原本的格式化繼續。 */
export function preflightResult(r: unknown): ToolResult | null {
  if (!r || typeof r !== "object" || (r as { preflight?: unknown }).preflight !== true) return null;
  const o = r as Record<string, unknown>;
  const checks = Array.isArray(o.checks) && o.checks.length
    ? "\n" + (o.checks as unknown[]).map((c) => `- ${String(c)}`).join("\n") : "";
  const text =
    `預檢：模型沒有變更。${checks}\n` +
    "```json\n" + JSON.stringify({ request: o.request, counts: o.counts }, null, 2) + "\n```\n" +
    "確認後加 apply=true 執行。";
  return { content: [{ type: "text", text }], structuredContent: o };
}

/**
 * 早期建模工具的請求。apply=true 直接送出；apply=false 改打 add-in 的 POST /preflight。
 *
 * 不把 apply=false 直接送到原本的路由：舊版 add-in 不認得 apply，會照樣寫入模型。
 * /preflight 是新路由，舊版 add-in 回「Unknown route」，這裡就明確報錯、不寫入。
 * rules.json 設 legacyPreview=false 時 add-in 回 preflight:false，照舊行為直接執行。
 */
export async function legacyRequest<T>(
  method: "post" | "put",
  path: string,
  body: Record<string, unknown>,
  timeoutMs?: number,
): Promise<T> {
  if (body.apply === true) return revitRequest<T>(method, path, undefined, body, timeoutMs);

  let r: { preflight?: boolean };
  try {
    r = await revitRequest<{ preflight?: boolean }>("post", "/preflight", undefined, {
      method: method.toUpperCase(), path, body: { ...body, apply: false },
    });
  } catch (e) {
    if (e instanceof Error && e.message.includes("Unknown route"))
      throw new Error(
        "這個 Revit 載入的增益集版本較舊，不支援預檢，所以沒有執行、模型沒有變更。" +
        "請更新增益集並重開 Revit；或確認內容後加 apply=true 直接執行。");
    throw e;
  }
  if (r?.preflight === false) return revitRequest<T>(method, path, undefined, body, timeoutMs);
  return r as T;
}
