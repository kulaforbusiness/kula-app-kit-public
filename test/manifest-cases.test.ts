// The kit's manifest check, held to Kula's own. test/manifest-cases.json is
// written by Kula's test from Kula's parser: a good manifest, changes to it,
// and whether Kula accepts each. The kit must say the same of every one, and
// read what it accepts as Kula does.
//
// The file is Kula's. Never edit it here: when a case and the kit differ, the
// kit is wrong. To take a newer one, copy it over this one and record its
// sha256 below; Kula's own CI compares the two copies byte for byte.

import { describe, expect, it } from "vitest";
import text from "./manifest-cases.json?raw";
import { defineManifest, FILLS, FUNCTIONS, KI_TOOLS, KulaManifestError, MAPPABLE_ROLES, PERMISSIONED_FUNCTIONS, PICTURES, type Manifest } from "../src/index";
import { PARAM_TYPES } from "../src/queries.js";

const SHA256 = "be8e85158ca9973269beda6435fa2a0c338827c3da654309a5482dc73f505b91";

type Json = null | boolean | number | string | Json[] | { [k: string]: Json };
type Fields = { [k: string]: Json };
interface Change {
  at: string;
  to?: Json;
  drop?: true;
  before?: string;
  repeat?: string;
  times?: number;
  after?: string;
}
interface Case {
  name: string;
  change: Change[];
  kula: "accepts" | "refuses";
  reads_as?: Fields;
  left_to_kula?: true;
}
const { manifest: good, cases } = JSON.parse(text) as { manifest: Fields; cases: Case[] };

/** The case's manifest: the good one with its changes made, in order. */
function given(c: Case): Json {
  const root = { "": structuredClone(good) as Json };
  for (const ch of c.change) {
    const path = ch.at.split("/").map((p) => p.replace(/~1/g, "/").replace(/~0/g, "~"));
    const key = path.pop()!;
    let at: any = root;
    for (const p of path) at = at[p];
    if (ch.drop) delete at[key];
    else at[key] = ch.repeat === undefined ? structuredClone(ch.to as Json) : (ch.before ?? "") + ch.repeat.repeat(ch.times!) + (ch.after ?? "");
  }
  return root[""];
}

/** What the kit says of a manifest. Anything thrown but a KulaManifestError fails the test. */
function kit(m: Json): { accepts: true; reads: Fields } | { accepts: false; why: string } {
  try {
    return { accepts: true, reads: JSON.parse(JSON.stringify(defineManifest(m as unknown as Manifest))) };
  } catch (e) {
    if (!(e instanceof KulaManifestError)) throw e;
    return { accepts: false, why: e.message };
  }
}

/** A manifest as Kula writes it: a query's default row limit is said, and a value's empty fields are not. */
function asKept(m: Fields): Fields {
  if (!m.queries) return m;
  const empty = (v: Json) => v === null || v === "" || v === 0 || v === false || (Array.isArray(v) && !v.length);
  const queries = (m.queries as Fields[]).map((q) => ({
    ...q,
    max_rows: q.max_rows || 10000,
    ...(q.params ? { params: (q.params as Fields[]).map((p) => Object.fromEntries(Object.entries(p).filter(([, v]) => !empty(v)))) } : {}),
  }));
  return { ...m, queries };
}

const without = (m: Fields) => Object.fromEntries(Object.entries(m).filter(([, v]) => v !== null));

describe("the kit says of a manifest what Kula says", () => {
  it("reads Kula's own copy of the cases", async () => {
    const sum = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
    const hex = [...new Uint8Array(sum)].map((b) => b.toString(16).padStart(2, "0")).join("");
    expect(hex, "test/manifest-cases.json is written by Kula's test: copy it whole, never edit it here").toBe(SHA256);
  });

  it("accepts the good manifest and keeps it as it is", () => {
    expect(kit(good)).toEqual({ accepts: true, reads: good });
  });

  it.each(cases.map((c) => [c.name, c] as const))("%s", (_, c) => {
    const m = given(c);
    const said = kit(m);
    if (c.left_to_kula) {
      expect(c.kula).toBe("refuses");
      expect(said.accepts).toBe(true);
      return;
    }
    expect(said.accepts ? "accepts" : "refuses", said.accepts ? undefined : said.why).toBe(c.kula);
    if (said.accepts) expect(asKept(said.reads)).toEqual(without({ ...(m as Fields), ...c.reads_as }));
  });

  it("leaves to Kula only the inside of a skill and what a query calls", () => {
    const left = cases.filter((c) => c.left_to_kula);
    expect(left.length).toBeGreaterThan(0);
    for (const c of left) expect(c.change[0].at, c.name).toMatch(/^\/(skills\/0\/skill|queries\/0\/sql)$/);
  });

  it("offers what Kula offers, and no more", () => {
    // Kula writes a case for each name it knows. One the kit knows and Kula does
    // not has no accepted case; one Kula knows and the kit does not fails above.
    const accepted = cases.filter((c) => c.kula === "accepts").map(given) as Fields[];
    const all = (pick: (m: any) => unknown[] | undefined) => new Set(accepted.flatMap((m) => pick(m) ?? []));
    const holds = (had: Set<unknown>, names: readonly string[]) => expect(names.filter((n) => !had.has(n))).toEqual([]);
    holds(all((m) => m.functions), FUNCTIONS);
    holds(all((m) => Object.keys(m.function_permissions ?? {})), PERMISSIONED_FUNCTIONS);
    holds(all((m) => m.kula_tools?.map((t: any) => t.tool)), KI_TOOLS);
    holds(all((m) => m.permissions.flatMap((p: any) => p.roles)), MAPPABLE_ROLES);
    holds(all((m) => m.actions?.flatMap((a: any) => a.pictures)), PICTURES);
    holds(all((m) => m.actions?.flatMap((a: any) => a.fields?.map((f: any) => f.fill))), FILLS);
    holds(all((m) => m.queries?.flatMap((q: any) => q.params?.map((p: any) => p.type))), PARAM_TYPES);
  });
});

describe("a value of the wrong kind is refused in plain words", () => {
  const why = (at: string, to: Json) => {
    const said = kit(given({ name: "", change: [{ at, to }], kula: "refuses" }));
    return said.accepts ? "accepted" : said.why;
  };
  it.each<[string, Json, string]>([
    ["/files", true, "files must be an object with read and write, not true"],
    ["/files/write", ["post"], "files.write must be text, not a list"],
    ["/name", 7, "name must be text, not the number 7"],
    ["/collections", {}, "collections must be a list, not an object"],
    ["/collections/1/append_only", "yes", 'collections[1].append_only must be true or false, not the text "yes"'],
    ["/function_permissions", ["post"], "function_permissions must be an object, not a list"],
    ["/actions/0/fields/0", "title", 'actions[0].fields[0] must be an object with name, summary and fill, not the text "title"'],
    ["/queries/0/max_rows", 1.5, "queries[0].max_rows must be a whole number, not the number 1.5"],
    ["", [], "a manifest must be an object, not a list"],
  ])("%s = %j", (at, to, says) => expect(why(at, to)).toBe(says));
});
