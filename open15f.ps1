$p='\\data.bioarch.com.tw\Public\工作區\專案\2026年\2600 開發中\2629 彰化商業銀行基隆倉庫危老重建案興建工程委託規劃設計監造技術服務案\07開發、競圖階段\13_3Dmodel\02_發展模型.圖說(同事工作模型)\0_PEIHSUN\2_PROGRAM 2_高層建築\建築量體檔_高層方案(15F).rvt'
if(-not (Test-Path -LiteralPath $p)){ "NOT FOUND"; exit 1 }
Start-Process 'C:\Program Files\Autodesk\Revit 2024\Revit.exe' -ArgumentList ('"' + $p + '"')
"started"
