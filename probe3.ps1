[Console]::OutputEncoding=[Text.Encoding]::UTF8
$base='http://localhost:48884'
function J($r){ [Text.Encoding]::UTF8.GetString($r.RawContentStream.ToArray())|ConvertFrom-Json }
function G($p){ J (Invoke-WebRequest "$base$p" -UseBasicParsing -TimeoutSec 50) }
$all=@(); $off=0
do { $r=G "/elements?category=OST_Lines&viewId=5229038&limit=200&offset=$off"; $all+=$r.data.elements; $off+=200 } while($r.data.hasMore)
# only lines near the site (within crop)
$near = $all | ? { $_.bboxMaxX -gt -5500 -and $_.bboxMinX -lt 40400 -and $_.bboxMaxY -gt -3200 -and $_.bboxMinY -lt 41200 }
"near lines: $($near.Count)"
$styled = foreach($x in $near){ $d=(G "/elements/$($x.id)").data; [pscustomobject]@{id=$x.id; grp=$x.groupName; style=($d.parameters.PSObject.Properties | ? { $_.Name -match '線型|樣式|Style' } | % { "$($_.Name)=$($_.Value)" }) -join ';'; bb="X $([int]$x.bboxMinX)~$([int]$x.bboxMaxX) Y $([int]$x.bboxMinY)~$([int]$x.bboxMaxY)"} }
$styled | group style | % { "== $($_.Name) n=$($_.Count)"; $_.Group | select -First 12 | % { "   $($_.id) grp=$($_.grp) $($_.bb)" } }
