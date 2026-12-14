/**
 * revit_cad_takeoff：讀 DXF（或可轉換的 DWG）做算量、BOM、假尺寸檢查與文字搜尋，不需要開 Revit／AutoCAD。
 * 開著 Revit 且圖已連結時，連結 CAD 的幾何另有 revit_cad_extract。
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { DxfEntity } from "../services/dxfReader.js";
export type DwgConverter = {
    kind: "oda" | "libredwg" | "custom";
    exe: string;
};
/**
 * 找 DWG→DXF 轉檔程式，順序：環境變數 REVIT_MCP_DWG2DXF → ODA File Converter → LibreDWG dwg2dxf。
 * LibreDWG（GNU，GPLv3）免安裝：scripts/install-libredwg.ps1 會下載官方 release、核對 SHA-256，
 * 解壓到 %LOCALAPPDATA%\revit-mcp\tools\libredwg-<版本>。這裡只把它當外部程式呼叫，不連結它的程式碼。
 */
export declare function findDwgConverter(): DwgConverter | null;
export declare const NO_CONVERTER: string;
/** 把一個 DWG 轉成 DXF 存到 outDir，回傳 DXF 路徑與轉檔程式的訊息。 */
export declare function convertDwg(dwg: string, outDir: string, conv?: DwgConverter | null): {
    dxf: string;
    converter: DwgConverter;
    log: string;
};
/** 尺寸顯示文字裡的數字；"<>" 代表顯示實測值。 */
export declare function dimCheck(e: DxfEntity, tolerance: number): null | {
    measured: number;
    shown: string;
    shownValue: number | null;
    reason: string;
};
export declare function registerCadFileTools(server: McpServer): void;
//# sourceMappingURL=cadFile.d.ts.map