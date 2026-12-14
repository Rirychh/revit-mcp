/**
 * revit_ifc_query：直接讀 .ifc 檔查元件、屬性與數量，不需要開 Revit（services/ifcReader.ts）。
 * 典型用法：revit_export_ifc 匯出一次，之後屬性／數量的問題都查檔案，不佔用 Revit。
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { IfcModel, IfcElement } from "../services/ifcReader.js";
/** "Pset.Prop" 精確比對；沒有點就比對任一屬性集裡的同名屬性。 */
export declare function pick(props: Record<string, unknown>, key: string): unknown;
type Cond = {
    key: string;
    op: "=" | "!=" | "contains" | ">" | "<" | ">=" | "<=" | "exists";
    value?: string | number | boolean;
};
export declare function test(v: unknown, c: Cond): boolean;
export declare function select(m: IfcModel, a: {
    types?: string[];
    storey?: string;
    nameContains?: string;
    where?: Cond[];
}): IfcElement[];
export declare function registerIfcTools(server: McpServer): void;
export {};
//# sourceMappingURL=ifc.d.ts.map