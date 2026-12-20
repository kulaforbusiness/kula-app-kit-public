// An app's saved queries (docs/CONTRACT.md, Saved queries). Plain JavaScript with
// no imports, so both the app (through defineManifest) and the kula-queries
// command (Node, outside any bundler) use the same checks.
//
// The kit checks the shape: ids, titles, permissions, the values each query
// declares and that its {{names}} and its declarations agree. Kula checks the
// rest when the owner approves the app (one read-only statement, the read
// guard, what each column shows, that it runs on the studio's data);
// `kula-queries check` asks Kula for those findings before anyone is asked.

/** The most saved queries an app carries, the most bytes of one, and the most rows one run answers. */
export const MAX_QUERIES = 20;
export const MAX_QUERY_BYTES = 64 << 10;
export const MAX_QUERY_ROWS = 10000;
export const MAX_QUERY_TITLE = 80;
export const MAX_PARAMS = 16;

/** A value's types, as Kula binds them. */
export const PARAM_TYPES = ["date", "int", "number", "bool", "text", "text_list", "int_list"];

/** The values Kula fills in itself: a query uses them and never declares them. */
export const FILLED = ["today", "studio.time_zone", "viewer.id", "viewer.sites"];

const QUERY_ID = /^[a-z][a-z0-9_]{1,39}$/;
const PARAM_NAME = /^[a-z][a-z0-9_]{0,39}$/;
const PLACEHOLDER = /\{\{\s*([a-z][a-z0-9_.]*)\s*\}\}/g;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Checks and normalises an app's saved queries as Kula will read them.
 * `fail(message)` throws; `perms` are the app's permission names.
 */
export function checkQueryDecls(list, perms, fail) {
  if (list.length > MAX_QUERIES) fail(`an app carries at most ${MAX_QUERIES} saved queries`);
  const seen = new Set();
  const out = list.map((q) => {
    const id = String(q.id ?? "").trim();
    if (!QUERY_ID.test(id)) fail(`query "${id}": an id is 2 to 40 lowercase letters, digits and underscores, starting with a letter`);
    if (seen.has(id)) fail(`query ${id} is named twice`);
    seen.add(id);
    const title = String(q.title ?? "").trim().replace(/\s+/g, " ");
    if (!title || [...title].length > MAX_QUERY_TITLE) fail(`query ${id}: its title is 1 to ${MAX_QUERY_TITLE} characters`);
    const permission = String(q.permission ?? "").trim();
    if (!perms.has(permission)) fail(`query ${id} names "${permission}", which is not one of the app's permissions`);
    const sql = String(q.sql ?? "").trim();
    if (!sql || new TextEncoder().encode(sql).length > MAX_QUERY_BYTES) fail(`query ${id}: its sql is 1 to ${MAX_QUERY_BYTES} bytes`);
    const maxRows = q.max_rows ?? 0;
    if (!Number.isInteger(maxRows) || maxRows < 0 || maxRows > MAX_QUERY_ROWS) fail(`query ${id}: max_rows is 1 to ${MAX_QUERY_ROWS}`);
    const params = checkParams(id, q.params ?? [], fail);
    checkPlaceholders(id, sql, params, fail);
    const decl = { id, title, sql, permission };
    if (params.length) decl.params = params;
    if (maxRows) decl.max_rows = maxRows;
    return decl;
  });
  return out.sort((a, b) => (a.id < b.id ? -1 : 1));
}

function checkParams(id, params, fail) {
  if (!Array.isArray(params)) fail(`query ${id}: params is a list`);
  if (params.length > MAX_PARAMS) fail(`query ${id}: a query takes at most ${MAX_PARAMS} values`);
  const byName = new Map();
  for (const p of params) {
    const name = String(p?.name ?? "");
    if (!PARAM_NAME.test(name)) fail(`query ${id}: value "${name}": a name is a lowercase letter, then up to 39 lowercase letters, digits or underscores`);
    if (FILLED.includes(name)) fail(`query ${id}: Kula fills ${name} in; a query cannot declare it`);
    if (byName.has(name)) fail(`query ${id}: value ${name} is declared twice`);
    if (!PARAM_TYPES.includes(p.type)) fail(`query ${id}: value ${name}: "${p.type}" is not a type; the types are ${PARAM_TYPES.join(", ")}`);
    byName.set(name, p);
  }
  for (const p of params) {
    const bounded = ["date", "int", "number", "int_list"].includes(p.type);
    for (const b of [p.min, p.max]) {
      if (b === undefined || b === "") continue;
      if (!bounded) fail(`query ${id}: value ${p.name}: min and max bound a date, an int, a number or an int_list`);
      if (p.type === "date" ? !DATE.test(b) : !Number.isFinite(Number(b))) {
        fail(`query ${id}: value ${p.name}: the bound "${b}" is not a ${p.type === "date" ? "date (YYYY-MM-DD)" : "number"}`);
      }
    }
    if (p.choices?.length && !["text", "int", "text_list", "int_list"].includes(p.type)) fail(`query ${id}: value ${p.name}: choices are for a text, an int or a list`);
    if (p.after !== undefined && p.after !== "") {
      if (p.type !== "date" || byName.get(p.after)?.type !== "date") fail(`query ${id}: value ${p.name}: after names another date value of the query`);
    } else if (p.max_days) {
      fail(`query ${id}: value ${p.name}: max_days goes with after`);
    }
  }
  return params.map((p) => ({ ...p }));
}

function checkPlaceholders(id, sql, params, fail) {
  const declared = new Set(params.map((p) => p.name));
  const used = new Set();
  for (const m of sql.matchAll(PLACEHOLDER)) {
    const name = m[1];
    if (!declared.has(name) && !FILLED.includes(name)) {
      fail(`query ${id}: {{${name}}} is not declared; declare it in params, or use one Kula fills in (${FILLED.join(", ")})`);
    }
    used.add(name);
  }
  for (const name of declared) {
    if (!used.has(name)) fail(`query ${id}: value ${name} is declared and never used`);
  }
}

/**
 * The sha256 of a query's text, as Kula keeps it and the approval screen
 * shows it (hex, of the trimmed text).
 */
export async function querySha(sql) {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(String(sql).trim()));
  return [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

const HEADER = /^\s*\/\*\s*kula\b([\s\S]*?)\*\//;
const HEADER_FIELDS = ["title", "permission", "params", "max_rows", "sample"];

/**
 * Reads one queries/<id>.sql file: a header comment holding a JSON object
 * (title, permission, and optionally params, max_rows and sample), then the
 * statement. `sample` is for `kula-queries check` only and never reaches the
 * manifest. See README § Saved queries.
 */
export function parseQueryFile(id, text, fail) {
  const m = HEADER.exec(text);
  if (!m) fail(`queries/${id}.sql starts with a /* kula { … } */ header: its title, permission and the values it takes`);
  let head;
  try {
    head = JSON.parse(m[1]);
  } catch (e) {
    fail(`queries/${id}.sql: its header is not a JSON object (${e.message})`);
  }
  if (!head || typeof head !== "object" || Array.isArray(head)) fail(`queries/${id}.sql: its header is a JSON object`);
  for (const k of Object.keys(head)) {
    if (!HEADER_FIELDS.includes(k)) fail(`queries/${id}.sql: "${k}" is not a header field (${HEADER_FIELDS.join(", ")})`);
  }
  const decl = { id, title: head.title, permission: head.permission, sql: text.slice(m[0].length).trim() };
  if (head.params) decl.params = head.params;
  if (head.max_rows) decl.max_rows = head.max_rows;
  return { decl, sample: head.sample };
}
