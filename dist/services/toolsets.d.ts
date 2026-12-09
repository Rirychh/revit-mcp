import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
/**
 * 工具分組載入：tools/list 全開約 20 萬字元，每個對話都要付這筆成本。
 *
 *  - 環境變數 REVIT_MCP_TOOLSETS 指定啟動時開哪些組（逗號分隔），例如 "drawing,qc"。
 *    沒設或 "all"＝全部開（與舊版行為相同）。core 一定開。
 *  - 執行中用 revit_toolsets 工具開關各組；SDK 會送 tools/list_changed 通知。
 *    客戶端不支援這個通知時，要重開對話才看得到變更。
 *  - %LOCALAPPDATA%\revit-mcp\rules.json 的 disabledTools 列出的工具一律不提供
 *    （add-in 端也會擋，見 addin/Handlers/RouteGuards.cs）。
 *
 * 必須在 installTargetGuard／installCompactTools 之後安裝（這層在最外面）。
 */
export declare const TOOLSETS: Record<string, string>;
/** rules.json 的 disabledTools；檔案不存在或格式不對就當成沒有。 */
export declare function readDisabledTools(): Set<string>;
/** 解析 REVIT_MCP_TOOLSETS：回傳啟動時要開的組；不認得的名稱另外回報。 */
export declare function parseToolsets(raw: string | undefined): {
    enabled: Set<string>;
    unknown: string[];
};
export declare function installToolsets(server: McpServer): void;
/** 工具屬於哪一組（精簡模式查找用）；沒有分組回傳 undefined。 */
export declare function toolGroupOf(name: string): string | undefined;
/** 在 group 之下註冊一批工具。 */
export declare function group(name: keyof typeof TOOLSETS & string, register: () => void): void;
/** 依 REVIT_MCP_TOOLSETS 套用啟動時的開關，並註冊 revit_toolsets。全部工具註冊完之後呼叫。 */
export declare function finishToolsets(server: McpServer): void;
//# sourceMappingURL=toolsets.d.ts.map