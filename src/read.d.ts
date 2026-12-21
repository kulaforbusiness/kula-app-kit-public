/** What a field holds, as Kula reads it: see read.js. */
export type Shape = string | { list: Shape } | { map: Shape } | { fields: Record<string, Shape> };
export declare const TEXT: Shape;
export declare const WHOLE: Shape;
export declare const YES_NO: Shape;
export declare function list(of: Shape): Shape;
export declare function map(of: Shape): Shape;
export declare function fields(of: Record<string, Shape>): Shape;
/** The value as Kula reads it, or fail(message) naming the field that is of the wrong kind. */
export declare function read<T>(shape: Shape, value: T, path: string, fail: (message: string) => never): Loose<T> | undefined;
/** Read, but not yet checked: any field may have been left out. */
export type Loose<T> = T extends (infer E)[] ? Loose<E>[] : T extends object ? { [K in keyof T]?: Loose<T[K]> } : T extends string ? string : T;
export declare function trim(s: string | undefined): string;
export declare function words(s: string | undefined): string;
export declare function count(s: string): number;
export declare function bytes(s: string): number;
