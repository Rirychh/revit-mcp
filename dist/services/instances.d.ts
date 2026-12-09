/**
 * 一律用 127.0.0.1，不要用 "localhost"。
 * add-in 的 HttpListener 只綁 http://127.0.0.1:{port}/，而 Node 18+ 解析
 * "localhost" 時可能先拿到 ::1，連過去會 ECONNREFUSED。
 */
export declare const baseUrlFor: (port: number) => string;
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
    /** true = 埠有人聽，但讀不到內容（主執行緒忙碌、或認證失敗）。 */
    busy?: boolean;
    /** true = add-in 在那裡，但我們沒有正確的 token（檔案被刪或 Revit 需重啟）。 */
    authFailed?: boolean;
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
/**
 * 沒有任何埠在聽時，看 Revit.exe 是否其實有在跑。
 * add-in 在 Revit 第一次 Idling 才啟動 HTTP server，開檔時的強制回應對話框
 * （未分析的參考、未簽署增益集、本端變更未同步…）會讓 Idling 不觸發。
 */
export declare function revitProcessHint(): string;
export declare function resolvePort(): Promise<number>;
export declare function resolveBaseUrl(): Promise<string>;
//# sourceMappingURL=instances.d.ts.map