using Autodesk.Revit.DB;
using Newtonsoft.Json.Linq;

namespace RevitMcpAddin.Handlers
{
    /// <summary>
    /// 把 JSON 頂點迴圈轉成 Revit 曲線（mm → ft），樓板建立與編輯外框共用。
    /// 頂點格式：
    ///   [x, y]          這一點到下一點畫直線
    ///   [x, y, mx, my]  這一點到下一點畫弧線，弧線通過 (mx, my)（建議取弧線中點）
    /// 弧線用真正的 Arc，不拆成短直線，所以不會產生「草圖中的線稍微偏離軸」的小段。
    /// </summary>
    public static class LoopCurves
    {
        private const double MM = 304.8;

        public static List<Curve> Build(JToken? t, double z, double minSegFt)
        {
            var pts = new List<XYZ>();
            var mids = new List<XYZ?>();
            foreach (var p in (t as JArray) ?? new JArray())
            {
                if (p is not JArray a || a.Count < 2) continue;
                pts.Add(new XYZ((double)a[0] / MM, (double)a[1] / MM, z));
                mids.Add(a.Count >= 4 ? new XYZ((double)a[2] / MM, (double)a[3] / MM, z) : null);
            }
            // 首尾重複的點去掉（保留首點的弧線設定）
            if (pts.Count > 1 && pts[0].DistanceTo(pts[pts.Count - 1]) < minSegFt) { pts.RemoveAt(pts.Count - 1); mids.RemoveAt(mids.Count - 1); }
            var cp = new List<XYZ>(); var cm = new List<XYZ?>();
            for (int i = 0; i < pts.Count; i++)
            {
                if (cp.Count > 0 && cp[cp.Count - 1].DistanceTo(pts[i]) < minSegFt) continue;
                cp.Add(pts[i]); cm.Add(mids[i]);
            }
            if (cp.Count < 2 || (cp.Count < 3 && cm.All(m => m == null)))
                throw new ArgumentException("迴圈至少要 3 個不重複的點（有弧線時至少 2 點）。");

            var cs = new List<Curve>();
            for (int i = 0; i < cp.Count; i++)
            {
                var a = cp[i]; var b = cp[(i + 1) % cp.Count]; var m = cm[i];
                if (m != null)
                {
                    // 中點不能和端點重合、也不能三點共線
                    var cross = (b - a).CrossProduct(m - a).GetLength();
                    if (m.DistanceTo(a) < minSegFt || m.DistanceTo(b) < minSegFt || cross < 1e-6)
                        throw new ArgumentException($"第 {i + 1} 段弧線的中點無效（和端點重合或三點共線）。");
                    cs.Add(Arc.Create(a, b, m));
                }
                else cs.Add(Line.CreateBound(a, b));
            }
            return cs;
        }

        /// <summary>迴圈面積（m²），弧線以細分點計算。</summary>
        public static double AreaM2(IEnumerable<Curve> loop)
        {
            double s = 0;
            foreach (var c in loop)
            {
                var ps = c.Tessellate();
                for (int i = 0; i + 1 < ps.Count; i++) s += ps[i].X * ps[i + 1].Y - ps[i + 1].X * ps[i].Y;
            }
            return Math.Abs(s / 2) * 0.09290304;
        }
    }
}
