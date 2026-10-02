$share=(Get-ChildItem '\\data.bioarch.com.tw\Share' -Directory | ? Name -like '99*' | select -First 1).FullName
$pkg=Join-Path $share ('334 ' + [char]0x912D + [char]0x4F69 + [char]0x6D35)
$pkg=(Get-ChildItem $pkg -Directory | ? Name -like 'RevitMCP*').FullName
$f=(Get-ChildItem $pkg -File -Filter *.txt | ? Length -gt 1000).FullName


$t=[IO.File]::ReadAllText($f,[Text.Encoding]::UTF8).Replace(("2026/10/02 " + [char]0x4E0B + [char]0x5348 + [char]0x66F4 + [char]0x65B0),("2026/10/02 " + [char]0x7B2C + [char]0x4E8C + [char]0x6B21 + [char]0x66F4 + [char]0x65B0))
[IO.File]::WriteAllText($f,$t,(New-Object Text.UTF8Encoding $true))
"ok"
