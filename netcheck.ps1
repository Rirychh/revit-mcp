[Console]::OutputEncoding=[Text.Encoding]::UTF8
"Public: " + (Test-Path '\\data.bioarch.com.tw\Public')
"Share: " + (Test-Path '\\data.bioarch.com.tw\Share')
"ping: " + (Test-Connection data.bioarch.com.tw -Count 1 -Quiet)
$p='\\data.bioarch.com.tw\Public\工作區\專案\2026年\2600 開發中'
"2600: " + (Test-Path -LiteralPath $p)
Get-ChildItem -LiteralPath $p -Directory -ErrorAction SilentlyContinue | ? Name -like '2629*' | % { "  " + $_.FullName }
