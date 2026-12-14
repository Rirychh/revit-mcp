import { z } from "zod";
import { existsSync } from "node:fs";
import { openIfc } from "../services/ifcReader.js";
const txt = (o) => ({ content: [{ type: "text", text: typeof o === "string" ? o : JSON.stringify(o, null, 2) }] });
const fail = (m) => ({ ...txt(`Error: ${m}`), isError: true });
const normType = (t) => { const u = t.trim().toUpperCase(); return u.startsWith("IFC") ? u : `IFC${u}`; };
/** "Pset.Prop" 精確比對；沒有點就比對任一屬性集裡的同名屬性。 */
export function pick(props, key) {
    if (key in props)
        return props[key];
    if (!key.includes(".")) {
        const k = Object.keys(props).find((p) => p.endsWith(`.${key}`));
        if (k)
            return props[k];
    }
    return undefined;
}
export function test(v, c) {
    if (c.op === "exists")
        return v !== undefined && v !== null;
    if (v === undefined || v === null)
        return c.op === "!=";
    const sv = String(v), cv = String(c.value ?? "");
    const nv = Number(v), ncv = Number(c.value);
    switch (c.op) {
        case "=": return sv === cv || (Number.isFinite(nv) && Number.isFinite(ncv) && nv === ncv);
        case "!=": return !(sv === cv || (Number.isFinite(nv) && Number.isFinite(ncv) && nv === ncv));
        case "contains": return sv.toLowerCase().includes(cv.toLowerCase());
        case ">": return nv > ncv;
        case "<": return nv < ncv;
        case ">=": return nv >= ncv;
        case "<=": return nv <= ncv;
    }
}
const BASE_KEYS = { type: "type", storey: "storey", name: "name", typename: "typeName", objecttype: "objectType", tag: "tag", guid: "guid" };
function field(m, e, key) {
    const b = BASE_KEYS[key.toLowerCase()];
    return b ? e[b] : pick(m.properties(e.id), key);
}
export function select(m, a) {
    const types = a.types?.length ? new Set(a.types.map(normType)) : null;
    const out = [];
    for (const id of m.elementIds) {
        const t = m.typeOfId(id);
        if (!t || (types && !types.has(t)))
            continue;
        const e = m.element(id);
        if (a.storey && !(e.storey ?? "").toLowerCase().includes(a.storey.toLowerCase()))
            continue;
        if (a.nameContains && !`${e.name ?? ""} ${e.typeName ?? ""} ${e.objectType ?? ""}`.toLowerCase().includes(a.nameContains.toLowerCase()))
            continue;
        if (a.where?.length && !a.where.every((c) => test(field(m, e, c.key), c)))
            continue;
        out.push(e);
    }
    return out;
}
export function registerIfcTools(server) {
    const cond = z.object({
        key: z.string().describe('屬性鍵："屬性集.屬性"，或只寫屬性名（任一屬性集）；也可用 type/storey/name/typeName/tag'),
        op: z.enum(["=", "!=", "contains", ">", "<", ">=", "<=", "exists"]).default("="),
        value: z.union([z.string(), z.number(), z.boolean()]).optional(),
    }).strict();
    server.registerTool("revit_ifc_query", {
        title: "Query an IFC file (no Revit needed)",
        description: `直接讀 .ifc 檔（IFC2X3／IFC4／IFC4X3）查元件、屬性與數量，不需要開 Revit。先用 revit_export_ifc 匯出，之後的屬性／數量問題都查檔案。
同一個檔第一次讀會建索引，之後的查詢用記憶體快取。
mode：
- summary：結構描述、長度單位、各元件類別數量、各樓層元件數
- elements：列出符合條件的元件（可指定 fields 帶出屬性值）
- properties：一個元件（guid）的全部屬性與數量
- sum：把 sumKey（例如 NetArea、Qto_WallBaseQuantities.NetVolume、Length）依 groupBy 加總；也回報缺值的元件數
篩選：types（IfcDoor 或 Door）、storey（樓層名稱關鍵字）、nameContains、where（屬性條件，全部成立才算）。
數值單位照檔案：長度看 summary 的 lengthUnit，面積多半 m²、體積 m³。`,
        inputSchema: z.object({
            path: z.string().describe(".ifc 檔完整路徑"),
            mode: z.enum(["summary", "elements", "properties", "sum"]).default("summary"),
            types: z.array(z.string()).optional(),
            storey: z.string().optional(),
            nameContains: z.string().optional(),
            where: z.array(cond).optional(),
            fields: z.array(z.string()).optional().describe("elements 模式要帶出的屬性鍵"),
            guid: z.string().optional().describe("properties 模式的 GlobalId"),
            sumKey: z.string().optional(),
            groupBy: z.string().default("type").describe("type／storey／typeName／name，或任一屬性鍵"),
            limit: z.number().int().min(1).max(5000).default(200),
        }).strict(),
        annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    }, async (a) => {
        try {
            if (!existsSync(a.path))
                return fail(`找不到檔案：${a.path}`);
            const { model: m, cached, ms } = openIfc(a.path);
            const meta = { file: a.path, schema: m.schema, lengthUnit: m.lengthUnit, loadMs: ms, cached };
            if (a.mode === "summary") {
                const byType = new Map(), byStorey = new Map();
                for (const id of m.elementIds) {
                    const t = m.typeOfId(id) ?? "?";
                    byType.set(t, (byType.get(t) ?? 0) + 1);
                    const s = m.storeyName(id) ?? "(未歸屬樓層)";
                    byStorey.set(s, (byStorey.get(s) ?? 0) + 1);
                }
                const sort = (mp) => Object.fromEntries([...mp].sort((x, y) => y[1] - x[1]));
                const storeys = (m.byType.get("IFCBUILDINGSTOREY") ?? []).map((id) => {
                    const ar = m.args(id);
                    return { name: ar[2], elevation: ar[9] ?? null };
                });
                return txt({ ...meta, elements: m.elementIds.size, byType: sort(byType), storeys, byStorey: sort(byStorey) });
            }
            if (a.mode === "properties") {
                if (!a.guid)
                    return fail("properties 模式要給 guid。");
                const id = [...m.elementIds].find((i) => m.element(i).guid === a.guid);
                if (id == null)
                    return fail(`找不到 GlobalId ${a.guid}。`);
                return txt({ ...meta, element: m.element(id), properties: m.properties(id) });
            }
            const hits = select(m, a);
            if (a.mode === "elements") {
                const rows = hits.slice(0, a.limit).map((e) => {
                    const row = { guid: e.guid, type: e.type, name: e.name, typeName: e.typeName, storey: e.storey, tag: e.tag };
                    if (a.fields?.length) {
                        const p = m.properties(e.id);
                        for (const f of a.fields)
                            row[f] = pick(p, f) ?? null;
                    }
                    return row;
                });
                return txt({ ...meta, matched: hits.length, shown: rows.length, elements: rows });
            }
            // sum
            if (!a.sumKey)
                return fail("sum 模式要給 sumKey。");
            const groups = new Map();
            let missing = 0;
            for (const e of hits) {
                const v = Number(field(m, e, a.sumKey));
                if (!Number.isFinite(v)) {
                    missing++;
                    continue;
                }
                const g = String(field(m, e, a.groupBy) ?? "(空白)");
                const cur = groups.get(g) ?? { count: 0, total: 0 };
                cur.count++;
                cur.total += v;
                groups.set(g, cur);
            }
            const rows = [...groups].sort((x, y) => y[1].total - x[1].total)
                .map(([group, v]) => ({ group, count: v.count, total: Math.round(v.total * 1000) / 1000 }));
            const total = rows.reduce((s, r) => s + r.total, 0);
            return txt({ ...meta, sumKey: a.sumKey, groupBy: a.groupBy, matched: hits.length, missingValue: missing,
                total: Math.round(total * 1000) / 1000, groups: rows,
                note: missing ? `${missing} 個元件沒有 ${a.sumKey}（Revit 匯出 IFC 時要勾「匯出基礎數量」才有 Qto_* 數量集）。` : undefined });
        }
        catch (e) {
            return fail(e instanceof Error ? e.message : String(e));
        }
    });
}
//# sourceMappingURL=ifc.js.map