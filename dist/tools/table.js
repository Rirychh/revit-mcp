// Revit MCP — © 2026 Rita (Rirychh)
// https://github.com/Rirychh/revit-mcp
// SPDX-License-Identifier: MIT
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { z } from "zod";
import { revitRequest } from "../services/revitClient.js";
import { readTable } from "../services/tableFile.js";
/**
 * 表格 → 元件參數（參考 Loopi 的「把 Excel 的值填進對應元件」）。
 *  - revit_get_parameter_values：add-in 路由 /parameters/values，批次讀參數值（唯讀）。
 *  - revit_apply_table：MCP 端組合工具。讀 .xlsx／.csv，依比對欄（例如門編號）找到元件，
 *    跟目前值比較後只送有差異的格子給 /parameters/batch（全有或全無、類型參數保護都沿用）。
 */
const LONG = 600_000;
const txt = (o) => ({ content: [{ type: "text", text: JSON.stringify(o, null, 2) }] });
const err = (e) => ({ content: [{ type: "text", text: `Error: ${e instanceof Error ? e.message : e}` }], isError: true });
const R = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
const W = { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false };
/** 預檢時表格內容的雜湊；apply 時表格若已被改過就擋下，避免確認的內容跟實際寫入的不同。 */
const previewHash = new Map();
/** 表格字串 → 批次設定用的值。整數（無前導 0）轉數字、TRUE/FALSE 轉布林，其餘維持字串交給 Revit 依專案單位解析。 */
function cellValue(v) {
    if (/^-?(0|[1-9]\d{0,14})$/.test(v))
        return Number(v);
    if (v === "TRUE")
        return true;
    if (v === "FALSE")
        return false;
    return v;
}
export function registerTableTools(server) {
    server.registerTool("revit_get_parameter_values", {
        title: "Get parameter values by category",
        description: "依品類批次讀元件參數的顯示值（唯讀）。實例參數優先，實例沒有才讀類型參數（列在 typeParameters）。可限定樓層。找不到的參數值為 null。",
        inputSchema: z.object({
            categories: z.array(z.string()).min(1).describe("品類，例如 Doors、Windows、Rooms、OST_GenericModel"),
            parameters: z.array(z.string()).min(1).max(50).describe("參數名稱"),
            levelName: z.string().optional().describe("只取這個樓層"),
            limit: z.number().int().min(1).max(50000).default(20000).describe("最多幾個元件"),
        }).strict(),
        annotations: R,
    }, async (a) => {
        try {
            return txt(await revitRequest("post", "/parameters/values", undefined, a, LONG));
        }
        catch (e) {
            return err(e);
        }
    });
    server.registerTool("revit_apply_table", {
        title: "Apply table (Excel/CSV) values to elements",
        description: `把 Excel（.xlsx）或 CSV 表格的值填進對應元件的參數。
- 依 matchColumn（表格欄）對 matchParameter（Revit 參數，預設同名，例如「標記」「門編號」）找元件。
- 其餘欄位預設填進同名參數；欄名和參數名不同時用 columns 對照，例如 {"防火":"防火時效"}。
- 只送「表格值與目前值不同」的格子；空白格預設略過（skipEmpty）。
- 同一個比對值對到多個元件時預設略過並列出（onDuplicate="all" 改成全部套用）。
- 寫入走 revit_batch_set_parameters：全有或全無、類型參數預設擋下（allowTypeParameters）。
- 數值字串交給 Revit 依專案單位解析；整數會轉成數字（長度數字＝mm）。
- apply=false（預設）回報：對到幾列、對不到的比對值、重複、參數不存在、沒變更的格數、每筆目前值→新值。確認後 apply=true；表格在預檢後被改過會擋下。`,
        inputSchema: z.object({
            file: z.string().optional().describe("表格檔完整路徑（.xlsx、.csv、.tsv）"),
            rows: z.array(z.record(z.union([z.string(), z.number(), z.boolean(), z.null()]))).max(20000).optional().describe("不用檔案時直接給表格列（欄名→值）"),
            sheet: z.union([z.string(), z.number().int().min(1)]).optional().describe("工作表名稱或第幾個（1 起算）；預設第一個"),
            headerRow: z.number().int().min(1).optional().describe("標題列是第幾列；預設第一個非空白列"),
            categories: z.array(z.string()).min(1).describe("要比對的品類，例如 [\"Doors\"]"),
            matchColumn: z.string().describe("表格裡用來比對的欄名"),
            matchParameter: z.string().optional().describe("Revit 裡對應的參數名稱；預設與 matchColumn 同名"),
            columns: z.record(z.string()).optional().describe("表格欄名 → Revit 參數名；給了就只寫這些欄"),
            levelName: z.string().optional().describe("只比對這個樓層的元件"),
            skipEmpty: z.boolean().default(true).describe("空白格不寫入（不會把參數清空）"),
            onDuplicate: z.enum(["skip", "all"]).default("skip").describe("比對值對到多個元件時：skip 略過、all 全部套用"),
            allowTypeParameters: z.boolean().default(false).describe("允許修改類型參數（影響同類型全部元件）"),
            apply: z.boolean().default(false).describe("false＝預檢（不改模型），true＝執行"),
        }).strict(),
        annotations: W,
    }, async (a) => {
        try {
            if (!a.file && !a.rows?.length)
                throw new Error("要給 file（表格檔路徑）或 rows。");
            let table;
            let hash = "";
            if (a.file) {
                table = readTable(a.file, a.sheet, a.headerRow);
                hash = createHash("sha256").update(readFileSync(a.file)).digest("hex");
            }
            else {
                const headers = [...new Set(a.rows.flatMap((r) => Object.keys(r)))];
                table = { headers, rows: a.rows.map((r) => Object.fromEntries(headers.map((h) => [h, r[h] == null ? "" : String(r[h]).trim()]))) };
                hash = createHash("sha256").update(JSON.stringify(table.rows)).digest("hex");
            }
            if (!table.headers.includes(a.matchColumn))
                throw new Error(`表格沒有「${a.matchColumn}」欄。欄名：${table.headers.join("、")}`);
            const matchParam = a.matchParameter ?? a.matchColumn;
            const map = a.columns
                ? Object.entries(a.columns)
                : table.headers.filter((h) => h !== a.matchColumn).map((h) => [h, h]);
            const missingCols = map.filter(([c]) => !table.headers.includes(c)).map(([c]) => c);
            if (missingCols.length)
                throw new Error(`columns 指定的欄不在表格裡：${missingCols.join("、")}。欄名：${table.headers.join("、")}`);
            if (!map.length)
                throw new Error("沒有要寫入的欄。");
            const key = `${a.file ?? "rows"}|${a.sheet ?? ""}`;
            if (a.apply) {
                const h0 = previewHash.get(key);
                if (h0 && h0 !== hash)
                    throw new Error("表格在預檢之後被改過。請重新用 apply=false 預檢，確認內容後再執行。");
            }
            else
                previewHash.set(key, hash);
            const params = [...new Set([matchParam, ...map.map(([, p]) => p)])];
            const vals = await revitRequest("post", "/parameters/values", undefined, { categories: a.categories, parameters: params, levelName: a.levelName, limit: 50000 }, LONG);
            const els = vals.elements ?? [];
            const byKey = new Map();
            for (const el of els) {
                const k = String(el.values?.[matchParam] ?? "").trim();
                if (!k)
                    continue;
                if (!byKey.has(k))
                    byKey.set(k, []);
                byKey.get(k).push(el);
            }
            if (byKey.size === 0)
                throw new Error(`這些品類的元件都沒有「${matchParam}」的值（或沒有這個參數）。可先用 revit_get_parameter_values 確認參數名稱。`);
            const updates = [];
            const unmatched = [];
            const duplicates = [];
            const missingParam = new Map();
            const seenKeys = new Set();
            let unchanged = 0, emptySkipped = 0, matchedRows = 0, emptyKey = 0;
            for (const row of table.rows) {
                const k = (row[a.matchColumn] ?? "").trim();
                if (!k) {
                    emptyKey++;
                    continue;
                }
                seenKeys.add(k);
                const hits = byKey.get(k);
                if (!hits) {
                    unmatched.push(k);
                    continue;
                }
                if (hits.length > 1) {
                    duplicates.push({ key: k, elementIds: hits.map((h) => h.id).slice(0, 20), num: hits.length });
                    if (a.onDuplicate !== "all")
                        continue;
                }
                matchedRows++;
                for (const el of hits)
                    for (const [col, p] of map) {
                        const v = (row[col] ?? "").trim();
                        if (v === "" && a.skipEmpty) {
                            emptySkipped++;
                            continue;
                        }
                        const cur = el.values?.[p];
                        if (cur === null || cur === undefined) {
                            missingParam.set(p, (missingParam.get(p) ?? 0) + 1);
                            continue;
                        }
                        if (String(cur).trim() === v) {
                            unchanged++;
                            continue;
                        }
                        updates.push({ elementId: el.id, parameter: p, value: cellValue(v) });
                    }
            }
            const notInTable = [...byKey.keys()].filter((k) => !seenKeys.has(k));
            const report = {
                table: { file: a.file ?? null, sheet: table.sheet ?? null, sheets: table.sheets, headers: table.headers, tableRows: table.rows.length },
                mapping: Object.fromEntries(map),
                matchParameter: matchParam,
                modelElements: els.length,
                matchedRows,
                cellsToWrite: updates.length,
                unchangedCells: unchanged,
                emptyCellsSkipped: emptySkipped,
                rowsWithoutKey: emptyKey,
                unmatchedKeys: { num: unmatched.length, sample: unmatched.slice(0, 50) },
                duplicateKeys: { num: duplicates.length, onDuplicate: a.onDuplicate, sample: duplicates.slice(0, 20) },
                parameterNotFound: Object.fromEntries(missingParam),
                inModelNotInTable: { num: notInTable.length, sample: notInTable.slice(0, 20) },
                typeParameters: vals.typeParameters ?? [],
            };
            if (vals.truncated)
                report.warning = "元件超過 50000 個，只比對了前 50000 個；請加 levelName 縮小範圍。";
            if (!updates.length)
                return txt({ ...report, result: "沒有需要寫入的格子，模型沒有變更。" });
            const batch = await revitRequest("post", "/parameters/batch", undefined, { updates, allowTypeParameters: a.allowTypeParameters, apply: a.apply }, LONG);
            if (a.apply)
                previewHash.delete(key);
            return txt({ ...report, batch });
        }
        catch (e) {
            return err(e);
        }
    });
}
//# sourceMappingURL=table.js.map