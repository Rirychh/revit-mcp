// Revit MCP — © 2026 Rita (Rirychh)
// https://github.com/Rirychh/revit-mcp
// SPDX-License-Identifier: MIT
/**
 * 最小 DXF R12（AC1009）寫出器：LINE／ARC／CIRCLE／POLYLINE（含凸度弧）／POINT／TEXT／3DFACE＋圖層表。
 * R12 是各家 CAD 相容性最高的版本；中文圖層名與文字以 Big5（ANSI_950）寫入。
 */
import { writeFileSync } from "node:fs";
/**
 * 中文用 Big5 寫入（$DWGCODEPAGE ANSI_950，繁中版 AutoCAD、ezdxf、LibreDWG 都照代碼頁解讀）；
 * Big5 沒有的字退回 \U+XXXX。回傳的是「位元組字串」，存檔時用 latin1 原樣寫出。
 */
let big5 = null;
function big5Table() {
    if (big5)
        return big5;
    big5 = new Map();
    const dec = new TextDecoder("big5");
    for (let hi = 0x81; hi <= 0xfe; hi++) {
        for (const [lo0, lo1] of [[0x40, 0x7e], [0xa1, 0xfe]]) {
            for (let lo = lo0; lo <= lo1; lo++) {
                const ch = dec.decode(new Uint8Array([hi, lo]));
                if (ch.length === 1 && ch !== "�" && !big5.has(ch))
                    big5.set(ch, String.fromCharCode(hi, lo));
            }
        }
    }
    return big5;
}
const esc = (s) => s.replace(/[\r\n]+/g, " ").replace(/[^\x20-\x7e]/g, (ch) => {
    const b = big5Table().get(ch);
    if (b)
        return b;
    const cp = ch.codePointAt(0);
    if (cp > 0xffff)
        return "?";
    return "\\U+" + cp.toString(16).toUpperCase().padStart(4, "0");
});
/** DXF 圖層名不可含 <>/\":;?*|=`，Rhino 的 "父::子" 改成 "父-子"。 */
export const layerSafe = (s) => (s.replace(/::/g, "-").replace(/[<>/\\":;?*|=`,]/g, "_").trim() || "0").slice(0, 200);
const f = (n) => (Number.isFinite(n) ? (Math.abs(n) < 1e-12 ? 0 : Math.round(n * 1e9) / 1e9) : 0).toString();
const ACI = [[0, 0, 0], [255, 0, 0], [255, 255, 0], [0, 255, 0], [0, 255, 255], [0, 0, 255], [255, 0, 255], [255, 255, 255], [128, 128, 128], [192, 192, 192]];
/** RGB → 最接近的 ACI 1–9（R12 沒有全彩）；黑色用 7（白／黑依背景切換）。 */
export function nearestAci(r, g, b) {
    if (r + g + b < 40)
        return 7;
    let best = 7, bd = Infinity;
    for (let i = 1; i <= 9; i++) {
        const [R, G, B] = ACI[i];
        const d = (R - r) ** 2 + (G - g) ** 2 + (B - b) ** 2;
        if (d < bd) {
            bd = d;
            best = i;
        }
    }
    return best;
}
export const aciToRgb = (i) => (i === 7 || i <= 0 || i > 9 ? [0, 0, 0] : ACI[i]);
export class DxfR12 {
    insUnits;
    out = [];
    layers = new Map();
    counts = {};
    constructor(insUnits = 0) {
        this.insUnits = insUnits;
    }
    layer(name, aci = 7) { const n = layerSafe(name); if (!this.layers.has(n))
        this.layers.set(n, aci); return n; }
    g(code, v) { this.out.push(String(code), typeof v === "number" ? f(v) : v); }
    head(type, layer) { this.counts[type] = (this.counts[type] ?? 0) + 1; this.g(0, type); this.g(8, esc(this.layer(layer))); }
    p(base, q) { this.g(base, q[0]); this.g(base + 10, q[1]); this.g(base + 20, q[2] ?? 0); }
    line(L, a, b) { this.head("LINE", L); this.p(10, a); this.p(11, b); }
    circle(L, c, r) { this.head("CIRCLE", L); this.p(10, c); this.g(40, r); }
    arc(L, c, r, a0deg, a1deg) { this.head("ARC", L); this.p(10, c); this.g(40, r); this.g(50, a0deg); this.g(51, a1deg); }
    point(L, a) { this.head("POINT", L); this.p(10, a); }
    text(L, a, h, s) { this.head("TEXT", L); this.p(10, a); this.g(40, h); this.g(1, esc(s)); }
    face(L, q) { this.head("3DFACE", L); const v = q.length === 3 ? [...q, q[2]] : q; v.forEach((pt, i) => this.p(10 + i, pt)); }
    /** 2D 聚合線（同一高程，可帶凸度）或 3D 聚合線（不可帶凸度）。 */
    polyline(L, pts, bulges, closed, is3d) {
        this.head("POLYLINE", L);
        this.g(66, 1);
        this.g(10, 0);
        this.g(20, 0);
        this.g(30, is3d ? 0 : pts[0]?.[2] ?? 0);
        this.g(70, (closed ? 1 : 0) | (is3d ? 8 : 0));
        pts.forEach((q, i) => {
            this.g(0, "VERTEX");
            this.g(8, esc(this.layer(L)));
            this.g(10, q[0]);
            this.g(20, q[1]);
            this.g(30, is3d ? q[2] ?? 0 : 0);
            if (!is3d && bulges && bulges[i])
                this.g(42, bulges[i]);
            if (is3d)
                this.g(70, 32);
        });
        this.g(0, "SEQEND");
        this.g(8, esc(this.layer(L)));
    }
    save(path) {
        const h = [];
        const g = (c, v) => h.push(String(c), String(v));
        g(0, "SECTION");
        g(2, "HEADER");
        g(9, "$ACADVER");
        g(1, "AC1009");
        g(9, "$DWGCODEPAGE");
        g(3, "ANSI_950");
        g(9, "$INSUNITS");
        g(70, this.insUnits);
        g(0, "ENDSEC");
        g(0, "SECTION");
        g(2, "TABLES");
        g(0, "TABLE");
        g(2, "LTYPE");
        g(70, 1);
        g(0, "LTYPE");
        g(2, "CONTINUOUS");
        g(70, 0);
        g(3, "Solid line");
        g(72, 65);
        g(73, 0);
        g(40, "0.0");
        g(0, "ENDTAB");
        g(0, "TABLE");
        g(2, "LAYER");
        g(70, this.layers.size + 1);
        const all = new Map([["0", 7], ...this.layers]);
        for (const [n, c] of all) {
            g(0, "LAYER");
            g(2, esc(n));
            g(70, 0);
            g(62, c);
            g(6, "CONTINUOUS");
        }
        g(0, "ENDTAB");
        g(0, "ENDSEC");
        g(0, "SECTION");
        g(2, "ENTITIES");
        const tail = ["0", "ENDSEC", "0", "EOF"];
        writeFileSync(path, [...h, ...this.out, ...tail].join("\r\n") + "\r\n", "latin1");
    }
}
//# sourceMappingURL=dxfWriter.js.map