// FL-0's functions on the app connection, against the stand-in Kula: the
// people directory and channels, cards in the Inbox and what people did with
// them, reminders from a tap, email, append-only records and their chain, and
// look-only sign-ins. Each through KulaConnection, as an app calls them.

import { beforeEach, describe, expect, it } from "vitest";
import { chainOf, defineManifest, KulaManifestError, KulaToolError, verifyChain, type KulaConnection, type Manifest } from "../src/index";
import { StandInKula } from "../src/testing/index";

const manifest: Manifest = {
  kula_app: 2,
  app_id: "noticeboard",
  name: "Noticeboard",
  website: "https://noticeboard.example",
  client_id: "https://noticeboard.example/kula/client.json",
  permissions: [
    { name: "read", summary: "Read notices", roles: ["staff", "manager", "admin"] },
    { name: "post", summary: "Post notices and remind people", roles: ["manager", "admin"] },
  ],
  collections: [
    { name: "notices", read: "read", write: "post", search: ["status"] },
    { name: "versions", read: "read", write: "post", search: ["notice"], append_only: true },
  ],
  files: { read: "read", write: "post" },
  functions: ["people.directory", "inbox.cards", "inbox.card_events", "inbox.remind", "mail.send"],
  function_permissions: { "inbox.cards": "post", "inbox.remind": "post" },
};

let kula: StandInKula;
const people = [
  { id: "olive", name: "Olive Owner", role: "owner" as const },
  { id: "ada", name: "Ada Admin", role: "admin" as const },
  { id: "max", name: "Max Manager", role: "manager" as const, locations: ["northside"] },
  { id: "sam", name: "Sam Staff", role: "staff" as const, locations: ["northside"], labels: ["lb_front_desk"] },
  { id: "kim", name: "Kim Staff", role: "staff" as const, locations: ["bayside"] },
  { id: "bea", name: "Bea Billing", role: "billing" as const },
];

beforeEach(() => {
  kula = new StandInKula({
    manifest,
    people,
    locations: [
      { code: "northside", name: "Acme Northside" },
      { code: "bayside", name: "Acme Bayside" },
    ],
  });
});

async function refusal(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    if (e instanceof KulaToolError) return e.code;
    throw e;
  }
  throw new Error("expected Kula to refuse");
}

const pid = async (c: KulaConnection) => (await c.me()).person.id;

describe("manifest", () => {
  it("takes FL-0's functions, function_permissions and append_only", () => {
    const m = defineManifest(manifest);
    expect(m.functions).toEqual(["inbox.card_events", "inbox.cards", "inbox.remind", "mail.send", "people.directory"]);
    expect(m.function_permissions).toEqual({ "inbox.cards": "post", "inbox.remind": "post" });
    expect(m.collections?.find((c) => c.name === "versions")?.append_only).toBe(true);
    expect(m.collections?.find((c) => c.name === "notices")?.append_only).toBeUndefined();
  });

  it("refuses function_permissions as Kula does", () => {
    const bad = (patch: Partial<Manifest>) => () => defineManifest({ ...manifest, ...patch });
    expect(bad({ function_permissions: undefined })).toThrow(/inbox.cards needs a permission in function_permissions/);
    expect(bad({ function_permissions: { "inbox.cards": "post" } })).toThrow(/inbox.remind needs a permission/);
    expect(bad({ function_permissions: { "inbox.cards": "nope", "inbox.remind": "post" } })).toThrow(/"nope", which is not one of the app's permissions/);
    expect(bad({ functions: ["people.directory"], function_permissions: { "inbox.cards": "post" } })).toThrow(/which functions does not/);
    const extra = { "inbox.cards": "post", "inbox.remind": "post", "mail.send": "post" } as Manifest["function_permissions"];
    expect(bad({ function_permissions: extra })).toThrow(KulaManifestError);
    expect(bad({ function_permissions: extra })).toThrow(/"mail.send" takes no permission/);
  });
});

describe("people.directory", () => {
  it("lists the studio's people by their id in the app, names only, billing left out", async () => {
    const c = kula.connectAs("max");
    const all = await c.everyone();
    expect(all.map((p) => p.name)).toEqual(["Ada Admin", "Kim Staff", "Max Manager", "Olive Owner", "Sam Staff"]);
    expect(all.find((p) => p.name === "Sam Staff")).toEqual({ id: await pid(kula.connectAs("sam")), name: "Sam Staff", role: "staff", sites: ["northside"], labels: ["lb_front_desk"] });
    expect(all.every((p) => /^kp_[a-z2-7]{26}$/.test(p.id))).toBe(true);
  });

  it("filters by site (someone at every site counts), role, label and the start of a name, in pages", async () => {
    const c = kula.connectAs("max");
    expect((await c.people({ site: "bayside" })).people.map((p) => p.name)).toEqual(["Ada Admin", "Kim Staff", "Olive Owner"]);
    expect((await c.people({ role: "staff" })).people.map((p) => p.name)).toEqual(["Kim Staff", "Sam Staff"]);
    expect((await c.people({ label: "lb_front_desk" })).people.map((p) => p.name)).toEqual(["Sam Staff"]);
    expect((await c.people({ q: "sta" })).people.map((p) => p.name)).toEqual(["Kim Staff", "Sam Staff"]);
    const first = await c.people({ limit: 2 });
    expect(first.people).toHaveLength(2);
    const second = await c.people({ limit: 2, after: first.next });
    expect(second.people[0].name).toBe("Max Manager");
    expect((await c.people({ limit: 200 })).next).toBe("");
  });

  it("shows each person the channels they may see; the owner sees them all", async () => {
    expect((await kula.connectAs("kim").channels()).map((ch) => ch.title)).toEqual(["Everyone", "Acme Bayside"]);
    const all = await kula.connectAs("olive").channels();
    expect(all.map((ch) => ch.title)).toEqual(["Everyone", "Acme Northside", "Acme Bayside"]);
    expect(all[1]).toEqual({ id: "th_site_northside", title: "Acme Northside", audience: { sites: ["northside"], roles: [], labels: [] }, posting: "everyone", members: 4 });
  });
});

describe("the studio", () => {
  it("has an id and a region, worked out or given, so two studios of one name stay apart", async () => {
    const me = await kula.connectAs("olive").me();
    expect(me.studio).toMatchObject({ region: "au" });
    expect(me.studio.id).toMatch(/^kw_[a-z2-7]+$/);
    const studio = { name: me.studio.name, time_zone: me.studio.time_zone };
    const other = new StandInKula({ manifest, people, studio: { ...studio, id: "kw_other", region: "eu" } });
    expect((await other.connectAs("olive").me()).studio).toEqual({ ...studio, id: "kw_other", region: "eu" });
  });
});

describe("look-only sign-ins", () => {
  it("are the person looking: their own id, read_only, listed once, every write refused", async () => {
    const looking = kula.connectAs("olive", { lookOnly: true });
    const me = await looking.me();
    expect(me.person).toMatchObject({ name: "Olive Owner", role: "owner", read_only: true });
    expect(me.person.id).toBe(await pid(kula.connectAs("olive")));
    expect((await kula.connectAs("olive").me()).person.read_only).toBe(false);
    const listed = await looking.everyone();
    expect(listed.filter((p) => p.id === me.person.id)).toHaveLength(1);
    expect(listed).toHaveLength(5);
    expect(await refusal(looking.cards.post({ to: { channel: "th_everyone" }, card: { title: "Hi" } }))).toBe("read_only");
    expect(await refusal(looking.mail.send({ to: ["auditor@example.com"], subject: "s", words: "w" }))).toBe("read_only");
    expect(await refusal(looking.records("versions").put({ notice: "n1" }))).toBe("read_only");
  });
});

describe("inbox.cards", () => {
  it("posts a card to a channel, changes it in place, counts and withdraws it", async () => {
    const max = kula.connectAs("max");
    const posted = await max.cards.post({
      to: { channel: "th_site_northside" },
      card: { title: "New opening checklist", summary: "Two steps added.", tone: "attention", buttons: [{ id: "ack", label: "Got it", style: "primary" }, { id: "open", label: "Read it", opens: "app" }] },
    });
    expect(posted).toEqual({ card_id: expect.stringMatching(/^card_/), thread_id: "th_site_northside", reached: 4, replayed: false });

    kula.read(posted.card_id, "sam");
    kula.press(posted.card_id, "sam", "ack");
    kula.press(posted.card_id, "sam", "ack");
    kula.deliver(posted.card_id, "olive");
    const got = await max.cards.get(posted.card_id);
    expect(got).toMatchObject({ reached: 4, delivered: 2, read: 1, pressed: { ack: 1 } });
    expect(got.card).toMatchObject({ version: 1, title: "New opening checklist", tone: "attention", status_line: "", photo_file_id: null, channel_id: "th_site_northside", withdrawn: null, app: { id: "noticeboard", name: "Noticeboard" } });

    const changed = await max.cards.update(posted.card_id, { title: "New opening checklist", status_line: "1 of 4 have read it" }, 1);
    expect(changed).toMatchObject({ version: 2, status_line: "1 of 4 have read it", tone: "neutral" });
    expect(await refusal(max.cards.update(posted.card_id, { title: "Again" }))).toBe("rate_limited");
    kula.advance(61_000);
    expect(await refusal(max.cards.update(posted.card_id, { title: "Again" }, 1))).toBe("conflict");

    const gone = await max.cards.withdraw(posted.card_id);
    expect(gone.withdrawn).toEqual({ at: expect.any(String), line: "Withdrawn by Noticeboard" });
    expect(await refusal(max.cards.update(posted.card_id, { title: "Again" }))).toBe("withdrawn");
    expect(await refusal(max.cards.remind(posted.card_id))).toBe("withdrawn");
  });

  it("posts to an audience, each person in their own thread, and replays a client_ref", async () => {
    const ada = kula.connectAs("ada");
    const kim = await pid(kula.connectAs("kim"));
    const to = { audience: { roles: ["manager"], people: [kim] } };
    const one = await ada.cards.post({ to, card: { title: "Roster for next week" }, client_ref: "roster-1" });
    expect(one).toMatchObject({ reached: 2, thread_id: "", replayed: false });
    expect(await ada.cards.post({ to, card: { title: "Roster for next week" }, client_ref: "roster-1" })).toEqual({ ...one, replayed: true });
    const solo = await ada.cards.post({ to: { audience: { people: [kim] } }, card: { title: "Just you" } });
    expect(solo.thread_id).toMatch(/^th_app_/);
    expect(kula.cards.size).toBe(2);
  });

  it("refuses as Kula does", async () => {
    const max = kula.connectAs("max");
    const card = { title: "Hi" };
    expect(await refusal(max.cards.post({ to: { channel: "th_nope" }, card }))).toBe("not_found");
    expect(await refusal(max.cards.post({ to: { audience: { people: ["kp_nobody"] } }, card }))).toBe("invalid");
    expect(await refusal(max.cards.post({ to: { audience: { roles: ["owner"], sites: ["nowhere"], labels: ["lb_none"] } }, card }))).toBe("invalid");
    expect(await refusal(max.cards.post({ to: { channel: "th_everyone" }, card: { title: "x".repeat(81) } }))).toBe("invalid");
    expect(await refusal(max.cards.post({ to: { channel: "th_everyone" }, card: { title: "Hi", buttons: [1, 2, 3, 4].map((i) => ({ id: "b" + i, label: "B" })) } }))).toBe("invalid");
    expect(await refusal(max.cards.post({ to: { channel: "th_everyone" }, card, reminders: { first_after_hours: 2, max: 1 } }))).toBe("invalid");
    expect(await refusal(max.cards.post({ to: { channel: "th_everyone" }, card: { title: "Hi", photo: "f_nope" } }))).toBe("invalid");
    expect(await refusal(max.cards.post({ to: { channel: "th_everyone" }, card, urgent: true }))).toBe("not_permitted");
    expect(await refusal(max.cards.get("card_nope"))).toBe("not_found");
    // Staff hold read, not post: Kula offers them none of the card tools.
    expect(await refusal(kula.connectAs("sam").cards.post({ to: { channel: "th_everyone" }, card }))).toMatch(/not_found|refused|invalid/);
    expect(await kula.connectAs("sam").tools()).not.toContain("kula_card_post");
  });

  it("holds an app to 50 cards a day and 3 urgent ones", async () => {
    const olive = kula.connectAs("olive");
    for (let i = 0; i < 3; i++) await olive.cards.post({ to: { channel: "th_everyone" }, card: { title: "Urgent " + i }, urgent: true });
    expect(await refusal(olive.cards.post({ to: { channel: "th_everyone" }, card: { title: "Urgent 4" }, urgent: true }))).toBe("not_permitted");
    for (let i = 3; i < 50; i++) await olive.cards.post({ to: { channel: "th_everyone" }, card: { title: "Card " + i } });
    expect(await refusal(olive.cards.post({ to: { channel: "th_everyone" }, card: { title: "One more" } }))).toBe("cap_reached");
    kula.advance(864e5 + 1000);
    expect((await olive.cards.post({ to: { channel: "th_everyone" }, card: { title: "Tomorrow" } })).replayed).toBe(false);
  });
});

describe("inbox.card_events and inbox.remind", () => {
  it("answers what people did, oldest first, in pages, by their id in the app", async () => {
    const max = kula.connectAs("max");
    const { card_id } = await max.cards.post({ to: { channel: "th_site_northside" }, card: { title: "Hi", buttons: [{ id: "ack", label: "Got it" }, { id: "open", label: "Open", opens: "app" }] } });
    kula.read(card_id, "sam");
    kula.press(card_id, "sam", "open", "mac");
    kula.press(card_id, "sam", "ack");
    const page = await max.cards.events({ limit: 2 });
    expect(page.events.map((e) => e.kind)).toEqual(["delivered", "read"]);
    expect(page.events[0].person).toBe(await pid(kula.connectAs("sam")));
    const rest = await max.cards.events({ after: page.next });
    expect(rest.events.map((e) => [e.kind, e.button ?? null, e.device])).toEqual([
      ["opened", null, "mac"],
      ["pressed", "ack", "phone"],
    ]);
    expect(rest.next).toBe("");
    // Any of the app's permission holders reads them.
    expect((await kula.connectAs("kim").cards.events({ cardId: card_id })).events).toHaveLength(4);
  });

  it("reminds those who have not pressed, at most once a day each", async () => {
    const max = kula.connectAs("max");
    const { card_id } = await max.cards.post({
      to: { channel: "th_site_northside" },
      card: { title: "Sign the policy", buttons: [{ id: "sign", label: "Sign" }] },
      reminders: { until_pressed: "sign", first_after_hours: 24, every_hours: 24, max: 3 },
    });
    kula.press(card_id, "sam", "sign");
    expect(await max.cards.remind(card_id)).toEqual({ reminded: 3, skipped: 1 });
    expect(await max.cards.remind(card_id)).toEqual({ reminded: 0, skipped: 4 });
    kula.advance(864e5 + 1000);
    const olive = await pid(kula.connectAs("olive"));
    expect(await max.cards.remind(card_id, { people: [olive], words: "Please sign today." })).toEqual({ reminded: 1, skipped: 0 });
    expect(kula.reminded.at(-1)).toMatchObject({ person: "olive", words: "Please sign today." });
    expect(kula.reminded[0].words).toBe("Reminder: Sign the policy");
    expect((await max.cards.events({ cardId: card_id })).events.filter((e) => e.kind === "reminded")).toHaveLength(4);
  });
});

describe("mail.send", () => {
  it("sends for the owner and admins, with the app's own files", async () => {
    const ada = kula.connectAs("ada");
    const f = await ada.files.put({ name: "evidence.csv", contentType: "text/csv", bytes: new TextEncoder().encode("a,b\n1,2\n") });
    const sent = await ada.mail.send({ to: ["auditor@example.com"], subject: "Evidence pack", words: "Attached.", files: [f.id] });
    expect(sent).toEqual({ sent: true, message_id: expect.stringMatching(/^em_/) });
    expect(kula.mails[0]).toMatchObject({ to: ["auditor@example.com"], subject: "Evidence pack", files: [f.id], person: "ada" });
  });

  it("refuses as Kula does", async () => {
    const ada = kula.connectAs("ada");
    expect(await refusal(ada.mail.send({ to: [], subject: "s", words: "w" }))).toBe("invalid");
    expect(await refusal(ada.mail.send({ to: ["a@example.com", "b@example.com", "c@example.com", "d@example.com", "e@example.com", "f@example.com"], subject: "s", words: "w" }))).toBe("invalid");
    expect(await refusal(ada.mail.send({ to: ["Ann <ann@example.com>"], subject: "s", words: "w" }))).toBe("invalid");
    expect(await refusal(ada.mail.send({ to: ["ann@example.com"], subject: "", words: "w" }))).toBe("invalid");
    expect(await refusal(ada.mail.send({ to: ["ann@example.com"], subject: "s", words: "w", files: ["f_nope"] }))).toBe("invalid");
    for (let i = 0; i < 20; i++) await ada.mail.send({ to: ["ann@example.com"], subject: "s" + i, words: "w" });
    expect(await refusal(ada.mail.send({ to: ["ann@example.com"], subject: "s", words: "w" }))).toBe("cap_reached");
    // A manager is offered no mail tool at all.
    expect(await kula.connectAs("max").tools()).not.toContain("kula_mail_send");
  });
});

describe("append-only collections", () => {
  it("chains each new record, refuses a change or a delete, and verifies", async () => {
    const max = kula.connectAs("max");
    const v = max.records<{ notice: string; text: string; n?: number }>("versions");
    const a = await v.put({ notice: "n1", text: "First <b>&" });
    const b = await v.put({ text: "Second", notice: "n1", n: 2 }, { id: "v2" });
    expect([a.seq, b.seq]).toEqual([1, 2]);
    expect(a.chain).toBe(await chainOf("", { id: a.id, seq: 1, data: a.data }));
    expect(b.chain).toBe(await chainOf(a.chain!, { id: "v2", seq: 2, data: { n: 2, notice: "n1", text: "Second" } }));

    expect(await refusal(v.put({ notice: "n1", text: "changed" }, { id: "v2" }))).toBe("append_only");
    expect(await refusal(v.delete("v2"))).toBe("append_only");
    expect(await refusal(max.batch([{ op: "put", collection: "versions", data: { notice: "n2", text: "ok" } }, { op: "delete", collection: "versions", id: a.id }]))).toBe("append_only");
    const batched = await max.batch([
      { op: "put", collection: "versions", data: { notice: "n2", text: "third" } },
      { op: "put", collection: "versions", data: { notice: "n2", text: "fourth" } },
    ]);
    expect(batched.map((r) => r.record?.seq)).toEqual([3, 4]);
    // An ordinary collection carries no chain.
    expect((await max.records("notices").put({ status: "live" })).seq).toBeUndefined();

    const all = await v.verify();
    expect(all).toEqual({ ok: true, count: 4, first_seq: 1, last_seq: 4, head: batched[1].record!.chain });
    expect(await v.verify({ fromSeq: 2, toSeq: 3 })).toEqual({ ok: true, count: 2, first_seq: 2, last_seq: 3, head: batched[0].record!.chain });
    expect(await refusal(v.verify({ fromSeq: 3, toSeq: 2 }))).toBe("invalid");
    expect(await refusal(max.records("notices").verify())).toBe("not_found");

    // Anyone holding the records works the same head out, and a changed one breaks it.
    const rows = (await v.list({ limit: 200 })).records;
    expect(await verifyChain(rows)).toMatchObject({ ok: true, head: all.head });
    kula.records.get("versions|v2")!.data.text = "tampered";
    expect(await v.verify()).toMatchObject({ ok: false, broken_at: 2 });
  });

  it("matches Kula's canonical form: keys sorted at every level, no spaces", async () => {
    // Worked by hand: sha256("" + '{"data":{"a":[1,{"b":true,"c":null}],"z":"x"},"id":"r1","seq":1}').
    const want = await crypto.subtle.digest("SHA-256", new TextEncoder().encode('{"data":{"a":[1,{"b":true,"c":null}],"z":"x"},"id":"r1","seq":1}'));
    const hex = [...new Uint8Array(want)].map((x) => x.toString(16).padStart(2, "0")).join("");
    expect(await chainOf("", { id: "r1", seq: 1, data: { z: "x", a: [1, { c: null, b: true }] } })).toBe(hex);
  });
});
