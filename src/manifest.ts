// The app's manifest ("kula_app": 2), as Kula reads it
// (docs/CONTRACT.md §1).
// `defineManifest` checks it the way Kula will, so a mistake shows when the app
// starts, not when an owner pastes its install link. Kula is right wherever the
// two differ, and test/manifest-cases.json, which Kula writes, holds this to it.

import { clientAddress, lower, websiteOrigin } from "./address.js";
import { KulaManifestError } from "./errors.js";
import { checkQueryDecls, MAX_QUERY_ROWS, QUERIES } from "./queries.js";
import { bytes, count, fields, list, map, read, TEXT, trim, WHOLE, words, YES_NO, type Shape } from "./read.js";

export type SignIn = "tap" | "face_id";

/** Kula roles an owner can give an app's permission. The owner holds them all. */
export const MAPPABLE_ROLES = ["admin", "manager", "staff", "billing"] as const;
export type Role = (typeof MAPPABLE_ROLES)[number];

/** Kula functions beyond records and files (`kula_me` needs no entry). */
export const FUNCTIONS = [
  "kula.locations",
  "kula.clubs",
  "kula.club_place",
  "kula.club_site",
  "kula.product",
  "kula.complete",
  "jobs.add",
  "jobs.cancel",
  "jobs.list_own",
  "jobs.events",
  "xero.contacts",
  "xero.bills",
  "xero.employees",
  "people.directory",
  "inbox.cards",
  "inbox.card_events",
  "inbox.remind",
  "mail.send",
] as const;
export type KulaFunction = (typeof FUNCTIONS)[number];

/**
 * The functions that take one of the app's permissions (`function_permissions`):
 * required for each of them the app names, refused for any other.
 */
export const PERMISSIONED_FUNCTIONS = ["inbox.cards", "inbox.remind"] as const;
export type PermissionedFunction = (typeof PERMISSIONED_FUNCTIONS)[number];

/**
 * Kula Intelligence's tools an app may read the studio's data through
 * (`kula_tools`). Each is a
 * read, at the signed-in person's own access in KI.
 */
export const KI_TOOLS = ["get_teacher_performance", "entity_lookup"] as const;
export type KITool = (typeof KI_TOOLS)[number];

/** A KI tool the app names, and the permission of its own a person needs to use it. */
export interface KulaToolDecl {
  tool: KITool;
  permission: string;
}

export interface Permission {
  name: string;
  summary: string;
  roles: Role[];
}

export interface Collection {
  name: string;
  read: string;
  write: string;
  search?: string[];
  unique?: string[];
  /**
   * Kula keeps each record as it was first written: a put to an id that
   * exists and every delete are refused `append_only`, and each record
   * carries `seq` and `chain`, the hash chain `records(c).verify()` walks.
   */
  append_only?: boolean;
}

/**
 * The kinds of photo an action takes, as Kula's look at a picture names them.
 */
export const PICTURES = ["paper", "parcel_label", "goods", "machine_plate", "machine", "damage_or_hazard", "screen_or_board", "person", "place", "other"] as const;
export type Picture = (typeof PICTURES)[number];

/**
 * What Kula can fill in from a photo it understood: a short name for the thing, its make, model, serial,
 * category and what it is, and where the photo was taken ("latitude,longitude",
 * the photo's own GPS). Kula gives only what it knows, and only what the
 * studio's owner approved.
 */
export const FILLS = ["name", "make", "model", "serial", "category", "what", "place"] as const;
export type Fill = (typeof FILLS)[number];

/** One detail an action takes, by name. */
export interface ActionField {
  name: string;
  summary: string;
  /** What Kula fills it in with from the photo it hands over, when nothing else has. Only on an action that takes pictures. */
  fill?: Fill;
}

/**
 * Something the app does that Kula may start for a person: Kula hands over
 * what it holds (a photo, what it understood, what was said, details by
 * these field names) and opens the app on it; the person confirms in the app.
 */
export interface Action {
  id: string;
  title: string;
  summary: string;
  /** The app's permission a person needs to be offered it. */
  permission: string;
  fields?: ActionField[];
  /** The kinds of photo it takes. An action that takes pictures needs `files`. */
  pictures?: Picture[];
}

/**
 * A skill the app brings into Kula: the text of a SKILL.md in Kula's skill
 * format, ending in a hand-over (ops_app_handover) to one of the app's
 * actions. Kula reads it fully when the owner reads the install link.
 */
export interface AppSkill {
  /** 2 to 30 lowercase letters, digits and hyphens. */
  slug: string;
  skill: string;
}

/**
 * One value a saved query takes, as its maker declares it. Kula checks each value the app
 * sends against it and binds it; the query reads it as {{name}}.
 */
export interface QueryParam {
  name: string;
  type: "date" | "int" | "number" | "bool" | "text" | "text_list" | "int_list";
  /** What the value is, for the person approving the query. */
  title?: string;
  /** The app may leave it out; the query then reads NULL. */
  optional?: boolean;
  /** Bounds of a date ("2024-01-01"), an int, a number, or each item of an int_list. */
  min?: string;
  max?: string;
  /** The only values a text, an int or a list's item may be. */
  choices?: string[];
  max_length?: number;
  max_items?: number;
  /** Another date this one may not be before, and at most this many days after it. */
  after?: string;
  max_days?: number;
}

/**
 * A saved query: one
 * read-only statement the owner or an Admin approves with the app, run at
 * the level approved for it. The app sends its id and values, never text.
 * Keep each in queries/<id>.sql and let `kula-queries build` write the list.
 */
export interface QueryDecl {
  id: string;
  title: string;
  sql: string;
  params?: QueryParam[];
  /** The app's permission a person needs to run it. */
  permission: string;
  /** At most this many rows a run (default and most: 10,000). */
  max_rows?: number;
}

export interface Manifest {
  kula_app: 2;
  app_id: string;
  name: string;
  summary?: string;
  website: string;
  client_id: string;
  sign_in?: SignIn;
  permissions: Permission[];
  collections?: Collection[];
  files?: { read: string; write: string };
  functions?: KulaFunction[];
  /** For `inbox.cards` and `inbox.remind`, each required when named: the permission a person needs to use it. */
  function_permissions?: Partial<Record<PermissionedFunction, string>>;
  kula_tools?: KulaToolDecl[];
  actions?: Action[];
  skills?: AppSkill[];
  queries?: QueryDecl[];
}

const APP_ID = /^[a-z][a-z0-9-]{2,39}$/;
const PERMISSION = /^[a-z][a-z0-9_]{1,23}$/;
const COLLECTION = /^[a-z][a-z0-9_]{1,39}$/;
const FIELD = /^[a-z][a-z0-9_]{0,39}$/;

function fail(message: string): never {
  throw new KulaManifestError(message);
}

/** The kinds of value a manifest's fields hold. */
const MANIFEST: Shape = fields({
  kula_app: WHOLE,
  app_id: TEXT,
  name: TEXT,
  summary: TEXT,
  website: TEXT,
  client_id: TEXT,
  sign_in: TEXT,
  permissions: list(fields({ name: TEXT, summary: TEXT, roles: list(TEXT) })),
  collections: list(fields({ name: TEXT, read: TEXT, write: TEXT, search: list(TEXT), unique: list(TEXT), append_only: YES_NO })),
  files: fields({ read: TEXT, write: TEXT }),
  functions: list(TEXT),
  function_permissions: map(TEXT),
  kula_tools: list(fields({ tool: TEXT, permission: TEXT })),
  actions: list(
    fields({ id: TEXT, title: TEXT, summary: TEXT, permission: TEXT, fields: list(fields({ name: TEXT, summary: TEXT, fill: TEXT })), pictures: list(TEXT) }),
  ),
  skills: list(fields({ slug: TEXT, skill: TEXT })),
  queries: QUERIES,
});

/** The most a manifest may be, in bytes: beside its skills, and with them. */
const MAX_MANIFEST = 32 << 10;
const MAX_SKILL = 16 << 10;
const MAX_WHOLE = MAX_MANIFEST + 4 * MAX_SKILL;

/**
 * Checks and normalises a manifest as Kula will. Throws KulaManifestError in
 * words the app's maker can act on.
 */
export function defineManifest(given: Manifest): Manifest {
  const m = read(MANIFEST, given, "", fail) ?? fail("a manifest must be an object");
  if (m.kula_app !== 2) fail('a website app says "kula_app": 2');
  const appId = lower(trim(m.app_id));
  if (!APP_ID.test(appId)) fail("app_id is 3 to 40 lowercase letters, digits and hyphens, starting with a letter");
  const name = words(m.name);
  if (!name || count(name) > 60) fail("name is 1 to 60 characters");
  const summary = words(m.summary);
  if (count(summary) > 300) fail("summary is at most 300 characters");
  const website =
    websiteOrigin(trim(m.website)) ??
    fail("website is the https address where people use the app, with no path (https://your-app.example); http only on this machine (http://localhost)");
  const clientId =
    clientAddress(trim(m.client_id), website) ??
    fail(`client_id is the address of the app's client metadata document on the website's own origin, written the same way (${website}/…)`);
  const signIn = trim(m.sign_in) || "tap";
  if (signIn !== "tap" && signIn !== "face_id") fail('sign_in is "tap" or "face_id"');

  const givenPerms = m.permissions ?? [];
  if (!givenPerms.length || givenPerms.length > 8) fail("an app has 1 to 8 permissions");
  const perms = new Set<string>();
  const permissions = givenPerms.map((p) => {
    const pname = trim(p.name);
    if (!PERMISSION.test(pname)) fail(`permission "${pname}": a name is 2 to 24 lowercase letters, digits and underscores, starting with a letter`);
    if (perms.has(pname)) fail(`permission "${pname}" is named twice`);
    perms.add(pname);
    const psum = words(p.summary);
    if (!psum || count(psum) > 120) fail(`permission "${pname}": its summary is 1 to 120 characters`);
    const roles = [...new Set((p.roles ?? []).map((r) => lower(trim(r))).filter((r) => r !== "owner"))].sort();
    for (const r of roles) {
      if (!(MAPPABLE_ROLES as readonly string[]).includes(r)) fail(`permission "${pname}": "${r}" is not a role an app's permission can go to (${MAPPABLE_ROLES.join(", ")})`);
    }
    return { name: pname, summary: psum, roles: roles as Role[] };
  });
  const perm = (what: string, p = "") => {
    if (!perms.has(p)) fail(`${what} names "${p}", which is not one of the app's permissions`);
    return p;
  };

  const cols = m.collections ?? [];
  if (cols.length > 20) fail("an app keeps at most 20 collections");
  const seen = new Set<string>();
  const collections = cols.map((c) => {
    const cname = trim(c.name);
    if (!COLLECTION.test(cname)) fail(`collection "${cname}": a name is 2 to 40 lowercase letters, digits and underscores, starting with a letter`);
    if (seen.has(cname)) fail(`collection "${cname}" is named twice`);
    seen.add(cname);
    const out: Collection = { name: cname, read: perm(`collection ${cname}'s read`, c.read), write: perm(`collection ${cname}'s write`, c.write) };
    // Counted as they are written: one named twice is still two.
    const fieldNames = (what: string, named: string[] = [], max: number) => {
      if (named.length > max) fail(`collection ${cname}: at most ${max} ${what} fields`);
      const kept = [...new Set(named.map(trim))];
      for (const f of kept) if (!FIELD.test(f)) fail(`collection ${cname}: ${what} field "${f}" is 1 to 40 lowercase letters, digits and underscores, starting with a letter`);
      return kept;
    };
    const search = fieldNames("search", c.search, 8);
    const unique = fieldNames("unique", c.unique, 4);
    if (search.length) out.search = search;
    if (unique.length) out.unique = unique;
    if (c.append_only) out.append_only = true;
    return out;
  });
  const files = m.files && { read: perm("files' read", m.files.read), write: perm("files' write", m.files.write) };
  const functions = [...new Set((m.functions ?? []).map(trim))].sort();
  for (const f of functions) {
    if (!(FUNCTIONS as readonly string[]).includes(f)) fail(`"${f}" is not a function Kula offers an app; they are ${FUNCTIONS.join(", ")}`);
  }

  const fnPerms: Partial<Record<PermissionedFunction, string>> = {};
  for (const [rawFn, rawPerm] of Object.entries(m.function_permissions ?? {})) {
    const fn = trim(rawFn);
    const p = trim(rawPerm);
    if (!(PERMISSIONED_FUNCTIONS as readonly string[]).includes(fn)) fail(`function_permissions: "${fn}" takes no permission; only ${PERMISSIONED_FUNCTIONS.join(" and ")} do`);
    if (!functions.includes(fn)) fail(`function_permissions names "${fn}", which functions does not`);
    if (!perms.has(p)) fail(`function_permissions: ${fn} needs "${p}", which is not one of the app's permissions`);
    fnPerms[fn as PermissionedFunction] = p;
  }
  for (const fn of PERMISSIONED_FUNCTIONS) {
    if (functions.includes(fn) && !fnPerms[fn]) fail(`${fn} needs a permission in function_permissions: only that permission's holders may call it`);
  }

  const toolDecls = m.kula_tools ?? [];
  if (toolDecls.length > 8) fail("an app names at most 8 Kula Intelligence tools");
  const toolNames = new Set<string>();
  const kulaTools = toolDecls
    .map((d) => {
      const tool = trim(d.tool);
      const permission = trim(d.permission);
      if (!(KI_TOOLS as readonly string[]).includes(tool)) fail(`"${tool}" is not a Kula Intelligence tool an app may use; they are ${KI_TOOLS.join(", ")}`);
      perm(`kula_tools ${tool}`, permission);
      if (toolNames.has(tool)) fail(`kula_tools names ${tool} twice`);
      toolNames.add(tool);
      return { tool: tool as KITool, permission };
    })
    .sort((a, b) => (a.tool < b.tool ? -1 : 1));

  const acts = m.actions ?? [];
  if (acts.length > 12) fail("an app offers at most 12 actions");
  const actionIds = new Set<string>();
  const actions = acts.map((a) => {
    const id = trim(a.id);
    if (!COLLECTION.test(id)) fail(`action "${id}": an id is 2 to 40 lowercase letters, digits and underscores, starting with a letter`);
    if (actionIds.has(id)) fail(`action "${id}" is named twice`);
    actionIds.add(id);
    const title = words(a.title);
    if (!title || count(title) > 60) fail(`action "${id}": its title is 1 to 60 characters`);
    const asum = words(a.summary);
    if (!asum || count(asum) > 300) fail(`action "${id}": its summary is 1 to 300 characters`);
    const permission = perm(`action ${id}`, trim(a.permission));
    const fs = a.fields ?? [];
    if (fs.length > 20) fail(`action "${id}": at most 20 fields`);
    const fnames = new Set<string>();
    const fields = fs.map((f) => {
      const fname = trim(f.name);
      if (!FIELD.test(fname)) fail(`action "${id}": field "${fname}" is 1 to 40 lowercase letters, digits and underscores, starting with a letter`);
      if (fnames.has(fname)) fail(`action "${id}": field "${fname}" is named twice`);
      fnames.add(fname);
      const fsum = words(f.summary);
      if (!fsum || count(fsum) > 120) fail(`action "${id}": field "${fname}"'s summary is 1 to 120 characters`);
      const field: ActionField = { name: fname, summary: fsum };
      const fill = lower(trim(f.fill));
      if (fill) {
        if (!(FILLS as readonly string[]).includes(fill)) fail(`action "${id}": field "${fname}"'s fill is what Kula fills it in with from the photo: ${FILLS.join(", ")}`);
        if (!a.pictures?.length) fail(`action "${id}": field "${fname}" is filled in from a photo, so the action must take pictures`);
        field.fill = fill as Fill;
      }
      return field;
    });
    const pictures = [...new Set((a.pictures ?? []).map((p) => lower(trim(p))))];
    for (const p of pictures) {
      if (!(PICTURES as readonly string[]).includes(p)) fail(`action "${id}": "${p}" is not a kind of picture Kula names (${PICTURES.join(", ")})`);
    }
    if (pictures.length && !files) fail(`action "${id}" takes pictures, so the app must keep files: Kula hands a photo over as one of the app's files`);
    const out: Action = { id, title, summary: asum, permission };
    if (fields.length) out.fields = fields;
    if (pictures.length) out.pictures = pictures as Picture[];
    return out;
  });

  const sks = m.skills ?? [];
  if (sks.length > 4) fail("an app brings at most 4 skills");
  const skillSlugs = new Set<string>();
  const skills = sks.map((sk) => {
    const slug = trim(sk.slug);
    const skill = sk.skill ?? "";
    if (!/^[a-z][a-z0-9-]{1,29}$/.test(slug) || slug.includes("--")) fail(`skill "${slug}": a slug is 2 to 30 lowercase letters, digits and single hyphens, starting with a letter`);
    if (skillSlugs.has(slug)) fail(`skill "${slug}" is named twice`);
    skillSlugs.add(slug);
    if (!trim(skill) || bytes(skill) > MAX_SKILL) fail(`skill "${slug}": a skill is a SKILL.md of at most 16 KB`);
    checkSkillText(slug, skill, new Set(actions.map((a) => a.id)));
    return { slug, skill };
  });

  const queries = checkQueryDecls(m.queries, perms, fail);

  const out: Manifest = {
    kula_app: 2,
    app_id: appId,
    name,
    website,
    client_id: clientId,
    sign_in: signIn,
    permissions,
  };
  if (summary) out.summary = summary;
  if (collections.length) out.collections = collections;
  if (files) out.files = files;
  if (functions.length) out.functions = functions as KulaFunction[];
  if (Object.keys(fnPerms).length) out.function_permissions = Object.fromEntries(PERMISSIONED_FUNCTIONS.filter((f) => fnPerms[f]).map((f) => [f, fnPerms[f]]));
  if (kulaTools.length) out.kula_tools = kulaTools;
  if (actions.length) out.actions = actions;
  if (skills.length) out.skills = skills;
  if (queries.length) out.queries = queries;
  if (keptBytes(out) > MAX_MANIFEST) fail("the manifest is more than 32 KB without its skills, its queries included");
  if (bytes(JSON.stringify(out)) > MAX_WHOLE) fail("the manifest is more than 96 KB with its skills");
  return out;
}

/**
 * How many bytes a manifest is as Kula keeps it, without its skills: every
 * query's max_rows is written, a value's empty fields are not, and <, > and &
 * take six bytes each, as a line or paragraph separator does.
 */
function keptBytes(m: Manifest): number {
  const queries = m.queries?.map((q) => ({
    ...q,
    max_rows: q.max_rows ?? MAX_QUERY_ROWS,
    params: q.params?.map((p) => ({ name: p.name, type: p.type, ...Object.fromEntries(Object.entries(p).filter(([, v]) => (Array.isArray(v) ? v.length : v))) })),
  }));
  return bytes(JSON.stringify({ ...m, queries, skills: undefined }).replace(/[<>&\u2028\u2029]/g, "\\u0000"));
}

/**
 * The rules Kula holds an app's skill to (its catalogue's ParseAppSkill), read
 * from the SKILL.md's frontmatter as far as a kit can without a YAML parser:
 * the skill hands over to the app at least once and only to the app's own
 * actions; it uses no other Kula tool; it names only the kinds of picture Kula
 * knows; it claims no capture kind and runs no agent. Kula reads it in full
 * again when the owner approves the app.
 */
function checkSkillText(slug: string, text: string, actions: Set<string>): void {
  // Kula wants the first line to be "---" itself: no blank line before it, no Windows line end.
  const fm = /^\ufeff*---\n([\s\S]*?)\n---/.exec(text);
  if (!fm) fail(`skill "${slug}": a SKILL.md starts with its frontmatter between two --- lines`);
  const head = fm![1];
  if (!/^["']?name["']?[ \t]*:/m.test(head)) fail(`skill "${slug}": its frontmatter gives it a name`);
  const tools = [...head.matchAll(/(?:^|[{,])\s*(?:-\s*)?tool:\s*["']?([A-Za-z0-9_.-]+)["']?\s*(?:#.*)?(?=$|[,}])/gm)].map((m) => m[1]);
  if (!tools.includes("ops_app_handover")) fail(`skill "${slug}": an app's skill ends by handing over to the app (ops_app_handover)`);
  for (const t of tools) {
    if (t !== "ops_app_handover") fail(`skill "${slug}": an app's skill uses no Kula tool but ops_app_handover; it names ${t}`);
  }
  // Each hand-over's action: the first `action:` after its `tool:` line.
  for (const m of head.matchAll(/tool:\s*["']?ops_app_handover["']?[\s\S]*?\baction:[ \t]*["']?([^"'\s#,}\]]+)/g)) {
    if (!actions.has(m[1])) fail(`skill "${slug}": "${m[1]}" is not one of the app's actions`);
  }
  for (const key of ["on_capture", "agent", "twin", "rules", "checks", "on_label", "applies_when"]) {
    if (new RegExp(`^${key}:`, "m").test(head)) fail(`skill "${slug}": an app's skill has no ${key}: Kula refuses it`);
  }
  // What a text question is filled in with from the photo (its `fill:`): any of Kula's words but the place.
  for (const m of head.matchAll(/^[ \t]+fill:[ \t]*["']?([^"'\s#]+)/gm)) {
    if (m[1].toLowerCase() === "place" || !(FILLS as readonly string[]).includes(m[1].toLowerCase())) {
      fail(`skill "${slug}": a question's fill is ${FILLS.filter((f) => f !== "place").join(", ")}, not "${m[1]}"`);
    }
  }
  const inline = /^on_picture:\s*\[([^\]]*)\]/m.exec(head);
  const block = /^on_picture:\s*\r?\n((?:[ \t]+-[^\n]*\r?\n?)+)/m.exec(head);
  const pics = inline ? inline[1].split(",") : block ? block[1].split(/\r?\n/).map((l) => l.replace(/^\s*-\s*/, "")) : [];
  for (const raw of pics) {
    const p = raw.trim().replace(/^["']|["']$/g, "").toLowerCase();
    if (p && !(PICTURES as readonly string[]).includes(p)) fail(`skill "${slug}": on_picture "${p}" is not a kind of picture Kula names (${PICTURES.join(", ")})`);
  }
}

/**
 * The client metadata document Kula reads at `client_id`. `initiate_login_uri`
 * is where Kula sends a browser to start a sign-in Kula began itself: the Kula
 * app opening the website, the person already approved on their phone.
 */
export function clientMetadata(m: Manifest, redirectPath: string, loginPath = "/auth/login") {
  return {
    client_id: m.client_id,
    client_name: m.name,
    redirect_uris: [m.website + redirectPath],
    initiate_login_uri: m.website + loginPath,
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    token_endpoint_auth_method: "none",
  };
}

/** The app permissions a role holds under a role map (the owner holds every one). */
export function held(m: Manifest, roleMap: Record<string, string[]>, role: string): string[] {
  return m.permissions.filter((p) => role === "owner" || (roleMap[p.name] ?? []).includes(role)).map((p) => p.name);
}
