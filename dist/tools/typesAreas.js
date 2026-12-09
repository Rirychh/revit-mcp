import { z } from "zod";
import { revitRequest } from "../services/revitClient.js";
const ok = (d) => ({ content: [{ type: "text", text: "```json\n" + JSON.stringify(d, null, 2) + "\n```" }], structuredContent: d });
const err = (e) => ({ content: [{ type: "text", text: `Error: ${e instanceof Error ? e.message : e}` }] });
const R = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
const W = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false };
const D = { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false };
const LONG = 5 * 60 * 1000;
/** GET：陣列參數轉成逗號分隔字串放進 query。 */
const q = (a, join = []) => Object.fromEntries(Object.entries(a).filter(([, v]) => v !== undefined).map(([k, v]) => [k, join.includes(k) && Array.isArray(v) ? v.join(",") : v]));
export function registerTypesAreasTools(server) {
    server.registerTool("revit_area_plans", {
        title: "Area plans",
        description: "面積平面（法規面積計算用）：\n- action list：面積配置、各面積平面與其中的面積（m²）。\n- action createPlan：scheme（面積配置名稱，省略用第一個）、levels（樓層名稱清單）。建好的平面是空的。\n- action boundaries：viewId（面積平面）＋ loopsMm（封閉迴圈 [[[x,y],...]]，mm）或 roomIds（沿房間完成面邊界）。\n- action areas：viewId ＋ items [{ pointMm:[x,y], name?, number? }]，點要落在邊界圍起來的範圍內；回傳面積（enclosed=false 表示沒有封閉）。\napply=false（預設）只預檢；任何錯誤整批回滾。",
        inputSchema: z.object({
            "action": z.enum(["list", "createPlan", "boundaries", "areas"]).describe("動作").default("list"),
            "scheme": z.string().describe("面積配置名稱").optional(),
            "levels": z.array(z.string()).describe("樓層名稱（createPlan）").optional(),
            "viewId": z.number().int().describe("面積平面 id").optional(),
            "loopsMm": z.array(z.array(z.array(z.number()).min(2).max(2).describe("[x, y]（mm）")).describe("迴圈點")).describe("封閉迴圈（boundaries）").optional(),
            "roomIds": z.array(z.number().int()).describe("沿這些房間的邊界畫（boundaries）").optional(),
            "items": z.array(z.object({ "pointMm": z.array(z.number()).min(2).max(2).describe("[x, y]（mm）"), "name": z.string().describe("面積名稱").optional(), "number": z.string().describe("面積編號").optional() }).strict()).describe("要放的面積（areas）").optional(),
            "apply": z.boolean().describe("false＝預檢（不改模型），true＝執行").default(false),
        }).strict(), annotations: W,
    }, async (a) => { try {
        return ok(await revitRequest("post", "/areas", undefined, a, LONG));
    }
    catch (e) {
        return err(e);
    } });
    server.registerTool("revit_curtain_wall", {
        title: "Curtain wall",
        description: "帷幕牆編輯。建帷幕牆本體用 revit_create_walls（牆類型選帷幕牆類型）。\n- action info（wallId）：格線位置（mm，typeDriven＝類型自動配置產生）、嵌板依類型分組與 id、豎框統計、可用豎框與嵌板類型。\n- action grid（wallId）：verticalMm（離牆起點距離）、horizontalMm（離牆底高度）明列位置；或 verticalSpacingMm／horizontalSpacingMm 等距、verticalDivisions／horizontalDivisions 等分；與既有格線重疊（±1 mm）的位置自動跳過。\n- action removeGrid（wallId）：gridLineIds，格線上的豎框一起刪。\n- action mullions（wallId）：mullionType，gridLineIds（省略＝全部格線）；邊框豎框跟著牆類型設定。\n- action panels（wallId）：panelType，panelIds（省略＝全部嵌板），例如換成玻璃門或實心嵌板。\n- action type（typeName＝帷幕牆類型，不用 wallId）：vertical／horizontal { layout none｜fixedDistance｜fixedNumber｜maximumSpacing｜minimumSpacing, spacingMm, interiorMullion, border1Mullion, border2Mullion（給 none＝不要） }、panelType、autoEmbed；不給設定＝讀目前值。會影響所有同類型的牆，只改部分請先 revit_duplicate_type。\n- action system（不用 wallId）：hostId（量體／一般模型／內建模型）、systemType、faces vertical｜top｜all｜every（預設 vertical，all 不含底面，every 不篩方向）、perFace（每面各一個系統，被切斷的面分開）、outwardOnly（只取朝外的面），在面上建帷幕系統。\napply=false（預設）只預檢；任何錯誤整批回滾。",
        inputSchema: z.object({
            "action": z.enum(["info", "grid", "removeGrid", "mullions", "panels", "type", "system"]).describe("動作").default("info"),
            "wallId": z.number().int().describe("帷幕牆 id（type、system 不用）").optional(),
            "verticalMm": z.array(z.number()).describe("垂直格線：離牆起點距離 mm").optional(),
            "horizontalMm": z.array(z.number()).describe("水平格線：離牆底高度 mm").optional(),
            "verticalSpacingMm": z.number().positive().describe("垂直格線等距 mm（從牆起點起算）").optional(),
            "horizontalSpacingMm": z.number().positive().describe("水平格線等距 mm（從牆底起算）").optional(),
            "verticalDivisions": z.number().int().min(2).describe("垂直方向等分成幾格").optional(),
            "horizontalDivisions": z.number().int().min(2).describe("水平方向等分成幾格").optional(),
            "mullionType": z.string().describe("豎框類型").optional(),
            "gridLineIds": z.array(z.number().int()).describe("格線 id").optional(),
            "panelType": z.string().describe("嵌板類型（panels；type 時為預設嵌板）").optional(),
            "panelIds": z.array(z.number().int()).describe("嵌板 id").optional(),
            "typeName": z.string().describe("帷幕牆類型（type）").optional(),
            "vertical": z.object({
                "layout": z.enum(["none", "fixedDistance", "fixedNumber", "maximumSpacing", "minimumSpacing"]).optional(),
                "spacingMm": z.number().positive().optional(),
                "interiorMullion": z.string().optional(), "border1Mullion": z.string().optional(), "border2Mullion": z.string().optional(),
            }).strict().describe("類型的垂直格線配置（type）").optional(),
            "horizontal": z.object({
                "layout": z.enum(["none", "fixedDistance", "fixedNumber", "maximumSpacing", "minimumSpacing"]).optional(),
                "spacingMm": z.number().positive().optional(),
                "interiorMullion": z.string().optional(), "border1Mullion": z.string().optional(), "border2Mullion": z.string().optional(),
            }).strict().describe("類型的水平格線配置（type）").optional(),
            "autoEmbed": z.boolean().describe("自動嵌入（type）").optional(),
            "hostId": z.number().int().describe("帷幕系統的宿主元件 id（system）").optional(),
            "systemType": z.string().describe("帷幕系統類型（system，省略＝第一個）").optional(),
            "faces": z.enum(["vertical", "top", "all", "every"]).describe("取哪些面（system）；every＝不篩方向").default("vertical"),
            "perFace": z.boolean().describe("每個面各建一個帷幕系統（system）；失敗的面跳過並列在 failedFaces").default(false),
            "outwardOnly": z.boolean().describe("只取法線朝外（背離宿主中心）的面（system），用在有厚度的殼排除內側面").default(false),
            "apply": z.boolean().describe("false＝預檢（不改模型），true＝執行").default(false),
        }).strict(), annotations: W,
    }, async (a) => { try {
        return ok(await revitRequest("post", "/curtain", undefined, a, LONG));
    }
    catch (e) {
        return err(e);
    } });
    server.registerTool("revit_attach_walls", {
        title: "Attach walls",
        description: "牆附著（修改牆 → 附著頂部／底部）：wallIds、targetId（屋頂、樓板、天花或參考平面）、location top／base，detach=true 取消附著。需要 Revit 2025 以上。apply=false（預設）只預檢並列出不能附著的牆；任何錯誤整批回滾。",
        inputSchema: z.object({
            "wallIds": z.array(z.number().int()).min(1).describe("牆 id"),
            "targetId": z.number().int().describe("附著目標 id"),
            "location": z.enum(["top", "base"]).describe("附著牆頂或牆底").default("top"),
            "detach": z.boolean().describe("取消附著").default(false),
            "apply": z.boolean().describe("false＝預檢（不改模型），true＝執行").default(false),
        }).strict(), annotations: W,
    }, async (a) => { try {
        return ok(await revitRequest("post", "/walls/attach", undefined, a, LONG));
    }
    catch (e) {
        return err(e);
    } });
    server.registerTool("revit_wall_geometry", {
        title: "wall geometry",
        description: "讀牆定位線幾何（模型內部座標 mm，唯讀）：wallIds 或 viewId（該視圖可見的牆）。\n回傳每道牆的 geometry：line（start、end、lengthMm、directionDeg）或 arc（start、end、mid、center、radiusMm），以及 widthMm、curtain、pinned、groupId。\n相近：算兩道牆之間的距離用 revit_wall_gap；改定位線用 revit_wall_curve。",
        inputSchema: z.object({
            "wallIds": z.array(z.number().int()).describe("牆 id").optional(),
            "viewId": z.number().int().describe("列出這個視圖可見的牆").optional(),
        }).strict(), annotations: R,
    }, async (a) => { try {
        return ok(await revitRequest("post", "/walls/geometry", undefined, a, LONG));
    }
    catch (e) {
        return err(e);
    } });
    server.registerTool("revit_wall_gap", {
        title: "wall gap",
        description: "沿方向量距離（唯讀）：fromIds 每道牆的定位線取樣 samples 點，沿 direction 射線打到 toId 牆的定位線，回傳每道牆的 minGapMm 與整體最小值 minGapMm／atWallId／at。\n距離是定位線對定位線；要面對面貼齊，再扣掉兩道牆各自定位線到外表面的距離（一般為半個牆厚，widthMm 有附）。目標定位線只支援直線或弧。\n相近：讀幾何用 revit_wall_geometry；整批移動用 revit_move_elements。",
        inputSchema: z.object({
            "fromIds": z.array(z.number().int()).min(1).describe("要移動的牆 id"),
            "toId": z.number().int().describe("目標牆 id（可為帷幕牆、群組內的牆）"),
            "direction": z.array(z.number()).length(2).describe("方向 [dx, dy]，例如 [1,0] 為 +X"),
            "samples": z.number().int().min(2).max(200).describe("每道牆取樣點數").default(21),
        }).strict(), annotations: R,
    }, async (a) => { try {
        return ok(await revitRequest("post", "/walls/gap", undefined, a, LONG));
    }
    catch (e) {
        return err(e);
    } });
    server.registerTool("revit_wall_curve", {
        title: "wall curve",
        description: "改牆定位線：items [{ wallId, start:[x,y], end:[x,y], mid?:[x,y] }]（模型內部座標 mm，可先用 revit_wall_geometry 讀）。給 mid＝三點弧，不給＝直線；高度沿用原定位線。\n已釘選的先用 revit_pin_elements 解除；群組內的牆不處理（不解除群組）。改定位線會影響接合、房間邊界與牆上的門窗。\napply=false（預設）回傳每道牆的改前改後；確認後 apply=true，單一交易，任何錯誤整批回滾。",
        inputSchema: z.object({
            "items": z.array(z.object({
                "wallId": z.number().int(),
                "start": z.array(z.number()).length(2).describe("起點 [x,y] mm"),
                "end": z.array(z.number()).length(2).describe("終點 [x,y] mm"),
                "mid": z.array(z.number()).length(2).describe("弧上中間點 [x,y] mm（給了就是弧）").optional(),
            }).strict()).min(1).describe("要改的牆"),
            "apply": z.boolean().describe("false＝預檢（不改模型），true＝執行").default(false),
        }).strict(), annotations: W,
    }, async (a) => { try {
        return ok(await revitRequest("post", "/walls/curve", undefined, a, LONG));
    }
    catch (e) {
        return err(e);
    } });
    server.registerTool("revit_set_type_layers", {
        title: "Set type layers",
        description: "構造層（編輯類型 → 結構）：typeName（族群: 類型 或類型名）、category（walls／floors／roofs／ceilings，名稱重複時用來縮小範圍）。\n不給 layers＝回傳目前構造層。layers 依序由外到內（牆）或由上到下（樓板／屋頂）：[{ function: structure／substrate／insulation／finish1／finish2／membrane, material（材料名稱）, thicknessMm, core? }]；\ncore 省略時 structure 層視為核心，核心層要連續。會改到這個類型的所有元件，只想改部分請先 revit_duplicate_type。apply=false（預設）只預檢；任何錯誤整批回滾。",
        inputSchema: z.object({
            "typeName": z.string().describe("類型"),
            "category": z.enum(["walls", "floors", "roofs", "ceilings"]).describe("品類").optional(),
            "layers": z.array(z.object({ "function": z.enum(["structure", "substrate", "insulation", "finish1", "finish2", "membrane"]).describe("層功能").default("structure"), "material": z.string().describe("材料名稱").optional(), "thicknessMm": z.number().describe("厚度 mm"), "core": z.boolean().describe("核心層").optional() }).strict()).describe("構造層（由外到內）").optional(),
            "apply": z.boolean().describe("false＝預檢（不改模型），true＝執行").default(false),
        }).strict(), annotations: W,
    }, async (a) => { try {
        return ok(await revitRequest("post", "/types/layers", undefined, a, LONG));
    }
    catch (e) {
        return err(e);
    } });
    server.registerTool("revit_materials", {
        title: "Materials",
        description: "材料：\n- action list：filter（名稱關鍵字）。\n- action create：name、basedOn（複製這個材料）、colorRgb [r,g,b]（著色顏色）、transparency 0–100、materialClass。彩現外觀用 revit_set_material_appearance。\n- action assign：material、elementIds 或 typeNames（「族群: 類型」）、parameter（有多個材料參數時指定）。牆、樓板等系統族的材料在構造層，請用 revit_set_type_layers。\napply=false（預設）只預檢；任何錯誤整批回滾。",
        inputSchema: z.object({
            "action": z.enum(["list", "create", "assign"]).describe("動作").default("list"),
            "filter": z.string().describe("名稱關鍵字").optional(),
            "name": z.string().describe("新材料名稱").optional(),
            "basedOn": z.string().describe("複製自").optional(),
            "colorRgb": z.array(z.number().int()).min(3).max(3).describe("[r,g,b]").optional(),
            "transparency": z.number().int().describe("透明度 0–100").optional(),
            "materialClass": z.string().describe("材料類別").optional(),
            "material": z.string().describe("要指定的材料").optional(),
            "elementIds": z.array(z.number().int()).describe("元件 id").optional(),
            "typeNames": z.array(z.string()).describe("類型（族群: 類型）").optional(),
            "parameter": z.string().describe("材料參數名稱").optional(),
            "apply": z.boolean().describe("false＝預檢（不改模型），true＝執行").default(false),
        }).strict(), annotations: W,
    }, async (a) => { try {
        return ok(await revitRequest("post", "/materials", undefined, a, LONG));
    }
    catch (e) {
        return err(e);
    } });
    server.registerTool("revit_groups", {
        title: "Groups",
        description: "群組：action list 列出群組類型與實例數；create 把 elementIds 建成群組（name 命名群組類型；已在群組內的元件不行）；place 把 groupType 放到 pointsMm（群組原點，mm）。解除群組用 revit_ungroup_groups。apply=false（預設）只預檢；任何錯誤整批回滾。",
        inputSchema: z.object({
            "action": z.enum(["list", "create", "place"]).describe("動作").default("list"),
            "elementIds": z.array(z.number().int()).describe("元件 id（create）").optional(),
            "name": z.string().describe("群組類型名稱（create）").optional(),
            "groupType": z.string().describe("群組類型（place）").optional(),
            "pointsMm": z.array(z.array(z.number()).describe("[x,y] 或 [x,y,z]")).describe("放置點 mm（place）").optional(),
            "apply": z.boolean().describe("false＝預檢（不改模型），true＝執行").default(false),
        }).strict(), annotations: W,
    }, async (a) => { try {
        return ok(await revitRequest("post", "/groups", undefined, a, LONG));
    }
    catch (e) {
        return err(e);
    } });
    server.registerTool("revit_schedule_settings", {
        title: "Schedule settings",
        description: "明細表設定（scheduleId）：不給其他參數＝回傳目前欄位、排序、篩選與可用的篩選運算子。\nsort [{ field, descending?, header?, footer?, blankLine? }] 取代原本的排序／群組；filters [{ field, op（Equal、NotEqual、GreaterThan、LessThan、Contains、BeginsWith、HasValue…）, value? }] 取代原本的篩選，最多 8 個，長度 mm、面積 m²；\nitemize 逐項列出、grandTotal 總計、hide／show 隱藏或顯示欄位、includeLinks 包含連結中的元素（房間、樓板等品類；範圍不支援）、totals 要「計算總計」的欄位。\naddFields 新增欄位：[\"名稱\"] 或 [{ name, heading?（欄標題）, index?（插入位置，0 起算；省略＝加在最後） }]，name 用參數名稱（不給設定時回傳的 availableFields 列出可加的欄位；專案參數要先建立並綁到該品類，見 revit_add_project_parameter）；removeFields 移除欄位。field 用欄位名稱或欄標題。apply=false（預設）只預檢；任何錯誤整批回滾。",
        inputSchema: z.object({
            "scheduleId": z.number().int().describe("明細表 id"),
            "sort": z.array(z.object({ "field": z.string().describe("欄位"), "descending": z.boolean().describe("遞減").optional(), "header": z.boolean().describe("群組頁首").optional(), "footer": z.boolean().describe("群組頁尾").optional(), "blankLine": z.boolean().describe("空白行").optional() }).strict()).describe("排序／群組").optional(),
            "filters": z.array(z.object({ "field": z.string().describe("欄位"), "op": z.string().describe("運算子"), "value": z.union([z.string(), z.number()]).describe("值").optional() }).strict()).describe("篩選").optional(),
            "itemize": z.boolean().describe("逐項列出每個實例").optional(),
            "grandTotal": z.boolean().describe("顯示總計").optional(),
            "hide": z.array(z.string()).describe("要隱藏的欄位").optional(),
            "show": z.array(z.string()).describe("要顯示的欄位").optional(),
            "includeLinks": z.boolean().describe("包含連結中的元素").optional(),
            "totals": z.array(z.string()).describe("要計算總計的欄位（例如面積）").optional(),
            "addFields": z.array(z.union([z.string(), z.object({ "name": z.string().describe("參數名稱"), "heading": z.string().describe("欄標題").optional(), "index": z.number().int().min(0).describe("插入位置，0 起算").optional() }).strict()])).describe("要新增的欄位").optional(),
            "removeFields": z.array(z.string()).describe("要移除的欄位").optional(),
            "apply": z.boolean().describe("false＝預檢（不改模型），true＝執行").default(false),
        }).strict(), annotations: W,
    }, async (a) => { try {
        return ok(await revitRequest("post", "/schedules/settings", undefined, a, LONG));
    }
    catch (e) {
        return err(e);
    } });
    server.registerTool("revit_family_type_params", {
        title: "Family type params",
        description: "族類型參數：family（族名稱）、type（省略＝全部類型）。\n不給 set／formulas＝列出各類型的參數值（長度 mm、角度度、面積 m²）。set {參數: 值} 直接改專案中的類型參數（受公式驅動的參數是唯讀）。\nformulas {參數: 公式}（空字串＝清除公式）會開啟族檔設定公式後重新載入，專案中其他參數值保留；公式語法同 Revit（例如 \"寬度 / 2\"）。apply=false（預設）只預檢；任何錯誤不會留下變更。",
        inputSchema: z.object({
            "family": z.string().describe("族名稱"),
            "type": z.string().describe("類型名稱").optional(),
            "set": z.record(z.string(), z.union([z.string(), z.number(), z.number().int(), z.boolean()])).describe("{參數: 值}").optional(),
            "formulas": z.record(z.string(), z.string()).describe("{參數: 公式}").optional(),
            "apply": z.boolean().describe("false＝預檢（不改模型），true＝執行").default(false),
        }).strict(), annotations: W,
    }, async (a) => { try {
        return ok(await revitRequest("post", "/families/type-params", undefined, a, LONG));
    }
    catch (e) {
        return err(e);
    } });
}
//# sourceMappingURL=typesAreas.js.map