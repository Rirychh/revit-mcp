[Console]::OutputEncoding=[Text.Encoding]::UTF8
function Get-All($cat){
  $all=@(); $off=0
  do {
    $u="http://localhost:48884/elements?category=$cat&viewId=5229038&limit=200&offset=$off"
    $r=Invoke-WebRequest $u -UseBasicParsing; $j=[Text.Encoding]::UTF8.GetString($r.RawContentStream.ToArray())|ConvertFrom-Json
    $all+=$j.data.elements; $off+=200
  } while($j.data.hasMore)
  $all
}
foreach($c in 'OST_Lines','OST_TextNotes'){
  $e = Get-All $c
  $grp = $e | group { if($_.groupName){$_.groupName}else{'(none)'} }
  foreach($g in $grp){
    $xs=$g.Group|%{$_.bboxMinX,$_.bboxMaxX}|?{$_ -ne $null}; $ys=$g.Group|%{$_.bboxMinY,$_.bboxMaxY}|?{$_ -ne $null}
    if(-not $xs){ $xs=$g.Group|%{$_.location.x}; $ys=$g.Group|%{$_.location.y} }
    "{0} [{1}] n={2} X {3:N0}~{4:N0} Y {5:N0}~{6:N0}" -f $c,$g.Name,$g.Count,($xs|measure -Min).Minimum,($xs|measure -Max).Maximum,($ys|measure -Min).Minimum,($ys|measure -Max).Maximum
  }
}
