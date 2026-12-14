// Revit MCP — © 2026 Rita (Rirychh)
// https://github.com/Rirychh/revit-mcp
// SPDX-License-Identifier: MIT
/**
 * DXF 讀取與幾何計算，不需要 AutoCAD、ODA 或 Revit。
 * 參考 daugf2527/maiyulao-cad 的原則（不共用程式碼）：數字一律由幾何算出來（長度、面積、數量、尺寸實測值），
 * AI 只負責判讀，不從截圖估數字。
 */
import { readFileSync } from "node:fs";
const UNITS = { 0: "未指定", 1: "inch", 2: "feet", 4: "mm", 5: "cm", 6: "m", 14: "dm" };
export const unitName = (u) => UNITS[u] ?? `代碼 ${u}`;
function decode(buf) {
    const head = buf.subarray(0, 20000).toString("latin1");
    const ver = /\$ACADVER\s*\r?\n\s*1\s*\r?\n\s*(\S+)/.exec(head)?.[1] ?? "";
    if (ver >= "AC1021")
        return { text: buf.toString("utf8"), encoding: "utf-8" }; // 2007 以後是 UTF-8
    const cp = (/\$DWGCODEPAGE\s*\r?\n\s*3\s*\r?\n\s*(\S+)/.exec(head)?.[1] ?? "").toUpperCase();
    const map = { ANSI_950: "big5", ANSI_936: "gbk", ANSI_932: "shift_jis", ANSI_949: "euc-kr" };
    const enc = map[cp];
    if (enc) {
        try {
            return { text: new TextDecoder(enc).decode(buf), encoding: enc };
        }
        catch { /* 沒有 ICU 就退回 latin1 */ }
    }
    return { text: buf.toString("latin1"), encoding: "latin1" };
}
/** \U+XXXX（舊版 DXF 的 Unicode 跳脫）與 MTEXT 格式碼。 */
export function cleanText(s) {
    return s.replace(/\\U\+([0-9A-Fa-f]{4})/g, (_, h) => String.fromCharCode(parseInt(h, 16)))
        .replace(/\\[PpN]/g, " ").replace(/\\[ACcFfHhQTWw][^;]*;/g, "").replace(/\\[LlOoKk]/g, "").replace(/[{}]/g, "").trim();
}
/** \\U+XXXX 跳脫（舊版 DXF 的 Unicode 寫法）。 */
const unU = (s) => s.replace(/\\U\+([0-9A-Fa-f]{4})/g, (_, h) => String.fromCharCode(parseInt(h, 16)));
export function readDxf(path) {
    const buf = readFileSync(path);
    if (buf.subarray(0, 22).toString("latin1").startsWith("AutoCAD Binary DXF"))
        throw new Error("二進位 DXF 不支援，請另存為 ASCII DXF。");
    const { text, encoding } = decode(buf);
    const lines = text.split(/\r?\n/);
    const pairs = [];
    for (let i = 0; i + 1 < lines.length; i += 2)
        pairs.push([parseInt(lines[i], 10), lines[i + 1]]);
    const doc = { version: "", encoding, insUnits: 0, layers: [], entities: [], blocks: new Map(), layerColors: new Map(), blockBase: new Map() };
    let section = "", i = 0;
    const readEntity = () => {
        const e = { type: pairs[i][1].trim(), layer: "0", paper: false, g: [] };
        i++;
        while (i < pairs.length && pairs[i][0] !== 0) {
            const [c, v] = pairs[i];
            if (c === 8)
                e.layer = unU(v.trim());
            else if (c === 67)
                e.paper = v.trim() === "1";
            e.g.push([c, v]);
            i++;
        }
        // 舊式 POLYLINE 與帶屬性的 INSERT：後面跟 VERTEX／ATTRIB 直到 SEQEND
        const hasFollow = e.type === "POLYLINE" || (e.type === "INSERT" && e.g.some(([c, v]) => c === 66 && v.trim() === "1"));
        if (hasFollow) {
            e.sub = [];
            while (i < pairs.length && pairs[i][0] === 0 && pairs[i][1].trim() !== "SEQEND")
                e.sub.push(readEntity());
            if (i < pairs.length && pairs[i][1].trim() === "SEQEND")
                readEntity();
        }
        return e;
    };
    let block = null;
    while (i < pairs.length) {
        const [c, v0] = pairs[i];
        const v = v0.trim();
        if (c === 0 && v === "SECTION") {
            section = pairs[i + 1]?.[1].trim() ?? "";
            i += 2;
            continue;
        }
        if (c === 0 && v === "ENDSEC") {
            section = "";
            i++;
            continue;
        }
        if (c === 0 && v === "EOF")
            break;
        if (section === "HEADER" && c === 9) {
            if (v === "$ACADVER")
                doc.version = pairs[i + 1]?.[1].trim() ?? "";
            if (v === "$INSUNITS")
                doc.insUnits = parseInt(pairs[i + 1]?.[1] ?? "0", 10);
            i += 2;
            continue;
        }
        if (section === "TABLES" && c === 0 && v === "LAYER") {
            const e = readEntity();
            const n0 = e.g.find(([cc]) => cc === 2)?.[1].trim();
            const n = n0 && unU(n0);
            if (n && !doc.layers.includes(n))
                doc.layers.push(n);
            const col = e.g.find(([cc]) => cc === 62)?.[1];
            if (n && col != null)
                doc.layerColors.set(n, Math.abs(parseInt(col, 10)));
            continue;
        }
        if (section === "BLOCKS" && c === 0) {
            if (v === "BLOCK") {
                const e = readEntity();
                block = { name: e.g.find(([cc]) => cc === 2)?.[1].trim() ?? "?", ents: [] };
                doc.blockBase.set(block.name, [num(e, 10), num(e, 20), num(e, 30)]);
                continue;
            }
            if (v === "ENDBLK") {
                if (block)
                    doc.blocks.set(block.name, block.ents);
                block = null;
                readEntity();
                continue;
            }
            const e = readEntity();
            block?.ents.push(e);
            continue;
        }
        if (section === "ENTITIES" && c === 0) {
            doc.entities.push(readEntity());
            continue;
        }
        i++;
    }
    return doc;
}
export const val = (e, code) => e.g.find(([c]) => c === code)?.[1];
export const num = (e, code, d = 0) => { const v = val(e, code); const n = v == null ? NaN : Number(v); return Number.isFinite(n) ? n : d; };
export function vertices(e) {
    if (e.type === "LWPOLYLINE") {
        const out = [];
        for (const [c, v] of e.g) {
            if (c === 10)
                out.push({ x: Number(v), y: 0, b: 0 });
            else if (c === 20 && out.length)
                out[out.length - 1].y = Number(v);
            else if (c === 42 && out.length)
                out[out.length - 1].b = Number(v);
        }
        return out;
    }
    if (e.type === "POLYLINE")
        return (e.sub ?? []).filter((s) => s.type === "VERTEX").map((s) => ({ x: num(s, 10), y: num(s, 20), b: num(s, 42), z: (num(e, 70) & 8) ? num(s, 30) : undefined }));
    return [];
}
export const closedFlag = (e) => (num(e, 70) & 1) === 1;
/** 一段（含凸度弧）的長度與弓形面積（帶正負號）。 */
function seg(p, q) {
    const c = Math.hypot(q.x - p.x, q.y - p.y);
    // 3D 聚合線（POLYLINE 旗標 8）的長度含高程差；面積仍是平面投影
    if (!p.b || c === 0)
        return { len: Math.hypot(c, (q.z ?? 0) - (p.z ?? 0)), arcArea: 0 };
    const th = 4 * Math.atan(p.b), r = c / (2 * Math.sin(Math.abs(th) / 2));
    return { len: Math.abs(th) * r, arcArea: Math.sign(p.b) * (r * r / 2) * (Math.abs(th) - Math.sin(Math.abs(th))) };
}
/** 曲線長度（LINE／ARC／CIRCLE／ELLIPSE 近似／LWPOLYLINE／POLYLINE／SPLINE 控制點近似）；非曲線回 0。 */
export function lengthOf(e) {
    switch (e.type) {
        case "LINE": return Math.hypot(num(e, 11) - num(e, 10), num(e, 21) - num(e, 20), num(e, 31) - num(e, 30));
        case "CIRCLE": return 2 * Math.PI * num(e, 40);
        case "ARC": {
            let d = num(e, 51) - num(e, 50);
            while (d < 0)
                d += 360;
            return (Math.PI / 180) * d * num(e, 40);
        }
        case "ELLIPSE": { // 拉馬努金近似 × 參數範圍比例
            const a = Math.hypot(num(e, 11), num(e, 21)), b = a * num(e, 40, 1);
            let span = num(e, 42, 2 * Math.PI) - num(e, 41, 0);
            while (span <= 0)
                span += 2 * Math.PI;
            const h = ((a - b) / (a + b)) ** 2;
            return Math.PI * (a + b) * (1 + 3 * h / (10 + Math.sqrt(4 - 3 * h))) * (span / (2 * Math.PI));
        }
        case "LWPOLYLINE":
        case "POLYLINE": {
            const v = vertices(e);
            let L = 0;
            for (let k = 0; k + 1 < v.length; k++)
                L += seg(v[k], v[k + 1]).len;
            if (closedFlag(e) && v.length >= 2)
                L += seg(v[v.length - 1], v[0]).len;
            return L;
        }
        case "SPLINE": { // 用擬合點或控制點折線近似（偏短）
            const xs = e.g.filter(([c]) => c === 11).length ? 11 : 10;
            const pts = [];
            for (const [c, v] of e.g) {
                if (c === xs)
                    pts.push([Number(v), 0]);
                else if (c === xs + 10 && pts.length)
                    pts[pts.length - 1][1] = Number(v);
            }
            let L = 0;
            for (let k = 0; k + 1 < pts.length; k++)
                L += Math.hypot(pts[k + 1][0] - pts[k][0], pts[k + 1][1] - pts[k][1]);
            return L;
        }
        default: return 0;
    }
}
/** 封閉圖形的面積；不封閉回 null。 */
export function areaOf(e) {
    if (e.type === "CIRCLE")
        return Math.PI * num(e, 40) ** 2;
    if ((e.type === "LWPOLYLINE" || e.type === "POLYLINE") && closedFlag(e)) {
        const v = vertices(e);
        if (v.length < 2)
            return null; // 兩點＋凸度可圍成弓形
        let s = 0, arcs = 0;
        for (let k = 0; k < v.length; k++) {
            const p = v[k], q = v[(k + 1) % v.length];
            s += p.x * q.y - q.x * p.y;
            arcs += seg(p, q).arcArea;
        }
        return Math.abs(s / 2 + arcs);
    }
    if (e.type === "HATCH")
        return null; // 填充邊界另計，避免重複
    return null;
}
export function textOf(e) {
    if (e.type === "TEXT" || e.type === "ATTRIB" || e.type === "ATTDEF")
        return cleanText(val(e, 1) ?? "");
    if (e.type === "MTEXT")
        return cleanText(e.g.filter(([c]) => c === 3).map(([, v]) => v).join("") + (val(e, 1) ?? ""));
    return null;
}
/** 圖層名稱萬用字元比對（* 與 ?，不分大小寫）。 */
export function layerMatcher(patterns) {
    if (!patterns?.length)
        return () => true;
    const res = patterns.map((p) => new RegExp("^" + p.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".") + "$", "i"));
    return (l) => res.some((r) => r.test(l));
}
//# sourceMappingURL=dxfReader.js.map