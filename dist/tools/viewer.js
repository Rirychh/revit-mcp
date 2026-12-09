// Revit MCP — © 2026 Rita (Rirychh)
// https://github.com/Rirychh/revit-mcp
// SPDX-License-Identifier: MIT
import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { revitRequest } from "../services/revitClient.js";
/**
 * revit_export_viewer：把模型匯出成一頁網頁 3D 檢視器（參考 BIG BIM AI 大師班的「從 Revit 開 HTML 檢視器」）。
 * add-in（/export/viewer-mesh）寫 model.json；這裡產生 index.html 並把資料內嵌進去，
 * 雙擊就能開，不用架伺服器。three.js 從 cdn.jsdelivr.net 載入（開啟時需要網路）。
 * 檢視器：旋轉／平移／縮放、點元件看參數、依品類開關、搜尋 id 或參數值。
 */
const stamp = () => {
    const d = new Date(), p = (n) => String(n).padStart(2, "0");
    return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
};
export function registerViewerTools(server) {
    server.registerTool("revit_export_viewer", {
        title: "Export a web 3D viewer",
        description: `把模型（或某個 3D 視圖看得到的元件）匯出成單一網頁 3D 檢視器，點元件可看參數，可依品類開關、搜尋 id／參數值。唯讀，不改模型。
- viewId：3D 視圖 id，只輸出該視圖看得到的元件（可先用剖面框或隱藏縮小範圍）。省略時用 categories 或常見實體品類。
- parameters：每個元件附哪些參數；省略時附有值的實例參數（每件最多 40 個）。
- maxTriangles：三角形上限（預設 80 萬），超過時只輸出前面的元件並回報 truncated。
- 輸出到 outputDir（預設 文件\\RevitMCP-Viewer\\日期時間）：index.html（資料已內嵌）與 model.json。open=true 會用預設瀏覽器打開。
- 開啟網頁時需要網路（three.js 從 CDN 載入）。`,
        inputSchema: z.object({
            viewId: z.number().int().optional().describe("3D 視圖 id"),
            categories: z.array(z.string()).optional().describe("品類，例如 [\"Walls\",\"Floors\",\"Doors\"]"),
            parameters: z.array(z.string()).max(40).optional().describe("每個元件附的參數名稱"),
            maxTriangles: z.number().int().min(1000).max(5_000_000).default(800_000),
            outputDir: z.string().optional().describe("輸出資料夾"),
            title: z.string().max(80).optional().describe("網頁標題；預設用專案名稱"),
            open: z.boolean().default(true).describe("完成後用預設瀏覽器打開"),
        }).strict(),
        annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    }, async (a) => {
        try {
            const dir = a.outputDir ?? join(homedir(), "Documents", "RevitMCP-Viewer", stamp());
            mkdirSync(dir, { recursive: true });
            const output = join(dir, "model.json");
            const r = await revitRequest("post", "/export/viewer-mesh", undefined, { output, viewId: a.viewId, categories: a.categories, parameters: a.parameters, maxTriangles: a.maxTriangles }, 900_000);
            const data = readFileSync(output, "utf8").replace(/^﻿/, "");
            const m = data.slice(0, 2000).match(/"project":"((?:[^"\\]|\\.)*)"/);
            const project = m ? (() => { try {
                return JSON.parse(`"${m[1]}"`);
            }
            catch {
                return m[1];
            } })() : "";
            const html = viewerHtml(a.title || project || "Revit 模型", data);
            const htmlPath = join(dir, "index.html");
            writeFileSync(htmlPath, html, "utf8");
            if (a.open && process.platform === "win32")
                spawn("cmd", ["/c", "start", "", htmlPath], { detached: true, stdio: "ignore", windowsHide: true }).unref();
            return { content: [{ type: "text", text: JSON.stringify({
                            html: htmlPath, data: output, opened: a.open && process.platform === "win32",
                            elementCount: r.elementCount, triangleCount: r.triangleCount, truncated: r.truncated,
                            skippedNoGeometry: r.skippedNoGeometry, unknownCategories: r.unknownCategories, sizeMm: r.sizeMm,
                            htmlBytes: Buffer.byteLength(html),
                            note: r.truncated ? "超過三角形上限，只輸出了部分元件；可用 viewId（剖面框）或 categories 縮小範圍，或調高 maxTriangles。" : undefined,
                        }, null, 2) }] };
        }
        catch (e) {
            return { content: [{ type: "text", text: `Error: ${e instanceof Error ? e.message : e}` }], isError: true };
        }
    });
}
const esc = (s) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
export function viewerHtml(title, json) {
    // 內嵌 JSON：避免 "</script" 提早結束標籤
    const safe = json.replace(/<\//g, "<\\/").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
    return `<!DOCTYPE html>
<html lang="zh-Hant"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title>
<style>
:root{--bg:#f4f4f2;--panel:#fff;--ink:#222;--mute:#777;--line:#e2e2de;--accent:#C8352B}
*{box-sizing:border-box}html,body{margin:0;height:100%;font:13px/1.45 "Microsoft JhengHei","Noto Sans TC",system-ui,sans-serif;color:var(--ink);background:var(--bg)}
#app{display:grid;grid-template-columns:260px 1fr 320px;height:100%}
aside{background:var(--panel);overflow:auto;border-right:1px solid var(--line);padding:12px}
#info{border-right:0;border-left:1px solid var(--line)}
h1{font-size:15px;margin:0 0 2px}h2{font-size:12px;color:var(--mute);font-weight:600;margin:14px 0 6px;text-transform:uppercase;letter-spacing:.04em}
.meta{color:var(--mute);font-size:12px}
input[type=search]{width:100%;padding:6px 8px;border:1px solid var(--line);border-radius:4px;font:inherit}
label.cat{display:flex;gap:6px;align-items:center;padding:2px 0;cursor:pointer}label.cat span.n{margin-left:auto;color:var(--mute)}
button{font:inherit;border:1px solid var(--line);background:#fff;border-radius:4px;padding:4px 8px;cursor:pointer}button:hover{border-color:var(--accent)}
#view{position:relative}#view canvas{display:block}
#hint{position:absolute;left:10px;bottom:8px;color:var(--mute);font-size:12px;pointer-events:none}
table{width:100%;border-collapse:collapse}td{border-bottom:1px solid var(--line);padding:3px 4px;vertical-align:top;word-break:break-all}td:first-child{color:var(--mute);width:42%}
.hits div{padding:3px 4px;cursor:pointer;border-radius:3px}.hits div:hover{background:#f6e9e7}
</style></head><body>
<div id="app">
<aside>
  <h1 id="ttl"></h1><div class="meta" id="sub"></div>
  <h2>搜尋</h2><input id="q" type="search" placeholder="元件 id、族群、類型或參數值">
  <div class="hits" id="hits"></div>
  <h2>品類</h2><div><button id="all">全部</button> <button id="none">全不選</button> <button id="fit">全景</button></div>
  <div id="cats" style="margin-top:6px"></div>
</aside>
<div id="view"><div id="hint">左鍵旋轉・右鍵平移・滾輪縮放・點元件看參數</div></div>
<aside id="info"><h2>選取的元件</h2><div id="sel" class="meta">點選模型中的元件。</div></aside>
</div>
<script id="model" type="application/json">${safe}</script>
<script type="importmap">{"imports":{"three":"https://cdn.jsdelivr.net/npm/three@0.170.0/build/three.module.js","three/addons/":"https://cdn.jsdelivr.net/npm/three@0.170.0/examples/jsm/"}}</script>
<script type="module">
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
const M = JSON.parse(document.getElementById("model").textContent);
const $ = (id) => document.getElementById(id);
$("ttl").textContent = ${JSON.stringify(title).replace(/</g, "\\u003c")};
$("sub").textContent = M.elements.length + " 個元件・匯出 " + M.exported + "・尺寸 " + M.size.map(v => (v/1000).toFixed(1)).join(" × ") + " m";

const view = $("view");
const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(2, devicePixelRatio));
view.appendChild(renderer.domElement);
const scene = new THREE.Scene(); scene.background = new THREE.Color(0xf4f4f2);
const camera = new THREE.PerspectiveCamera(45, 1, 10, 5e6);
camera.up.set(0, 0, 1);
const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
scene.add(new THREE.HemisphereLight(0xffffff, 0x8a8a80, 2.2));
const sun = new THREE.DirectionalLight(0xffffff, 1.4); sun.position.set(1, -1.5, 2.5); scene.add(sun);

// 品類
const cats = new Map();
M.elements.forEach((e, i) => { if (!cats.has(e.cat)) cats.set(e.cat, []); cats.get(e.cat).push(i); });
const on = new Set(cats.keys());
const catBox = $("cats");
[...cats.entries()].sort((a, b) => b[1].length - a[1].length).forEach(([c, list]) => {
  const l = document.createElement("label"); l.className = "cat";
  l.innerHTML = '<input type="checkbox" checked> <span></span><span class="n">' + list.length + "</span>";
  l.children[1].textContent = c || "（未分類）";
  l.firstChild.onchange = (ev) => { ev.target.checked ? on.add(c) : on.delete(c); build(); };
  catBox.appendChild(l);
});
$("all").onclick = () => { catBox.querySelectorAll("input").forEach(x => x.checked = true); cats.forEach((_, c) => on.add(c)); build(); };
$("none").onclick = () => { catBox.querySelectorAll("input").forEach(x => x.checked = false); on.clear(); build(); };

// 依顏色合併成少數幾個網格；ranges 記錄三角形 → 元件，點選時二分搜尋
const group = new THREE.Group(); scene.add(group);
let meshes = [];
function build() {
  group.clear(); meshes.forEach(m => m.geometry.dispose()); meshes = [];
  const byColor = new Map();
  M.elements.forEach((e, ei) => {
    if (!on.has(e.cat)) return;
    for (const p of e.parts) {
      const key = p.c.join(",");
      if (!byColor.has(key)) byColor.set(key, { c: p.c, v: [], i: [], ranges: [] });
      const b = byColor.get(key), base = b.v.length / 3, t0 = b.i.length / 3;
      for (const x of p.v) b.v.push(x);
      for (const x of p.i) b.i.push(x + base);
      b.ranges.push([t0, b.i.length / 3, ei]);
    }
  });
  for (const b of byColor.values()) {
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(b.v, 3));
    g.setIndex(b.v.length / 3 > 65535 ? new THREE.Uint32BufferAttribute(b.i, 1) : new THREE.Uint16BufferAttribute(b.i, 1));
    g.computeVertexNormals();
    const mat = new THREE.MeshStandardMaterial({ color: new THREE.Color(b.c[0] / 255, b.c[1] / 255, b.c[2] / 255), roughness: .85, metalness: 0, side: THREE.DoubleSide, flatShading: true,
                                                 polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 });
    const m = new THREE.Mesh(g, mat); m.userData.ranges = b.ranges;
    group.add(m); meshes.push(m);
  }
  if (sel != null && !on.has(M.elements[sel].cat)) select(null); else if (sel != null) highlight(sel);
}

// 選取
let sel = null; const hl = new THREE.Group(); scene.add(hl);
const hlMat = new THREE.MeshBasicMaterial({ color: 0xC8352B, transparent: true, opacity: .55, depthTest: false });
function highlight(ei) {
  hl.clear();
  for (const p of M.elements[ei].parts) {
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(p.v, 3)); g.setIndex(p.i);
    hl.add(new THREE.Mesh(g, hlMat));
  }
}
function select(ei) {
  sel = ei; hl.clear();
  if (ei == null) { $("sel").textContent = "點選模型中的元件。"; return; }
  highlight(ei);
  const e = M.elements[ei];
  const head = [["id", e.id], ["品類", e.cat], ["族群", e.fam], ["類型", e.type], ["樓層", e.level]];
  const dup = new Set(["品類", "族群", "類型", "樓層", "族群與類型", "Category", "Family", "Type", "Level", "Family and Type"]);
  const rows = [...head, ...Object.entries(e.p).filter(([k]) => !dup.has(k))];
  const t = document.createElement("table");
  for (const [k, v] of rows) { const tr = t.insertRow(); tr.insertCell().textContent = k; tr.insertCell().textContent = v ?? ""; }
  $("sel").replaceChildren(t);
}
const ray = new THREE.Raycaster(); const ptr = new THREE.Vector2(); let down = null;
renderer.domElement.addEventListener("pointerdown", (ev) => down = [ev.clientX, ev.clientY]);
renderer.domElement.addEventListener("pointerup", (ev) => {
  if (!down || Math.hypot(ev.clientX - down[0], ev.clientY - down[1]) > 4) return;
  const r = renderer.domElement.getBoundingClientRect();
  ptr.set((ev.clientX - r.left) / r.width * 2 - 1, -(ev.clientY - r.top) / r.height * 2 + 1);
  ray.setFromCamera(ptr, camera);
  const hit = ray.intersectObjects(meshes, false)[0];
  if (!hit) return select(null);
  const rg = hit.object.userData.ranges; let lo = 0, hi = rg.length - 1;
  while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (rg[mid][0] <= hit.faceIndex) lo = mid; else hi = mid - 1; }
  select(rg[lo][2]);
});

// 搜尋
$("q").oninput = () => {
  const s = $("q").value.trim().toLowerCase(); const box = $("hits"); box.replaceChildren();
  if (!s) return;
  let n = 0;
  for (let i = 0; i < M.elements.length && n < 30; i++) {
    const e = M.elements[i];
    const hay = [e.id, e.cat, e.fam, e.type, e.level, ...Object.values(e.p)].join(" ").toLowerCase();
    if (!hay.includes(s)) continue;
    const d = document.createElement("div"); d.textContent = e.id + "・" + (e.fam || e.cat) + " " + (e.type || "");
    d.onclick = () => { if (!on.has(e.cat)) { on.add(e.cat); build(); } select(i); fitTo(hl); };
    box.appendChild(d); n++;
  }
};

function fitTo(obj) {
  const box = new THREE.Box3().setFromObject(obj); if (box.isEmpty()) return;
  const c = box.getCenter(new THREE.Vector3()), r = box.getSize(new THREE.Vector3()).length() / 2 || 1000;
  controls.target.copy(c);
  camera.position.copy(c).add(new THREE.Vector3(1, -1.2, .8).normalize().multiplyScalar(r * 2.6));
  camera.near = r / 200; camera.far = r * 200; camera.updateProjectionMatrix();
}
$("fit").onclick = () => fitTo(group);

function resize() { const w = view.clientWidth, h = view.clientHeight; renderer.setSize(w, h); camera.aspect = w / h; camera.updateProjectionMatrix(); }
addEventListener("resize", resize);
build(); resize(); fitTo(group);
renderer.setAnimationLoop(() => { controls.update(); renderer.render(scene, camera); });
</script></body></html>`;
}
//# sourceMappingURL=viewer.js.map