/**
 * revit_compare_sheet_pdfs：兩次出圖的 PDF 逐張比對（參考 puzzbobb/rvt-prt 用「逐元素比對輸出」量測差異的作法）。
 * 有 Python＋PyMuPDF 時比對文字與向量線條，標出變動範圍並輸出紅框標註圖；
 * 沒有時退回內容雜湊比對（只能判斷有無變動）。不需要開 Revit。
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
/** 先比完整檔名，對不到再用「第一個分隔符前的圖號」配對（圖名改了也對得到）。 */
export declare function pairUp(oldFiles: string[], newFiles: string[], separator: string): {
    pairs: [string, string, string][];
    removed: string[];
    added: string[];
};
/** 退路：解開所有 stream 後做雜湊（去掉 /CreationDate、/ModDate、/ID 等每次都變的欄位）。 */
export declare function pdfFingerprint(file: string): string;
export declare function registerSheetCompareTools(server: McpServer): void;
//# sourceMappingURL=sheetCompare.d.ts.map