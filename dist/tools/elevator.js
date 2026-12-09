// Revit MCP — © 2026 Rita (Rirychh)
// https://github.com/Rirychh/revit-mcp
// SPDX-License-Identifier: MIT
import { z } from "zod";
import { revitRequest } from "../services/revitClient.js";
/**
 * revit_elevator：一座電梯＝豎井開口＋電梯本體＋各停靠層乘場門，三件用「註解＝電梯:<編號>」綁在一起。
 * 整個建立（或重建）走 /pipeline：一次交易群組、Revit 復原清單一筆。
 * 局部座標：原點＝乘場門中心、昇降道前牆中心線上；+Y 朝梯廳、昇降道在 -Y；rotationDeg 逆時針。
 */
const LONG = 600_000;
const txt = (o) => ({ content: [{ type: "text", text: JSON.stringify(o, null, 2) }] });
const err = (e) => ({ content: [{ type: "text", text: `Error: ${e instanceof Error ? e.message : e}` }], isError: true });
const TAG_PARAM = "註解";
const tagOf = (id) => `電梯:${id}`;
function splitFT(ft) {
    const i = ft.indexOf(":");
    if (i < 0)
        throw new Error(`「${ft}」要寫成「族群: 類型」`);
    return { familyName: ft.slice(0, i).trim(), typeName: ft.slice(i + 1).trim() };
}
async function findTagged(tag) {
    const r = await revitRequest("post", "/parameters/values", undefined, { categories: ["OST_SpecialityEquipment", "OST_Doors", "OST_ShaftOpening"], parameters: [TAG_PARAM], limit: 50000 }, LONG);
    return (r?.elements ?? [])
        .filter(e => String(e?.values?.[TAG_PARAM] ?? "").trim() === tag)
        .map(e => ({ id: Number(e.id ?? e.elementId), category: e.category }));
}
export function registerElevatorTools(server) {
    server.registerTool("revit_elevator", {
        title: "Elevator (shaft + car + landing doors)",
        description: `建立／重建／刪除一座電梯：豎井開口（切穿經過的樓板）＋電梯本體（一個，放最底停靠層，行程自動算）＋每個停靠層一樘乘場門（嵌在該層的昇降道牆上）。
三件的「註解」都寫成「電梯:<elevatorId>」。同編號再呼叫一次＝先刪舊的再照新設定重建（改停靠層、換類型都用這個）；action="delete" 只刪除。
座標（mm）：originMm＝乘場門中心、在昇降道前牆中心線上；局部 +Y 朝梯廳、昇降道往 -Y；rotationDeg 逆時針（與 revit_list_elements 的 rotation 相同）。
shaft：widthMm、depthMm 為昇降道淨尺寸，centerXMm 左右偏移，frontYMm＝昇降道內側前緣的局部 Y（預設 -100）。
行程＝最高停靠層高程 − 最低停靠層高程，寫進本體的 travelParam（預設「行程」，長度實例參數）。
門：每層依 originMm（+doors.offsetYMm）找該層高度範圍內最近的直牆，門放在該停靠層。某層找不到牆整組不做。
apply=false（預設）整組試做後回滾，回報每一步結果；確認後 apply=true，Revit 復原清單只多一筆。`,
        inputSchema: z.object({
            elevatorId: z.string().min(1).max(40).describe("電梯編號，例如 E01；寫進三件元件的「註解」"),
            action: z.enum(["upsert", "delete"]).default("upsert").describe("upsert＝建立或重建；delete＝刪除這座電梯的三件元件"),
            stops: z.array(z.string()).min(1).max(60).optional().describe("停靠樓層名稱，順序不拘"),
            originMm: z.array(z.number()).length(2).optional().describe("乘場門中心 [x, y]（mm）"),
            rotationDeg: z.number().default(0).describe("逆時針旋轉角（度）"),
            shaft: z.object({
                widthMm: z.number().positive(),
                depthMm: z.number().positive(),
                centerXMm: z.number().default(0),
                frontYMm: z.number().default(-100),
                bottomLevel: z.string().optional().describe("省略＝最低停靠層"),
                topLevel: z.string().optional().describe("省略＝最高停靠層的上一層（沒有就用最高停靠層）"),
            }).strict().optional().describe("豎井開口；省略就不建"),
            body: z.object({
                familyType: z.string().describe("電梯本體「族群: 類型」"),
                travelParam: z.string().default("行程"),
                offsetMm: z.array(z.number()).length(2).default([0, 0]).describe("本體插入點相對 origin 的局部偏移 [x, y]"),
            }).strict().optional().describe("電梯本體；省略就不放"),
            doors: z.object({
                familyType: z.string().describe("乘場門「族群: 類型」（門品類）"),
                offsetYMm: z.number().default(0).describe("找牆用的點相對 origin 的局部 Y"),
                flipFacing: z.boolean().optional(),
                flipHand: z.boolean().optional(),
            }).strict().optional().describe("乘場門；省略就不放"),
            apply: z.boolean().default(false),
        }).strict(),
        annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    }, async (a) => {
        try {
            const tag = tagOf(a.elevatorId);
            const existing = await findTagged(tag);
            const steps = [];
            if (existing.length)
                steps.push({ tool: "revit_delete_elements", args: { elementIds: existing.map(e => e.id) } });
            if (a.action === "delete") {
                if (!existing.length)
                    return txt({ note: `模型裡沒有註解為「${tag}」的元件。` });
                const r = await revitRequest("post", "/pipeline", undefined, { steps, apply: a.apply, label: `電梯 ${a.elevatorId} 刪除` }, LONG);
                return txt({ elevatorId: a.elevatorId, action: "delete", existing, result: r });
            }
            if (!a.stops?.length)
                throw new Error("upsert 需要 stops（停靠樓層）。");
            if (!a.originMm)
                throw new Error("upsert 需要 originMm。");
            if (!a.shaft && !a.body && !a.doors)
                throw new Error("shaft、body、doors 至少要給一個。");
            const levels = await revitRequest("get", "/levels");
            const byName = new Map(levels.map(l => [l.name, l]));
            const missing = a.stops.filter(s => !byName.has(s));
            if (missing.length)
                throw new Error(`找不到樓層：${missing.join("、")}。現有：${levels.map(l => l.name).join("、")}`);
            const stops = [...new Set(a.stops)].map(s => byName.get(s)).sort((p, q) => p.elevation - q.elevation);
            const bottom = stops[0], top = stops[stops.length - 1];
            const sorted = [...levels].sort((p, q) => p.elevation - q.elevation);
            const travelMm = Math.round(top.elevation - bottom.elevation);
            const th = (a.rotationDeg * Math.PI) / 180, c = Math.cos(th), s = Math.sin(th);
            const [ox, oy] = a.originMm;
            const W = (x, y) => [Math.round((ox + c * x - s * y) * 10) / 10, Math.round((oy + s * x + c * y) * 10) / 10];
            let n = steps.length;
            const ref = {};
            let shaftPts, shaftBottom, shaftTop;
            if (a.shaft) {
                const { widthMm: w, depthMm: d, centerXMm: cx, frontYMm: fy } = a.shaft;
                shaftPts = [W(cx - w / 2, fy), W(cx + w / 2, fy), W(cx + w / 2, fy - d), W(cx - w / 2, fy - d)];
                shaftBottom = a.shaft.bottomLevel ?? bottom.name;
                const above = sorted.find(l => l.elevation > top.elevation + 1);
                shaftTop = a.shaft.topLevel ?? (above ? above.name : top.name);
                for (const nm of [shaftBottom, shaftTop])
                    if (!byName.has(nm))
                        throw new Error(`找不到樓層：${nm}`);
                steps.push({ tool: "revit_create_opening", args: { kind: "shaft", pointsMm: shaftPts, bottomLevel: shaftBottom, topLevel: shaftTop } });
                ref.shaft = ++n;
            }
            if (a.body) {
                const ft = splitFT(a.body.familyType);
                const [bx, by] = W(a.body.offsetMm[0], a.body.offsetMm[1]);
                steps.push({ tool: "revit_create_element", args: {
                        ...ft, levelName: bottom.name, x: bx, y: by, z: 0,
                        parameters: { [a.body.travelParam]: String(travelMm), [TAG_PARAM]: tag },
                    } });
                ref.body = ++n;
                if (Math.abs(a.rotationDeg) > 1e-9) {
                    steps.push({ tool: "revit_rotate_elements", args: { ids: [`{{step${ref.body}.id}}`], angleDeg: a.rotationDeg, axis: "z", origin: "location" } });
                    n++;
                }
            }
            if (a.doors) {
                const p = W(0, a.doors.offsetYMm);
                steps.push({ tool: "revit_place_doors_windows", args: {
                        familyType: a.doors.familyType,
                        items: stops.map(l => ({ pointMm: p, level: l.name, flipFacing: a.doors.flipFacing, flipHand: a.doors.flipHand })),
                    } });
                ref.doors = ++n;
            }
            const updates = [];
            if (ref.shaft)
                updates.push({ elementId: `{{step${ref.shaft}.openingId}}`, parameter: TAG_PARAM, value: tag });
            if (ref.doors)
                stops.forEach((_, i) => updates.push({ elementId: `{{step${ref.doors}.ids[${i}]}}`, parameter: TAG_PARAM, value: tag }));
            if (updates.length) {
                steps.push({ tool: "revit_batch_set_parameters", args: { updates } });
                n++;
            }
            const r = await revitRequest("post", "/pipeline", undefined, { steps, apply: a.apply, label: `電梯 ${a.elevatorId}${existing.length ? " 重建" : " 建立"}` }, LONG);
            return txt({
                elevatorId: a.elevatorId, tag, apply: a.apply,
                replaced: existing.length ? existing : undefined,
                stops: stops.map(l => ({ level: l.name, elevationMm: Math.round(l.elevation), heightAboveBottomMm: Math.round(l.elevation - bottom.elevation) })),
                travelMm, shaft: shaftPts ? { pointsMm: shaftPts, bottomLevel: shaftBottom, topLevel: shaftTop } : undefined,
                doorPointMm: a.doors ? W(0, a.doors.offsetYMm) : undefined,
                result: r,
            });
        }
        catch (e) {
            return err(e);
        }
    });
}
//# sourceMappingURL=elevator.js.map