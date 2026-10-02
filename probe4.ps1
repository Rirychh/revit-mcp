[Console]::OutputEncoding=[Text.Encoding]::UTF8
$base='http://localhost:48884'
function J($r){ [Text.Encoding]::UTF8.GetString($r.RawContentStream.ToArray())|ConvertFrom-Json }
function G($p){ J (Invoke-WebRequest "$base$p" -UseBasicParsing -TimeoutSec 50) }
$v = G '/views'
"props: " + (($v.data | select -First 1).PSObject.Properties.Name -join ',')
"count: " + @($v.data).Count
$v.data | ? { ($_ | Out-String) -match '量體|樣板|Template' } | select -First 30 | % { ($_ | ConvertTo-Json -Compress) }
"--- diag/other lines inside site"
$all=@(); $off=0
do { $r=G "/elements?category=OST_Lines&viewId=5229038&limit=200&offset=$off"; $all+=$r.data.elements; $off+=200 } while($r.data.hasMore)
$all | ? { $_.bboxMinX -gt 3000 -and $_.bboxMaxX -lt 39000 -and $_.bboxMinY -gt 0 -and $_.bboxMaxY -lt 38500 -and ($_.bboxMaxY-$_.bboxMinY) -gt 5000 } | % { $d=(G "/elements/$($_.id)").data; "$($_.id) $($d.parameters.'線型') X $([int]$_.bboxMinX)~$([int]$_.bboxMaxX) Y $([int]$_.bboxMinY)~$([int]$_.bboxMaxY)" }
