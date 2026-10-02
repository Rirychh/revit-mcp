[Console]::OutputEncoding=[Text.Encoding]::UTF8
$base='http://localhost:48884'
function J($r){ [Text.Encoding]::UTF8.GetString($r.RawContentStream.ToArray())|ConvertFrom-Json }
function Call($m,$p,$o){ $b=[Text.Encoding]::UTF8.GetBytes(($o|ConvertTo-Json -Depth 5 -Compress)); J (Invoke-WebRequest -Method $m -Uri "$base$p" -ContentType 'application/json; charset=utf-8' -Body $b -UseBasicParsing) }
$doc=(J (Invoke-WebRequest "$base/info" -UseBasicParsing)).data.activeDocument
if($doc -notlike '*15F*'){ "ABORT: active doc = $doc"; exit 1 }
$ids=5229168,5229158,5229038,5229048,5229058,5229068,5229078,5229088,5229098,5229108,5229118,5229128,5229138,5229148
foreach($id in $ids){
  $c=Call 'Post' '/views/crop' @{viewId=$id; mode='manual'; axis='both'; leftMm=-5432; rightMm=40334; bottomMm=-3132; topMm=41141; apply=$true}
  "$id $($c.data.viewName) $($c.data.after.widthMm)x$($c.data.after.heightMm) $($c.error)"
}
$lay=J (Invoke-WebRequest "$base/sheets/layout?number=A2-" -UseBasicParsing)
$plan=@(); foreach($s in $lay.data.sheets){ foreach($v in $s.viewports){ if($ids -contains [int64]$v.viewId){ $plan+=[pscustomobject]@{sheet=$s.number; vp=$v.viewportId; view=$v.viewId} } } }
$d=Call 'Post' '/drafting/delete' @{elementIds=@($plan|%{$_.vp}); apply=$true}
"deleted=$($d.data.deleted) failed=$($d.data.failed -join ';')"
foreach($p in $plan){ $r=Call 'Post' '/sheets/place' @{sheetNumber=$p.sheet; items=@(@{viewId=$p.view; xMm=423; yMm=365}); dryRun=$false}; "$($p.sheet) placed=$($r.data.placed) $($r.data.warnings -join ';')" }
$lay=J (Invoke-WebRequest "$base/sheets/layout?number=A2-" -UseBasicParsing)
$lay.data.sheets | sort number | % { $s=$_; $s.viewports | ? { $ids -contains [int64]$_.viewId } | % { "{0} {1} x:{2:N0}~{3:N0} y:{4:N0}~{5:N0}" -f $s.number,$_.viewName,($_.cxMm-$_.wMm/2),($_.cxMm+$_.wMm/2),($_.cyMm-$_.hMm/2),($_.cyMm+$_.hMm/2) } }
