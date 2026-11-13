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
 *
 * 商店版（MSIX）Claude 的轉向：由商店版 Claude（例如它的 PowerShell 工具）開的 Revit，
 * 寫 %LOCALAPPDATA% 會被 Windows 轉到
 *   %LOCALAPPDATA%\Packages\Claude_pzs8sxrjxfjjc\LocalCache\Local\revit-mcp\port-{port}.token
 * 而這支 MCP server 不在套件裡，只看得到真實路徑。所以兩個位置都要找。
 *
 * 兩個位置都有同一個埠的檔時，挑「最新寫入」的那個：同一個埠同時只會有一個 Revit 在聽，
 * 活著的那個一定是最後啟動、最後寫檔的；另一個是先前關掉或當掉的 Revit 留下的。
 * 萬一挑錯（收到 401），invalidateToken 會把那組 token 降到最後，重試時改用另一個檔。
 */
export declare const TOKEN_HEADER = "X-Revit-Mcp-Token";
/** 商店版 Claude 的套件系列名稱（轉向資料夾的名字）。 */
export declare const CLAUDE_STORE_PACKAGE_FAMILY = "Claude_pzs8sxrjxfjjc";
/** token 檔路徑；必須跟 add-in 的 RevitHttpServer.TokenFilePath 一致。 */
export declare function tokenFilePath(port: number): string;
/** 商店版 Claude 開的 Revit 被轉向後實際寫入的位置。 */
export declare function virtualTokenFilePath(port: number): string;
/** 依序要找的 token 檔（真實位置在前）。 */
export declare function tokenFileCandidates(port: number): string[];
/** 丟掉某個埠的快取，下次 readToken 會重新讀檔；丟掉的那組 token 之後挑檔時排在最後。 */
export declare function invalidateToken(port: number): void;
export declare function invalidateAllTokens(): void;
export interface TokenCandidate {
    file: string;
    token: string;
    mtimeMs: number;
}
/**
 * 從多個候選檔挑一個：沒被降級的優先，再來是最新寫入的；都一樣時保留原本順序（真實位置優先）。
 * 匯出只為了測試。
 */
export declare function pickTokenCandidate(found: TokenCandidate[], demotedTokens?: ReadonlySet<string>): TokenCandidate | undefined;
/**
 * 讀取某個埠的 token。讀不到就丟錯（fail closed —— 絕不以「沒有 token」繼續發請求）。
 */
export declare function readToken(port: number): Promise<string>;
/** 組出帶認證的 headers。 */
export declare function authHeaders(port: number): Promise<Record<string, string>>;
//# sourceMappingURL=token.d.ts.map