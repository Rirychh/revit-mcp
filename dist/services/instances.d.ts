/** 一個正在執行、且載入了 MCP add-in 的 Revit 實例。 */
export interface RevitInstance {
    port: number;
    pid: number;
    revitVersion: string;
    revitBuild: string;
    username: string;
    activeDocument: string;
    activeDocumentPath: string;
    activeView: string;
    documents: string[];
    /** true = 埠有人聽，但 Revit 主執行緒沒空回應（忙碌中或有對話框擋著）。 */
    busy?: boolean;
}
export declare function getSelectedPort(): number | null;
export declare function setSelectedPort(port: number, explicit?: boolean, activeDocument?: string): void;
export declare function getExplicitTarget(): {
    port: number;
    lockedDoc: string | null;
} | null;
/** Revit 被關掉時清掉選擇，下次呼叫會重新探索。 */
export declare function clearSelectedPort(): void;
/** 掃描整個埠範圍，回傳目前開著的所有 Revit。 */
export declare function discoverInstances(): Promise<RevitInstance[]>;
export declare function describeInstance(i: RevitInstance): string;
/**
 * 決定這次請求要送到哪一個 Revit。
 *  - 有 REVIT_PORT 或已選定 → 直接用
 *  - 只找到一個 → 自動選它
 *  - 找到多個 → 丟出錯誤並列出選項，請先用 revit_use_instance 指定
 */
export declare function resolveBaseUrl(): Promise<string>;
//# sourceMappingURL=instances.d.ts.map