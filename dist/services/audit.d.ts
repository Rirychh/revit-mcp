import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
/**
 * 在最內層包一次 registerTool，讓 callback 執行期間拿得到工具名稱。必須最先安裝。
 * 同時把 add-in 回報的變更清單（見 noteChanges）接在工具結果後面。
 */
export declare function installAuditContext(server: McpServer): void;
/**
 * add-in 在會改模型的回應最上層附的 changes（Handlers/ChangeTracker.cs）：
 * Revit 自己回報這次請求新增／修改／刪除了哪些元件。由 revitRequest 記到目前的工具呼叫上。
 */
export declare function noteChanges(changes: unknown): void;
export declare function currentTool(): string | undefined;
export interface AuditInput {
    method: string;
    path: string;
    port: number;
    body: unknown;
    ok: boolean;
    ms: number;
    data?: unknown;
    error?: string;
    document?: string | null;
}
export declare function auditWrite(e: AuditInput): Promise<void>;
//# sourceMappingURL=audit.d.ts.map