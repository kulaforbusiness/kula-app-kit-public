// A small app built on the kit, a studio's machine log: it signs people in with
// (the stand-in) Kula and reaches Kula only through the app connection.

import { createKula, KulaNotAllowed, KulaSession, KulaSignedOut, KulaToolError, type KulaEnv, type Manifest } from "../src/index";
import { KIRefusal, StandInKula } from "../src/testing/index";

const ago = (days: number) => new Date(Date.now() - days * 864e5).toISOString().slice(0, 10);

export const manifest: Manifest = {
  kula_app: 2,
  app_id: "machine-log",
  name: "Machine Log",
  summary: "The studio's machines, their faults and their servicing.",
  website: "https://machine-log.example",
  client_id: "https://machine-log.example/kula/client.json",
  sign_in: "tap",
  permissions: [
    { name: "use", summary: "See the machines and report a fault", roles: ["staff", "manager", "admin"] },
    { name: "manage", summary: "Add, change and retire machines", roles: ["manager", "admin"] },
  ],
  collections: [
    { name: "machines", read: "use", write: "manage", search: ["location", "kind"], unique: ["location", "serial"] },
    { name: "faults", read: "use", write: "use", search: ["machine", "status"] },
  ],
  files: { read: "use", write: "use" },
  functions: ["kula.locations", "kula.clubs", "kula.club_place", "kula.club_site", "kula.product", "kula.complete", "jobs.add", "xero.contacts", "xero.bills", "xero.employees"],
  kula_tools: [
    { tool: "get_teacher_performance", permission: "manage" },
    { tool: "entity_lookup", permission: "use" },
  ],
  queries: [
    {
      id: "faults_by_kind",
      title: "Faults by kind of machine",
      permission: "manage",
      sql: "SELECT e.kind AS kind, count(*)::int AS faults FROM ops.fault_guarded e WHERE e.reported_on >= {{from}} AND e.reported_on <= {{to}} GROUP BY 1",
      params: [
        { name: "from", type: "date" },
        { name: "to", type: "date", after: "from", max_days: 366 },
      ],
      max_rows: 2,
    },
    { id: "my_faults", title: "Faults I reported", permission: "use", sql: "SELECT count(*)::int AS n FROM ops.fault_guarded e WHERE e.reported_by = {{viewer.id}}" },
  ],
  actions: [
    {
      id: "report_fault",
      title: "Report a fault",
      summary: "Report a problem with a machine: something broken, damaged or unsafe.",
      permission: "use",
      fields: [
        { name: "fault", summary: "What is wrong" },
        { name: "severity", summary: "minor, major or safety" },
      ],
      pictures: ["damage_or_hazard", "machine"],
    },
  ],
};

export const standin = new StandInKula({
  manifest,
  people: [
    { id: "sam", name: "Sam Lee", role: "manager" },
    { id: "mel", name: "Mel Park", role: "staff", locations: ["northside"] },
    { id: "owen", name: "Owen Owner", role: "owner" },
    { id: "olive", name: "Olive Owner", role: "owner", readOnly: true },
    { id: "bill", name: "Bill Books", role: "billing" },
  ],
  locations: [
    { code: "northside", name: "Acme Fitness Northside" },
    { code: "bayside", name: "Acme Fitness Bayside" },
  ],
  products: {
    "life fitness|evt-ev24-ttnxe-01": {
      pending: 1, name: "Symbio Runner", what: "a commercial treadmill", description: "A commercial treadmill.", sure: true,
      source_url: "https://www.lifefitness.com/symbio", source_site: "lifefitness.com",
      manual: { title: "Owner's manual", url: "https://www.lifefitness.com/symbio.pdf", site: "lifefitness.com" },
      videos: [{ title: "Belt care", url: "https://www.youtube.com/watch?v=abc", site: "youtube.com", channel: "Life Fitness" }],
    },
  },
  // What KI answers: every teacher's classes for an owner or admin, as KI's
  // own scope gate does; anyone else is refused.
  ki: {
    get_teacher_performance: (args, person) => {
      if (args.all_teachers && person.role !== "owner" && person.role !== "admin") throw new KIRefusal("all_teachers needs an owner's or an Admin's access (admin scope)");
      return { staff_id: "", window_days: 7, from: args.from, to: args.to, all_teachers: true, row_count: 1,
        rows: [{ session_id: "s1", start_time: "2026-11-30T19:00:00Z", class_name: "Vinyasa", attendees_count: 9, teacher_id: "t1", teacher_name: "Ana Reyes" }] };
    },
  },
  // What each saved query answers: the stand-in for the approved text.
  queries: {
    faults_by_kind: (params) => [
      { kind: "treadmill", faults: 4, from: params.from },
      { kind: "rower", faults: 1, from: params.from },
      { kind: "bike", faults: 1, from: params.from },
    ],
  },
  xero: {
    sites: {
      "tenant-books": {
        contacts: [
          { contact_id: "ct-ana", name: "Ana Reyes", abn: "51 824 753 556", email: "ana@example.test", last_billed: "2026-12-07" },
          { contact_id: "ct-ben", name: "Ben Cho Pilates", last_billed: "2026-11-30" },
        ],
        employees: [
          { employee_id: "em-ana", first_name: "Ana", last_name: "Reyes", email: "Ana@Example.test" },
          { employee_id: "em-ben", first_name: "Ben", last_name: "Cho", email: "ben@work.test" },
          { employee_id: "em-dana", first_name: "Dana Marie", last_name: "Lee" },
        ],
        bills: {
          "ct-ana": [
            { bill_id: "b-2", number: "71226001", date: ago(6), status: "AUTHORISED", total: "401.79", amount_due: "401.79", amount_paid: "0.00", accounts: ["332"] },
            { bill_id: "b-1", number: "301126001", date: ago(13), status: "PAID", total: "120.00", amount_due: "0.00", amount_paid: "120.00", paid_on: ago(5), accounts: ["332"] },
            { bill_id: "b-0", number: "OLD", date: ago(500), status: "PAID", total: "1.00", amount_due: "0.00", amount_paid: "1.00", accounts: ["332"] },
          ],
        },
        super: {
          "em-ana": [{ pay_run_id: "r-1", period_start: ago(14), period_end: ago(8), payment_date: ago(7), wages: "0.00", super: "48.21" }],
        },
      },
      "tenant-old": { lacking: ["accounting.transactions"], noPayRuns: true },
    },
  },
  clubs: [
    { id: "gm-10", name: "Acme Fitness Bayside", street: "12 Example Street", suburb: "Bayside", postcode: "3000", lat: -37.8150, lng: 144.9650 },
    { id: "gm-12", name: "Acme Fitness Hillcrest", street: "1 Sample Road" },
  ],
});

export const kula = createKula({ manifest, issuer: standin.issuer, connection: standin.connection, fetch: standin.fetch });

export { KulaSession };

function failure(e: unknown): Response {
  if (e instanceof KulaToolError) return Response.json({ error: "tool", code: e.code, message: e.message }, { status: 409 });
  if (e instanceof KulaNotAllowed) return Response.json({ error: "not_allowed", message: e.message }, { status: 403 });
  if (e instanceof KulaSignedOut) return Response.json({ error: "signed_out", message: e.message }, { status: 401 });
  return Response.json({ error: "unavailable", message: String(e) }, { status: 502 });
}

export default {
  async fetch(request: Request, env: KulaEnv): Promise<Response> {
    const own = await kula.handle(request, env);
    if (own) return own;
    const url = new URL(request.url);
    const refused = kula.refuseCrossSite(request);
    if (refused) return refused;
    const person = await kula.person(request, env);
    if (!person) return kula.signIn(request, env, url.pathname);
    const c = person.connection;
    try {
      if (url.pathname === "/me") return Response.json(await c.me());
      if (url.pathname === "/run" && request.method === "POST") {
        const b = (await request.json()) as Record<string, any>;
        switch (b.action) {
          case "tools":
            return Response.json(await c.tools());
          case "locations":
            return Response.json(await c.locations());
          case "clubs":
            return Response.json(await c.clubs());
          case "taught":
            return Response.json(await c.taughtClasses(b.from, b.to));
          case "ki":
            return Response.json(await c.ki(b.tool, b.args));
          case "query":
            return Response.json(await c.query(b.id, b.params, { fresh: b.fresh }));
          case "product":
            return Response.json(await c.product(b.ask));
          case "complete":
            return Response.json(await c.complete(b.prompt));
          case "place_club":
            return Response.json(await c.placeClub(b.id, b.placing));
          case "list_club":
            return Response.json(await c.listClub(b.listing));
          case "put":
            return Response.json(await c.records(b.collection).put(b.data, { id: b.id, ifVersion: b.ifVersion, clientRef: b.clientRef }));
          case "get":
            return Response.json(await c.records(b.collection).get(b.id));
          case "list":
            return Response.json(await c.records(b.collection).list({ where: b.where, limit: b.limit, after: b.after }));
          case "delete":
            await c.records(b.collection).delete(b.id, b.ifVersion);
            return Response.json({ ok: true });
          case "batch":
            return Response.json(await c.batch(b.ops));
          case "file":
            return Response.json(await c.files.put({ name: b.name, contentType: b.contentType, bytes: new TextEncoder().encode(b.text), place: b.place }));
          case "file_get": {
            const f = await c.files.get(b.id);
            return Response.json({ file: f.file, text: new TextDecoder().decode(f.bytes) });
          }
          case "handoff": {
            const h = await c.handoff(b.id);
            const photo = h.file_ids[0] ? new TextDecoder().decode((await c.files.get(h.file_ids[0])).bytes) : null;
            return Response.json({ ...h, photo });
          }
          case "xero_setup":
            return Response.json(await c.xero.setup(b.site));
          case "xero_contacts":
            return Response.json(await c.xero.contacts(b.site, b.people));
          case "xero_contacts_paid":
            return Response.json(await c.xero.contactsPaid(b.site, b.people, b.accounts));
          case "xero_bills_of":
            return Response.json(await c.xero.billsOf(b.site, b.contact, b.months));
          case "xero_super_of":
            return Response.json(await c.xero.superOf(b.site, b.employee, b.months));
          case "xero_employees":
            return Response.json(await c.xero.employees(b.site, b.people));
          case "approval_ask":
            return Response.json(await c.approvals.ask({ title: b.title, lines: b.lines }));
          case "approval":
            return Response.json(await c.approvals.get(b.id));
          case "approval_wait":
            return Response.json(await c.approvals.wait(b.id, { everyMs: 5, timeoutMs: b.timeoutMs ?? 50 }));
          case "xero_contact":
            return Response.json(await c.xero.addContact(b.id, b.site, b.ref, b.contact));
          case "xero_bill":
            return Response.json(await c.xero.bill(b.id, b.site, b.bill));
          case "xero_attach":
            return Response.json({
              status: await c.xero.attach(b.id, b.site, { number: b.number, billId: b.billId, fileName: b.fileName, contentType: b.contentType, bytes: new TextEncoder().encode(b.text) }),
            });
          case "job":
            return Response.json(await c.jobs.add({ title: b.title, dedupe_key: b.key }));
        }
      }
      return new Response("not found", { status: 404 });
    } catch (e) {
      // Kula ended the sign-in mid-request: back to signing in.
      if (e instanceof KulaSignedOut) return kula.signIn(request, env, url.pathname);
      return failure(e);
    } finally {
      await c.close();
    }
  },
};
