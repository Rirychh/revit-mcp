/**
 * 向目前選定的 Revit add-in HTTP server 發請求並解析 ApiResponse。
 * baseURL 在每次呼叫時才解析，所以中途切換實例會立刻生效。
 *
 * 認證：add-in 要求每個請求都帶 X-Revit-Mcp-Token（token 檔隨埠號，見 token.ts）。
 * add-in 重啟會換 token，所以收到 401 時重讀一次 token 檔並重試一次。
 */
export declare function revitRequest<T>(method: "get" | "post" | "put", path: string, params?: Record<string, unknown>, body?: unknown, timeoutMs?: number): Promise<T>;
//# sourceMappingURL=revitClient.d.ts.map