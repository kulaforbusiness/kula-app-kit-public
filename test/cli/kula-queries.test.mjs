// kula-queries, under Node: build writes the manifest's list from
// queries/*.sql, and check asks Kula (a stand-in MCP server here) about each.

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync, spawn } from "node:child_process";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";

const CLI = fileURLToPath(new URL("../../bin/kula-queries.mjs", import.meta.url));

const SALES = `/* kula
{ "title": "Sales by rep", "permission": "reports",
  "params": [{ "name": "from", "type": "date" }, { "name": "to", "type": "date", "after": "from", "max_days": 366 }],
  "sample": { "from": "2026-11-01", "to": "2026-11-30" } }
*/
SELECT s.billing_email AS who, count(*)::int AS n
  FROM commerce.sale_guarded s
 WHERE s.occurred_at >= {{from}} AND s.occurred_at < {{to}}
 GROUP BY 1
`;
const MINE = `/* kula { "title": "My sales", "permission": "own" } */
SELECT count(*)::int AS n FROM commerce.sale_guarded s WHERE s.staff_id = {{viewer.id}}
`;

function app(files) {
  const dir = mkdtempSync(join(tmpdir(), "kula-queries-"));
  mkdirSync(join(dir, "queries"));
  mkdirSync(join(dir, "src"));
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, "queries", name), text);
  return dir;
}

const run = (dir, ...args) => spawnSync(process.execPath, [CLI, ...args], { cwd: dir, encoding: "utf8" });

test("build writes the queries and their shas; --verify fails when they changed", () => {
  const dir = app({ "sales_by_rep.sql": SALES, "mine.sql": MINE });
  let r = run(dir, "build");
  assert.equal(r.status, 0, r.stderr);
  const out = readFileSync(join(dir, "src/kula-queries.ts"), "utf8");
  assert.match(out, /Do not edit/);
  const list = JSON.parse(out.slice(out.indexOf("= [") + 2, out.indexOf("];") + 1));
  assert.deepEqual(list.map((q) => q.id), ["mine", "sales_by_rep"]);
  assert.equal(list[1].title, "Sales by rep");
  assert.equal(list[1].params.length, 2);
  assert.ok(list[1].sql.startsWith("SELECT s.billing_email AS who"));
  assert.ok(!("sample" in list[1]), "a sample never reaches the manifest");
  assert.match(out, /"sales_by_rep": "[0-9a-f]{64}"/);

  assert.equal(run(dir, "build", "--verify").status, 0);
  writeFileSync(join(dir, "queries", "mine.sql"), MINE.replace("count(*)", "count(1)"));
  r = run(dir, "build", "--verify");
  assert.equal(r.status, 1);
  assert.match(r.stderr, /run kula-queries build/);
});

test("build refuses what Kula would refuse, in words", () => {
  const cases = {
    "no header": ["x_y.sql", "SELECT 1 AS n"],
    "bad header": ["x_y.sql", "/* kula { title: 1 } */ SELECT 1 AS n"],
    "undeclared": ["x_y.sql", `/* kula { "title": "X", "permission": "p" } */ SELECT {{club}} AS c`],
    "unknown field": ["x_y.sql", `/* kula { "title": "X", "permission": "p", "level": "full" } */ SELECT 1 AS n`],
    "bad id": ["Sales.sql", `/* kula { "title": "X", "permission": "p" } */ SELECT 1 AS n`],
  };
  const want = { "no header": /starts with a \/\* kula/, "bad header": /not a JSON object/, undeclared: /\{\{club\}\} is not declared/, "unknown field": /"level" is not a header field/, "bad id": /an id is 2 to 40/ };
  for (const [name, [file, text]] of Object.entries(cases)) {
    const r = run(app({ [file]: text }), "build");
    assert.equal(r.status, 1, name);
    assert.match(r.stderr, want[name], name);
  }
});

test("check asks Kula about each query with its sample, never prints the token, and fails on one that cannot be approved", async () => {
  const token = "test-token-" + Math.random().toString(36).slice(2);
  const calls = [];
  const server = createServer((req, res) => {
    if (req.headers.authorization !== `Bearer ${token}`) return res.writeHead(401).end();
    if (req.method !== "POST") return res.writeHead(405).end();
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const msg = JSON.parse(body);
      if (msg.id === undefined) return res.writeHead(202).end();
      let result;
      if (msg.method === "initialize") {
        result = { protocolVersion: msg.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "kula", version: "test" } };
      } else if (msg.method === "tools/call" && msg.params.name === "check_app_query") {
        const a = msg.params.arguments;
        calls.push(a);
        const ok = a.id === "mine";
        const out = ok
          ? { approvable: true, findings: [], level: "analytics", columns: [{ name: "n", personal: false }], shows: "will see its figures", values: [], sha256: "a".repeat(64),
              manifest: {}, sample: { columns: ["n"], rows: [{ n: 3 }], row_count: 1 } }
          : { approvable: false, findings: ["It reads billing_email with every value it is sent compared: name the column you need."], level: "operations",
              columns: [{ name: "who", personal: true }, { name: "n", personal: false }], shows: "will see names and contact details", values: ["from: a date"], sha256: "b".repeat(64),
              manifest: {}, sample_note: "Not run: it cannot be approved as it is." };
        result = { content: [{ type: "text", text: JSON.stringify(out) }], structuredContent: out };
      } else {
        return res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: "no" } }));
      }
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result }));
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${server.address().port}/mcp`;
  const dir = app({ "sales_by_rep.sql": SALES, "mine.sql": MINE });
  try {
    const child = spawn(process.execPath, [CLI, "check"], { cwd: dir, env: { ...process.env, KULA_MCP_URL: url, KULA_MCP_TOKEN: token } });
    let stdout = "", stderr = "";
    child.stdout.on("data", (c) => (stdout += c));
    child.stderr.on("data", (c) => (stderr += c));
    const code = await new Promise((r) => child.on("close", r));
    assert.equal(code, 1, stdout + stderr);
    assert.match(stdout, /✓ mine \(aaaaaaaaaaaa\): runs at analytics/);
    assert.match(stdout, /\{"n":3\}/);
    assert.match(stdout, /✗ sales_by_rep .*runs at operations/);
    assert.match(stdout, /who \(personal\)/);
    assert.match(stdout, /1 of 2 cannot be approved/);
    assert.ok(!(stdout + stderr).includes(token), "the token is never printed");
    const sales = calls.find((c) => c.id === "sales_by_rep");
    assert.deepEqual(sales.sample, { from: "2026-11-01", to: "2026-11-30" });
    assert.equal(sales.permission, "reports");
    assert.ok(!("sample" in calls.find((c) => c.id === "mine")));

    const missing = spawnSync(process.execPath, [CLI, "check"], { cwd: dir, encoding: "utf8", env: { ...process.env, KULA_MCP_URL: "", KULA_MCP_TOKEN: "" } });
    assert.equal(missing.status, 1);
    assert.match(missing.stderr, /set KULA_MCP_URL/);
  } finally {
    server.close();
  }
});
