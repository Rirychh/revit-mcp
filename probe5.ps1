[Console]::OutputEncoding=[Text.Encoding]::UTF8
$base='http://localhost:48884'
function J($r){ [Text.Encoding]::UTF8.GetString($r.RawContentStream.ToArray())|ConvertFrom-Json }
function G($p){ J (Invoke-WebRequest "$base$p" -UseBasicParsing -TimeoutSec 55) }
"doc: " + (G '/info').data.activeDocument
$q='minX=-5000&minY=-3000&maxX=40000&maxY=41000&limit=500'
foreach($c in 'OST_Lines','OST_SiteProperty','OST_SitePropertyLineSegment'){
  $off=0; $all=@()
  do { $r=G "/elements/linked?category=$c&$q&offset=$off"; $all+=$r.data.elements; $off+=500 } while($r.data.hasMore -and $off -lt 5000)
  "== $c n=$($all.Count) total=$($r.data.total)"
  $all | ? { $len=[Math]::Sqrt([Math]::Pow($_.bboxMax.x-$_.bboxMin.x,2)+[Math]::Pow($_.bboxMax.y-$_.bboxMin.y,2)); $len -gt 8000 } | group typeName | % { "  [$($_.Name)] n=$($_.Count)"; $_.Group | select -First 6 | % { "    $($_.id) $([int]$_.bboxMin.x),$([int]$_.bboxMin.y) -> $([int]$_.bboxMax.x),$([int]$_.bboxMax.y) z=$($_.bboxMin.z)" } }
}
