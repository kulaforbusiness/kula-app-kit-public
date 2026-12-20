#!/usr/bin/env node
// kula-queries — an app's saved queries, from queries/<id>.sql.
//
//   kula-queries build [--dir queries] [--out src/kula-queries.ts] [--verify]
//     Reads every queries/<id>.sql, checks it as the kit does, and writes the
//     list the manifest takes (`queries`) with each query's sha256. --verify
//     writes nothing and fails when the file is not what build would write.
//
//   kula-queries check [--dir queries] [id …]
//     Asks Kula to check each query as the approval screen will
//     (check_app_query): the read guard, what each column shows, the level it
//     runs at, whether it runs on the studio's data, and one sample run with
//     the header's sample values. Fails when one cannot be approved.
//     Needs KULA_MCP_URL (the studio's Kula connector address, a dev studio)
//     and KULA_MCP_TOKEN (an owner's or an Admin's token for it). Kula saves
//     nothing and approves nothing: the owner approves the app.

import { readFileSync, readdirSync, writeFileSync, existsSync } from "node:fs";
import { join, basename } from "node:path";
import { checkQueryDecls, parseQueryFile, querySha } from "../src/queries.js";

class Refused extends Error {}
const fail = (message) => {
  throw new Refused(message);
};

function flag(args, name, fallback) {
  const i = args.indexOf(name);
  if (i < 0) return fallback;
  const v = args[i + 1];
  args.splice(i, 2);
  return v;
}

function readQueries(dir) {
  if (!existsSync(dir)) fail(`no ${dir} folder: keep each saved query in ${dir}/<id>.sql`);
  const files = readdirSync(dir).filter((f) => f.endsWith(".sql")).sort();
  if (!files.length) fail(`${dir} holds no .sql files`);
  const read = files.map((f) => parseQueryFile(basename(f, ".sql"), readFileSync(join(dir, f), "utf8"), fail));
  // The app's permissions live in its manifest, which defineManifest checks
  // when the app starts; here, each query's own permission is taken as one.
  const perms = new Set(read.map((r) => String(r.decl.permission ?? "").trim()));
  const decls = checkQueryDecls(read.map((r) => r.decl), perms, fail);
  const samples = Object.fromEntries(read.map((r) => [r.decl.id, r.sample]));
  return { decls, samples };
}

async function build(args) {
  const dir = flag(args, "--dir", "queries");
  const out = flag(args, "--out", "src/kula-queries.ts");
  const verify = args.includes("--verify");
  const { decls } = readQueries(dir);
  const shas = {};
  for (const q of decls) shas[q.id] = await querySha(q.sql);
  const text =
    `// Written by kula-queries build from ${dir}/*.sql. Do not edit: edit the .sql files and build again.\n` +
    `import type { QueryDecl } from "@kula/app-kit";\n\n` +
    `export const queries: QueryDecl[] = ${JSON.stringify(decls, null, 2)};\n\n` +
    `/** Each query's sha256, as the approval screen shows it. */\n` +
    `export const querySHAs: Record<string, string> = ${JSON.stringify(shas, null, 2)};\n`;
  if (verify) {
    const now = existsSync(out) ? readFileSync(out, "utf8") : "";
    if (now !== text) fail(`${out} is not what ${dir}/*.sql builds: run kula-queries build`);
    console.log(`${out} matches ${dir}/*.sql (${decls.length} queries)`);
    return 0;
  }
  writeFileSync(out, text);
  console.log(`wrote ${out}: ${decls.map((q) => `${q.id} ${shas[q.id].slice(0, 12)}`).join(", ")}`);
  return 0;
}

async function check(args) {
  const dir = flag(args, "--dir", "queries");
  const url = process.env.KULA_MCP_URL;
  const token = process.env.KULA_MCP_TOKEN;
  if (!url || !token) fail("set KULA_MCP_URL (the dev studio's Kula connector address) and KULA_MCP_TOKEN (an owner's or an Admin's token for it)");
  const { decls, samples } = readQueries(dir);
  const only = args.filter((a) => !a.startsWith("--"));
  const chosen = only.length ? decls.filter((q) => only.includes(q.id)) : decls;
  for (const id of only) if (!decls.some((q) => q.id === id)) fail(`${dir} holds no query ${id}`);

  const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
  const { StreamableHTTPClientTransport } = await import("@modelcontextprotocol/sdk/client/streamableHttp.js");
  const client = new Client({ name: "kula-queries", version: "0.1.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
  let bad = 0;
  try {
    for (const q of chosen) {
      const args = { sql: q.sql, id: q.id, title: q.title, permission: q.permission };
      if (q.params) args.params = q.params;
      if (q.max_rows) args.max_rows = q.max_rows;
      if (samples[q.id]) args.sample = samples[q.id];
      const res = await client.callTool({ name: "check_app_query", arguments: args });
      const text = res.content?.find((c) => c.type === "text")?.text ?? "";
      if (res.isError) {
        bad++;
        console.log(`✗ ${q.id}: Kula refused the check: ${text}`);
        continue;
      }
      const r = res.structuredContent ?? JSON.parse(text);
      if (!r.approvable) bad++;
      console.log(`${r.approvable ? "✓" : "✗"} ${q.id} (${r.sha256.slice(0, 12)}): runs at ${r.level}; ${r.shows}`);
      if (r.columns.length) console.log(`  columns: ${r.columns.map((c) => c.name + (c.personal ? " (personal)" : "")).join(", ")}`);
      for (const f of r.findings) console.log(`  - ${f}`);
      if (r.sample) {
        console.log(`  sample: ${r.sample.row_count} rows${r.sample.row_count > 3 ? " (first 3)" : ""}`);
        for (const row of r.sample.rows.slice(0, 3)) console.log(`    ${JSON.stringify(row)}`);
      } else if (r.sample_note) {
        console.log(`  ${r.sample_note}`);
      }
    }
  } finally {
    await client.close().catch(() => undefined);
  }
  if (bad) console.log(`${bad} of ${chosen.length} cannot be approved as they are.`);
  return bad ? 1 : 0;
}

const [cmd, ...rest] = process.argv.slice(2);
try {
  if (cmd === "build") process.exitCode = await build(rest);
  else if (cmd === "check") process.exitCode = await check(rest);
  else {
    console.log("usage: kula-queries build [--dir queries] [--out src/kula-queries.ts] [--verify]\n       kula-queries check [--dir queries] [id …]");
    process.exitCode = cmd ? 2 : 0;
  }
} catch (e) {
  if (!(e instanceof Refused)) throw e;
  console.error(`kula-queries: ${e.message}`);
  process.exitCode = 1;
}
