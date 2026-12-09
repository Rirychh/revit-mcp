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
    server.registerTool("revit_view_color_scheme", {
        title: "Set a view / view template colour scheme",
        description: `色彩計畫（等同性質 →「色彩計畫」→ 品類 → 計畫）：設在視圖或視圖樣板上。
Args:
  - templateNames / viewNames / viewIds: 目標（樣板會影響所有套用它的視圖，預檢會列出 usedBy）
  - scheme: 色彩計畫名稱或 id；省略或 "" = 設為無
  - category: Rooms（預設）| Areas | MEPSpaces
  - list: true 只列出該品類可用的色彩計畫
  - apply: ${applyDesc}
相近：視圖樣板套用用 revit_apply_view_template；依參數上色（元件覆寫）用 revit_color_by_parameter。`,
        inputSchema: z.object({
            templateNames: z.array(z.string()).optional(),
            viewNames: z.array(z.string()).optional(),
            viewIds: z.array(z.number().int()).optional(),
            scheme: z.string().optional(),
            category: z.string().optional(),
            list: z.boolean().optional(),
            apply: z.boolean().default(false).describe(applyDesc),
        }).strict(), annotations: W,
    }, async (a) => { try {
        return ok(await revitRequest("post", "/views/color-scheme", undefined, a));
    }
    catch (e) {
        return err(e);
    } });
    server.registerTool("revit_color_scheme_entries", {
        title: "Read / edit colour scheme entries",
        description: `色彩計畫的項目（「編輯色彩計畫」裡每一列的值與顏色）：讀取，或依值／關鍵字批次改顏色。
Args:
  - scheme: 色彩計畫名稱或 id（例：空間名稱分區圖）
  - category: Rooms（預設）| Areas | MEPSpaces
  - set: [{value, color:"#RRGGBB", visible?}] 依值完全相符指定（優先）
  - rules: [{keywords:[...], color:"#RRGGBB", label?}] 值包含任一關鍵字即套用，由上而下先對到先用
  - onlyInUse: true 只處理模型中有用到的項目
  - apply: ${applyDesc}
set、rules 都省略＝只列出項目（值、顏色、是否顯示、是否使用中）。對不到的項目維持原色並列在 unmatched。
相近：把色彩計畫設到視圖用 revit_view_color_scheme；依參數上色（元件覆寫）用 revit_color_by_parameter。`,
        inputSchema: z.object({
            scheme: z.string(),
            category: z.string().optional(),
            set: z.array(z.object({ value: z.string(), color: z.string(), visible: z.boolean().optional() })).optional(),
            rules: z.array(z.object({ keywords: z.array(z.string()).min(1), color: z.string(), label: z.string().optional() })).optional(),
            onlyInUse: z.boolean().optional(),
            apply: z.boolean().default(false).describe(applyDesc),
        }).strict(), annotations: W,
    }, async (a) => { try {
        return ok(await revitRequest("post", "/color-schemes/entries", undefined, a));
    }
    catch (e) {
        return err(e);
    } });
    server.registerTool("revit_show_grids_3d", {
        title: "Show grids in 3D views",
        description: `設定 3D 視圖的「顯示柱線」（Show Grids，Revit 2022+）：柱線畫在哪些樓層平面上。
只有與該樓層平面相交的柱線會顯示。此設定不屬於視圖樣板，要逐一視圖設定。透視圖不顯示柱線標頭。
Args:
  - viewIds: 目標 3D 視圖 id
  - levels: 樓層名稱（或 id 字串），例如 ["1FL"]；mode=clear 時可省略
  - mode: set＝取代為指定樓層（預設）／add＝加入／remove＝移除／clear＝全部關閉
  - apply: ${applyDesc}`,
        inputSchema: z.object({
            viewIds: z.array(z.number().int()).min(1),
            levels: z.array(z.string()).optional(),
            mode: z.enum(["set", "add", "remove", "clear"]).default("set"),
            apply: z.boolean().default(false),
        }).strict(), annotations: W,
    }, async (a) => { try {
        return ok(await revitRequest("post", "/views/grids3d", undefined, a));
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
    // ── revit_update_view_properties ─────────────────────────────────────────
    server.registerTool("revit_update_view_properties", {
        title: "Update a view's scale / name",
        description: `修改視圖的比例與名稱。對任何視圖都有效（路由字面在 /drafting 下只是歷史因素）。
⚠ 這支沒有 apply／dryRun 預覽開關：每次呼叫都直接開 Transaction 寫入模型。請先確認 viewId 與新值再呼叫。
scale 與 name 兩個都省略時不會有任何變更（白跑一次交易）。
Args:
  - viewId: 視圖 ElementId
  - scale: 新比例分母（1:n）；省略＝不改
  - name: 新視圖名稱；省略或空白＝不改`,
        inputSchema: z.object({
            viewId: z.number().int().describe("視圖 ElementId"),
            scale: z.number().int().positive().optional().describe("新比例分母（1:n）；省略＝不改"),
            name: z.string().optional().describe("新視圖名稱；省略或空白＝不改"),
        }).strict(), annotations: W,
    }, async (a) => { try {
        return ok(await revitRequest("post", "/drafting/view/update", undefined, a));
    }
    catch (e) {
        return err(e);
    } });
}
//# sourceMappingURL=viewSettings.js.map