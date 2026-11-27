// Revit MCP — © 2026 Rita (Rirychh)
// https://github.com/Rirychh/revit-mcp
// SPDX-License-Identifier: MIT

using Autodesk.Revit.DB;
using Autodesk.Revit.DB.Architecture;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;
using RevitMcpAddin.Models;

namespace RevitMcpAddin.Handlers
{
    /// <summary>
    /// 編輯原生地界線（PropertyLine）的草圖：用 SketchEditScope 開啟草圖、刪除指定曲線、加入新線段。
    /// mode=inspect：列出草圖曲線（ModelCurve id、種類、端點、弧中點）與 IsSketchEditingSupported。
    /// mode=replace：removeCurveIds 刪除＋add 新增（{start:[x,y], end:[x,y], mid?:[x,y]}，mm，內部座標；有 mid 為三點弧）。
    /// apply=false 只預檢（檢查 id 屬於草圖、線段可建立、結果端點是否成封閉迴圈），apply=true 執行。
    /// </summary>
    public class PropertyLineEditHandler
    {
        private readonly Document _doc;
        public PropertyLineEditHandler(Document doc) { _doc = doc; }
        private const double MM = 304.8;

        public string Edit(string body)
        {
            var req = string.IsNullOrWhiteSpace(body) ? new JObject() : JObject.Parse(body);
            string mode = (string?)req["mode"] ?? "inspect";
            bool apply = (bool?)req["apply"] ?? false;

            var pls = new FilteredElementCollector(_doc).OfClass(typeof(PropertyLine)).Cast<PropertyLine>().ToList();
            PropertyLine? pl;
            var idTok = req["propertyLineId"];
            if (idTok != null && idTok.Type != JTokenType.Null)
                pl = _doc.GetElement(Eid((long)idTok)) as PropertyLine;
            else if (pls.Count == 1) pl = pls[0];
            else return Fail($"模型裡有 {pls.Count} 條地界線，請給 propertyLineId（ids: {string.Join(",", pls.Select(p => p.Id.ToString()))}）");
            if (pl == null) return Fail("找不到該地界線");

            var sketchIds = pl.GetDependentElements(new ElementClassFilter(typeof(Sketch)));
            if (sketchIds.Count == 0)
                return Fail("這條地界線沒有草圖（可能是表格式地界線），無法用草圖編輯");
            var sk = (Sketch)_doc.GetElement(sketchIds[0]);

            bool supported;
            using (var probe = new SketchEditScope(_doc, "probe"))
                supported = probe.IsSketchEditingSupported(sk.Id);

            var curves = new List<object>();
            var curveIds = new HashSet<long>();
            int loopIdx = 0;
            foreach (CurveArray arr in sk.Profile)
            {
                foreach (Curve c in arr)
                {
                    long cid = c.Reference != null ? IdVal(c.Reference.ElementId) : -1;
                    curveIds.Add(cid);
                    curves.Add(new
                    {
                        curveId = cid,
                        loop = loopIdx,
                        kind = c is Arc ? "Arc" : c.GetType().Name,
                        start = P(c.GetEndPoint(0)),
                        end = P(c.GetEndPoint(1)),
                        mid = c is Arc ? P(c.Evaluate(0.5, true)) : null,
                        radiusMm = c is Arc a ? Math.Round(a.Radius * MM, 1) : (double?)null,
                        lengthMm = Math.Round(c.Length * MM, 1),
                    });
                }
                loopIdx++;
            }

            if (mode == "inspect")
                return Ok(new { propertyLineId = IdVal(pl.Id), name = pl.Name, sketchId = IdVal(sk.Id), sketchEditingSupported = supported, loops = loopIdx, curves });

            if (mode != "replace") return Fail("mode 只能是 inspect 或 replace");
            if (!supported) return Fail("Revit 回報這條地界線的草圖不支援 API 編輯（IsSketchEditingSupported=false）");

            var remove = (req["removeCurveIds"] as JArray)?.Select(t => (long)t).ToList() ?? new List<long>();
            var bad = remove.Where(i => !curveIds.Contains(i)).ToList();
            if (bad.Count > 0) return Fail("這些 id 不在地界線草圖內：" + string.Join(",", bad));

            double z = sk.SketchPlane.GetPlane().Origin.Z;
            var newCurves = new List<Curve>();
            var addArr = req["add"] as JArray ?? new JArray();
            int k = 0;
            foreach (var s in addArr)
            {
                XYZ p0 = X(s["start"]!, z), p1 = X(s["end"]!, z);
                var m = s["mid"];
                try
                {
                    newCurves.Add(m != null && m.Type != JTokenType.Null ? Arc.Create(p0, p1, X(m, z)) : Line.CreateBound(p0, p1));
                }
                catch (Exception ex) { return Fail($"add[{k}] 無法建立線段：{ex.Message}"); }
                k++;
            }

            // 封閉檢查：保留的曲線＋新曲線，端點度數都要是偶數
            var ends = new List<XYZ>();
            foreach (CurveArray arr in sk.Profile)
                foreach (Curve c in arr)
                    if (c.Reference == null || !remove.Contains(IdVal(c.Reference.ElementId)))
                    { ends.Add(c.GetEndPoint(0)); ends.Add(c.GetEndPoint(1)); }
            foreach (var c in newCurves) { ends.Add(c.GetEndPoint(0)); ends.Add(c.GetEndPoint(1)); }
            double tol = 0.5 / MM; // 0.5 mm
            var open = new List<double[]>();
            for (int i = 0; i < ends.Count; i++)
            {
                int cnt = ends.Count(e => e.DistanceTo(ends[i]) < tol);
                if (cnt % 2 == 1) open.Add(P(ends[i]));
            }

            var preview = new
            {
                applied = false,
                propertyLineId = IdVal(pl.Id),
                removeCount = remove.Count,
                addCount = newCurves.Count,
                newLengthsMm = newCurves.Select(c => Math.Round(c.Length * MM, 1)).ToList(),
                closed = open.Count == 0,
                openEnds = open.Distinct().Take(20).ToList(),
            };
            if (!apply) return Ok(preview);
            if (open.Count > 0) return Fail("結果不是封閉迴圈，未執行；openEnds 見預檢");

            var scope = new SketchEditScope(_doc, "MCP 編輯地界線");
            scope.Start(sk.Id);
            var created = new List<long>();
            using (var t = new Transaction(_doc, "MCP 地界線草圖修改"))
            {
                t.Start();
                foreach (var id in remove) _doc.Delete(Eid(id));
                foreach (var c in newCurves)
                    created.Add(IdVal(_doc.Create.NewModelCurve(c, sk.SketchPlane).Id));
                t.Commit();
            }
            scope.Commit(new SwallowWarnings());
            return Ok(new { applied = true, propertyLineId = IdVal(pl.Id), removed = remove.Count, createdCurveIds = created });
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
        private static double[] P(XYZ p) => new[] { Math.Round(p.X * MM, 1), Math.Round(p.Y * MM, 1) };
        private static XYZ X(JToken t, double z) => new XYZ((double)t[0]! / MM, (double)t[1]! / MM, z);
        private static string Ok(object o) => JsonConvert.SerializeObject(ApiResponse<object>.Ok(o));
        private static string Fail(string m) => JsonConvert.SerializeObject(ApiResponse<object>.Fail(m));
    }
}


