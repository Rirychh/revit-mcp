export type DxfEntity = {
    type: string;
    layer: string;
    paper: boolean;
    g: [number, string][];
    sub?: DxfEntity[];
};
export type DxfDoc = {
    version: string;
    encoding: string;
    insUnits: number;
    layers: string[];
    entities: DxfEntity[];
    blocks: Map<string, DxfEntity[]>;
    /** 圖層顏色（ACI 色號）與圖塊基準點 */
    layerColors: Map<string, number>;
    blockBase: Map<string, [number, number, number]>;
};
export declare const unitName: (u: number) => string;
/** \U+XXXX（舊版 DXF 的 Unicode 跳脫）與 MTEXT 格式碼。 */
export declare function cleanText(s: string): string;
export declare function readDxf(path: string): DxfDoc;
export declare const val: (e: DxfEntity, code: number) => string | undefined;
export declare const num: (e: DxfEntity, code: number, d?: number) => number;
export type Vtx = {
    x: number;
    y: number;
    b: number;
    z?: number;
};
export declare function vertices(e: DxfEntity): Vtx[];
export declare const closedFlag: (e: DxfEntity) => boolean;
/** 曲線長度（LINE／ARC／CIRCLE／ELLIPSE 近似／LWPOLYLINE／POLYLINE／SPLINE 控制點近似）；非曲線回 0。 */
export declare function lengthOf(e: DxfEntity): number;
/** 封閉圖形的面積；不封閉回 null。 */
export declare function areaOf(e: DxfEntity): number | null;
export declare function textOf(e: DxfEntity): string | null;
/** 圖層名稱萬用字元比對（* 與 ?，不分大小寫）。 */
export declare function layerMatcher(patterns?: string[]): (l: string) => boolean;
//# sourceMappingURL=dxfReader.d.ts.map