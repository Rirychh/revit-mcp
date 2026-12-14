// Revit MCP — © 2026 Rita (Rirychh)
// https://github.com/Rirychh/revit-mcp
// SPDX-License-Identifier: MIT
/** 3dm ⇄ DXF 轉換（services/rhino.ts 讀寫、services/dxfWriter.ts 寫 R12、services/dxfReader.ts 讀 DXF）。 */
import { writeFileSync } from "node:fs";
import { rhino, walk, segments, segExact, arcCR, unitsOf, layerNames, isCurve } from "./rhino.js";
import { DxfR12, nearestAci, aciToRgb } from "./dxfWriter.js";
import { val, num, vertices, closedFlag, textOf } from "./dxfReader.js";
/* eslint-disable @typescript-eslint/no-explicit-any */
const UNIT_TO_INS = { None: 0, Inches: 1, Feet: 2, Millimeters: 4, Centimeters: 5, Meters: 6, Decimeters: 14 };
const INS_TO_UNIT = { 0: "None", 1: "Inches", 2: "Feet", 4: "Millimeters", 5: "Centimeters", 6: "Meters", 14: "Decimeters" };
const TEXT_H = { Millimeters: 250, Centimeters: 25, Meters: 0.25, Decimeters: 2.5, Inches: 10, Feet: 0.8 };
/** 一條曲線寫成 DXF：單一直線→LINE、單一水平弧→ARC／CIRCLE、其餘→POLYLINE（水平時弧段用凸度精確表示）。 */
function writeCurve(w, L, s, closed, stats) {
    if (!s.length)
        return;
    if (!segExact(s))
        stats.approx++;
    const flat = (q) => Math.abs((q[2] ?? 0) - (firstPt(s)[2] ?? 0)) < 1e-6;
    const allFlat = s.every((x) => x.kind === "pts" ? x.pts.every(flat) : flat(x.a) && flat(x.b) && (x.kind !== "arc" || flat(x.m)));
    if (s.length === 1 && s[0].kind === "line")
        return w.line(L, s[0].a, s[0].b);
    if (s.length === 1 && s[0].kind === "arc" && allFlat) {
        const x = s[0], { c, r } = arcCR(x.a, x.m, x.b, x.sweep);
        if (c && Number.isFinite(r)) {
            if (Math.abs(x.sweep) >= 2 * Math.PI - 1e-9)
                return w.circle(L, c, r);
            const ccw = ((x.m[0] - x.a[0]) * (x.b[1] - x.m[1]) - (x.m[1] - x.a[1]) * (x.b[0] - x.m[0])) > 0;
            const ang = (q) => (Math.atan2(q[1] - c[1], q[0] - c[0]) * 180) / Math.PI;
            return ccw ? w.arc(L, c, r, ang(x.a), ang(x.b)) : w.arc(L, c, r, ang(x.b), ang(x.a));
        }
    }
    const pts = [], bul = [];
    for (const x of s) {
        if (x.kind === "line") {
            pts.push(x.a);
            bul.push(0);
        }
        else if (x.kind === "arc" && allFlat) {
            const ccw = ((x.m[0] - x.a[0]) * (x.b[1] - x.m[1]) - (x.m[1] - x.a[1]) * (x.b[0] - x.m[0])) > 0;
            pts.push(x.a);
            bul.push((ccw ? 1 : -1) * Math.tan(Math.abs(x.sweep) / 4));
        }
        else if (x.kind === "arc") {
            // 非水平的弧：取樣（3D 聚合線不能帶凸度）
            const { c } = arcCR(x.a, x.m, x.b, x.sweep);
            const n = Math.max(8, Math.ceil((Math.abs(x.sweep) / (2 * Math.PI)) * 72));
            for (let i = 0; i < n; i++) {
                pts.push(i === 0 ? x.a : slerp(x, c, i / n));
                bul.push(0);
            }
            stats.approx++;
        }
        else {
            for (const q of x.pts.slice(0, -1)) {
                pts.push(q);
                bul.push(0);
            }
        }
    }
    const lastSeg = s[s.length - 1];
    const end = lastSeg.kind === "pts" ? lastSeg.pts[lastSeg.pts.length - 1] : lastSeg.b;
    if (!closed) {
        pts.push(end);
        bul.push(0);
    }
    w.polyline(L, pts, allFlat ? bul : null, closed, !allFlat);
}
const firstPt = (s) => (s[0].kind === "pts" ? s[0].pts[0] : s[0].a);
function slerp(x, c, t) {
    if (!c)
        return x.a;
    // 以 a→m→b 三點決定的圓上，依參數 t 內插（二次有理近似足夠作為取樣）
    const ang = Math.abs(x.sweep) * t, u = x.a.map((v, i) => v - c[i]), mm = x.m.map((v, i) => v - c[i]);
    const r = Math.hypot(u[0], u[1], u[2]);
    const ux = u.map((v) => v / r);
    const n = [ux[1] * mm[2] - ux[2] * mm[1], ux[2] * mm[0] - ux[0] * mm[2], ux[0] * mm[1] - ux[1] * mm[0]];
    const nl = Math.hypot(n[0], n[1], n[2]) || 1, nn = n.map((v) => v / nl);
    const uy = [nn[1] * ux[2] - nn[2] * ux[1], nn[2] * ux[0] - nn[0] * ux[2], nn[0] * ux[1] - nn[1] * ux[0]];
    return [0, 1, 2].map((i) => c[i] + r * (Math.cos(ang) * ux[i] + Math.sin(ang) * uy[i]));
}
/** 3dm → DXF R12。圖塊展開到實際位置；實體依 solids 輸出邊線、網格或略過。 */
export async function rhinoToDxf(doc, out, o) {
    const rh = await rhino();
    const units = unitsOf(rh, doc);
    const w = new DxfR12(UNIT_TO_INS[units] ?? 0);
    const ls = doc.layers();
    for (let i = 0; i < ls.count; i++) {
        const l = ls.get(i), c = l.color;
        w.layer(l.fullPath || l.name, nearestAci(c.r, c.g, c.b));
    }
    const th = o.textHeight ?? TEXT_H[units] ?? 2.5;
    const stats = { approx: 0, skipped: {}, solidsWithoutMesh: 0, written: 0 };
    const skip = (t) => { stats.skipped[t] = (stats.skipped[t] ?? 0) + 1; };
    const mesh = (L, m) => {
        const v = m.vertices(), fl = m.faces();
        for (let i = 0; i < fl.count; i++) {
            const f = fl.get(i);
            const q = [v.get(f[0]), v.get(f[1]), v.get(f[2])];
            if (f[3] !== f[2])
                q.push(v.get(f[3]));
            w.face(L, q);
        }
    };
    const brepEdges = (L, b) => {
        const e = b.edges();
        for (let i = 0; i < e.count; i++)
            writeCurve(w, L, segments(rh, e.get(i)), false, stats);
    };
    walk(rh, doc, true, ({ geom, type, layer }) => {
        if (o.layers && !o.layers(layer))
            return;
        if (!geom)
            return skip(type);
        stats.written++;
        if (isCurve(type))
            return writeCurve(w, layer, segments(rh, geom), Boolean(geom.isClosed) && type !== "LineCurve", stats);
        if (type === "Point")
            return w.point(layer, geom.location);
        if (type === "TextDot")
            return w.text(layer, geom.point, th, geom.text);
        if (type === "Mesh") {
            if (o.meshes)
                return mesh(layer, geom);
            stats.written--;
            return skip(type);
        }
        if (type === "Extrusion" || type === "Brep") {
            if (o.solids === "skip") {
                stats.written--;
                return skip(type);
            }
            if (o.solids === "mesh") {
                const m = type === "Extrusion" ? geom.getMesh(rh.MeshType.Any) : null;
                if (m)
                    return mesh(layer, m);
                if (type === "Brep") {
                    const fs = geom.faces();
                    let any = false;
                    for (let i = 0; i < fs.count; i++) {
                        const fm = fs.get(i).getMesh?.(rh.MeshType.Any);
                        if (fm) {
                            mesh(layer, fm);
                            any = true;
                        }
                    }
                    if (any)
                        return;
                }
                stats.solidsWithoutMesh++; // 檔案裡沒有存顯示網格，改輸出邊線
            }
            const b = type === "Extrusion" ? geom.toBrep(true) : geom;
            if (b)
                return brepEdges(layer, b);
        }
        stats.written--;
        skip(type);
    });
    w.save(out);
    return { units, entities: w.counts, ...stats };
}
/** DXF（已讀入的 DxfDoc）→ 3dm。圖塊保留為 Rhino 圖塊定義＋引用。 */
export async function dxfToRhino(d, out, opt) {
    const rh = await rhino();
    const doc = new rh.File3dm();
    const unit = INS_TO_UNIT[d.insUnits] ?? "None";
    doc.settings().modelUnitSystem = rh.UnitSystem[unit];
    const layerIdx = new Map();
    const layerOf = (name) => {
        let i = layerIdx.get(name);
        if (i == null) {
            const L = new rh.Layer();
            L.name = name.replace(/::/g, "_") || "0";
            const [r, g, b] = aciToRgb(d.layerColors.get(name) ?? 7);
            L.color = { r, g, b, a: 255 };
            const idx = doc.layers().add(L);
            layerIdx.set(name, idx);
            return idx;
        }
        return i;
    };
    for (const n of d.layers)
        layerOf(n);
    const attr = (layer) => { const a = new rh.ObjectAttributes(); a.layerIndex = layerOf(layer); return a; };
    const stats = { objects: 0, blocks: 0, blockRefs: 0, skipped: {} };
    const skip = (t) => { stats.skipped[t] = (stats.skipped[t] ?? 0) + 1; };
    const idefIds = new Map();
    const toGeoms = (e, depth) => {
        const ocs = num(e, 230, 1) < 0; // 鏡射的 OCS（法向 -Z）：x、z 反向
        const P = (x, y, z) => (ocs ? [-x, y, -z] : [x, y, z]);
        switch (e.type) {
            case "LINE": return [new rh.LineCurve([num(e, 10), num(e, 20), num(e, 30)], [num(e, 11), num(e, 21), num(e, 31)])];
            case "POINT": return [new rh.Point([num(e, 10), num(e, 20), num(e, 30)])];
            case "CIRCLE": {
                const c = P(num(e, 10), num(e, 20), num(e, 30));
                return [arcNurbs(rh, c, num(e, 40), 0, 2 * Math.PI)];
            }
            case "ARC": {
                let a0 = (num(e, 50) * Math.PI) / 180, a1 = (num(e, 51) * Math.PI) / 180;
                if (ocs)
                    [a0, a1] = [Math.PI - a1, Math.PI - a0];
                while (a1 <= a0)
                    a1 += 2 * Math.PI;
                return [arcNurbs(rh, P(num(e, 10), num(e, 20), num(e, 30)), num(e, 40), a0, a1)];
            }
            case "LWPOLYLINE":
            case "POLYLINE": {
                const is3d = e.type === "POLYLINE" && (num(e, 70) & 8) === 8;
                if (e.type === "POLYLINE" && (num(e, 70) & (16 | 64))) {
                    skip("POLYLINE(網格)");
                    return [];
                }
                const z = e.type === "LWPOLYLINE" ? num(e, 38) : num(e, 30);
                const vs = is3d
                    ? (e.sub ?? []).filter((s) => s.type === "VERTEX").map((s) => ({ x: num(s, 10), y: num(s, 20), z: num(s, 30), b: 0 }))
                    : vertices(e).map((v) => ({ x: v.x, y: v.y, z, b: v.b }));
                if (vs.length < 2)
                    return [];
                const pts = vs.map((v) => P(v.x, v.y, v.z));
                const bul = vs.map((v) => (ocs ? -v.b : v.b));
                const closed = closedFlag(e);
                if (!bul.some((b) => b)) {
                    const pl = new rh.Polyline();
                    for (const q of pts)
                        pl.add(q[0], q[1], q[2]);
                    if (closed)
                        pl.add(pts[0][0], pts[0][1], pts[0][2]);
                    return [new rh.PolylineCurve(pl)];
                }
                const pc = new rh.PolyCurve();
                const n = closed ? pts.length : pts.length - 1;
                for (let k = 0; k < n; k++) {
                    const a = pts[k], b = pts[(k + 1) % pts.length];
                    if (!bul[k])
                        pc.appendLine(new rh.Line(a, b));
                    else
                        pc.appendCurve(bulgeNurbs(rh, a, b, bul[k]));
                }
                return [pc];
            }
            case "ELLIPSE": {
                const c = [num(e, 10), num(e, 20), num(e, 30)], mx = [num(e, 11), num(e, 21)], ratio = num(e, 40, 1);
                let t0 = num(e, 41, 0), t1 = num(e, 42, 2 * Math.PI);
                while (t1 <= t0)
                    t1 += 2 * Math.PI;
                const a = Math.hypot(mx[0], mx[1]), rot = Math.atan2(mx[1], mx[0]), n = 96;
                const pl = new rh.Polyline();
                for (let i = 0; i <= n; i++) {
                    const t = t0 + ((t1 - t0) * i) / n, x = a * Math.cos(t), y = a * ratio * Math.sin(t);
                    const q = P(c[0] + x * Math.cos(rot) - y * Math.sin(rot), c[1] + x * Math.sin(rot) + y * Math.cos(rot), c[2]);
                    pl.add(q[0], q[1], q[2]);
                }
                return [new rh.PolylineCurve(pl)];
            }
            case "SPLINE": return splineNurbs(rh, e);
            case "TEXT":
            case "MTEXT":
            case "ATTRIB": {
                const t = textOf(e);
                if (!t)
                    return [];
                return [new rh.TextDot(t, P(num(e, 10), num(e, 20), num(e, 30)))];
            }
            case "3DFACE":
            case "SOLID": {
                const m = new rh.Mesh(), q = [0, 1, 2, 3].map((i) => [num(e, 10 + i), num(e, 20 + i), num(e, 30 + i)]);
                q.forEach((p) => m.vertices().add(p[0], p[1], p[2]));
                if (e.type === "SOLID")
                    m.faces().addQuadFace(0, 1, 3, 2);
                else if (q[2].every((v, i) => v === q[3][i]))
                    m.faces().addTriFace(0, 1, 2);
                else
                    m.faces().addQuadFace(0, 1, 2, 3);
                return [m];
            }
            default:
                skip(e.type);
                return [];
        }
    };
    /** 圖塊插入的變換：T(插入點)·Rz(旋轉)·S(比例)·T(-基準點)，鏡射 OCS 再左乘 diag(-1,1,-1)。 */
    const insertXf = (e, base) => {
        const sx = num(e, 41, 1), sy = num(e, 42, 1), sz = num(e, 43, 1), a = (num(e, 50) * Math.PI) / 180;
        const ocs = num(e, 230, 1) < 0, fx = ocs ? -1 : 1, fz = ocs ? -1 : 1;
        const c = Math.cos(a), s = Math.sin(a);
        const ix = num(e, 10), iy = num(e, 20), iz = num(e, 30);
        const m = rh.Transform.identity();
        m.m00 = fx * c * sx;
        m.m01 = fx * -s * sy;
        m.m02 = 0;
        m.m03 = fx * (ix - (c * sx * base[0] - s * sy * base[1]));
        m.m10 = s * sx;
        m.m11 = c * sy;
        m.m12 = 0;
        m.m13 = iy - (s * sx * base[0] + c * sy * base[1]);
        m.m20 = 0;
        m.m21 = 0;
        m.m22 = fz * sz;
        m.m23 = fz * (iz - sz * base[2]);
        return m;
    };
    /** 圖塊定義（第一次用到時建立）；定義內的巢狀圖塊展開成幾何，基準點移到原點。 */
    const defineBlock = (name) => {
        if (idefIds.has(name))
            return idefIds.get(name);
        const ents = d.blocks.get(name);
        if (!ents)
            return null;
        const base = d.blockBase.get(name) ?? [0, 0, 0];
        const geoms = [], attrs = [];
        const add = (ee, xf, depth) => {
            if (ee.type === "INSERT") {
                if (depth > 8)
                    return;
                const sub = d.blocks.get(val(ee, 2)?.trim() ?? "");
                if (!sub)
                    return;
                const sbase = d.blockBase.get(val(ee, 2).trim()) ?? [0, 0, 0];
                const xf2 = rh.Transform.multiply(xf, insertXf(ee, sbase));
                for (const s of sub)
                    add(s, xf2, depth + 1);
                return;
            }
            if (ee.type === "ATTDEF")
                return; // 屬性定義只是欄位樣板
            for (const g of toGeoms(ee, depth)) {
                g.transform(xf);
                geoms.push(g);
                attrs.push(attr(ee.layer));
            }
        };
        const toOrigin = rh.Transform.translationXYZ(-base[0], -base[1], -base[2]);
        for (const ee of ents)
            add(ee, toOrigin, 0);
        if (!geoms.length) {
            idefIds.set(name, "");
            return "";
        }
        const idx = doc.instanceDefinitions().add(name.replace(/^\*/, "_"), "", "", "", [0, 0, 0], geoms, attrs);
        const id = doc.instanceDefinitions().get(idx)?.id ?? "";
        idefIds.set(name, id);
        stats.blocks++;
        return id;
    };
    for (const e of d.entities) {
        if (e.paper) {
            skip("圖紙空間");
            continue;
        }
        if (e.type === "INSERT") {
            const name = val(e, 2)?.trim() ?? "";
            const base = d.blockBase.get(name) ?? [0, 0, 0];
            if (opt.explodeBlocks) {
                const ents = d.blocks.get(name) ?? [];
                const xf = insertXf(e, base);
                for (const ee of ents)
                    if (ee.type !== "INSERT" && ee.type !== "ATTDEF")
                        for (const g of toGeoms(ee, 1)) {
                            g.transform(xf);
                            doc.objects().add(g, attr(ee.layer));
                            stats.objects++;
                        }
            }
            else {
                const id = defineBlock(name);
                if (id) {
                    doc.objects().addInstanceObject(new rh.InstanceReference(id, insertXf(e, [0, 0, 0])), attr(e.layer));
                    stats.blockRefs++;
                }
                else
                    skip("空圖塊");
            }
            for (const a of e.sub ?? [])
                for (const g of toGeoms(a, 0)) {
                    doc.objects().add(g, attr(a.layer));
                    stats.objects++;
                } // 屬性值
            continue;
        }
        for (const g of toGeoms(e, 0)) {
            doc.objects().add(g, attr(e.layer));
            stats.objects++;
        }
    }
    const wo = new rh.File3dmWriteOptions();
    wo.version = opt.version;
    writeFileSync(out, doc.toByteArrayOptions(wo));
    const result = { units: unit, layers: layerIdx.size, ...stats };
    doc.delete?.();
    return result;
}
// ── 曲線建構 ─────────────────────────────────────────────────────────────────
/** 圓弧的有理二次 NURBS（每段 ≤ 90°），與真圓弧完全一致。a0→a1 逆時針（弧度）。 */
export function arcNurbs(rh, c, r, a0, a1) {
    const sweep = a1 - a0, n = Math.max(1, Math.ceil(Math.abs(sweep) / (Math.PI / 2) - 1e-9)), dt = sweep / n;
    const w = Math.cos(dt / 2);
    const crv = new rh.NurbsCurve(3, true, 3, 2 * n + 1);
    const P = crv.points();
    for (let i = 0; i <= n; i++) {
        const t = a0 + dt * i;
        P.set(2 * i, [c[0] + r * Math.cos(t), c[1] + r * Math.sin(t), c[2], 1]);
        if (i < n) {
            const tm = t + dt / 2, rm = r / w;
            P.set(2 * i + 1, [(c[0] + rm * Math.cos(tm)) * w, (c[1] + rm * Math.sin(tm)) * w, c[2] * w, w]);
        }
    }
    const K = crv.knots();
    for (let i = 0; i <= n; i++) {
        K.set(2 * i, i);
        K.set(2 * i + 1, i);
    }
    return crv;
}
/** 聚合線凸度段 → 圓弧 NURBS。bulge = tan(θ/4)，正值逆時針。 */
export function bulgeNurbs(rh, a, b, bulge) {
    const th = 4 * Math.atan(bulge), chord = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const r = chord / (2 * Math.sin(Math.abs(th) / 2));
    const mx = (a[0] + b[0]) / 2, my = (a[1] + b[1]) / 2;
    const h = r * Math.cos(Math.abs(th) / 2); // 圓心到弦中點距離
    const ux = (b[0] - a[0]) / chord, uy = (b[1] - a[1]) / chord;
    const side = bulge > 0 ? 1 : -1; // 大於半圓時 h 為負值，圓心自動落到另一側
    const c = [mx - uy * h * side, my + ux * h * side, a[2] ?? 0];
    let a0 = Math.atan2(a[1] - c[1], a[0] - c[0]), a1 = Math.atan2(b[1] - c[1], b[0] - c[0]);
    if (bulge > 0) {
        while (a1 <= a0)
            a1 += 2 * Math.PI;
        return arcNurbs(rh, c, r, a0, a1);
    }
    while (a0 <= a1)
        a0 += 2 * Math.PI; // 順時針：反過來建再翻轉
    const crv = arcNurbs(rh, c, r, a1, a0);
    crv.reverse();
    return crv;
}
/** SPLINE → NURBS（有控制點與節點向量時精確轉換；只有擬合點時用折線）。 */
function splineNurbs(rh, e) {
    const deg = num(e, 71, 3), ctrl = [], knots = [], weights = [];
    for (const [c, v] of e.g) {
        if (c === 10)
            ctrl.push([Number(v), 0, 0]);
        else if (c === 20 && ctrl.length)
            ctrl[ctrl.length - 1][1] = Number(v);
        else if (c === 30 && ctrl.length)
            ctrl[ctrl.length - 1][2] = Number(v);
        else if (c === 40)
            knots.push(Number(v));
        else if (c === 41)
            weights.push(Number(v));
    }
    if (ctrl.length > deg && knots.length === ctrl.length + deg + 1) {
        const rational = weights.length === ctrl.length && weights.some((w) => w !== 1);
        const crv = new rh.NurbsCurve(3, rational, deg + 1, ctrl.length);
        ctrl.forEach((p, i) => { const w = rational ? weights[i] : 1; crv.points().set(i, [p[0] * w, p[1] * w, p[2] * w, w]); });
        knots.slice(1, -1).forEach((k, i) => crv.knots().set(i, k)); // Rhino 不存首尾多餘節點
        return [crv];
    }
    const fit = [];
    for (const [c, v] of e.g) {
        if (c === 11)
            fit.push([Number(v), 0, 0]);
        else if (c === 21 && fit.length)
            fit[fit.length - 1][1] = Number(v);
        else if (c === 31 && fit.length)
            fit[fit.length - 1][2] = Number(v);
    }
    const pts = fit.length >= 2 ? fit : ctrl;
    if (pts.length < 2)
        return [];
    const pl = new rh.Polyline();
    for (const p of pts)
        pl.add(p[0], p[1], p[2]);
    return [new rh.PolylineCurve(pl)];
}
export { layerNames };
//# sourceMappingURL=rhinoConvert.js.map