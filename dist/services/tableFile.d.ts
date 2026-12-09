/**
 * 讀表格檔（不加外部套件）：.xlsx（只取儲存格的值，不算公式）、.csv、.tsv、.txt。
 * CSV 先用 UTF-8 解，出現亂碼（U+FFFD）就改用 Big5（中文 Windows 的 Excel 另存 CSV 預設）。
 * 回傳 { headers, rows }，rows 每列是「欄名 → 字串」。
 */
export interface Table {
    headers: string[];
    rows: Record<string, string>[];
    sheet?: string;
    sheets?: string[];
}
export declare function readTable(path: string, sheet?: string | number, headerRow?: number): Table;
export declare function decodeText(bytes: Buffer): string;
export declare function parseDelimited(text: string, delim?: string): string[][];
//# sourceMappingURL=tableFile.d.ts.map