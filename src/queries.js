// An app's saved queries (docs/CONTRACT.md, Saved queries). Plain JavaScript,
// importing no more than read.js, so both the app (through defineManifest) and
// the kula-queries command (Node, outside any bundler) use the same checks.
//
// The kit checks ids, titles, permissions, the values each query declares, that
// its {{names}} and its declarations agree, and that its text is one read-only
// statement. Kula checks the rest: the functions it calls when the install link
// is read, and when the owner approves the app the read guard, what each column
// shows and that it runs on the studio's data. `kula-queries check` asks Kula
// for those findings before anyone is asked.

import { bytes, count, fields, list, read, TEXT, trim, WHOLE, words, YES_NO } from "./read.js";

/** The most saved queries an app carries, the most bytes of one, and the most rows one run answers. */
export const MAX_QUERIES = 20;
export const MAX_QUERY_BYTES = 64 << 10;
export const MAX_QUERY_ROWS = 10000;
export const MAX_QUERY_TITLE = 80;
export const MAX_PARAMS = 16;
const MAX_TEXT = 200;
const MAX_ITEMS = 100;
const MAX_DAYS = 36600;

/** A value's types, as Kula binds them. */
export const PARAM_TYPES = ["date", "int", "number", "bool", "text", "text_list", "int_list"];

/** The values Kula fills in itself: a query uses them and never declares them. */
export const FILLED = ["today", "studio.time_zone", "viewer.id", "viewer.sites"];

const QUERY_ID = /^[a-z][a-z0-9_]{1,39}$/;
const PARAM_NAME = /^[a-z][a-z0-9_]{0,39}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

const PARAM = fields({
  name: TEXT, type: TEXT, title: TEXT, optional: YES_NO, min: TEXT, max: TEXT, choices: list(TEXT),
  max_length: WHOLE, max_items: WHOLE, after: TEXT, max_days: WHOLE,
});
/** The kinds of value a manifest's queries hold. */
export const QUERIES = list(fields({ id: TEXT, title: TEXT, sql: TEXT, params: list(PARAM), permission: TEXT, max_rows: WHOLE }));

/**
 * Checks and normalises an app's saved queries as Kula will read them.
 * `fail(message)` throws; `perms` are the app's permission names.
 */
export function checkQueryDecls(given, perms, fail) {
  const list = read(QUERIES, given, "queries", fail) ?? [];
  if (list.length > MAX_QUERIES) fail(`an app carries at most ${MAX_QUERIES} saved queries`);
  const seen = new Set();
  const out = list.map((q) => {
    const id = trim(q.id);
    if (!QUERY_ID.test(id)) fail(`query "${id}": an id is 2 to 40 lowercase letters, digits and underscores, starting with a letter`);
    if (seen.has(id)) fail(`query ${id} is named twice`);
    seen.add(id);
    const title = words(q.title);
    if (!title || count(title) > MAX_QUERY_TITLE) fail(`query ${id}: its title is 1 to ${MAX_QUERY_TITLE} characters`);
    const permission = trim(q.permission);
    if (!perms.has(permission)) fail(`query ${id} names "${permission}", which is not one of the app's permissions`);
    const sql = trim(q.sql);
    if (!sql || bytes(sql) > MAX_QUERY_BYTES) fail(`query ${id}: its sql is 1 to ${MAX_QUERY_BYTES} bytes`);
    const maxRows = q.max_rows ?? 0;
    if (maxRows < 0 || maxRows > MAX_QUERY_ROWS) fail(`query ${id}: max_rows is 1 to ${MAX_QUERY_ROWS}`);
    const params = q.params ?? [];
    checkParams(id, params, fail);
    checkStatement(id, sql, params, fail);
    const decl = { id, title, sql, permission };
    if (params.length) decl.params = params;
    if (maxRows) decl.max_rows = maxRows;
    return decl;
  });
  return out.sort((a, b) => (a.id < b.id ? -1 : 1));
}

function checkParams(id, params, fail) {
  if (params.length > MAX_PARAMS) fail(`query ${id}: a query takes at most ${MAX_PARAMS} values`);
  const byName = new Map();
  for (const p of params) {
    const name = p.name ?? "";
    if (!PARAM_NAME.test(name)) fail(`query ${id}: value "${name}": a name is a lowercase letter, then up to 39 lowercase letters, digits or underscores`);
    if (FILLED.includes(name)) fail(`query ${id}: Kula fills ${name} in; a query cannot declare it`);
    if (byName.has(name)) fail(`query ${id}: value ${name} is declared twice`);
    if (!PARAM_TYPES.includes(p.type)) fail(`query ${id}: value ${name}: "${p.type ?? ""}" is not a type; the types are ${PARAM_TYPES.join(", ")}`);
    byName.set(name, p);
  }
  for (const p of params) {
    const no = (why) => fail(`query ${id}: value ${p.name}: ${why}`);
    const isList = p.type === "text_list" || p.type === "int_list";
    const isText = p.type === "text" || p.type === "text_list";
    const isWhole = p.type === "int" || p.type === "int_list";
    const bounds = [p.min, p.max].filter(Boolean).map((b) => {
      if (!["date", "int", "number", "int_list"].includes(p.type)) no("min and max bound a date, an int, a number or an int_list");
      const at = p.type === "date" ? dateOf(b) : numberOf(b);
      if (at === undefined) no(`the bound "${b}" is not a ${p.type === "date" ? "date (YYYY-MM-DD)" : "number"}`);
      return at;
    });
    if (bounds.length === 2 && bounds[0] > bounds[1]) no("min is above max");
    const choices = p.choices ?? [];
    if (choices.length && !isText && !isWhole) no("choices are for a text, an int or a list");
    if (choices.length > MAX_ITEMS) no(`at most ${MAX_ITEMS} choices`);
    for (const c of choices) {
      if (isWhole ? !plainWhole(c) : c.includes("\0") || count(c) > MAX_TEXT) {
        no(isWhole ? `the choice "${c}" is not a whole number written plainly (7, not 07 or +7)` : `a choice is text of at most ${MAX_TEXT} characters`);
      }
    }
    if (p.max_length && (!isText || p.max_length < 1 || p.max_length > MAX_TEXT)) no(`max_length is 1 to ${MAX_TEXT}, for a text or a text_list`);
    if (p.max_items && (!isList || p.max_items < 1 || p.max_items > MAX_ITEMS)) no(`max_items is 1 to ${MAX_ITEMS}, for a list`);
    if (!p.after) {
      if (p.max_days) no("max_days goes with after");
      continue;
    }
    const other = byName.get(p.after);
    if (p.type !== "date" || other?.type !== "date" || other === p) no("after names another date value of the query");
    if (other.optional || p.optional) no(`the two dates of a range (${p.after} and ${p.name}) are both needed; neither may be optional`);
    if (p.max_days < 0 || p.max_days > MAX_DAYS) no(`max_days is 0 (no limit) to ${MAX_DAYS}`);
  }
}

/** A real date from 1900 to 2200, or undefined. */
function dateOf(s) {
  const at = DATE.test(s) ? new Date(`${s}T00:00:00Z`) : undefined;
  return at && !Number.isNaN(+at) && at.toISOString().startsWith(s) && s >= "1900" && s < "2201" ? s : undefined;
}

/** A finite number written in decimal (1000, 1_000, 1e3), or undefined. */
function numberOf(s) {
  const plain = s.replace(/(\d)_(?=\d)/g, "$1");
  const n = /^[+-]?(\d+(\.\d*)?|\.\d+)(e[+-]?\d+)?$/i.test(plain) ? Number(plain) : NaN;
  return Number.isFinite(n) ? n : undefined;
}

const plainWhole = (s) => /^(0|-?[1-9]\d{0,18})$/.test(s) && BigInt.asIntN(64, BigInt(s)) === BigInt(s);

// Words a read has no use for, anywhere outside a quoted string (Kula reads "ſ" as an s).
const NOT_A_READ = /\b(in[sſ]ert|update|delete|drop|truncate|alter|create|grant|revo[k\u212a]e|merge|call|[sſ]et|li[sſ]ten|notify|copy|vacuum|analyze)\b/i;
// U&"d\0061ta" and U&'…' spell a name or a string without its letters.
const UNICODE_ESCAPE = /(^|[^a-z0-9_$])u&["']/i;
const NATURAL_JOIN = /(^|[^a-z0-9_$])natural(([\t\n\f\r ]|\/\*.*?\*\/|--[^\n\r]*[\n\r])+(left|right|full|inner|cross|outer))*([\t\n\f\r ]|\/\*.*?\*\/|--[^\n\r]*[\n\r])+join($|[^a-z0-9_$])/is;

/**
 * The statement as Kula reads it: read once, as Postgres reads it (strings,
 * quoted names, comments), and refused where the two could disagree about
 * what is code. Every {{name}} stands on its own, outside quotes, and is
 * declared or one Kula fills in; every declared one is used.
 */
function checkStatement(id, sql, params, fail) {
  const no = (why) => fail(`query ${id}: ${why}`);
  if (NATURAL_JOIN.test(sql)) no("NATURAL JOIN is not allowed in a saved query: name the columns it joins on (JOIN … ON or USING)");
  if (UNICODE_ESCAPE.test(sql)) no("a name or string written with Unicode escapes (U&'…') is not allowed");
  const declared = new Set(params.map((p) => p.name));
  const used = new Set();
  const inName = (c) => c !== undefined && /[A-Za-z0-9_\u0080-\uffff]/.test(c);
  const touches = (c, brace) => inName(c) || (c !== undefined && `"'.${brace}`.includes(c));
  let code = ""; // the text with each {{name}} a value, for the words a read has no use for
  let first = ""; // the statement's own start, past any comments
  let ended = false;
  for (let i = 0; i < sql.length; ) {
    const c = sql[i];
    const two = sql.slice(i, i + 2);
    let end = i + 1;
    if (two === "--") {
      while (end < sql.length && sql[end] !== "\n" && sql[end] !== "\r") end++;
    } else if (two === "/*") {
      end = sql.indexOf("*/", i + 2) + 2;
      if (end < 2) no("a comment is not closed");
      if (sql.slice(i + 2, end - 2).includes("/*")) no("a comment inside a comment is not allowed");
    } else {
      if (/[ \t\n\r\f\v]/.test(c)) {
        code += c;
        i++;
        continue;
      }
      if (ended && c !== ";") no("a saved query is one statement: nothing may follow its ;");
      if (c === ";") ended = true;
      if (first === "") first = sql.slice(i, i + 6).toUpperCase();
      if (c === "$") no("a $ outside quotes is not allowed; write each value as {{name}}");
      if (c === "'" || c === '"') {
        if (c === "'" && /e/i.test(sql[i - 1] ?? "") && !inName(sql[i - 2])) no("an escape string (E'…') is not allowed");
        for (end = i + 1; sql[end] !== c || sql[end + 1] === c; end += sql[end] === c ? 2 : 1) {
          if (end >= sql.length) no(c === "'" ? "a quoted string is not closed" : "a quoted name is not closed");
        }
        end++;
        if (sql.slice(i, end).includes("{{")) no(`a {{value}} inside ${c === "'" ? "quotes" : "a quoted name"} is not bound; write it outside`);
      } else if (two === "{{") {
        end = sql.indexOf("}}", i) + 2;
        if (end < 2) no("a {{value}} is not closed");
        const name = trim(sql.slice(i + 2, end - 2));
        if (!declared.has(name) && !FILLED.includes(name)) no(`{{${name}}} is not declared; declare it in params, or use one Kula fills in (${FILLED.join(", ")})`);
        if (touches(sql[i - 1], "}") || touches(sql[end], "{")) no(`{{${name}}} must stand on its own: put a space or an operator around it`);
        used.add(name);
        code += "(0)";
        i = end;
        continue;
      }
    }
    code += sql.slice(i, end);
    i = end;
  }
  for (const name of declared) if (!used.has(name)) no(`value ${name} is declared and never used`);
  if (first !== "SELECT" && !first.startsWith("WITH")) no("only a SELECT or WITH statement is permitted");
  const word = NOT_A_READ.exec(code.replace(/'(?:[^']|'')*(?:'|$)/g, "''"));
  if (word) no(`it only reads, so it may not say ${word[1].toUpperCase()} outside a quoted string (in a comment or a name either)`);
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
