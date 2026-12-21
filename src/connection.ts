// The managed MCP connection: the one way an app reaches Kula
// (docs/CONTRACT.md §3–§4). An MCP client over Streamable
// HTTP to Kula's app connection, as the signed-in person, with typed helpers
// for the tools and Kula's refusals as errors an app can act on.

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport, StreamableHTTPError } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { CfWorkerJsonSchemaValidator } from "@modelcontextprotocol/sdk/validation/cfworker";
import { KulaNotAllowed, KulaSignedOut, KulaToolError, KulaUnavailable } from "./errors.js";
import type { ChainCheck } from "./chain.js";
import type { Fetch } from "./oauth.js";

export interface KulaMe {
  person: {
    /**
     * The person's lasting id in this app (`kp_` and 26 letters and digits):
     * the same at every sign-in, and different in every other app and studio,
     * so no two apps can match it. Key what you keep for one person by it, such
     * as a personal app's Durable Object. Never show it as a name.
     */
    id: string;
    name: string;
    role: string;
    /**
     * This sign-in can only look, and every write is refused `read_only`.
     * Looking only belongs to the sign-in, not the person: `id`, `name` and
     * `role` are the person's own, and `people()` lists them once, as themselves.
     */
    read_only: boolean;
  };
  studio: {
    /** The studio's lasting id in this app (`kw_` and 26 letters and digits): keep the studio's shared data under it. */
    id?: string;
    name: string;
    time_zone: string;
    /** Where the studio's data lives: `au`, `us` or `eu` today. */
    region?: string;
  };
  app: { id: string; name: string };
  /** The app's permissions this person holds. */
  permissions: string[];
}

export interface KulaLocation {
  code: string;
  name: string;
}

/** One of the studio's clubs, and where it is. */
export interface KulaClub {
  id: string;
  name: string;
  street: string;
  suburb?: string;
  postcode?: string;
  lat?: number;
  lng?: number;
  /** found (from its address) | checked | set (both by the owner); none without a position. */
  how?: string;
  /** How its position came to be, in Kula's words to show. */
  how_words: string;
  /** A map to check it on. */
  map_url?: string;
  /** The studio has a location of this club's name: a machine or a photo taken here has a place to be at. */
  listed?: boolean;
}

/** A saved query's answer (`kula_query`). */
export interface KulaQueryResult<T = Record<string, unknown>> {
  columns: string[];
  rows: T[];
  row_count: number;
  cached: boolean;
  read_at: string;
  /** The level it ran at, whoever is signed in: analytics, operations or admin. */
  level: "analytics" | "operations" | "admin";
}

/** The studio's clubs (`kula_clubs`). */
export interface KulaClubs {
  clubs: KulaClub[];
  /** This sign-in may set them, through this app. */
  can_set: boolean;
  /** This sign-in may list a club as a location, through this app (when the owner gave it `kula.club_site`). */
  can_list?: boolean;
  checked: number;
  /** How many are checked, in Kula's words to show. */
  line: string;
}

/** The owner's word on a club: the position found is right, or the one given (coordinates, or a map link that carries them). */
export type ClubPlacing = { how: "checked" } | { how: "set"; position: string };

/** Which club to list as a location: one by its id, or every one not yet listed. */
export type ClubListing = { club_id: string } | { all: true };

/** A page Kula found: its title, its https address and the site it is on. */
export interface KulaLink {
  title: string;
  url: string;
  site: string;
}

/** What Kula found about a make and model: from the web, for a person to check before it is kept. */
export interface KulaProduct {
  /** What the maker calls it ("Symbio Runner"). */
  name?: string;
  /** What it is, in a few words ("a commercial treadmill"). */
  what?: string;
  category?: string;
  /** Two or three sentences for the people who use it and look after it. */
  description?: string;
  /** The pages are about this product; when false, say it might be. */
  sure: boolean;
  source_url?: string;
  source_site?: string;
  manual?: KulaLink;
  videos: (KulaLink & { channel?: string })[];
}

/** How asking about a make and model ended (`kula_product`). */
export interface KulaProductAnswer {
  /**
   * found | none (nothing that is clearly this product) | pending (Kula is still
   * searching: ask again) | failed | limited (as many as a studio looks up in a
   * day) | off | unknown (nothing kept, and this sign-in may not search).
   */
  status: "found" | "none" | "pending" | "failed" | "limited" | "off" | "unknown";
  /** Kula's words to show. */
  words: string;
  product?: KulaProduct;
}

/** Kula's AI's answer (`kula_complete`). */
export interface KulaCompletion {
  text: string;
  /** The answer reached its length limit (about 1,000 tokens). */
  cut?: boolean;
}

/** One class a teacher taught, as Kula Intelligence's get_teacher_performance answers it. */
export interface KulaTaughtClass {
  session_id: string;
  start_time: string;
  day_of_week: string;
  hour_of_day: number;
  class_name: string;
  location_name: string;
  category_name: string;
  total_capacity: number;
  total_booked: number;
  /** Distinct people who attended. */
  attendees_count: number;
  utilization: number;
  attendance_rate: number;
  /** Who taught it (the staff list's external id and name). */
  teacher_id?: string;
  teacher_name?: string;
}

/** get_teacher_performance's answer. */
export interface KulaTaughtClasses {
  staff_id: string;
  window_days: number;
  from?: string;
  to?: string;
  all_teachers?: boolean;
  rows: KulaTaughtClass[];
  row_count: number;
  summary?: Record<string, unknown>;
}

/** Whether a Xero company can take an app's bills (`kula_xero_setup`). */
export interface KulaXeroSetup {
  ready: boolean;
  /** What its sign-in lacks, when not ready. */
  lacking?: string[];
  /** Kula's words to show: what to do. */
  note?: string;
}

/** One person to find among a Xero company's contacts. */
export interface XeroPerson {
  /** Yours: each answer carries it back. */
  key: string;
  name: string;
  abn?: string;
  email?: string;
}

/** One person to find among a Xero company's payroll employees (`kula_xero_employees`). */
export interface XeroEmployeePerson {
  /** Yours: each answer carries it back. */
  key: string;
  name: string;
  email?: string;
}

/** All Kula tells an app of a payroll employee. */
export interface XeroEmployee {
  employee_id: string;
  first_name: string;
  last_name: string;
  status: string;
}

/**
 * What Kula found for one person among the payroll employees: by email first,
 * else by name, else by first and last name in any order (`loose`, which a
 * person should confirm); none found nothing.
 */
export interface XeroEmployeeMatch {
  key: string;
  by: "email" | "name" | "loose" | "none";
  employees: XeroEmployee[];
}

/** One bill to a contact (`xero.billsOf`). Money is Xero's decimal ("401.79"). */
export interface XeroContactBill {
  bill_id: string;
  number: string;
  reference?: string;
  /** YYYY-MM-DD. */
  date: string;
  due_date?: string;
  /** DRAFT, SUBMITTED (awaiting approval), AUTHORISED (awaiting payment) or PAID. */
  status: string;
  total: string;
  amount_due: string;
  amount_paid: string;
  /** The day it was paid in full, when it was. */
  paid_on?: string;
  /** The account codes on its lines. */
  accounts: string[];
}

/** A contact's bills since a date, newest first. */
export interface XeroContactBills {
  since: string;
  bills: XeroContactBill[];
}

/**
 * One posted pay run an employee was on (`xero.superOf`): its period, payment
 * date, and the employee's wages and super on it (Xero's decimal). Xero says
 * what each payslip's super was, not when the fund was paid.
 */
export interface XeroSuperLine {
  pay_run_id: string;
  period_start: string;
  period_end: string;
  payment_date: string;
  wages: string;
  super: string;
}

/** An employee's super by pay run since a date, newest first. */
export interface XeroEmployeeSuper {
  since: string;
  lines: XeroSuperLine[];
}

/** One Xero contact. */
export interface XeroContact {
  contact_id: string;
  name: string;
  abn: string;
  email: string;
  status: string;
  /** The date of its latest bill on the accounts asked about (YYYY-MM-DD), when `contactsPaid` found one. */
  last_billed?: string;
}

/**
 * What Kula found for one person: by ABN first, else by name, else (with
 * `contactsPaid`) among the past payees by first and last name in any order
 * (`past_bills`, which a person should confirm); none found nothing.
 */
export interface XeroMatch {
  key: string;
  by: "abn" | "name" | "past_bills" | "none";
  contacts: XeroContact[];
}

/** `contactsPaid`'s answer: each person's match, and every contact billed on the accounts in the last half year, latest bill first. */
export interface XeroPaidMatches {
  matches: XeroMatch[];
  payees: XeroContact[];
}

/** One bill in a batch the person approves with Face ID. */
export interface ApprovalLine {
  /** The invoice number: the bill's number in Xero. */
  ref: string;
  /** Who and what, as the person reads it on their phone. */
  words: string;
  /** The bill's total, in cents. */
  cents: number;
  /** The name of a Xero contact this line may make, when the person has none yet. */
  contact?: string;
}

export type ApprovalStatus = "pending" | "approved" | "declined" | "expired";

/** What asking for an approval answered (`kula_approval_ask`). */
export interface KulaApprovalAsked {
  approval_id: string;
  status: ApprovalStatus;
  count: number;
  total_cents: number;
  expires_at: string;
  /** Kula's words to show: look at your phone. */
  said: string;
}

/** Where an approval is (`kula_approval`). */
export interface KulaApproval {
  approval_id: string;
  status: ApprovalStatus;
  count: number;
  total_cents: number;
  /** What it has sent: "bill:<number>", "contact:<ref>". */
  used: string[];
  /** Once approved: send each bill before this. */
  usable_until?: string;
}

/** A contact Kula made, or the one that was already there (`kula_xero_contact_create`). */
export interface XeroContactResult {
  status: "created" | "exists";
  contact: XeroContact;
}

/** One line of a bill: one class. No tax is put on it. */
export interface XeroBillLine {
  description: string;
  cents: number;
  account_code: string;
}

/** A bill as Xero holds it. */
export interface XeroBill {
  bill_id: string;
  number: string;
  contact_id: string;
  status: string;
  total: string;
}

/** A bill Kula put in Xero, or the one already there for the same number, contact and total. */
export interface XeroBillResult {
  status: "created" | "exists";
  bill: XeroBill;
  /** Kula's note is on it. */
  noted: boolean;
}

/** A bill to put in Xero, Awaiting payment. */
export interface XeroBillAsk {
  contactId: string;
  /** The invoice number: a line ref of the approved batch. */
  number: string;
  /** YYYY-MM-DD */
  date: string;
  /** YYYY-MM-DD */
  dueDate: string;
  lines: XeroBillLine[];
  /** The lines' sum: the approved line's cents. */
  totalCents: number;
}

export interface KulaRecord<T = Record<string, unknown>> {
  collection: string;
  id: string;
  version: number;
  data: T;
  created_at: string;
  created_by: string;
  updated_at: string;
  updated_by: string;
  /** An append-only record's place in its collection, from 1. */
  seq?: number;
  /** An append-only record's link in the hash chain (lowercase hex SHA-256). */
  chain?: string;
}

export interface KulaPage<T> {
  records: KulaRecord<T>[];
  next?: string;
}

export interface KulaFile {
  id: string;
  name: string;
  content_type: string;
  size: number;
  sha256: string;
  taken_at?: string;
  place?: { lat: number; lng: number };
  created_at: string;
  created_by: string;
}

/**
 * What Kula handed this app for one of its actions (`app_handoff_get`): the
 * website was opened at `/?kula_handoff=<id>`. Show it filled in for the
 * person to confirm; never act on it without them. The photos are already
 * this app's files: read each with `files.get`.
 */
export interface KulaHandoff {
  id: string;
  action: string;
  /** The words Kula offered it with: "Report a fault in Machine Log". */
  title: string;
  /** What the person said, if anything. */
  said?: string;
  /** Details Kula filled in, by the action's field names. */
  fields: Record<string, string | number | boolean | null>;
  /** What Kula understood of the photo, as it says it. */
  understanding?: Record<string, unknown>;
  /** The location, by code, when Kula knew it. */
  site_id?: string;
  file_ids: string[];
  /** capture | talk | skill_run | runtime | phone */
  source: string;
  created_at: string;
  expires_at: string;
  opened_at?: string;
  /** Who made it, by name. */
  made_by: string;
}

/** One of the studio's people as an app sees them (`kula_people`): names only. */
export interface KulaDirectoryPerson {
  /** Their id in this app (`kp_…`), the same as `me().person.id` when they sign in. */
  id: string;
  name: string;
  role: string;
  /** Location codes they work at (none: all). */
  sites: string[];
  /** Label ids. */
  labels: string[];
}

export interface KulaPeoplePage {
  people: KulaDirectoryPerson[];
  /** Pass as `after` for the next page; "" when there is none. */
  next: string;
}

/** Who an audience covers: every person a site, a role and a label all take in (each left empty takes in everyone). */
export interface KulaAudience {
  sites: string[];
  roles: string[];
  labels: string[];
}

/** An Inbox channel this person may see (`kula_channels`). */
export interface KulaChannel {
  id: string;
  title: string;
  /** null: only the people who joined. */
  audience: KulaAudience | null;
  /** everyone | managers | apps_only */
  posting: string;
  members: number;
}

export interface KulaCardButton {
  id: string;
  /** 1 to 24 characters. */
  label: string;
  style?: "primary" | "secondary";
  /** "app": opens the website signed in, on `?kula_card=<card id>`. Any other button is a press. */
  opens?: "app";
}

/** A card's words, as the app sends them. */
export interface KulaCardWords {
  /** 1 to 80 characters. */
  title: string;
  /** At most 600. */
  summary?: string;
  /** At most 80. */
  status_line?: string;
  tone?: "neutral" | "attention" | "done";
  /** One of the app's own photos, by file id. */
  photo?: string;
  /** Up to 3. */
  buttons?: KulaCardButton[];
}

/** Reminders Kula sends, so the app needs no background job. */
export interface KulaCardReminders {
  /** Remind until this press button is pressed (any button when none). */
  until_pressed?: string;
  /** 4 or more. */
  first_after_hours: number;
  /** 4 or more when max > 1. */
  every_hours?: number;
  /** 1 to 5. */
  max: number;
  /** Once a person's reminders are spent, tell their site's managers who is still waiting. */
  then_tell?: "managers";
  /** ISO time, in the future. */
  stop_at?: string;
}

/** Where a card goes: a channel, or everyone an audience covers and the people named (each in their own thread with the app). */
export type KulaCardTo = { channel: string } | { audience: Partial<KulaAudience> & { people?: string[] } };

export interface KulaCardPost {
  to: KulaCardTo;
  card: KulaCardWords;
  /** Breaks through quiet hours: the owner or an admin only, 3 a day. */
  urgent?: boolean;
  reminders?: KulaCardReminders;
  /** A retry with the same reference answers the first card, `replayed`. */
  client_ref?: string;
}

export interface KulaCardPosted {
  card_id: string;
  /** The channel's thread, or the one person's thread when it reached one person; "" otherwise. */
  thread_id: string;
  reached: number;
  replayed: boolean;
}

/** A card as its app reads it. */
export interface KulaCard {
  id: string;
  version: number;
  app: { id: string; name: string };
  title: string;
  summary: string;
  status_line: string;
  tone: "neutral" | "attention" | "done";
  photo_file_id: string | null;
  buttons: KulaCardButton[];
  channel_id: string | null;
  urgent: boolean;
  reminders: KulaCardReminders | null;
  withdrawn: { at: string; line: string } | null;
  created_at: string;
  updated_at: string;
}

export interface KulaCardCounts {
  card: KulaCard;
  reached: number;
  delivered: number;
  read: number;
  /** How many have pressed each button now. */
  pressed: Record<string, number>;
}

export interface KulaCardEvent {
  id: string;
  card_id: string;
  /** The person's id in this app. */
  person: string;
  kind: "delivered" | "read" | "opened" | "pressed" | "reminded" | "escalated";
  button?: string;
  at: string;
  /** phone | mac | shared device */
  device?: string;
}

export interface KulaCardEvents {
  events: KulaCardEvent[];
  /** Pass as `after` for the next page; "" when there is none. */
  next: string;
}

/** An email to send (`kula_mail_send`). */
export interface KulaMail {
  /** 1 to 5 addresses the person typed. */
  to: string[];
  /** 1 to 200 characters. */
  subject: string;
  words: string;
  /** The app's own files, 25 MB in all. */
  files?: string[];
}

export interface KulaMailSent {
  /** false: queued, and Kula keeps trying. */
  sent: boolean;
  message_id: string;
}

export interface PutOptions {
  id?: string;
  /** Only if the record is still at this version (0: only if it does not exist yet). */
  ifVersion?: number;
  /** A retry with the same reference returns the first write and changes nothing. */
  clientRef?: string;
}

export type BatchOp<T> =
  | { op: "put"; collection: string; data: T; id?: string; if_version?: number; client_ref?: string }
  | { op: "delete"; collection: string; id: string; if_version?: number };

export interface ConnectionOptions {
  /** Kula's app connection, `https://…/apps/mcp`. */
  url: string;
  /** The person's access token. */
  token: () => Promise<string | null>;
  /** A fresh token after Kula refused the last one; null when the sign-in has ended. */
  refreshed: () => Promise<string | null>;
  fetch: Fetch;
}

function withBearer(init: RequestInit | undefined, token: string): RequestInit {
  const headers = new Headers(init?.headers);
  headers.set("authorization", "Bearer " + token);
  return { ...init, headers };
}

function toBase64(bytes: Uint8Array): string {
  let s = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) s += String.fromCharCode(...bytes.subarray(i, i + chunk));
  return btoa(s);
}

function fromBase64(b64: string): Uint8Array {
  const s = atob(b64);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

export class KulaConnection {
  private client?: Promise<Client>;
  private status = 0;

  constructor(private readonly o: ConnectionOptions) {}

  /** The MCP client, connected once per connection object (one per request is right). */
  private connect(): Promise<Client> {
    if (!this.client) {
      const fetcher: Fetch = async (input, init) => {
        let token = await this.o.token();
        if (!token) throw new KulaSignedOut();
        let res = await this.o.fetch(input, withBearer(init, token));
        if (res.status === 401) {
          // The token lapsed or was revoked: one refresh, one more try.
          token = await this.o.refreshed();
          if (!token) throw new KulaSignedOut();
          res = await this.o.fetch(input, withBearer(init, token));
        }
        this.status = res.status;
        return res;
      };
      const transport = new StreamableHTTPClientTransport(new URL(this.o.url), { fetch: fetcher });
      const client = new Client({ name: "kula-app-kit", version: "0.1.0" }, { jsonSchemaValidator: new CfWorkerJsonSchemaValidator() });
      this.client = client.connect(transport).then(() => client);
      this.client.catch(() => {
        this.client = undefined;
      });
    }
    return this.client;
  }

  private failure(e: unknown): Error {
    if (e instanceof KulaSignedOut || e instanceof KulaToolError) return e;
    const code = e instanceof StreamableHTTPError ? e.code : this.status;
    if (code === 401) return new KulaSignedOut();
    if (code === 403) return new KulaNotAllowed();
    return e instanceof KulaUnavailable ? e : new KulaUnavailable();
  }

  /** Calls one of Kula's tools; its structured answer, or a KulaToolError in Kula's words. */
  async call<T = unknown>(tool: string, args: Record<string, unknown> = {}): Promise<T> {
    let result: Awaited<ReturnType<Client["callTool"]>>;
    try {
      const client = await this.connect();
      result = await client.callTool({ name: tool, arguments: args });
    } catch (e) {
      throw this.failure(e);
    }
    if (result.isError) {
      const sc = result.structuredContent as { code?: string; message?: string } | undefined;
      const text = (result.content as { type: string; text?: string }[] | undefined)?.find((c) => c.type === "text")?.text ?? "";
      throw new KulaToolError(sc?.code ?? "refused", sc?.message ?? text ?? "Kula refused that.");
    }
    if (result.structuredContent !== undefined) return result.structuredContent as T;
    const text = (result.content as { type: string; text?: string }[] | undefined)?.find((c) => c.type === "text")?.text;
    return (text ? JSON.parse(text) : undefined) as T;
  }

  /** The tools Kula offers this person through this app. */
  async tools(): Promise<string[]> {
    try {
      const client = await this.connect();
      return (await client.listTools()).tools.map((t) => t.name);
    } catch (e) {
      throw this.failure(e);
    }
  }

  async close(): Promise<void> {
    const c = this.client;
    this.client = undefined;
    if (c) await (await c).close().catch(() => undefined);
  }

  /** Who is signed in, and what they hold. */
  me(): Promise<KulaMe> {
    return this.call<KulaMe>("kula_me");
  }

  async locations(): Promise<KulaLocation[]> {
    return (await this.call<{ locations: KulaLocation[] }>("kula_locations")).locations;
  }

  /** Where each of the studio's clubs is. Kula offers it to managers and above, when the owner gave the app `kula.clubs`. */
  clubs(): Promise<KulaClubs> {
    return this.call<KulaClubs>("kula_clubs");
  }

  /** The owner's (or an admin's) word on where a club is; answers the clubs as they now are. */
  placeClub(id: string, placing: ClubPlacing): Promise<KulaClubs> {
    return this.call<KulaClubs>("kula_club_place", { club_id: id, ...placing });
  }

  /**
   * The owner's (or an admin's) word that a club is one of the studio's
   * locations: Kula makes a location of its name, which `locations()` then
   * names. A club already listed is left as it is. Answers the clubs as they
   * now are, each with `listed`.
   */
  listClub(listing: ClubListing): Promise<KulaClubs> {
    return this.call<KulaClubs>("kula_club_site", listing);
  }

  /**
   * What a make and model is: its description, manual and videos, when the owner
   * gave the app `kula.product`. Kula answers what the studio already has, or
   * searches the web on the studio's monthly allowance, which takes up to a
   * minute: `pending` means ask again. Never send a serial number or a person's name.
   */
  product(ask: { make: string; model?: string; name?: string }): Promise<KulaProductAnswer> {
    return this.call<KulaProductAnswer>("kula_product", { ...ask });
  }

  /**
   * Asks Kula's AI, when the owner gave the app `kula.complete`. Kula asks the
   * model on its own side: the app holds no key. Put everything the AI needs
   * in the prompt (at most 18,000 characters); it sees nothing else of the
   * studio or the app. Each ask uses the studio's monthly AI allowance, and an
   * app may spend at most A$20 of it a month: past that it is refused
   * `app_month_used` (the studio's month used: `studio_month_used`). A sign-in
   * that can only look is refused `read_only`. Never send a password, a card
   * number or anything secret.
   */
  complete(prompt: string): Promise<KulaCompletion> {
    return this.call<KulaCompletion>("kula_complete", { prompt });
  }

  /**
   * Runs one of the app's saved queries (`queries` in the manifest) and
   * answers its rows. It sends the query's id and values, never text: Kula
   * runs the text the studio's owner or an Admin approved, read only, at the
   * level approved for it. Values are checked against the query's
   * declarations (a date as YYYY-MM-DD). `fresh` reads again rather than
   * answer from the last few minutes' read.
   */
  query<T = Record<string, unknown>>(id: string, params?: Record<string, unknown>, opts: { fresh?: boolean } = {}): Promise<KulaQueryResult<T>> {
    return this.call<KulaQueryResult<T>>("kula_query", { id, ...(params ? { params } : {}), ...(opts.fresh ? { fresh: true } : {}) });
  }

  /**
   * Calls one of Kula Intelligence's tools the app names in `kula_tools`, as
   * the signed-in person sees it in KI (their own access, read only): KI's own
   * arguments and answer.
   */
  ki<T = unknown>(tool: string, args: Record<string, unknown> = {}): Promise<T> {
    return this.call<T>(tool, args);
  }

  /**
   * Every teacher's classes between two dates (YYYY-MM-DD, inclusive, in the
   * studio's time zone; at most 31 days), each with who taught it and how many
   * attended. Needs `get_teacher_performance` in `kula_tools`, and an owner's
   * or an Admin's access in KI.
   */
  taughtClasses(from: string, to: string, opts: { includeSubs?: boolean } = {}): Promise<KulaTaughtClasses> {
    return this.ki<KulaTaughtClasses>("get_teacher_performance", { from, to, all_teachers: true, max_rows: 2000, include_subs: !!opts.includeSubs });
  }

  /** One collection's records. */
  records<T = Record<string, unknown>>(collection: string) {
    return {
      put: async (data: T, opts: PutOptions = {}): Promise<KulaRecord<T>> => {
        const r = await this.call<{ record: KulaRecord<T> }>("app_records_put", {
          collection,
          data,
          ...(opts.id ? { id: opts.id } : {}),
          ...(opts.ifVersion !== undefined ? { if_version: opts.ifVersion } : {}),
          ...(opts.clientRef ? { client_ref: opts.clientRef } : {}),
        });
        return r.record;
      },
      get: async (id: string): Promise<KulaRecord<T>> => (await this.call<{ record: KulaRecord<T> }>("app_records_get", { collection, id })).record,
      list: (q: { where?: Record<string, string | number | boolean>; after?: string; limit?: number } = {}): Promise<KulaPage<T>> =>
        this.call<KulaPage<T>>("app_records_list", { collection, ...q }),
      delete: async (id: string, ifVersion?: number): Promise<void> => {
        await this.call("app_records_delete", { collection, id, ...(ifVersion !== undefined ? { if_version: ifVersion } : {}) });
      },
      /**
       * Walks an append-only collection's hash chain (`app_records_verify`),
       * at most 100,000 records: `head` is the fingerprint an evidence pack prints.
       */
      verify: (range: { fromSeq?: number; toSeq?: number } = {}): Promise<ChainCheck> =>
        this.call<ChainCheck>("app_records_verify", {
          collection,
          ...(range.fromSeq !== undefined ? { from_seq: range.fromSeq } : {}),
          ...(range.toSeq !== undefined ? { to_seq: range.toSeq } : {}),
        }),
    };
  }

  /** Up to 50 puts and deletes that land together or not at all. */
  async batch<T = Record<string, unknown>>(ops: BatchOp<T>[]): Promise<{ record?: KulaRecord<T>; deleted?: string; replayed?: boolean }[]> {
    return (await this.call<{ results: { record?: KulaRecord<T>; deleted?: string; replayed?: boolean }[] }>("app_records_batch", { ops })).results;
  }

  readonly files = {
    put: async (f: { name: string; contentType: string; bytes: Uint8Array; takenAt?: Date; place?: { lat: number; lng: number }; clientRef?: string }): Promise<KulaFile> =>
      (
        await this.call<{ file: KulaFile }>("app_files_put", {
          name: f.name,
          content_type: f.contentType,
          data_base64: toBase64(f.bytes),
          ...(f.takenAt ? { taken_at: f.takenAt.toISOString() } : {}),
          ...(f.place ? { place: f.place } : {}),
          ...(f.clientRef ? { client_ref: f.clientRef } : {}),
        })
      ).file,
    get: async (id: string): Promise<{ file: KulaFile; bytes: Uint8Array }> => {
      const r = await this.call<{ file: KulaFile; data_base64: string }>("app_files_get", { id });
      return { file: r.file, bytes: fromBase64(r.data_base64) };
    },
    delete: async (id: string): Promise<void> => {
      await this.call("app_files_delete", { id });
    },
  };

  /** What Kula handed over, by the id the website was opened with (`?kula_handoff=`). */
  async handoff(id: string): Promise<KulaHandoff> {
    const r = await this.call<{ handoff?: Omit<KulaHandoff, "made_by">; made_by?: string }>("app_handoff_get", { id });
    const h = r?.handoff;
    // Kula's answer, checked for its shape before an app reads it.
    if (!h || typeof h !== "object" || typeof h.id !== "string" || typeof h.action !== "string" || !Array.isArray(h.file_ids) || typeof h.fields !== "object" || h.fields === null) {
      throw new KulaUnavailable("Kula's answer about that hand-over was not one the kit can read.");
    }
    return { ...h, made_by: typeof r.made_by === "string" ? r.made_by : "" };
  }

  /**
   * Asking the signed-in person to approve a batch with Face ID on their
   * phone, and where it is. Needs `xero.bills` in the manifest's functions,
   * and an owner's or an Admin's sign-in.
   */
  readonly approvals = {
    /** Asks: one line per bill. Kula tells their phone. Approved, it may send for five minutes. */
    ask: (batch: { title?: string; lines: ApprovalLine[] }): Promise<KulaApprovalAsked> =>
      this.call<KulaApprovalAsked>("kula_approval_ask", { ...(batch.title ? { title: batch.title } : {}), lines: batch.lines }),
    get: (id: string): Promise<KulaApproval> => this.call<KulaApproval>("kula_approval", { approval_id: id }),
    /**
     * Asks again every `everyMs` until it is no longer pending, or `timeoutMs`
     * has passed (then answers it pending).
     */
    wait: async (id: string, o: { everyMs?: number; timeoutMs?: number; signal?: AbortSignal } = {}): Promise<KulaApproval> => {
      const every = o.everyMs ?? 2000;
      const until = Date.now() + (o.timeoutMs ?? 5 * 60 * 1000);
      for (;;) {
        const a = await this.call<KulaApproval>("kula_approval", { approval_id: id });
        if (a.status !== "pending" || Date.now() + every > until || o.signal?.aborted) return a;
        await new Promise((r) => setTimeout(r, every));
      }
    },
  };

  /**
   * A Xero company the studio connected (`siteId`: its tenant id): bills
   * Awaiting payment, and the contacts they are for. Reading needs
   * `xero.contacts` (and `xero.employees` for its payroll employees);
   * writing needs `xero.bills` and an approved batch that
   * names each one. Owners and Admins only; Kula's switch for the business
   * must be on.
   */
  readonly xero = {
    setup: (siteId: string): Promise<KulaXeroSetup> => this.call<KulaXeroSetup>("kula_xero_setup", { site_id: siteId }),
    contacts: async (siteId: string, people: XeroPerson[]): Promise<XeroMatch[]> =>
      (await this.call<{ matches: XeroMatch[] }>("kula_xero_contacts", { site_id: siteId, people })).matches,
    /**
     * As `contacts`, among the contacts the business billed before on
     * `accounts` (1 to 10 account codes): Kula reads the last half year of
     * approved and paid bills. Several ABN or name matches are narrowed to
     * the payees among them; a person not otherwise found is looked for among
     * the payees by first and last name in any order (`past_bills`). `payees`
     * is every contact billed on the accounts, for a person to choose from
     * rather than make a new contact. Needs `xero.contacts`. Reads only.
     */
    contactsPaid: async (siteId: string, people: XeroPerson[], accounts: string[]): Promise<XeroPaidMatches> => {
      const out = await this.call<{ matches: XeroMatch[]; payees?: XeroContact[] }>("kula_xero_contacts", { site_id: siteId, people, accounts });
      return { matches: out.matches, payees: out.payees ?? [] };
    },
    /**
     * Who among `people` (1 to 300) is an employee in the company's Xero
     * Payroll, by email first, else by name: each one's id, name and status,
     * nothing else. Needs `xero.employees`. Reads only.
     */
    employees: async (siteId: string, people: XeroEmployeePerson[]): Promise<XeroEmployeeMatch[]> =>
      (await this.call<{ matches: XeroEmployeeMatch[] }>("kula_xero_employees", { site_id: siteId, people })).matches,
    /**
     * The bills to one contact over the last `months` (1 to 24, default 12),
     * newest first: number, dates, status, total, amount due and paid, the
     * day paid in full, and the accounts. Needs `xero.contacts`. Reads only.
     */
    billsOf: (siteId: string, contactId: string, months?: number): Promise<XeroContactBills> =>
      this.call<XeroContactBills>("kula_xero_contact_bills", { site_id: siteId, contact_id: contactId, ...(months ? { months } : {}) }),
    /**
     * One payroll employee's super on each posted pay run over the last
     * `months` (1 to 24, default 12), newest first. Refused
     * `payruns_scope_missing` until the company's payroll sign-in is made
     * again (Kula asks Xero for pay runs from 13 Dec 2026). Needs
     * `xero.employees`. Reads only.
     */
    superOf: (siteId: string, employeeId: string, months?: number): Promise<XeroEmployeeSuper> =>
      this.call<XeroEmployeeSuper>("kula_xero_employee_super", { site_id: siteId, employee_id: employeeId, ...(months ? { months } : {}) }),
    /** Makes a missing contact with a name, and an ABN and an email if given: the line `ref` must name it as its contact. */
    addContact: (
      approvalId: string,
      siteId: string,
      ref: string,
      c: { name: string; firstName?: string; lastName?: string; email?: string; abn?: string },
    ): Promise<XeroContactResult> =>
      this.call<XeroContactResult>("kula_xero_contact_create", {
        approval_id: approvalId,
        site_id: siteId,
        ref,
        name: c.name,
        ...(c.firstName ? { first_name: c.firstName } : {}),
        ...(c.lastName ? { last_name: c.lastName } : {}),
        ...(c.email ? { email: c.email } : {}),
        ...(c.abn ? { abn: c.abn } : {}),
      }),
    /** Puts one bill in Xero, Awaiting payment. The same number again answers `exists`; nothing is ever changed. */
    bill: (approvalId: string, siteId: string, b: XeroBillAsk): Promise<XeroBillResult> =>
      this.call<XeroBillResult>("kula_xero_bill", {
        approval_id: approvalId,
        site_id: siteId,
        contact_id: b.contactId,
        number: b.number,
        date: b.date,
        due_date: b.dueDate,
        lines: b.lines,
        total_cents: b.totalCents,
      }),
    /** Attaches a PDF or an XML (3 MB at most) to a bill this app made, once per file name. */
    attach: async (
      approvalId: string,
      siteId: string,
      f: { number: string; billId: string; fileName: string; contentType: "application/pdf" | "application/xml"; bytes: Uint8Array },
    ): Promise<"created" | "exists"> =>
      (
        await this.call<{ status: "created" | "exists" }>("kula_xero_bill_file", {
          approval_id: approvalId,
          site_id: siteId,
          number: f.number,
          bill_id: f.billId,
          file_name: f.fileName,
          content_type: f.contentType,
          content_base64: toBase64(f.bytes),
        })
      ).status,
  };

  /**
   * The studio's people by name and their id in this app, in pages (needs
   * `people.directory`). No phone, email or photo. A look-only sign-in is
   * never a person of its own: its person is listed once.
   */
  people(q: { site?: string; role?: string; label?: string; q?: string; after?: string; limit?: number } = {}): Promise<KulaPeoplePage> {
    return this.call<KulaPeoplePage>("kula_people", { ...q });
  }

  /** Every page of `people()`, together. */
  async everyone(q: { site?: string; role?: string; label?: string; q?: string } = {}): Promise<KulaDirectoryPerson[]> {
    const out: KulaDirectoryPerson[] = [];
    let after = "";
    for (let i = 0; i < 1000; i++) {
      const page = await this.people({ ...q, limit: 200, ...(after ? { after } : {}) });
      out.push(...page.people);
      if (!page.next) break;
      after = page.next;
    }
    return out;
  }

  /** The Inbox channels this person may see, to post a card to (needs `people.directory`). */
  async channels(): Promise<KulaChannel[]> {
    return (await this.call<{ channels: KulaChannel[] }>("kula_channels")).channels;
  }

  /**
   * Cards in people's Inbox. `post`, `update`, `withdraw` and `get` need
   * `inbox.cards` (and its permission in `function_permissions`); `events`
   * needs `inbox.card_events`; `remind` needs `inbox.remind`. Writes are
   * refused to a look-only sign-in.
   */
  readonly cards = {
    post: (p: KulaCardPost): Promise<KulaCardPosted> => this.call<KulaCardPosted>("kula_card_post", { ...p }),
    /** Replaces the card's words in place (version rises); moves no thread and tells nobody. Once a minute, 200 in all. */
    update: async (cardId: string, card: KulaCardWords, ifVersion?: number): Promise<KulaCard> =>
      (await this.call<{ card: KulaCard }>("kula_card_update", { card_id: cardId, card, ...(ifVersion !== undefined ? { if_version: ifVersion } : {}) })).card,
    /** Withdraws it: the line given (80; "Withdrawn by <app>" when none), and its reminders stop. */
    withdraw: async (cardId: string, line?: string): Promise<KulaCard> =>
      (await this.call<{ card: KulaCard }>("kula_card_withdraw", { card_id: cardId, ...(line ? { line } : {}) })).card,
    get: (cardId: string): Promise<KulaCardCounts> => this.call<KulaCardCounts>("kula_card_get", { card_id: cardId }),
    /** What people did with the app's cards, oldest first; pass `next` as `after`. */
    events: (q: { after?: string; cardId?: string; limit?: number } = {}): Promise<KulaCardEvents> =>
      this.call<KulaCardEvents>("kula_card_events", { ...(q.after ? { after: q.after } : {}), ...(q.cardId ? { card_id: q.cardId } : {}), ...(q.limit ? { limit: q.limit } : {}) }),
    /** One reminder now, from a person's tap, to those given (else everyone it reached) who have not pressed. Once a day per person. */
    remind: (cardId: string, o: { people?: string[]; words?: string } = {}): Promise<{ reminded: number; skipped: number }> =>
      this.call<{ reminded: number; skipped: number }>("kula_card_remind", { card_id: cardId, ...(o.people ? { people: o.people } : {}), ...(o.words ? { words: o.words } : {}) }),
  };

  /**
   * Email from "<Studio> via Kula", the signed-in person as reply-to (needs
   * `mail.send`; the owner and admins only, not a look-only sign-in). 20 a day.
   */
  readonly mail = {
    send: (m: KulaMail): Promise<KulaMailSent> => this.call<KulaMailSent>("kula_mail_send", { to: m.to, subject: m.subject, words: m.words, ...(m.files?.length ? { files: m.files } : {}) }),
  };

  readonly jobs = {
    add: (args: Record<string, unknown>) => this.call("jobs_add", args),
    cancel: (args: Record<string, unknown>) => this.call("jobs_cancel", args),
    listOwn: (args: Record<string, unknown> = {}) => this.call("jobs_list_own", args),
    events: (args: Record<string, unknown> = {}) => this.call("jobs_events", args),
  };
}
