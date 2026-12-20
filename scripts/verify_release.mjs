// Revit MCP — © 2026 Rita (Rirychh)
// https://github.com/Rirychh/revit-mcp
// SPDX-License-Identifier: MIT
// 發布前自我檢查：用同事電腦上的同一段程式驗證剛簽好的安裝包。
// 用法：node scripts/verify_release.mjs <安裝包.zip> <公鑰檔 X=/Y=>
import * as fs from "node:fs";
import * as path from "node:path";
import { verifyRelease } from "../dist/services/releaseVerify.js";
const [zip, keyFile] = process.argv.slice(2);
if (!zip || !keyFile) { console.error("用法：node scripts/verify_release.mjs <zip> <公鑰檔>"); process.exit(2); }
const name = path.basename(zip);
const ver = /_v(\d+\.\d+\.\d+)\.zip$/i.exec(name)?.[1];
if (!ver) { console.error(`檔名沒有版本：${name}`); process.exit(2); }
try {
  const info = await verifyRelease({ zipPath: zip, sigText: fs.readFileSync(zip + ".sig", "utf8"), keyText: fs.readFileSync(keyFile, "utf8"), fileName: name, version: ver });
  console.log(`OK ${info.file} v${info.version} sha256=${info.sha256}`);
} catch (e) { console.error(`驗證失敗：${e.message}`); process.exit(1); }
