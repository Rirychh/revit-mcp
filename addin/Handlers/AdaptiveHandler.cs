// Revit MCP — © 2026 Rita (Rirychh)
// https://github.com/Rirychh/revit-mcp
// SPDX-License-Identifier: MIT

using System.IO;
using System.Text;
using Autodesk.Revit.DB;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;

namespace RevitMcpAddin.Handlers
{
    /// <summary>
    /// 自適應元件：
    ///   POST /adaptive/place        — 依點位批次放置自適應元件（例如 4 點面板）
    ///   POST /adaptive/edit-points  — 改既有實例的放置點（整組取代或個別位移）
    /// 點位單位 mm；coords=shared 時把共用座標換成內部座標。預設 apply=false 只預檢。
    /// apply=true 整次包成一個 TransactionGroup「MCP: 工具名」，分批提交，任一批失敗整次回復；revit_undo 一步可復原。
    /// 這兩支只負責放置與改點，不建立自適應族本身。
    /// </summary>
    public class AdaptiveHandler
    {
        private const double FT = 304.8;
        private readonly Document _doc;
        public AdaptiveHandler(Document doc) => _doc = doc;

        private static string Ok(object data) => JsonConvert.SerializeObject(new { success = true, data, error = (string?)null });
        private static string Fail(string msg) => JsonConvert.SerializeObject(new { success = false, data = (object?)null, error = msg });

        private static string TypeName(Element? e) =>
            e?.get_Parameter(BuiltInParameter.SYMBOL_NAME_PARAM)?.AsString() ?? e?.Name ?? "";

        /// <summary>共用座標 → 內部座標。共用＝內部先繞 Z 轉 angle 再平移 (EW, NS, Elev)。</summary>
        /// <summary>
        /// 共用座標 → 內部座標。平移取內部原點的 ProjectPosition；旋轉方向不靠約定猜，
        /// 取內部座標一個測試點，請 Revit 用 GetProjectPosition 回報它的共用座標，
        /// 正負兩個方向哪個算出來吻合就用哪個。吻合誤差記在 _coordCheckFt（預檢時回報 coordCheckMm）。
        /// </summary>
        private double _coordCheckFt = double.NaN;

        private Transform SharedToInternal()
        {
            var loc = _doc.ActiveProjectLocation;
            var pp = loc.GetProjectPosition(XYZ.Zero);
            var shift = Transform.CreateTranslation(new XYZ(pp.EastWest, pp.NorthSouth, pp.Elevation));
            var probe = new XYZ(1000, 1000, 10);
            var want = loc.GetProjectPosition(probe);
            var wantXyz = new XYZ(want.EastWest, want.NorthSouth, want.Elevation);
            var plus = shift.Multiply(Transform.CreateRotation(XYZ.BasisZ, pp.Angle));
            var minus = shift.Multiply(Transform.CreateRotation(XYZ.BasisZ, -pp.Angle));
            double ePlus = plus.OfPoint(probe).DistanceTo(wantXyz), eMinus = minus.OfPoint(probe).DistanceTo(wantXyz);
            var toShared = eMinus < ePlus ? minus : plus;
            _coordCheckFt = Math.Min(ePlus, eMinus);
            return toShared.Inverse;
        }

        private static List<XYZ>? ReadPoints(JToken? t, Transform? xf)
        {
            if (t is not JArray a) return null;
            var pts = new List<XYZ>();
            foreach (var p in a)
            {
                if (p is not JArray c || c.Count < 2) return null;
                var v = new XYZ((double)c[0] / FT, (double)c[1] / FT, c.Count > 2 ? (double)c[2] / FT : 0);
                pts.Add(xf == null ? v : xf.OfPoint(v));
            }
            return pts;
        }

        private FamilySymbol? FindSymbol(string? family, string type, out string? why)
        {
            why = null;
            var all = new FilteredElementCollector(_doc).OfClass(typeof(FamilySymbol)).Cast<FamilySymbol>()
                .Where(AdaptiveComponentInstanceUtils.IsAdaptiveFamilySymbol).ToList();
            var hit = all.Where(s => (family == null || s.FamilyName == family) &&
                                     (TypeName(s) == type || $"{s.FamilyName}:{TypeName(s)}" == type)).ToList();
            if (hit.Count == 1) return hit[0];
            if (hit.Count > 1) { why = $"「{type}」對到 {hit.Count} 個自適應類型，請加 family。"; return null; }
            why = $"找不到自適應類型「{type}」。專案裡的自適應類型：{string.Join("、", all.Take(30).Select(s => $"{s.FamilyName}:{TypeName(s)}"))}";
            return null;
        }

        // CSV：欄 x1,y1,z1,x2,y2,z2,…（mm），可加 flip、param:參數名
        private static JArray InstancesFromCsv(string path)
        {
            var lines = File.ReadAllLines(path, Encoding.UTF8).Where(l => l.Trim() != "").ToList();
            if (lines.Count < 2) throw new InvalidDataException("CSV 至少要有標題列與一列資料。");
            var head = lines[0].TrimStart('﻿').Split(',').Select(h => h.Trim()).ToList();
            int n = 0; while (head.Contains($"x{n + 1}")) n++;
            if (n == 0) throw new InvalidDataException("CSV 需要 x1,y1,z1,x2,… 欄。");
            var outArr = new JArray();
            foreach (var line in lines.Skip(1))
            {
                var c = line.Split(',').Select(x => x.Trim()).ToList();
                string Get(string col) { int i = head.IndexOf(col); return i >= 0 && i < c.Count ? c[i] : ""; }
                var pts = new JArray();
                for (int k = 1; k <= n; k++)
                    pts.Add(new JArray(double.Parse(Get($"x{k}")), double.Parse(Get($"y{k}")), double.TryParse(Get($"z{k}"), out var z) ? z : 0));
                var inst = new JObject { ["pointsMm"] = pts };
                if (Get("flip").ToLowerInvariant() is "1" or "true" or "y") inst["flip"] = true;
                var prm = new JObject();
                foreach (var h in head.Where(h => h.StartsWith("param:"))) if (Get(h) != "") prm[h.Substring(6)] = Get(h);
                if (prm.Count > 0) inst["params"] = prm;
                outArr.Add(inst);
            }
            return outArr;
        }

        private static string? SetParam(Element e, string name, JToken val)
        {
            var p = e.LookupParameter(name);
            if (p == null) return "找不到參數";
            if (p.IsReadOnly) return "參數唯讀";
            return p.StorageType switch
            {
                StorageType.String => p.Set(val.ToString()) ? null : "寫入失敗",
                StorageType.Integer when val.Type == JTokenType.Boolean => p.Set((bool)val ? 1 : 0) ? null : "寫入失敗",
                StorageType.Integer when val.Type == JTokenType.Integer => p.Set((int)val) ? null : "寫入失敗",
                StorageType.ElementId => "ElementId 參數不支援",
                _ => p.SetValueString(val.ToString()) ? null : "值無法依專案單位轉換",
            };
        }

        /// <summary>分批交易，全部包在一個 TransactionGroup；任一批錯誤整次回復。</summary>
        private string? RunBatches<T>(string tool, List<T> items, int batch, Action<T> work, List<string> warnings)
        {
            using var tg = new TransactionGroup(_doc, "MCP: " + tool);
            tg.Start();
            for (int i = 0; i < items.Count; i += batch)
            {
                var pre = new RollbackOnError();
                using var tx = new Transaction(_doc, $"{tool} {i + 1}-{Math.Min(i + batch, items.Count)}");
                var fo = tx.GetFailureHandlingOptions();
                fo.SetFailuresPreprocessor(pre); fo.SetClearAfterRollback(true);
                tx.SetFailureHandlingOptions(fo);
                tx.Start();
                try { foreach (var it in items.Skip(i).Take(batch)) work(it); }
                catch (Exception ex) { tx.RollBack(); tg.RollBack(); return $"第 {i + 1} 筆起的這批失敗，整次回復：{ex.Message}"; }
                var st = tx.Commit();
                warnings.AddRange(pre.SwallowedWarnings);
                if (pre.HadError || st != TransactionStatus.Committed)
                { if (tg.HasStarted()) tg.RollBack(); return $"第 {i + 1} 筆起的這批 Revit 回報錯誤，整次回復：{string.Join("；", pre.Errors)}"; }
            }
            tg.Assimilate();
            return null;
        }

        // ── POST /adaptive/place ─────────────────────────────────
        // { family?, type, instances:[{pointsMm:[[x,y,z],…], params?, flip?}] | csvPath, coords?:"internal"|"shared", batchSize?:200, apply }
        public string Place(string body)
        {
            var r = string.IsNullOrWhiteSpace(body) ? new JObject() : JObject.Parse(body);
            bool apply = (bool?)r["apply"] ?? false;
            string coords = (string?)r["coords"] ?? "internal";
            if (coords != "internal" && coords != "shared") return Fail("coords 只能是 internal 或 shared。");
            int batch = Math.Max(1, (int?)r["batchSize"] ?? 200);
            string type = (string?)r["type"] ?? "";
            if (type == "") return Fail("需要 type（自適應族的類型名稱，或「族:類型」）。");
            var sym = FindSymbol((string?)r["family"], type, out var why);
            if (sym == null) return Fail(why!);
            int need = AdaptiveComponentFamilyUtils.GetNumberOfPlacementPoints(sym.Family);

            JArray specs;
            string? csv = (string?)r["csvPath"];
            try { specs = !string.IsNullOrWhiteSpace(csv) ? InstancesFromCsv(csv!) : (r["instances"] as JArray ?? new JArray()); }
            catch (Exception ex) { return Fail("讀 CSV 失敗：" + ex.Message); }
            if (specs.Count == 0) return Fail("需要 instances 或 csvPath。");

            var xf = coords == "shared" ? SharedToInternal() : null;
            var ok = new List<(int idx, List<XYZ> pts, JObject? prm, bool flip)>();
            var skipped = new List<string>();
            for (int i = 0; i < specs.Count; i++)
            {
                var pts = ReadPoints(specs[i]["pointsMm"], xf);
                if (pts == null) { skipped.Add($"#{i}：pointsMm 格式不對"); continue; }
                if (pts.Count != need) { skipped.Add($"#{i}：給了 {pts.Count} 點，這個族要 {need} 個放置點"); continue; }
                bool dup = false;
                for (int a = 0; a < pts.Count && !dup; a++) for (int b = a + 1; b < pts.Count; b++) if (pts[a].DistanceTo(pts[b]) < 1 / FT) { dup = true; break; }
                if (dup) { skipped.Add($"#{i}：有兩個點距離小於 1 mm"); continue; }
                ok.Add((i, pts, specs[i]["params"] as JObject, (bool?)specs[i]["flip"] ?? false));
            }

            if (!apply)
                return Ok(new
                {
                    applied = false, type = $"{sym.FamilyName}:{TypeName(sym)}", placementPoints = need, coords,
                    coordCheckMm = double.IsNaN(_coordCheckFt) ? (double?)null : Math.Round(_coordCheckFt * FT, 3),
                    toPlace = ok.Count, batches = (ok.Count + batch - 1) / batch, skipped,
                    sample = ok.Take(3).Select(o => new { index = o.idx, internalMm = o.pts.Select(p => new[] { Math.Round(p.X * FT, 1), Math.Round(p.Y * FT, 1), Math.Round(p.Z * FT, 1) }) }),
                    note = ok.Count > 1000 ? "數量很多，放置與重生會很慢" : null,
                });
            if (ok.Count == 0) return Fail("沒有可放置的資料。" + string.Join("；", skipped.Take(10)));

            var created = new List<long>(); var paramErrors = new List<string>(); var warnings = new List<string>();
            var err = RunBatches("revit_place_adaptive", ok, batch, o =>
            {
                if (!sym.IsActive) sym.Activate();
                var inst = AdaptiveComponentInstanceUtils.CreateAdaptiveComponentInstance(_doc, sym);
                var ids = AdaptiveComponentInstanceUtils.GetInstancePlacementPointElementRefIds(inst);
                for (int k = 0; k < ids.Count; k++) ((ReferencePoint)_doc.GetElement(ids[k])).Position = o.pts[k];
                if (o.flip) AdaptiveComponentInstanceUtils.SetInstanceFlipped(inst, true);
                if (o.prm != null) foreach (var p in o.prm.Properties())
                    { var w = SetParam(inst, p.Name, p.Value); if (w != null) paramErrors.Add($"#{o.idx}「{p.Name}」：{w}"); }
                created.Add(inst.Id.Value);
            }, warnings);
            if (err != null) return Fail(err);
            return Ok(new { applied = true, created = created.Count, ids = created, skipped, paramErrors = paramErrors.Take(50), warnings = warnings.Distinct().Take(20),
                            undo = "revit_undo 可一步復原「MCP: revit_place_adaptive」" });
        }

        // ── POST /adaptive/edit-points ───────────────────────────
        // { instanceIds:[…], pointsMm?:[[x,y,z],…]（整組取代，只能一個實例）, moves?:[{index, dxMm, dyMm, dzMm}], coords?, apply }
        public string EditPoints(string body)
        {
            var r = string.IsNullOrWhiteSpace(body) ? new JObject() : JObject.Parse(body);
            bool apply = (bool?)r["apply"] ?? false;
            string coords = (string?)r["coords"] ?? "internal";
            var ids = ((r["instanceIds"] as JArray) ?? new JArray()).Select(t => (long)t).ToList();
            if (ids.Count == 0) return Fail("需要 instanceIds。");
            var xf = coords == "shared" ? SharedToInternal() : null;
            var replace = ReadPoints(r["pointsMm"], xf);
            var moves = ((r["moves"] as JArray) ?? new JArray()).Select(m => (
                index: (int?)m["index"] ?? -1,
                d: new XYZ(((double?)m["dxMm"] ?? 0) / FT, ((double?)m["dyMm"] ?? 0) / FT, ((double?)m["dzMm"] ?? 0) / FT))).ToList();
            if (replace == null && moves.Count == 0) return Fail("需要 pointsMm（整組取代）或 moves（個別位移）。");
            if (replace != null && ids.Count > 1) return Fail("pointsMm 整組取代一次只能改一個實例。");

            var plan = new List<(FamilyInstance inst, List<(ReferencePoint rp, XYZ to)> pts)>();
            var skipped = new List<string>();
            foreach (var id in ids)
            {
                if (_doc.GetElement(ElementIdCompat.NewId(id)) is not FamilyInstance fi || !AdaptiveComponentInstanceUtils.IsAdaptiveComponentInstance(fi))
                { skipped.Add($"{id}：不是自適應元件"); continue; }
                if (fi.GroupId != ElementId.InvalidElementId) { skipped.Add($"{id}：在群組內（不解除群組）"); continue; }
                var rps = AdaptiveComponentInstanceUtils.GetInstancePlacementPointElementRefIds(fi)
                    .Select(x => (ReferencePoint)_doc.GetElement(x)).ToList();
                var ch = new List<(ReferencePoint, XYZ)>();
                if (replace != null)
                {
                    if (replace.Count != rps.Count) { skipped.Add($"{id}：給了 {replace.Count} 點，實例有 {rps.Count} 個放置點"); continue; }
                    for (int k = 0; k < rps.Count; k++) ch.Add((rps[k], replace[k]));
                }
                foreach (var m in moves)
                {
                    if (m.index < 0 || m.index >= rps.Count) { skipped.Add($"{id}：index {m.index} 超出 0–{rps.Count - 1}"); continue; }
                    ch.Add((rps[m.index], rps[m.index].Position + m.d));
                }
                if (ch.Count > 0) plan.Add((fi, ch));
            }

            object Show(XYZ p) => new[] { Math.Round(p.X * FT, 1), Math.Round(p.Y * FT, 1), Math.Round(p.Z * FT, 1) };
            var report = plan.Select(p => new { id = p.inst.Id.Value, points = p.pts.Select(x => new { fromMm = Show(x.rp.Position), toMm = Show(x.to) }) }).ToList();
            if (!apply) return Ok(new { applied = false, toEdit = plan.Count, changes = report, skipped });
            if (plan.Count == 0) return Fail("沒有可修改的實例。" + string.Join("；", skipped));

            var warnings = new List<string>();
            var err = RunBatches("revit_edit_adaptive_points", plan, 200, p => { foreach (var (rp, to) in p.pts) rp.Position = to; }, warnings);
            if (err != null) return Fail(err);
            return Ok(new { applied = true, edited = plan.Count, changes = report, skipped, warnings = warnings.Distinct().Take(20),
                            undo = "revit_undo 可一步復原「MCP: revit_edit_adaptive_points」" });
        }
    }
}
