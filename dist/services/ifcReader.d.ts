export type StepValue = string | number | boolean | null | Ref | Enum | Typed | StepValue[];
export type Ref = {
    ref: number;
};
export type Enum = {
    enum: string;
};
export type Typed = {
    type: string;
    value: StepValue;
};
export declare const isRef: (v: unknown) => v is Ref;
/** STEP 字串解碼：\X2\..\X0\（UTF-16）、\X\hh（ISO-8859-1）、\S\c、''。 */
export declare function decodeStepString(s: string): string;
/** 解析一個實體的參數列（括號內的內容）。 */
export declare function parseArgs(src: string): StepValue[];
export type IfcElement = {
    id: number;
    type: string;
    guid: string;
    name: string | null;
    objectType: string | null;
    tag: string | null;
    storey: string | null;
    typeName: string | null;
};
export declare class IfcModel {
    readonly path: string;
    readonly schema: string;
    private src;
    private idx;
    private cache;
    readonly byType: Map<string, number[]>;
    private psetsOf;
    private typeOf;
    private storeyOf;
    private parentOf;
    readonly elementIds: Set<number>;
    readonly lengthUnit: string;
    constructor(path: string);
    /** 掃一次全文：記下每個 #id 的型別與參數範圍（字串裡的 ; 不算結尾）。 */
    private index;
    typeOfId(id: number): string | undefined;
    args(id: number): StepValue[];
    /** 解析關係實體，建立元件 → 屬性集／類型／樓層。 */
    private link;
    private findLengthUnit;
    /** 元件所在樓層名稱（沿 aggregates 往上找，最多 6 層）。 */
    storeyName(id: number): string | null;
    element(id: number): IfcElement;
    /** 元件的全部屬性，鍵為「屬性集.屬性」；類型上的屬性也算（元件本身的值優先）。 */
    properties(id: number): Record<string, unknown>;
}
export declare function openIfc(path: string): {
    model: IfcModel;
    cached: boolean;
    ms: number;
};
//# sourceMappingURL=ifcReader.d.ts.map