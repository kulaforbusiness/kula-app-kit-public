// The kit end to end, inside the Workers runtime: a browser signs in with Kula
// (the stand-in), the session keeps and refreshes its tokens, and the app's
// calls go through the app connection held to the manifest and the person's role.

import { SELF } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { defineManifest, KulaManifestError } from "../src/index";
import { manifest, standin } from "./worker";

const APP = "https://machine-log.example";

/** A browser: a cookie jar and redirects followed by hand. */
class Browser {
  jar = new Map<string, string>();

  /** Every cookie, as the browser would send them. */
  get cookie(): string {
    return [...this.jar].map(([k, v]) => `${k}=${v}`).join("; ");
  }

  set cookie(v: string) {
    this.jar.clear();
    for (const part of v.split(";")) {
      const t = part.trim();
      if (t) this.jar.set(t.slice(0, t.indexOf("=")), t.slice(t.indexOf("=") + 1));
    }
  }

  /** The session cookie alone, "" when there is none. */
  get session(): string {
    const v = [...this.jar].find(([k]) => k.endsWith("kula_session"));
    return v ? `${v[0]}=${v[1]}` : "";
  }

  async get(path: string, init: RequestInit = {}): Promise<Response> {
    const url = path.startsWith("http") ? path : APP + path;
    const headers = new Headers(init.headers);
    if (this.cookie) headers.set("cookie", this.cookie);
    const res = url.startsWith(standin.base) ? await standin.fetch(url, { ...init, headers, redirect: "manual" }) : await SELF.fetch(url, { ...init, headers, redirect: "manual" });
    for (const set of res.headers.getSetCookie()) {
      const [pair] = set.split(";");
      const k = pair.slice(0, pair.indexOf("=")), v = pair.slice(pair.indexOf("=") + 1);
      if (v) this.jar.set(k, v);
      else this.jar.delete(k);
    }
    return res;
  }

  /** Follows redirects across the app and Kula until a page that is not one. */
  async go(path: string, init: RequestInit = {}): Promise<Response> {
    let res = await this.get(path, init);
    for (let i = 0; i < 6 && res.status >= 300 && res.status < 400; i++) res = await this.get(res.headers.get("location")!);
    return res;
  }

  async run(body: Record<string, unknown>): Promise<{ status: number; json: any }> {
    const res = await this.get("/run", { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json", origin: APP } });
    return { status: res.status, json: await res.json() };
  }
}

async function signedIn(who: string): Promise<Browser> {
  standin.signInAs(who);
  const b = new Browser();
  const me = await b.go("/me");
  expect(me.status).toBe(200);
  return b;
}

beforeEach(() => {
  standin.records.clear();
  standin.files.clear();
  standin.installed = true;
  standin.roles = { use: ["staff", "manager", "admin"], manage: ["manager", "admin"] };
  standin.signingIn = undefined;
  standin.loginHints.length = 0;
  standin.handoffs.clear();
  standin.approvals.clear();
  standin.bills.length = 0;
  standin.madeContacts.length = 0;
});

describe("the manifest", () => {
  it("is served as the install link and the client document Kula reads", async () => {
    const b = new Browser();
    // Kula reads the install link asking for JSON, as the console does.
    const res = await b.get("/kula/install", { headers: { accept: "application/json" } });
    expect(res.headers.get("content-type")).toBe("application/json");
    const m = await res.json();
    expect(m).toMatchObject({ kula_app: 2, app_id: "machine-log", website: APP, sign_in: "tap" });
    expect(await (await b.get("/kula/app.json")).json()).toEqual(m);
    const client = await (await b.get("/kula/client.json")).json();
    expect(client).toEqual({
      client_id: APP + "/kula/client.json",
      client_name: "Machine Log",
      redirect_uris: [APP + "/auth/callback"],
      initiate_login_uri: APP + "/auth/login",
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    });
  });

  it("shows a person who opens the install link what it is for", async () => {
    const res = await new Browser().get("/kula/install", { headers: { accept: "text/html,application/xhtml+xml,*/*;q=0.8" } });
    expect(res.headers.get("content-type")).toContain("text/html");
    const page = await res.text();
    expect(page).toContain("Add Machine Log to your studio");
    expect(page).toContain(`value="${APP}/kula/install"`);
    expect(page).toContain("<strong>Apps</strong> page of the Kula console");
    expect(page).toContain("<li>See the machines and report a fault</li>");
  });

  it("refuses what Kula would refuse, in words", () => {
    const bad = (patch: Partial<typeof manifest>) => () => defineManifest({ ...manifest, ...patch } as typeof manifest);
    expect(bad({ website: "http://machine-log.example" })).toThrow(KulaManifestError);
    expect(bad({ client_id: "https://elsewhere.test/client.json" })).toThrow(/own origin/);
    expect(bad({ functions: ["people.whoami" as never] })).toThrow(/not a function Kula offers/);
    expect(bad({ collections: [{ name: "parts", read: "use", write: "retire" }] })).toThrow(/not one of the app's permissions/);
    expect(defineManifest({ ...manifest, permissions: [{ name: "use", summary: "x", roles: ["owner", "staff"] as never }], collections: [], files: undefined, actions: [], kula_tools: [], queries: [] }).permissions[0].roles).toEqual(["staff"]);
  });

  it("keeps the app's actions, checked as Kula checks them", () => {
    const m = defineManifest(manifest);
    expect(m.actions).toEqual([
      expect.objectContaining({ id: "report_fault", permission: "use", pictures: ["damage_or_hazard", "machine"] }),
    ]);
    const report = manifest.actions![0];
    const bad = (a: Partial<typeof report>, more: Partial<typeof manifest> = {}) => () =>
      defineManifest({ ...manifest, ...more, actions: [{ ...report, ...a }] } as typeof manifest);
    expect(bad({ id: "Report-Fault" })).toThrow(/an id is/);
    expect(bad({ permission: "drive" })).toThrow(/not one of the app's permissions/);
    expect(bad({ pictures: ["selfie" as never] })).toThrow(/not a kind of picture/);
    expect(bad({}, { files: undefined })).toThrow(/must keep files/);
    expect(bad({ fields: [{ name: "fault", summary: "" }] })).toThrow(/summary is 1 to 120/);
    expect(() => defineManifest({ ...manifest, actions: [report, report] })).toThrow(/named twice/);
    // What Kula fills a field in with from the photo: its own words, on an action that takes one.
    const filled = [{ name: "fault", summary: "What is wrong" }, { name: "make", summary: "Who made it", fill: " Make " as never }, { name: "at", summary: "Where", fill: "place" as const }];
    expect(defineManifest({ ...manifest, actions: [{ ...report, fields: filled }] }).actions![0].fields).toEqual([
      { name: "fault", summary: "What is wrong" },
      { name: "make", summary: "Who made it", fill: "make" },
      { name: "at", summary: "Where", fill: "place" },
    ]);
    expect(bad({ fields: [{ name: "at", summary: "Where", fill: "colour" as never }] })).toThrow(/fill is what Kula fills it in with/);
    expect(bad({ fields: [{ name: "at", summary: "Where", fill: "place" }], pictures: [] })).toThrow(/must take pictures/);
  });

  it("carries the skills the app brings, checked for their shape", () => {
    const skill = "---\nname: Report a fault\nsteps:\n  - text: Open it.\n    action:\n      tool: ops_app_handover\n      args: {action: report_fault}\n---\nBody.\n";
    expect(defineManifest({ ...manifest, skills: [{ slug: "report-a-fault", skill }] }).skills).toEqual([{ slug: "report-a-fault", skill }]);
    expect(() => defineManifest({ ...manifest, skills: [{ slug: "Report_A_Fault", skill }] })).toThrow(/slug/);
    expect(() => defineManifest({ ...manifest, skills: [{ slug: "x-y", skill: "---\nname: X\n---\n" }] })).toThrow(/hands? over|handing over/);
    expect(() => defineManifest({ ...manifest, skills: [{ slug: "x-y", skill }, { slug: "x-y", skill }] })).toThrow(/named twice/);
  });

  it("holds a skill to what Kula lets an app's skill do", () => {
    const with_ = (head: string) => () => defineManifest({ ...manifest, skills: [{ slug: "x-y", skill: `---\nname: X\n${head}---\nBody.\n` }] });
    const hand = (action: string) => `steps:\n  - text: Open it.\n    action:\n      tool: ops_app_handover\n      args:\n        action: ${action}\n`;
    expect(with_(hand("report_fault") + "on_picture: [machine, damage_or_hazard]\n")).not.toThrow();
    expect(with_("on_picture:\n  - machine_plate\n" + hand("report_fault"))).not.toThrow();
    expect(with_(hand("add_machine"))).toThrow(/not one of the app's actions/);
    expect(with_(hand("report_fault") + "  - text: Send it.\n    action:\n      tool: ops_work_create\n")).toThrow(/no Kula tool but ops_app_handover/);
    // A question is filled in from the photo by Kula's words, never by a place.
    const asks = (fill: string) => "inputs:\n  - key: name\n    type: text\n    fill: " + fill + "\n" + hand("report_fault");
    expect(with_(asks("name"))).not.toThrow();
    expect(with_(asks("place"))).toThrow(/a question's fill is name, make, model, serial, category, what, not "place"/);
    expect(with_(asks("colour"))).toThrow(/a question's fill is/);
    // on_picture in either YAML form: a flow list, or a block list of "- " lines.
    expect(with_(hand("report_fault") + "on_picture: [machine, selfie]\n")).toThrow(/on_picture "selfie" is not a kind of picture/);
    expect(with_("on_picture:\n  - machine\n  - selfie\n" + hand("report_fault"))).toThrow(/on_picture "selfie" is not a kind of picture/);
    expect(with_("on_capture: [receipt]\n" + hand("report_fault"))).toThrow(/no on_capture/);
    expect(with_("agent:\n  kind: x\n" + hand("report_fault"))).toThrow(/no agent/);
    expect(() => defineManifest({ ...manifest, skills: [{ slug: "x-y", skill: "no frontmatter, ops_app_handover" }] })).toThrow(/frontmatter/);
  });
});

describe("signing in", () => {
  it("goes to Kula with PKCE and the app connection as the resource, and comes back signed in", async () => {
    standin.signInAs("sam");
    const b = new Browser();
    const first = await b.get("/me");
    expect(first.status).toBe(302);
    const to = new URL(first.headers.get("location")!);
    expect(to.origin + to.pathname).toBe(standin.base + "/oauth/authorize");
    expect(to.searchParams.get("client_id")).toBe(APP + "/kula/client.json");
    expect(to.searchParams.get("code_challenge_method")).toBe("S256");
    expect(to.searchParams.get("resource")).toBe(standin.connection);
    // The sign-in under way has a cookie of its own; the session comes when it finishes.
    expect(b.session).toBe("");
    expect(b.cookie).toMatch(/^__Host-kula_session_login=/);
    expect(first.headers.get("set-cookie")).toMatch(/HttpOnly; SameSite=Lax; Max-Age=\d+; Secure/);

    const back = await b.get(to.toString());
    const callback = await b.get(back.headers.get("location")!);
    expect(callback.status).toBe(302);
    expect(callback.headers.get("location")).toBe("/me");
    expect(b.session).toMatch(/^__Host-kula_session=/);
    expect(b.cookie).not.toMatch(/_login=/);
    const me = await (await b.get("/me")).json();
    expect(me).toMatchObject({ person: { name: "Sam Lee", role: "manager", read_only: false }, app: { id: "machine-log" }, permissions: ["use", "manage"] });
  });

  it("a look-only sign-in is the person looking: their own id, read_only, through the browser and its refresh", async () => {
    const own = await (await (await signedIn("sam")).get("/me")).json() as any;
    standin.signInAs("sam", { lookOnly: true });
    const b = new Browser();
    const me = await (await b.go("/me")).json() as any;
    expect(me.person).toMatchObject({ id: own.person.id, name: "Sam Lee", read_only: true });
    expect((await b.run({ action: "put", collection: "faults", data: { machine: "m1" } })).json.code).toBe("read_only");
    standin.expireAccess();
    expect(((await (await b.get("/me")).json()) as any).person.read_only).toBe(true);
  });

  it("refuses a callback that is not its own, and a return that leaves the site", async () => {
    standin.signInAs("sam");
    const b = new Browser();
    const first = await b.get("/auth/login?return=//evil.test/steal");
    const back = new URL((await b.get(first.headers.get("location")!)).headers.get("location")!);
    back.searchParams.set("state", "forged");
    expect((await b.get(back.pathname + back.search)).status).toBe(400);

    const again = await b.go("/auth/login?return=//evil.test/steal");
    expect(again.status).toBe(404); // landed on "/" of the app, not elsewhere
  });

  it("is turned away when the person's role holds none of the app's permissions", async () => {
    standin.signInAs("bill");
    const b = new Browser();
    const res = await b.go("/me");
    expect(res.status).toBe(403);
    expect(await res.text()).toContain("turned away");
  });

  it("never signs in to a session id the browser brought with it", async () => {
    standin.signInAs("sam");
    const fixed = "__Host-kula_session=" + "a".repeat(40);
    const b = new Browser();
    b.cookie = fixed;
    await b.go("/me");
    expect(b.session).toMatch(/^__Host-kula_session=/);
    expect(b.session).not.toBe(fixed);
    const other = new Browser();
    other.cookie = fixed;
    expect((await other.get("/me")).status).toBe(302);
  });

  it("stays signed in while a new sign-in is under way, and changes over only when it finishes", async () => {
    const b = await signedIn("sam");
    const earlier = b.session;
    standin.signInAs("mel");
    const started = await b.get("/auth/login?return=/me");
    expect(b.session).toBe(earlier);
    expect(await (await b.get("/me")).json()).toMatchObject({ person: { name: "Sam Lee" } });
    await b.go(started.headers.get("location")!);
    expect(b.session).not.toBe(earlier);
    expect(await (await b.get("/me")).json()).toMatchObject({ person: { name: "Mel Park" } });
    const old = new Browser();
    old.cookie = earlier;
    expect((await old.get("/me")).status).toBe(302);
  });

  it("signs out", async () => {
    const b = await signedIn("sam");
    const out = await b.get("/auth/logout", { method: "POST" });
    expect(out.status).toBe(303);
    expect(b.cookie).toBe("");
    expect((await b.get("/me")).status).toBe(302);
  });
});

describe("a sign-in Kula started", () => {
  // The Kula app opens the website at /auth/login with the person already
  // approved on their phone (OIDC third-party initiated login).
  const opened = (q: Record<string, string>) => "/auth/login?" + new URLSearchParams(q).toString();

  it("is where the client document says Kula starts one", async () => {
    const client = (await (await new Browser().get("/kula/client.json")).json()) as { initiate_login_uri?: string };
    expect(client.initiate_login_uri).toBe(APP + "/auth/login");
  });

  it("takes the hint on to Kula's sign-in when Kula sent it, in a bare redirect", async () => {
    standin.signInAs("sam");
    const b = new Browser();
    const res = await b.get(opened({ iss: standin.issuer, login_hint: "req_1.code_1" }));
    expect(res.status).toBe(302);
    expect(await res.text()).toBe("");
    const to = new URL(res.headers.get("location")!);
    expect(to.origin + to.pathname).toBe(standin.base + "/oauth/authorize");
    expect(to.searchParams.get("login_hint")).toBe("req_1.code_1");
    expect(to.searchParams.get("code_challenge_method")).toBe("S256");

    await b.go(to.toString());
    expect(standin.loginHints).toEqual(["req_1.code_1"]);
    expect(await (await b.get("/me")).json()).toMatchObject({ person: { name: "Sam Lee" } });
  });

  it("drops a hint any other issuer sent, and signs in as usual", async () => {
    const b = await signedIn("sam");
    const session = b.session;
    standin.loginHints.length = 0;
    for (const iss of ["https://evil.test", standin.issuer + "/", undefined]) {
      const res = await b.get(opened({ ...(iss === undefined ? {} : { iss }), login_hint: "req_1.code_1" }));
      const to = new URL(res.headers.get("location")!);
      expect(to.searchParams.has("login_hint")).toBe(false);
      expect(b.session).toBe(session); // still signed in until this sign-in finishes
      await b.get(to.toString());
    }
    expect(standin.loginHints).toEqual([null, null, null]);
  });

  it("starts afresh, forgetting the browser's earlier sign-in", async () => {
    const b = await signedIn("sam");
    const earlier = b.session;
    standin.signInAs("mel");
    const res = await b.get(opened({ iss: standin.issuer, login_hint: "req_2.code_2" }));
    expect(b.session).toBe(""); // forgotten at once, before Kula answers

    // The earlier session is forgotten, not only set aside.
    const old = new Browser();
    old.cookie = earlier;
    expect((await old.get("/me")).status).toBe(302);

    await b.go(res.headers.get("location")!);
    expect(b.session).toMatch(/^__Host-kula_session=/);
    expect(b.session).not.toBe(earlier);
    expect(await (await b.get("/me")).json()).toMatchObject({ person: { name: "Mel Park", role: "staff" } });
  });

  it("comes back to target_link_uri on the website's own origin, and home from anywhere else", async () => {
    const landsOn = async (q: Record<string, string>) => {
      standin.signInAs("sam");
      const b = new Browser();
      const kula = await b.get(opened(q));
      const back = await b.get(kula.headers.get("location")!);
      const callback = await b.get(back.headers.get("location")!);
      expect(callback.status).toBe(302);
      return callback.headers.get("location");
    };
    const hinted = { iss: standin.issuer, login_hint: "req_3.code_3" };
    expect(await landsOn({ ...hinted, target_link_uri: APP + "/me?tab=faults" })).toBe("/me?tab=faults");
    expect(await landsOn({ ...hinted, target_link_uri: "https://evil.test/steal" })).toBe("/");
    expect(await landsOn({ ...hinted, target_link_uri: "http://machine-log.example/me" })).toBe("/");
    expect(await landsOn({ ...hinted, target_link_uri: APP + "//evil.test/steal" })).toBe("/");
    expect(await landsOn({ ...hinted, target_link_uri: "https://evil.test/steal", return: "/me" })).toBe("/");
    // A path a browser would read as another site, which ?return= once let through.
    expect(await landsOn({ return: "/\t/evil.test/steal" })).toBe("/");
  });
});

describe("the session", () => {
  it("refreshes a lapsed token once, however many requests ask at the same moment", async () => {
    const b = await signedIn("sam");
    const before = standin.refreshes;
    standin.expireAccess();
    const all = await Promise.all([b.get("/me"), b.get("/me"), b.get("/me"), b.get("/me")]);
    expect(all.map((r) => r.status)).toEqual([200, 200, 200, 200]);
    expect(standin.refreshes).toBe(before + 1);
  });

  it("ends when Kula says the person may no longer use the app", async () => {
    const b = await signedIn("mel");
    standin.roles = { use: ["manager"], manage: ["manager"] };
    standin.expireAccess();
    const res = await b.get("/me");
    expect(res.status).toBe(302); // back to sign in
  });

  it("says Not allowed when the studio removes the app", async () => {
    const b = await signedIn("sam");
    standin.installed = false;
    const res = await b.get("/me");
    expect(res.status).toBe(403);
    expect(((await res.json()) as { error: string }).error).toBe("not_allowed");
  });
});

describe("a hand-over from Kula", () => {
  it("is read as the person it was made for, with its photo as the app's own file", async () => {
    const id = await standin.handOver({
      person: "mel",
      action: "report_fault",
      said: "the belt on treadmill 3 is torn",
      fields: { fault: "Belt torn", severity: "major" },
      understanding: { line: "A treadmill's serial plate: Life Fitness 95T", subject: "machine_plate" },
      siteId: "northside",
      photos: [{ name: "photo.jpg", contentType: "image/jpeg", bytes: new TextEncoder().encode("a torn belt") }],
    });
    const mel = await signedIn("mel");
    const h = await mel.run({ action: "handoff", id });
    expect(h.status).toBe(200);
    expect(h.json).toMatchObject({
      id,
      action: "report_fault",
      title: "Report a fault in Machine Log",
      said: "the belt on treadmill 3 is torn",
      fields: { fault: "Belt torn", severity: "major" },
      site_id: "northside",
      source: "capture",
      made_by: "Mel Park",
      photo: "a torn belt",
    });
    expect(h.json.opened_at).toBeTruthy();
    // Somebody else, through the same app, cannot read Mel's.
    const sam = await signedIn("sam");
    expect((await sam.run({ action: "handoff", id })).json.code).toBe("not_found");
  });

  it("is refused when Kula's answer is not one the kit can read", async () => {
    const mel = await signedIn("mel");
    // Each answer is otherwise whole, so the one thing wrong with it is the thing named.
    const broken: [string, (h: Record<string, unknown>) => void][] = [
      ["fields is not an object", (h) => (h.fields = null)],
      ["file_ids is not a list", (h) => (h.file_ids = "f_1")],
      ["no action", (h) => delete h.action],
    ];
    for (const [what, spoil] of broken) {
      const id = await standin.handOver({ person: "mel", action: "report_fault", fields: { fault: "Belt torn" } });
      spoil(standin.handoffs.get(id) as unknown as Record<string, unknown>);
      const h = await mel.run({ action: "handoff", id });
      expect(h.status, what).toBe(502);
      expect(h.json.message, what).toMatch(/not one the kit can read/);
    }
  });
});

describe("the connection", () => {
  it("keeps records, held to the manifest and the person's role", async () => {
    const sam = await signedIn("sam");
    const mel = await signedIn("mel");
    const olive = await signedIn("olive");

    const m = await sam.run({ action: "put", collection: "machines", id: "m1", data: { location: "northside", serial: "TR-1", kind: "treadmill" } });
    expect(m.status).toBe(200);
    expect(m.json).toMatchObject({ id: "m1", version: 1, created_by: "Sam Lee" });

    expect((await mel.run({ action: "put", collection: "machines", data: { location: "x" } })).json.code).toBe("not_permitted");
    expect((await sam.run({ action: "put", collection: "machines", data: { location: "Northside", serial: " tr-1" } })).json.code).toBe("conflict");
    expect((await olive.run({ action: "put", collection: "faults", data: { machine: "m1" } })).json.code).toBe("read_only");

    const f1 = await mel.run({ action: "put", collection: "faults", data: { machine: "m1", status: "open" }, clientRef: "tap-1" });
    const f2 = await mel.run({ action: "put", collection: "faults", data: { machine: "m1", status: "open" }, clientRef: "tap-1" });
    expect(f2.json.id).toBe(f1.json.id);

    const stale = await sam.run({ action: "put", collection: "machines", id: "m1", ifVersion: 7, data: { location: "northside", serial: "TR-1" } });
    expect(stale.json.code).toBe("conflict");

    const list = await mel.run({ action: "list", collection: "machines", where: { location: "northside" } });
    expect(list.json.records.map((r: any) => r.id)).toEqual(["m1"]);
    expect((await mel.run({ action: "list", collection: "machines", where: { serial: "TR-1" } })).json.code).toBe("invalid");

    const batch = await sam.run({
      action: "batch",
      ops: [
        { op: "put", collection: "faults", data: { machine: "m1", status: "closed" } },
        { op: "delete", collection: "faults", id: "no-such" },
      ],
    });
    expect(batch.json.code).toBe("not_found");
    expect(standin.audit.filter((a) => a.action === "ops.app_record_put")).toHaveLength(2);

    // A batch answers {results} however many changes it carries, as Kula does: one is still a list.
    const one = await sam.run({ action: "batch", ops: [{ op: "put", collection: "faults", id: "f1", data: { machine: "m1", status: "open" } }] });
    expect(one.status).toBe(200);
    expect(one.json).toEqual([expect.objectContaining({ record: expect.objectContaining({ collection: "faults", id: "f1", version: 1 }) })]);
  });

  it("keeps a photo, and names the locations a person works at", async () => {
    const mel = await signedIn("mel");
    const f = await mel.run({ action: "file", name: "plate.jpg", contentType: "image/jpeg", text: "a photo of a plate", place: { lat: -37.81, lng: 144.96 } });
    expect(f.json).toMatchObject({ name: "plate.jpg", size: 18, created_by: "Mel Park" });
    expect((await mel.run({ action: "file_get", id: f.json.id })).json.text).toBe("a photo of a plate");
    expect((await mel.run({ action: "locations" })).json).toEqual([{ code: "northside", name: "Acme Fitness Northside" }]);
    const tools = (await mel.run({ action: "tools" })).json as string[];
    expect(tools).toContain("jobs_add");
    expect(tools).not.toContain("jobs_cancel");
  });
});

describe("what a make and model is", () => {
  it("is searched once for a studio: still searching, then found, and nothing for one Kula does not find", async () => {
    const ask = { make: "Life Fitness", model: "EVT-EV24-TTNXE-01" };
    const olive = await signedIn("olive"); // can only look: what is kept, and no search
    expect((await olive.run({ action: "product", ask })).json).toMatchObject({ status: "unknown" });
    const sam = await signedIn("sam");
    expect((await sam.run({ action: "product", ask })).json).toMatchObject({ status: "pending" });
    const found = (await sam.run({ action: "product", ask })).json;
    expect(found).toMatchObject({ status: "found", product: { name: "Symbio Runner", sure: true, manual: { site: "lifefitness.com" }, videos: [{ channel: "Life Fitness" }] } });
    expect(found.product).not.toHaveProperty("pending");
    expect((await olive.run({ action: "product", ask })).json).toMatchObject({ status: "found" });
    expect((await sam.run({ action: "product", ask: { make: "Life Fitness", model: "95T" } })).json).toMatchObject({ status: "none" });
    expect((await sam.run({ action: "product", ask: { make: "Life Fitness" } })).json).toMatchObject({ error: "tool", code: "invalid" });
  });
});

describe("Kula Intelligence's tools", () => {
  it("are named in the manifest with a permission, checked as Kula checks them", () => {
    const bad = (kula_tools: unknown) => () => defineManifest({ ...manifest, kula_tools } as typeof manifest);
    expect(bad([{ tool: "execute_query", permission: "use" }])).toThrow(/not a Kula Intelligence tool/);
    expect(bad([{ tool: "entity_lookup", permission: "drive" }])).toThrow(/not one of the app's permissions/);
    expect(bad([{ tool: "entity_lookup", permission: "use" }, { tool: "entity_lookup", permission: "manage" }])).toThrow(/twice/);
    expect(defineManifest(manifest).kula_tools?.map((t) => t.tool)).toEqual(["entity_lookup", "get_teacher_performance"]);
  });

  it("are offered to a person holding the permission, called as them with KI's own arguments", async () => {
    const mel = await signedIn("mel"); // staff: holds use, not manage
    const tools = (await mel.run({ action: "tools" })).json as string[];
    expect(tools).toContain("entity_lookup");
    expect(tools).not.toContain("get_teacher_performance");
    const owen = await signedIn("owen");
    const week = (await owen.run({ action: "taught", from: "2026-11-30", to: "2026-12-06" })).json;
    expect(week).toMatchObject({ all_teachers: true, row_count: 1, rows: [{ class_name: "Vinyasa", teacher_name: "Ana Reyes", attendees_count: 9 }] });
    expect(standin.kiCalls.at(-1)).toMatchObject({ tool: "get_teacher_performance", person: "owen", args: { from: "2026-11-30", to: "2026-12-06", all_teachers: true } });
    // KI's own refusal comes back as one, in its words.
    const sam = await signedIn("sam");
    expect((await sam.run({ action: "taught", from: "2026-11-30", to: "2026-12-06" })).json).toMatchObject({ error: "tool", message: /admin scope/ });
    // A tool the stand-in was given no answer for is unavailable, as KI being down is.
    expect((await mel.run({ action: "ki", tool: "entity_lookup", args: { query: "Ana" } })).json).toMatchObject({ error: "tool", code: "unavailable" });
  });
});

describe("saved queries", () => {
  it("are checked in the manifest as Kula checks their shape", () => {
    const q = manifest.queries![0];
    const bad = (queries: unknown) => () => defineManifest({ ...manifest, queries } as typeof manifest);
    expect(bad([{ ...q, id: "Faults" }])).toThrow(/an id is 2 to 40/);
    expect(bad([q, q])).toThrow(/named twice/);
    expect(bad([{ ...q, permission: "drive" }])).toThrow(/not one of the app's permissions/);
    expect(bad([{ ...q, params: q.params!.slice(0, 1) }])).toThrow(/\{\{to\}\} is not declared/);
    expect(bad([{ ...q, params: [...q.params!, { name: "club", type: "text" }] }])).toThrow(/club is declared and never used/);
    expect(bad([{ ...q, params: [...q.params!, { name: "viewer.id", type: "text" }] }])).toThrow(/a name is/);
    expect(bad([{ ...q, params: [{ name: "from", type: "datetime" }, q.params![1]] }])).toThrow(/not a type/);
    expect(bad([{ ...q, params: [q.params![0], { name: "to", type: "date", after: "since" }] }])).toThrow(/after names another date/);
    expect(bad([{ ...q, max_rows: 20000 }])).toThrow(/max_rows/);
    expect(bad([{ ...q, sql: "  " }])).toThrow(/its sql is/);
    expect(defineManifest(manifest).queries?.map((x) => x.id)).toEqual(["faults_by_kind", "my_faults"]);
  });

  it("run by id and values for a person holding the permission, never text", async () => {
    const mel = await signedIn("mel"); // staff: holds use, not manage
    expect((await mel.run({ action: "tools" })).json).toContain("kula_query");
    // A query the person does not hold, and one the app does not have: the same answer.
    expect((await mel.run({ action: "query", id: "faults_by_kind", params: { from: "2026-11-01", to: "2026-11-30" } })).json).toMatchObject({ error: "tool", code: "not_permitted" });
    expect((await mel.run({ action: "query", id: "no_such" })).json).toMatchObject({ error: "tool", code: "not_permitted" });
    // One with no answer in the test is unavailable, as Kula being down is.
    expect((await mel.run({ action: "query", id: "my_faults" })).json).toMatchObject({ error: "tool", code: "unavailable" });

    const sam = await signedIn("sam");
    const got = (await sam.run({ action: "query", id: "faults_by_kind", params: { from: "2026-11-01", to: "2026-11-30" } })).json;
    expect(got).toMatchObject({ columns: ["kind", "faults", "from"], row_count: 2, level: "analytics", rows: [{ kind: "treadmill", faults: 4 }, { kind: "rower" }] });
    expect(standin.queryCalls.at(-1)).toMatchObject({ id: "faults_by_kind", person: "sam", params: { from: "2026-11-01" } });
    // Values are held to the declarations.
    expect((await sam.run({ action: "query", id: "faults_by_kind", params: { from: "2026-11-01" } })).json).toMatchObject({ error: "tool", message: /to: this query needs it/ });
    expect((await sam.run({ action: "query", id: "faults_by_kind", params: { from: "1 Nov", to: "2026-11-30" } })).json).toMatchObject({ error: "tool", message: /YYYY-MM-DD/ });
    expect((await sam.run({ action: "query", id: "faults_by_kind", params: { from: "2026-11-01", to: "2026-11-30", sql: "DROP" } })).json).toMatchObject({ error: "tool", message: /no value of that name/ });
  });
});

describe("where the studio's clubs are", () => {
  it("is read by a manager, set by the owner, and offered to nobody else", async () => {
    const mel = await signedIn("mel");
    expect((await mel.run({ action: "tools" })).json).not.toContain("kula_clubs");
    const sam = await signedIn("sam");
    const seen = await sam.run({ action: "clubs" });
    expect(seen.json).toMatchObject({ can_set: false, checked: 0, clubs: [{ id: "gm-10", how: "found", how_words: "Found from its address: check it" }, { id: "gm-12", how_words: "No position yet" }] });
    expect((await sam.run({ action: "tools" })).json).not.toContain("kula_club_place");

    const owen = await signedIn("owen");
    expect((await owen.run({ action: "place_club", id: "gm-10", placing: { how: "checked" } })).json).toMatchObject({ can_set: true, checked: 1 });
    const set = await owen.run({ action: "place_club", id: "gm-12", placing: { how: "set", position: "-37.8040, 144.9374" } });
    expect(set.json.clubs[1]).toMatchObject({ lat: -37.804, lng: 144.9374, how: "set", how_words: "Set by the owner" });
    expect((await owen.run({ action: "place_club", id: "gm-12", placing: { how: "set", position: "somewhere" } })).json).toMatchObject({ error: "tool", code: "invalid" });

    const olive = await signedIn("olive");
    expect((await olive.run({ action: "clubs" })).json.can_set).toBe(false);
    expect((await olive.run({ action: "place_club", id: "gm-10", placing: { how: "checked" } })).json).toMatchObject({ code: "read_only" });
  });
});

describe("listing the studio's clubs as locations", () => {
  it("is the owner's, one club or all, and a club listed once is listed", async () => {
    const sam = await signedIn("sam");
    expect((await sam.run({ action: "clubs" })).json).toMatchObject({ can_list: false });
    expect((await sam.run({ action: "tools" })).json).not.toContain("kula_club_site");

    const owen = await signedIn("owen");
    const before = (await owen.run({ action: "locations" })).json as { code: string; name: string }[];
    // Bayside is already a location of that name; Hillcrest is not.
    const seen = await owen.run({ action: "clubs" });
    expect(seen.json).toMatchObject({ can_list: true });
    expect(seen.json.clubs.map((c: { listed?: boolean }) => c.listed)).toEqual([true, false]);

    const one = await owen.run({ action: "list_club", listing: { club_id: "gm-12" } });
    expect(one.json.clubs.map((c: { listed?: boolean }) => c.listed)).toEqual([true, true]);
    // Asking again, for one or all, makes nothing twice.
    await owen.run({ action: "list_club", listing: { club_id: "gm-12" } });
    await owen.run({ action: "list_club", listing: { all: true } });
    const after = (await owen.run({ action: "locations" })).json as { code: string; name: string }[];
    expect(after.length).toBe(before.length + 1);
    expect(after.map((l) => l.name)).toContain("Acme Fitness Hillcrest");

    expect((await owen.run({ action: "list_club", listing: { club_id: "gm-99" } })).json).toMatchObject({ error: "tool", code: "invalid" });
    const olive = await signedIn("olive");
    expect((await olive.run({ action: "clubs" })).json.can_list).toBe(false);
    expect((await olive.run({ action: "list_club", listing: { all: true } })).json).toMatchObject({ code: "read_only" });
  });
});

describe("bills to Xero, approved with Face ID", () => {
  const SITE = "tenant-books";
  const lines = [
    { ref: "ACME-RCTI-0042", words: "Ana Reyes, week ending 6 Dec", cents: 45000 },
    { ref: "ACME-RCTI-0043", words: "Ben Cho, week ending 6 Dec", cents: 30000, contact: "Ben Cho" },
  ];
  const bill = (number: string, contactId: string, cents: number) => ({
    contactId, number, date: "2026-12-08", dueDate: "2026-12-15", totalCents: cents,
    lines: [{ description: "Vinyasa, Mon 1 Dec 6am", cents, account_code: "332" }],
  });

  it("are the owner's and admins' only, and say when a company's sign-in cannot take them", async () => {
    const sam = await signedIn("sam");
    const samTools = (await sam.run({ action: "tools" })).json as string[];
    expect(samTools.filter((t) => t.startsWith("kula_xero") || t.startsWith("kula_approval"))).toEqual([]);
    const owen = await signedIn("owen");
    const tools = (await owen.run({ action: "tools" })).json as string[];
    expect(tools).toEqual(expect.arrayContaining(["kula_xero_setup", "kula_xero_contacts", "kula_xero_contact_bills", "kula_xero_employees", "kula_xero_employee_super", "kula_approval_ask", "kula_approval", "kula_xero_contact_create", "kula_xero_bill", "kula_xero_bill_file"]));
    expect((await owen.run({ action: "xero_setup", site: SITE })).json).toEqual({ ready: true });
    expect((await owen.run({ action: "xero_setup", site: "tenant-old" })).json).toMatchObject({ ready: false, lacking: ["accounting.transactions"] });
  });

  it("finds each payee by ABN first, else by name", async () => {
    const owen = await signedIn("owen");
    const r = await owen.run({ action: "xero_contacts", site: SITE, people: [
      { key: "t1", name: "Ana R", abn: "51824753556" },
      { key: "t2", name: "ana reyes" },
      { key: "t3", name: "Ben Cho" },
    ] });
    expect(r.json.map((m: { key: string; by: string }) => [m.key, m.by])).toEqual([["t1", "abn"], ["t2", "name"], ["t3", "none"]]);
    expect(r.json[0].contacts[0].contact_id).toBe("ct-ana");
  });

  it("finds each payee among the payroll employees by email first, else by name: id, name and status only", async () => {
    const owen = await signedIn("owen");
    const r = await owen.run({ action: "xero_employees", site: SITE, people: [
      { key: "t1", name: "A Reyes", email: "ana@example.test" },
      { key: "t2", name: "Ben Cho", email: "ben@home.test" },
      { key: "t3", name: "Cleo Park" },
    ] });
    expect(r.json.map((m: { key: string; by: string }) => [m.key, m.by])).toEqual([["t1", "email"], ["t2", "name"], ["t3", "none"]]);
    expect(r.json[0].employees).toEqual([{ employee_id: "em-ana", first_name: "Ana", last_name: "Reyes", status: "ACTIVE" }]);
  });

  it("finds payees among the contacts billed before on the accounts they were paid on, and lists those payees", async () => {
    const owen = await signedIn("owen");
    const r = (await owen.run({ action: "xero_contacts_paid", site: SITE, accounts: ["332", "333"], people: [
      { key: "t1", name: "Ana Reyes" },
      { key: "t2", name: "Cho, Ben" },
      { key: "t3", name: "Cleo Park" },
    ] })).json;
    expect(r.matches.map((m: { key: string; by: string }) => [m.key, m.by])).toEqual([["t1", "name"], ["t2", "past_bills"], ["t3", "none"]]);
    expect(r.matches[1].contacts[0]).toMatchObject({ contact_id: "ct-ben", last_billed: "2026-11-30" });
    expect(r.payees.map((c: { contact_id: string }) => c.contact_id)).toEqual(["ct-ana", "ct-ben"]);
    // Without accounts, nothing is matched loosely and no date is given.
    const plain = (await owen.run({ action: "xero_contacts", site: SITE, people: [{ key: "t2", name: "Cho, Ben" }] })).json;
    expect(plain[0].by).toBe("none");
  });

  it("reads a contact's bills and an employee's super by pay run, and says when payroll must sign in again", async () => {
    const owen = await signedIn("owen");
    const bills = (await owen.run({ action: "xero_bills_of", site: SITE, contact: "ct-ana" })).json;
    expect(bills.bills.map((b: { number: string }) => b.number)).toEqual(["71226001", "301126001"]);
    expect(bills.bills[1]).toMatchObject({ status: "PAID", amount_paid: "120.00" });
    const sup = (await owen.run({ action: "xero_super_of", site: SITE, employee: "em-ana" })).json;
    expect(sup.lines).toEqual([expect.objectContaining({ pay_run_id: "r-1", super: "48.21" })]);
    const old = await owen.run({ action: "xero_super_of", site: "tenant-old", employee: "em-ana" });
    expect(JSON.stringify(old.json)).toContain("payruns_scope_missing");
  });

  it("finds a payroll employee by first and last name when payroll holds a middle name", async () => {
    const owen = await signedIn("owen");
    const r = await owen.run({ action: "xero_employees", site: SITE, people: [{ key: "t4", name: "Dana Lee" }] });
    expect(r.json[0]).toMatchObject({ by: "loose", employees: [{ employee_id: "em-dana" }] });
  });

  it("send nothing until the phone approves, then each named bill once, for its approved total", async () => {
    const owen = await signedIn("owen");
    const asked = (await owen.run({ action: "approval_ask", title: "Contractor invoices, fortnight to 6 Dec", lines })).json;
    expect(asked).toMatchObject({ status: "pending", count: 2, total_cents: 75000 });
    const id = asked.approval_id as string;

    // Not approved yet: nothing goes, and waiting gives up still pending.
    expect((await owen.run({ action: "xero_bill", id, site: SITE, bill: bill("ACME-RCTI-0042", "ct-ana", 45000) })).json).toMatchObject({ code: "not_approved" });
    expect((await owen.run({ action: "approval_wait", id })).json.status).toBe("pending");

    standin.approve(id);
    const now = (await owen.run({ action: "approval_wait", id })).json;
    expect(now.status).toBe("approved");
    expect(now.usable_until).toBeTruthy();

    // Another total, or a number the batch does not name, is refused.
    expect((await owen.run({ action: "xero_bill", id, site: SITE, bill: bill("ACME-RCTI-0042", "ct-ana", 45001) })).json).toMatchObject({ code: "not_in_batch" });
    expect((await owen.run({ action: "xero_bill", id, site: SITE, bill: bill("ACME-RCTI-0099", "ct-ana", 100) })).json).toMatchObject({ code: "not_in_batch" });

    const made = (await owen.run({ action: "xero_bill", id, site: SITE, bill: bill("ACME-RCTI-0042", "ct-ana", 45000) })).json;
    expect(made).toMatchObject({ status: "created", bill: { number: "ACME-RCTI-0042", status: "AUTHORISED", total: "450.00" } });
    expect((await owen.run({ action: "xero_bill", id, site: SITE, bill: bill("ACME-RCTI-0042", "ct-ana", 45000) })).json).toMatchObject({ code: "already_sent" });

    // The PDF and the e-invoice go on the bill, each once.
    const attach = (fileName: string, contentType: string) =>
      owen.run({ action: "xero_attach", id, site: SITE, number: "ACME-RCTI-0042", billId: made.bill.bill_id, fileName, contentType, text: "<Invoice/>" });
    expect((await attach("ACME-RCTI-0042.pdf", "application/pdf")).json).toEqual({ status: "created" });
    expect((await attach("ACME-RCTI-0042.xml", "application/xml")).json).toEqual({ status: "created" });
    expect((await attach("ACME-RCTI-0042.xml", "application/xml")).json).toEqual({ status: "exists" });

    // A missing contact is made only for the line that names it, then billed.
    expect((await owen.run({ action: "xero_contact", id, site: SITE, ref: "ACME-RCTI-0042", contact: { name: "Ana Reyes" } })).json).toMatchObject({ code: "not_in_batch" });
    const ben = (await owen.run({ action: "xero_contact", id, site: SITE, ref: "ACME-RCTI-0043", contact: { name: "Ben Cho", abn: "12 345 678 901", email: "ben@example.test" } })).json;
    expect(ben).toMatchObject({ status: "created", contact: { name: "Ben Cho" } });
    expect((await owen.run({ action: "xero_bill", id, site: SITE, bill: bill("ACME-RCTI-0043", ben.contact.contact_id, 30000) })).json.status).toBe("created");

    expect((await owen.run({ action: "approval", id })).json.used).toEqual(["bill:ACME-RCTI-0042", "contact:ACME-RCTI-0043", "bill:ACME-RCTI-0043"]);
    expect(standin.bills.map((b) => [b.number, b.files.length])).toEqual([["ACME-RCTI-0042", 2], ["ACME-RCTI-0043", 0]]);
  });

  it("go nowhere once declined, once stale, or from a sign-in that can only look", async () => {
    const owen = await signedIn("owen");
    const declined = (await owen.run({ action: "approval_ask", lines })).json.approval_id;
    standin.decline(declined);
    expect((await owen.run({ action: "approval", id: declined })).json.status).toBe("declined");
    expect((await owen.run({ action: "xero_bill", id: declined, site: SITE, bill: bill("ACME-RCTI-0042", "ct-ana", 45000) })).json).toMatchObject({ code: "not_approved" });

    const stale = (await owen.run({ action: "approval_ask", lines })).json.approval_id;
    standin.approve(stale, Date.now() - 6 * 60 * 1000);
    expect((await owen.run({ action: "xero_bill", id: stale, site: SITE, bill: bill("ACME-RCTI-0042", "ct-ana", 45000) })).json).toMatchObject({ code: "approval_stale" });

    // Someone else's approval is not found.
    const olive = await signedIn("olive");
    expect((await olive.run({ action: "approval", id: stale })).json).toMatchObject({ code: "approval_not_found" });
    expect((await olive.run({ action: "approval_ask", lines })).json).toMatchObject({ code: "read_only" });
    expect(standin.bills).toEqual([]);
  });
});

describe("a change the app's page asks for", () => {
  const post = (b: Browser, headers: Record<string, string>) =>
    b.get("/run", { method: "POST", body: JSON.stringify({ action: "tools" }), headers });

  it("is made only from the website itself, as JSON", async () => {
    const b = await signedIn("sam");
    expect((await post(b, { "content-type": "application/json", origin: APP })).status).toBe(200);
    expect((await post(b, { "content-type": "application/json", "sec-fetch-site": "same-origin" })).status).toBe(200);
    // A sibling subdomain is the same "site", so SameSite lets its cookie through: refused here.
    const refused: Record<string, string>[] = [
      { "content-type": "application/json", origin: "https://other.machine-log.example" },
      { "content-type": "application/json", origin: "https://evil.test" },
      { "content-type": "text/plain", origin: APP },
      { "content-type": "application/json" },
      { "content-type": "application/json", "sec-fetch-site": "same-site" },
    ];
    for (const headers of refused) {
      const res = await post(b, headers);
      expect(res.status, JSON.stringify(headers)).toBe(403);
      expect((await res.json()) as object).toMatchObject({ error: "not_from_here" });
    }
  });
});

describe("a person's id in the app", () => {
  it("is the same at every sign-in, and another person's is another", async () => {
    const id = async (who: string) => ((await (await signedIn(who)).get("/me")).json() as Promise<any>).then((me) => me.person.id as string);
    const sam = await id("sam");
    expect(sam).toMatch(/^kp_[a-z2-7]{26}$/);
    expect(await id("sam")).toBe(sam);
    expect(await id("mel")).not.toBe(sam);
  });
});

describe("Kula's AI", () => {
  it("answers the app's ask on Kula's side, and a sign-in that can only look cannot ask", async () => {
    standin.completeAsks.length = 0;
    const sam = await signedIn("sam");
    expect((await sam.run({ action: "complete", prompt: "  Three warm-ups.  " })).json).toEqual({ text: "Kula's answer to: Three warm-ups." });
    expect(standin.completeAsks).toEqual([{ prompt: "Three warm-ups.", person: "sam" }]);
    expect(standin.audit.at(-1)).toMatchObject({ action: "ops.app_complete", person: "sam" });
    expect((await sam.run({ action: "complete", prompt: " " })).json).toMatchObject({ error: "tool", code: "invalid" });
    const olive = await signedIn("olive");
    expect((await olive.run({ action: "complete", prompt: "hi" })).json).toMatchObject({ error: "tool", code: "read_only" });
    expect(standin.completeAsks).toHaveLength(1);
  });
});
