/**
 * 向目前選定的 Revit add-in HTTP server 發請求並解析 ApiResponse。
 * baseURL 在每次呼叫時才解析，所以中途切換實例會立刻生效。
 */
export declare function revitRequest<T>(method: "get" | "post" | "put", path: string, params?: Record<string, unknown>, body?: unknown, timeoutMs?: number): Promise<T>;
//# sourceMappingURL=revitClient.d.ts.map