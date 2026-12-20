// Revit MCP — © 2026 Rita (Rirychh)
// https://github.com/Rirychh/revit-mcp
// SPDX-License-Identifier: MIT
// 自動更新驗證測試：簽章、雜湊、版本、檔名，以及 autoUpdate 在各種情況下是否拒絕更新。
// 用法：npm run build && node test_update_verify.mjs
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { verifyRelease } from "./dist/services/releaseVerify.js";

let pass = 0, fail = 0;
const ok = (name, cond, extra = "") => { if (cond) { pass++; console.log("PASS", name); } else { fail++; console.log("FAIL", name, extra); } };
const b64u = (b) => Buffer.from(b).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

function newKey() {
  const { privateKey, publicKey } = crypto.generateKeyPairSync("ec", { namedCurve: "P-256" });
  const jwk = publicKey.export({ format: "jwk" });
  const std = (s) => Buffer.from(s.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("base64");
  return { privateKey, keyText: `X=${std(jwk.x)}\r\nY=${std(jwk.y)}\r\n` };
}
// 與授權管理.ps1 的 signrelease 相同格式
function makeSig(privateKey, info) {
  const payload = b64u(Buffer.from(JSON.stringify(info), "utf8"));
  const sig = crypto.sign("sha256", Buffer.from(payload, "ascii"), { key: privateKey, dsaEncoding: "ieee-p1363" });
  return JSON.stringify({ payload, sig: b64u(sig) });
}
const sha = (buf) => crypto.createHash("sha256").update(buf).digest("hex");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "rmcp-upd-test-"));
const name = "RevitMCP安裝包_v1.0.1.zip";
const zipBuf = crypto.randomBytes(4096);
const zipPath = path.join(tmp, "pkg.zip");
fs.writeFileSync(zipPath, zipBuf);
const A = newKey(), B = newKey();
const good = { v: 1, kind: "revitmcp-release", file: name, version: "1.0.1", size: zipBuf.length, sha256: sha(zipBuf) };

async function rejects(label, opts, needle) {
  try { await verifyRelease(opts); ok(label, false, "沒有被拒絕"); }
  catch (e) { ok(label, !needle || String(e.message).includes(needle), e.message); }
}
const base = { zipPath, keyText: A.keyText, fileName: name, version: "1.0.1" };

// ── 單元 ──
try { await verifyRelease({ ...base, sigText: makeSig(A.privateKey, good) }); ok("正確簽章通過", true); }
catch (e) { ok("正確簽章通過", false, e.message); }
await rejects("別人的私鑰簽 → 拒絕", { ...base, sigText: makeSig(B.privateKey, good) }, "簽章不符");
{
  const s = JSON.parse(makeSig(A.privateKey, good));
  const forged = { ...good, sha256: sha(Buffer.from("x")) };
  s.payload = b64u(Buffer.from(JSON.stringify(forged), "utf8"));   // 改內容但沿用舊簽章
  await rejects("改 payload 沿用舊簽章 → 拒絕", { ...base, sigText: JSON.stringify(s) }, "簽章不符");
}
await rejects("版本不符 → 拒絕", { ...base, sigText: makeSig(A.privateKey, { ...good, version: "1.0.0" }) }, "版本");
await rejects("檔名不符 → 拒絕", { ...base, sigText: makeSig(A.privateKey, { ...good, file: "RevitMCP安裝包_v9.9.9.zip" }) }, "簽章是給");
await rejects("kind 不對 → 拒絕", { ...base, sigText: makeSig(A.privateKey, { ...good, kind: "license" }) }, "不是 Revit MCP");
await rejects("簽章檔不是 JSON → 拒絕", { ...base, sigText: "hello" }, "不是 JSON");
await rejects("公鑰檔格式錯 → 拒絕", { ...base, keyText: "abc", sigText: makeSig(A.privateKey, good) }, "公鑰");
{
  const bad = Buffer.from(zipBuf); bad[100] ^= 0xff;
  const p = path.join(tmp, "bad.zip"); fs.writeFileSync(p, bad);
  await rejects("zip 改一個 byte → 拒絕", { ...base, zipPath: p, sigText: makeSig(A.privateKey, good) }, "SHA-256");
  const p2 = path.join(tmp, "short.zip"); fs.writeFileSync(p2, zipBuf.subarray(0, 4000));
  await rejects("zip 不完整 → 拒絕", { ...base, zipPath: p2, sigText: makeSig(A.privateKey, good) }, "大小");
}
{
  // 帶 BOM 的簽章檔（PowerShell 有時會寫 BOM）
  try { await verifyRelease({ ...base, sigText: "\uFEFF" + makeSig(A.privateKey, good) }); ok("簽章檔帶 BOM 仍可讀", true); }
  catch (e) { ok("簽章檔帶 BOM 仍可讀", false, e.message); }
}

// ── autoUpdate 整合（Linux 沒有 powershell，驗證通過後的解壓會失敗，只看驗證前的判斷） ──
const install = path.join(tmp, "install"), source = path.join(tmp, "share"), addins = path.join(tmp, "addins");
fs.mkdirSync(path.join(install, "server"), { recursive: true });
fs.mkdirSync(source, { recursive: true }); fs.mkdirSync(addins, { recursive: true });
fs.writeFileSync(path.join(install, "version.txt"), "RevitMCP 1.0.0  build test\r\n");
process.env.REVIT_MCP_INSTALL_DIR = install;
process.env.REVIT_MCP_UPDATE_SOURCE = source;
process.env.REVIT_MCP_ADDINS_ROOT = addins;
const { runUpdateNow, applyPendingAddins } = await import("./dist/services/autoUpdate.js");
const logFile = path.join(install, "update.log");
const lastLog = () => (fs.existsSync(logFile) ? fs.readFileSync(logFile, "utf8") : "");
const resetLog = () => fs.rmSync(logFile, { force: true });
const origErr = console.error; console.error = () => {};

fs.writeFileSync(path.join(source, name), zipBuf);
resetLog(); await runUpdateNow();
ok("整合：沒有 .sig → 不更新", lastLog().includes("沒有簽章檔") && !lastLog().includes("開始下載"), lastLog());

fs.writeFileSync(path.join(source, name + ".sig"), makeSig(A.privateKey, good));
resetLog(); await runUpdateNow();
ok("整合：本機沒有公鑰 → 不更新", lastLog().includes("沒有更新公鑰") && !lastLog().includes("開始下載"), lastLog());

fs.writeFileSync(path.join(install, "server", "update-key.txt"), A.keyText);
fs.writeFileSync(path.join(source, name + ".sig"), makeSig(B.privateKey, good));
resetLog(); await runUpdateNow();
ok("整合：別人簽的 .sig → 更新失敗、沿用舊版", lastLog().includes("更新失敗") && lastLog().includes("簽章不符") && !lastLog().includes("驗證通過"), lastLog());

{
  const bad = Buffer.from(zipBuf); bad[0] ^= 1;
  fs.writeFileSync(path.join(source, name), bad);
  fs.writeFileSync(path.join(source, name + ".sig"), makeSig(A.privateKey, good));
  resetLog(); await runUpdateNow();
  ok("整合：分享區 zip 被換 → 更新失敗", lastLog().includes("SHA-256 不符") && !lastLog().includes("驗證通過"), lastLog());
}

fs.writeFileSync(path.join(source, name), zipBuf);
resetLog(); await runUpdateNow();
ok("整合：正確簽章 → 驗證通過後才解壓", lastLog().includes("驗證通過"), lastLog());
ok("整合：版本檔沒被動到", fs.readFileSync(path.join(install, "version.txt"), "utf8").includes("1.0.0"));
ok("整合：沒有留下 update.lock", !fs.existsSync(path.join(install, "update.lock")));

// ── pending add-in 雜湊 ──
{
  const dllDir = path.join(addins, "2025", "RevitMcpAddin"), pend = path.join(dllDir, "pending");
  fs.mkdirSync(pend, { recursive: true });
  fs.writeFileSync(path.join(dllDir, "RevitMcpAddin.dll"), "OLD");
  fs.writeFileSync(path.join(pend, "RevitMcpAddin.dll"), "NEW");
  fs.writeFileSync(path.join(pend, "RevitMcpAddin.dll.sha256"), sha(Buffer.from("SOMETHING ELSE")));
  resetLog(); applyPendingAddins();
  ok("pending：雜湊不符 → 丟棄、不換", fs.readFileSync(path.join(dllDir, "RevitMcpAddin.dll"), "utf8") === "OLD" && !fs.existsSync(pend), lastLog());

  fs.mkdirSync(pend, { recursive: true });
  fs.writeFileSync(path.join(pend, "RevitMcpAddin.dll"), "NEW");
  fs.writeFileSync(path.join(pend, "RevitMcpAddin.dll.sha256"), sha(Buffer.from("NEW")));
  resetLog(); applyPendingAddins();
  ok("pending：雜湊相符 → 換上", fs.readFileSync(path.join(dllDir, "RevitMcpAddin.dll"), "utf8") === "NEW" && !fs.existsSync(pend), lastLog());

  fs.mkdirSync(pend, { recursive: true });
  fs.writeFileSync(path.join(pend, "RevitMcpAddin.dll"), "NEWER");
  resetLog(); applyPendingAddins();
  ok("pending：沒有雜湊檔 → 丟棄", fs.readFileSync(path.join(dllDir, "RevitMcpAddin.dll"), "utf8") === "NEW", lastLog());
}

console.error = origErr;
fs.rmSync(tmp, { recursive: true, force: true });
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
