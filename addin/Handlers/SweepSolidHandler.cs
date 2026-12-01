// Revit MCP — © 2026 Rita (Rirychh)
// https://github.com/Rirychh/revit-mcp
// SPDX-License-Identifier: MIT

using Autodesk.Revit.DB;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;
using RevitMcpAddin.Models;

namespace RevitMcpAddin.Handlers
{
    /// <summary>
    /// POST /model/sweep-solid：沿路徑掃掠一個封閉輪廓，建成 DirectShape（預設樓板品類）。
    /// 用途：Revit API 不能編輯內建族群（EditFamily 對 in-place family 會拒絕），
    /// 要換看台這類內建掃掠的輪廓時，改用本工具在專案裡重建同樣路徑的掃掠，原元件另行隱藏或刪除。
    ///
    /// 輸入（長度一律 mm，專案內部座標）：
    ///   profile: [[u,v],...] 封閉輪廓；u＝水平、垂直於路徑，v＝向上；原點＝路徑起點（插入點）。
    ///   profileFamily: "族名: 類型" 改用專案內已載入的輪廓族（與 profile 擇一）。
    ///   pathPoints: [[x,y,z?],...] 折線路徑；或 pathCurveIds: 模型線／詳圖線 id（自動依端點串接）。
    ///   pathZMm: pathPoints 沒給 z 時的高程；side: left|right（u 正向在路徑行進方向的左或右）；reverse: 反轉路徑方向。
    ///   offsetUMm / offsetVMm：輪廓整體位移。category: Floors|GenericModel|Stairs|Roofs|Walls。name：元件名稱。
    ///   apply=false 只計算幾何（不建立元件），回報體積、高程範圍、是否整條掃掠成功；apply=true 建立 DirectShape。
    /// 整條路徑掃掠失敗（例如折線轉角）時，逐段掃掠再嘗試聯集；無法聯集就保留多個實體並在 warnings 註明轉角接縫。
    /// </summary>
    public class SweepSolidHandler
    {
        private readonly Document _doc;
        public SweepSolidHandler(Document doc) { _doc = doc; }
        private const double MM = 304.8;

        public string Sweep(string body)
        {
            var req = string.IsNullOrWhiteSpace(body) ? new JObject() : JObject.Parse(body);
            bool apply = (bool?)req["apply"] ?? false;
            string side = ((string?)req["side"] ?? "left").ToLowerInvariant();
            bool reverse = (bool?)req["reverse"] ?? false;
            double offU = ((double?)req["offsetUMm"] ?? 0) / MM;
            double offV = ((double?)req["offsetVMm"] ?? 0) / MM;
            string catName = (string?)req["category"] ?? "Floors";
            string? name = (string?)req["name"];
            var warnings = new List<string>();

            // ── 輪廓（u,v 平面座標，單位 ft）────────────────────────
            List<List<UV>> loops2d;
            try { loops2d = ReadProfile(req, warnings); }
            catch (Exception ex) { return Fail(ex.Message); }
            if (loops2d.Count == 0) return Fail("請給 profile（[[u,v],...]）或 profileFamily");

            // ── 路徑 ─────────────────────────────────────────────
            List<Curve> path;
            try { path = ReadPath(req); }
            catch (Exception ex) { return Fail(ex.Message); }
            if (path.Count == 0) return Fail("請給 pathPoints 或 pathCurveIds");
            if (reverse) { path.Reverse(); path = path.Select(c => c.CreateReversed()).ToList(); }

            // ── 掃掠 ─────────────────────────────────────────────
            var solids = new List<Solid>();
            bool whole = false;
            string? wholeError = null;
            try
            {
                var s = SweepAlong(path, loops2d, side, offU, offV);
                if (s != null && s.Volume > 1e-9) { solids.Add(s); whole = true; }
            }
            catch (Exception ex) { wholeError = ex.Message; }

            if (!whole)
            {
                warnings.Add("整條路徑掃掠失敗" + (wholeError != null ? $"（{wholeError}）" : "") + "，改為逐段掃掠");
                int k = 0;
                foreach (var c in path)
                {
                    try
                    {
                        var s = SweepAlong(new List<Curve> { c }, loops2d, side, offU, offV);
                        if (s != null && s.Volume > 1e-9) solids.Add(s);
                    }
                    catch (Exception ex) { return Fail($"第 {k} 段無法掃掠：{ex.Message}"); }
                    k++;
                }
                // 嘗試聯集
                if (solids.Count > 1)
                {
                    try
                    {
                        var u = solids[0];
                        for (int i = 1; i < solids.Count; i++)
                            u = BooleanOperationsUtils.ExecuteBooleanOperation(u, solids[i], BooleanOperationsType.Union);
                        solids = new List<Solid> { u };
                    }
                    catch { warnings.Add("逐段實體無法聯集，轉角處會有接縫或重疊；可改在轉角加圓弧讓路徑相切"); }
                }
            }
            if (solids.Count == 0) return Fail("掃掠沒有產生實體，請檢查輪廓是否封閉、不自相交，以及路徑方向／side");

            double vol = solids.Sum(s => s.Volume);
            // GetBoundingBox 是區域座標加 Transform
            double zmin = double.MaxValue, zmax = double.MinValue;
            foreach (var s in solids)
            {
                var b = s.GetBoundingBox();
                foreach (var p in new[] { b.Min, b.Max })
                {
                    var w = b.Transform.OfPoint(p);
                    zmin = Math.Min(zmin, w.Z); zmax = Math.Max(zmax, w.Z);
                }
            }

            var catId = ResolveCategory(catName, out string? catErr);
            if (catId == null) return Fail(catErr!);

            var info = new
            {
                applied = false,
                category = catName,
                pathSegments = path.Count,
                pathLengthMm = Math.Round(path.Sum(c => c.Length) * MM, 0),
                profileLoops = loops2d.Count,
                profilePoints = loops2d.Sum(l => l.Count),
                wholePathSweep = whole,
                solids = solids.Count,
                volumeM3 = Math.Round(vol * Math.Pow(0.3048, 3), 2),
                zMinMm = Math.Round(zmin * MM, 0),
                zMaxMm = Math.Round(zmax * MM, 0),
                start = P3(path[0].GetEndPoint(0)),
                end = P3(path[path.Count - 1].GetEndPoint(1)),
                warnings,
            };
            if (!apply) return Ok(info);

            long id;
            using (var t = new Transaction(_doc, "MCP 沿路徑掃掠實體"))
            {
                t.Start();
                var fo = t.GetFailureHandlingOptions();
                fo.SetFailuresPreprocessor(new SwallowWarnings());
                fo.SetClearAfterRollback(true);
                t.SetFailureHandlingOptions(fo);
                var ds = DirectShape.CreateElement(_doc, catId);
                ds.ApplicationId = "RevitMCP";
                ds.ApplicationDataId = "sweep-solid";
                ds.SetShape(solids.Cast<GeometryObject>().ToList());
                if (!string.IsNullOrWhiteSpace(name)) ds.Name = name;
                id = IdVal(ds.Id);
                t.Commit();
            }
            return Ok(new
            {
                applied = true,
                id,
                info.category, info.pathSegments, info.pathLengthMm, info.wholePathSweep, info.solids,
                info.volumeM3, info.zMinMm, info.zMaxMm, warnings,
            });
        }

        // 輪廓放在第一段起點、垂直於切線的平面上：U＝水平且垂直切線（left＝Z×T），V＝T×U（水平路徑時為 +Z）
        private static Solid SweepAlong(List<Curve> path, List<List<UV>> loops2d, string side, double offU, double offV)
        {
            var c0 = path[0];
            var p0 = c0.GetEndPoint(0);
            var tan = c0.ComputeDerivatives(c0.GetEndParameter(0), false).BasisX.Normalize();
            var horiz = new XYZ(tan.X, tan.Y, 0);
            if (horiz.GetLength() < 1e-9) throw new ArgumentException("路徑起點是垂直方向，無法決定輪廓水平軸");
            var U = XYZ.BasisZ.CrossProduct(horiz).Normalize();
            if (side == "right") U = U.Negate();
            var V = tan.CrossProduct(U).Normalize();
            if (V.Z < 0) V = V.Negate();

            var profile = new List<CurveLoop>();
            foreach (var l in loops2d)
            {
                var pts = l.Select(uv => p0 + U * (uv.U + offU) + V * (uv.V + offV)).ToList();
                var cl = new CurveLoop();
                for (int i = 0; i < pts.Count; i++)
                {
                    var a = pts[i]; var b = pts[(i + 1) % pts.Count];
                    if (a.DistanceTo(b) < 1e-6) continue;
                    cl.Append(Line.CreateBound(a, b));
                }
                profile.Add(cl);
            }

            var pathLoop = new CurveLoop();
            foreach (var c in path) pathLoop.Append(c);
            return GeometryCreationUtilities.CreateSweptGeometry(pathLoop, 0, c0.GetEndParameter(0), profile);
        }

        private List<List<UV>> ReadProfile(JObject req, List<string> warnings)
        {
            var res = new List<List<UV>>();
            if (req["profile"] is JArray arr && arr.Count > 0)
            {
                // 允許單一迴圈 [[u,v],...] 或多迴圈 [[[u,v],...],...]
                bool multi = arr[0] is JArray a0 && a0.Count > 0 && a0[0] is JArray;
                var loops = multi ? arr.Cast<JArray>() : new[] { arr };
                foreach (var loop in loops)
                {
                    var pts = loop.Select(p => new UV((double)p[0]! / MM, (double)p[1]! / MM)).ToList();
                    if (pts.Count > 1 && pts[0].IsAlmostEqualTo(pts[pts.Count - 1])) pts.RemoveAt(pts.Count - 1);
                    if (pts.Count < 3) throw new ArgumentException("profile 至少要 3 個點");
                    res.Add(pts);
                }
                return res;
            }
            var pf = (string?)req["profileFamily"];
            if (string.IsNullOrWhiteSpace(pf)) return res;
            var parts = pf!.Split(new[] { ':' }, 2);
            string fam = parts[0].Trim(), typ = parts.Length > 1 ? parts[1].Trim() : "";
            var sym = new FilteredElementCollector(_doc).OfClass(typeof(FamilySymbol)).Cast<FamilySymbol>()
                .FirstOrDefault(s => s.Family.Name == fam && (typ == "" || s.Name == typ))
                ?? throw new ArgumentException("專案內找不到輪廓族 " + pf);
            // 讀輪廓族幾何：族文件內的線段即輪廓（x 水平、y 垂直）
            var fdoc = _doc.EditFamily(sym.Family);
            var refLines = new ElementId(BuiltInCategory.OST_ReferenceLines);
            try
            {
                var curves = new FilteredElementCollector(fdoc).OfClass(typeof(CurveElement)).Cast<CurveElement>()
                    .Where(ce => ce.Category == null || ce.Category.Id != refLines)
                    .Select(ce => ce.GeometryCurve).Where(c => c != null && c.IsBound).ToList();
                if (curves.Any(c => !(c is Line))) warnings.Add("輪廓族含曲線，已以端點近似為折線");
                res.AddRange(ChainToLoops(curves).Select(l => l.Select(p => new UV(p.X, p.Y)).ToList()));
            }
            finally { fdoc.Close(false); }
            if (res.Count == 0) throw new ArgumentException("輪廓族裡沒有可用的封閉線段");
            return res;
        }

        private List<Curve> ReadPath(JObject req)
        {
            if (req["pathPoints"] is JArray pp && pp.Count >= 2)
            {
                double z = ((double?)req["pathZMm"] ?? 0) / MM;
                var pts = pp.Select(p => new XYZ((double)p[0]! / MM, (double)p[1]! / MM,
                    p is JArray ja && ja.Count > 2 ? (double)ja[2]! / MM : z)).ToList();
                var res = new List<Curve>();
                for (int i = 0; i + 1 < pts.Count; i++)
                    if (pts[i].DistanceTo(pts[i + 1]) > 1e-6) res.Add(Line.CreateBound(pts[i], pts[i + 1]));
                return res;
            }
            if (req["pathCurveIds"] is JArray ids && ids.Count > 0)
            {
                var curves = new List<Curve>();
                foreach (var t in ids)
                {
                    var el = _doc.GetElement(Eid((long)t)) as CurveElement
                        ?? throw new ArgumentException($"id {t} 不是模型線或詳圖線");
                    curves.Add(el.GeometryCurve);
                }
                return Chain(curves);
            }
            return new List<Curve>();
        }

        // 依端點把曲線串成一條連續路徑（必要時反向）
        private static List<Curve> Chain(List<Curve> input)
        {
            const double tol = 1.0 / MM;
            var left = new List<Curve>(input);
            var res = new List<Curve> { left[0] };
            left.RemoveAt(0);
            while (left.Count > 0)
            {
                var head = res[0].GetEndPoint(0); var tail = res[res.Count - 1].GetEndPoint(1);
                int idx = -1; bool atTail = true, rev = false;
                for (int i = 0; i < left.Count && idx < 0; i++)
                {
                    var c = left[i];
                    if (c.GetEndPoint(0).DistanceTo(tail) < tol) { idx = i; atTail = true; rev = false; }
                    else if (c.GetEndPoint(1).DistanceTo(tail) < tol) { idx = i; atTail = true; rev = true; }
                    else if (c.GetEndPoint(1).DistanceTo(head) < tol) { idx = i; atTail = false; rev = false; }
                    else if (c.GetEndPoint(0).DistanceTo(head) < tol) { idx = i; atTail = false; rev = true; }
                }
                if (idx < 0) throw new ArgumentException("pathCurveIds 的線段沒有首尾相接（容許 1 mm），請檢查是否斷開");
                var cc = rev ? left[idx].CreateReversed() : left[idx];
                if (atTail) res.Add(cc); else res.Insert(0, cc);
                left.RemoveAt(idx);
            }
            return res;
        }

        private static List<List<XYZ>> ChainToLoops(List<Curve> curves)
        {
            var loops = new List<List<XYZ>>();
            var left = new List<Curve>(curves);
            const double tol = 0.5 / MM;
            while (left.Count > 0)
            {
                var loop = new List<XYZ> { left[0].GetEndPoint(0) };
                var cur = left[0].GetEndPoint(1);
                left.RemoveAt(0);
                while (cur.DistanceTo(loop[0]) > tol)
                {
                    int i = left.FindIndex(c => c.GetEndPoint(0).DistanceTo(cur) < tol || c.GetEndPoint(1).DistanceTo(cur) < tol);
                    if (i < 0) break;
                    var c = left[i]; left.RemoveAt(i);
                    loop.Add(cur);
                    cur = c.GetEndPoint(0).DistanceTo(cur) < tol ? c.GetEndPoint(1) : c.GetEndPoint(0);
                }
                if (loop.Count >= 3) loops.Add(loop);
            }
            return loops;
        }

        private ElementId? ResolveCategory(string name, out string? err)
        {
            err = null;
            var map = new Dictionary<string, BuiltInCategory>(StringComparer.OrdinalIgnoreCase)
            {
                ["Floors"] = BuiltInCategory.OST_Floors,
                ["GenericModel"] = BuiltInCategory.OST_GenericModel,
                ["Stairs"] = BuiltInCategory.OST_Stairs,
                ["Roofs"] = BuiltInCategory.OST_Roofs,
                ["Walls"] = BuiltInCategory.OST_Walls,
            };
            if (!map.TryGetValue(name, out var bic)) { err = "category 只能是 " + string.Join("/", map.Keys); return null; }
            var id = new ElementId(bic);
            if (!DirectShape.IsValidCategoryId(id, _doc)) { err = $"{name} 不能用於 DirectShape"; return null; }
            return id;
        }

        private class SwallowWarnings : IFailuresPreprocessor
        {
            public FailureProcessingResult PreprocessFailures(FailuresAccessor fa)
            {
                foreach (var f in fa.GetFailureMessages())
                    if (f.GetSeverity() == FailureSeverity.Warning) fa.DeleteWarning(f);
                return FailureProcessingResult.Continue;
            }
        }

#if REVIT2024_OR_GREATER || NET8_0_OR_GREATER
        private static long IdVal(ElementId id) => id.Value; private static ElementId Eid(long v) => new ElementId(v);
#else
        private static long IdVal(ElementId id) => id.IntegerValue; private static ElementId Eid(long v) => new ElementId((int)v);
#endif
        private static double[] P3(XYZ p) => new[] { Math.Round(p.X * MM, 1), Math.Round(p.Y * MM, 1), Math.Round(p.Z * MM, 1) };
        private static string Ok(object o) => JsonConvert.SerializeObject(ApiResponse<object>.Ok(o));
        private static string Fail(string m) => JsonConvert.SerializeObject(ApiResponse<object>.Fail(m));
    }
}
