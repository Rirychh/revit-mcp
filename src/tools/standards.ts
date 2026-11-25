import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { revitRequest } from "../services/revitClient.js";

/**
 * 專案標準：線型式列出／刪除；從同一個 Revit 裡另一個開著的檔複製視圖樣板、尺寸標註型式、定點高程型式、線型式、標籤類型。
 * 對應 revit-mcp-addin-src Handlers/StandardsHandler.cs。
 */

type Any = Record<string, unknown>;
const ok  = (d: unknown) => ({ content: [{ type: "text" as const, text: "```json\n" + JSON.stringify(d, null, 2) + "\n```" }], structuredContent: d as Any });
const err = (e: unknown) => ({ content: [{ type: "text" as const, text: `Error: ${e instanceof Error ? e.message : e}` }] });
const D = { readOnlyHint: false, destructiveHint: true,  idempotentHint: false, openWorldHint: false };
const W = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false };
const LONG = 5 * 60 * 1000;

export function registerStandardsTools(server: McpServer): void {

  server.registerTool("revit_line_styles", {
    title: "Line styles",
    description: "線型式（線 品類的子品類）：\n- action list：列出 id、名稱、線粗、顏色、線條樣式、是否內建；contains 篩名稱。\n- action delete：names 指定要刪的線型式名稱；內建線型式拒絕刪除。用到該線型式的線會改回預設線型式。\napply=false（預設）只預檢；任何錯誤整批回滾。",
    inputSchema: z.object({
      "action":   z.enum(["list", "delete"]).default("list"),
      "names":    z.array(z.string()).describe("要刪除的線型式名稱（delete）").optional(),
      "contains": z.string().describe("名稱包含（list）").optional(),
      "apply":    z.boolean().describe("false＝預檢（不改模型），true＝執行").default(false),
    }).strict(), annotations: D,
  }, async (a) => { try { return ok(await revitRequest<Any>("post", "/standards/line-styles", undefined, a, LONG)); } catch (e) { return err(e); } });

  server.registerTool("revit_copy_standards", {
    title: "Copy project standards from another open model",
    description: "從同一個 Revit 裡另一個開著的檔（source，檔名關鍵字）複製專案標準到作用中檔：\nkinds 可多選：viewTemplates（視圖樣板）、dimensionTypes（尺寸標註型式）、spotTypes（定點高程型式）、lineStyles（線型式，含線條樣式）、tagTypes（註解標籤類型，可用 tagCategory 限定品類，如「門標籤」）。\nnames 指定名稱、contains 篩名稱包含；同名的一律跳過、保留目標檔原本的。\n先用 revit_activate_document 把目標檔設為作用中。apply=false（預設）只預檢，回報每類會新增與同名跳過的清單；任何錯誤整批回滾。",
    inputSchema: z.object({
      "source":      z.string().describe("來源檔名關鍵字（要開在同一個 Revit）"),
      "kinds":       z.array(z.enum(["viewTemplates", "dimensionTypes", "spotTypes", "lineStyles", "tagTypes"])).min(1),
      "names":       z.array(z.string()).describe("只複製這些名稱").optional(),
      "contains":    z.string().describe("名稱包含").optional(),
      "tagCategory": z.string().describe("tagTypes 限定品類名稱，如 門標籤").optional(),
      "apply":       z.boolean().describe("false＝預檢（不改模型），true＝執行").default(false),
    }).strict(), annotations: W,
  }, async (a) => { try { return ok(await revitRequest<Any>("post", "/standards/copy", undefined, a, LONG)); } catch (e) { return err(e); } });
}
