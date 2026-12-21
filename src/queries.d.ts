import type { QueryDecl, QueryParam } from "./manifest.js";
import type { Loose, Shape } from "./read.js";

export declare const MAX_QUERIES: number;
export declare const MAX_QUERY_BYTES: number;
export declare const MAX_QUERY_ROWS: number;
export declare const MAX_QUERY_TITLE: number;
export declare const MAX_PARAMS: number;
export declare const PARAM_TYPES: readonly QueryParam["type"][];
export declare const FILLED: readonly string[];
export declare const QUERIES: Shape;
export declare function checkQueryDecls(given: Loose<QueryDecl[]> | undefined, perms: Set<string>, fail: (message: string) => never): QueryDecl[];
export declare function querySha(sql: string): Promise<string>;
export declare function parseQueryFile(
  id: string,
  text: string,
  fail: (message: string) => never,
): { decl: QueryDecl; sample?: Record<string, unknown> };
