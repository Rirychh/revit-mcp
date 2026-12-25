using Autodesk.Revit.DB;
using System;
using System.Collections.Generic;
using System.Linq;

namespace RevitMcpAddin.Handlers
{
    /// <summary>
    /// 線性尺寸類型的自動判定（沒指定 dimensionTypeName 時），依序：
    ///   1. 這張視圖既有的線性尺寸裡最多的類型
    ///   2. 同比例的其他視圖裡最多的類型
    ///   3. naming.json 的 dimensionTypes：{ "100": "類型名", "50": "類型名", "default": "類型名" }
    ///   4. 都沒有 → Revit 專案預設（回傳 null）
    /// 有指定名稱時：完全相同優先，其次部分符合；找不到就丟例外並列出可用的類型。
    /// </summary>
    internal static class DimTypePicker
    {
        public static (DimensionType? type, string rule) Pick(Document doc, View view, string? name)
        {
            var linear = new FilteredElementCollector(doc).OfClass(typeof(DimensionType)).Cast<DimensionType>()
                .Where(t => t.StyleType == DimensionStyleType.Linear && !string.IsNullOrEmpty(t.Name)).ToList();

            if (!string.IsNullOrWhiteSpace(name))
            {
                var hit = linear.FirstOrDefault(t => t.Name == name)
                    ?? linear.FirstOrDefault(t => t.Name.IndexOf(name!, StringComparison.OrdinalIgnoreCase) >= 0);
                if (hit == null)
                    throw new ArgumentException("找不到線性尺寸類型「" + name + "」。可用：" + string.Join("、", linear.Select(t => t.Name).Distinct().Take(40)));
                return (hit, hit.Name == name ? "指定" : "指定（部分符合）");
            }

            var dims = new FilteredElementCollector(doc).OfClass(typeof(Dimension)).Cast<Dimension>()
                .Where(d => !(d is SpotDimension) && d.DimensionType?.StyleType == DimensionStyleType.Linear && d.OwnerViewId != ElementId.InvalidElementId)
                .ToList();

            // 1. 同一張視圖
            var inView = MostUsed(dims.Where(d => d.OwnerViewId == view.Id));
            if (inView != null) return (inView, "這張視圖既有尺寸最常用的類型");

            // 2. 同比例的其他視圖
            int scale = SafeScale(view);
            if (scale > 0)
            {
                var scales = new Dictionary<ElementId, int>();
                int ScaleOf(ElementId id)
                {
                    if (!scales.TryGetValue(id, out var s)) scales[id] = s = doc.GetElement(id) is View v ? SafeScale(v) : 0;
                    return s;
                }
                var same = MostUsed(dims.Where(d => d.OwnerViewId != view.Id && ScaleOf(d.OwnerViewId) == scale));
                if (same != null) return (same, $"其他 1:{scale} 視圖最常用的類型");
            }

            // 3. naming.json
            var map = Naming.DimensionTypes;
            if (map != null)
            {
                string? want = (scale > 0 ? (string?)map[scale.ToString()] : null) ?? (string?)map["default"];
                if (!string.IsNullOrWhiteSpace(want))
                {
                    var hit = linear.FirstOrDefault(t => t.Name == want);
                    if (hit != null) return (hit, scale > 0 && map[scale.ToString()] != null ? $"naming.json 的 1:{scale} 設定" : "naming.json 的 default 設定");
                    return (null, $"naming.json 指定的「{want}」不在這個專案裡，改用 Revit 預設");
                }
            }

            return (null, scale > 0
                ? $"Revit 預設（這張視圖與其他 1:{scale} 視圖都沒有尺寸，naming.json 也沒有設定）"
                : "Revit 預設（這張視圖沒有尺寸，naming.json 也沒有設定）");
        }

        private static DimensionType? MostUsed(IEnumerable<Dimension> dims) =>
            dims.GroupBy(d => d.DimensionType!.Id).OrderByDescending(g => g.Count()).Select(g => g.First().DimensionType).FirstOrDefault();

        private static int SafeScale(View v) { try { return v.Scale; } catch { return 0; } }
    }
}
