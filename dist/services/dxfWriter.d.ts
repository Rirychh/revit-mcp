/** DXF 圖層名不可含 <>/\":;?*|=`，Rhino 的 "父::子" 改成 "父-子"。 */
export declare const layerSafe: (s: string) => string;
/** RGB → 最接近的 ACI 1–9（R12 沒有全彩）；黑色用 7（白／黑依背景切換）。 */
export declare function nearestAci(r: number, g: number, b: number): number;
export declare const aciToRgb: (i: number) => [number, number, number];
export declare class DxfR12 {
    private insUnits;
    private out;
    private layers;
    readonly counts: Record<string, number>;
    constructor(insUnits?: number);
    layer(name: string, aci?: number): string;
    private g;
    private head;
    private p;
    line(L: string, a: number[], b: number[]): void;
    circle(L: string, c: number[], r: number): void;
    arc(L: string, c: number[], r: number, a0deg: number, a1deg: number): void;
    point(L: string, a: number[]): void;
    text(L: string, a: number[], h: number, s: string): void;
    face(L: string, q: number[][]): void;
    /** 2D 聚合線（同一高程，可帶凸度）或 3D 聚合線（不可帶凸度）。 */
    polyline(L: string, pts: number[][], bulges: number[] | null, closed: boolean, is3d: boolean): void;
    save(path: string): void;
}
//# sourceMappingURL=dxfWriter.d.ts.map