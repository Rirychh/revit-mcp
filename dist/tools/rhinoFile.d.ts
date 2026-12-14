/**
 * Rhino 檔案工具（不需要開 Rhino）：
 *  - revit_rhino_takeoff：讀 .3dm 算量（圖層、物件數、曲線長、封閉面積、圖塊、文字點）
 *  - revit_rhino_convert：.3dm → .dxf，或 .dxf／.dwg → .3dm
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
export declare function registerRhinoFileTools(server: McpServer): void;
//# sourceMappingURL=rhinoFile.d.ts.map