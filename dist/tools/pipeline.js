// Revit MCP — © 2026 Rita (Rirychh)
// https://github.com/Rirychh/revit-mcp
// SPDX-License-Identifier: MIT
import { z } from "zod";
import { revitRequest } from "../services/revitClient.js";
/**
 * revit_run_pipeline：多支工具串成一次操作（add-in：Handlers/PipelineHandler.cs）。
 * 整組包在一個 TransactionGroup：全部成功才保留，Revit 復原清單只多一筆；任一步失敗整組回滾。
 * 前一步的回傳資料留在 Revit 端，後面的步驟用 "{{stepN.路徑}}" 引用，不經 AI 轉抄 id。
 */
const LONG = 600_000;
const txt = (o) => ({ content: [{ type: "text", text: JSON.stringify(o, null, 2) }] });
const err = (e) => ({ content: [{ type: "text", text: `Error: ${e instanceof Error ? e.message : e}` }] });
export function registerPipelineTools(server) {
    server.registerTool("revit_run_pipeline", {
        title: "Run Tool Pipeline (one undo step)",
        description: `Run several revit_* tools in order as ONE operation inside a Revit TransactionGroup.
- apply=false (default): every step really runs so later steps can use earlier results, then the whole group is rolled back. The report equals a real run; the model is unchanged.
- apply=true: kept only if every step succeeds. It appears as one entry in Revit's undo list (one Ctrl+Z undoes all). Any failure rolls back everything.
- Do not set apply/dryRun inside step args; the pipeline sets them.
- Reference an earlier step's returned data with a string value that is exactly "{{stepN}}" or "{{stepN.<JSONPath>}}", e.g. "{{step1.ids}}", "{{step2.created[0].id}}". The value is replaced inside Revit, ids are not copied through the conversation.
- args use the same parameter names as the tool itself.
- Not allowed inside a pipeline: open/close/save/activate documents, sync with central, new project, family build/edit/rename, file exports. Call those separately.
Use it when a task needs several dependent modifying calls (create then tag, create then set parameters, copy then move).`,
        inputSchema: z.object({
            steps: z.array(z.object({
                tool: z.string().regex(/^revit_[a-z0-9_]+$/).describe("Tool name, e.g. revit_create_walls"),
                args: z.record(z.unknown()).optional().describe("That tool's arguments"),
            }).strict()).min(1).max(50).describe("Steps, run in order"),
            apply: z.boolean().default(false).describe("false = preview then roll back; true = keep if all steps succeed"),
            label: z.string().max(80).optional().describe("Name shown in Revit's undo list"),
        }).strict(),
        annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
    }, async (a) => {
        try {
            return txt(await revitRequest("post", "/pipeline", undefined, a, LONG));
        }
        catch (e) {
            return err(e);
        }
    });
}
//# sourceMappingURL=pipeline.js.map