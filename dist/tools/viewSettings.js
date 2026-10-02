import { z } from "zod";
import { revitRequest } from "../services/revitClient.js";
const ok = (d) => ({ content: [{ type: "text", text: "```json\n" + JSON.stringify(d, null, 2) + "\n```" }], structuredContent: d });
const err = (e) => ({ content: [{ type: "text", text: `Error: ${e instanceof Error ? e.message : e}` }] });
const W = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false };
const R = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
const applyDesc = "false = 預檢（只回報將做什麼，不改模型）；確認後再用 true 執行";
export function registerViewSettingsTools(server) {
    server.registerTool("revit_list_view_templates", {
        title: "List view templates",
        description: "列出所有視圖樣板（id、名稱、視圖類型、目前套用的視圖數）。",
        inputSchema: z.object({}).strict(), annotations: R,
    }, async () => { try {
        return ok(await revitRequest("get", "/views/templates"));
    }
    catch (e) {
        return err(e);
    } });
    server.registerTool("revit_apply_view_template", {
        title: "Apply view template to views",
        description: `把視圖樣板套用到多個視圖。
Args:
  - viewIds: 目標視圖 id
  - templateName: 樣板名稱（完全相符優先，否則包含即可）；傳 "" 代表移除樣板
  - templateId: 或直接給樣板 id
  - apply: ${applyDesc}`,
        inputSchema: z.object({
            viewIds: z.array(z.number().int()).min(1),
            templateName: z.string().optional(), templateId: z.number().int().optional(),
            apply: z.boolean().default(false),
        }).strict(), annotations: W,
    }, async (a) => { try {
        return ok(await revitRequest("post", "/views/template", undefined, a));
    }
    catch (e) {
        return err(e);
    } });
    server.registerTool("revit_set_category_visibility", {
        title: "Hide / show categories in views",
        description: `在視圖中隱藏或顯示品類（可見性/圖形取代）。對連結模型中同品類的元件也有效（連結顯示設定為「依主體視圖」時）。
視圖若由樣板控制 V/G，會改在樣板上，並列出受影響的視圖。
Args:
  - viewIds: 目標視圖 id
  - categories: OST_ 名稱（如 OST_SiteProperty、OST_Mass）或品類顯示名稱（如 地界線、量體）
  - hidden: true 隱藏（預設）／false 顯示
  - apply: ${applyDesc}`,
        inputSchema: z.object({
            viewIds: z.array(z.number().int()).min(1),
            categories: z.array(z.string()).min(1),
            hidden: z.boolean().default(true),
            apply: z.boolean().default(false),
        }).strict(), annotations: W,
    }, async (a) => { try {
        return ok(await revitRequest("post", "/views/categories", undefined, a));
    }
    catch (e) {
        return err(e);
    } });
    server.registerTool("revit_delete_in_link", {
        title: "Delete elements inside a linked .rvt",
        description: `刪除「被連結的 Revit 檔」裡的元件，並把結果存回那個檔案。
執行時：在本 Revit 所有主檔卸載該連結 → 開啟連結檔 → 刪除 → 存檔 → 關閉 → 重新載入。
連結檔若是工作共用檔，或在本 Revit 開著且有未存變更，會拒絕。其他 Revit 若也連結此檔，需在那邊手動重新載入。
Args:
  - link: 連結檔名關鍵字（如 基地模）
  - categories: OST_ 名稱，如 ["OST_SiteProperty"]（地界線）
  - elementIds: 或指定連結檔內的元件 id（預檢會列出）
  - apply: ${applyDesc}`,
        inputSchema: z.object({
            link: z.string(),
            categories: z.array(z.string()).optional(),
            elementIds: z.array(z.number().int()).optional(),
            apply: z.boolean().default(false),
        }).strict(), annotations: { ...W, destructiveHint: true },
    }, async (a) => { try {
        return ok(await revitRequest("post", "/links/delete-elements", undefined, a, 10 * 60 * 1000));
    }
    catch (e) {
        return err(e);
    } });
}
//# sourceMappingURL=viewSettings.js.map