# @kula/app-kit

Plug a product's website into Kula, on Cloudflare Workers. People sign in with
Kula, approving on their own Kula app, and your app reaches Kula only through
the app connection, an MCP server, as the signed-in person. Kula keeps your
app's records and files in the studio's own database.

The contract this kit implements is [`docs/CONTRACT.md`](docs/CONTRACT.md).

## What it does for you

- **Your manifest**, checked the way Kula checks it when your Worker starts, and
  served at `/kula/install`: the install link an owner pastes on the console's
  Apps page (`https://your-app.example/kula/install`). Kula reads it as JSON; a
  person who opens it in a browser gets a short page saying what it is for.
  `/kula/app.json` answers the same manifest.
- **Your OAuth client document**, at the path of your `client_id`.
- **Sign-in with Kula**: OAuth 2.1 with PKCE (S256), at `/auth/login`,
  `/auth/callback` and `/auth/logout`, including a sign-in the Kula app starts
  when it opens your website (see [Signing in](#signing-in)).
- **Sessions.** The browser holds one HttpOnly cookie naming its session. The
  person's tokens live in a Durable Object (`KulaSession`), never in the
  browser. It refreshes a lapsing token once, however many requests ask at
  the same moment, and forgets a session unused for 31 days.
- **The managed MCP connection**: typed helpers for `kula_me`,
  `kula_locations`, records, files and jobs. Kula's refusals become errors you
  can act on.
- **A stand-in Kula** (`@kula/app-kit/testing`) for your own tests. It plays
  Kula's sign-in server and app connection in memory, with Kula's rules.

## Use it

```ts
// src/worker.ts
import { createKula, KulaSession, KulaSignedOut, KulaToolError, type KulaEnv } from "@kula/app-kit";
import manifest from "./kula-app.json";

const kula = createKula({
  manifest,
  issuer: "https://kula.example",                // Kula's sign-in server (Kula gives you its address)
  connection: "https://kula.example/apps/mcp",  // Kula's app connection
});

export { KulaSession };

export default {
  async fetch(request: Request, env: KulaEnv) {
    const own = await kula.handle(request, env); // /kula/install, client document, /auth/*
    if (own) return own;

    const person = await kula.person(request, env);
    if (!person) return kula.signIn(request, env, new URL(request.url).pathname);

    try {
      const me = await person.connection.me();
      const machines = await person.connection.records("machines").list({ where: { location: "northside" } });
      return Response.json({ me, machines });
    } catch (e) {
      if (e instanceof KulaSignedOut) return kula.signIn(request, env);
      if (e instanceof KulaToolError) return Response.json({ code: e.code, message: e.message }, { status: 409 });
      throw e;
    } finally {
      await person.connection.close();
    }
  },
};
```

```jsonc
// wrangler.jsonc
{
  "name": "machine-log",
  "main": "src/worker.ts",
  "compatibility_date": "2026-10-01",
  "compatibility_flags": ["nodejs_compat"],
  "durable_objects": { "bindings": [{ "name": "KULA_SESSIONS", "class_name": "KulaSession" }] },
  "migrations": [{ "tag": "v1", "new_sqlite_classes": ["KulaSession"] }]
}
```

Your app holds no Kula secret. It needs nothing but the two addresses.

## Signing in

A person signs in one of two ways, and both end at `/auth/callback` with the
session keeping their tokens.

**From your website.** Your page sends them to `/auth/login?return=/where/next`
(or your Worker calls `kula.signIn(request, env, path)`). They go to Kula's
sign-in page, scan its QR with the Kula app or tap Allow on their phone, and
come back to `return`.

**From the Kula app.** A studio's staff open your app from the Apps list in the
Kula app. The phone approves its own sign-in first, then opens

```
<website>/auth/login?iss=<Kula's issuer>&login_hint=<request>.<code>[&target_link_uri=<address on your website>]
```

and the kit carries the hint to Kula's authorize, which sends the browser
straight back signed in, with no QR and no code. This is OpenID Connect's
"third-party initiated login"; your client document names the address Kula
starts it at, as `initiate_login_uri` (`<website>/auth/login`). The kit:

- passes `login_hint` on only when `iss` is exactly the `issuer` you gave
  `createKula`. From any other issuer the hint is dropped and the sign-in is
  the usual one;
- starts a hinted sign-in afresh, in a new session, and forgets the browser's
  earlier one: the person the phone opened it for may not be the person, or
  the studio, signed in before;
- comes back to `target_link_uri` (or `return`) only when it is on your
  website's own origin, and to your home page otherwise;
- never logs the hint, and answers with a bare 302, so no page shows it in its
  address.

A hint Kula will not take (used, expired, another app's) lands on Kula's usual
sign-in page, so the person can still sign in there.

## The connection

| Helper | Kula tool |
|---|---|
| `me()` | `kula_me`: who is signed in (`person.id`, their lasting id in this app, different in every other app: key a person's own data by it), their role, whether they can only look, the studio, the app permissions they hold |
| `locations()` | `kula_locations` (manifest function `kula.locations`) |
| `clubs()` | `kula_clubs` (manifest function `kula.clubs`): where each of the studio's clubs is. Managers and above: ask `tools()` first |
| `product({make, model?, name?})` | `kula_product` (manifest function `kula.product`): what a make and model is, its manual and videos, from the web. `status` `pending` means Kula is still searching: ask again |
| `complete(prompt)` | `kula_complete` (manifest function `kula.complete`): ask Kula's AI, answered as `{text, cut?}`. Kula calls the model: the app holds no key. Uses the studio's monthly AI allowance, at most A$20 an app a month (`app_month_used`); a look-only sign-in is refused `read_only` |
| `placeClub(id, {how: "checked"} \| {how: "set", position})` | `kula_club_place` (manifest function `kula.club_place`): the owner's or an admin's word on it |
| `listClub({club_id} \| {all: true})` | `kula_club_site` (manifest function `kula.club_site`): the owner's or an admin's word that a club is one of the studio's locations; `locations()` then names it. Answers the clubs, each with `listed` |
| `query(id, params?, { fresh? })` | One of the app's [saved queries](#saved-queries), by id with its values: `{columns, rows, row_count, cached, read_at, level}` |
| `ki(tool, args)` | A [Kula Intelligence tool](#kula-intelligences-tools) the manifest names in `kula_tools`: KI's own arguments and answer, as the signed-in person sees it in KI |
| `taughtClasses(from, to)` | `get_teacher_performance` with `all_teachers`: every teacher's classes between two dates (YYYY-MM-DD, the studio's time zone, at most 31 days), each with `teacher_id`, `teacher_name` and `attendees_count`. An owner's or an Admin's access |
| `records(c).put(data, {id?, ifVersion?, clientRef?})` | `app_records_put` |
| `records(c).get(id)`, `.list({where?, after?, limit?})`, `.delete(id, ifVersion?)` | `app_records_get`, `app_records_list`, `app_records_delete` |
| `batch(ops)` | `app_records_batch`: up to 50 puts and deletes, all or nothing |
| `files.put({name, contentType, bytes, takenAt?, place?, clientRef?})`, `files.get(id)`, `files.delete(id)` | `app_files_*` |
| `handoff(id)` | `app_handoff_get` (manifest `actions`): what Kula handed over, by the id your website was opened with (`?kula_handoff=`) |
| `jobs.add(args)`, `.cancel`, `.listOwn`, `.events` | `jobs_*` |
| `approvals.ask({title?, lines})`, `.get(id)`, `.wait(id, {everyMs?, timeoutMs?})` | `kula_approval_ask`, `kula_approval` (manifest function `xero.bills`): the signed-in person approves a batch with Face ID on their phone. See [Bills to Xero](#bills-to-xero) |
| `xero.setup(siteId)`, `xero.contacts(siteId, people)` | `kula_xero_setup`, `kula_xero_contacts` (manifest function `xero.contacts`): whether a Xero company can take bills, and each person's contacts, by ABN first, else by name |
| `xero.contactsPaid(siteId, people, accounts)` | `kula_xero_contacts` with `accounts` (manifest function `xero.contacts`): the same, among the contacts billed before on those accounts (Kula reads the last half year of bills). Several matches are narrowed to past payees; a person not otherwise found is looked for among the payees by first and last name in any order (`past_bills`, to confirm); `payees` lists every contact billed on the accounts, latest first. Needs Kula from Dec 2026 |
| `xero.employees(siteId, people)` | `kula_xero_employees` (manifest function `xero.employees`): who among the people (1 to 300; key, name, email) is an employee in the company's Xero Payroll, by email first, else by name, else by first and last name in any order (`loose`, to confirm), each with their id, name and status only. Reads only; the owner and admins only; Kula's bills switch for the business |
| `xero.billsOf(siteId, contactId, months?)` | `kula_xero_contact_bills` (manifest function `xero.contacts`): the bills to one contact over the last 1 to 24 months (12 by default), newest first: number, dates, status, total, amount due and paid, the day paid in full, the accounts. Reads only. Needs Kula from 14 Dec 2026 |
| `xero.superOf(siteId, employeeId, months?)` | `kula_xero_employee_super` (manifest function `xero.employees`): one payroll employee's wages and super on each posted pay run over the last 1 to 24 months, newest first. Xero says each payslip's super, not when the fund was paid. Refused `payruns_scope_missing` until the company's payroll sign-in is made again. Reads only. Needs Kula from 14 Dec 2026 |
| `xero.addContact(approvalId, siteId, ref, {name, abn?, email?})`, `xero.bill(approvalId, siteId, bill)`, `xero.attach(approvalId, siteId, file)` | `kula_xero_contact_create`, `kula_xero_bill`, `kula_xero_bill_file` (manifest function `xero.bills`): writes an approved batch names |
| `people({site?, role?, label?, q?, after?, limit?})`, `everyone(q?)` | `kula_people` (manifest function `people.directory`): the studio's people by name and their id in this app (`kp_…`, the same as their `me().person.id`), role, sites and labels; no phone, email or photo. `everyone` reads every page |
| `channels()` | `kula_channels` (`people.directory`): the Inbox channels this person may see, to post a card to |
| `cards.post({to, card, urgent?, reminders?, client_ref?})` | `kula_card_post` (`inbox.cards`, with its permission in `function_permissions`): a card in people's Inbox, to `{channel}` or `{audience: {sites, roles, labels, people}}`. Kula sends the `reminders`, so the app needs no background job |
| `cards.update(id, card, ifVersion?)`, `cards.withdraw(id, line?)`, `cards.get(id)` | `kula_card_update`, `kula_card_withdraw`, `kula_card_get` (`inbox.cards`): change it in place (once a minute), withdraw it, read it and its counts |
| `cards.events({after?, cardId?, limit?})` | `kula_card_events` (`inbox.card_events`): what people did with the cards, oldest first; pass `next` as `after` |
| `cards.remind(id, {people?, words?})` | `kula_card_remind` (`inbox.remind`, with its permission): one reminder now to those who have not pressed, once a day each |
| `mail.send({to, subject, words, files?})` | `kula_mail_send` (`mail.send`): one email from "<Studio> via Kula", the person as reply-to, the app's own files attached. The owner and admins only, not a look-only sign-in |
| `records(c).verify({fromSeq?, toSeq?})` | `app_records_verify`: walks an `append_only` collection's chain. Its records carry `seq` and `chain`; a change or a delete is refused `append_only`. `chainOf` and `verifyChain` work the same chain out from records an app holds |
| `call(tool, args)` | any tool, by name |
| `tools()` | what this person may use |

Errors:

| Error | When | What you do |
|---|---|---|
| `KulaToolError` (`code`, `message`) | `not_permitted`, `read_only`, `conflict`, `not_found`, `invalid`, `cap_reached`, `rate_limited`, `append_only`, `withdrawn`; for bills, `bills_not_switched_on`, `not_approved`, `approval_stale`, `not_in_batch`, `already_sent`, `too_many`, `approval_not_found`, `refused` | Show the message, or hide what the person cannot do. |
| `KulaSignedOut` | Kula ended the sign-in | Send them to sign in. |
| `KulaNotAllowed` | The studio removed the app, or the person's role holds none of its permissions | Sign them out and say so. |
| `KulaUnavailable` | Kula could not be reached | Try again. |

## Bills to Xero

An app can put bills in a Xero company the studio connected, **Awaiting
payment**, never paid, changed or voided. It needs `xero.contacts` and
`xero.bills` in its functions, an owner's or an Admin's sign-in, and Kula's
switch for bills on for the business. Nothing is written until the person
approves the batch with Face ID on their phone:

```ts
const c = person.connection;
if (!(await c.xero.setup(site)).ready) return; // say what to reconnect
const matches = await c.xero.contacts(site, payees.map((p) => ({ key: p.id, name: p.name, abn: p.abn })));

const asked = await c.approvals.ask({
  title: "Contractor invoices, fortnight to 6 Dec",
  lines: invoices.map((i) => ({ ref: i.number, words: `${i.payee}, week ending ${i.week}`, cents: i.cents, contact: i.newContact })),
});
// show asked.said: their phone has been asked
const a = await c.approvals.wait(asked.approval_id);
if (a.status !== "approved") return;

// within five minutes of the approval:
for (const i of invoices) {
  const contactId = i.contactId ?? (await c.xero.addContact(asked.approval_id, site, i.number, { name: i.newContact, abn: i.abn })).contact.contact_id;
  const b = await c.xero.bill(asked.approval_id, site, { contactId, number: i.number, date, dueDate, lines: i.lines, totalCents: i.cents });
  await c.xero.attach(asked.approval_id, site, { number: i.number, billId: b.bill.bill_id, fileName: i.number + ".pdf", contentType: "application/pdf", bytes: i.pdf });
}
```

- Each bill must be a line of the approved batch, by number (`ref`), for the
  same total. A contact is made only for the line that names it.
- An approval lasts five minutes on the phone, and may send for five minutes
  after it is given (`usable_until`); then ask again.
- Each line sends once per batch. Sending the same number again in a new batch
  answers `exists` and changes nothing in Xero.
- At most five batches wait on a person's phone at once.

The stand-in has it too: give it `xero: { sites }`, and answer for the phone
with `standin.approve(id?)` or `standin.decline(id?)`. `standin.bills` and
`standin.madeContacts` say what was sent.

## Kula Intelligence's tools

The studio's booking system and books are already read by its Kula
Intelligence. An app reads the studio's own data through KI's tools rather
than asking for a new function: name each in `kula_tools` with the permission
a person needs.

```ts
kula_tools: [{ tool: "get_teacher_performance", permission: "reports" }],
```

The owner approves them at install. Kula calls KI as the signed-in person,
at their own access and read only, and the app's token never reaches KI. Only
`KI_TOOLS` may be named: `get_teacher_performance` and `entity_lookup`.

## Saved queries

When no KI tool answers what the app needs, the app carries its own SQL: up
to 20 saved queries, each one read-only statement over the studio's guarded
views. The owner (or an Admin) approves each with the app; Kula keeps the text
it approved and runs only that, read only, at the level approved for it:
analytics (figures), operations (names and contact details) or admin, never
above. The app sends an id and values, never text, so nobody can change what
it reads after the approval. (The rules: [`docs/CONTRACT.md`](docs/CONTRACT.md#saved-queries).)

Keep each in `queries/<id>.sql`, a header and then the statement:

```sql
/* kula
{ "title": "Sales by rep", "permission": "reports",
  "params": [{ "name": "from", "type": "date" },
             { "name": "to", "type": "date", "after": "from", "max_days": 366 }],
  "sample": { "from": "2026-11-01", "to": "2026-11-30" } }
*/
SELECT s.staff_id AS rep, count(*)::int AS sales
  FROM commerce.sale_guarded s
 WHERE s.occurred_at >= {{from}} AND s.occurred_at < {{to}}
 GROUP BY 1
```

- Each value the app sends is `{{name}}` and declared in `params` (types
  `date`, `int`, `number`, `bool`, `text`, `text_list`, `int_list`; optional
  bounds `min`, `max`, `choices`, `max_length`, `max_items`, `after`,
  `max_days`; `optional: true` reads NULL when it is left out). Postgres binds
  it: a value is never SQL.
- Kula fills in `{{today}}`, `{{studio.time_zone}}`, `{{viewer.id}}` (the
  signed-in person's Kula id) and `{{viewer.sites}}` (their sites; NULL for
  every site). Never declare these.
- Write tables as `schema.table_guarded` and name every column with `AS`:
  Kula follows each column to what it shows. Every column the query reads
  counts (answered, joined, filtered, ordered): one only full access sees
  stops the approval.
- `sample` is for the check below only; it never reaches the manifest.

Then:

```sh
npx kula-queries build          # writes src/kula-queries.ts: the list and each query's sha256
npx kula-queries build --verify # in CI: fails when the .sql files changed and build was not run
KULA_MCP_URL=… KULA_MCP_TOKEN=… npx kula-queries check   # asks Kula, as the approval screen will
```

```ts
import { queries } from "./kula-queries";
export const manifest = defineManifest({ ..., queries });

const { rows } = await connection.query<{ rep: string; sales: number }>("sales_by_rep", { from: "2026-11-01", to: "2026-11-30" });
```

`check` needs the dev studio's Kula connector address and an owner's or an
Admin's token for it (keep it out of the repo). For each query Kula answers
whether it can be approved and why not, the level it would run at and what its
holders would see, each column it shows, and a sample run with the header's
sample values (20 rows at most). It fails when one cannot be approved. Kula
saves nothing and approves nothing: the owner approves the app on the
console's Apps page, where the same findings show.

Prove a query's figures with Kula's `execute_query` first.

## Actions and hand-overs

Declare in the manifest what Kula may start in your app:

```ts
actions: [
  {
    id: "report_fault",
    title: "Report a fault",
    summary: "Report a problem with a machine: something broken, damaged or unsafe.",
    permission: "use",
    fields: [{ name: "fault", summary: "What is wrong" }],
    pictures: ["damage_or_hazard", "machine"], // kinds of photo it takes (PICTURES); needs `files`
  },
],
```

When Kula starts one (from a photo in Capture, from Talk, from a skill), it
makes a hand-over and opens your website signed in at `/?kula_handoff=<id>`.
Read it with `connection.handoff(id)`: the action, Kula's words for it, what the
person said, `fields` by your field names, what Kula understood of the photo,
the location, and `file_ids` (the photos, already your files: `files.get`).
Show it filled in; the person confirms. Never act on a hand-over without them.

A field of an action that takes pictures can say what Kula fills it in with from
the photo: `{ name: "make", summary: "Who made it", fill: "make" }`. `FILLS` is
the list: `name`, `make`, `model`, `serial`, `category`, `what`, and `place`
(where the photo was taken, as `"latitude,longitude"`: the photo's own GPS). Kula
gives only what it knows and the owner approved, and never over what the person
said. A text question in a skill takes one the same way (`fill: name`; any but
`place`).

The manifest can also carry up to four `skills` (`{slug, skill}`, the text of a
`SKILL.md` in Kula's skill format) that become the studio's skills when the owner
approves the app: found in Talk, offered in Capture for the photos they name
(`on_picture`), each ending in a hand-over to one of your actions
(`ops_app_handover`). `defineManifest` checks their shape; Kula reads them fully
when the owner reads the install link.

## Test your app

```ts
import { StandInKula } from "@kula/app-kit/testing";

export const standin = new StandInKula({
  manifest,
  people: [{ id: "sam", name: "Sam Lee", role: "manager" }, { id: "mel", name: "Mel Park", role: "staff" }],
});
const kula = createKula({ manifest, issuer: standin.issuer, connection: standin.connection, fetch: standin.fetch });

// What KI answers for each tool in kula_tools (throw KIRefusal to refuse as KI does):
//   new StandInKula({ ..., ki: { get_teacher_performance: (args, person) => ({ rows: [...] }) } })
standin.kiCalls;          // each KI tool called, with its arguments and who called it
// What each saved query answers (its rows; throw KIRefusal to refuse as Kula does):
//   new StandInKula({ ..., queries: { sales_by_rep: (params, person) => [{ rep: "t1", sales: 4 }] } })
standin.queryCalls;       // each saved query run, with its values and who ran it
standin.signInAs("sam"); // the next sign-in is Sam's, as if Sam allowed it on their phone
standin.signInAs("sam", { lookOnly: true }); // a sign-in of Sam's that can only look
const c = standin.connectAs("sam");          // a KulaConnection as Sam, no browser
standin.deliver(cardId, "mel"); standin.read(cardId, "mel"); standin.press(cardId, "mel", "ack"); // as Mel's phone would
standin.advance(60_000);  // the clock cards and emails go by moves on a minute
standin.cards; standin.cardEvents; standin.reminded; standin.mails; // what Kula keeps
// The studio's channels (default: Everyone, and one for each location):
//   new StandInKula({ ..., channels: [{ id: "th_front", title: "Front desk", audience: { labels: ["lb_front"] } }] })
// The studio kula_me gives; give two studios different ids to test that your app keeps them apart:
//   new StandInKula({ ..., studio: { name: "Acme", time_zone: "Australia/Melbourne", id: "kw_b", region: "eu" } })
standin.expireAccess();  // every access token lapses now
standin.installed = false; // the studio removes the app
standin.loginHints;        // the login_hint each authorize was sent (null for none), oldest first
await standin.handOver({ person: "mel", action: "report_fault", fields: { fault: "Belt torn" }, photos: [...] }); // → its id
```

`test/` here is a worked example: a small app on the kit, and its tests in the
Workers runtime (`pnpm test`).

## Develop the kit

```bash
pnpm install
pnpm test
pnpm type-check
```

`test/manifest-cases.json` is Kula's word on about a thousand manifests: which
it accepts, and how it reads them. Kula's own tests write it from its parser,
and `test/manifest-cases.test.ts` holds `defineManifest` to every case. When one
fails, the kit is wrong: never edit the file. When Kula's rules change, a new
copy comes with the change, and the test names its sha256.

## Licence

Apache License 2.0: see [`LICENSE`](LICENSE).
