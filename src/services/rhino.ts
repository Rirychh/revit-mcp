// Revit MCP — © 2026 Rita (Rirychh)
// https://github.com/Rirychh/revit-mcp
// SPDX-License-Identifier: MIT
/**
 * Rhino .3dm 讀寫（McNeel 官方 rhino3dm，MIT），不需要開 Rhino。
 * - 讀：圖層、物件、曲線長度、封閉面積、圖塊、文字點
 * - 3dm → DXF（R12，相容性最高；中文以 \U+XXXX 寫入）
 * - DXF／DWG → 3dm（圖層、顏色、圖塊保留為 Rhino 圖塊；圓弧用有理 NURBS 精確表示）
 */
import { readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";

/* eslint-disable @typescript-eslint/no-explicit-any */
type RH = any;
let rhPromise: Promise<RH> | null = null;

export function rhino(): Promise<RH> {
  if (!rhPromise) rhPromise = (async () => {
    let init: any;
    try { init = createRequire(import.meta.url)("rhino3dm"); }
    catch { throw new Error("沒有安裝 rhino3dm 套件（在 revit-mcp 資料夾執行 npm install）。"); }
    return await (init.default ?? init)();
  })();
  return rhPromise;
}

export type P3 = [number, number, number];
const dist = (a: number[], b: number[]) => Math.hypot(a[0] - b[0], a[1] - b[1], (a[2] ?? 0) - (b[2] ?? 0));

const cache = new Map<string, any>();
export async function open3dm(path: string): Promise<{ rh: RH; doc: any; ms: number; cached: boolean }> {
  const rh = await rhino();
  const st = statSync(path);
  const key = `${path}|${st.mtimeMs}|${st.size}`;
  const hit = cache.get(key);
  if (hit) return { rh, doc: hit, ms: 0, cached: true };
  const t0 = Date.now();
  const doc = rh.File3dm.fromByteArray(new Uint8Array(readFileSync(path)));
  if (!doc) {
    const mb = Math.round(st.size / 1048576);
    throw new Error(mb > 300
      ? `讀不到這個 3dm（${mb} MB）。rhino3dm 在記憶體內整檔讀取，這個大小可能超過上限（實測 258 MB 可讀、445 MB 不行）；可在 Rhino 用「SaveSmall」（不存顯示網格）另存或拆檔後再試。`
      : "讀不到這個 3dm（檔案損毀，或版本比 rhino3dm 支援的還新）。");
  }
  for (const [k, d] of cache) { cache.delete(k); try { d.delete?.(); } catch { /* */ } }   // 只留一個，wasm 記憶體有限
  cache.set(key, doc);
  return { rh, doc, ms: Date.now() - t0, cached: false };
}

export function unitsOf(rh: RH, doc: any): string {
  const us = doc.settings().modelUnitSystem;
  return Object.keys(rh.UnitSystem).find((k) => k !== "values" && k !== "argCount" && rh.UnitSystem[k] === us) ?? String(us?.value ?? "?");
}

export function layerNames(doc: any): string[] {
  const t = doc.layers(), out: string[] = [];
  for (let i = 0; i < t.count; i++) { const l = t.get(i); out.push(l.fullPath || l.name); }
  return out;
}

/** 曲線拆成可直接輸出的段落：直線、弧（三點＋掃掠角）、取樣點列。 */
export type Seg = { kind: "line"; a: number[]; b: number[] } | { kind: "arc"; a: number[]; m: number[]; b: number[]; sweep: number }
  | { kind: "pts"; pts: number[][] };

export function segments(rh: RH, c: any, depth = 0): Seg[] {
  const kind = c?.constructor?.name;
  if (kind === "LineCurve") return [{ kind: "line", a: c.pointAtStart, b: c.pointAtEnd }];
  if (kind === "PolylineCurve") {
    const out: Seg[] = [];
    for (let i = 0; i + 1 < c.pointCount; i++) out.push({ kind: "line", a: c.point(i), b: c.point(i + 1) });
    return out;
  }
  if (kind === "ArcCurve") {
    const d = c.domain;
    return [{ kind: "arc", a: c.pointAtStart, m: c.pointAt((d[0] + d[1]) / 2), b: c.pointAtEnd, sweep: c.angleRadians }];
  }
  if (kind === "PolyCurve" && depth < 8) {
    const out: Seg[] = [];
    for (let i = 0; i < c.segmentCount; i++) out.push(...segments(rh, c.segmentCurve(i), depth + 1));
    return out;
  }
  if (typeof c.isLinear === "function" && c.isLinear()) return [{ kind: "line", a: c.pointAtStart, b: c.pointAtEnd }];
  if (typeof c.isArc === "function" && c.isArc()) {
    // NURBS 形式的圓弧／圓（例如 DXF 轉進來的有理 NURBS）：仍以弧精確計算
    const d = c.domain, a = c.pointAtStart, b = c.pointAtEnd, m = c.pointAt((d[0] + d[1]) / 2);
    if (c.isClosed) return [{ kind: "arc", a, m, b, sweep: 2 * Math.PI }];
    const cc = circumCenter(a, m, b);
    if (cc) {
      const ang = (p: number[], q: number[]) => { const u = sub(p, cc), v = sub(q, cc); return Math.atan2(norm(cross(u, v)), dot(u, v)); };
      return [{ kind: "arc", a, m, b, sweep: ang(a, m) + ang(m, b) }];
    }
  }
  // 其他（NURBS、邊線等）：依跨距數取樣
  const d = c.domain, spans = Math.max(1, c.spanCount ?? 1), deg = c.degree ?? 3;
  const n = Math.min(2000, Math.max(32, spans * (deg > 1 ? 16 : 1)));
  const pts: number[][] = [];
  for (let i = 0; i <= n; i++) pts.push(c.pointAt(d[0] + ((d[1] - d[0]) * i) / n));
  return [{ kind: "pts", pts }];
}


const FULL = (sweep: number) => Math.abs(sweep) >= 2 * Math.PI - 1e-9;
/** 弧的圓心與半徑；整圓的起終點重合，改用起點與半程點（直徑兩端）。 */
export function arcCR(a: number[], m: number[], b: number[], sweep: number): { c: number[] | null; r: number } {
  if (FULL(sweep)) return { c: [(a[0] + m[0]) / 2, (a[1] + m[1]) / 2, ((a[2] ?? 0) + (m[2] ?? 0)) / 2], r: dist(a, m) / 2 };
  return { c: circumCenter(a, m, b), r: circumRadius(a, m, b) };
}

export const segExact = (s: Seg[]) => s.every((x) => x.kind !== "pts");

export function segLength(s: Seg[]): number {
  let L = 0;
  for (const x of s) {
    if (x.kind === "line") L += dist(x.a, x.b);
    else if (x.kind === "arc") L += Math.abs(x.sweep) * arcCR(x.a, x.m, x.b, x.sweep).r;
    else for (let i = 0; i + 1 < x.pts.length; i++) L += dist(x.pts[i], x.pts[i + 1]);
  }
  return L;
}

function circumRadius(a: number[], m: number[], b: number[]): number {
  const A = dist(m, b), B = dist(a, b), C = dist(a, m);
  const s = (A + B + C) / 2, area = Math.sqrt(Math.max(0, s * (s - A) * (s - B) * (s - C)));
  return area > 0 ? (A * B * C) / (4 * area) : Infinity;
}

/** 弧取樣點（含起點，不含終點）。 */
export function arcPoints(a: number[], m: number[], b: number[], sweep: number, n = 0): number[][] {
  const { c } = arcCR(a, m, b, sweep);
  if (!c) return [a, m];
  const steps = n || Math.max(4, Math.ceil((Math.abs(sweep) / (Math.PI * 2)) * 72));
  // 用 a→m→b 所在平面旋轉
  const u = sub(a, c), r = norm(u);
  // 平面法向：用 a、m 與「a 往前一點」的方向；整圓時 a=b，改用 a、m 加圓上第三點無法取得，退回 Z 軸
  let nn = normalize(cross(sub(a, c), sub(m, c)));
  if (norm(cross(sub(a, c), sub(m, c))) < 1e-9 * r * r) nn = [0, 0, 1];
  const sgn = 1;
  const ux = normalize(u), uy = cross(nn, ux);
  const out: number[][] = [];
  for (let i = 0; i < steps; i++) {
    const t = (sgn * Math.abs(sweep) * i) / steps;
    out.push([c[0] + r * (Math.cos(t) * ux[0] + Math.sin(t) * uy[0]), c[1] + r * (Math.cos(t) * ux[1] + Math.sin(t) * uy[1]), c[2] + r * (Math.cos(t) * ux[2] + Math.sin(t) * uy[2])]);
  }
  return out;
}
const sub = (a: number[], b: number[]) => [a[0] - b[0], a[1] - b[1], (a[2] ?? 0) - (b[2] ?? 0)];
const dot = (a: number[], b: number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: number[], b: number[]) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a: number[]) => Math.hypot(a[0], a[1], a[2]);
const normalize = (a: number[]) => { const n = norm(a) || 1; return [a[0] / n, a[1] / n, a[2] / n]; };
export function circumCenter(a: number[], m: number[], b: number[]): number[] | null {
  const ab = sub(b, a), am = sub(m, a), n = cross(am, ab), nn = dot(n, n);
  if (nn < 1e-18) return null;
  const t1 = cross(n, am).map((v) => v * dot(ab, ab)), t2 = cross(ab, n).map((v) => v * dot(am, am));
  return [a[0] + (t1[0] + t2[0]) / (2 * nn), a[1] + (t1[1] + t2[1]) / (2 * nn), a[2] + (t1[2] + t2[2]) / (2 * nn)];
}

/** 段落展成點列（封閉時不重複起點）。 */
export function segPoints(s: Seg[]): number[][] {
  const out: number[][] = [];
  for (const x of s) {
    if (x.kind === "line") out.push(x.a);
    else if (x.kind === "arc") out.push(...arcPoints(x.a, x.m, x.b, x.sweep));
    else out.push(...x.pts.slice(0, -1));
  }
  const last = s[s.length - 1];
  if (last) out.push(last.kind === "pts" ? last.pts[last.pts.length - 1] : last.b);
  return out;
}

/**
 * 封閉平面曲線面積：頂點多邊形用 Newell 法（任何平面方向都適用），
 * 弧段再精確加減弓形面積（弧往外凸加、往內凹減）。取樣段（NURBS）的誤差隨取樣密度。
 */
export function closedArea(s: Seg[]): number {
  const p: number[][] = [];
  for (const x of s) { if (x.kind === "pts") p.push(...x.pts.slice(0, -1)); else p.push(x.a); }
  if (s.length === 1 && s[0].kind === "arc" && FULL(s[0].sweep)) {        // 整圓
    const { r } = arcCR(s[0].a, s[0].m, s[0].b, s[0].sweep);
    return Math.PI * r * r;
  }
  let N = [0, 0, 0];
  for (let i = 0; i < p.length; i++) {
    const a = p[i], b = p[(i + 1) % p.length];
    N = [N[0] + (a[1] - b[1]) * ((a[2] ?? 0) + (b[2] ?? 0)), N[1] + ((a[2] ?? 0) - (b[2] ?? 0)) * (a[0] + b[0]), N[2] + (a[0] - b[0]) * (a[1] + b[1])];
  }
  let area = norm(N) / 2;
  const n = area > 1e-12 ? normalize(N) : null;
  for (const x of s) {
    if (x.kind !== "arc") continue;
    const r = arcCR(x.a, x.m, x.b, x.sweep).r, th = Math.abs(x.sweep);
    if (!Number.isFinite(r)) continue;
    const seg = (r * r / 2) * (th - Math.sin(th));
    const nn = n ?? normalize(cross(sub(x.b, x.a), sub(x.m, x.a)));
    const side = dot(cross(sub(x.b, x.a), sub(x.m, x.a)), nn);
    area += n ? (side < 0 ? seg : -seg) : seg;
  }
  return Math.abs(area);
}

// ── 走訪模型物件 ─────────────────────────────────────────────────────────────
export type Visit = { geom: any; type: string; layer: string; blockPath?: string[] };

/**
 * 逐一走訪模型空間的物件。explode=true 時圖塊展開成實際位置的幾何（巢狀最多 8 層），
 * 否則圖塊以 InstanceReference 回報一次。圖塊定義內的物件本身不算模型物件。
 */
export function walk(rh: RH, doc: any, explode: boolean, cb: (v: Visit) => void): void {
  const objs = doc.objects(), layers = layerNames(doc), idefs = doc.instanceDefinitions();
  const visit = (o: any, xf: any, path: string[], depth: number) => {
    const attrs = o.attributes(), g0 = o.geometry();
    const layer = layers[attrs.layerIndex] ?? "?";
    const type = g0?.constructor?.name ?? "?";
    if (type === "InstanceReference" && explode && depth < 8) {
      const def = idefs.findId(g0.parentIdefId);
      if (!def) return;
      const xf2 = xf ? rh.Transform.multiply(xf, g0.xform) : g0.xform;
      for (const id of def.getObjectIds()) { const child = objs.findId(id); if (child) visit(child, xf2, [...path, def.name], depth + 1); }
      return;
    }
    let geom = g0;
    if (xf && geom) { geom = g0.duplicate(); geom.transform(xf); }
    cb({ geom, type, layer, blockPath: path.length ? path : undefined });
  };
  for (let i = 0; i < objs.count; i++) {
    const o = objs.get(i);
    const a = o.attributes();
    if (a.isInstanceDefinitionObject) continue;
    visit(o, null, [], 0);
  }
}

export const CURVES = new Set(["LineCurve", "PolylineCurve", "ArcCurve", "PolyCurve", "NurbsCurve", "Curve", "CurveProxy"]);
export const isCurve = (t: string) => CURVES.has(t);

export function blockName(doc: any, g: any): string {
  const d = doc.instanceDefinitions().findId(g.parentIdefId);
  return d?.name ?? "?";
}
