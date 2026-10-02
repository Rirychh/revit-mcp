import axios from "axios";
import { PORT_RANGE_START, PORT_RANGE_COUNT, PINNED_PORT, PROBE_TIMEOUT_MS, } from "../constants.js";
/** 這個 MCP session 目前選定的埠（PINNED_PORT 優先）。 */
let selectedPort = null;
/**
 * 使用者明確指定的目標（revit_use_instance 或工具的 document 參數）。
 * lockedDoc 記下指定當下的作用中檔名；之後那個 Revit 換了作用中檔案，
 * 會改模型的工具就會擋下，避免改到別的檔。
 */
let explicitPort = null;
let lockedDoc = null;
export function getSelectedPort() {
    return PINNED_PORT ?? selectedPort;
}
export function setSelectedPort(port, explicit = false, activeDocument) {
    selectedPort = port;
    if (explicit) {
        explicitPort = port;
        lockedDoc = activeDocument ?? null;
    }
}
export function getExplicitTarget() {
    return explicitPort === null ? null : { port: explicitPort, lockedDoc };
}
/** Revit 被關掉時清掉選擇，下次呼叫會重新探索。 */
export function clearSelectedPort() {
    selectedPort = null;
    explicitPort = null;
    lockedDoc = null;
}
const portRange = () => Array.from({ length: PORT_RANGE_COUNT }, (_, i) => PORT_RANGE_START + i);
/** 對單一埠打 /info；不是我們的 add-in 就回 null。 */
async function probe(port) {
    try {
        const resp = await axios.get(`http://localhost:${port}/info`, {
            timeout: PROBE_TIMEOUT_MS,
        });
        const body = resp.data;
        if (!body?.success || body?.data?.server !== "revit-mcp-addin")
            return null;
        return { ...body.data, port, busy: false };
    }
    catch {
        // /info 要排隊進 Revit 主執行緒，Revit 忙碌或有對話框擋著就會逾時。
        // 改打不經主執行緒的 /ping，分辨「Revit 沒開」與「Revit 開著但沒空回應」。
        try {
            const p = await axios.get(`http://localhost:${port}/ping`, {
                timeout: PROBE_TIMEOUT_MS,
            });
            if (p.data?.data?.server !== "revit-mcp-addin")
                return null;
            return {
                port,
                busy: true,
                pid: p.data.data.pid ?? 0,
                revitVersion: "?",
                revitBuild: "?",
                username: "",
                activeDocument: "(忙碌中，讀不到)",
                activeDocumentPath: "",
                activeView: "",
                documents: [],
            };
        }
        catch {
            return null;
        }
    }
}
/** 掃描整個埠範圍，回傳目前開著的所有 Revit。 */
export async function discoverInstances() {
    const results = await Promise.all(portRange().map(probe));
    return results
        .filter((r) => r !== null)
        .sort((a, b) => a.port - b.port);
}
export function describeInstance(i) {
    const doc = i.activeDocument || "(尚未開啟模型)";
    const busy = i.busy ? " | ⚠ 忙碌中／未回應" : "";
    return `port ${i.port} | Revit ${i.revitVersion} | pid ${i.pid} | ${doc}${busy}`;
}
/**
 * 決定這次請求要送到哪一個 Revit。
 *  - 有 REVIT_PORT 或已選定 → 直接用
 *  - 只找到一個 → 自動選它
 *  - 找到多個 → 丟出錯誤並列出選項，請先用 revit_use_instance 指定
 */
export async function resolveBaseUrl() {
    const current = getSelectedPort();
    if (current !== null)
        return `http://localhost:${current}`;
    const found = await discoverInstances();
    if (found.length === 0) {
        throw new Error(`找不到執行中的 Revit（已掃描 ${PORT_RANGE_START}-${PORT_RANGE_START + PORT_RANGE_COUNT - 1}）。` +
            `請確認 Revit 已開啟且 RevitMcpAddin 已載入。`);
    }
    if (found.every((i) => i.busy)) {
        throw new Error(`Revit 有開著（port ${found.map((i) => i.port).join(", ")}），但沒有回應 —— ` +
            `通常是有對話框擋著、正在開啟／同步模型，或前一個操作還在跑。` +
            `請切回 Revit 看一下畫面，處理完再重試。`);
    }
    const live = found.filter((i) => !i.busy);
    if (live.length === 1) {
        selectedPort = live[0].port;
        return `http://localhost:${live[0].port}`;
    }
    throw new Error(`偵測到 ${found.length} 個 Revit 實例，請先用 revit_use_instance 指定目標再重試：\n` +
        found.map((i) => `  - ${describeInstance(i)}`).join("\n"));
}
//# sourceMappingURL=instances.js.map