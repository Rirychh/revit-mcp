// Revit MCP — © 2026 Rita (Rirychh)
// https://github.com/Rirychh/revit-mcp
// SPDX-License-Identifier: MIT

/**
 * 呼叫端名稱（MCP initialize 時 client 自報的 clientInfo.name，例如 claude-ai、grok）。
 * 每個送往 add-in 的請求都帶上，add-in 記進活動紀錄，讓同一個 Revit 上的其他 AI 看得到是誰做的。
 * 可用環境變數 REVIT_MCP_CLIENT 覆寫（例如想顯示成「Rita 的 Grok」）。
 */
let clientName: string = process.env.REVIT_MCP_CLIENT?.trim() || "";

export function setClientName(name: string | undefined, version?: string): void {
  if (process.env.REVIT_MCP_CLIENT?.trim()) return;
  if (name && name.trim()) clientName = version ? `${name.trim()} ${version}` : name.trim();
}

export function getClientName(): string {
  return clientName || "MCP";
}

/** HTTP header 只能放 ASCII，所以 URL 編碼；add-in 端解回來。 */
export function clientHeader(): Record<string, string> {
  return { "X-Revit-Mcp-Client": encodeURIComponent(getClientName()).slice(0, 200) };
}
