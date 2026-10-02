[Console]::OutputEncoding=[Text.Encoding]::UTF8
$base='http://localhost:48884'
function J($r){ [Text.Encoding]::UTF8.GetString($r.RawContentStream.ToArray())|ConvertFrom-Json }
function Call($m,$p,$o){ $b=[Text.Encoding]::UTF8.GetBytes(($o|ConvertTo-Json -Depth 5 -Compress)); J (Invoke-WebRequest -Method $m -Uri "$base$p" -ContentType 'application/json; charset=utf-8' -Body $b -UseBasicParsing) }
$doc=(J (Invoke-WebRequest "$base/info" -UseBasicParsing)).data.activeDocument
if($doc -notlike '*15F*'){ "ABORT: active doc = $doc"; exit 1 }
$ids=5229168,5229158,5229038,5229048,5229058,5229068,5229078,5229088,5229098,5229108,5229118,5229128,5229138,5229148
foreach($id in $ids){ $e=Call 'Put' "/elements/$id" @{parameters=@{'標註裁剪'='1'}}; "$id annoCrop=$($e.data.parameters.'標註裁剪') $($e.error)" }
$lay=J (Invoke-WebRequest "$base/sheets/layout?number=A2-" -UseBasicParsing)
$plan=@()
foreach($s in $lay.data.sheets){ foreach($v in $s.viewports){ if($ids -contains [int64]$v.viewId){ $plan+=[pscustomobject]@{sheet=$s.number; vp=$v.viewportId; view=$v.viewId} } } }
"viewports to replace: $($plan.Count)"
$d=Call 'Post' '/drafting/delete' @{elementIds=@($plan|%{$_.vp}); apply=$true}
"deleted=$($d.data.deleted) failed=$($d.data.failed -join ';') $($d.error)"
foreach($p in $plan){
  $r=Call 'Post' '/sheets/place' @{sheetNumber=$p.sheet; items=@(@{viewId=$p.view; xMm=390; yMm=310}); dryRun=$false}
  "$($p.sheet) placed=$($r.data.placed) $($r.data.warnings -join ';') $($r.error)"
}
