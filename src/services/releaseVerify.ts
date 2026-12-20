// Revit MCP — © 2026 Rita (Rirychh)
// https://github.com/Rirychh/revit-mcp
// SPDX-License-Identifier: MIT
/**
 * 安裝包驗證（自動更新用）
 *
 * 發行者用授權管理工具（ECDSA P-256 私鑰，只在發行者電腦）對每個安裝包產生
 * <安裝包>.zip.sig，格式與 revoked.json 相同：
 *   { "payload": base64url(UTF-8 JSON), "sig": base64url(ECDSA P-256 / SHA-256，IEEE P1363 r||s) }
 * payload：{ v:1, kind:"revitmcp-release", file, version, size, sha256 }
 * 簽章對象是 payload 字串本身（ASCII），和授權碼一樣。
 *
 * 公鑰檔 update-key.txt 與授權管理工具輸出的 public-key.txt 同格式：
 *   X=<base64>
 *   Y=<base64>
 *
 * 只用 Node 內建模組。
 */
import * as crypto from "node:crypto";
import * as fs from "node:fs";

export interface ReleaseInfo {
  v: number;
  kind: string;
  file: string;
  version: string;
  size: number;
  sha256: string;
}

const b64uToB64 = (s: string) => s.replace(/-/g, "+").replace(/_/g, "/");
const b64ToB64u = (s: string) => s.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

/** 讀 X=/Y= 格式的公鑰 */
export function parsePublicKey(text: string): crypto.KeyObject {
  const x = /^\s*X\s*=\s*(\S+)\s*$/m.exec(text)?.[1];
  const y = /^\s*Y\s*=\s*(\S+)\s*$/m.exec(text)?.[1];
  if (!x || !y) throw new Error("公鑰檔格式不對（要有 X= 與 Y= 兩行）");
  const xb = Buffer.from(b64uToB64(x), "base64");
  const yb = Buffer.from(b64uToB64(y), "base64");
  if (xb.length !== 32 || yb.length !== 32) throw new Error("公鑰長度不對（P-256 的 X、Y 各 32 bytes）");
  return crypto.createPublicKey({
    key: { kty: "EC", crv: "P-256", x: b64ToB64u(xb.toString("base64")), y: b64ToB64u(yb.toString("base64")) },
    format: "jwk",
  });
}

/** 驗 .sig 的簽章，通過才回傳內容 */
export function verifySigFile(sigText: string, key: crypto.KeyObject): ReleaseInfo {
  let doc: { payload?: unknown; sig?: unknown };
  try { doc = JSON.parse(sigText.replace(/^\uFEFF/, "")); } catch { throw new Error("簽章檔不是 JSON"); }
  if (typeof doc.payload !== "string" || typeof doc.sig !== "string") throw new Error("簽章檔缺少 payload 或 sig");
  const sig = Buffer.from(b64uToB64(doc.sig), "base64");
  const ok = crypto.verify("sha256", Buffer.from(doc.payload, "ascii"), { key, dsaEncoding: "ieee-p1363" }, sig);
  if (!ok) throw new Error("簽章不符（不是發行者簽的，或簽章檔被改過）");
  let info: ReleaseInfo;
  try { info = JSON.parse(Buffer.from(b64uToB64(doc.payload), "base64").toString("utf8")); }
  catch { throw new Error("簽章內容無法解讀"); }
  if (info.v !== 1 || info.kind !== "revitmcp-release") throw new Error("簽章內容不是 Revit MCP 安裝包");
  if (typeof info.sha256 !== "string" || !/^[0-9a-f]{64}$/i.test(info.sha256)) throw new Error("簽章內容缺少 SHA-256");
  if (typeof info.size !== "number") throw new Error("簽章內容缺少檔案大小");
  return info;
}

export function sha256File(file: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash("sha256");
    fs.createReadStream(file).on("error", reject).on("data", (c) => h.update(c)).on("end", () => resolve(h.digest("hex")));
  });
}

const norm = (s: string) => s.normalize("NFC").toLowerCase();

/**
 * 驗證已複製到本機的安裝包。任何一項不符就丟錯，呼叫端不可解壓。
 * @param zipPath   本機暫存的 zip（不要直接驗分享區上的檔，避免驗完被換掉）
 * @param fileName  分享區上的檔名
 * @param version   檔名裡的版本 x.y.z
 */
export async function verifyRelease(opts: {
  zipPath: string; sigText: string; keyText: string; fileName: string; version: string;
}): Promise<ReleaseInfo> {
  const info = verifySigFile(opts.sigText, parsePublicKey(opts.keyText));
  if (norm(info.file) !== norm(opts.fileName)) throw new Error(`簽章是給 ${info.file}，不是 ${opts.fileName}`);
  if (info.version !== opts.version) throw new Error(`簽章版本 ${info.version} 與檔名版本 ${opts.version} 不符`);
  const size = fs.statSync(opts.zipPath).size;
  if (size !== info.size) throw new Error(`檔案大小不符（簽章 ${info.size}，實際 ${size}）`);
  const hash = await sha256File(opts.zipPath);
  if (hash !== info.sha256.toLowerCase()) throw new Error("SHA-256 不符（安裝包內容被改過或複製不完整）");
  return info;
}
