type RH = any;
export declare function rhino(): Promise<RH>;
export type P3 = [number, number, number];
export declare function open3dm(path: string): Promise<{
    rh: RH;
    doc: any;
    ms: number;
    cached: boolean;
}>;
export declare function unitsOf(rh: RH, doc: any): string;
export declare function layerNames(doc: any): string[];
/** 曲線拆成可直接輸出的段落：直線、弧（三點＋掃掠角）、取樣點列。 */
export type Seg = {
    kind: "line";
    a: number[];
    b: number[];
} | {
    kind: "arc";
    a: number[];
    m: number[];
    b: number[];
    sweep: number;
} | {
    kind: "pts";
    pts: number[][];
};
export declare function segments(rh: RH, c: any, depth?: number): Seg[];
/** 弧的圓心與半徑；整圓的起終點重合，改用起點與半程點（直徑兩端）。 */
export declare function arcCR(a: number[], m: number[], b: number[], sweep: number): {
    c: number[] | null;
    r: number;
};
export declare const segExact: (s: Seg[]) => s is ({
    kind: "line";
    a: number[];
    b: number[];
} | {
    kind: "arc";
    a: number[];
    m: number[];
    b: number[];
    sweep: number;
})[];
export declare function segLength(s: Seg[]): number;
/** 弧取樣點（含起點，不含終點）。 */
export declare function arcPoints(a: number[], m: number[], b: number[], sweep: number, n?: number): number[][];
export declare function circumCenter(a: number[], m: number[], b: number[]): number[] | null;
/** 段落展成點列（封閉時不重複起點）。 */
export declare function segPoints(s: Seg[]): number[][];
/**
 * 封閉平面曲線面積：頂點多邊形用 Newell 法（任何平面方向都適用），
 * 弧段再精確加減弓形面積（弧往外凸加、往內凹減）。取樣段（NURBS）的誤差隨取樣密度。
 */
export declare function closedArea(s: Seg[]): number;
export type Visit = {
    geom: any;
    type: string;
    layer: string;
    blockPath?: string[];
};
/**
 * 逐一走訪模型空間的物件。explode=true 時圖塊展開成實際位置的幾何（巢狀最多 8 層），
 * 否則圖塊以 InstanceReference 回報一次。圖塊定義內的物件本身不算模型物件。
 */
export declare function walk(rh: RH, doc: any, explode: boolean, cb: (v: Visit) => void): void;
export declare const CURVES: Set<string>;
export declare const isCurve: (t: string) => boolean;
export declare function blockName(doc: any, g: any): string;
export {};
//# sourceMappingURL=rhino.d.ts.map