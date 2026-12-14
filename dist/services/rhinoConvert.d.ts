import { layerNames } from "./rhino.js";
import { DxfDoc } from "./dxfReader.js";
export type ToDxfOptions = {
    solids: "skip" | "edges" | "mesh";
    meshes: boolean;
    textHeight?: number;
    layers?: (l: string) => boolean;
};
/** 3dm → DXF R12。圖塊展開到實際位置；實體依 solids 輸出邊線、網格或略過。 */
export declare function rhinoToDxf(doc: any, out: string, o: ToDxfOptions): Promise<{
    approx: number;
    skipped: Record<string, number>;
    solidsWithoutMesh: number;
    written: number;
    units: string;
    entities: Record<string, number>;
}>;
/** DXF（已讀入的 DxfDoc）→ 3dm。圖塊保留為 Rhino 圖塊定義＋引用。 */
export declare function dxfToRhino(d: DxfDoc, out: string, opt: {
    version: 7 | 8;
    explodeBlocks: boolean;
}): Promise<{
    objects: number;
    blocks: number;
    blockRefs: number;
    skipped: Record<string, number>;
    units: string;
    layers: number;
}>;
/** 圓弧的有理二次 NURBS（每段 ≤ 90°），與真圓弧完全一致。a0→a1 逆時針（弧度）。 */
export declare function arcNurbs(rh: any, c: number[], r: number, a0: number, a1: number): any;
/** 聚合線凸度段 → 圓弧 NURBS。bulge = tan(θ/4)，正值逆時針。 */
export declare function bulgeNurbs(rh: any, a: number[], b: number[], bulge: number): any;
export { layerNames };
//# sourceMappingURL=rhinoConvert.d.ts.map