import axios, { AxiosError } from "axios";
import { REQUEST_TIMEOUT_MS, PORT_RANGE_START, PORT_RANGE_COUNT } from "../constants.js";
import { resolveBaseUrl, clearSelectedPort } from "./instances.js";
import type { ApiResponse } from "../types.js";

/**
 * 向目前選定的 Revit add-in HTTP server 發請求並解析 ApiResponse。
 * baseURL 在每次呼叫時才解析，所以中途切換實例會立刻生效。
 */
export async function revitRequest<T>(
  method: "get" | "post" | "put",
  path:   string,
  params?: Record<string, unknown>,
  body?:   unknown,
  timeoutMs: number = REQUEST_TIMEOUT_MS
): Promise<T> {
  const baseURL = await resolveBaseUrl();

  try {
    const resp = await axios.request<ApiResponse<T>>({
      baseURL,
      url:     path,
      method,
      timeout: timeoutMs,
      // charset 一定要帶。HttpListener 沒看到 charset 就用系統預設編碼讀 body，
      // 中文 Windows 是 Big5，中文參數會變亂碼。
      headers: { "Content-Type": "application/json; charset=utf-8" },
      params:  method === "get" ? params : undefined,
      data:    method !== "get" ? body   : undefined,
    });

    if (!resp.data.success) {
      throw new Error(resp.data.error ?? "Revit returned an error.");
    }
    return resp.data.data as T;
  } catch (err) {
    // 連不上通常代表那個 Revit 已被關閉 —— 清掉選擇，下次呼叫重新探索。
    if (err instanceof AxiosError && err.code === "ECONNREFUSED") {
      clearSelectedPort();
    }
    throw new Error(handleError(err, baseURL));
  }
}

function handleError(err: unknown, baseURL: string): string {
  if (err instanceof AxiosError) {
    if (err.code === "ECONNREFUSED")
      return (
        `連不上 ${baseURL}。該 Revit 可能已關閉；` +
        `請用 revit_list_instances 重新確認目前開著哪些 Revit ` +
        `（掃描範圍 ${PORT_RANGE_START}-${PORT_RANGE_START + PORT_RANGE_COUNT - 1}）。`
      );
    if (err.code === "ECONNABORTED")
      return "Request timed out. The Revit operation is taking too long.";
    if (err.response)
      return `Revit API error ${err.response.status}: ${JSON.stringify(err.response.data)}`;
  }
  return err instanceof Error ? err.message : String(err);
}
