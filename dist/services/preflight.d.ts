import { z } from "zod";
/**
 * 早期的建模工具（create_element、create_walls…）在 add-in 端本來沒有預檢開關。
 * 現在由 add-in 的 RouteGuards 統一補上：沒帶 apply=true 就回 { preflight:true, … }，
 * 不進 Handler、不開交易。這裡是 MCP 端對應的參數與回應處理。
 */
export declare const applyArg: z.ZodDefault<z.ZodBoolean>;
type ToolResult = {
    content: {
        type: "text";
        text: string;
    }[];
    structuredContent?: Record<string, unknown>;
};
/** add-in 回的是預檢結果時，轉成工具回應；不是就回 null，讓原本的格式化繼續。 */
export declare function preflightResult(r: unknown): ToolResult | null;
export {};
//# sourceMappingURL=preflight.d.ts.map