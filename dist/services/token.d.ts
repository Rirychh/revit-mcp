/**
 * Add-in 的認證 token。
 *
 * Revit add-in 每次啟動會產生一組隨機 token，寫到
 *   %LOCALAPPDATA%\revit-mcp\port-{port}.token
 * 並要求每個 HTTP 請求都帶 X-Revit-Mcp-Token。多個 Revit 實例各佔一個埠，
 * 各自一個 token 檔，所以這裡以 port 為 key 分開快取。
 *
 * Add-in 重啟後 token 會換，舊的快取就失效了 —— 呼叫端收到 401 時要
 * invalidateToken(port) 再重讀一次並重試（見 revitClient.ts）。
 */
export declare const TOKEN_HEADER = "X-Revit-Mcp-Token";
/** token 檔路徑；必須跟 add-in 的 RevitHttpServer.TokenFilePath 一致。 */
export declare function tokenFilePath(port: number): string;
/** 丟掉某個埠的快取，下次 readToken 會重新讀檔。 */
export declare function invalidateToken(port: number): void;
export declare function invalidateAllTokens(): void;
/**
 * 讀取某個埠的 token。讀不到就丟錯（fail closed —— 絕不以「沒有 token」繼續發請求）。
 */
export declare function readToken(port: number): Promise<string>;
/** 組出帶認證的 headers。 */
export declare function authHeaders(port: number): Promise<Record<string, string>>;
//# sourceMappingURL=token.d.ts.map