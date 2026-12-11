import { z } from "zod";
import { revitRequest } from "../services/revitClient.js";
const ok = (d) => ({ content: [{ type: "text", text: "```json\n" + JSON.stringify(d, null, 2) + "\n```" }], structuredContent: d });
const err = (e) => ({ content: [{ type: "text", text: `Error: ${e instanceof Error ? e.message : e}` }] });
const W = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false };
const R = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
const applyDesc = "false = 預檢（只回報將做什麼，不改模型）；確認後再用 true 執行";
export function registerSheetTools(server) {
    server.registerTool("revit_list_sheets", {
        title: "List sheets / title blocks",
        description: "列出所有圖紙（id、圖號、圖名）、可用圖框類型，以及目前的開啟畫面 viewId。",
        inputSchema: z.object({}).strict(), annotations: R,
    }, async () => { try {
        return ok(await revitRequest("get", "/sheets"));
    }
    catch (e) {
        return err(e);
    } });
    server.registerTool("revit_sheet_layout", {
        title: "Sheet layout (title block size + viewports)",
        description: `列出圖紙的圖框尺寸與已放的視埠（視圖名、中心、寬高，皆為圖紙 mm）。
Args:
  - numberContains: 圖號或圖名包含此字串才列（空白＝全部）`,
        inputSchema: z.object({ numberContains: z.string().optional() }).strict(), annotations: R,
    }, async (a) => { try {
        return ok(await revitRequest("get", "/sheets/layout", a.numberContains ? { number: a.numberContains } : undefined));
    }
    catch (e) {
        return err(e);
    } });
    server.registerTool("revit_place_views", {
        title: "Place views on an existing sheet",
        description: `把視圖放進「既有」圖紙（新增視埠）。一次一張圖紙，可放多個視圖。
已在其他圖紙上的視圖（圖例除外）會略過並列在 warnings。
Args:
  - sheetNumber: 目標圖號
  - items: [{viewId 或 viewName, x, y}] 視埠中心，圖紙 mm（原點在圖框左下）
  - apply: ${applyDesc}`,
        inputSchema: z.object({
            sheetNumber: z.string(),
            items: z.array(z.object({
                viewId: z.number().int().optional(), viewName: z.string().optional(),
                x: z.number(), y: z.number(),
            })).min(1),
            apply: z.boolean().default(false),
        }).strict(), annotations: W,
    }, async (a) => {
        try {
            const body = {
                sheetNumber: a.sheetNumber,
                items: a.items.map(i => ({ viewId: i.viewId ?? 0, viewName: i.viewName, xMm: i.x, yMm: i.y })),
                dryRun: !a.apply,
            };
            return ok(await revitRequest("post", "/sheets/place", undefined, body));
        }
        catch (e) {
            return err(e);
        }
    });
    server.registerTool("revit_create_sheet", {
        title: "Create sheet (+ place views, set starting view)",
        description: `建立新圖紙，可選擇放入視圖並設為開啟畫面。
Args:
  - number, name: 圖號、圖名（圖號重複會拒絕）
  - titleBlock: "族群:類型" 或類型名（空白＝無圖框；用 revit_list_sheets 查）
  - views: [{viewId, x, y}] 視埠中心，圖紙 mm
  - setStartingView: 設為開啟模型時的起始畫面
  - apply: ${applyDesc}`,
        inputSchema: z.object({
            number: z.string(), name: z.string(),
            titleBlock: z.string().optional(),
            views: z.array(z.object({ viewId: z.number().int(), x: z.number().optional(), y: z.number().optional() })).optional(),
            setStartingView: z.boolean().default(false),
            apply: z.boolean().default(false),
        }).strict(), annotations: W,
    }, async (a) => { try {
        return ok(await revitRequest("post", "/sheets/create", undefined, a));
    }
    catch (e) {
        return err(e);
    } });
    server.registerTool("revit_set_starting_view", {
        title: "Set starting view",
        description: `設定模型開啟時的起始畫面。給 sheetNumber 或 viewId 其一。apply: ${applyDesc}`,
        inputSchema: z.object({
            sheetNumber: z.string().optional(), viewId: z.number().int().optional(),
            apply: z.boolean().default(false),
        }).strict(), annotations: W,
    }, async (a) => { try {
        return ok(await revitRequest("post", "/sheets/starting-view", undefined, a));
    }
    catch (e) {
        return err(e);
    } });
    server.registerTool("revit_export_sheets_pdf", {
        title: "Batch export sheets to PDF",
        description: `依圖號批次輸出 PDF，每張一檔，檔名「圖號{separator}圖名.pdf」。
Args:
  - sheetNumbers: 圖號清單
  - folder: 輸出資料夾（可為網路路徑）
  - separator: 預設 "_"
  - overwrite: 已存在是否覆寫（預設 false＝略過）
  - apply: ${applyDesc}
使用 Revit 內建 PDF 匯出（2022+），套用各圖紙自己的尺寸。張數多時可能需要數分鐘。`,
        inputSchema: z.object({
            sheetNumbers: z.array(z.string()).min(1), folder: z.string(),
            separator: z.string().default("_"), overwrite: z.boolean().default(false),
            apply: z.boolean().default(false),
        }).strict(), annotations: W,
    }, async (a) => { try {
        return ok(await revitRequest("post", "/sheets/export-pdf", undefined, a, 30 * 60 * 1000));
    }
    catch (e) {
        return err(e);
    } });
    server.registerTool("revit_write_revision_notes", {
        title: "Write revision notes into title blocks",
        description: `把修正說明寫進各圖紙圖框的「修訂內容」欄（新增 TextNote，自動在、，處換行）。
修訂欄已有文字的圖紙會略過。各圖框的寫入座標讀 naming.json 的 titleBlocks；
沒設定的圖框用參數 titleBlocks 補（圖紙 mm，相對圖框原點），同名時以參數為準。
Args:
  - items: [{sheetNumber, text}]
  - textTypeName: 省略時用 naming.json 的 textType，沒設定就用專案第一個文字類型
  - titleBlocks: {類型名: {x, y, dy, chars, maxLines}}
  - apply: ${applyDesc}`,
        inputSchema: z.object({
            items: z.array(z.object({ sheetNumber: z.string(), text: z.string() })).min(1),
            textTypeName: z.string().optional(),
            titleBlocks: z.record(z.object({ x: z.number(), y: z.number(), dy: z.number(), chars: z.number().int(), maxLines: z.number().int() })).optional(),
            apply: z.boolean().default(false),
        }).strict(), annotations: W,
    }, async (a) => { try {
        return ok(await revitRequest("post", "/sheets/revision-notes", undefined, a));
    }
    catch (e) {
        return err(e);
    } });
    server.registerTool("revit_list_revisions", {
        title: "List revisions",
        description: "列出專案所有修訂（id、順序、描述、日期、雲形線數量）。",
        inputSchema: z.object({}).strict(), annotations: R,
    }, async () => { try {
        return ok(await revitRequest("get", "/revisions"));
    }
    catch (e) {
        return err(e);
    } });
    server.registerTool("revit_annotate_revision_clouds", {
        title: "Annotate revision clouds with change notes",
        description: `在指定修訂的每個雲形線右上角加文字＋直線引線，文字依雲形線所在圖紙的圖號取 notes。
雲形線「備註」已有內容者視為已標註而略過；標註後會把說明寫入備註。
Args:
  - revisionId: 用 revit_list_revisions 查
  - notes: {圖號: 說明}
  - textTypeName: 省略時用 naming.json 的 revisionCloudTextType（沒有則 textType），沒設定就用專案第一個文字類型
  - offsetMm: 文字離雲形線角點的圖面距離，預設 4
  - apply: ${applyDesc}`,
        inputSchema: z.object({
            revisionId: z.number().int(), notes: z.record(z.string()),
            textTypeName: z.string().optional(), offsetMm: z.number().default(4),
            apply: z.boolean().default(false),
        }).strict(), annotations: W,
    }, async (a) => { try {
        return ok(await revitRequest("post", "/revisions/cloud-notes", undefined, a, 10 * 60 * 1000));
    }
    catch (e) {
        return err(e);
    } });
    server.registerTool("revit_batch_create_sheets", {
        title: "Batch create empty sheets",
        description: `批次建立空圖紙（自動沿用標題欄類型，已存在的圖號跳過）。
與 revit_create_sheet 的差別：這支只建空圖紙、可一次很多張，不放視圖、不設起始畫面。
Args:
  - sheets: [{number, name}]
  - titleblockFrom: 複製哪張圖紙（圖號）的標題欄類型；省略則取任一種
  - dryRun: true = 預檢（預設）；false 才會寫入模型`,
        inputSchema: z.object({
            sheets: z.array(z.object({
                number: z.string().min(1).describe("圖號"),
                name: z.string().min(1).describe("圖名"),
            }).strict()).min(1),
            titleblockFrom: z.string().optional(),
            dryRun: z.boolean().default(true),
        }).strict(), annotations: W,
    }, async (a) => { try {
        return ok(await revitRequest("post", "/sheets/batch-create", undefined, a, 10 * 60 * 1000));
    }
    catch (e) {
        return err(e);
    } });
    const placeView = z.object({
        view: z.string().optional().describe("視圖名稱"),
        viewId: z.number().int().optional().describe("視圖 ElementId（名稱重複時用）"),
        xMm: z.number().optional(), yMm: z.number().optional(),
    }).strict();
    server.registerTool("revit_build_sheet_set", {
        title: "Build a sheet set",
        description: `一次建圖紙（已存在只更新）、放視圖、對齊基準圖紙、填圖紙與圖框參數。
圖號「其他」開頭的自動取消「顯示在圖紙清單中」。apply=true 時整次可用 revit_undo 一步復原。
Args:
  - sheets: [{number, name, titleBlock?, views:[{view|viewId, xMm?, yMm?}], sheetParams?, titleBlockParams?}]
  - csvPath: 改用 CSV（欄 number,name,titleBlock,view,xMm,yMm，可加 sheet:參數、tb:參數）
  - alignTo: 基準圖號；沒給座標的視圖放到基準圖紙同類型視埠的位置
  - ifViewPlaced: skip（預設）| duplicateDependent
  - apply: ${applyDesc}`,
        inputSchema: z.object({
            sheets: z.array(z.object({
                number: z.string().min(1), name: z.string().optional(),
                titleBlock: z.string().optional(),
                views: z.array(placeView).optional(),
                sheetParams: z.record(z.union([z.string(), z.number(), z.boolean()])).optional(),
                titleBlockParams: z.record(z.union([z.string(), z.number(), z.boolean()])).optional(),
            }).strict()).optional(),
            csvPath: z.string().optional(),
            alignTo: z.string().optional(),
            ifViewPlaced: z.enum(["skip", "duplicateDependent"]).default("skip"),
            apply: z.boolean().default(false),
        }).strict(), annotations: W,
    }, async (a) => { try {
        return ok(await revitRequest("post", "/sheets/build-set", undefined, a, 10 * 60 * 1000));
    }
    catch (e) {
        return err(e);
    } });
    server.registerTool("revit_align_viewports", {
        title: "Align viewports to a reference sheet",
        description: `把多張圖紙上的視埠中心對齊到基準圖紙（依視圖類型或順序配對，圖例不動）。裁剪範圍一樣大才對得準。
Args:
  - referenceSheet: 基準圖號
  - sheetNumbers: 要對齊的圖號
  - match: viewType（預設）| order
  - toleranceMm: 差距小於此值不移動（預設 0.5）
  - apply: ${applyDesc}`,
        inputSchema: z.object({
            referenceSheet: z.string().min(1),
            sheetNumbers: z.array(z.string()).min(1),
            match: z.enum(["viewType", "order"]).default("viewType"),
            toleranceMm: z.number().default(0.5),
            apply: z.boolean().default(false),
        }).strict(), annotations: W,
    }, async (a) => { try {
        return ok(await revitRequest("post", "/sheets/align-viewports", undefined, a));
    }
    catch (e) {
        return err(e);
    } });
    server.registerTool("revit_export_sheet_set", {
        title: "Export a sheet set to PDF / DWG",
        description: `依圖紙集、圖紙類別參數或圖號，一次匯出 PDF／DWG；資料夾與檔名照樣板，輸出資料夾寫 _匯出紀錄.csv。不改模型。
Args:
  - select: {sheetSet?, category?[], categoryParam?（預設「圖紙類別」）, numbers?[], exclude?:{category?, numbers?}, inSheetListOnly?}；給的條件取交集
  - formats: ["pdf"]（預設）、["dwg"] 或兩者
  - root: 輸出根目錄；folderName 預設 "{yyyyMMdd}_{content}"，content 例如「都審平面」
  - fileName: 預設 "{number}_{name}"，可用 {number} {name} {rev} {date}
  - pdf: {combine?, combinedName?, color?: color|gray|bw, rasterQuality?, hideCropBoundaries?, hideReferencePlane?, hideScopeBoxes?}
  - dwg: {setupName?（專案內的匯出設定）, mergedViews?（預設 true）}
  - overwrite: 覆蓋同名檔（預設 false＝略過）
  - apply: ${applyDesc}
張數多時可能要數分鐘。`,
        inputSchema: z.object({
            select: z.object({
                sheetSet: z.string().optional(),
                category: z.union([z.string(), z.array(z.string())]).optional(),
                categoryParam: z.string().optional(),
                numbers: z.array(z.string()).optional(),
                exclude: z.object({
                    category: z.union([z.string(), z.array(z.string())]).optional(),
                    numbers: z.array(z.string()).optional(),
                }).strict().optional(),
                inSheetListOnly: z.boolean().optional(),
            }).strict(),
            formats: z.array(z.enum(["pdf", "dwg"])).optional(),
            root: z.string().min(1),
            folderName: z.string().optional(),
            content: z.string().optional(),
            fileName: z.string().optional(),
            pdf: z.object({
                combine: z.boolean().optional(), combinedName: z.string().optional(),
                color: z.enum(["color", "gray", "bw"]).optional(),
                rasterQuality: z.enum(["low", "medium", "high", "presentation"]).optional(),
                hideCropBoundaries: z.boolean().optional(), hideReferencePlane: z.boolean().optional(),
                hideScopeBoxes: z.boolean().optional(), hideUnreferencedViewTags: z.boolean().optional(),
                maskCoincidentLines: z.boolean().optional(),
            }).strict().optional(),
            dwg: z.object({ setupName: z.string().optional(), mergedViews: z.boolean().optional() }).strict().optional(),
            overwrite: z.boolean().default(false),
            apply: z.boolean().default(false),
        }).strict(), annotations: { ...W, destructiveHint: true },
    }, async (a) => { try {
        return ok(await revitRequest("post", "/sheets/export-set", undefined, a, 30 * 60 * 1000));
    }
    catch (e) {
        return err(e);
    } });
}
//# sourceMappingURL=sheets.js.map