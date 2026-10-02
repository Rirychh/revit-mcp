[Console]::OutputEncoding=[Text.Encoding]::UTF8
$base='http://localhost:48884'
function J($r){ [Text.Encoding]::UTF8.GetString($r.RawContentStream.ToArray())|ConvertFrom-Json }
function G($p){ J (Invoke-WebRequest "$base$p" -UseBasicParsing -TimeoutSec 50) }
"doc: " + (G '/info').data.activeDocument
"--- view templates (all views list, IsTemplate?)"
$v = G '/views'
$v.data | ? { $_.name -match '量體|出圖' -or $_.isTemplate } | select -First 40 | % { "$($_.id) | $($_.name) | $($_.viewType) | tpl=$($_.isTemplate)" }
"--- property lines"
$e = G '/elements?category=OST_SiteProperty&limit=50'
$e.data.elements | % { "$($_.id) | $($_.name) | $($_.typeName) | X $($_.bboxMinX)~$($_.bboxMaxX) Y $($_.bboxMinY)~$($_.bboxMaxY) | grp=$($_.groupName)" }
"--- lines at 1F by group/style (first of each)"
$l = G '/elements?category=OST_Lines&viewId=5229038&limit=20'
$l.data.elements | % { "$($_.id) | grp=$($_.groupName) | X $($_.bboxMinX)~$($_.bboxMaxX) Y $($_.bboxMinY)~$($_.bboxMaxY)" }
