@echo off
rem revit-cli：用指令列呼叫 Revit MCP 工具（說明見 dist\cli.js 開頭或 docs\CLI.md）
chcp 65001 >nul
node "%~dp0dist\cli.js" %*
