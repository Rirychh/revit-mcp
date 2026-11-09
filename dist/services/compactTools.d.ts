import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
/**
 * 讓 AI 選工具更準、tools/list 更短。
 *
 * 1. 描述裡的「Args:」段落和 inputSchema 重複：把每一行搬進對應參數的說明
 *    （參數原本沒有說明，或原本的說明明顯較短時才換），再從描述裡拿掉。資訊不少，只是放對地方。
 * 2. 功能相近、容易選錯的工具，在描述最後加一行「相近：…」指向另一支。
 *
 * 只改送給 AI 的 tools/list；Revit 端的路由與 tools-manifest.json 不受影響。
 * 必須在 installTargetGuard 之後安裝（這層在外面，先整理描述，再交給 targetGuard 加 document）。
 */
/** 容易混淆的工具：一行說明何時改用另一支。 */
export declare const RELATED: Record<string, string>;
/** 拆出描述裡的 Args 段落：回傳剩下的描述與 {參數: 說明}。 */
export declare function splitArgs(desc: string): {
    rest: string;
    args: Record<string, string>;
};
export declare function installCompactTools(server: McpServer): void;
//# sourceMappingURL=compactTools.d.ts.map