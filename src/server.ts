/**
 * revit-mcp-server
 *
 * MCP Server (stdio) that connects Claude to a running Autodesk Revit instance
 * via the RevitMcpAddin HTTP server (127.0.0.1:48884, token-authenticated —
 * see services/token.ts).
 *
 * 工具清單的單一事實源是 tools-manifest.json（由 revit-mcp-addin-src 的 build
 * 複製過來，與 add-in 那份 byte-identical）。每個 add-in 路由在 manifest 的
 * tools[] 裡剛好一筆；這裡註冊的工具名稱必須與 manifest 一致。
 * 比對方式：`node verify_tools.mjs`（跑 tools/list 後機械比對，不需要 Revit 開著）。
 * manifest 之外另有 revit_list_instances / revit_use_instance 兩支，是 MCP 端的
 * 多實例探測工具，刻意沒有對應路由。
 *
 * Multi-instance: each Revit binds the first free port from 48884 upwards, so
 * several Revits can run side by side. This server discovers them by probing
 * /info across that range, auto-selects when only one is running, and lets the
 * caller switch targets with revit_use_instance. Setting REVIT_PORT pins this
 * server to one instance and disables switching.
 */

import { McpServer }          from "@modelcontextprotocol/sdk/server/mcp.js";
import { registerElementTools }  from "./tools/elements.js";
import { registerViewTools }     from "./tools/views.js";
import { registerExportTools }   from "./tools/export.js";
import { registerInstanceTools } from "./tools/instances.js";
import { registerAnnotationTools } from "./tools/annotations.js";
import { registerFamilyTools }   from "./tools/families.js";
import { registerFamilyEditTools } from "./tools/familyEdit.js";
import { registerSheetTools }    from "./tools/sheets.js";
import { registerBuildTools }    from "./tools/build.js";
import { registerLinkedTools }   from "./tools/linked.js";
import { registerSiteTools }     from "./tools/site.js";
import { registerDocTools }      from "./tools/docs.js";
import { registerExtraOpsTools } from "./tools/extraOps.js";
import { installTargetGuard }    from "./services/targetGuard.js";
import { installCompactTools }   from "./services/compactTools.js";
import { registerStandardsTools } from "./tools/standards.js";
import { installToolsets, finishToolsets, group } from "./services/toolsets.js";
import { registerViewSettingsTools } from "./tools/viewSettings.js";
import { registerQcTools }       from "./tools/qc.js";
import { registerDraftingTools } from "./tools/drafting.js";
import { registerMaterialTools } from "./tools/materials.js";
import { registerAnalysisTools } from "./tools/analysis.js";
import { registerMepTools }      from "./tools/mep.js";
import { registerModelingTools } from "./tools/modeling.js";
import { registerLayoutTools }   from "./tools/layout.js";
import { registerEditTools }     from "./tools/edit.js";
import { registerViewAnnotTools } from "./tools/viewAnnot.js";
import { registerProjectTools }  from "./tools/project.js";
import { registerStairsSweepTools } from "./tools/stairsSweep.js";
import { registerTypesAreasTools } from "./tools/typesAreas.js";
import { registerPipelineTools } from "./tools/pipeline.js";
import { registerElevatorTools } from "./tools/elevator.js";
import { registerAdaptiveTools } from "./tools/adaptive.js";
import { registerPipelineButtonTools } from "./tools/pipelineButton.js";
import { registerTableTools }    from "./tools/table.js";
import { registerViewerTools }   from "./tools/viewer.js";
import { installConfirmGuard }   from "./services/confirmGuard.js";
import { installMetaMode }    from "./services/metaMode.js";
import { installAuditContext }   from "./services/audit.js";
import { installTiming, registerTimingTools } from "./services/timing.js";

import { registerIfcTools }      from "./tools/ifc.js";
import { registerCadFileTools }  from "./tools/cadFile.js";
import { registerSheetCompareTools } from "./tools/sheetCompare.js";
import { registerRhinoFileTools } from "./tools/rhinoFile.js";

const INSTRUCTIONS = [
  "操作開著的 Autodesk Revit 模型。",
  "單位：長度一律 mm（座標也是 mm，模型座標或視圖平面 uv），面積 m²、體積 m³。",
  "會改模型的工具預設只預檢（apply=false 或 dryRun=true）：先看回報，確認後再用 apply=true 執行；一次呼叫在單一交易裡完成，任何錯誤整批回滾、模型不變。",
  "不知道名稱或 id 時先查：樓層 revit_list_levels、類型 revit_list_build_types、元件 revit_list_elements、視圖 revit_list_views、圖紙 revit_list_sheets。",
  "要確認結果長什麼樣：revit_screenshot_view，或 revit_labeled_snapshot（圖上標號對照元件 id）。",
  "多個 Revit 同時開著時，會改模型的工具要加 document（作用中檔名關鍵字）或先用 revit_use_instance 指定目標；沒指定會擋下不執行。查詢工具也一律帶 document，否則可能讀到另一個 Revit 的檔。",
  "同一台電腦可能有其他對話同時在操作另一個 Revit：port 依開啟先後分配，不要假設 48884 是自己的，一律用 document 指名。",
  "絕不用 Stop-Process／taskkill／CloseMainWindow 之類對所有 Revit 行程下手；要關檔用 revit_close_document 只關自己的檔，要結束 Revit 行程時只針對自己啟動的那個 pid，且先存檔並向使用者確認。",
  "部署新版 add-in 需要所有 Revit 都關閉（DLL 會被鎖），這要先請使用者協調所有使用中的 Revit，不可自行關閉別人的 Revit。",
  "刪除、清除、關檔、同步中央這類動作執行前先跟使用者確認。",
  "大量或破壞性修改（刪除／取代類工具、影響超過門檻〔預設 50〕個元件）的預檢結果會附確認碼；先把預檢結果給使用者看，同意後 apply=true 並帶 confirm 碼。沒有碼的 apply 會被擋下並自動改跑預檢。",
  "與中央同步後 Revit 會清除復原紀錄（Ctrl+Z 回不到同步前）；同步前提醒使用者，必要時先核對本機寫入稽核紀錄。",
  "表格（Excel／CSV）的值要填進元件參數：用 revit_apply_table。確定可重複使用的串接：用 revit_save_pipeline_button 存成 pyRevit 按鈕。要給人看模型與參數的網頁：revit_export_viewer。",
  "工具分組載入：找不到需要的 revit_* 工具時，用 revit_toolsets 看分組並開啟對應的組。",
  "回報「仍在執行」或逾時的修改不要重送；先用查詢工具確認模型狀態。",
  "需要連續好幾個會改模型的呼叫（例如建好再標註、建好再設參數）時，用 revit_run_pipeline 串成一次：先 apply=false 預檢，確認後 apply=true；整組在 Revit 復原清單只占一筆。",
  "新建族（build_family、輪廓族、量體）若有 %LOCALAPPDATA%\\revit-mcp\\naming.json，會自動補上設定的前綴；最終名稱以回傳結果為準。",
  "不開 Revit 也能用的檔案工具：IFC 查屬性／數量 revit_ifc_query；DXF／DWG 算量與假尺寸檢查 revit_cad_takeoff；兩版圖紙 PDF 逐張比對 revit_compare_sheet_pdfs；DWG 轉 DXF revit_dwg_to_dxf；Rhino .3dm 算量 revit_rhino_takeoff、3dm 與 DXF／DWG 互轉 revit_rhino_convert。",
].join("\n");

/** 建立並註冊所有工具的 MCP server。stdio 入口（index.ts）與指令列（cli.ts）共用。 */
export function createServer(): McpServer {
  const server = new McpServer(
    { name: "revit-mcp-server", version: "1.11.7" },
    { instructions: INSTRUCTIONS },
  );

  // 最內層：工具執行期間記下工具名稱，供寫入稽核紀錄使用（services/audit.ts）
  installAuditContext(server);
  // 稽核之外、多 Revit 防呆之內：大量／破壞性修改要確認碼（services/confirmGuard.ts）
  installConfirmGuard(server);
  // 必須在註冊工具前：會改模型的工具一律加 document 參數與多 Revit 防呆
  installTargetGuard(server);
  // 在 targetGuard 外層：先整理描述（Args 搬進參數說明、加相近工具），再交給 targetGuard
  installCompactTools(server);

  // 計時記錄（REVIT_MCP_TIMING=on 或 rules.json "timing": true）：每次工具呼叫寫一列 CSV（公開版移植）
  installTiming(server);

  // 最外層：記錄每支工具屬於哪一組，並拿掉 rules.json 停用的工具
  installToolsets(server);

  group("core", () => {
    registerInstanceTools(server);
    registerElementTools(server);
    registerViewTools(server);
    registerDocTools(server);
    registerExtraOpsTools(server);
    registerPipelineTools(server);
    registerPipelineButtonTools(server);
    registerTableTools(server);
  });
  group("modeling", () => {
    registerBuildTools(server);
    registerFamilyTools(server);
    registerFamilyEditTools(server);
    registerMaterialTools(server);
    registerModelingTools(server);
    registerEditTools(server);
    registerStairsSweepTools(server);
    registerTypesAreasTools(server);
    registerElevatorTools(server);
    registerAdaptiveTools(server);
  });
  group("drawing", () => {
    registerAnnotationTools(server);
    registerSheetTools(server);
    registerViewSettingsTools(server);
    registerDraftingTools(server);
    registerLayoutTools(server);
    registerViewAnnotTools(server);
  });
  group("qc", () => {
    registerQcTools(server);
    registerAnalysisTools(server);
    registerProjectTools(server);
    registerStandardsTools(server);
    registerTimingTools(server);     // 公開版移植：revit_timing_mark／revit_timing_summary
  });
  group("mep",    () => registerMepTools(server));
  group("site",   () => { registerSiteTools(server); registerLinkedTools(server); });
  group("export", () => { registerExportTools(server); registerViewerTools(server);
    registerIfcTools(server); registerCadFileTools(server); registerSheetCompareTools(server);
    registerRhinoFileTools(server); });

  // 依 REVIT_MCP_TOOLSETS 決定啟動時開哪些組，並註冊 revit_toolsets
  finishToolsets(server);
  // 精簡模式（REVIT_MCP_MODE=meta）：收起大部分工具，改用 revit_find_tools／revit_call_tool
  installMetaMode(server);
  return server;
}
