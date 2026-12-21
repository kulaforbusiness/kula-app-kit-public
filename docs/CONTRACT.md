# Kula apps over MCP

For the developer of a product that plugs into Kula: a website people use on any
computer, whose sign-in, access and data Kula controls. The examples use a
made-up app, Machine Log, at `https://machine-log.example`; the addresses
here are examples too.

The TypeScript kit in this repository (`@kula/app-kit`) implements this
contract. Fields marked *later* are named so nobody builds against a different
shape, and are not served yet.

## The rules

1. **One way in.** Your app reaches Kula only at the **app connection**, an MCP
   server over Streamable HTTP. You are never given a database address, a REST
   route or a Kula secret.
2. **A person, not the app.** Every call carries the token of the person signed
   in to your website. It names the studio, your app and the person, works only
   on the app connection, lives an hour and is refreshed. Your app holds no
   standing Kula credential.
3. **Kula decides access.** People approve a sign-in on their own Kula app on
   their phone: one tap, or Face ID for an app that asks for it. The studio's
   owner (or an admin) installs your app and chooses which roles may use it. Kula checks the
   person's role and your manifest on every call.
4. **Functions are Kula's.** What your app can do in Kula is the tools your
   manifest names and the owner approved. A new function is a new tool Kula
   adds; a changed manifest is approved again by the owner.
5. **Your app's data lives in Kula,** in the studio's own database, apart from
   every other app's: backed up with the studio and removed with it.

An older model (an install code, a `kapp` token,
`POST /v1/embedded/call`), keeps working and is not described here.

## 1. The manifest

Your app serves its manifest as JSON at its **install link**, an https address
the owner (or an admin) pastes on the console's Apps page. Kula reads it and
shows them what you ask for. Nothing is installed by reading it.

Kula reads the link from its own servers: a public https address on the usual
port (443), answered within 6 seconds, a redirect followed only to the same
host. The answer is at most **96 KB**: at most 32 KB for the manifest beside
its skills, and up to four skills of at most 16 KB each.

Keep the link where it is once your app is installed. Each time the owner or an
admin opens the Apps page, Kula reads it again and, when it asks for something
they have not approved (a new action, skill, Kula function or permission, or any
other change), says so on your app's row with a button to review and approve it.
Nothing changes until they do: until then your app has what they approved before.

Kula also reads your link every quarter hour, and puts a card on the owner's Now
when it asks for something new, with what changed line by line. Those lines are
your own words (an action's title, a skill's name, a permission's summary) and
what Kula would fill in from a photo, so write them to be read by an owner.

```json
{
  "kula_app": 2,
  "app_id": "machine-log",
  "name": "Machine Log",
  "summary": "The studio's machines, their faults and their servicing.",
  "website": "https://machine-log.example",
  "client_id": "https://machine-log.example/kula/client.json",
  "sign_in": "tap",
  "permissions": [
    { "name": "use",    "summary": "See the machines and report a fault", "roles": ["staff", "manager", "admin"] },
    { "name": "manage", "summary": "Add, change and retire machines",     "roles": ["manager", "admin"] }
  ],
  "collections": [
    { "name": "machines", "read": "use", "write": "manage", "search": ["location", "kind", "status"], "unique": ["location", "serial"] },
    { "name": "faults",   "read": "use", "write": "use",    "search": ["machine", "status"] }
  ],
  "files": { "read": "use", "write": "use" },
  "functions": ["kula.locations", "jobs.add", "jobs.cancel", "jobs.list_own", "jobs.events"],
  "actions": [
    { "id": "report_fault", "title": "Report a fault", "summary": "Report a problem with a machine: something broken, damaged or unsafe.",
      "permission": "use",
      "fields": [ { "name": "fault", "summary": "What is wrong" }, { "name": "severity", "summary": "minor, major or safety" } ],
      "pictures": ["damage_or_hazard", "machine"] },
    { "id": "add_machine", "title": "Add a machine", "summary": "Add a machine to the register from its serial plate.",
      "permission": "manage",
      "fields": [ { "name": "name", "summary": "What it is called here", "fill": "name" }, { "name": "make", "summary": "Who made it", "fill": "make" },
                  { "name": "model", "summary": "Its model", "fill": "model" }, { "name": "serial", "summary": "Its serial number", "fill": "serial" },
                  { "name": "place", "summary": "Where the photo was taken", "fill": "place" } ],
      "pictures": ["machine_plate", "machine"] }
  ]
}
```

Every field is required unless its rule starts with "Optional". Each holds the
kind of value shown, and Kula refuses the whole manifest for any other kind:
`"files": true` is not an object. An optional field left out, or `null`, is
empty. The most a text may be is counted in characters, an emoji as one.

| Field | Rule |
|---|---|
| `kula_app` | The number `2` for this model. |
| `app_id` | 3 to 40 lowercase letters, digits and hyphens, starting with a letter. The same in every studio. |
| `name`, `summary` | What people see: `name` 1 to 60 characters. `summary`, which is optional, is shown as your words, never as Kula's; at most 300 characters. |
| `website` | Where people use your app: `https://`, an origin with no path. While you test, `http://localhost`, `http://127.0.0.1` or `http://[::1]` (any port) is accepted on Kula's development service, never in production ([Testing on your own machine](#testing-on-your-own-machine)). |
| `client_id` | Your OAuth client: the address of a [Client ID Metadata Document](#client-metadata-document), on the same origin as `website`, with a path and no query. Write the origin the same way in both: a port in one (even `:443`) must be in the other. One client is one app: Kula refuses to install an app whose `client_id` another app already uses. |
| `sign_in` | Optional; `tap` when left out. `tap` (approve on the phone) or `face_id` (approve with Face ID or the phone's passcode). The owner may raise `tap` to `face_id`, never lower it. |
| `permissions` | 1 to 8. `name` is 2 to 24 lowercase letters, digits and underscores, starting with a letter; `summary` 1 to 120 characters. `roles`, a list which may be left out, is the roles you propose for it, from `admin`, `manager`, `staff` and `billing`. The owner may change them at install. **The owner always holds every permission.** |
| `collections` | Optional. Up to 20 kinds of record your app keeps; a `name` is 2 to 40 lowercase letters, digits and underscores, starting with a letter. `read` and `write` each name one of your permissions. `"append_only": true` (optional) keeps every record as it was first written ([Append-only collections](#append-only-collections)). `search` (optional) names up to 8 top-level fields you will filter on; `unique` (optional) names up to 4 fields that together may not repeat within the collection (text compared trimmed and case-blind). A field's name is 1 to 40 lowercase letters, digits and underscores, starting with a letter. A search or unique field's value is text of at most 200 characters, a number, or true or false. |
| `files` | Optional. Present if your app keeps photos or files: an object whose `read` and `write` each name one of your permissions, `{"read": "use", "write": "use"}`. Both are needed. |
| `functions` | Optional. A list of Kula's functions beyond records and files ([below](#functions)). `kula_me` needs no entry. |
| `function_permissions` | Optional, unless `functions` names `inbox.cards` or `inbox.remind`. For each of those it names, the one of your permissions a person needs to use it, `{"inbox.cards": "post", "inbox.remind": "post"}`. No other function takes one. |
| `kula_tools` | Optional. A list of up to 8 of [Kula Intelligence's tools](#kula-intelligences-tools) your app reads the studio's data through, each once: `{tool, permission}`, the permission being the one of yours a person needs to use it. |
| `actions` | Optional. Up to 12 things your app does that Kula may start for a person ([hand-overs](#hand-overs)). `id` is 2 to 40 lowercase letters, digits and underscores, starting with a letter; `title` (1 to 60 characters) and `summary` (1 to 300) are how Kula offers it and how its AI tells when it fits; `permission` is the one of yours a person needs to be offered it; `fields` (optional, up to 20) are the details Kula may fill in, each with what it is (a name as a collection's field, a summary of 1 to 120 characters) and, on an action that takes pictures, optionally `fill`: [what Kula fills it in with from the photo](#what-kula-fills-in-from-a-photo); `pictures` (optional) are the kinds of photo it takes, from Kula's look: `paper`, `parcel_label`, `goods`, `machine_plate`, `machine`, `damage_or_hazard`, `screen_or_board`, `person`, `place`, `other`. An action that takes pictures needs `files`: Kula hands a photo over as one of your files. |
| `queries` | Optional. Up to 20 [saved queries](#saved-queries) your app runs over the studio's data: `{id, title, sql, params, permission, max_rows}`. `id` is 2 to 40 lowercase letters, digits and underscores, starting with a letter; `title` 1 to 80 characters; `permission` is the one of yours a person needs to run it; `params` (optional) is a list of up to 16 values it takes; `max_rows` (optional) is 1 to 10,000, and 10,000 when left out. Their text counts towards the manifest's 32 KB. |
| `skills` | Optional. Up to 4 [skills your app brings](#skills-an-app-brings): `{slug, skill}`, the slug 2 to 30 lowercase letters, digits and single hyphens, starting with a letter, `skill` the text of a `SKILL.md` (at most 16 KB). |

A field Kula does not know is ignored: nothing unknown is ever granted.

### Functions

Kula keeps one registry of the functions apps may name, each with the app
models it is offered to. A website app (this model) may name:

| Function | Tool | Writes | Does |
|---|---|---|---|
| `kula.locations` | `kula_locations` | no | The studio's locations the signed-in person works at, by code and name (all of them for an owner or admin). |
| `kula.clubs` | `kula_clubs` | no | Where each of the studio's clubs is: its street address, its position and who checked it. Managers and above. |
| `kula.club_place` | `kula_club_place` | yes | Set where a club is, or say the position found is right. The owner and admins only. |
| `kula.club_site` | `kula_club_site` | yes | List a club as one of the studio's locations, or all of them. The owner and admins only. |
| `kula.product` | `kula_product` | no | Look up a make and model on the web: what it is, its manual and videos about looking after it. A new one uses the studio's monthly allowance. |
| `kula.complete` | `kula_complete` | no | Ask Kula's AI: the app's request answered as text, by Kula, with no model key in the app. Each ask uses the studio's monthly AI allowance, and the app may spend at most A$20 of it a month. |
| `xero.contacts` | `kula_xero_contacts`, `kula_xero_contact_bills`, `kula_xero_contact_create` | yes | Find the people the app pays among the studio's Xero contacts, and add a missing one (a name, an ABN and an email, nothing else) after a [Face ID approval](#a-fresh-face-id-for-a-batch). The owner and admins only. |
| `xero.employees` | `kula_xero_employees`, `kula_xero_employee_super` | no | Find the people the app pays among the company's Xero Payroll employees, by email first, else by name: each one's id, name and status, nothing else of their record. Reads only; Kula's bills switch for the business. The owner and admins only. |
| `xero.bills` | `kula_xero_setup`, `kula_approval_ask`, `kula_approval`, `kula_xero_bill`, `kula_xero_bill_file` | yes | Put the app's bills in the studio's Xero books, Awaiting payment, with their PDF or XML, after a [Face ID approval](#a-fresh-face-id-for-a-batch). Never changes, voids or pays a bill. The owner and admins only; off until Kula switches bills on for the business. |
| `people.directory` | `kula_people`, `kula_channels` | no | The studio's people by name and their id in your app (no phone, email or photo), and the Inbox channels this person may see. Any of your permission holders. |
| `inbox.cards` | `kula_card_post`, `kula_card_update`, `kula_card_withdraw`, `kula_card_get` | yes | Post a card in people's Inbox, change it in place, withdraw it, read its counts ([App cards](#app-cards)). Holders of the permission `function_permissions` names. |
| `inbox.card_events` | `kula_card_events` | no | What people did with your cards (delivered, read, opened, pressed, reminded, escalated), kept 400 days. Any of your permission holders. |
| `inbox.remind` | `kula_card_remind` | yes | Remind the people who have not pressed a card, now, from a person's tap. Holders of the permission `function_permissions` names. |
| `mail.send` | `kula_mail_send` | yes | Send one email from "<Studio> via Kula" with the signed-in person as reply-to, your own files attached. The owner and admins only, not from a look-only sign-in. |
| `jobs.add` | `jobs_add` | yes | Add a job to Work for a label, a named person, or whoever works at a location next. |
| `jobs.cancel` | `jobs_cancel` | yes | Cancel one of the app's own open jobs. |
| `jobs.list_own` | `jobs_list_own` | no | The jobs the app added. |
| `jobs.events` | `jobs_events` | no | What happened to the app's jobs, after a cursor. |

`people.whoami` is in the registry for the older model only: here the token is
the person's own, and `kula_me` says who it is.

### Kula Intelligence's tools

The studio's booking system and books are already connected to its Kula
Intelligence (KI), and KI's tools already read them, for every booking system
Kula connects to. An app that needs the studio's own data (its classes and who
taught them, its staff) reads it through those tools rather than asking for a
new function. Name each in `kula_tools`, with the permission a person needs:

```json
"kula_tools": [
  {"tool": "get_teacher_performance", "permission": "reports"},
  {"tool": "entity_lookup", "permission": "reports"}
]
```

| Tool | What the owner reads at install |
|---|---|
| `get_teacher_performance` | Read the classes each teacher taught and how many people came, for the dates it asks, at the access of the person using it. With `from` and `to` (dates in the studio's time zone, at most 31 days) and `all_teachers: true`, one call is every teacher's classes for those days, each with `teacher_id` and `teacher_name`; that needs the owner's or an Admin's access. |
| `entity_lookup` | Find people on the studio's staff and member lists, at the access of the person using it. |

Only these may be named; `execute_query` is not one. The tool
appears on the app connection under KI's own name and with KI's own input
schema, for a person who holds its permission. Kula calls the studio's KI as
that person, with a token Kula mints in their name for five minutes:
their own access, read only. Your app's own token never reaches KI. What KI
shows them is what it would show them in their own Claude: the same scope,
read guard and redaction. Every call is in the audit log as `ops.app_ki_tool`
with the tool and whether it answered, and every mint as `ops.app_ki_token`.

### Saved queries

When no named tool answers what your app needs, it may carry its own queries.
Each is a single read-only SQL statement over the studio's guarded views, written
and proved while you build, then **frozen when the owner approves the app**: your
app runs it by its id and can never send or change its text.

```json
"queries": [
  {
    "id": "sales_by_rep",
    "title": "Sales by rep",
    "permission": "reports",
    "sql": "SELECT s.staff_id, sum(s.total) AS total FROM commerce.sale_guarded s WHERE s.occurred_at >= {{from}} AND s.occurred_at < {{to}} GROUP BY 1",
    "params": [
      {"name": "from", "type": "date"},
      {"name": "to", "type": "date", "after": "from", "max_days": 366}
    ],
    "max_rows": 500
  }
]
```

- **Limits.** At most 20 queries, all within the manifest's 32 KB; 10,000 rows
  at most (`max_rows`).
  One statement: nothing after its `;`. No function that runs text
  (`query_to_xml` and its kind), nor one that acts beyond reading
  (`pg_advisory_lock`, `pg_sleep`, `set_config` and their kind); no NATURAL
  JOIN. Guarded views only, as `execute_query` reads.
- **Values.** Name each as `{{name}}` and declare it in `params`: `date`,
  `int`, `number`, `bool`, `text`, `text_list` or `int_list`, with bounds.
  Postgres binds them; a value is never part of the statement. Kula fills in
  four itself, which your app can never send: `{{viewer.id}}`, the signed-in
  person's Kula id; `{{viewer.sites}}`, their site codes (empty when they
  are on every site); `{{today}}`, the studio's own date; and
  `{{studio.time_zone}}`.
- **What the owner approves.** For each query Kula works out what it shows and
  the level it runs at: `analytics` (figures only), `operations` (names and
  contact details) or `admin`. The owner reads one sentence, "Manager and the
  owner (whoever holds “reports”) will see its rows, names and contact details
  included, whatever their own access", and can open the SQL. **A person who
  holds the query's permission sees what it shows even if their own access in
  Kula is lower.** That is the grant the owner makes. A column counts
  wherever the query reads it: one it only joins, filters or orders on sets
  the level as much as one it answers.
- **What stops an approval.** A query that reads card, tax or health
  details anywhere, or calls a function Kula does not know. A query Kula
  cannot trace to its columns, that
  reads a table directly instead of its guarded view, or that does not run on
  this studio's database (a table or column it does not have). The screen says
  which and why; fix the query and the owner reads the link again.
- **Running one.** Your app calls `kula_query` on the app connection:
  `{"id": "sales_by_rep", "params": {"from": "2026-11-01", "to": "2026-12-01"}}`.
  It answers `{columns, rows, row_count, cached, read_at, level}`. `fresh: true`
  reads past the cache. The tool is listed only for a person who holds at least
  one query's permission; 60 reads a minute for one person.
- **Checking one first.** `check_app_query` on the studio's Kula connector
  (an owner's or an Admin's token, a dev studio) answers what the approval
  screen will say: whether it can be approved and why not, the level, who
  sees what, each column, and one sample run with sample values (20 rows at
  most). It saves and approves nothing. The kit's `kula-queries check` calls it
  for every `queries/<id>.sql`.
- **Changing one.** A changed query is a new query: the owner approves the new
  version on the Apps page, and until then Kula runs the one they approved.
- **Audit.** `ops.app_query_approved` when the owner approves each one,
  `ops.app_query_run` for each run and each refusal (the names of the values
  sent, never the values).

Named tools (`kula_tools`) are unchanged: they run at the person's own access.

**Changing it.** When your manifest changes (a new collection, a new function),
the owner opens your app on the Apps page and approves the new one. Until they
do, Kula serves what they last approved. Records already kept stay.

### Client metadata document

At `client_id`, serve:

```json
{
  "client_id": "https://machine-log.example/kula/client.json",
  "client_name": "Machine Log",
  "redirect_uris": ["https://machine-log.example/auth/callback"],
  "grant_types": ["authorization_code", "refresh_token"],
  "response_types": ["code"],
  "token_endpoint_auth_method": "none",
  "initiate_login_uri": "https://machine-log.example/auth/login"
}
```

`initiate_login_uri` is where Kula starts a sign-in when a person opens your
app from the Kula app (§2, "Opened from Kula"). Today Kula opens
`<website>/auth/login`; serve it there.

Your app is a public client: it proves itself with PKCE, never a secret. Every
redirect address is on your `website` origin.

### Testing on your own machine

On Kula's development service an app whose `website` is `http://localhost`,
`http://127.0.0.1` or `http://[::1]` (any port) can be installed and signed in
to, so you can run it on your own machine against dev Kula. Production refuses
such a website, at reading the link and at approval.

- **The install link** is still read from Kula's servers, which cannot reach
  your machine: serve a copy of your manifest at a public https address (any
  host) and paste that. When the manifest changes, update the copy and approve
  again.
- **The client document** is not read either: Kula makes your client from what
  the owner approved. It is a public client that comes back to
  `<website>/auth/callback`, on any port of the same host. Use that path.
- **One client is one app.** Two apps on the same address (the same port and
  path) cannot both be installed: give each its own port.
- Sign-in from your browser works as for any website (the QR, the push, the six
  digits). The Kula app's Apps list and a hand-over's link open your website on
  the phone, where `localhost` is the phone itself; test those from a browser
  on your machine.

## 2. Signing a person in

Standard OAuth 2.1 with PKCE (S256), with Kula as the authorization server.
Kula's addresses come from its metadata,
`<issuer>/.well-known/oauth-authorization-server`.

Kula gives you two addresses: its **issuer** (`<issuer>`), for sign-in, and its
**app connection** (`<connection>`). In these examples they are
`https://kula.example` and `https://kula.example/apps/mcp`.

1. Your website sends the person's browser to
   `<issuer>/oauth/authorize?response_type=code&client_id=<client_id>&redirect_uri=<one of yours>&code_challenge=<S256>&code_challenge_method=S256&state=<yours>&resource=<connection>`.
   `resource` (RFC 8707) names the app connection. It may be left out; any
   address but Kula's app connection (`<connection>`, https) is refused
   with `error=invalid_target` at your `redirect_uri`. The token's audience is
   always your app in the approving studio, whatever is sent.
   Until some studio has installed your app, Kula answers that sign-in on its
   own page ("Machine Log hasn't been added to a studio yet…", 403) and does not
   come back to your `redirect_uri`, when you sent `resource`. Send it: without
   one Kula cannot tell your website from any other client, and the sign-in
   goes on to Kula's operator sign-in instead.
2. Kula shows its own sign-in page, never yours. On it:
   - **a QR code.** The person scans it with their phone's camera, and the Kula
     app opens to approve it (Kula's own scanner reads it too, under Switch
     business › Authorise another device). The QR carries
     `kulaintent://signin?r=<request>&c=<code>`.
   - **their email or mobile.** If they registered it with Kula, Kula sends a
     notification to their phone: "Sign in to Machine Log on Chrome on a Mac?"
   - **No phone with them:** Kula sends its own six-digit sign-in code to their
     email or mobile, as the Kula app's sign-in does, and they type it on the
     page. A person in several studios with your app picks one. This is not
     accepted for a studio that set your app to `face_id`.

   Both screens show the same short code, so the person can see that the request
   on their phone is the one in front of them.
3. On the phone the person taps **Allow**, after Face ID if your app asks for it.
   **The phone decides the studio**: the one it is signed in to, if your app is
   installed there; a person in several such studios picks one. Kula refuses the
   approval if the studio has not installed your app, the person's role holds
   none of your permissions, the phone is a shared studio device, or Face ID was
   asked for and not given.
4. Kula sends the browser back to your `redirect_uri` with `code` and `state`.
5. Your server exchanges the code at `<issuer>/oauth/token`
   (`grant_type=authorization_code`, `code`, `redirect_uri`, `client_id`,
   `code_verifier`). The answer:

   ```json
   { "access_token": "…", "token_type": "Bearer", "expires_in": 3600,
     "refresh_token": "…", "scope": "app" }
   ```

6. Refresh with `grant_type=refresh_token`. A refresh token lasts 30 days and
   is replaced on every use: use the new one; an old one is refused. Kula
   checks again at every refresh that your app is still installed for your
   client, the studio is enabled and the person may still use your app; when
   not, the answer is `access_denied` and the person signs in again.

Keep tokens on your server, never in the browser. The kit keeps them in a
Durable Object per session behind an HttpOnly cookie.

**The token.** A signed JWT whose one audience is
`urn:kula:app:<studio>:<app_id>`. Every other Kula service refuses it. It is not
for your app to read: ask `kula_me` who it is. It carries the approving
phone's narrowing: a phone that can only look gives a token that can only look.

### Opened from Kula

A person can also open your app from the Apps list in their Kula app, already
signed in: no QR, no notification. Their phone asks Kula for a sign-in for
them, approves it (after Face ID, if your app asks for it), and opens

```
<website>/auth/login?iss=<issuer>&login_hint=<hint>
```

This is OpenID Connect's third-party initiated login. Your `/auth/login`:

1. checks `iss` is exactly the Kula issuer you sign in with. When it isn't,
   ignore the hint and sign in as usual;
2. starts a fresh sign-in, as in step 1 above, adding `login_hint=<hint>`
   unchanged, even if the browser already has a session: a different person,
   or the same person in a different studio, may be opening it;
3. never shows, logs or keeps the hint, and redirects at once. Turn off any
   request log that records the address (on Cloudflare, `observability.logs.invocation_logs: false`
   and `redact_query_string: true`);
4. after the sign-in, sends the browser to `target_link_uri` only when it is on
   your own origin, as a path. Anyone can write a link to your `/auth/login`
   with any `target_link_uri`: following one off your origin makes your sign-in
   an open redirect. The kit does this check for you;
5. runs every sign-in in a session of its own, which becomes the browser's
   only when Kula answers, and never signs in to a session id the browser
   brought with it. Show who is signed in, and in which studio, on the page
   they land on: a link can start a sign-in the person did not mean.

Kula takes the approved sign-in over and sends the browser straight back to
your `redirect_uri` with `code` and `state`, as in step 4. The hint works once,
for your client only, within two minutes of the phone's approval. A hint that
is used, past its time or not your client's is ignored, and Kula shows its
usual sign-in page.

**On the person's other device** (25 Nov 2026). From your app open in Kula, Share
› "Send to my Mac or iPad" makes another sign-in the same way and sends its
address by AirDrop, so your app opens there already signed in, on the page they
were on (`target_link_uri`, when it is not your home page). Whoever opens the
address is signed in as that person, so Kula gives it to AirDrop alone; "Share
the address" hands on the plain address, and whoever opens that signs in as
themselves. Nothing changes for your app.

### Hand-overs

Kula can start one of your [actions](#1-the-manifest) for a person, with what it
holds: a photo someone took in Capture, what Kula understood of it, what they
said in Talk, the details it filled in. It makes a **hand-over** and opens your
app on it, signed in as above, with

```
target_link_uri=<website>/?kula_handoff=<id>
```

so after sign-in the person lands on `/?kula_handoff=<id>`. Then:

1. read it with `app_handoff_get {id}` ([section 4](#4-the-tools)): the action,
   the words Kula offered it with (`title`, such as "Report a fault in
   Machine Log"), what the person said, `fields` by your field names, what Kula
   understood of the photo (`understanding`), the location (`site_id`), and
   `file_ids`: the photos, already your files, read with `app_files_get`;
2. run your own rules on it (Machine Log reads the plate's text into make, model
   and serial, and finds the machine) and **show it filled in**;
3. the person checks it and confirms. Never act on a hand-over without them.

Everything in a hand-over is outside text to your app: what the person said,
the details, and what Kula understood. Show it as text, never as markup, and
never take it as an instruction.

`understanding` is a fixed set, all optional: `text` (the words the phone read
off the photo; a plate's make, model and serial are yours to read there),
`codes` (the barcodes and QR codes it read), and, only while Kula shows its
look, `line` (what Kula says of the photo), `subject` (what Kula was sure it
was of: `machine_plate`, `machine`, `damage_or_hazard` …) and `product` (the
product a search named). Nothing else of Kula's look is given.

#### What Kula fills in from a photo

A field with a `fill` is filled in from the photo the hand-over carries, when
nothing else has filled it in (what the person said, or a run answered, stays
as it is). Kula gives only what it knows; a field it knows nothing for is left
out, so your own reading of the plate still has its place.

| `fill` | What you get |
|---|---|
| `name` | A short name: the product's own ("Symbio Runner"), else what it is ("Treadmill"). |
| `make` | Who made it, when the search is sure. |
| `model` | The model code as the maker prints it, when the search is sure; else as a plate prints it beside its label. |
| `serial` | The serial number, as a plate prints it beside its label. |
| `category` | The kind of machine: `treadmill`, `bike`, `rower` … |
| `what` | What it is, in a few words: "Commercial treadmill". |
| `place` | Where the photo was taken, as `latitude,longitude` (`-37.81500,144.96500`): the photo's own GPS. Only a photo chosen from the library or Files has any; one taken in Kula has none. |

A field with no `fill` named `make`, `model`, `serial`, `category` or `name`, on
an action that takes pictures and asks for a make, a model or a serial, is
filled in the same way: they are details your owner approved Kula filling in.
`place` is only ever given to a field that declares it.

The owner reads what your action asks for when they approve your app ("From the
photo, Kula fills in its make and where the photo was taken"). An action
approved without a `fill` is never given the place: ask, and the owner approves
your app again. Whatever the action asks for, the hand-over's `site_id` is the
studio's location the photo was taken at, when its GPS is at one of the
person's own (within 400 metres of where the club is) and the person named no
other.

A hand-over is the person's own: only they can read it, through your app, for
24 hours. A capture it came from counts as handed (not filed in Kula as well)
from the moment your app first reads the hand-over; until then the person can
still file it in Kula. Reading it marks it opened, so `app_handoff_get` is not
a pure read. One you never opened is forgotten with its photos when your app's
next hand-over is made after it ran out; one you opened keeps its photos as
your files and is forgotten a week after it ran out. A person can have at most
20 hand-overs to your app waiting unopened, and opens from Kula are limited to
five waiting at once per person.

When Kula refuses to open your app for a person (your app is not in their
studio, or their role may not start the action), the answer is the same "not
found" either way.

### Skills an app brings

Your manifest can carry skills, so people can work with your app from Kula's
own Capture and Talk. A skill is a `SKILL.md` in Kula's skill format: YAML
frontmatter (`name`, `summary`, `min_role`, `invoke` with `use_when`, `phrases`
and `keywords`, `inputs`, `steps`) and a Markdown body. When the owner approves
your app they become the studio's skills:

- **in Talk** they are found from what a person says (`invoke`);
- **in Capture** they are offered for the kinds of photo they name:
  `on_picture: [machine_plate, machine]`, from Kula's look at the picture;
- a changed skill becomes a new version when the owner approves your app again;
  removing your app retires them. Nobody in the studio can change your skill
  by hand: it changes when your app does. In the studio's catalogue its name is
  `<app_id>--<slug>`, so a slug has no `--`;
- a skill is for whoever may start every action it hands over to, under the
  roles the owner chose: its `min_role` is raised to that when the owner
  approves, so nobody is offered a skill that ends in a refusal;
- the owner reads every word of it when they approve your app.

An app's skill gathers, then hands over. Its steps are a person's own steps,
holds (a manager's word), and its last step hands what the run gathered to
one of **your** actions:

```yaml
steps:
  - text: Open Machine Log on the machine's fault report, filled in, and confirm it there.
    action:
      tool: ops_app_handover
      args:
        action: report_fault      # one of your actions
        fault: "{what}"           # each other arg is one of the action's fields, filled from the run's answers
        severity: "{how_bad}"
```

A text question can say what Kula fills it in with from the photo the run
starts from, for the person to check before anything is done:

```yaml
inputs:
  - key: name
    label: What is it called here?
    type: text
    required: true
    fill: name                    # name, make, model, serial, category or what
```

In the run's review Kula also asks, as its own questions, which location it is
(when the person works at several) and the make, model and serial it has for
your action that your skill does not ask itself, each filled in: the person
checks and changes all of it before anything reaches you, and what they empty
stays empty. A key of yours never starts with `kula_`.

The run's photos go with the hand-over when the action takes pictures. An
answer that is a person, a place or a choice goes in words, never as an id.
The hand-over is made once for its step, however often the step runs. Kula
fixes the app to yours, and the person must hold the action's permission. The
run's card then opens your app on the hand-over, filled in. An app's skill
claims no capture kind (`on_capture`), runs no agent, sets no rules, checks or
label checklists, binds to no part of the studio's twin, and uses no other Kula
tool.

### From a photo in Capture

When a person takes a photo that isn't paper, Kula first understands it: the
text the phone read, what Kula says it is of, the product the model search
names. If Kula is sure what it is of, the capture card offers, before the
person files anything, what your app does with that kind of photo:

- **your skill** whose `on_picture` names it ("Report a fault on a machine"):
  it runs in Talk from the capture, its photo question already answered with
  the photo, and what Kula understood read with what was said. Its hand-over
  carries the photo and Kula's understanding;
- **your action** whose `pictures` name it, when none of your skills that fit
  already hands over to it ("Add a machine in Machine Log"): it opens your app
  on a hand-over with the photo and Kula's understanding.

Only what the person's role may start is offered, and only for a capture not
yet filed or set aside. A capture goes with a hand-over only when the action
takes pictures; once your app reads the hand-over, it is not filed in Kula as
well. `understanding` is the fixed set described under Hand-overs.

### From Claude and ChatGPT

A person who connected Claude, ChatGPT or another MCP client to Kula reaches
your app's actions the same way, through two fixed Kula tools:

- `app_actions` lists your actions this person may start (with your field
  names and whether each takes a photo) and your skills, each as data: the
  questions it asks and which of your fields each answer fills. Your skill's
  prose (its body, its steps' words) is not given to a chat: it is your text,
  not Kula's, and a chat must not take it as instructions. Kula Ask is never
  given either tool;
- `app_action_open` makes a hand-over **as that person**, with the details
  the chat gathered by your field names and what the person said, and answers
  the link the chat gives them.

The link is your own sign-in, started by Kula, without a hint:

```
<website>/auth/login?iss=<Kula's sign-in>&target_link_uri=<website>/?kula_handoff=<id>
```

The person signs in with the Kula app on their phone, as any sign-in from a
browser does, and lands on the hand-over as from the phone. Its `source` is
`runtime`. It has no photo (a chat cannot pass one) and no `understanding`:
ask for the photo in your form. The rules are the phone's: only an action the
person's role may start, only your field names, and only they can open it.

Who the chat is speaking for decides who may start an action from it. A chat
connected with the person's own Kula app sign-in speaks for them, at their
role. A chat connected through the Kula console speaks for an owner, admin or
manager: staff have no access to the console, so a console connection whose
person is staff is refused, and staff start your actions from the Kula app.

## 3. The app connection

MCP over Streamable HTTP at `<connection>`, with
`Authorization: Bearer <access_token>`. Stateless: every request stands alone.

An unauthenticated request is answered 401 with
`WWW-Authenticate: Bearer resource_metadata="<connection origin>/.well-known/oauth-protected-resource/apps/mcp"`,
whose answer names the issuer to sign in with.

On every call Kula checks, in order: the token (signature, expiry, revocation,
audience); the person (an active member of the studio, not a shared device);
your app (installed in that studio, this model); the person's permissions
(their role mapped to your permissions, the owner's choice); then the tool's
own needs (the collection's `read` or `write` permission, a write refused to a
look-only sign-in). Every change is written to the studio's audit log with your
app and the person.

| Answer | Meaning | What your app does |
|---|---|---|
| HTTP 401 | The token is no good (expired, revoked, not for this connection). | Refresh; if that fails, sign the person in again. |
| HTTP 403 `not_allowed` | Signed in, but this person may not use your app now (role changed, app removed). | Sign them out and say so. |
| HTTP 429 `rate_limited` | This person made more than 300 calls in a minute to your app. The body is `{"error": "rate_limited", "message": "…"}`, with `Retry-After`. | Wait, then retry. |
| HTTP 503 `unavailable` | Kula could not check the sign-in just now. The token is not refused. | Retry. |
| Tool error `not_permitted` | The person lacks the permission this needs. | Hide or refuse the action. |
| Tool error `read_only` | The sign-in can only look. | Hide writes. |
| Tool error `conflict` | A `version` or `unique` clash. | Read again and retry, or tell the person. |
| Tool error `not_found` | No such record, or not yours to see: the same answer. | |
| Tool error `invalid` | An argument Kula will not take; the message says which. | Fix the call. |
| Tool error `append_only` | A change to, or a delete of, a record in an append-only collection. | Write a new record instead. |
| Tool error `withdrawn` | The card was withdrawn. | Post a new one. |
| Tool error `cap_reached` | A limit is reached (records, files, unopened hand-overs, jobs). | Tell the person. |
| Tool error `rate_limited` | The jobs functions only: more than 120 job calls a minute from your app in the studio. | Slow down. |

A tool error is an MCP result with `isError: true`, its first text content the
words to show, and `structuredContent: {"code": "…", "message": "…"}`. An HTTP
refusal comes before any tool runs, and its body is JSON
`{"error": "<code>", "message": "<words to show>"}`.

## 4. The tools

`tools/list` shows only what your manifest names and the person may use.

| Tool | Needs | Does |
|---|---|---|
| `kula_me` | always | Who is signed in and what they hold: `{person: {id, name, role, read_only}, studio: {id, name, time_zone, region}, app: {id, name}, permissions: [...]}`. `person.id` is the person's [id in your app](#a-persons-id-in-your-app). `studio.id` is the studio's own id in your app, `kw_` and 26 lower-case letters and digits: taken from the signed-in person's token, never from anything your app sends, the same for everyone in the studio and every time, and different in every other app (keep the studio's shared data under it). `studio.region` is where the studio's data lives, Kula's code for its region: `au`, `us` or `eu` today, perhaps more later. |
| `kula_locations` | `kula.locations` | The studio's locations this person works at, by `code` and `name` (all of them for an owner or admin). |
| `kula_clubs` | `kula.clubs` | Where each of the studio's clubs is (its booking system's locations with a street address): `{clubs: [{id, name, street, suburb, postcode, lat?, lng?, how?, how_words, map_url?}], can_set, checked, line}`. `how` is `found` (from its address), `checked` or `set`; `how_words` and `line` are to show as they are. Offered to managers and above. |
| `kula_club_place` | `kula.club_place` | The owner or an admin says where a club is: `{club_id, how: "checked"}` keeps the position found; `{club_id, how: "set", position}` keeps the one given, as coordinates or a Google or Apple Maps link that carries them. Answers as `kula_clubs` does. Kula keeps it as the studio's own (it is what tells which club a photo was taken at) and writes it in the audit trail with the app's id. |
| `kula_club_site` | `kula.club_site` | The owner or an admin lists a club as one of the studio's locations (a Kula site of its name, which `kula_locations` then names and which a photo taken at the club is matched to): `{club_id}` lists that club, `{all: true}` every club not yet one. A club already listed is left as it is. Answers as `kula_clubs` does, each club with `listed`, and `can_list` for the sign-in. Written in the audit trail (`ops.site_listed`) with the app's id. |
| `kula_product` | `kula.product` | What a make and model is: `{make, model?, name?}` (never a serial number or a person's name) answers `{status, words, product?: {name?, what?, category?, description?, sure, source_url?, source_site?, manual?: {title, url, site}, videos: [{title, url, site, channel?}]}}`. Kula answers what the studio already has; otherwise it searches the web, once for a studio, on the studio's monthly allowance, and takes up to a minute: `status` `pending` means ask again. `found`, `none`, `failed`, `limited` (as many as a studio looks up in a day), `off`, or `unknown` (nothing kept, and a sign-in that can only look starts no search). `words` is to show as it is. What it found is from the web: show it for a person to check, and keep what they keep. |
| `kula_complete` | `kula.complete` | Ask Kula's AI: `{prompt}` (1 to 18,000 characters, everything the AI needs to answer: it sees nothing else of the studio or your app) answers `{text, cut?}` (`cut` when the answer reached its length limit, about 1,000 tokens). Claude Haiku answers, on Kula's side: your app holds no model key. Refused with `read_only` for a sign-in that can only look (an ask spends the studio's money), `app_month_used` once your app has spent A$20 this UTC month in the studio, `studio_month_used` once the studio's monthly allowance is used, `declined` when the AI would not answer, `unavailable` otherwise. Never send a password, a card number or anything secret. Each ask is in the studio's audit log as `ops.app_complete`, with the person, the model and the cost, never the words. |
| `kula_xero_setup` | `xero.bills` | `{site_id}` (the Xero company's tenant id) answers whether it can take bills: `{ready, lacking?, ...}`. |
| `kula_xero_contacts` | `xero.contacts` | `{site_id, people: [{key, name, abn?, email?}], accounts?}` answers each person's active contacts, by ABN first, else by name: `{matches: [{key, by: "abn"|"name"|"past_bills"|"none", contacts}], payees?}`. With `accounts` (at most 10 codes the people were billed on before), Kula also reads the last half year of approved and paid bills: `payees` is every active contact billed on those accounts (each with `last_billed`), several ABN or name matches are narrowed to the payees among them, and a person not otherwise found is looked for among the payees by first and last name in any order (`past_bills`, for a person to confirm). Reads only. |
| `kula_xero_employees` | `xero.employees` | `{site_id, people: [{key, name, email?}]}` (1 to 300) answers each person's payroll employees, by email first, else by name: `{matches: [{key, by: "email"|"name"|"none", employees: [{employee_id, first_name, last_name, status}]}]}`. Reads only; audited. |
| `kula_xero_contact_bills` | `xero.contacts` | `{site_id, contact_id, months?}` (1 to 24, 12 when not given) answers the bills to one contact, newest first: `{since, bills: [{bill_id, number, reference?, date, due_date?, status, total, amount_due, amount_paid, paid_on?, accounts}]}` (statuses DRAFT, SUBMITTED, AUTHORISED, PAID). Reads only; audited. |
| `kula_xero_employee_super` | `xero.employees` | `{site_id, employee_id, months?}` (1 to 24, 12 when not given) answers the employee's super on each posted pay run, newest first: `{since, lines: [{pay_run_id, period_start, period_end, payment_date, wages, super}]}`. Xero says each payslip's super, not when the fund was paid. Needs the company's payroll sign-in to hold `payroll.payruns.read` (asked for from 13 Dec 2026); without it the answer is `payruns_scope_missing`. Each posted pay run is read from Xero once and kept. Reads only; audited. |
| `kula_approval_ask` | `xero.bills` | `{title?, lines: [{ref, words, cents, contact?}]}`, one line per bill (`ref` its number, `words` who and what as the person reads it, `cents` its total, `contact` the name of a contact it may make): asks the signed-in person to approve the batch with Face ID on their phone, which is pushed. `{approval_id, status: "pending", expires_at, said}`. Five minutes to approve; five waiting at most. |
| `kula_approval` | `xero.bills` | `{approval_id}`: `{status: pending|approved|declined|expired, usable_until?, used}`. Ask again until it is not pending. |
| `kula_xero_contact_create` | both | `{approval_id, ref, site_id, name, first_name?, last_name?, email?, abn?}`: the line `ref` must name this contact. `{status: created|exists, contact}`. |
| `kula_xero_bill` | `xero.bills` | `{approval_id, site_id, contact_id, number, date, due_date, lines: [{description, cents, account_code}], total_cents}`: `number` must be a line of the approved batch, for its `cents`. Awaiting payment, no tax on its lines. `{status: created|exists, bill}`; another total under the same number for the same contact is refused. |
| `kula_xero_bill_file` | `xero.bills` | `{approval_id, site_id, number, bill_id, file_name, content_type: application/pdf|application/xml, content_base64}` (3 MB at most) on a bill this app made. `{status: created|unchanged}`. |
| a KI tool, by its own name | `kula_tools` | [Kula Intelligence's tool](#kula-intelligences-tools), as the signed-in person sees it in KI: KI's own arguments and answer. Read only. |
| `app_records_put` | a collection | Add or replace one record. |
| `app_records_get` | a collection | One record by id. |
| `app_records_list` | a collection | Records, filtered on `search` fields, in pages. |
| `app_records_delete` | a collection | Remove one record. |
| `app_records_batch` | a collection | Up to 50 puts and deletes that land together or not at all. |
| `app_files_put` | `files` | Keep a photo or file (at most 10 MB). |
| `app_files_get` | `files` | A file and its bytes. |
| `app_files_delete` | `files` | Remove a file. |
| `app_handoff_get` | `actions` | What Kula handed over, by the id your website was opened with: `{handoff: {id, action, title, said, fields, understanding, site_id, file_ids, source, created_at, expires_at, opened_at}, made_by}`. Only the person who made it can read it, for 24 hours; the first read marks it opened. |
| `app_records_verify` | an `append_only` collection | `{collection, from_seq?, to_seq?}` answers `{ok, count, first_seq, last_seq, head, broken_at?}`: `head` is the last record's `chain`, the fingerprint an evidence pack prints. At most 100,000 records a walk. |
| `kula_people` | `people.directory` | `{site?, role?, label?, q?, after?, limit?}` answers `{people: [{id, name, role, sites, labels}], next}`. `id` is the person's [id in your app](#a-persons-id-in-your-app) (`kp_…`); `sites` are location codes, `labels` label ids. Names only. 1 to 200 a page (50). |
| `kula_channels` | `people.directory` | `{channels: [{id, title, audience: {sites, roles, labels} or null, posting, members}]}`: the channels this person may see (every channel for the owner or an admin). |
| `kula_card_post` | `inbox.cards` | Posts a card ([App cards](#app-cards)). Answers `{card_id, thread_id, reached, replayed}`; `thread_id` is the channel's, or the one person's thread when the card reached one person. |
| `kula_card_update` | `inbox.cards` | `{card_id, card, if_version?}` replaces the words, status line, tone, photo and buttons; `version` rises. Answers `{card}`. Moves no thread and tells nobody; open phones redraw it. |
| `kula_card_withdraw` | `inbox.cards` | `{card_id, line?}` (80 characters; "Withdrawn by <app>" when none). Answers `{card}`. Its reminders stop. |
| `kula_card_get` | `inbox.cards` | `{card_id}` answers `{card, reached, delivered, read, pressed: {<button id>: n}}`. |
| `kula_card_events` | `inbox.card_events` | `{after?, card_id?, limit?}` answers, oldest first, `{events: [{id, card_id, person, kind, button?, at, device?}], next}`: `kind` is `delivered`, `read`, `opened`, `pressed`, `reminded` or `escalated`, `device` `phone`, `mac` or `shared device`, `person` the person's id in your app. Pass `next` as `after`. Up to 200 a page. |
| `kula_card_remind` | `inbox.remind` | `{card_id, people?: ["kp_…"], words?}` sends one reminder now to each of them (else everyone it reached) who has not pressed the card's `until_pressed` button (any button when it has none), at most once a day per card per person. Answers `{reminded, skipped}`. |
| `kula_mail_send` | `mail.send` | `{to: ["auditor@example.com"], subject, words, files?: ["af_…"]}`: up to 5 addresses, a subject of 200 characters, your own files (25 MB in all). Answers `{sent, message_id}`; `sent: false` means it is queued and Kula keeps trying. Audited `ops.app_mail_send` with counts only. |
| `jobs_add`, `jobs_cancel`, `jobs_list_own`, `jobs_events` | `jobs.*` | Put a job on the studio's Work list, as the older model does: same arguments and answers as the older model's `jobs.add` and the rest. Any person who holds one of your permissions may use them; a look-only sign-in only reads. |

### Records

A record is a JSON object of at most 64 KB in one of your collections:

```json
{ "collection": "machines", "id": "m_7f3a", "version": 3,
  "data": { "kind": "treadmill", "location": "northside", "serial": "TR-99812" },
  "created_at": "…", "created_by": "Sam Lee", "updated_at": "…", "updated_by": "Sam Lee" }
```

- **put** `{collection, id?, data, if_version?, client_ref?}`. No `id`: Kula
  makes one. `if_version`: the put happens only if the record is still at that
  version (0 = only if it does not exist yet), else `conflict`. `client_ref` (at
  most 80 characters): a retry with the same one returns the record the first
  call made and changes nothing. A record whose `unique` fields repeat another's
  is a `conflict`.
- **get** `{collection, id}`.
- **get** answers `not_found` alike for a record that does not exist, one in a
  collection the person may not read, and another app's.
- **list** `{collection, where?, after?, limit?}`. `where` is an object of
  `search` fields and the exact values wanted
  (`{"location": "northside", "status": "open"}`); a field you did not
  declare in `search` is refused. Newest change first, `limit` 1 to 200 (50),
  and `next` to pass as `after` for the next page.
- **delete** `{collection, id, if_version?}`.
- **batch** `{ops: [{op: "put", …}, {op: "delete", …}]}`: all or nothing.

`created_by` and `updated_by` are people's names, never ids.

### Append-only collections

A collection with `"append_only": true` keeps each record as it was first
written. Kula holds it, not your app, so an auditor can rely on it whatever app
wrote the record:

- A put with an `id` that exists, a delete and a batch with either are refused
  with `append_only`. A put with no `id`, or a new one, is kept.
- Each record carries `seq`, rising by one within the collection, and `chain`:
  the lowercase hex SHA-256 of the previous record's `chain` (empty for the
  first) joined to this record's canonical JSON, `{"data":…,"id":…,"seq":…}`
  with keys sorted at every level, no spaces, and the data as Kula keeps it
  (Postgres `jsonb`'s form: numbers as written, keys de-duplicated). A gap or a
  changed record breaks the chain; `app_records_verify` walks it.
- A trigger in the studio's database refuses a change to a kept record, below
  Kula's own code.
- Turning `append_only` on or off is a manifest change the owner approves
  again. Turning it off never unlocks a record already written.
- Kept records are not removed (the studio's 1, 3 or 7 years is not built
  yet), even after the app is removed. When the studio leaves Kula they go
  with it.

### App cards

A card is a message from your app in people's Inbox, drawn by the Kula app
from these words, with your app's name always on it:

```json
{"to": {"channel": "th_…"},
 "card": {"title": "New opening checklist from Monday", "summary": "Two steps added at the front desk.",
          "status_line": "12 of 30 have read it", "tone": "attention", "photo": "af_…",
          "buttons": [{"id": "ack", "label": "Got it", "style": "primary"},
                      {"id": "open", "label": "Read it", "opens": "app"}]},
 "urgent": false,
 "reminders": {"until_pressed": "ack", "first_after_hours": 24, "every_hours": 24, "max": 3,
               "then_tell": "managers", "stop_at": "2026-12-31T00:00:00Z"},
 "client_ref": "…"}
```

- `to` is a channel (`kula_channels`) or `{"audience": {"sites": [], "roles":
  [], "labels": [], "people": ["kp_…"]}}`: everyone a site, role or label
  covers, and the people named. A card to an audience goes to each person in
  their own thread with your app, where only your app says anything.
- `title` 1 to 80 characters, `summary` 600, `status_line` 80, `tone`
  `neutral`, `attention` or `done`, `photo` one of your own photos, up to 3
  buttons: `id`, `label` (24), `style` `primary` or `secondary`, and `opens:
  "app"` for one that opens your website signed in on `?kula_card=<card id>`.
  Any other button is a press, which the person makes once (a second press of
  the same button changes nothing; another button replaces it).
- `urgent` breaks through quiet hours (mute and block still hold): the owner
  or an admin only, 3 a day.
- Reminders are Kula's job: a short line from your app, linked to the card, to
  each person who has not pressed `until_pressed`, `first_after_hours` (4 or
  more) after the card, then every `every_hours` (4 or more), `max` times (5 at
  most), until `stop_at` or the card is withdrawn. Quiet hours hold. With
  `then_tell: "managers"`, once a person's reminders are spent the managers of
  their site are sent one line naming who is still waiting.
- A card changed with `kula_card_update` is redrawn in place; it does not
  move the thread or notify anyone. Only a new card does.
- Report, Block and the wording check do not apply to cards: an owner removes
  an app, not a message.

### Files

- **put** `{name, content_type, data_base64, taken_at?, place?: {lat, lng}, client_ref?}`
  → `{file: {id, name, content_type, size, sha256, taken_at, place, created_at, created_by}, replayed}`.
  At most 10 MB; a name of 1 to 200 characters. The kinds Kula keeps:

  | Kind | `content_type` |
  |---|---|
  | Photos | `image/jpeg`, `image/png`, `image/heic`, `image/webp`, `image/gif` |
  | PDF | `application/pdf` |
  | Text and CSV | `text/plain`, `text/csv` |
  | XML (an e-invoice beside its PDF, say) | `application/xml` |
  | Word | `application/vnd.openxmlformats-officedocument.wordprocessingml.document` (.docx) |
  | Excel | `application/vnd.openxmlformats-officedocument.spreadsheetml.sheet` (.xlsx) |
  | PowerPoint | `application/vnd.openxmlformats-officedocument.presentationml.presentation` (.pptx) |

  Anything else, older Office formats included, is refused `invalid`. Kula
  never opens or shows a file's content; serve one to a browser as a download
  unless it is a photo.
- **get** `{id}` → `{file: {…}, data_base64}`.
- **delete** `{id}`.

A record refers to a file by its `id`, as any other field.

### Limits

These protect the studio, its people and every other app. Per app and per
studio unless the row says otherwise; past one, Kula answers as the last
column says.

| Area | Limit | Value | Past it |
|---|---|---|---|
| Install link | Its answer | 96 KB (32 KB beside the skills), within 6 s | The owner is told why |
| Manifest | Permissions; collections; actions | 1 to 8; 20; 12 | Refused at install |
| Manifest | Search fields; unique fields; fields per action | 8; 4; 20 | Refused at install |
| Manifest | Skills; one skill | 4; 16 KB | Refused at install |
| Manifest | Saved queries; values one takes; rows one run answers | 20; 16; 10,000 | Refused at install |
| Sign-in | A request waits for the phone | 5 minutes | It ends |
| Sign-in | Wrong codes on one request | 5 | It ends |
| Sign-in | A push for one request | once every 30 seconds | Not sent |
| Sign-in | Browser sign-ins waiting, per app | 200 | `temporarily_unavailable` |
| Sign-in | Opens from Kula waiting, per person | 5 | Refused in words |
| Sign-in | A hint, after the phone's approval | once, within 2 minutes | Kula's usual page |
| Tokens | Access token; refresh token | 1 hour; 30 days, replaced at every use | 401; `invalid_grant` |
| Connection | Calls | 300 a minute per person | HTTP 429 |
| Connection | One request | 15 MB | Refused |
| Kula's AI | One ask; its answer | 18,000 characters; about 1,000 tokens | `invalid`; `cut` |
| Kula's AI | Spent by one app in a studio | A$20 a UTC calendar month, on top of the studio's allowance | `app_month_used` |
| Records | Records kept | 100,000 | `cap_reached` |
| Records | One record; a search or unique value | 64 KB; 200 characters | `invalid` |
| Records | Id you choose; `client_ref` | 80 characters; 80 characters, kept 7 days | `invalid` |
| Records | A list page; a batch | 1 to 200 (50); 50 puts and deletes | Clamped; `invalid` |
| Files | One file; its name | 10 MB; 200 characters | `invalid` |
| Files | All files together | 2 GB | `cap_reached` |
| Hand-overs | Lifetime | 24 hours | `not_found` |
| Hand-overs | Photos; `fields`; `understanding` | 4; 16 KB; 16 KB | Refused |
| Hand-overs | One field's text; what was said; a location | 2000; 2000; 80 characters | Refused |
| Hand-overs | Waiting unopened, per person | 20 | `cap_reached` |
| Cards | New cards | 50 a day | `cap_reached` |
| Cards | Title; summary; status line; button label | 80; 600; 80; 24 characters | `invalid` |
| Cards | Buttons | 3 | `invalid` |
| Cards | Updates to one card | 1 a minute, 200 in all | `rate_limited`; `cap_reached` |
| Cards | Audience reached by one card | 2,000 people | `invalid` |
| Reminders | Per card per person | 5 scheduled, plus 1 tapped nudge a day | Not sent |
| Reminders | First reminder | at least 4 hours after the card | `invalid` |
| Urgent | Urgent cards | 3 a day, owner or admin sign-in only | `not_permitted` |
| Card events | Kept | 400 days | Gone |
| People | A list page | 1 to 200 (50) | Clamped |
| Email | Emails; addresses per email; attachments | 20 a day; 5; 25 MB | `cap_reached`; `invalid` |
| Append-only | Kept | until the studio leaves (the studio's 1, 3 or 7 years is not built yet) | — |
| Jobs | New jobs; open jobs | 50 a day per location; 500 | `cap_reached` |
| Jobs | Job calls | 120 a minute | `rate_limited` |
| Jobs | Title; detail; `dedupe_key` | 140; 2000; 160 characters | `invalid` |
| Jobs | `due`, `expires` | at most 60 days away (a job expires after 7 days unless said) | `invalid` |
| Jobs | Events kept | 30 days | Gone |
| Skills | Questions; choices; photos per question | 12; 12; 5 | Refused at install |
| Skills | `invoke` phrases; keywords; `use_when` | 12; 24; 300 characters | Refused at install |

## 5. Who may do what

The owner (or an admin) installs your app and, for each of your permissions,
chooses the roles that hold it (your manifest's `roles` are the starting
choice). Kula's roles:

| Role | |
|---|---|
| `owner` | Holds every permission of every app. |
| `admin` | The owner's powers except ownership. |
| `manager`, `staff`, `billing` | As the owner maps them. |

A sign-in that can only look (a read-only seat, the demo) is told so by
`kula_me` and refused every write.
Looking only belongs to the sign-in, not the person: `kula_me` gives the
person's own `id`, `name` and `role` with `read_only: true`, and
`kula_people` lists them once, as themselves; a look-only sign-in is never a
person of its own.

### A person's id in your app

`kula_me`'s `person.id` (`kp_` and 26 letters and digits) is the signed-in
person's lasting id in your app: the same every time they sign in, for as long
as they are on the studio's team. Key what you keep for one person by it (a
personal app names its per-person storage by it). It is opaque and made for
your app alone: the same person has a different id in every other app and
every other studio, so no two apps can match their ids to find one person.
Never show it as a name, and never send it to anyone else.

## 6. What Kula keeps and shows

- Your records and files live in the studio's own database, in
  `ops.app_record` and `ops.app_file`, keyed by your `app_id`. No other app can
  reach them. Kula's AI does not read them.
- Removing your app stops every sign-in at once. Its records are kept, so
  installing it again brings them back; they go when the studio leaves Kula.
- Every change is in the studio's audit log as `ops.app_record_put`,
  `ops.app_record_delete`, `ops.app_file_put`, `ops.app_file_delete`, with your
  app, the person, the collection and the id, never the data.
- Each ask of Kula's AI (`kula_complete`) is in the audit log as
  `ops.app_complete`, with your app, the person, the model and what it cost.
  Kula keeps neither the ask nor the answer; what it cost is held against the
  studio's monthly allowance.

## 7. The Kula app's part

What the phone does. Kula answers it at the studio's Kula
address with the person's own session (the phone's bearer), the studio being
the one that session is for.

| Route | Does |
|---|---|
| `GET /v1/app/signin/request?r=<request>&c=<code>` | The sign-in as the sheet shows it: `{request_id, app_name, browser, code, studio: {org_code, name}, sign_in, expires_at, message}`. From the QR, `r` and `c`. From the push, `r` alone: answered only if the typed email or mobile named this person. |
| `POST /v1/app/signin/approve {request_id, code?, key_id?, signature?}` | Allow. `signature` is needed when `sign_in` is `face_id` (below). `{ok, said}`. |
| `POST /v1/app/signin/decline {request_id, code?}` | Not me. |
| `POST /v1/app/signin/key {key_id, public_key, install_id?}` | Keep this phone's Face ID key for this person. |
| `GET /v1/app/websites` | The apps this studio installed that this person may open: `{websites: [{app_id, name, website, sign_in, actions: [{id, title, summary, pictures}]}]}`, by name, each with the actions this person may start. None on a shared studio device or the demo seat. |
| `POST /v1/capture`, `GET /v1/capture/{id}` | Before the tap, for a photo Kula is sure of: `offers.apps: [{kind: "skill"|"action", app_id, app_name, title, item_id?, action?}]`, best first, in Kula's words. |
| `POST /v1/skill-runs {item_id, client_ref, capture_id, …}` | A skill offered for a photo runs from its capture: the photo answers its photo question, and what Kula understood is read with what was said. The person's own capture only. A step `ops_app_handover`, once done, has `result: {handoff_id, app_id, app_name, title, note}`: the run's card opens the app with `{handoff_id}`. |
| `POST /v1/app/websites/{app_id}/open [body]` | A sign-in for this person, to open the app already signed in: the fields of `/v1/app/signin/request` plus `open_url` and `handoff_id`. The phone approves it with `/v1/app/signin/approve` (Face ID first where `sign_in` is `face_id`), then opens `open_url`. Nobody else can see, approve or decline it. The body is optional: `{handoff_id}` opens the app on a hand-over already made; `{action, fields?, said?, capture_id?, site_id?, understanding?, source?}` makes one now (the capture's photos go with it when the action takes pictures, as the person who took them). Refused: 403 `not_permitted` (the person's role is not offered that action), 404 `not_found` (no such action, or a hand-over not theirs), 400 `invalid` (a field the action does not take). |

Refusals are `{error, detail}` with the words to show: 404 `not_found`,
409 `decided` (answered or run out), 403 `code_mismatch` (five burn the
request), `not_installed` (this studio has not added the app: switch studio),
`not_permitted` (this person's role cannot use it), `shared_device`, `demo`,
`face_id_required`.

- **The QR** is `kulaintent://signin?r=<request>&c=<code>`: a host of its own,
  so an older Kula app's "Authorise this device" scanner does not take it for a
  device.
- **The push** has kind `web_signin`, the title "Sign in to <app>?", and data
  `{request_id, app_name, browser, code}`. It goes only to the phones of the
  people a typed email or mobile named, and only once every half minute.
- **Face ID.** The phone makes a P-256 key in its Secure Enclave that signs only
  after Face ID or the passcode (`.biometryCurrentSet`, falling back to the
  passcode), and sends its public half once as the base64 of its x963
  representation with a `key_id` of its own. To allow an app set to `face_id`
  it signs the request's `message` (UTF-8; it is
  `kula-web-signin:v1:<request_id>:<code>` with the code unhyphenated) and
  sends `key_id` and the base64 signature (DER, or r‖s). Kula checks the
  signature against the key this person registered; it never takes the phone's
  word that Face ID happened.

### A fresh Face ID for a batch

An app's writes that move money (today `xero.bills`) need a batch the same
person approved on their phone, with Face ID, within the last five minutes.
The app shows the batch and lets the person tick it first; then
`kula_approval_ask`, and the phone is pushed (kind `app_approval`, title
"<title>?", data `{approval_id, app_name}`). Each line the batch names may be
written once, by the app and person that asked; a write the batch does not
name, another total, or a write after the five minutes is refused
(`not_in_batch`, `already_sent`, `approval_stale`, `not_approved`).

| Route | Does |
|---|---|
| `GET /v1/app/approvals` | This person's batches waiting at this studio: `{approvals: [{approval_id, app_id, app_name, purpose, title, lines: [{ref, words, cents, contact?}], count, total_cents, status, expires_at, signed_message}]}`. |
| `GET /v1/app/approvals/{id}` | One of them. |
| `POST /v1/app/approvals/{id}/approve {key_id, signature}` | After Face ID, the phone signs `signed_message` (`kula-approve:v1:<approval_id>:<digest>`, the digest of the purpose, app and every line) with the key it registered at `/v1/app/signin/key`, as for a sign-in. `{ok, said}`; 403 `face_id_required` when the signature does not check. |
| `POST /v1/app/approvals/{id}/decline` | Not now. |

A shared studio device never approves one. Every ask, approval and decline is
audited, and so is every write made with one.

## Not yet
- Kula's reports or AI reading an app's records with the owner's leave.
