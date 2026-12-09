/** 啟動時（同步、只動本機檔）：把之前因 Revit 開著而暫放的 add-in 換上 */
export declare function applyPendingAddins(): void;
/** 背景檢查，不擋 server 啟動 */
export declare function checkForUpdateInBackground(): void;
/** 測試用：直接等更新跑完 */
export declare function runUpdateNow(): Promise<void>;
//# sourceMappingURL=autoUpdate.d.ts.map