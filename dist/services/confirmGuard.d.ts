import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
/**
 * 必須在 installAuditContext 之後、installTargetGuard 之前安裝
 * （執行時順序：稽核 → 確認門檻 → 多 Revit 防呆 → 工具本身）。
 */
export declare function installConfirmGuard(server: McpServer): void;
//# sourceMappingURL=confirmGuard.d.ts.map