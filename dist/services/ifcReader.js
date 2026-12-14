// Revit MCP — © 2026 Rita (Rirychh)
// https://github.com/Rirychh/revit-mcp
// SPDX-License-Identifier: MIT
/**
 * 輕量 IFC（STEP Part 21）讀取器，不需要 Revit、不需要 IfcOpenShell。
 * 參考 chuongmep/ifc-next 的思路（不共用程式碼）：先只建「#id → 行位置」索引，
 * 用到哪個實體才解析它的參數；同一個檔（路徑＋修改時間）在記憶體裡快取，反覆查詢不重讀。
 * 支援 IFC2X3／IFC4／IFC4X3 的屬性集、數量集、類型屬性與樓層歸屬。
 */
import { readFileSync, statSync } from "node:fs";
export const isRef = (v) => typeof v === "object" && v !== null && "ref" in v;
/** STEP 字串解碼：\X2\..\X0\（UTF-16）、\X\hh（ISO-8859-1）、\S\c、''。 */
export function decodeStepString(s) {
    return s
        .replace(/\\X2\\([0-9A-Fa-f]+)\\X0\\/g, (_, hex) => {
        let out = "";
        for (let i = 0; i + 4 <= hex.length; i += 4)
            out += String.fromCharCode(parseInt(hex.slice(i, i + 4), 16));
        return out;
    })
        .replace(/\\X4\\([0-9A-Fa-f]+)\\X0\\/g, (_, hex) => {
        let out = "";
        for (let i = 0; i + 8 <= hex.length; i += 8)
            out += String.fromCodePoint(parseInt(hex.slice(i, i + 8), 16));
        return out;
    })
        .replace(/\\X\\([0-9A-Fa-f]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16)))
        .replace(/\\S\\(.)/g, (_, c) => String.fromCharCode(c.charCodeAt(0) + 128))
        .replace(/''/g, "'");
}
/** 解析一個實體的參數列（括號內的內容）。 */
export function parseArgs(src) {
    let i = 0;
    const ws = () => { while (i < src.length && /\s/.test(src[i]))
        i++; };
    const value = () => {
        ws();
        const c = src[i];
        if (c === "'") {
            let j = i + 1, out = "";
            for (;;) {
                const k = src.indexOf("'", j);
                if (k < 0) {
                    out += src.slice(j);
                    i = src.length;
                    break;
                }
                if (src[k + 1] === "'") {
                    out += src.slice(j, k + 2);
                    j = k + 2;
                    continue;
                }
                out += src.slice(j, k);
                i = k + 1;
                break;
            }
            return decodeStepString(out);
        }
        if (c === "#") {
            const m = /^#(\d+)/.exec(src.slice(i, i + 20));
            i += m[0].length;
            return { ref: Number(m[1]) };
        }
        if (c === "(") {
            i++;
            const list = [];
            ws();
            if (src[i] === ")") {
                i++;
                return list;
            }
            for (;;) {
                list.push(value());
                ws();
                if (src[i] === ",") {
                    i++;
                    continue;
                }
                if (src[i] === ")") {
                    i++;
                    break;
                }
                if (i >= src.length)
                    break;
            }
            return list;
        }
        if (c === "$" || c === "*") {
            i++;
            return null;
        }
        if (c === ".") {
            const k = src.indexOf(".", i + 1);
            const e = src.slice(i + 1, k);
            i = k + 1;
            return e === "T" ? true : e === "F" ? false : e === "U" ? null : { enum: e };
        }
        if (/[A-Za-z]/.test(c)) { // 型別值：IFCLABEL('x')
            const m = /^[A-Za-z0-9_]+/.exec(src.slice(i, i + 80));
            i += m[0].length;
            ws();
            if (src[i] === "(") {
                i++;
                const v = value();
                ws();
                if (src[i] === ")")
                    i++;
                return { type: m[0].toUpperCase(), value: v };
            }
            return { enum: m[0] };
        }
        const m = /^[-+0-9.Ee]+/.exec(src.slice(i, i + 40));
        if (m) {
            i += m[0].length;
            return Number(m[0]);
        }
        i++;
        return null;
    };
    const out = [];
    ws();
    if (src[i] === "(")
        i++;
    ws();
    if (src[i] === ")")
        return out;
    for (;;) {
        out.push(value());
        ws();
        if (src[i] === ",") {
            i++;
            continue;
        }
        break;
    }
    return out;
}
const plain = (v) => {
    if (v === null || typeof v !== "object")
        return v;
    if (Array.isArray(v))
        return v.map(plain);
    if ("type" in v)
        return plain(v.value);
    if ("enum" in v)
        return v.enum;
    if ("ref" in v)
        return `#${v.ref}`;
    return v;
};
const str = (v) => (typeof v === "string" ? v : v == null ? null : String(plain(v)));
const refs = (v) => (Array.isArray(v) ? v.filter(isRef).map((r) => r.ref) : isRef(v) ? [v.ref] : []);
export class IfcModel {
    path;
    schema;
    src;
    idx = new Map();
    cache = new Map();
    byType = new Map();
    psetsOf = new Map();
    typeOf = new Map();
    storeyOf = new Map();
    parentOf = new Map();
    elementIds = new Set();
    lengthUnit;
    constructor(path) {
        this.path = path;
        this.src = readFileSync(path, "latin1");
        const head = this.src.slice(0, 4000);
        this.schema = /FILE_SCHEMA\s*\(\s*\(\s*'([^']+)'/i.exec(head)?.[1] ?? "?";
        this.index();
        this.link();
        this.lengthUnit = this.findLengthUnit();
    }
    /** 掃一次全文：記下每個 #id 的型別與參數範圍（字串裡的 ; 不算結尾）。 */
    index() {
        const s = this.src;
        let i = s.indexOf("DATA;");
        if (i < 0)
            throw new Error("不是 IFC（STEP）檔：找不到 DATA; 區段。");
        i += 5;
        const end = s.lastIndexOf("ENDSEC");
        const n = end > i ? end : s.length;
        while (i < n) {
            const hash = s.indexOf("#", i);
            if (hash < 0)
                break;
            const eq = s.indexOf("=", hash);
            if (eq < 0)
                break;
            const id = Number(s.slice(hash + 1, eq).trim());
            let p = eq + 1;
            while (p < n && s.charCodeAt(p) <= 32)
                p++;
            const open = s.indexOf("(", p);
            const type = s.slice(p, open).trim().toUpperCase();
            // 找結尾的 ;（跳過字串）
            let q = open, inStr = false;
            for (; q < n; q++) {
                const c = s.charCodeAt(q);
                if (c === 39)
                    inStr = !inStr; // '
                else if (c === 59 && !inStr)
                    break; // ;
            }
            if (Number.isFinite(id) && type) {
                this.idx.set(id, { t: type, s: open, e: q });
                let list = this.byType.get(type);
                if (!list)
                    this.byType.set(type, (list = []));
                list.push(id);
            }
            i = q + 1;
        }
    }
    typeOfId(id) { return this.idx.get(id)?.t; }
    args(id) {
        let a = this.cache.get(id);
        if (!a) {
            const r = this.idx.get(id);
            if (!r)
                return [];
            // latin1 讀進來的 UTF-8 位元組（少數匯出器直接寫 UTF-8）在這裡轉回來
            const raw = this.src.slice(r.s, r.e);
            const text = /[\x80-\xff]/.test(raw) ? Buffer.from(raw, "latin1").toString("utf8") : raw;
            a = parseArgs(text);
            this.cache.set(id, a);
        }
        return a;
    }
    /** 解析關係實體，建立元件 → 屬性集／類型／樓層。 */
    link() {
        for (const id of this.byType.get("IFCRELDEFINESBYPROPERTIES") ?? []) {
            const a = this.args(id), pdef = refs(a[5])[0];
            if (pdef == null)
                continue;
            for (const o of refs(a[4])) {
                let l = this.psetsOf.get(o);
                if (!l)
                    this.psetsOf.set(o, (l = []));
                l.push(pdef);
            }
        }
        for (const id of this.byType.get("IFCRELDEFINESBYTYPE") ?? []) {
            const a = this.args(id), t = refs(a[5])[0];
            if (t != null)
                for (const o of refs(a[4]))
                    this.typeOf.set(o, t);
        }
        for (const id of this.byType.get("IFCRELAGGREGATES") ?? []) {
            const a = this.args(id), parent = refs(a[4])[0];
            if (parent != null)
                for (const c of refs(a[5])) {
                    this.parentOf.set(c, parent);
                    this.elementIds.add(c);
                }
        }
        for (const id of this.byType.get("IFCRELCONTAINEDINSPATIALSTRUCTURE") ?? []) {
            const a = this.args(id), st = refs(a[5])[0];
            if (st != null)
                for (const e of refs(a[4])) {
                    this.storeyOf.set(e, st);
                    this.elementIds.add(e);
                }
        }
        // 空間結構本身不算「元件」
        for (const t of ["IFCPROJECT", "IFCSITE", "IFCBUILDING", "IFCBUILDINGSTOREY"])
            for (const id of this.byType.get(t) ?? [])
                this.elementIds.delete(id);
    }
    findLengthUnit() {
        for (const id of this.byType.get("IFCSIUNIT") ?? []) {
            const a = this.args(id);
            const kind = plain(a[1]), prefix = plain(a[2]), name = plain(a[3]);
            if (kind === "LENGTHUNIT")
                return `${prefix ? String(prefix).toLowerCase() : ""}${String(name).toLowerCase()}`;
        }
        for (const id of this.byType.get("IFCCONVERSIONBASEDUNIT") ?? []) {
            const a = this.args(id);
            if (plain(a[1]) === "LENGTHUNIT")
                return String(plain(a[2]));
        }
        return "?";
    }
    /** 元件所在樓層名稱（沿 aggregates 往上找，最多 6 層）。 */
    storeyName(id) {
        let cur = id;
        for (let k = 0; k < 6 && cur != null; k++) {
            const st = this.storeyOf.get(cur);
            if (st != null)
                return this.typeOfId(st) === "IFCBUILDINGSTOREY" ? str(this.args(st)[2]) : this.storeyName(st);
            if (this.typeOfId(cur) === "IFCBUILDINGSTOREY")
                return str(this.args(cur)[2]);
            cur = this.parentOf.get(cur);
        }
        return null;
    }
    element(id) {
        const a = this.args(id), t = this.typeOf.get(id);
        return {
            id, type: this.typeOfId(id) ?? "?", guid: str(a[0]) ?? "", name: str(a[2]), objectType: str(a[4]),
            tag: a.length > 7 ? str(a[7]) : null, storey: this.storeyName(id),
            typeName: t != null ? str(this.args(t)[2]) : null,
        };
    }
    /** 元件的全部屬性，鍵為「屬性集.屬性」；類型上的屬性也算（元件本身的值優先）。 */
    properties(id) {
        const out = {};
        const fromDef = (pdef) => {
            const t = this.typeOfId(pdef), a = this.args(pdef), set = str(a[2]) ?? "?";
            const items = t === "IFCELEMENTQUANTITY" ? refs(a[5]) : t === "IFCPROPERTYSET" ? refs(a[4]) : [];
            for (const p of items) {
                const pt = this.typeOfId(p) ?? "", pa = this.args(p), name = str(pa[0]) ?? "?";
                let v;
                if (pt.startsWith("IFCQUANTITY"))
                    v = plain(pa[3]);
                else if (pt === "IFCPROPERTYSINGLEVALUE")
                    v = plain(pa[2]);
                else if (pt === "IFCPROPERTYENUMERATEDVALUE")
                    v = plain(pa[2])?.join(", ") ?? null;
                else if (pt === "IFCPROPERTYLISTVALUE")
                    v = plain(pa[2]);
                else
                    continue;
                out[`${set}.${name}`] = v;
            }
        };
        const t = this.typeOf.get(id);
        if (t != null)
            for (const pdef of refs(this.args(t)[5]))
                if (!(this.typeOfId(pdef) ?? "").startsWith("IFCREL"))
                    fromDef(pdef);
        for (const pdef of this.psetsOf.get(id) ?? [])
            fromDef(pdef);
        return out;
    }
}
/** 依路徑＋修改時間快取；同一個檔反覆查詢不重讀。最多留 3 個檔。 */
const models = new Map();
export function openIfc(path) {
    const st = statSync(path);
    const key = `${path}|${st.mtimeMs}|${st.size}`;
    const hit = models.get(key);
    if (hit)
        return { model: hit, cached: true, ms: 0 };
    const t0 = Date.now();
    const model = new IfcModel(path);
    models.set(key, model);
    while (models.size > 3)
        models.delete(models.keys().next().value);
    return { model, cached: false, ms: Date.now() - t0 };
}
//# sourceMappingURL=ifcReader.js.map