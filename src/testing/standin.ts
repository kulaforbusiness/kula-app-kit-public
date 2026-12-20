// A stand-in Kula for an app's own tests: Kula's sign-in server and its app
// connection, in memory, keeping the rules Kula keeps (the role map, look-only
// sign-ins, unique fields, versions, client references, one-time codes and
// rotated refresh tokens). Hand its `fetch` to `createKula({ fetch })`.
//
// Not a copy of Kula: where it and Kula differ, Kula is right. It is enough to
// test an app's own flows without a network.

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { z } from "zod";
import { verifyChain, chainOf } from "../chain.js";
import { KulaConnection, type KulaProduct, type XeroContactBill, type XeroSuperLine } from "../connection.js";
import { defineManifest, held, type Manifest } from "../manifest.js";
import { randomToken } from "../oauth.js";

export interface StandInPerson {
  id: string;
  name: string;
  role: "owner" | "admin" | "manager" | "staff" | "billing";
  /**
   * Every sign-in of theirs can only look (a read-only seat). Looking only
   * belongs to a sign-in: for one look-only sign-in of a person who can
   * otherwise write, use `signInAs(id, { lookOnly: true })` or
   * `connectAs(id, { lookOnly: true })`.
   */
  readOnly?: boolean;
  /** Location codes they work at (none: all). */
  locations?: string[];
  /** Label ids they hold (`kula_people`, audiences and channels). */
  labels?: string[];
}

/** An Inbox channel in the stand-in (`kula_channels`, a card to `{channel}`). */
export interface StandInChannel {
  id: string;
  title: string;
  /** Who it is for (each list left empty takes in everyone); null: only the people who joined. */
  audience: { sites?: string[]; roles?: string[]; labels?: string[] } | null;
  posting?: "everyone" | "managers" | "apps_only";
  /** Stand-in ids of the people who joined it. */
  joined?: string[];
  /** Anyone may join it (so anyone may see it). */
  joinable?: boolean;
}

/** A card the stand-in keeps, as Kula keeps it. */
export interface StandInCard {
  id: string;
  version: number;
  title: string;
  summary: string;
  status_line: string;
  tone: "neutral" | "attention" | "done";
  photo_file_id: string | null;
  buttons: { id: string; label: string; style?: string; opens?: string }[];
  channel_id: string | null;
  urgent: boolean;
  reminders: Record<string, unknown> | null;
  client_ref?: string;
  withdrawn: { at: string; line: string } | null;
  created_at: string;
  updated_at: string;
  /** Updates made (200 at most). */
  updates: number;
  posted_by: string;
  /** Who it reached, by stand-in id. */
  reach: Map<string, { thread: string; delivered?: boolean; read?: boolean; pressed?: string; pressed_at?: string; nudged_at?: number }>;
}

/** Something a person did with a card. */
export interface StandInCardEvent {
  id: number;
  card_id: string;
  /** Stand-in id (the wire carries their id in the app). */
  person: string;
  kind: "delivered" | "read" | "opened" | "pressed" | "reminded" | "escalated";
  button?: string;
  at: string;
  device?: string;
}

/** An email the stand-in "sent" (`kula_mail_send`). */
export interface StandInMail {
  message_id: string;
  to: string[];
  subject: string;
  words: string;
  files: string[];
  person: string;
  at: number;
}

export interface StandInOptions {
  manifest: Manifest;
  people: StandInPerson[];
  /** The owner's role map (default: the manifest's own proposal). */
  roles?: Record<string, string[]>;
  base?: string;
  /** The studio kula_me gives. Its id (`kw_…`, default: worked out from the app and the name) and region (default "au"): give two studios different ids to test an app that keeps each studio apart. */
  studio?: { name: string; time_zone: string; id?: string; region?: string };
  /** The studio's Inbox channels (default: Everyone, and one for each location). */
  channels?: StandInChannel[];
  locations?: { code: string; name: string }[];
  /** The studio's clubs, with the position Kula found for each (none: not found yet). */
  clubs?: { id: string; name: string; street: string; suburb?: string; postcode?: string; lat?: number; lng?: number }[];
  /**
   * What Kula finds on the web for a make and model (`kula_product`), by
   * "make|model" in small letters. `pending` is how many asks are told Kula is
   * still searching first. One that is not here is not found.
   */
  products?: Record<string, KulaProduct & { pending?: number }>;
  /**
   * What Kula Intelligence answers for each KI tool the app names
   * (`kula_tools`): the tool's arguments and the person in, its answer out.
   * Throw a KIRefusal to answer as KI refuses. A tool named in the manifest
   * with no answer here is refused "unavailable".
   */
  ki?: Record<string, (args: Record<string, unknown>, person: StandInPerson) => unknown>;
  /**
   * Kula's AI (`kula_complete`): the prompt and the person in, the answer out
   * (default: "Kula's answer to: <prompt>"). Throw a KIRefusal to answer as
   * Kula refuses (`app_month_used`, `studio_month_used`, `declined`).
   */
  complete?: (prompt: string, person: StandInPerson) => string;
  /**
   * What each of the app's saved queries answers (`queries` in the manifest;
   * `kula_query`), by id: the values sent and the person in, its rows out
   * (or its rows and the level it ran at; default analytics). Throw a
   * KIRefusal to answer as Kula refuses. A query with no answer here is
   * refused "unavailable".
   */
  queries?: Record<string, (params: Record<string, unknown>, person: StandInPerson) => Record<string, unknown>[] | { rows: Record<string, unknown>[]; level?: "analytics" | "operations" | "admin" }>;
  /**
   * The studio's Xero companies, by tenant id (`xero.contacts`, `xero.bills`):
   * what each sign-in lacks for bills (none: ready), and its contacts.
   * `billsOn: false` is Kula's switch for the business off.
   */
  xero?: {
    billsOn?: boolean;
    sites: Record<string, {
      lacking?: string[];
      /** last_billed stands in for the contact's latest bill on any teaching account (`contactsPaid`). */
      contacts?: { contact_id?: string; name: string; abn?: string; email?: string; last_billed?: string }[];
      /** Its Xero Payroll employees (`xero.employees`). */
      employees?: { employee_id: string; first_name: string; last_name: string; email?: string; status?: string }[];
      /** Each contact's bills (`xero.billsOf`), by contact id, newest first. */
      bills?: Record<string, XeroContactBill[]>;
      /** Each employee's super by pay run (`xero.superOf`), by employee id, newest first. */
      super?: Record<string, XeroSuperLine[]>;
      /** The company's payroll sign-in was not given pay runs: `superOf` is refused. */
      noPayRuns?: boolean;
    }>;
  };
  /** Seconds an access token lives (default 3600). */
  accessTTL?: number;
}

interface StoredRecord {
  collection: string;
  id: string;
  version: number;
  data: Record<string, unknown>;
  created_at: string;
  created_by: string;
  updated_at: string;
  updated_by: string;
  seq?: number;
  chain?: string;
}

interface StoredFile {
  id: string;
  name: string;
  content_type: string;
  size: number;
  sha256: string;
  taken_at?: string;
  place?: { lat: number; lng: number };
  created_at: string;
  created_by: string;
  bytes: Uint8Array;
}

interface StoredHandoff {
  id: string;
  action: string;
  title: string;
  said?: string;
  fields: Record<string, string | number | boolean | null>;
  understanding?: Record<string, unknown>;
  site_id?: string;
  file_ids: string[];
  source: string;
  created_at: string;
  expires_at: string;
  opened_at?: string;
  made_by: string;
}

/** A hand-over to make in the stand-in, as Kula would from a capture, Talk or a skill. */
export interface StandInHandoff {
  /** Who it is for (only they can read it). */
  person: string;
  action: string;
  said?: string;
  fields?: Record<string, string | number | boolean | null>;
  understanding?: Record<string, unknown>;
  siteId?: string;
  source?: string;
  photos?: { name: string; contentType: string; bytes: Uint8Array }[];
}

type Result = { content: { type: "text"; text: string }[]; structuredContent?: Record<string, unknown>; isError?: boolean };

const ok = (v: Record<string, unknown>): Result => ({ content: [{ type: "text", text: JSON.stringify(v) }], structuredContent: v });
const refuse = (code: string, message: string): Result => ({
  isError: true,
  content: [{ type: "text", text: message }],
  structuredContent: { code, message },
});

const FILE_TYPES = new Set(["image/jpeg", "image/png", "image/heic", "image/webp", "image/gif", "application/pdf", "text/plain", "text/csv", "application/xml"]);

async function sha256(bytes: Uint8Array): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return [...d].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function s256(verifier: string): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)));
  let s = "";
  for (const b of d) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function scalar(v: unknown): v is string | number | boolean {
  return typeof v === "string" || typeof v === "number" || typeof v === "boolean";
}

/** What KI (or Kula's AI, in `complete`) refuses with, in a stand-in's answer; `code` is the refusal's code. */
export class KIRefusal extends Error {
  constructor(
    message: string,
    readonly code = "unavailable",
  ) {
    super(message);
  }
}

/** A batch the stand-in asked a person to approve, as Kula keeps it. */
export interface StandInApproval {
  id: string;
  person: string;
  title: string;
  lines: { ref: string; words: string; cents: number; contact?: string }[];
  total_cents: number;
  status: "pending" | "approved" | "declined" | "expired";
  used: string[];
  created_at: number;
  expires_at: number;
  decided_at?: number;
}

/** A bill the stand-in put in a Xero company. */
export interface StandInBill {
  site: string;
  bill_id: string;
  number: string;
  contact_id: string;
  date: string;
  due_date: string;
  lines: { description: string; cents: number; account_code: string }[];
  total_cents: number;
  files: { name: string; content_type: string; size: number }[];
}

const APPROVAL_TTL = 5 * 60 * 1000;
const APPROVAL_FRESH = 5 * 60 * 1000;

export class StandInKula {
  readonly base: string;
  readonly issuer: string;
  readonly connection: string;
  readonly manifest: Manifest;
  roles: Record<string, string[]>;
  installed = true;
  people: Map<string, StandInPerson>;
  readonly records = new Map<string, StoredRecord>(); // collection|id
  readonly files = new Map<string, StoredFile>();
  readonly audit: { action: string; subject: string; person: string }[] = [];
  readonly jobs: Record<string, unknown>[] = [];
  /** Who signs in at the next /oauth/authorize (as if they allowed it on their phone). */
  signingIn?: string;
  /** The next sign-in can only look. */
  signingLookOnly = false;
  /** The studio's Inbox channels. */
  channels: StandInChannel[];
  /** Cards the app posted, by id. */
  readonly cards = new Map<string, StandInCard>();
  /** What people did with the cards, oldest first. */
  readonly cardEvents: StandInCardEvent[] = [];
  /** Reminders sent from a tap (`kula_card_remind`), in order. */
  readonly reminded: { card_id: string; person: string; words: string; at: number }[] = [];
  /** Emails sent, in order. */
  readonly mails: StandInMail[] = [];
  /** Milliseconds added to the clock the cards and emails go by (`advance`). */
  private offset = 0;
  /** The `login_hint` each /oauth/authorize was sent, oldest first; null when it carried none. */
  readonly loginHints: (string | null)[] = [];

  /** Hand-overs Kula made, by id (`handOver` makes one, as Kula would). */
  readonly handoffs = new Map<string, StoredHandoff>();
  /** How often each make and model was asked about, once its search began. */
  private readonly productSearched = new Map<string, number>();
  /** What was asked of `kula_product`, in order, with who asked. */
  readonly productAsks: { make: string; model: string; name: string; person: string }[] = [];
  /** What was asked of Kula's AI, in order, with who asked. */
  readonly completeAsks: { prompt: string; person: string }[] = [];
  /** Each KI tool called, in order, with its arguments and who called it. */
  readonly kiCalls: { tool: string; args: Record<string, unknown>; person: string }[] = [];
  /** Every saved query the app ran: its id, the values sent and who ran it. */
  readonly queryCalls: { id: string; params: Record<string, unknown>; person: string }[] = [];
  /** Where the owner said a club is, by club id. */
  /** Clubs the owner listed as locations (kula_club_site), by club id. */
  readonly listedClubs = new Set<string>();
  readonly clubPlaces = new Map<string, { lat: number; lng: number; how: "checked" | "set" }>();
  /** Batches asked for approval, by id (`approve` and `decline` answer one, as the person's phone would). */
  readonly approvals = new Map<string, StandInApproval>();
  /** Bills put in Xero, in order. */
  readonly bills: StandInBill[] = [];
  /** Contacts Kula made in Xero, by company. */
  readonly madeContacts: { site: string; contact_id: string; name: string; abn?: string; email?: string }[] = [];

  private readonly codes = new Map<string, { person: string; lookOnly: boolean; challenge: string; redirect: string }>();
  private readonly access = new Map<string, { person: string; lookOnly: boolean; expiresAt: number }>();
  private readonly refresh = new Map<string, { person: string; lookOnly: boolean; used: boolean }>();
  private readonly refs = new Map<string, { kind: "record" | "file"; key: string }>();
  private readonly opts: StandInOptions;
  private seq = 0;

  constructor(opts: StandInOptions) {
    this.opts = opts;
    this.manifest = defineManifest(opts.manifest);
    this.base = (opts.base ?? "https://kula.test").replace(/\/+$/, "");
    this.issuer = this.base;
    this.connection = this.base + "/apps/mcp";
    this.roles = opts.roles ?? Object.fromEntries(this.manifest.permissions.map((p) => [p.name, [...p.roles]]));
    this.people = new Map(opts.people.map((p) => [p.id, p]));
    this.channels = opts.channels ?? [
      { id: "th_everyone", title: "Everyone", audience: { sites: [], roles: [], labels: [] }, posting: "managers" },
      ...(opts.locations ?? []).map((l) => ({ id: "th_site_" + l.code, title: l.name, audience: { sites: [l.code], roles: [], labels: [] }, posting: "everyone" as const })),
    ];
  }

  /** The next sign-in is this person's; `lookOnly`: a sign-in of theirs that can only look. */
  signInAs(personId: string, o: { lookOnly?: boolean } = {}): this {
    this.signingIn = personId;
    this.signingLookOnly = !!o.lookOnly;
    return this;
  }

  /**
   * A connection to the stand-in as this person, signed in without a browser:
   * for testing what an app does with Kula's tools. Its token refreshes as a
   * sign-in's does, and is refused once the person may no longer use the app.
   */
  connectAs(personId: string, o: { lookOnly?: boolean } = {}): KulaConnection {
    if (!this.people.has(personId)) throw new Error(`no person "${personId}" in the stand-in`);
    let access: string | null = null;
    let refresh = "";
    const take = (r: { access_token: string; refresh_token: string }) => {
      access = r.access_token;
      refresh = r.refresh_token;
      return access;
    };
    return new KulaConnection({
      url: this.connection,
      fetch: this.fetch,
      token: async () => access ?? (this.allowed(this.people.get(personId)) ? take(await this.issue(personId, !!o.lookOnly).json()) : null),
      refreshed: async () => {
        const r = this.refresh.get(refresh);
        if (!r || r.used || !this.allowed(this.people.get(personId))) return null;
        r.used = true;
        return take(await this.issue(personId, r.lookOnly).json());
      },
    });
  }

  /** Moves the clock the cards and emails go by on (update spacing, the day's caps, reminders a day apart). */
  advance(ms: number): void {
    this.offset += ms;
  }

  private clock(): number {
    return Date.now() + this.offset;
  }

  private card(id: string): StandInCard {
    const c = this.cards.get(id);
    if (!c) throw new Error(`no card "${id}"`);
    return c;
  }

  private reachOf(cardId: string, personId: string) {
    const r = this.card(cardId).reach.get(personId);
    if (!r) throw new Error(`card ${cardId} did not reach ${personId}`);
    return r;
  }

  private cardEvent(cardId: string, person: string, kind: StandInCardEvent["kind"], more: { button?: string; device?: string } = {}): void {
    this.cardEvents.push({ id: this.cardEvents.length + 1, card_id: cardId, person, kind, at: new Date(this.clock()).toISOString(), ...more });
  }

  /** The person's phone fetched the card (once: delivered). */
  deliver(cardId: string, personId: string, device = "phone"): void {
    const r = this.reachOf(cardId, personId);
    if (r.delivered) return;
    r.delivered = true;
    this.cardEvent(cardId, personId, "delivered", { device });
  }

  /** The person read the thread the card is in (once: read). */
  read(cardId: string, personId: string, device = "phone"): void {
    this.deliver(cardId, personId, device);
    const r = this.reachOf(cardId, personId);
    if (r.read) return;
    r.read = true;
    this.cardEvent(cardId, personId, "read", { device });
  }

  /** The person tapped a button that opens the app. */
  open(cardId: string, personId: string, device = "phone"): void {
    this.reachOf(cardId, personId);
    this.cardEvent(cardId, personId, "opened", { device });
  }

  /** The person pressed a button: once (the same again changes nothing; another replaces it). */
  press(cardId: string, personId: string, button: string, device = "phone"): void {
    const c = this.card(cardId);
    const r = this.reachOf(cardId, personId);
    if (c.withdrawn) throw new Error(`card ${cardId} was withdrawn`);
    const b = c.buttons.find((x) => x.id === button);
    if (!b) throw new Error(`card ${cardId} has no button "${button}"`);
    if (b.opens) return this.open(cardId, personId, device);
    if (r.pressed === button) return;
    r.pressed = button;
    r.pressed_at = new Date(this.clock()).toISOString();
    this.cardEvent(cardId, personId, "pressed", { button, device });
  }

  /**
   * Makes a hand-over for one of the app's actions, as Kula does: the photos
   * become the app's files. Returns its id, the one Kula opens the website
   * with (`/?kula_handoff=<id>`).
   */
  async handOver(h: StandInHandoff): Promise<string> {
    const action = this.manifest.actions?.find((a) => a.id === h.action);
    if (!action) throw new Error(`the manifest has no action "${h.action}"`);
    const files: string[] = [];
    for (const p of h.photos ?? []) {
      const f: StoredFile = {
        id: "f_" + randomToken(10).toLowerCase(),
        name: p.name,
        content_type: p.contentType,
        size: p.bytes.length,
        sha256: await sha256(p.bytes),
        created_at: this.now(),
        created_by: h.person,
        bytes: p.bytes,
      };
      this.files.set(f.id, f);
      files.push(f.id);
    }
    const id = "ho_" + randomToken(12).toLowerCase();
    const created = this.now();
    this.handoffs.set(id, {
      id,
      action: action.id,
      title: `${action.title} in ${this.manifest.name}`,
      ...(h.said ? { said: h.said } : {}),
      fields: h.fields ?? {},
      ...(h.understanding ? { understanding: h.understanding } : {}),
      ...(h.siteId ? { site_id: h.siteId } : {}),
      file_ids: files,
      source: h.source ?? "capture",
      created_at: created,
      expires_at: new Date(Date.parse(created) + 24 * 3600 * 1000).toISOString(),
      made_by: h.person,
    });
    return id;
  }

  /** The person approves a batch with Face ID on their phone (the newest pending one when no id is given). */
  approve(id?: string, at = Date.now()): StandInApproval {
    return this.decide(id, "approved", at);
  }

  /** The person says Not now on their phone. */
  decline(id?: string): StandInApproval {
    return this.decide(id, "declined", Date.now());
  }

  private decide(id: string | undefined, status: "approved" | "declined", at: number): StandInApproval {
    const a = id ? this.approvals.get(id) : [...this.approvals.values()].reverse().find((x) => x.status === "pending");
    if (!a) throw new Error(id ? `no approval "${id}"` : "no approval is waiting");
    if (a.status !== "pending") throw new Error(`approval ${a.id} is already ${a.status}`);
    a.status = status;
    a.decided_at = at;
    this.audit.push({ action: status === "approved" ? "ops.app_approval_approved" : "ops.app_approval_declined", subject: a.id, person: a.person });
    return a;
  }

  /** Every access token lapses now (refresh tokens still work). */
  expireAccess(): void {
    for (const t of this.access.values()) t.expiresAt = 0;
  }

  /** How many refresh tokens Kula has handed out (each refresh makes one). */
  get refreshes(): number {
    return this.refresh.size;
  }

  readonly fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const request = input instanceof Request && !init ? input : new Request(input, init);
    const url = new URL(request.url);
    if (url.origin !== new URL(this.base).origin) return new Response("not the stand-in Kula", { status: 502 });
    switch (url.pathname) {
      case "/.well-known/oauth-authorization-server":
        return Response.json({
          issuer: this.issuer,
          authorization_endpoint: this.base + "/oauth/authorize",
          token_endpoint: this.base + "/oauth/token",
          code_challenge_methods_supported: ["S256"],
        });
      case "/oauth/authorize":
        return this.authorize(url);
      case "/oauth/token":
        return this.token(request);
      case "/apps/mcp":
        return this.mcp(request);
    }
    return new Response("not found", { status: 404 });
  };

  private allowed(person: StandInPerson | undefined): person is StandInPerson {
    return !!person && this.installed && held(this.manifest, this.roles, person.role).length > 0;
  }

  private authorize(url: URL): Response {
    const q = url.searchParams;
    this.loginHints.push(q.get("login_hint"));
    const redirect = q.get("redirect_uri") ?? "";
    if (q.get("client_id") !== this.manifest.client_id || !redirect.startsWith(this.manifest.website + "/")) {
      return new Response("invalid client or redirect", { status: 400 });
    }
    const back = new URL(redirect);
    if (q.get("state")) back.searchParams.set("state", q.get("state") as string);
    const person = this.signingIn ? this.people.get(this.signingIn) : undefined;
    if (q.get("response_type") !== "code" || q.get("code_challenge_method") !== "S256" || !q.get("code_challenge")) {
      back.searchParams.set("error", "invalid_request");
      return Response.redirect(back.toString(), 302);
    }
    if (!this.allowed(person)) {
      back.searchParams.set("error", "access_denied");
      return Response.redirect(back.toString(), 302);
    }
    const code = randomToken(24);
    this.codes.set(code, { person: person.id, lookOnly: this.signingLookOnly, challenge: q.get("code_challenge") as string, redirect });
    back.searchParams.set("code", code);
    return Response.redirect(back.toString(), 302);
  }

  private issue(person: string, lookOnly: boolean): Response {
    const access = randomToken(24);
    const refresh = randomToken(24);
    const ttl = this.opts.accessTTL ?? 3600;
    this.access.set(access, { person, lookOnly, expiresAt: Date.now() + ttl * 1000 });
    this.refresh.set(refresh, { person, lookOnly, used: false });
    return Response.json({ access_token: access, token_type: "Bearer", expires_in: ttl, refresh_token: refresh, scope: "app" });
  }

  private async token(request: Request): Promise<Response> {
    const form = new URLSearchParams([...(await request.formData()).entries()].map(([k, v]) => [k, String(v)]));
    const deny = (status: number, error: string, desc: string) => Response.json({ error, error_description: desc }, { status });
    if (form.get("client_id") !== this.manifest.client_id) return deny(401, "invalid_client", "unknown client");
    if (form.get("grant_type") === "authorization_code") {
      const c = this.codes.get(form.get("code") ?? "");
      this.codes.delete(form.get("code") ?? "");
      if (!c || c.redirect !== form.get("redirect_uri") || (await s256(form.get("code_verifier") ?? "")) !== c.challenge) {
        return deny(400, "invalid_grant", "code is invalid, expired, or already used");
      }
      return this.issue(c.person, c.lookOnly);
    }
    if (form.get("grant_type") === "refresh_token") {
      const r = this.refresh.get(form.get("refresh_token") ?? "");
      if (!r || r.used) return deny(400, "invalid_grant", "refresh_token is invalid, expired, or already used");
      r.used = true;
      if (!this.allowed(this.people.get(r.person))) return deny(403, "access_denied", "you can no longer use this app");
      return this.issue(r.person, r.lookOnly);
    }
    return deny(400, "unsupported_grant_type", "grant_type must be authorization_code or refresh_token");
  }

  private async mcp(request: Request): Promise<Response> {
    const bearer = (request.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
    const t = this.access.get(bearer);
    if (!t || t.expiresAt <= Date.now()) {
      return Response.json(
        { error: "invalid_token", message: "That token is no good." },
        { status: 401, headers: { "www-authenticate": `Bearer resource_metadata="${this.base}/.well-known/oauth-protected-resource/apps/mcp"` } },
      );
    }
    const person = this.people.get(t.person);
    if (!this.allowed(person)) return Response.json({ error: "not_allowed", message: "This person cannot use this app now." }, { status: 403 });
    const server = await this.server(person, t.lookOnly);
    const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    await server.connect(transport);
    return transport.handleRequest(request);
  }

  /** The studio's people as the app sees them: by their id in it, billing left out (Kula's directory). */
  private async directory(): Promise<{ person: StandInPerson; pid: string }[]> {
    const out: { person: StandInPerson; pid: string }[] = [];
    for (const p of this.people.values()) if (p.role !== "billing") out.push({ person: p, pid: await standInPersonId(this.manifest.app_id, p.id) });
    return out;
  }

  /** Whether an audience takes a person in, as Kula's does: a site, a role and a label all must (an empty one takes in everyone); "owner" takes in admins. */
  private covers(a: { sites?: string[]; roles?: string[]; labels?: string[] }, p: StandInPerson): boolean {
    if (p.role === "billing") return false;
    const roles = a.roles ?? [], sites = a.sites ?? [], labels = a.labels ?? [];
    if (roles.length && !roles.includes(p.role) && !(p.role === "admin" && roles.includes("owner"))) return false;
    if (sites.length && p.locations?.length && !p.locations.some((s) => sites.includes(s))) return false;
    if (labels.length && !(p.labels ?? []).some((l) => labels.includes(l))) return false;
    return true;
  }

  private channelMembers(ch: StandInChannel): StandInPerson[] {
    return [...this.people.values()].filter((p) => p.role !== "billing" && ((ch.audience && this.covers(ch.audience, p)) || (ch.joined ?? []).includes(p.id)));
  }

  /** FL-0's functions on the app connection: people.directory, inbox.cards, inbox.card_events, inbox.remind, mail.send. */
  private async inboxTools(server: McpServer, person: StandInPerson, perms: Set<string>, readOnly: boolean): Promise<void> {
    const m = this.manifest;
    const fns = new Set<string>(m.functions ?? []);
    const ownerLevel = person.role === "owner" || person.role === "admin";
    const holds = (fn: "inbox.cards" | "inbox.remind") => {
      const p = m.function_permissions?.[fn];
      return !p || perms.has(p);
    };
    const readOnlyNo = () => refuse("read_only", "This sign-in can only look.");
    const runes = (v: string) => [...v].length;
    const pidOf = (id: string) => standInPersonId(m.app_id, id);

    if (fns.has("people.directory") && perms.size > 0) {
      server.registerTool(
        "kula_people",
        { description: "The studio's people.", inputSchema: { site: z.string().optional(), role: z.string().optional(), label: z.string().optional(), q: z.string().optional(), after: z.string().optional(), limit: z.number().int().optional() } },
        async (a) => {
          const q = (a.q ?? "").trim().toLowerCase();
          const limit = Math.min(a.limit && a.limit > 0 ? a.limit : 50, 200);
          let rows = (await this.directory())
            .filter(({ person: p }) => {
              if (a.role && p.role !== a.role) return false;
              if (a.site && p.locations?.length && !p.locations.includes(a.site)) return false;
              if (a.label && !(p.labels ?? []).includes(a.label)) return false;
              const n = p.name.toLowerCase();
              return !q || n.startsWith(q) || n.includes(" " + q);
            })
            .map(({ person: p, pid }) => ({ id: pid, name: p.name, role: p.role, sites: p.locations ?? [], labels: [...new Set(p.labels ?? [])] }))
            .sort((x, y) => (x.name === y.name ? (x.id < y.id ? -1 : 1) : x.name < y.name ? -1 : 1));
          if (a.after) {
            const i = rows.findIndex((r) => r.id === a.after);
            rows = rows.slice(i + 1);
          }
          let next = "";
          if (rows.length > limit) {
            rows = rows.slice(0, limit);
            next = rows[limit - 1].id;
          }
          return ok({ people: rows, next });
        },
      );
      server.registerTool("kula_channels", { description: "The studio's channels." }, async () => {
        const channels = this.channels
          .filter((ch) => ownerLevel || (ch.audience && this.covers(ch.audience, person)) || (ch.joined ?? []).includes(person.id) || ch.joinable)
          .map((ch) => ({
            id: ch.id,
            title: ch.title,
            audience: ch.audience ? { sites: ch.audience.sites ?? [], roles: ch.audience.roles ?? [], labels: ch.audience.labels ?? [] } : null,
            posting: ch.posting ?? "everyone",
            members: this.channelMembers(ch).length,
          }));
        return ok({ channels });
      });
    }

    const cardOut = (c: StandInCard) => ({
      id: c.id,
      version: c.version,
      app: { id: m.app_id, name: m.name },
      title: c.title,
      summary: c.summary,
      status_line: c.status_line,
      tone: c.tone,
      photo_file_id: c.photo_file_id,
      buttons: c.buttons,
      channel_id: c.channel_id,
      urgent: c.urgent,
      reminders: c.reminders,
      withdrawn: c.withdrawn ? { at: c.withdrawn.at, line: c.withdrawn.line || `Withdrawn by ${m.name}` } : null,
      created_at: c.created_at,
      updated_at: c.updated_at,
    });
    const recordObj = z.record(z.string(), z.unknown());
    // A card's words held to Kula's limits.
    const words = (raw: Record<string, unknown>): Pick<StandInCard, "title" | "summary" | "status_line" | "tone" | "photo_file_id" | "buttons"> | Result => {
      const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
      const w = { title: str(raw.title), summary: str(raw.summary), status_line: str(raw.status_line), tone: (str(raw.tone) || "neutral") as StandInCard["tone"], photo_file_id: str(raw.photo) || null, buttons: [] as StandInCard["buttons"] };
      const buttons = Array.isArray(raw.buttons) ? (raw.buttons as Record<string, unknown>[]) : [];
      if (!w.title) return refuse("invalid", "A card needs a title.");
      if (runes(w.title) > 80) return refuse("invalid", "A card's title is at most 80 characters.");
      if (runes(w.summary) > 600) return refuse("invalid", "A card's summary is at most 600 characters.");
      if (runes(w.status_line) > 80) return refuse("invalid", "A card's status line is at most 80 characters.");
      if (buttons.length > 3) return refuse("invalid", "A card has at most 3 buttons.");
      if (!["neutral", "attention", "done"].includes(w.tone)) return refuse("invalid", "A card's tone is neutral, attention or done.");
      for (const b of buttons) {
        const id = str(b?.id), label = str(b?.label), style = str(b?.style), opens = str(b?.opens);
        if (!id || id.length > 40 || w.buttons.some((x) => x.id === id)) return refuse("invalid", "Each button needs its own id.");
        if (!label || runes(label) > 24) return refuse("invalid", "A button's label is 1 to 24 characters.");
        if (style && style !== "primary" && style !== "secondary") return refuse("invalid", "A button's style is primary or secondary.");
        if (opens && opens !== "app") return refuse("invalid", "A button opens the app (opens: app) or is a press.");
        w.buttons.push({ id, label, ...(style ? { style } : {}), ...(opens ? { opens } : {}) });
      }
      if (w.photo_file_id && !this.files.get(w.photo_file_id)?.content_type.startsWith("image/")) return refuse("invalid", "A card's photo is one of this app's own photos (its file id).");
      return w;
    };
    const mine = (id: unknown) => this.cards.get(typeof id === "string" ? id.trim() : "");
    const notHere = () => refuse("not_found", "That card isn't here.");

    if (fns.has("inbox.cards") && holds("inbox.cards")) {
      server.registerTool(
        "kula_card_post",
        { description: "Post a card in the Inbox.", inputSchema: { to: recordObj, card: recordObj, urgent: z.boolean().optional(), reminders: recordObj.optional(), client_ref: z.string().optional() } },
        async (a) => {
          if (readOnly) return readOnlyNo();
          const w = words(a.card);
          if ("content" in w) return w;
          let reminders: Record<string, unknown> | null = null;
          if (a.reminders) {
            const r = a.reminders;
            const until = typeof r.until_pressed === "string" ? r.until_pressed.trim() : "";
            const first = Number(r.first_after_hours ?? 0), every = Number(r.every_hours ?? 0), most = Number(r.max ?? 0);
            const tell = typeof r.then_tell === "string" ? r.then_tell.trim() : "";
            if (until && !w.buttons.some((b) => b.id === until && !b.opens)) return refuse("invalid", "until_pressed names one of the card's press buttons.");
            if (first < 4) return refuse("invalid", "The first reminder is at least 4 hours after the card.");
            if (most < 1 || most > 5) return refuse("invalid", "A card sends 1 to 5 reminders.");
            if (most > 1 && every < 4) return refuse("invalid", "Reminders are at least 4 hours apart.");
            if (tell && tell !== "managers") return refuse("invalid", 'then_tell is "managers" or nothing.');
            if (r.stop_at !== undefined && !(Date.parse(String(r.stop_at)) > this.clock())) return refuse("invalid", "stop_at is in the future.");
            reminders = { ...r, until_pressed: until, first_after_hours: first, every_hours: most === 1 ? Math.max(every, 4) : every, max: most, then_tell: tell };
          }
          if (a.urgent) {
            if (!ownerLevel) return refuse("not_permitted", "Only an owner or an admin can post an urgent card.");
            const urgentToday = [...this.cards.values()].filter((c) => c.urgent && this.clock() - Date.parse(c.created_at) < 864e5).length;
            if (urgentToday >= 3) return refuse("not_permitted", "This app has posted 3 urgent cards today, the most it may.");
          }
          const to = a.to as { channel?: string; audience?: { sites?: string[]; roles?: string[]; labels?: string[]; people?: string[] } };
          const channel = typeof to.channel === "string" ? to.channel.trim() : "";
          let reached: StandInPerson[];
          if (channel && !to.audience) {
            const ch = this.channels.find((c) => c.id === channel);
            if (!ch) return refuse("not_found", "That channel isn't here.");
            reached = this.channelMembers(ch);
          } else if (to.audience && !to.channel) {
            const au = to.audience;
            const dir = await this.directory();
            const picked = new Set<string>();
            for (const pid of au.people ?? []) {
              const d = dir.find((x) => x.pid === String(pid).trim());
              if (!d) return refuse("invalid", "One of the people is not someone at the studio (use the ids kula_people gives).");
              picked.add(d.person.id);
            }
            if ((au.sites?.length ?? 0) + (au.roles?.length ?? 0) + (au.labels?.length ?? 0) > 0) for (const d of dir) if (this.covers(au, d.person)) picked.add(d.person.id);
            reached = [...picked].sort().map((id) => this.people.get(id)!);
          } else {
            return refuse("invalid", "to is {channel} or {audience}, one of them.");
          }
          const ref = a.client_ref?.trim();
          const again = ref ? [...this.cards.values()].find((c) => c.client_ref === ref) : undefined;
          if (again) {
            const thread = again.channel_id ?? (again.reach.size === 1 ? [...again.reach.values()][0].thread : "");
            return ok({ card_id: again.id, thread_id: thread, reached: again.reach.size, replayed: true });
          }
          if ([...this.cards.values()].filter((c) => this.clock() - Date.parse(c.created_at) < 864e5).length >= 50) return refuse("cap_reached", "An app posts at most 50 cards a day.");
          if (!channel) {
            if (!reached.length) return refuse("invalid", "That card would reach nobody.");
            if (reached.length > 2000) return refuse("invalid", "A card reaches at most 2000 people.");
          }
          const at = this.now();
          const card: StandInCard = {
            id: "card_" + randomToken(12).toLowerCase(),
            version: 1,
            ...w,
            channel_id: channel || null,
            urgent: !!a.urgent,
            reminders,
            ...(ref ? { client_ref: ref } : {}),
            withdrawn: null,
            created_at: at,
            updated_at: at,
            updates: 0,
            posted_by: person.id,
            reach: new Map(reached.map((p) => [p.id, { thread: channel || `th_app_${m.app_id}_${p.id}` }])),
          };
          this.cards.set(card.id, card);
          this.audit.push({ action: "ops.app_card_post", subject: `${m.app_id}/${card.id}`, person: person.id });
          const thread = card.channel_id ?? (card.reach.size === 1 ? [...card.reach.values()][0].thread : "");
          return ok({ card_id: card.id, thread_id: thread, reached: card.reach.size, replayed: false });
        },
      );
      server.registerTool(
        "kula_card_update",
        { description: "Change a card.", inputSchema: { card_id: z.string(), card: recordObj, if_version: z.number().int().optional() } },
        async (a) => {
          if (readOnly) return readOnlyNo();
          const w = words(a.card);
          if ("content" in w) return w;
          const c = mine(a.card_id);
          if (!c) return notHere();
          if (c.withdrawn) return refuse("withdrawn", "That card was withdrawn; post a new one.");
          if (a.if_version !== undefined && a.if_version !== c.version) return refuse("conflict", `That card has changed since it was read (it is at version ${c.version}).`);
          if (c.updates >= 200) return refuse("cap_reached", "A card takes at most 200 updates; post a new one.");
          if (c.updates > 0 && this.clock() - Date.parse(c.updated_at) < 60_000) return refuse("rate_limited", "A card takes at most one update a minute. Try again shortly.");
          Object.assign(c, w, { version: c.version + 1, updates: c.updates + 1, updated_at: this.now() });
          this.audit.push({ action: "ops.app_card_update", subject: `${m.app_id}/${c.id}`, person: person.id });
          return ok({ card: cardOut(c) });
        },
      );
      server.registerTool("kula_card_withdraw", { description: "Withdraw a card.", inputSchema: { card_id: z.string(), line: z.string().optional() } }, async (a) => {
        if (readOnly) return readOnlyNo();
        const line = (a.line ?? "").trim();
        if (runes(line) > 80) return refuse("invalid", "The line is at most 80 characters.");
        const c = mine(a.card_id);
        if (!c) return notHere();
        if (!c.withdrawn) {
          c.withdrawn = { at: this.now(), line };
          this.audit.push({ action: "ops.app_card_withdraw", subject: `${m.app_id}/${c.id}`, person: person.id });
        }
        return ok({ card: cardOut(c) });
      });
      server.registerTool("kula_card_get", { description: "A card and its counts.", inputSchema: { card_id: z.string() } }, async (a) => {
        const c = mine(a.card_id);
        if (!c) return notHere();
        const reach = [...c.reach.values()];
        const pressed: Record<string, number> = {};
        for (const r of reach) if (r.pressed) pressed[r.pressed] = (pressed[r.pressed] ?? 0) + 1;
        return ok({ card: cardOut(c), reached: reach.length, delivered: reach.filter((r) => r.delivered).length, read: reach.filter((r) => r.read).length, pressed });
      });
    }

    if (fns.has("inbox.card_events") && perms.size > 0) {
      server.registerTool(
        "kula_card_events",
        { description: "What happened to the app's cards.", inputSchema: { after: z.string().optional(), card_id: z.string().optional(), limit: z.number().int().optional() } },
        async (a) => {
          const after = Number.parseInt((a.after ?? "").trim(), 10) || 0;
          const limit = a.limit && a.limit > 0 && a.limit <= 200 ? a.limit : 200;
          const card = (a.card_id ?? "").trim();
          const kept = this.cardEvents.filter((e) => e.id > after && (!card || e.card_id === card) && this.clock() - Date.parse(e.at) < 400 * 864e5);
          const page = kept.slice(0, limit);
          const events = await Promise.all(
            page.map(async (e) => ({ id: String(e.id), card_id: e.card_id, person: await pidOf(e.person), kind: e.kind, ...(e.button ? { button: e.button } : {}), at: e.at, ...(e.device ? { device: e.device } : {}) })),
          );
          return ok({ events, next: kept.length > limit ? String(page[page.length - 1].id) : "" });
        },
      );
    }

    if (fns.has("inbox.remind") && holds("inbox.remind")) {
      server.registerTool(
        "kula_card_remind",
        { description: "Remind people now.", inputSchema: { card_id: z.string(), people: z.array(z.string()).optional(), words: z.string().optional() } },
        async (a) => {
          if (readOnly) return readOnlyNo();
          let said = (a.words ?? "").trim();
          if (runes(said) > 300) return refuse("invalid", "A reminder is at most 300 characters.");
          const c = mine(a.card_id);
          if (!c) return notHere();
          if (c.withdrawn) return refuse("withdrawn", "That card was withdrawn.");
          said ||= `Reminder: ${c.title}`;
          const want = new Set<string>();
          if (a.people?.length) {
            const dir = await this.directory();
            for (const pid of a.people) {
              const d = dir.find((x) => x.pid === pid.trim());
              if (d) want.add(d.person.id);
            }
          }
          const until = typeof c.reminders?.until_pressed === "string" ? c.reminders.until_pressed : "";
          let reminded = 0, skipped = 0;
          for (const [who, r] of c.reach) {
            if (want.size && !want.has(who)) continue;
            const done = until ? r.pressed === until : !!r.pressed;
            if (done || (r.nudged_at !== undefined && this.clock() - r.nudged_at < 864e5)) {
              skipped++;
              continue;
            }
            r.nudged_at = this.clock();
            this.reminded.push({ card_id: c.id, person: who, words: said, at: this.clock() });
            this.cardEvent(c.id, who, "reminded");
            reminded++;
          }
          if (reminded) this.audit.push({ action: "ops.app_card_remind", subject: `${m.app_id}/${c.id}`, person: person.id });
          return ok({ reminded, skipped });
        },
      );
    }

    if (fns.has("mail.send") && ownerLevel) {
      server.registerTool(
        "kula_mail_send",
        { description: "Send an email.", inputSchema: { to: z.array(z.string()), subject: z.string(), words: z.string(), files: z.array(z.string()).optional() } },
        async (a) => {
          if (readOnly) return readOnlyNo();
          const subject = a.subject.trim(), said = a.words.trim();
          const to = [...new Set(a.to.map((x) => x.trim()).filter(Boolean))];
          if (!to.length || to.length > 5) return refuse("invalid", "An email goes to 1 to 5 addresses.");
          if (!subject || runes(subject) > 200) return refuse("invalid", "A subject is 1 to 200 characters.");
          if (!said || runes(said) > 20000) return refuse("invalid", "An email needs words.");
          for (const x of to) if (!/^[^\s@<>(),;:"]+@[^\s@<>(),;:"]+$/.test(x)) return refuse("invalid", `"${x}" is not an email address.`);
          const files = [...new Set((a.files ?? []).map((x) => x.trim()).filter(Boolean))];
          let bytes = 0;
          for (const id of files) {
            const f = this.files.get(id);
            if (!f) return refuse("invalid", "One of the files is not this app's.");
            bytes += f.size;
          }
          if (bytes > 25 << 20) return refuse("invalid", "An email's files are 25 MB at most.");
          const tz = this.opts.studio?.time_zone ?? "Australia/Melbourne";
          const day = (ms: number) => new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(ms));
          if (this.mails.filter((x) => day(x.at) === day(this.clock())).length >= 20) return refuse("cap_reached", "This app has sent 20 emails today, the most it may.");
          const mail: StandInMail = { message_id: "em_" + randomToken(12).toLowerCase(), to, subject, words: said, files, person: person.id, at: this.clock() };
          this.mails.push(mail);
          this.audit.push({ action: "ops.app_mail_send", subject: `${m.app_id}/${mail.message_id}`, person: person.id });
          return ok({ sent: true, message_id: mail.message_id });
        },
      );
    }
  }

  private now(): string {
    return new Date(this.clock() + this.seq++).toISOString();
  }

  private async server(person: StandInPerson, lookOnly = false): Promise<McpServer> {
    const m = this.manifest;
    const perms = new Set(held(m, this.roles, person.role));
    const readOnly = lookOnly || !!person.readOnly;
    const server = new McpServer({ name: "kula-stand-in", version: "0" });
    const name = (id: string) => this.people.get(id)?.name ?? "Someone at the studio";
    const wire = (r: StoredRecord) => ({ ...r, created_by: name(r.created_by), updated_by: name(r.updated_by) });

    server.registerTool("kula_me", { description: "Who is signed in." }, async () =>
      ok({
        person: { id: await standInPersonId(m.app_id, person.id), name: person.name, role: person.role, read_only: readOnly },
        studio: {
          id: this.opts.studio?.id ?? (await standInId("kw_", m.app_id, this.opts.studio?.name ?? "Stand-in Studio")),
          name: this.opts.studio?.name ?? "Stand-in Studio",
          time_zone: this.opts.studio?.time_zone ?? "Australia/Melbourne",
          region: this.opts.studio?.region ?? "au",
        },
        app: { id: m.app_id, name: m.name },
        permissions: m.permissions.filter((p) => perms.has(p.name)).map((p) => p.name),
      }),
    );

    if (m.functions?.includes("kula.locations")) {
      server.registerTool("kula_locations", { description: "Locations this person works at." }, async () => {
        const listed = (this.opts.clubs ?? []).filter((c) => this.listedClubs.has(c.id)).map((c) => ({ code: c.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, ""), name: c.name }));
        const all = [...(this.opts.locations ?? []), ...listed.filter((l) => !(this.opts.locations ?? []).some((x) => x.code === l.code))];
        const mine = person.role === "owner" || person.role === "admin" || !person.locations?.length ? all : all.filter((l) => person.locations?.includes(l.code));
        return ok({ locations: mine });
      });
    }

    // Where each club is: a manager reads, the owner or an admin sets (Kula's own rule, whatever the app's permissions say).
    const ownerLevel = person.role === "owner" || person.role === "admin";
    const mayPlace = ownerLevel && !!m.functions?.includes("kula.club_place");
    const mayList = ownerLevel && !!m.functions?.includes("kula.club_site");
    const clubs = () => {
      const list = (this.opts.clubs ?? []).map((c) => {
        const kept = this.clubPlaces.get(c.id);
        const at = kept ?? (c.lat !== undefined && c.lng !== undefined ? { lat: c.lat, lng: c.lng, how: "found" } : undefined);
        const words = at?.how === "set" ? "Set by the owner" : at?.how === "checked" ? "Checked by the owner" : at ? "Found from its address: check it" : "No position yet";
        return { ...c, ...(at ?? {}), listed: this.listedClubs.has(c.id) || (this.opts.locations ?? []).some((l) => l.name === c.name), how_words: words, ...(at ? { map_url: `https://maps.apple.com/?ll=${at.lat},${at.lng}` } : {}) };
      });
      const checked = list.filter((c) => this.clubPlaces.has(c.id)).length;
      const line = list.length === 0 ? "The studio's booking system lists no club with a street address yet." : checked === list.length ? "Every club's position is checked." : `${checked} of ${list.length} clubs checked.`;
      return ok({ clubs: list, can_set: mayPlace && !readOnly, can_list: mayList && !readOnly, checked, line });
    };
    if (m.functions?.includes("kula.clubs") && (ownerLevel || person.role === "manager")) {
      server.registerTool("kula_clubs", { description: "Where each club is." }, async () => clubs());
    }
    if (mayPlace) {
      server.registerTool("kula_club_place", { description: "Set where a club is.", inputSchema: { club_id: z.string(), how: z.string(), position: z.string().optional() } }, async (a) => {
        if (readOnly) return refuse("read_only", "This sign-in can only look.");
        const club = (this.opts.clubs ?? []).find((c) => c.id === a.club_id);
        if (!club) return refuse("invalid", "That is not one of the studio's clubs.");
        const was = this.clubPlaces.get(club.id) ?? club;
        if (a.how === "checked") {
          if (was.lat === undefined || was.lng === undefined) return refuse("invalid", `${club.name} has no position to check yet: give it one.`);
          this.clubPlaces.set(club.id, { lat: was.lat, lng: was.lng, how: "checked" });
        } else if (a.how === "set") {
          const p = /(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)/.exec(a.position ?? "");
          if (!p) return refuse("invalid", "Give coordinates, or a map link that carries them.");
          this.clubPlaces.set(club.id, { lat: Number(p[1]), lng: Number(p[2]), how: "set" });
        } else {
          return refuse("invalid", "Say checked (the position is right) or set (a new position).");
        }
        this.audit.push({ action: "ops.club_position_kept", subject: club.id, person: person.id });
        return clubs();
      });
    }

    if (mayList) {
      server.registerTool("kula_club_site", { description: "List a club as a location.", inputSchema: { club_id: z.string().optional(), all: z.boolean().optional() } }, async (a) => {
        if (readOnly) return refuse("read_only", "This sign-in can only look.");
        const all = this.opts.clubs ?? [];
        const targets = a.all ? all : all.filter((c) => c.id === a.club_id);
        if (!a.all && !a.club_id) return refuse("invalid", "Say which club to list, or all of them.");
        if (targets.length === 0) return refuse("invalid", "That is not one of the studio's clubs.");
        for (const c of targets) {
          if (this.listedClubs.has(c.id) || (this.opts.locations ?? []).some((l) => l.name === c.name)) continue;
          this.listedClubs.add(c.id);
          this.audit.push({ action: "ops.site_listed", subject: c.id, person: person.id });
        }
        return clubs();
      });
    }

    // Kula's AI: an ask spends the studio's money, so a look-only sign-in cannot.
    if (m.functions?.includes("kula.complete")) {
      server.registerTool("kula_complete", { description: "Ask Kula's AI.", inputSchema: { prompt: z.string() } }, async (a) => {
        if (readOnly) return refuse("read_only", "This sign-in can only look.");
        const prompt = a.prompt.trim();
        if (!prompt || [...prompt].length > 18000) return refuse("invalid", "An ask of Kula's AI is 1 to 18000 characters.");
        this.completeAsks.push({ prompt, person: person.id });
        try {
          const text = this.opts.complete ? this.opts.complete(prompt, person) : `Kula's answer to: ${prompt}`;
          this.audit.push({ action: "ops.app_complete", subject: m.app_id, person: person.id });
          return ok({ text });
        } catch (e) {
          if (e instanceof KIRefusal) return refuse(e.code, e.message);
          throw e;
        }
      });
    }

    // What a make and model is: Kula searches once for a studio; a sign-in that can only look starts no search.
    if (m.functions?.includes("kula.product")) {
      server.registerTool("kula_product", { description: "What a make and model is.", inputSchema: { make: z.string(), model: z.string().optional(), name: z.string().optional() } }, async (a) => {
        const ask = { make: a.make.trim(), model: (a.model ?? "").trim(), name: (a.name ?? "").trim() };
        if (!ask.make || !(ask.model || ask.name)) return refuse("invalid", "Say who made it, and its model.");
        this.productAsks.push({ ...ask, person: person.id });
        const key = `${ask.make}|${ask.model || ask.name}`.toLowerCase();
        const asked = this.productSearched.get(key);
        if (asked === undefined && readOnly) return ok({ status: "unknown", words: "Kula has not looked this model up yet." });
        this.productSearched.set(key, (asked ?? 0) + 1);
        const found = this.opts.products?.[key];
        if (!found) return ok({ status: "none", words: "Kula searched the web and found nothing that is clearly this model." });
        const { pending = 0, ...product } = found;
        if ((asked ?? 0) < pending) return ok({ status: "pending", words: "Kula is searching the web for this model. It can take a minute." });
        return ok({ status: "found", words: `Kula found ${product.name || "pages about this model"}. Check it before you keep it.`, product });
      });
    }

    // A Xero company's bills: the owner and admins only, Kula's switch read on every call.
    const xeroOpts = this.opts.xero;
    const contactsFn = ownerLevel && !!m.functions?.includes("xero.contacts");
    const billsFn = ownerLevel && !!m.functions?.includes("xero.bills");
    const employeesFn = ownerLevel && !!m.functions?.includes("xero.employees");
    const xeroGate = (writes: boolean): Result | null => {
      if (writes && readOnly) return refuse("read_only", "This sign-in can only look.");
      if (xeroOpts?.billsOn === false) return refuse("bills_not_switched_on", "Bills to Xero are not switched on for this business. Kula switches them on.");
      return null;
    };
    const site = (id: string) => xeroOpts?.sites[id.trim()];
    const contactsOf = (id: string) => {
      const known: { contact_id: string; name: string; abn: string; email: string; status: string; last_billed?: string }[] = (site(id)?.contacts ?? []).map((c, i) => ({ contact_id: c.contact_id ?? `ct_${id}_${i}`, name: c.name, abn: c.abn ?? "", email: c.email ?? "", status: "ACTIVE", ...(c.last_billed ? { last_billed: c.last_billed } : {}) }));
      return [...known, ...this.madeContacts.filter((c) => c.site === id).map((c) => ({ contact_id: c.contact_id, name: c.name, abn: c.abn ?? "", email: c.email ?? "", status: "ACTIVE" }))];
    };
    const digits = (v?: string) => (v ?? "").replace(/\D/g, "");
    // looseName: one name's first and last words are both words of the other.
    const words = (v: string) => v.toLowerCase().split(/[\s,/&()]+/).map((w) => w.replace(/[^\p{L}]/gu, "")).filter(Boolean);
    const looseName = (a: string, b: string) => {
      const inn = (x: string[], y: string[]) => x.length >= 2 && y.includes(x[0]) && y.includes(x[x.length - 1]);
      const wa = words(a), wb = words(b);
      return inn(wa, wb) || inn(wb, wa);
    };
    const noSite = () => refuse("not_connected", "That Xero company is not connected to this business.");
    const mine = (id: string) => {
      const a = this.approvals.get((id ?? "").trim());
      if (a && a.status === "pending" && Date.now() >= a.expires_at) a.status = "expired";
      return a && a.person === person.id ? a : undefined;
    };
    const check = (id: string, ref: string): { a: StandInApproval; line: StandInApproval["lines"][number] } | Result => {
      const a = mine(id);
      if (!a) return refuse("approval_not_found", "That approval is not this person's for this app.");
      if (a.status !== "approved") return refuse("not_approved", "The batch has not been approved with Face ID on the phone yet.");
      if (Date.now() >= (a.decided_at ?? 0) + APPROVAL_FRESH) return refuse("approval_stale", "The approval was more than five minutes ago. Ask for it again.");
      const line = a.lines.find((l) => l.ref === ref.trim());
      if (!line) return refuse("not_in_batch", "The approved batch does not name this. Ask for an approval that does.");
      return { a, line };
    };

    if (contactsFn || billsFn) {
      server.registerTool("kula_xero_setup", { description: "Can this Xero company take bills.", inputSchema: { site_id: z.string() } }, async (a) => {
        const g = xeroGate(false);
        if (g) return g;
        const s = site(a.site_id);
        if (!s) return noSite();
        return ok(s.lacking?.length ? { ready: false, lacking: s.lacking, note: "Reconnect this company to Xero and allow bills." } : { ready: true });
      });
    }
    if (contactsFn) {
      server.registerTool(
        "kula_xero_contacts",
        { description: "Find people among the Xero contacts.", inputSchema: { site_id: z.string(), people: z.array(z.object({ key: z.string(), name: z.string(), abn: z.string().optional(), email: z.string().optional() })), accounts: z.array(z.string()).optional() } },
        async (a) => {
          const g = xeroGate(false);
          if (g) return g;
          if (!site(a.site_id)) return noSite();
          if ((a.accounts?.length ?? 0) > 10) return refuse("invalid", "Ask about at most 10 accounts.");
          const paid = !!a.accounts?.length;
          type C = { contact_id: string; name: string; abn: string; email: string; status: string; last_billed?: string };
          const all: C[] = contactsOf(a.site_id.trim()).map((c: C) => (paid ? c : { contact_id: c.contact_id, name: c.name, abn: c.abn, email: c.email, status: c.status }));
          const narrow = (cs: C[]) => {
            const p = paid && cs.length > 1 ? cs.filter((c) => c.last_billed) : [];
            return p.length ? p : cs;
          };
          const letters = (v: string) => v.toLowerCase().replace(/[^\p{L}]/gu, "");
          const matches = a.people.map((p) => {
            const abn = digits(p.abn);
            const byAbn = abn ? all.filter((c) => digits(c.abn) === abn) : [];
            if (byAbn.length) return { key: p.key, by: "abn", contacts: narrow(byAbn) };
            const byName = all.filter((c) => letters(c.name) === letters(p.name));
            if (byName.length) return { key: p.key, by: "name", contacts: narrow(byName) };
            const byPast = paid ? all.filter((c) => c.last_billed && looseName(p.name, c.name)) : [];
            return byPast.length ? { key: p.key, by: "past_bills", contacts: byPast } : { key: p.key, by: "none", contacts: [] };
          });
          if (!paid) return ok({ matches });
          const payees = all.filter((c) => c.last_billed).sort((x, y) => (y.last_billed ?? "").localeCompare(x.last_billed ?? "") || x.name.localeCompare(y.name));
          return ok({ matches, payees });
        },
      );
    }
    if (employeesFn) {
      server.registerTool(
        "kula_xero_employees",
        { description: "Find people among the Xero Payroll employees.", inputSchema: { site_id: z.string(), people: z.array(z.object({ key: z.string(), name: z.string(), email: z.string().optional() })) } },
        async (a) => {
          const g = xeroGate(false);
          if (g) return g;
          const s = site(a.site_id);
          if (!s) return noSite();
          if (!a.people.length || a.people.length > 300) return refuse("invalid", "Ask about 1 to 300 people at once.");
          const letters = (v: string) => v.toLowerCase().replace(/[^\p{L}]/gu, "");
          const all = s.employees ?? [];
          const view = (e: (typeof all)[number]) => ({ employee_id: e.employee_id, first_name: e.first_name, last_name: e.last_name, status: e.status ?? "ACTIVE" });
          const matches = a.people.map((p) => {
            const email = (p.email ?? "").trim().toLowerCase();
            const byEmail = email ? all.filter((e) => (e.email ?? "").trim().toLowerCase() === email) : [];
            if (byEmail.length) return { key: p.key, by: "email", employees: byEmail.map(view) };
            const byName = letters(p.name) ? all.filter((e) => letters(e.first_name + e.last_name) === letters(p.name)) : [];
            if (byName.length) return { key: p.key, by: "name", employees: byName.map(view) };
            const byLoose = all.filter((e) => looseName(p.name, `${e.first_name} ${e.last_name}`));
            return byLoose.length ? { key: p.key, by: "loose", employees: byLoose.map(view) } : { key: p.key, by: "none", employees: [] };
          });
          return ok({ matches });
        },
      );
    }
    const since = (months?: number) => {
      const d = new Date();
      d.setUTCMonth(d.getUTCMonth() - (months || 12));
      return d.toISOString().slice(0, 10);
    };
    if (contactsFn) {
      server.registerTool("kula_xero_contact_bills", { description: "A contact's bills in Xero.", inputSchema: { site_id: z.string(), contact_id: z.string(), months: z.number().int().optional() } }, async (a) => {
        const g = xeroGate(false);
        if (g) return g;
        const s = site(a.site_id);
        if (!s) return noSite();
        if ((a.months ?? 12) < 1 || (a.months ?? 12) > 24) return refuse("invalid", "Ask about 1 to 24 months.");
        const from = since(a.months);
        return ok({ since: from, bills: (s.bills?.[a.contact_id.trim()] ?? []).filter((b) => b.date >= from) });
      });
    }
    if (employeesFn) {
      server.registerTool("kula_xero_employee_super", { description: "An employee's super in Xero Payroll.", inputSchema: { site_id: z.string(), employee_id: z.string(), months: z.number().int().optional() } }, async (a) => {
        const g = xeroGate(false);
        if (g) return g;
        const s = site(a.site_id);
        if (!s) return noSite();
        if ((a.months ?? 12) < 1 || (a.months ?? 12) > 24) return refuse("invalid", "Ask about 1 to 24 months.");
        if (s.noPayRuns) return refuse("payruns_scope_missing", "Kula's sign-in to this company's Xero Payroll doesn't include pay runs yet. Sign in to Xero again for the company on the console's Xero page, and super will show.");
        const from = since(a.months);
        return ok({ since: from, lines: (s.super?.[a.employee_id.trim()] ?? []).filter((l) => l.payment_date >= from) });
      });
    }
    if (billsFn) {
      const line = z.object({ ref: z.string(), words: z.string(), cents: z.number().int(), contact: z.string().optional() });
      server.registerTool("kula_approval_ask", { description: "Ask the person to approve a batch with Face ID.", inputSchema: { title: z.string().optional(), lines: z.array(line) } }, async (a) => {
        const g = xeroGate(true);
        if (g) return g;
        if (a.lines.length === 0 || a.lines.length > 200) return refuse("invalid", "A batch has 1 to 200 lines.");
        const refs = new Set<string>();
        for (const l of a.lines) {
          if (!/^[A-Za-z0-9._:-]{1,80}$/.test(l.ref)) return refuse("invalid", `"${l.ref}" is not a reference Kula takes: letters, digits and . _ : - only.`);
          if (refs.has(l.ref)) return refuse("invalid", `${l.ref} is in the batch twice.`);
          refs.add(l.ref);
          if (!l.words.trim() || l.words.length > 200) return refuse("invalid", "Each line says who and what, in 200 characters at most.");
          if (l.cents < 0 || l.cents > 1e8) return refuse("invalid", "A line's amount is out of range.");
        }
        const open = [...this.approvals.values()].filter((x) => x.person === person.id && x.status === "pending" && Date.now() < x.expires_at).length;
        if (open >= 5) return refuse("too_many", "Five approvals are already waiting on the phone. Answer those first.");
        const now = Date.now();
        const ap: StandInApproval = {
          id: "apr_" + randomToken(16).toLowerCase(),
          person: person.id,
          title: a.title?.trim() || "Send bills to Xero",
          lines: a.lines,
          total_cents: a.lines.reduce((t, l) => t + l.cents, 0),
          status: "pending",
          used: [],
          created_at: now,
          expires_at: now + APPROVAL_TTL,
        };
        this.approvals.set(ap.id, ap);
        this.audit.push({ action: "ops.app_approval_asked", subject: ap.id, person: person.id });
        return ok({ approval_id: ap.id, status: ap.status, count: ap.lines.length, total_cents: ap.total_cents, expires_at: new Date(ap.expires_at).toISOString(), said: "Your phone has been asked. Approve it there with Face ID." });
      });
      server.registerTool("kula_approval", { description: "Where an approval is.", inputSchema: { approval_id: z.string() } }, async (a) => {
        const ap = mine(a.approval_id);
        if (!ap) return refuse("approval_not_found", "That approval is not this person's for this app.");
        return ok({
          approval_id: ap.id,
          status: ap.status,
          count: ap.lines.length,
          total_cents: ap.total_cents,
          used: [...ap.used],
          ...(ap.status === "approved" ? { usable_until: new Date((ap.decided_at ?? 0) + APPROVAL_FRESH).toISOString() } : {}),
        });
      });
      server.registerTool(
        "kula_xero_bill",
        {
          description: "Put a bill in Xero, Awaiting payment.",
          inputSchema: {
            approval_id: z.string(),
            site_id: z.string(),
            contact_id: z.string(),
            number: z.string(),
            date: z.string(),
            due_date: z.string(),
            lines: z.array(z.object({ description: z.string(), cents: z.number().int(), account_code: z.string() })),
            total_cents: z.number().int(),
          },
        },
        async (a) => {
          const g = xeroGate(true);
          if (g) return g;
          const c = check(a.approval_id, a.number);
          if ("content" in c) return c;
          if (c.line.cents !== a.total_cents) return refuse("not_in_batch", "The bill's total is not the approved one. Ask for an approval of this total.");
          const sid = a.site_id.trim();
          if (!site(sid)) return noSite();
          if (a.lines.reduce((t, l) => t + l.cents, 0) !== a.total_cents) return refuse("refused", "lines_do_not_add_up");
          if (!contactsOf(sid).some((x) => x.contact_id === a.contact_id)) return refuse("refused", "contact_not_found");
          const use = "bill:" + a.number.trim();
          if (c.a.used.includes(use)) return refuse("already_sent", "This batch already sent that.");
          const wire = (b: StandInBill) => ({ bill_id: b.bill_id, number: b.number, contact_id: b.contact_id, status: "AUTHORISED", total: (b.total_cents / 100).toFixed(2) });
          const same = this.bills.find((b) => b.site === sid && b.number === a.number.trim() && b.contact_id === a.contact_id);
          if (same) {
            if (same.total_cents !== a.total_cents) return refuse("refused", "bill_number_taken");
            c.a.used.push(use);
            return ok({ status: "exists", bill: wire(same), noted: true });
          }
          c.a.used.push(use);
          const b: StandInBill = { site: sid, bill_id: "bill_" + randomToken(10).toLowerCase(), number: a.number.trim(), contact_id: a.contact_id, date: a.date, due_date: a.due_date, lines: a.lines, total_cents: a.total_cents, files: [] };
          this.bills.push(b);
          this.audit.push({ action: "ops.app_xero_bill", subject: `${m.app_id}/${sid}/${b.number}`, person: person.id });
          return ok({ status: "created", bill: wire(b), noted: true });
        },
      );
      server.registerTool(
        "kula_xero_bill_file",
        { description: "Attach the invoice to its bill.", inputSchema: { approval_id: z.string(), site_id: z.string(), number: z.string(), bill_id: z.string(), file_name: z.string(), content_type: z.string(), content_base64: z.string() } },
        async (a) => {
          const g = xeroGate(true);
          if (g) return g;
          const c = check(a.approval_id, a.number);
          if ("content" in c) return c;
          if (a.content_type !== "application/pdf" && a.content_type !== "application/xml") return refuse("refused", "file_type");
          const size = Math.floor((a.content_base64.length * 3) / 4);
          if (size > 3 * 1024 * 1024) return refuse("refused", "file_too_big");
          const b = this.bills.find((x) => x.site === a.site_id.trim() && x.bill_id === a.bill_id && x.number === a.number.trim());
          if (!b) return refuse("refused", "bill_not_kulas");
          if (b.files.some((f) => f.name === a.file_name)) return ok({ status: "exists" });
          b.files.push({ name: a.file_name, content_type: a.content_type, size });
          this.audit.push({ action: "ops.app_xero_bill_file", subject: `${m.app_id}/${b.site}/${b.number}`, person: person.id });
          return ok({ status: "created" });
        },
      );
    }
    if (contactsFn && billsFn) {
      server.registerTool(
        "kula_xero_contact_create",
        {
          description: "Add a missing Xero contact.",
          inputSchema: { approval_id: z.string(), ref: z.string(), site_id: z.string(), name: z.string(), first_name: z.string().optional(), last_name: z.string().optional(), email: z.string().optional(), abn: z.string().optional() },
        },
        async (a) => {
          const g = xeroGate(true);
          if (g) return g;
          const c = check(a.approval_id, a.ref);
          if ("content" in c) return c;
          const name = a.name.trim();
          if (!c.line.contact || c.line.contact.toLowerCase() !== name.toLowerCase()) return refuse("not_in_batch", "The approved batch does not name this. Ask for an approval that does.");
          const use = "contact:" + c.line.ref;
          if (c.a.used.includes(use)) return refuse("already_sent", "This batch already sent that.");
          const sid = a.site_id.trim();
          if (!site(sid)) return noSite();
          const all = contactsOf(sid);
          const abn = digits(a.abn);
          const there = (abn && all.find((x) => digits(x.abn) === abn)) || all.find((x) => x.name.toLowerCase() === name.toLowerCase());
          c.a.used.push(use);
          if (there) return ok({ status: "exists", contact: there });
          const made = { site: sid, contact_id: "ct_" + randomToken(10).toLowerCase(), name, ...(a.abn ? { abn: a.abn } : {}), ...(a.email ? { email: a.email } : {}) };
          this.madeContacts.push(made);
          this.audit.push({ action: "ops.app_xero_contact_created", subject: `${m.app_id}/${sid}/${made.contact_id}`, person: person.id });
          return ok({ status: "created", contact: { contact_id: made.contact_id, name, abn: made.abn ?? "", email: made.email ?? "", status: "ACTIVE" } });
        },
      );
    }

    // Kula Intelligence's tools the app names: each to a person holding its
    // permission, called as them (KI's own scope is the test's `ki` answer).
    for (const d of m.kula_tools ?? []) {
      if (!perms.has(d.permission)) continue;
      // KI's arguments pass through as they are: KI checks them, not Kula.
      server.registerTool(d.tool, { description: "Kula Intelligence's " + d.tool + ".", inputSchema: z.object({}).passthrough() }, async (a: Record<string, unknown>) => {
        const args = { ...a };
        this.kiCalls.push({ tool: d.tool, args, person: person.id });
        const answer = this.opts.ki?.[d.tool];
        if (!answer) return refuse("unavailable", "Kula could not read that just now. Try again.");
        try {
          return ok((await answer(args, person)) as Record<string, unknown>);
        } catch (e) {
          if (e instanceof KIRefusal) return { isError: true, content: [{ type: "text" as const, text: e.message }] };
          throw e;
        }
      });
    }

    // The app's saved queries: one tool, to a person holding the permission
    // of at least one. It takes an id and values, never text; a query the app
    // does not have and one the person does not hold get the same answer.
    const queries = (m.queries ?? []).filter((q) => perms.has(q.permission));
    if (queries.length) {
      server.registerTool(
        "kula_query",
        { description: "Runs one of this app's saved queries.", inputSchema: { id: z.string(), params: z.record(z.string(), z.unknown()).optional(), fresh: z.boolean().optional() } },
        async (a) => {
          const q = queries.find((x) => x.id === a.id);
          if (!q) return refuse("not_permitted", "This person does not hold the permission that needs.");
          const params = { ...(a.params ?? {}) };
          const declared = new Map((q.params ?? []).map((p) => [p.name, p]));
          for (const name of Object.keys(params)) {
            if (!declared.has(name)) return { isError: true, content: [{ type: "text" as const, text: `${name}: this query takes no value of that name` }] };
          }
          for (const p of declared.values()) {
            const v = params[p.name];
            if (v === undefined || v === null) {
              if (!p.optional) return { isError: true, content: [{ type: "text" as const, text: `${p.name}: this query needs it` }] };
              continue;
            }
            if (p.type === "date" && !(typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v))) {
              return { isError: true, content: [{ type: "text" as const, text: `${p.name}: a date is written YYYY-MM-DD` }] };
            }
          }
          this.queryCalls.push({ id: q.id, params, person: person.id });
          const answer = this.opts.queries?.[q.id];
          if (!answer) return refuse("unavailable", "Kula could not read that just now. Try again.");
          try {
            const got = await answer(params, person);
            const rows = Array.isArray(got) ? got : got.rows;
            const level = Array.isArray(got) ? "analytics" : (got.level ?? "analytics");
            const max = q.max_rows ?? 10000;
            const kept = rows.slice(0, max);
            return ok({ columns: Object.keys(kept[0] ?? {}), rows: kept, row_count: kept.length, cached: false, read_at: new Date().toISOString(), level });
          } catch (e) {
            if (e instanceof KIRefusal) return { isError: true, content: [{ type: "text" as const, text: e.message }] };
            throw e;
          }
        },
      );
    }

    const cols = m.collections ?? [];
    const col = (n: string) => cols.find((c) => c.name === n);
    const canRead = (n: string) => !!col(n) && perms.has(col(n)!.read);
    const writeRefusal = (n: string): Result | null => {
      const c = col(n);
      if (!c) return refuse("invalid", `"${n}" is not one of the app's collections`);
      if (!perms.has(c.write)) return refuse("not_permitted", "This person does not hold the permission that needs.");
      if (readOnly) return refuse("read_only", "This sign-in can only look.");
      return null;
    };
    const uniqueKey = (n: string, data: Record<string, unknown>): string | null => {
      const u = col(n)?.unique ?? [];
      if (!u.length) return null;
      const vals: unknown[] = [];
      for (const f of u) {
        const v = data[f];
        if (v === undefined || v === null) return null;
        vals.push(typeof v === "string" ? v.trim().toLowerCase() : v);
      }
      return JSON.stringify(vals);
    };

    type Op = { op: "put"; collection: string; id?: string; data: Record<string, unknown>; if_version?: number; client_ref?: string } | { op: "delete"; collection: string; id: string; if_version?: number };
    // One put, one delete, or a batch: a batch always answers {results}, as Kula
    // does, however many changes it carries.
    const apply = async (ops: Op[], batch = false): Promise<Result> => {
      // All or nothing: work on a copy.
      const next = new Map(this.records);
      const refs = new Map(this.refs);
      const out: Record<string, unknown>[] = [];
      const appendOnly = (n: string) => !!col(n)?.append_only;
      const aoRefusal = (n: string) => refuse("append_only", `${n} is append-only: its records are never changed or removed. Write a new record instead.`);
      for (const [i, op] of ops.entries()) {
        const step = (r: Result) => (ops.length > 1 ? refuse((r.structuredContent?.code as string) ?? "invalid", `step ${i + 1}: ${r.content[0].text} (nothing in the batch was written)`) : r);
        const refusal = writeRefusal(op.collection);
        if (refusal) return step(refusal);
        if (op.op === "delete") {
          if (appendOnly(op.collection)) return step(aoRefusal(op.collection));
          const key = op.collection + "|" + op.id;
          const cur = next.get(key);
          if (!cur) return step(refuse("not_found", "not found"));
          if (op.if_version !== undefined && op.if_version !== cur.version) return step(refuse("conflict", `${op.collection} ${op.id} has changed since it was read (it is at version ${cur.version})`));
          next.delete(key);
          out.push({ deleted: op.id });
          continue;
        }
        if (op.client_ref) {
          const ref = refs.get(op.client_ref);
          if (ref) {
            const r = next.get(ref.key);
            if (ref.kind !== "record" || !r) return step(refuse("conflict", `client_ref "${op.client_ref}" was used for another write`));
            out.push({ record: wire(r), replayed: true });
            continue;
          }
        }
        if (JSON.stringify(op.data).length > 65536) return step(refuse("invalid", "a record is at most 64 KB"));
        const id = op.id ?? "r_" + randomToken(10).toLowerCase();
        const key = op.collection + "|" + id;
        const cur = next.get(key);
        if (cur && (appendOnly(op.collection) || cur.seq !== undefined)) return step(aoRefusal(op.collection));
        if (op.if_version === 0 && cur) return step(refuse("conflict", `${op.collection} ${id} already exists`));
        if (op.if_version && !cur) return step(refuse("not_found", "not found"));
        if (op.if_version && cur && cur.version !== op.if_version) return step(refuse("conflict", `${op.collection} ${id} has changed since it was read (it is at version ${cur.version})`));
        const uk = uniqueKey(op.collection, op.data);
        if (uk) {
          for (const [k, r] of next) {
            if (k !== key && r.collection === op.collection && uniqueKey(op.collection, r.data) === uk) {
              return step(refuse("conflict", `another record in ${op.collection} has the same ${(col(op.collection)?.unique ?? []).join(" and ")}`));
            }
          }
        }
        const at = this.now();
        const rec: StoredRecord = cur
          ? { ...cur, data: op.data, version: cur.version + 1, updated_at: at, updated_by: person.id }
          : { collection: op.collection, id, version: 1, data: op.data, created_at: at, created_by: person.id, updated_at: at, updated_by: person.id };
        if (!cur && appendOnly(op.collection)) {
          // The next link of the collection's chain, as Kula makes it.
          let last: StoredRecord | undefined;
          for (const r of next.values()) if (r.collection === op.collection && r.seq !== undefined && (!last || r.seq > (last.seq ?? 0))) last = r;
          rec.seq = (last?.seq ?? 0) + 1;
          rec.chain = await chainOf(last?.chain ?? "", { id, seq: rec.seq, data: JSON.parse(JSON.stringify(op.data)) });
        }
        next.set(key, rec);
        if (op.client_ref) refs.set(op.client_ref, { kind: "record", key });
        out.push({ record: wire(rec) });
      }
      this.records.clear();
      for (const [k, v] of next) this.records.set(k, v);
      for (const [k, v] of refs) this.refs.set(k, v);
      for (const r of out) {
        const rec = r.record as StoredRecord | undefined;
        if (rec && !r.replayed) this.audit.push({ action: "ops.app_record_put", subject: `${m.app_id}/${rec.collection}/${rec.id}`, person: person.id });
        if (r.deleted) this.audit.push({ action: "ops.app_record_delete", subject: `${m.app_id}/${r.deleted}`, person: person.id });
      }
      if (batch) return ok({ results: out });
      return ok(ops[0].op === "put" ? { record: out[0].record, replayed: !!out[0].replayed } : { deleted: out[0].deleted });
    };

    if (cols.some((c) => perms.has(c.read))) {
      server.registerTool("app_records_get", { description: "One record.", inputSchema: { collection: z.string(), id: z.string() } }, async ({ collection, id }) => {
        const r = canRead(collection) ? this.records.get(collection + "|" + id) : undefined;
        return r ? ok({ record: wire(r) }) : refuse("not_found", "not found");
      });
      server.registerTool(
        "app_records_list",
        {
          description: "A collection's records, newest change first.",
          inputSchema: { collection: z.string(), where: z.record(z.string(), z.unknown()).optional(), after: z.string().optional(), limit: z.number().int().optional() },
        },
        async ({ collection, where, after, limit }) => {
          if (!canRead(collection)) return refuse("not_found", "not found");
          const search = new Set(col(collection)?.search ?? []);
          for (const k of Object.keys(where ?? {})) if (!search.has(k)) return refuse("invalid", `${k} is not a search field of this collection`);
          const all = [...this.records.values()]
            .filter((r) => r.collection === collection && Object.entries(where ?? {}).every(([k, v]) => scalar(r.data[k]) && r.data[k] === v))
            .sort((a, b) => (a.updated_at === b.updated_at ? b.id.localeCompare(a.id) : b.updated_at.localeCompare(a.updated_at)));
          const start = after ? Number(after) : 0;
          const n = Math.min(Math.max(limit ?? 50, 1), 200);
          const page = all.slice(start, start + n);
          return ok({ records: page.map(wire), ...(start + n < all.length ? { next: String(start + n) } : {}) });
        },
      );
    }
    if (cols.some((c) => perms.has(c.write))) {
      server.registerTool(
        "app_records_put",
        {
          description: "Keep a record.",
          inputSchema: { collection: z.string(), id: z.string().optional(), data: z.record(z.string(), z.unknown()), if_version: z.number().int().optional(), client_ref: z.string().optional() },
        },
        async (a) => apply([{ op: "put", ...a }]),
      );
      server.registerTool(
        "app_records_delete",
        { description: "Remove a record.", inputSchema: { collection: z.string(), id: z.string(), if_version: z.number().int().optional() } },
        async (a) => apply([{ op: "delete", ...a }]),
      );
      server.registerTool(
        "app_records_batch",
        { description: "Several changes together.", inputSchema: { ops: z.array(z.record(z.string(), z.unknown())).max(50) } },
        async ({ ops }) => apply(ops as Op[], true),
      );
    }

    // Walks an append-only collection's chain, as Kula's app_records_verify does.
    const chained = cols.filter((c) => c.append_only && perms.has(c.read)).map((c) => c.name);
    if (chained.length) {
      server.registerTool(
        "app_records_verify",
        { description: "Check an append-only collection's chain.", inputSchema: { collection: z.string(), from_seq: z.number().int().optional(), to_seq: z.number().int().optional() } },
        async (a) => {
          if (!chained.includes(a.collection)) return refuse("not_found", "not found");
          const from = a.from_seq && a.from_seq > 0 ? a.from_seq : 1;
          const to = a.to_seq && a.to_seq > 0 ? a.to_seq : 0;
          if (to && to < from) return refuse("invalid", "to_seq is at least from_seq");
          const all = [...this.records.values()].filter((r) => r.collection === a.collection && r.seq !== undefined);
          let prev = "";
          if (from > 1) {
            const before = all.find((r) => r.seq === from - 1);
            if (!before) return ok({ ok: false, count: 0, first_seq: 0, last_seq: 0, head: "", broken_at: from - 1 });
            prev = before.chain ?? "";
          }
          const rows = all.filter((r) => (r.seq ?? 0) >= from && (!to || (r.seq ?? 0) <= to)).sort((x, y) => (x.seq ?? 0) - (y.seq ?? 0)).slice(0, 100000);
          return ok({ ...(await verifyChain(rows, from, prev)) });
        },
      );
    }

    if (m.actions?.length) {
      server.registerTool("app_handoff_get", { description: "What Kula handed over.", inputSchema: { id: z.string() } }, async ({ id }) => {
        const h = this.handoffs.get(id);
        if (!h || h.made_by !== person.id || Date.parse(h.expires_at) <= Date.now()) {
          return refuse("not_found", "That hand-over is not here, or it has run out. Start again from Kula.");
        }
        h.opened_at ??= this.now();
        this.audit.push({ action: "ops.app_handoff_opened", subject: `${m.app_id}/${id}`, person: person.id });
        const { made_by, ...rest } = h;
        return ok({ handoff: rest, made_by: name(made_by) });
      });
    }

    if (m.files && perms.has(m.files.read)) {
      const fileWire = (f: StoredFile) => {
        const { bytes: _bytes, ...rest } = f;
        return { ...rest, created_by: name(f.created_by) };
      };
      server.registerTool("app_files_get", { description: "A file.", inputSchema: { id: z.string() } }, async ({ id }) => {
        const f = this.files.get(id);
        if (!f) return refuse("not_found", "not found");
        let s = "";
        for (const b of f.bytes) s += String.fromCharCode(b);
        return ok({ file: fileWire(f), data_base64: btoa(s) });
      });
      if (perms.has(m.files.write)) {
        server.registerTool(
          "app_files_put",
          {
            description: "Keep a file.",
            inputSchema: {
              name: z.string(),
              content_type: z.string(),
              data_base64: z.string(),
              taken_at: z.string().optional(),
              place: z.object({ lat: z.number(), lng: z.number() }).optional(),
              client_ref: z.string().optional(),
            },
          },
          async (a) => {
            if (readOnly) return refuse("read_only", "This sign-in can only look.");
            if (a.client_ref && this.refs.has(a.client_ref)) {
              const ref = this.refs.get(a.client_ref)!;
              const f = this.files.get(ref.key);
              if (ref.kind === "file" && f) return ok({ file: fileWire(f), replayed: true });
              return refuse("conflict", `client_ref "${a.client_ref}" was used for another write`);
            }
            if (!FILE_TYPES.has(a.content_type)) return refuse("invalid", `Kula keeps photos, PDFs and text files; "${a.content_type}" is none of these`);
            const s = atob(a.data_base64);
            const bytes = new Uint8Array(s.length);
            for (let i = 0; i < s.length; i++) bytes[i] = s.charCodeAt(i);
            if (!bytes.length || bytes.length > 10 << 20) return refuse("invalid", "a file is 1 byte to 10 MB");
            const f: StoredFile = {
              id: "f_" + randomToken(10).toLowerCase(),
              name: a.name,
              content_type: a.content_type,
              size: bytes.length,
              sha256: await sha256(bytes),
              ...(a.taken_at ? { taken_at: a.taken_at } : {}),
              ...(a.place ? { place: a.place } : {}),
              created_at: this.now(),
              created_by: person.id,
              bytes,
            };
            this.files.set(f.id, f);
            if (a.client_ref) this.refs.set(a.client_ref, { kind: "file", key: f.id });
            this.audit.push({ action: "ops.app_file_put", subject: `${m.app_id}/${f.id}`, person: person.id });
            return ok({ file: fileWire(f), replayed: false });
          },
        );
        server.registerTool("app_files_delete", { description: "Remove a file.", inputSchema: { id: z.string() } }, async ({ id }) => {
          if (readOnly) return refuse("read_only", "This sign-in can only look.");
          if (!this.files.delete(id)) return refuse("not_found", "not found");
          this.audit.push({ action: "ops.app_file_delete", subject: `${m.app_id}/${id}`, person: person.id });
          return ok({ deleted: id });
        });
      }
    }

    await this.inboxTools(server, person, perms, readOnly);

    const jobFns: [string, string, boolean][] = [
      ["jobs.add", "jobs_add", true],
      ["jobs.cancel", "jobs_cancel", true],
      ["jobs.list_own", "jobs_list_own", false],
      ["jobs.events", "jobs_events", false],
    ];
    for (const [fn, tool, writes] of jobFns) {
      if (!m.functions?.includes(fn as never)) continue;
      const jobArgs = {
        title: z.string().optional(),
        detail: z.string().optional(),
        target: z.record(z.string(), z.unknown()).optional(),
        site: z.string().optional(),
        due: z.string().optional(),
        expires: z.string().optional(),
        member: z.string().optional(),
        dedupe_key: z.string().optional(),
        job_id: z.string().optional(),
        status: z.string().optional(),
        after: z.number().optional(),
      };
      server.registerTool(tool, { description: fn, inputSchema: jobArgs }, async (a: Record<string, unknown>) => {
        if (writes && readOnly) return refuse("read_only", "This sign-in can only look.");
        if (tool === "jobs_add") {
          const job = { job_id: "job_" + randomToken(8).toLowerCase(), status: "open", ...a };
          this.jobs.push(job);
          return ok(job);
        }
        if (tool === "jobs_list_own") return ok({ jobs: this.jobs });
        if (tool === "jobs_events") return ok({ events: [], next: 0 });
        return ok({ ok: true });
      });
    }
    return server;
  }
}

/**
 * A stand-in person id: `kp_` and 26 base32 letters, fixed for an app and a
 * person, different in another app, as Kula's is (Kula's is keyed by a secret
 * of the studio's; this one is not, and is for tests only).
 */
async function standInPersonId(app: string, person: string): Promise<string> {
  return standInId("kp_", app, person);
}

/** `kp_` (a person's) or `kw_` (the studio's) and 26 base32 letters, fixed for an app and a key. */
async function standInId(prefix: "kp_" | "kw_", app: string, key: string): Promise<string> {
  const domain = prefix === "kp_" ? "kula-stand-in-person" : "kula-stand-in-studio";
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${domain}\0${app}\0${key}`)));
  const alphabet = "abcdefghijklmnopqrstuvwxyz234567";
  let bits = 0, value = 0, out = "";
  for (const byte of d) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5 && out.length < 26) {
      out += alphabet[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  return prefix + out;
}
