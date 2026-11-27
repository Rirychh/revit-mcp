// Revit MCP — © 2026 Rita (Rirychh)
// https://github.com/Rirychh/revit-mcp
// SPDX-License-Identifier: MIT
import { z } from "zod";
import { revitRequest } from "../services/revitClient.js";
export function registerFamilyEditTools(server) {
    // ── revit_edit_family ────────────────────────────────────────────────────
    server.registerTool("revit_edit_family", {
        title: "Edit an existing family in the project",
        description: `修改作用中專案裡「既有」的可載入族群，再載回專案：刪幾何、改擠出起訖、把起訖／可見性綁到族群參數、新增族群參數。
只帶 name：只列出族內幾何（id、範圍、起訖、已綁的參數）與族群參數，不修改。
apply=false（預設）：在暫存族文件裡實際試做一遍後丟棄，專案不變；能先看到重生錯誤與刪除連帶數量。
apply=true：先把修改前的族群另存到 %LOCALAPPDATA%\\revit-mcp\\family-backups\\時間戳\\族名.rfa，再載回專案（保留專案內既有類型參數值）。專案不會自動存檔。
要還原：revit_load_families 載入備份檔並 overwrite:true。
執行順序：addParams → delete → setExtents → bind；任何一項有問題整批不做。
幾何 id 來自 revit_inspect_family 或本工具的列表（族文件內的 id，不是專案元件 id）。
Args:
  - name (string): 作用中專案裡的族名（完全相符）
  - addParams: 新增族群參數；已存在同名參數時只更新 value／formula
  - delete (number[]): 要刪的族內元件 id（幾何形體、巢狀族群、線、標註）
  - setExtents: 改擠出／混成的起訖（mm，相對草圖平面）；已綁參數的那一端要改參數值
  - bind: 把幾何的 start／end／visible 綁到族群參數；param 給 null 解除
  - backup (boolean): apply 前先另存修改前的族群（預設 true）
  - apply (boolean): false＝試做後丟棄，true＝載回專案`,
        inputSchema: z.object({
            name: z.string().min(1).describe("作用中專案裡的族名（完全相符）"),
            addParams: z.array(z.object({
                name: z.string().min(1),
                kind: z.enum(["yesno", "length", "integer", "number", "text"]).default("length"),
                instance: z.boolean().default(false),
                value: z.string().optional().describe("寫進族群內每個類型；長度 mm，yesno 用 1/0"),
                formula: z.string().optional(),
                group: z.enum(["geometry", "materials", "constraints", "visibility", "general", "graphics", "identity"]).default("geometry"),
            })).optional(),
            delete: z.array(z.number().int()).optional().describe("要刪的族內元件 id"),
            setExtents: z.array(z.object({
                id: z.number().int(),
                start: z.number().optional(),
                end: z.number().optional(),
            })).optional(),
            bind: z.array(z.object({
                id: z.number().int(),
                prop: z.enum(["start", "end", "visible"]),
                param: z.string().nullable().optional().describe("族群參數名；null＝解除綁定"),
            })).optional(),
            backup: z.boolean().default(true),
            apply: z.boolean().default(false).describe("false＝試做後丟棄，true＝載回專案"),
        }).strict(),
        annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
    }, async (a) => {
        try {
            const r = await revitRequest("post", "/families/edit", undefined, a, 300_000);
            return { content: [{ type: "text", text: "```json\n" + JSON.stringify(r, null, 2) + "\n```" }], structuredContent: r };
        }
        catch (e) {
            return { content: [{ type: "text", text: `Error: ${e instanceof Error ? e.message : e}` }] };
        }
    });
}
//# sourceMappingURL=familyEdit.js.map