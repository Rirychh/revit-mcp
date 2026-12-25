# Revit MCP — © 2026 Rita (Rirychh)
# https://github.com/Rirychh/revit-mcp
# SPDX-License-Identifier: MIT

# ============================================================
# 安裝包端到端測試（CI 用，不需要 Revit 或 Claude Desktop）：
#   解開 build-release.ps1 產生的 zip → 模擬「從網路下載」的檔案標記 → 用 -TestRoot 跑安裝
#   → 檢查增益集、MCP server、Claude 設定 → 用安裝好的 node.exe 啟動 server 問 tools/list
#   → 移除 → 檢查清乾淨且其他設定保留
# 用法：powershell -ExecutionPolicy Bypass -File test_install.ps1 -Zip <安裝包.zip>
# 存檔必須 UTF-8 with BOM（Windows PowerShell 5.1 才讀得懂中文）
# ============================================================
param([Parameter(Mandatory = $true)][string]$Zip)
$ErrorActionPreference = "Stop"
$fails = 0
function Check([string]$name, [bool]$ok, [string]$detail = "") {
    if ($ok) { Write-Output "  PASS  $name" } else { $script:fails++; Write-Output "  FAIL  $name  $detail" }
}

$work = Join-Path $env:TEMP ("revitmcp_test_" + [guid]::NewGuid().ToString("N").Substring(0, 8))
$unz  = Join-Path $work "unzipped"
$root = Join-Path $work "root"
New-Item -ItemType Directory -Force $unz, $root | Out-Null
Expand-Archive -Path $Zip -DestinationPath $unz
$stage = Get-ChildItem $unz -Directory | Select-Object -First 1
Check "zip 裡有安裝程式與 payload" ((Test-Path (Join-Path $stage.FullName "install_revitmcp.ps1")) -and (Test-Path (Join-Path $stage.FullName "payload")) -and @(Get-ChildItem $stage.FullName -Filter *.hta).Count -eq 1)

# 模擬從網路下載：每個檔案加上 Zone.Identifier（ZoneId=3＝網際網路）
Get-ChildItem $stage.FullName -Recurse -File | ForEach-Object { Set-Content -Path $_.FullName -Stream Zone.Identifier -Value "[ZoneTransfer]`r`nZoneId=3" }

# 假裝這台電腦裝了 Revit 2024、2025；Claude Desktop 已有一份含其他 server 的設定
foreach ($v in 2024, 2025) { $d = Join-Path $root "Revit $v"; New-Item -ItemType Directory -Force $d | Out-Null; Set-Content (Join-Path $d "Revit.exe") "x" }
$cfgDir = Join-Path $root "Roaming\Claude"; New-Item -ItemType Directory -Force $cfgDir | Out-Null
$cfg = Join-Path $cfgDir "claude_desktop_config.json"
[IO.File]::WriteAllText($cfg, '{"mcpServers":{"other":{"command":"other.exe","args":[]}},"theme":"dark"}', (New-Object Text.UTF8Encoding($false)))

function Run-Installer([string]$mode) {
    & powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $stage.FullName "install_revitmcp.ps1") -Mode $mode -TestRoot $root
    return $LASTEXITCODE
}

# ── 安裝 ──
$rc = Run-Installer "install"
$prog = Get-Content (Join-Path $env:TEMP "revitmcp_progress.txt") -Encoding Unicode
Check "安裝結束碼 0 且回報 DONE" ($rc -eq 0 -and ($prog -match "^DONE\|")) "rc=$rc progress=$($prog -join ' / ')"

$rules = Join-Path $root "Local\revit-mcp\rules.json"
Check "沒有 rules.json 時預設精簡模式" ((Test-Path $rules) -and ((Get-Content $rules -Raw | ConvertFrom-Json).mode -eq "meta"))
[IO.File]::WriteAllText($rules, '{ "mode": "full", "checkOwnership": false }', (New-Object Text.UTF8Encoding($false)))
$rc = Run-Installer "install"
$r2 = Get-Content $rules -Raw | ConvertFrom-Json
Check "重新安裝不改已有的 mode 與其他設定" ($rc -eq 0 -and $r2.mode -eq "full" -and $r2.checkOwnership -eq $false)

foreach ($v in 2024, 2025) {
    $dll = Join-Path $root "Roaming\Autodesk\Revit\Addins\$v\RevitMcpAddin\RevitMcpAddin.dll"
    $man = Join-Path $root "Roaming\Autodesk\Revit\Addins\$v\RevitMcpAddin.addin"
    Check "Revit $v 增益集與 .addin 已安裝" ((Test-Path $dll) -and (Test-Path $man))
    if (Test-Path $dll) {
        $zone = @(Get-Item $dll -Stream * | Where-Object Stream -eq "Zone.Identifier")
        Check "Revit $v 的 DLL 已解除網路下載標記" ($zone.Count -eq 0)
    }
}
Check "沒有安裝 Revit 的版本不會多裝" (-not (Test-Path (Join-Path $root "Roaming\Autodesk\Revit\Addins\2023")))

$c = Get-Content $cfg -Raw | ConvertFrom-Json
$node = $c.mcpServers.revit.command; $entry = $c.mcpServers.revit.args[0]
Check "Claude 設定加入 revit，原本的設定保留" ($c.mcpServers.other.command -eq "other.exe" -and $c.theme -eq "dark" -and $node -and $entry)
Check "Claude 設定指向的 node.exe 與 server 存在" ((Test-Path $node) -and (Test-Path $entry)) "$node | $entry"
Check "設定檔沒有 BOM" ([IO.File]::ReadAllBytes($cfg)[0] -ne 0xEF)
Check "node.exe 已解除網路下載標記" (@(Get-Item $node -Stream * | Where-Object Stream -eq "Zone.Identifier").Count -eq 0)

# ── 用安裝好的 node.exe 啟動 server，問 tools/list ──
$srv = Split-Path (Split-Path $entry)
$smoke = Join-Path $srv "smoke_test.mjs"
$js = @'
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
const t = new StdioClientTransport({ command: process.argv[2], args: [process.argv[3]], stderr: "ignore",
  env: { ...process.env, REVIT_MCP_MODE: "full", LOCALAPPDATA: process.argv[4] } });
const c = new Client({ name: "smoke", version: "1" });
await c.connect(t);
const n = (await c.listTools()).tools.length;
console.log("TOOLS=" + n);
await c.close();
'@
[IO.File]::WriteAllText($smoke, $js, (New-Object Text.UTF8Encoding($false)))
$out = & $node $smoke $node $entry (Join-Path $root "Local") 2>&1
Remove-Item $smoke -Force
$n = 0; if (($out -join "`n") -match "TOOLS=(\d+)") { $n = [int]$Matches[1] }
Check "安裝好的 server 能啟動並列出工具（>150 支）" ($n -gt 150) "out=$($out -join ' ')"

# ── 移除 ──
$rc = Run-Installer "uninstall"
$c = Get-Content $cfg -Raw | ConvertFrom-Json
Check "移除結束碼 0" ($rc -eq 0)
Check "移除後增益集與 server 都不在" (-not (Test-Path (Join-Path $root "Roaming\Autodesk\Revit\Addins\2024\RevitMcpAddin.addin")) -and -not (Test-Path (Join-Path $root "Local\Rirychh\RevitMCP")))
Check "移除後 Claude 設定只拿掉 revit" (-not ($c.mcpServers.PSObject.Properties.Name -contains "revit") -and $c.mcpServers.other.command -eq "other.exe")

Remove-Item $work -Recurse -Force -ErrorAction SilentlyContinue
if ($fails) { Write-Output "$fails 項失敗"; exit 1 }
Write-Output "全部通過"
