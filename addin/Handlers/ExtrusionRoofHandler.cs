// Revit MCP — © 2026 Rita (Rirychh)
// https://github.com/Rirychh/revit-mcp
// SPDX-License-Identifier: MIT

using Autodesk.Revit.DB;
using Newtonsoft.Json.Linq;

namespace RevitMcpAddin.Handlers
{
    /// <summary>
    /// POST /model/extrusion-roof
    /// 沿一條平面折線，每一直線段建一片「擠出屋頂」：剖面在段起點、垂直於該段的立面上，往段方向擠出整段長。
    /// 用途：階梯看台、折板。屋頂是牆可以「附著頂部」的目標（一般模型族群不行）。
    /// 輸入 mm：pathPoints [[x,y],...]、profile [[u,v],...]（開放折線，u 正向＝路徑行進方向的右手側，v 相對 pathZMm 向上）、
    ///   pathZMm、levelName、roofType、extendStartMm／extendEndMm（每段兩端外延，轉角用）、apply。
    /// 屋頂厚度依屋頂類型；剖面線是屋頂頂面。
    /// </summary>
    public class ExtrusionRoofHandler
    {
        private readonly Document _doc;
        public ExtrusionRoofHandler(Document doc) { _doc = doc; }
        private const double MM = 304.8;

        public string Create(string body)
        {
            var r = PortUtil.Body(body);
            bool apply = (bool?)r["apply"] ?? false;
            var path = (r["pathPoints"] as JArray)?.Select(p => new XYZ((double)p[0]! / MM, (double)p[1]! / MM, 0)).ToList();
            var prof = (r["profile"] as JArray)?.Select(p => (u: (double)p[0]! / MM, v: (double)p[1]! / MM)).ToList();
            if (path == null || path.Count < 2) return PortUtil.Fail("pathPoints 至少 2 點");
            if (prof == null || prof.Count < 2) return PortUtil.Fail("profile 至少 2 點（開放折線）");
            double z0 = ((double?)r["pathZMm"] ?? 0) / MM;
            double extS = ((double?)r["extendStartMm"] ?? 0) / MM, extE = ((double?)r["extendEndMm"] ?? 0) / MM;

            var levels = new FilteredElementCollector(_doc).OfClass(typeof(Level)).Cast<Level>().ToList();
            string? lvName = (string?)r["levelName"];
            var level = lvName != null ? levels.FirstOrDefault(l => l.Name == lvName) : levels.OrderBy(l => Math.Abs(l.Elevation - z0)).First();
            if (level == null) return PortUtil.Fail("找不到樓層 " + lvName);

            var types = new FilteredElementCollector(_doc).OfClass(typeof(RoofType)).Cast<RoofType>().ToList();
            string? tn = (string?)r["roofType"];
            var rtype = tn != null ? types.FirstOrDefault(t => t.Name == tn) : types.FirstOrDefault();
            if (rtype == null) return PortUtil.Fail("找不到屋頂類型 " + tn + "；可用：" + string.Join("、", types.Select(t => t.Name)));

            var view = new FilteredElementCollector(_doc).OfClass(typeof(ViewPlan)).Cast<ViewPlan>().FirstOrDefault(v => !v.IsTemplate);
            if (view == null) return PortUtil.Fail("找不到可用的平面視圖（建立參考平面需要）");

            var made = new List<object>(); var errors = new List<string>();
            using (var t = new Transaction(_doc, "MCP 擠出屋頂"))
            {
                t.Start();
                for (int i = 0; i + 1 < path.Count; i++)
                {
                    var a = path[i]; var b = path[i + 1];
                    var d = (b - a); double len = d.GetLength();
                    if (len < 1e-6) continue;
                    d = d.Normalize();
                    var right = new XYZ(d.Y, -d.X, 0);           // 行進方向右手側
                    var origin = new XYZ(a.X, a.Y, z0) - d * extS;
                    try
                    {
                        // 參考平面：含 right 與 Z 軸、法向＝d
                        var rp = _doc.Create.NewReferencePlane2(origin, origin + right * 10, origin + XYZ.BasisZ * 10, view);
                        rp.Name = $"MCP_擠出屋頂_{Guid.NewGuid().ToString("N").Substring(0, 6)}";
                        var ca = new CurveArray();
                        for (int k = 0; k + 1 < prof.Count; k++)
                        {
                            var p0 = origin + right * prof[k].u + XYZ.BasisZ * prof[k].v;
                            var p1 = origin + right * prof[k + 1].u + XYZ.BasisZ * prof[k + 1].v;
                            if (p0.DistanceTo(p1) < 1e-6) continue;
                            ca.Append(Line.CreateBound(p0, p1));
                        }
                        double total = len + extS + extE;
                        double sgn = rp.Normal.DotProduct(d) >= 0 ? 1 : -1;
                        var roof = _doc.Create.NewExtrusionRoof(ca, rp, level, rtype, sgn > 0 ? 0 : -total, sgn > 0 ? total : 0);
                        made.Add(new { segment = i, roofId = Id(roof.Id), refPlaneId = Id(rp.Id), lengthMm = Math.Round(total * MM) });
                    }
                    catch (Exception ex) { errors.Add($"第 {i} 段：{ex.Message.Split('\n')[0]}"); }
                }
                if (errors.Count > 0 || !apply) t.RollBack(); else t.Commit();
            }
            if (errors.Count > 0) return PortUtil.Fail("擠出屋頂失敗，模型沒有變更：" + string.Join("；", errors));
            return PortUtil.Ok(new { applied = apply, level = level.Name, roofType = rtype.Name, roofs = made });
        }

#if REVIT2024_OR_GREATER || NET8_0_OR_GREATER
        private static long Id(ElementId id) => id.Value;
#else
        private static long Id(ElementId id) => id.IntegerValue;
#endif
    }
}
