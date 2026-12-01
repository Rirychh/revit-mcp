// Revit MCP — © 2026 Rita (Rirychh)
// https://github.com/Rirychh/revit-mcp
// SPDX-License-Identifier: MIT

using System.IO;
using Autodesk.Revit.DB;
using Autodesk.Revit.DB.Structure;
using Autodesk.Revit.UI;
using Newtonsoft.Json.Linq;

namespace RevitMcpAddin.Handlers
{
    /// <summary>
    /// 可載入的「掃掠族群」工具組。內建族群（in-place）不能用 API 編輯，改用可載入族群後，
    /// 輪廓、路徑都能由 MCP 直接改。
    ///   POST /elements/edges          讀任何元件（含內建族群）的實體邊線，可依高程／方向／長度篩選。唯讀。
    ///   POST /families/sweep/build    建一個一般模型族群：沿路徑用輪廓族掃掠，存 .rfa，載入並放在專案原點。
    ///   POST /families/sweep/profile  換掉專案中可載入族群裡掃掠的輪廓（可改角度／翻轉），重新載入。
    /// 長度一律 mm，座標為專案內部座標。apply=false 只試做（建立後回滾），不存檔、不改專案。
    /// </summary>
    public class SweepFamilyHandler
    {
        private readonly UIApplication _uiApp;
        public SweepFamilyHandler(UIApplication uiApp) { _uiApp = uiApp; }
        private const double MM = 304.8;
        private Document Doc => _uiApp.ActiveUIDocument?.Document ?? throw new InvalidOperationException("沒有作用中的專案");

        // ─── 讀元件邊線 ─────────────────────────────────────────────
        public string Edges(string body)
        {
            var req = PortUtil.Body(body);
            var doc = Doc;
            long id = (long?)req["elementId"] ?? throw new ArgumentException("elementId 必填");
            var el = doc.GetElement(Eid(id)) ?? throw new ArgumentException("找不到元件 " + id);
            double? zMin = (double?)req["zMinMm"], zMax = (double?)req["zMaxMm"];
            bool horizontalOnly = (bool?)req["horizontalOnly"] ?? false;
            double minLen = ((double?)req["minLengthMm"] ?? 0) / MM;
            int limit = (int?)req["limit"] ?? 300;
            double? bMinX = (double?)req["minX"], bMinY = (double?)req["minY"], bMaxX = (double?)req["maxX"], bMaxY = (double?)req["maxY"];

            var opt = new Options { ComputeReferences = false, DetailLevel = ViewDetailLevel.Fine, IncludeNonVisibleObjects = false };
            var curves = new List<Curve>();
            Collect(el.get_Geometry(opt), curves);

            var rows = new List<object>();
            int total = 0;
            foreach (var c in curves)
            {
                if (!c.IsBound || c.Length < minLen) continue;
                var p0 = c.GetEndPoint(0); var p1 = c.GetEndPoint(1);
                if (horizontalOnly && Math.Abs(p0.Z - p1.Z) > 1.0 / MM) continue;
                double zLo = Math.Min(p0.Z, p1.Z) * MM, zHi = Math.Max(p0.Z, p1.Z) * MM;
                if (zMin.HasValue && zHi < zMin.Value - 0.5) continue;
                if (zMax.HasValue && zLo > zMax.Value + 0.5) continue;
                if (bMinX.HasValue && bMinY.HasValue && bMaxX.HasValue && bMaxY.HasValue)
                {
                    bool inside(XYZ p) => p.X * MM >= bMinX && p.X * MM <= bMaxX && p.Y * MM >= bMinY && p.Y * MM <= bMaxY;
                    if (!inside(p0) && !inside(p1)) continue;
                }
                total++;
                if (rows.Count >= limit) continue;
                rows.Add(new
                {
                    kind = c is Arc ? "Arc" : c is Line ? "Line" : c.GetType().Name,
                    start = P3(p0), end = P3(p1),
                    mid = c is Line ? null : P3(c.Evaluate(0.5, true)),
                    lengthMm = Math.Round(c.Length * MM, 1),
                });
            }
            var bb = el.get_BoundingBox(null);
            return PortUtil.Ok(new
            {
                elementId = id,
                name = el.Name,
                category = el.Category?.Name,
                bbox = bb == null ? null : new { min = P3(bb.Min), max = P3(bb.Max) },
                edgesTotal = curves.Count,
                matched = total,
                returned = rows.Count,
                edges = rows,
            });
        }

        private static void Collect(GeometryElement? ge, List<Curve> outCurves)
        {
            if (ge == null) return;
            foreach (var go in ge)
            {
                switch (go)
                {
                    case Solid s when s.Volume > 1e-9:
                        foreach (Edge e in s.Edges) { var c = e.AsCurve(); if (c != null) outCurves.Add(c); }
                        break;
                    case GeometryInstance gi:
                        Collect(gi.GetInstanceGeometry(), outCurves);
                        break;
                    case Curve c:
                        outCurves.Add(c);
                        break;
                }
            }
        }

        // ─── 建掃掠族群 ─────────────────────────────────────────────
        public string Build(string body)
        {
            var req = PortUtil.Body(body);
            var doc = Doc;
            bool apply = (bool?)req["apply"] ?? false;
            bool place = (bool?)req["place"] ?? true;
            string name = (string?)req["name"] ?? throw new ArgumentException("name 必填（族群名稱＝檔名）");
            string profilePath = (string?)req["profileFamilyPath"] ?? throw new ArgumentException("profileFamilyPath 必填（輪廓族 .rfa 完整路徑）");
            if (!File.Exists(profilePath)) return PortUtil.Fail("找不到輪廓族檔：" + profilePath);
            string folder = (string?)req["folder"] ?? Path.Combine(Path.GetTempPath(), "mcp_sweep_families");
            string savePath = Path.Combine(folder, name + ".rfa");
            double pathZ = ((double?)req["pathZMm"] ?? 0) / MM;
            double? angle = (double?)req["profileAngleDeg"];
            bool? flipH = (bool?)req["flipHorizontal"], flipV = (bool?)req["flipVertical"];
            var warnings = new List<string>();

            var pts = (req["pathPoints"] as JArray)?.Select(p => new XYZ((double)p[0]! / MM, (double)p[1]! / MM, 0)).ToList()
                      ?? throw new ArgumentException("pathPoints 必填 [[x,y],...]（mm，專案內部座標）");
            if (pts.Count < 2) return PortUtil.Fail("pathPoints 至少 2 點");

            // 放置樓層：族群原點落在該樓層高程，族內路徑高度 = pathZ − 樓層高程
            var levels = new FilteredElementCollector(doc).OfClass(typeof(Level)).Cast<Level>().ToList();
            string? lvName = (string?)req["levelName"];
            var level = lvName != null ? levels.FirstOrDefault(l => l.Name == lvName)
                                       : levels.OrderBy(l => Math.Abs(l.Elevation)).FirstOrDefault();
            if (level == null) return PortUtil.Fail("找不到樓層 " + lvName);
            double zInFamily = pathZ - level.Elevation;

            string tpl = FindTemplate((string?)req["template"]);
            var fdoc = _uiApp.Application.NewFamilyDocument(tpl);
            long sweepId;
            try
            {
                using (var t = new Transaction(fdoc, "MCP 掃掠族群"))
                {
                    t.Start();
                    if (!fdoc.LoadFamily(profilePath, out Family pf) || pf == null)
                        throw new InvalidOperationException("輪廓族載入失敗：" + profilePath);
                    var sym = (FamilySymbol)fdoc.GetElement(pf.GetFamilySymbolIds().First());
                    var profile = fdoc.Application.Create.NewFamilySymbolProfile(sym);

                    var sp = SketchPlane.Create(fdoc, Plane.CreateByNormalAndOrigin(XYZ.BasisZ, new XYZ(0, 0, zInFamily)));
                    var ra = new ReferenceArray();
                    for (int i = 0; i + 1 < pts.Count; i++)
                    {
                        var a = new XYZ(pts[i].X, pts[i].Y, zInFamily); var b = new XYZ(pts[i + 1].X, pts[i + 1].Y, zInFamily);
                        if (a.DistanceTo(b) < 1e-6) continue;
                        var mc = fdoc.FamilyCreate.NewModelCurve(Line.CreateBound(a, b), sp);
                        ra.Append(mc.GeometryCurve.Reference);
                    }
                    var sw = fdoc.FamilyCreate.NewSweep(true, ra, profile, 0, ProfilePlaneLocation.Start);
                    SetProfileOrientation(sw, angle, flipH, flipV, warnings);
                    sweepId = IdVal(sw.Id);
                    if (apply) t.Commit(); else t.RollBack();
                }
                if (!apply)
                    return PortUtil.Ok(new
                    {
                        applied = false, name, savePath, template = tpl, level = level.Name,
                        levelElevationMm = Math.Round(level.Elevation * MM, 1), pathZInFamilyMm = Math.Round(zInFamily * MM, 1),
                        pathSegments = pts.Count - 1, pathLengthMm = Math.Round(Enumerable.Range(0, pts.Count - 1).Sum(i => pts[i].DistanceTo(pts[i + 1])) * MM, 0),
                        sweepCreated = true, warnings,
                    });
                Directory.CreateDirectory(folder);
                fdoc.SaveAs(savePath, new SaveAsOptions { OverwriteExistingFile = true });
            }
            finally { fdoc.Close(false); }

            long? instId = null; string? famName = null;
            using (var t = new Transaction(doc, "MCP 載入掃掠族群"))
            {
                t.Start();
                if (!doc.LoadFamily(savePath, FamilyLoad.Overwrite, out Family fam) || fam == null)
                    fam = new FilteredElementCollector(doc).OfClass(typeof(Family)).Cast<Family>().First(f => f.Name == name);
                famName = fam.Name;
                var sym = (FamilySymbol)doc.GetElement(fam.GetFamilySymbolIds().First());
                if (!sym.IsActive) sym.Activate();
                if (place)
                {
                    var fi = doc.Create.NewFamilyInstance(XYZ.Zero, sym, level, StructuralType.NonStructural);
                    instId = IdVal(fi.Id);
                }
                t.Commit();
            }
            return PortUtil.Ok(new { applied = true, family = famName, savePath, level = level.Name, instanceId = instId, sweepIdInFamily = sweepId, warnings });
        }

        // ─── 換掃掠輪廓 ─────────────────────────────────────────────
        public string SetProfile(string body)
        {
            var req = PortUtil.Body(body);
            var doc = Doc;
            bool apply = (bool?)req["apply"] ?? false;
            string famName = (string?)req["familyName"] ?? throw new ArgumentException("familyName 必填");
            string? profilePath = (string?)req["profileFamilyPath"];
            if (profilePath != null && !File.Exists(profilePath)) return PortUtil.Fail("找不到輪廓族檔：" + profilePath);
            double? angle = (double?)req["profileAngleDeg"];
            bool? flipH = (bool?)req["flipHorizontal"], flipV = (bool?)req["flipVertical"];
            var only = (req["sweepIds"] as JArray)?.Select(t => (long)t).ToHashSet();
            var warnings = new List<string>();

            var fam = new FilteredElementCollector(doc).OfClass(typeof(Family)).Cast<Family>().FirstOrDefault(f => f.Name == famName);
            if (fam == null) return PortUtil.Fail("專案內找不到族群 " + famName);
            if (fam.IsInPlace) return PortUtil.Fail($"{famName} 是內建族群，Revit API 不能編輯；請先用 revit_build_sweep_family 改建成可載入族群");
            if (!fam.IsEditable) return PortUtil.Fail(famName + " 不可編輯");

            var fdoc = doc.EditFamily(fam);
            var changed = new List<object>();
            try
            {
                using (var t = new Transaction(fdoc, "MCP 換掃掠輪廓"))
                {
                    t.Start();
                    FamilySymbol? newSym = null;
                    if (profilePath != null)
                    {
                        if (!fdoc.LoadFamily(profilePath, FamilyLoad.Overwrite, out Family pf) || pf == null)
                        {
                            var pname = Path.GetFileNameWithoutExtension(profilePath);
                            pf = new FilteredElementCollector(fdoc).OfClass(typeof(Family)).Cast<Family>().FirstOrDefault(f => f.Name == pname)
                                 ?? throw new InvalidOperationException("輪廓族載入失敗：" + profilePath);
                        }
                        newSym = (FamilySymbol)fdoc.GetElement(pf.GetFamilySymbolIds().First());
                        if (!newSym.IsActive) newSym.Activate();
                    }
                    foreach (var sw in new FilteredElementCollector(fdoc).OfClass(typeof(Sweep)).Cast<Sweep>())
                    {
                        if (only != null && !only.Contains(IdVal(sw.Id))) continue;
                        string before = sw.ProfileSymbol?.Profile?.Name ?? "(草圖輪廓)";
                        if (newSym != null)
                        {
                            // Sweep.ProfileSymbol 唯讀；輪廓族類型存在 PROFILE_FAM_TYPE 參數
                            var pp = sw.get_Parameter(BuiltInParameter.PROFILE_FAM_TYPE);
                            if (pp == null || pp.IsReadOnly || !pp.Set(newSym.Id))
                                throw new InvalidOperationException($"掃掠 {IdVal(sw.Id)} 的輪廓參數無法設定（可能是草圖輪廓，不是輪廓族）");
                        }
                        SetProfileOrientation(sw, angle, flipH, flipV, warnings);
                        changed.Add(new { sweepId = IdVal(sw.Id), before, after = sw.ProfileSymbol?.Profile?.Name ?? before });
                    }
                    if (changed.Count == 0) { t.RollBack(); return PortUtil.Fail("族群裡沒有符合的掃掠"); }
                    if (apply) t.Commit(); else t.RollBack();
                }
                if (apply) fdoc.LoadFamily(doc, FamilyLoad.KeepProjectValues);
            }
            finally { fdoc.Close(false); }
            return PortUtil.Ok(new { applied = apply, family = famName, sweeps = changed, warnings });
        }

        // 輪廓角度／翻轉：參數名稱依版本與語系不同，逐一嘗試
        private static void SetProfileOrientation(Sweep sw, double? angleDeg, bool? flipH, bool? flipV, List<string> warnings)
        {
            if (angleDeg.HasValue && !TrySet(sw, new[] { "PROFILE_ANGLE" }, new[] { "角度", "Angle" }, angleDeg.Value * Math.PI / 180, null))
                warnings.Add("找不到掃掠輪廓的「角度」參數，角度未設定");
            if (flipH.HasValue && !TrySet(sw, new[] { "PROFILE_FLIPPED_HOR" }, new[] { "水平翻轉", "Horizontal Profile Flip", "Flipped Horizontally" }, null, flipH.Value ? 1 : 0))
                warnings.Add("找不到掃掠輪廓的「水平翻轉」參數，未設定");
            if (flipV.HasValue && !TrySet(sw, new[] { "PROFILE_FLIPPED_VERT" }, new[] { "垂直翻轉", "Vertical Profile Flip", "Flipped Vertically" }, null, flipV.Value ? 1 : 0))
                warnings.Add("找不到掃掠輪廓的「垂直翻轉」參數，未設定");
        }

        private static bool TrySet(Element e, string[] bips, string[] names, double? dbl, int? integer)
        {
            var cands = new List<Parameter?>();
            foreach (var b in bips) if (Enum.TryParse(b, out BuiltInParameter bip)) cands.Add(e.get_Parameter(bip));
            foreach (var n in names) cands.Add(e.LookupParameter(n));
            var p = cands.FirstOrDefault(x => x != null && !x.IsReadOnly);
            if (p == null) return false;
            if (dbl.HasValue) return p.Set(dbl.Value);
            return p.Set(integer!.Value);
        }

        private string FindTemplate(string? given)
        {
            if (!string.IsNullOrWhiteSpace(given))
            {
                if (File.Exists(given)) return given!;
                var hit = SearchTemplates(Path.GetFileName(given!)).FirstOrDefault();
                if (hit != null) return hit;
                throw new ArgumentException("找不到族群樣板 " + given);
            }
            return SearchTemplates("公制一般模型.rft").Concat(SearchTemplates("Metric Generic Model.rft")).FirstOrDefault()
                   ?? throw new InvalidOperationException("找不到公制一般模型.rft，請用 template 指定樣板路徑");
        }

        private IEnumerable<string> SearchTemplates(string file)
        {
            var roots = new List<string>();
            var root = _uiApp.Application.FamilyTemplatePath;
            if (!string.IsNullOrEmpty(root)) { roots.Add(root); var up = Path.GetDirectoryName(root); if (up != null) roots.Add(up); }
            roots.Add(@"C:\ProgramData\Autodesk\RVT " + _uiApp.Application.VersionNumber + @"\Family Templates");
            foreach (var r in roots.Distinct())
            {
                if (!Directory.Exists(r)) continue;
                string[] found;
                try { found = Directory.GetFiles(r, file, SearchOption.AllDirectories); } catch { continue; }
                foreach (var f in found) yield return f;
            }
        }

#if REVIT2024_OR_GREATER || NET8_0_OR_GREATER
        private static long IdVal(ElementId id) => id.Value; private static ElementId Eid(long v) => new ElementId(v);
#else
        private static long IdVal(ElementId id) => id.IntegerValue; private static ElementId Eid(long v) => new ElementId((int)v);
#endif
        private static double[] P3(XYZ p) => new[] { Math.Round(p.X * MM, 1), Math.Round(p.Y * MM, 1), Math.Round(p.Z * MM, 1) };
    }
}
