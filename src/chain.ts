// The hash chain of an append-only collection (docs/CONTRACT.md, "Append-only
// collections"), worked out the way Kula works it:
//
//   chain(n) = hex(sha256(chain(n-1) + canonical(record n)))   chain(0) = ""
//   canonical(record) = {"data":…,"id":…,"seq":…}, every object's keys sorted,
//                       no spaces, < > & left as they are
//
// Anyone holding the records (an evidence pack's CSV, say) can work the head
// out again and compare it with the one Kula printed.

/** A value's canonical JSON: keys sorted at every level (by code point, as Kula sorts them), no spaces. */
export function canonicalJSON(v: unknown): string {
  if (v === null || v === undefined) return "null";
  if (typeof v === "string") return quote(v);
  if (typeof v === "number" || typeof v === "boolean") return JSON.stringify(v);
  if (Array.isArray(v)) return "[" + v.map((x) => canonicalJSON(x === undefined ? null : x)).join(",") + "]";
  if (typeof v === "object") {
    const o = v as Record<string, unknown>;
    const keys = Object.keys(o).filter((k) => o[k] !== undefined).sort(byCodePoint);
    return "{" + keys.map((k) => quote(k) + ":" + canonicalJSON(o[k])).join(",") + "}";
  }
  return "null";
}

// Kula writes U+2028 and U+2029 escaped; JSON.stringify leaves them as they are.
function quote(s: string): string {
  return JSON.stringify(s).replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
}

function byCodePoint(a: string, b: string): number {
  const x = [...a], y = [...b];
  for (let i = 0; i < Math.min(x.length, y.length); i++) {
    const d = (x[i].codePointAt(0) ?? 0) - (y[i].codePointAt(0) ?? 0);
    if (d) return d;
  }
  return x.length - y.length;
}

/** One record's canonical JSON, as the chain hashes it. */
export function canonicalRecord(r: { id: string; seq: number; data: unknown }): string {
  return canonicalJSON({ data: r.data, id: r.id, seq: r.seq });
}

/** The record's chain, from the chain of the record before it ("" for the first). */
export async function chainOf(prev: string, r: { id: string; seq: number; data: unknown }): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(prev + canonicalRecord(r))));
  return [...d].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** What a walk of the chain found (`app_records_verify`'s answer). */
export interface ChainCheck {
  ok: boolean;
  count: number;
  first_seq: number;
  last_seq: number;
  /** The last record's chain: the fingerprint an evidence pack prints. */
  head: string;
  /** The first seq that does not follow: a gap, or a record its chain does not match. */
  broken_at?: number;
}

/**
 * Walks records of one append-only collection, as Kula's `app_records_verify`
 * does: from `prev` (the chain before the first, "" when it is seq 1) and the
 * seq the first should have.
 */
export async function verifyChain(records: { id: string; seq?: number; chain?: string; data: unknown }[], from = 1, prev = ""): Promise<ChainCheck> {
  const rows = [...records].sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0));
  const out: ChainCheck = { ok: true, count: 0, first_seq: 0, last_seq: 0, head: "" };
  let want = from;
  for (const r of rows) {
    if (out.count === 0) out.first_seq = r.seq ?? 0;
    if (r.seq !== want || (await chainOf(prev, { id: r.id, seq: r.seq, data: r.data })) !== r.chain) {
      return { ...out, ok: false, broken_at: want };
    }
    out.count++;
    out.last_seq = r.seq;
    out.head = prev = r.chain;
    want++;
  }
  return out;
}
