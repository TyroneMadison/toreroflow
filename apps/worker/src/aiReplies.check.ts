// AI replies (F5), the worker half, on an in-memory Prisma with Claude, the
// Instagram Graph API and Zernio faked: off by default (no draft, no call),
// drafts only never sends, autopilot sends after its delay with typing, and
// every send gate re-checked at send time (kill switch, window, team reply,
// a new message, paused, handoff), handoff rules before the model, Messenger
// never answered unprompted and drafted on request only inside the window,
// one draft per inbound message, the daily cap, a model failure. Per brand:
// live sources in the prompt and their links allowed, a source that is down
// hands off what depends on it, opt-out, the automated-assistant line, the
// brand's own Claude key and the agency-name guard. TikTok through Zernio
// (TT1): answered on its own, only messages after AI replies were turned on,
// inside 48 hours and 10 replies (read fresh before each send), an
// Idempotency-Key per bubble, never a double send, Zernio refusals in plain
// English.
import assert from "node:assert/strict";

process.env.TOKEN_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("base64");
process.env.BUSINESS_TIMEZONE = "UTC";

const { encryptSecret, getPrisma, Prisma, setDmNotify } = await import("@toreroflow/db");
const notified: Array<Record<string, unknown>> = [];
setDmNotify(async (_c, payload) => void notified.push(JSON.parse(payload)));
const { aiTick, draftQuietThreads, draftThread, sendDueDrafts, setAiPause, setAiWriter, setAiZernio, DM_AI_KILL_KEY } = await import("./aiReplies");
const { clearDmKnowledgeCache } = await import("@toreroflow/core");

type Row = Record<string, any>;
let n = 0;
const id = (p: string) => `${p}${++n}`;
const dup = () => new Prisma.PrismaClientKnownRequestError("Unique constraint failed", { code: "P2002", clientVersion: "check" });
// The scenarios from before live sources keep their exact bubbles: their brand has the disclosure off.
const LEGACY_BRAND = { disclose: false };
const db = { accounts: [] as Row[], settings: [] as Row[], threads: [] as Row[], contacts: [] as Row[], messages: [] as Row[], drafts: [] as Row[], runs: [] as Row[], kill: null as Row | null, brand: LEGACY_BRAND as Row | null };

const apply = (row: Row, data: Row) => {
  for (const [k, v] of Object.entries(data)) if (v !== undefined) row[k] = v;
  row.updatedAt = new Date();
  return row;
};
const compose = (t: Row) => {
  const a = db.accounts.find((x) => x.id === t.dmAccountId)!;
  const c = db.contacts.find((x) => x.id === t.contactId)!;
  return {
    ...t,
    contact: { ...c, tags: (c.tags ?? []).map((name: string) => ({ tag: { name } })) },
    dmAccount: { ...a, aiSettings: db.settings.find((s) => s.dmAccountId === a.id) ?? null, client: { name: "Sample Client", agencyId: "A", providerProfileId: "prof", dmAiBrand: db.brand }, socialAccount: { handle: a.username, providerAccountId: a.providerAccountId ?? null } },
  };
};
const prisma = getPrisma() as unknown as Record<string, unknown>;
const fake = (name: string, value: object) => Object.defineProperty(prisma, name, { value, configurable: true });
fake("appSetting", { findUnique: async ({ where }: Row) => (where.agencyId_key.key === DM_AI_KILL_KEY && db.kill ? db.kill : null) });
fake("dmThread", {
  findUnique: async ({ where }: Row) => {
    const t = db.threads.find((x) => x.id === where.id);
    return t ? compose(t) : null;
  },
  // The quiet-thread queries: the conditions that matter here, applied as Postgres would.
  findMany: async ({ where }: Row) => {
    const now = where.windowEndsAt.gt as Date;
    if (where.source === "zernio") {
      // TikTok (TT1): Zernio threads of TikTok accounts with AI on and a turned-on time.
      return db.threads
        .filter((t) => {
          const a = db.accounts.find((x) => x.id === t.dmAccountId)!;
          const s = db.settings.find((x) => x.dmAccountId === a.id);
          return (
            t.source === "zernio" &&
            !!t.externalId &&
            t.lastDirection === "in" &&
            t.status !== "done" &&
            !t.pausedAt &&
            !t.aiOff &&
            !t.aiHandoffAt &&
            t.lastInboundAt <= where.lastInboundAt.lte &&
            t.lastInboundAt > where.lastInboundAt.gt &&
            t.windowEndsAt > now &&
            (!t.aiPausedUntil || t.aiPausedUntil <= now) &&
            a.platform === "tiktok" &&
            s?.enabled === true &&
            !!s.enabledAt
          );
        })
        .map((t) => ({ id: t.id, lastInboundAt: t.lastInboundAt, dmAccount: { aiSettings: db.settings.find((x) => x.dmAccountId === t.dmAccountId) ?? null } }));
    }
    return db.threads
      .filter((t) => {
        const a = db.accounts.find((x) => x.id === t.dmAccountId)!;
        const s = db.settings.find((x) => x.dmAccountId === a.id);
        return (
          t.source === "native" &&
          t.lastDirection === "in" &&
          t.status !== "done" &&
          !t.pausedAt &&
          !t.aiOff &&
          !t.aiHandoffAt &&
          t.lastInboundAt <= where.lastInboundAt.lte &&
          t.lastInboundAt > where.lastInboundAt.gt &&
          t.windowEndsAt > now &&
          (!t.aiPausedUntil || t.aiPausedUntil <= now) &&
          a.transport === "native" &&
          a.status === "active" &&
          a.platform === "instagram" &&
          s?.enabled === true
        );
      })
      .map((t) => ({ id: t.id }));
  },
  update: async ({ where, data }: Row) => apply(db.threads.find((t) => t.id === where.id)!, data),
});
fake("dmMessage", {
  findMany: async ({ where, take }: Row) =>
    db.messages
      .filter((m) => m.threadId === where.threadId && !m.unsentAt && m.status === "sent")
      .sort((a, b) => b.sentAt - a.sentAt)
      .slice(0, take),
  findFirst: async ({ where }: Row) =>
    db.messages
      .filter((m) => m.threadId === where.threadId && m.direction === where.direction && (!where.sentAt || m.sentAt > where.sentAt.gt) && !(where.NOT?.text?.in ?? []).includes(m.text))
      .sort((a, b) => b.sentAt - a.sentAt)[0] ?? null,
  upsert: async ({ where, create }: Row) => {
    const had = db.messages.find((m) => m.threadId === where.threadId_externalId.threadId && m.externalId === where.threadId_externalId.externalId);
    if (had) return had;
    const row = { id: id("m"), unsentAt: null, attachments: null, ...create };
    db.messages.push(row);
    return row;
  },
});
fake("dmAiDraft", {
  create: async ({ data }: Row) => {
    if (db.drafts.some((d) => d.threadId === data.threadId && d.forExternalId === data.forExternalId)) throw dup();
    const row = { id: id("d"), bubbles: [], note: null, stage: null, reason: null, sendAt: null, sentAt: null, sentHow: null, messageExternalId: null, costCents: 0, createdAt: new Date(), updatedAt: new Date(), ...data };
    db.drafts.push(row);
    return row;
  },
  update: async ({ where, data }: Row) => apply(db.drafts.find((d) => d.id === where.id)!, data),
  updateMany: async ({ where, data }: Row) => {
    const hit = db.drafts.filter((d) => (!where.id || d.id === where.id) && (!where.threadId || d.threadId === where.threadId) && d.status === where.status);
    hit.forEach((d) => apply(d, data));
    return { count: hit.length };
  },
  findMany: async ({ where }: Row) => db.drafts.filter((d) => d.status === where.status && d.sendAt && d.sendAt <= where.sendAt.lte).sort((a, b) => a.sendAt - b.sendAt).map((d) => ({ id: d.id })),
  findUniqueOrThrow: async ({ where }: Row) => ({ ...db.drafts.find((d) => d.id === where.id)! }),
  // The newest sent AI reply of a chat (the disclosure check).
  findFirst: async ({ where }: Row) => db.drafts.filter((d) => d.threadId === where.threadId && d.status === where.status && d.sentAt).sort((a, b) => b.sentAt - a.sentAt)[0] ?? null,
  count: async ({ where }: Row) => db.drafts.filter((d) => d.dmAccountId === where.dmAccountId && d.status === "sent" && d.sentHow === "auto" && d.sentAt > where.sentAt.gt).length,
});
fake("dmAutomationRun", { findFirst: async ({ where }: Row) => db.runs.find((r) => r.dmAccountId === where.dmAccountId && r.eventKey === where.eventKey && where.status.in.includes(r.status)) ?? null });
fake("dmContact", { update: async ({ where, data }: Row) => apply(db.contacts.find((c) => c.id === where.id)!, data) });
fake("dmAccount", { update: async ({ where, data }: Row) => apply(db.accounts.find((a) => a.id === where.id)!, data) });
fake("client", { findUnique: async () => ({ agencyId: "A" }) });
fake("systemAlert", { upsert: async () => ({}) });

// ---- Claude, Instagram and Zernio, faked ----
let writes: Array<{ system: string; user: string; apiKey?: string }> = [];
let answer: Row | Error = { action: "reply", bubbles: ["Hi! We are open 7 AM to 8 PM."], stage: "engaged", note: "Asked about hours", reason: "hours" };
setAiWriter(async (system, user, apiKey) => {
  writes.push({ system, user, apiKey });
  if (answer instanceof Error) throw answer;
  return { text: JSON.stringify(answer), model: "claude-check", inputTokens: 1200, outputTokens: 80, refused: false };
});
setAiPause(async () => undefined);
type Call = { url: string; body: Row | null };
let calls: Call[] = [];
// The brand's live fleet source (Dud Rents' bot API), up or down.
const FLEET_URL = "https://dudrents.biz/api/bot/fleet-availability";
let fleetDown = false;
const sourceCalls: Array<{ url: string; auth: string | null }> = [];
globalThis.fetch = (async (input: string | URL, init?: RequestInit) => {
  const url = String(input);
  if (url === FLEET_URL) {
    sourceCalls.push({ url, auth: new Headers(init?.headers).get("authorization") });
    if (fleetDown) return new Response("down", { status: 503 });
    const fleet = {
      source: "fleet",
      url: "https://dudrents.com/fleet",
      days: 30,
      cars: [{ slug: "urus", name: "Lamborghini Urus", dailyRate: 899, status: { state: "available", label: "Available now", freeFrom: null }, openDates: ["2026-11-28", "2026-11-29"], bookingUrl: "https://dudrents.com/fleet/urus", vin: "SECRETVIN" }],
    };
    return new Response(JSON.stringify(fleet), { status: 200, headers: { "Content-Type": "application/json" } });
  }
  const body = init?.body ? (JSON.parse(String(init.body)) as Row) : null;
  calls.push({ url, body });
  if (!url.startsWith("https://graph.instagram.com/")) throw new Error(`unexpected fetch ${url}`);
  const ok = (b: object) => new Response(JSON.stringify(b), { status: 200, headers: { "Content-Type": "application/json" } });
  if (url.endsWith("/me/messages")) return ok(body?.sender_action ? { recipient_id: "IGSID" } : { message_id: `mid.ai${calls.length}`, recipient_id: "IGSID" });
  throw new Error(`unexpected Graph call ${url}`);
}) as typeof fetch;
const sends = () => calls.filter((c) => c.body?.message);
const typing = () => calls.filter((c) => c.body?.sender_action === "typing_on");
let zernioMessages: Row[] = [];
setAiZernio({ conversationMessages: async () => zernioMessages } as never);

// ---- fixtures ----
const T0 = new Date("2026-11-27T15:00:00Z");
const at = (s: number) => new Date(T0.getTime() + s * 1000);
db.accounts.push(
  { id: "ig", socialAccountId: "sa-ig", platform: "instagram", transport: "native", status: "active", accessTokenEnc: encryptSecret("IG-TOKEN"), username: "sample.handle", clientId: "c1" },
  { id: "fb", socialAccountId: "sa-fb", platform: "facebook", transport: "zernio", status: "active", accessTokenEnc: null, username: "samplepage", providerAccountId: "z-fb", clientId: "c1" },
);
function chat(text: string, patch: Row = {}, account = "ig"): Row {
  const c = { id: id("c"), externalId: id("IGSID-"), displayName: "Alex", handle: "alex.sample", stage: "new", tags: [] as string[] };
  db.contacts.push(c);
  const inboundAt = at(-120);
  const t = {
    id: id("t"),
    dmAccountId: account,
    contactId: c.id,
    source: account === "ig" ? "native" : "zernio",
    externalId: account === "ig" ? null : "conv-1",
    status: "open",
    pausedAt: null,
    aiOff: false,
    aiHandoffAt: null,
    aiHandoffReason: null,
    aiPausedUntil: null,
    lastDirection: "in",
    lastInboundAt: inboundAt,
    windowEndsAt: new Date(inboundAt.getTime() + 24 * 3600_000),
    ...patch,
  };
  db.threads.push(t);
  if (account === "ig") db.messages.push({ id: id("m"), threadId: t.id, externalId: id("mid.in"), direction: "in", text, status: "sent", sentAt: inboundAt, unsentAt: null, attachments: null });
  return t;
}
const settings = (patch: Row) => {
  db.settings = db.settings.filter((s) => s.dmAccountId !== (patch.dmAccountId ?? "ig"));
  db.settings.push({ dmAccountId: "ig", ...patch });
};
const reset = () => {
  for (const k of ["threads", "contacts", "messages", "drafts", "runs", "settings"] as const) db[k] = [];
  db.kill = null;
  db.brand = LEGACY_BRAND;
  fleetDown = false;
  clearDmKnowledgeCache();
  calls = [];
  writes = [];
  answer = { action: "reply", bubbles: ["Hi! We are open 7 AM to 8 PM."], stage: "engaged", note: "Asked about hours", reason: "hours" };
};

// 1. OFF by default: no settings row, nothing is written or called.
reset();
chat("Are you open on Sundays?");
await aiTick(T0);
assert.equal(db.drafts.length, 0, "no draft without a person turning it on");
assert.equal(writes.length + calls.length, 0, "no model or Instagram call");
// A row that is there but off: the same.
settings({ enabled: false, mode: "autopilot" });
await aiTick(T0);
assert.equal(db.drafts.length, 0);

// 2. Drafts only: written, left for a person, never sent.
reset();
settings({ enabled: true });
const t2 = chat("Are you open on Sundays?");
await aiTick(T0);
assert.equal(db.drafts.length, 1);
assert.equal(db.drafts[0]!.status, "draft");
assert.deepEqual(db.drafts[0]!.bubbles, ["Hi! We are open 7 AM to 8 PM."]);
assert.ok(db.drafts[0]!.costCents > 0, "the spend is metered");
assert.match(writes[0]!.system, /assistant for Sample Client/);
assert.match(writes[0]!.user, /THEM: Are you open on Sundays\?/);
await aiTick(at(3600));
assert.equal(sends().length, 0, "drafts only never sends");
// Idempotent: the same message is never written for twice.
await draftQuietThreads(at(10));
assert.equal(db.drafts.filter((d) => d.threadId === t2.id).length, 1);
assert.equal(writes.length, 1);

// 3. Autopilot: queued behind the delay, sent with typing, the chat updated.
reset();
settings({ enabled: true, mode: "autopilot", replyDelayMinSec: 30, replyDelayMaxSec: 30 });
const t3 = chat("What time do you open?");
await aiTick(T0);
assert.equal(db.drafts[0]!.status, "queued");
assert.equal(+db.drafts[0]!.sendAt, +at(30));
await sendDueDrafts(at(10));
assert.equal(sends().length, 0, "not before the delay");
await sendDueDrafts(at(31));
assert.equal(sends().length, 1);
assert.equal(typing().length, 1, "the typing dots first");
assert.equal(db.drafts[0]!.status, "sent");
assert.equal(db.drafts[0]!.sentHow, "auto");
assert.equal(t3.lastDirection, "out");
assert.ok(notified.some((e) => e.threadId === t3.id && e.kind === "out"), "an AI send tells the open Inboxes");
assert.equal(db.contacts.find((c) => c.id === t3.contactId)!.stage, "engaged", "the stage it chose");
assert.ok(db.messages.some((m) => m.threadId === t3.id && m.direction === "out" && m.text === "Hi! We are open 7 AM to 8 PM."));
await sendDueDrafts(at(120));
assert.equal(sends().length, 1, "sent once");

// 4. Gates at send time.
const queued = (patch: Row = {}, text = "What time do you open?") => {
  const t = chat(text, patch);
  return t;
};
// the kill switch: kept as a draft for a person
reset();
settings({ enabled: true, mode: "autopilot", replyDelayMinSec: 0, replyDelayMaxSec: 0 });
queued();
await draftQuietThreads(T0);
db.kill = { value: { at: T0.toISOString(), by: "u1" } };
await sendDueDrafts(at(1));
assert.equal(sends().length, 0, "the kill switch stops it");
assert.equal(db.drafts[0]!.status, "draft");
// the window closed while it waited
reset();
settings({ enabled: true, mode: "autopilot", replyDelayMinSec: 0, replyDelayMaxSec: 0 });
const tw = queued();
await draftQuietThreads(T0);
tw.windowEndsAt = at(60);
await sendDueDrafts(at(1));
assert.equal(sends().length, 0, "never when the window is closing");
assert.equal(db.drafts[0]!.status, "skipped");
// the team replied in the meantime
reset();
settings({ enabled: true, mode: "autopilot", replyDelayMinSec: 0, replyDelayMaxSec: 0 });
const tt = queued();
await draftQuietThreads(T0);
tt.lastDirection = "out";
await sendDueDrafts(at(1));
assert.equal(sends().length, 0);
assert.equal(db.drafts[0]!.status, "skipped");
// they wrote again: stale, discarded
reset();
settings({ enabled: true, mode: "autopilot", replyDelayMinSec: 0, replyDelayMaxSec: 0 });
const tn = queued();
await draftQuietThreads(T0);
db.messages.push({ id: id("m"), threadId: tn.id, externalId: "mid.newer", direction: "in", text: "also, parking?", status: "sent", sentAt: at(0), unsentAt: null, attachments: null });
await sendDueDrafts(at(1));
assert.equal(sends().length, 0);
assert.equal(db.drafts[0]!.status, "discarded");
// paused while it waited
reset();
settings({ enabled: true, mode: "autopilot", replyDelayMinSec: 0, replyDelayMaxSec: 0 });
const tp = queued();
await draftQuietThreads(T0);
tp.pausedAt = T0;
await sendDueDrafts(at(1));
assert.equal(sends().length, 0);
// the daily cap: kept as a draft
reset();
settings({ enabled: true, mode: "autopilot", replyDelayMinSec: 0, replyDelayMaxSec: 0, dailyCap: 1 });
db.drafts.push({ id: "old", dmAccountId: "ig", threadId: "x", forExternalId: "x", status: "sent", sentHow: "auto", sentAt: at(-60) });
queued();
await draftQuietThreads(T0);
await sendDueDrafts(at(1));
assert.equal(sends().length, 0);
assert.equal(db.drafts.find((d) => d.id !== "old")!.status, "draft");

// 5. Never written for at all.
reset();
settings({ enabled: true, mode: "autopilot" });
chat("hi", { pausedAt: T0 });
chat("hi", { aiOff: true });
chat("hi", { aiHandoffAt: T0 });
chat("hi", { aiPausedUntil: at(3600) });
chat("hi", { lastDirection: "out" });
chat("hi", { windowEndsAt: at(-1) });
chat("hi", { lastInboundAt: at(-10), windowEndsAt: at(3600) });
const friend = chat("hi");
db.contacts.find((c) => c.id === friend.contactId)!.tags = ["Friend"];
const auto = chat("GUIDE");
db.runs.push({ dmAccountId: "ig", eventKey: `message:${db.messages.find((m) => m.threadId === auto.id)!.externalId}`, status: "sent" });
await aiTick(T0);
assert.equal(db.drafts.length, 0, "paused, off, handed off, team pause, they spoke last, window, still typing, friend, automation answered");
assert.equal(writes.length, 0);

// 6. Handoff rules before the model, and the model's own handoff and stop.
reset();
settings({ enabled: true, mode: "autopilot" });
const th = chat("How much is a class for a group of 6?");
await aiTick(T0);
assert.equal(writes.length, 0, "a rule match never reaches the model");
assert.equal(db.drafts[0]!.status, "handoff");
assert.equal(th.aiHandoffReason, "Asked about price");
assert.ok(th.aiHandoffAt);
answer = { action: "handoff", bubbles: [], stage: "engaged", note: "", reason: "Not sure about mats" };
const tm = chat("Can I bring my own mat?");
await aiTick(T0);
assert.equal(db.drafts.find((d) => d.threadId === tm.id)!.status, "handoff");
assert.equal(tm.aiHandoffReason, "Not sure about mats");
answer = { action: "stop", bubbles: [], stage: "won", note: "", reason: "they said thanks" };
const ts = chat("thanks!");
await aiTick(T0);
assert.equal(db.drafts.find((d) => d.threadId === ts.id)!.status, "skipped");
assert.equal(sends().length, 0);
// a model failure is a failed row, never a send
answer = new Error("overloaded");
const tf = chat("Where are you?");
await aiTick(T0);
assert.equal(db.drafts.find((d) => d.threadId === tf.id)!.status, "failed");

// 7. Messenger: never unprompted, a draft on request inside the window only.
reset();
settings({ enabled: true, mode: "autopilot", dmAccountId: "fb" });
const tfb = chat("Hi! Are you open on Sundays?", {}, "fb");
await aiTick(T0);
assert.equal(db.drafts.length, 0, "Messenger is never written for on its own");
zernioMessages = [{ id: "zm1", message: "Hi! Are you open on Sundays?", direction: "incoming", createdAt: at(-300).toISOString(), attachments: [] }];
const r = await draftThread(tfb.id, "request", T0, "u1");
assert.equal(r?.status, "draft", "a person asked: a draft, never queued");
await sendDueDrafts(at(3600));
assert.equal(sends().length, 0);
zernioMessages = [{ id: "zm2", message: "old", direction: "incoming", createdAt: at(-25 * 3600).toISOString(), attachments: [] }];
const closed = await draftThread(tfb.id, "request", at(5), "u1");
assert.equal(closed?.status, "failed");
assert.match(closed!.reason ?? "", /window closed/);
// and a request on an account with AI replies off writes nothing
db.settings = [];
assert.equal(await draftThread(tfb.id, "request", at(9), "u1"), null);

// 8. Live sources: in the prompt, their links allowed, the private keys gone.
reset();
settings({ enabled: true });
db.brand = { sources: [{ kind: "fleet", url: FLEET_URL }], sourceKeyEnc: encryptSecret("bot-key-1234"), contactEmail: "tyrone@torerone.com", disclose: false };
answer = { action: "reply", bubbles: ["The Urus is open tomorrow: https://dudrents.com/fleet/urus", "More at https://random.example/deal"], stage: "engaged", note: "", reason: "availability" };
const tk = chat("Is the Urus free tomorrow?");
await aiTick(T0);
assert.equal(writes.length, 1);
assert.match(writes[0]!.system, /LIVE SOURCE: Fleet and availability \(from https:\/\/dudrents\.com\/fleet\)/, "the live fleet is in the prompt");
assert.match(writes[0]!.system, /- Lamborghini Urus \(urus\): \$899\/day\. Available now\. Open in the next 30 days: 2026-11-28 to 2026-11-29\. Book: https:\/\/dudrents\.com\/fleet\/urus/);
assert.match(writes[0]!.system, /give exactly tyrone@torerone\.com/);
assert.match(writes[0]!.system, /Today is Friday, November 27, 2026/);
assert.doesNotMatch(writes[0]!.system, /SECRETVIN/, "private keys never reach the model");
assert.equal(sourceCalls.at(-1)!.auth, "Bearer bot-key-1234", "the source key goes in the header");
const dk = db.drafts.find((d) => d.threadId === tk.id)!;
assert.equal(dk.status, "draft");
assert.ok(dk.bubbles[0].includes("https://dudrents.com/fleet/urus"), "the fleet booking link stays");
assert.ok(!dk.bubbles.join(" ").includes("random.example"), "a random link is stripped");
assert.equal(writes[0]!.apiKey, undefined, "no brand key: the agency key");

// 9. A source that is down: what depends on it goes to the team, the rest is answered.
reset();
settings({ enabled: true, mode: "autopilot" });
db.brand = { sources: [{ kind: "fleet", url: FLEET_URL }], disclose: false };
fleetDown = true;
const tdown = chat("is the Urus free tomorrow?");
await aiTick(T0);
assert.equal(writes.length, 0, "no model call");
assert.equal(db.drafts.find((d) => d.threadId === tdown.id)!.status, "handoff");
assert.equal(tdown.aiHandoffReason, "Fleet and availability could not be read just now, so the team should answer");
assert.ok(tdown.aiHandoffAt);
const thours = chat("what are your hours?");
await aiTick(T0);
assert.equal(writes.length, 1, "a question that does not need the fleet is answered");
assert.match(writes[0]!.system, /These live sources could not be read just now: Fleet and availability\./);
assert.match(writes[0]!.system, /LIVE SOURCE: Fleet and availability: could not be read just now\./);
assert.equal(db.drafts.find((d) => d.threadId === thours.id)!.status, "queued");

// 10. Opt-out: the AI and the DM automations stop in that chat, queued replies dropped, nothing sent.
reset();
settings({ enabled: true, mode: "autopilot", replyDelayMinSec: 0, replyDelayMaxSec: 0 });
const tstop = chat("STOP");
db.drafts.push({ id: "q-old", dmAccountId: "ig", threadId: tstop.id, forExternalId: "mid.older", status: "queued", sendAt: at(-1), bubbles: ["Earlier reply"] });
db.drafts.push({ id: "q-other", dmAccountId: "ig", threadId: "another", forExternalId: "mid.x", status: "queued", sendAt: at(600), bubbles: ["x"] });
await draftQuietThreads(T0);
assert.equal(writes.length, 0, "no model call");
assert.equal(tstop.aiOff, true, "AI off in this chat");
assert.equal(+tstop.pausedAt, +T0, "auto replies paused in this chat");
assert.equal(db.drafts.find((d) => d.id === "q-old")!.status, "discarded");
assert.equal(db.drafts.find((d) => d.id === "q-old")!.reason, "They asked not to be messaged");
assert.equal(db.drafts.find((d) => d.id === "q-other")!.status, "queued", "other chats untouched");
const skipped = db.drafts.find((d) => d.threadId === tstop.id && d.id !== "q-old")!;
assert.equal(skipped.status, "skipped");
assert.equal(skipped.reason, "Asked not to be messaged: AI and auto replies are off in this chat");
await sendDueDrafts(at(5));
assert.equal(sends().length, 0, "nothing sent");

// 11. The automated-assistant line: on the first AI reply, not the second, again after the team wrote.
reset();
settings({ enabled: true });
db.brand = null;
const tdisc = chat("Are you open on Sundays?");
await aiTick(T0);
const DISCLOSURE = "Hi, you are chatting with Sample Client's automated assistant. Ask for a real person anytime.";
const first = db.drafts.find((d) => d.threadId === tdisc.id)!;
assert.deepEqual(first.bubbles, [DISCLOSURE, "Hi! We are open 7 AM to 8 PM."], "no brand row: the disclosure is on by default");
const said = (text: string, s: number) => {
  const m = { id: id("m"), threadId: tdisc.id, externalId: id("mid.in"), direction: "in", text, status: "sent", sentAt: at(s), unsentAt: null, attachments: null };
  db.messages.push(m);
  Object.assign(tdisc, { lastDirection: "in", lastInboundAt: at(s), windowEndsAt: new Date(at(s).getTime() + 24 * 3600_000) });
};
const sent = (d: Row, s: number) => {
  Object.assign(d, { status: "sent", sentHow: "as_is", sentAt: at(s) });
  db.messages.push({ id: id("m"), threadId: tdisc.id, externalId: id("mid.out"), direction: "out", text: d.bubbles.join(" "), status: "sent", sentAt: at(s + 2), unsentAt: null, attachments: null });
};
sent(first, 0);
said("And Saturdays?", 100);
// A busy tick stored one of its own bubbles 90 s after the draft's sentAt: still the AI, not a person.
db.messages.push({ id: id("m"), threadId: tdisc.id, externalId: id("mid.late"), direction: "out", text: "Hi! We are open 7 AM to 8 PM.", status: "sent", sentAt: at(90), unsentAt: null, attachments: null });
const second = await draftThread(tdisc.id, "auto", at(200));
assert.deepEqual(second!.bubbles, ["Hi! We are open 7 AM to 8 PM."], "not on the second reply, even with a late own bubble");
sent(second!, 200);
db.messages.push({ id: id("m"), threadId: tdisc.id, externalId: id("mid.team"), direction: "out", text: "Hey, it's Dud", status: "sent", sentAt: at(400), unsentAt: null, attachments: null });
said("Thanks Dud, one more thing", 500);
const third = await draftThread(tdisc.id, "auto", at(600));
assert.equal(third!.bubbles[0], DISCLOSURE, "again after a person took over");
db.brand = { disclose: true, discloseText: "Automated assistant for Sample Client here." };
said("ok", 700);
db.drafts = db.drafts.filter((d) => d.threadId !== tdisc.id);
const own = await draftThread(tdisc.id, "auto", at(800));
assert.equal(own!.bubbles[0], "Automated assistant for Sample Client here.", "the brand's own wording");

// 12. The brand's own Claude key reaches the writer; an agency name in a reply hands off.
reset();
settings({ enabled: true });
db.brand = { anthropicKeyEnc: encryptSecret("sk-ant-brand-key-abcdefghijklmnopqrst"), disclose: false };
chat("Are you open on Sundays?");
await aiTick(T0);
assert.equal(writes[0]!.apiKey, "sk-ant-brand-key-abcdefghijklmnopqrst", "the brand's key, decrypted for the writer");
answer = { action: "reply", bubbles: ["Sure! Tyrone Madison set this up for us."], stage: "engaged", note: "", reason: "" };
const tag = chat("Who runs this page?");
await aiTick(T0);
const dag = db.drafts.find((d) => d.threadId === tag.id)!;
assert.equal(dag.status, "handoff");
assert.equal(dag.reason, "The reply named the agency");
assert.deepEqual(dag.bubbles, []);
assert.equal(tag.aiHandoffReason, "The reply named the agency");

// ---------------------------------------------------------------------------
// 20. TikTok through Zernio (TT1). Nothing here reaches a real Zernio: the
// provider is a fake that records every send.
// ---------------------------------------------------------------------------
type TtSend = { conversationId: string; input: Row; key: string | undefined };
const ttSends: TtSend[] = [];
let ttMessages: Row[] = [];
let ttFail: Error | null = null;
const { ZernioError } = await import("@toreroflow/publishers");
setAiZernio({
  conversationMessages: async () => ttMessages,
  sendMessage: async (conversationId: string, input: Row, opts: Row = {}) => {
    if (ttFail) throw ttFail;
    // Zernio replays a key it has seen (Idempotency-Key): the check counts distinct keys as sends.
    if (!ttSends.some((x) => x.key === opts.idempotencyKey)) ttSends.push({ conversationId, input, key: opts.idempotencyKey });
    return { messageId: `tt-out-${ttSends.length}` };
  },
} as never);
db.accounts.push({ id: "tt", socialAccountId: "sa-tt", platform: "tiktok", transport: "zernio", status: "active", accessTokenEnc: null, username: "sample.tiktok", providerAccountId: "z-tt", clientId: "c1" });
const ttChat = (inboundAt: Date, patch: Row = {}) =>
  chat("Is the Urus free this weekend?", { lastInboundAt: inboundAt, windowEndsAt: new Date(inboundAt.getTime() + 48 * 3600_000), ...patch }, "tt");
const ttIn = (idv: string, when: Date, text = "Is the Urus free this weekend?") => ({ id: idv, message: text, direction: "incoming", createdAt: when.toISOString(), attachments: [] });
const ttOut = (idv: string, when: Date) => ({ id: idv, message: "ok", direction: "outgoing", createdAt: when.toISOString(), attachments: [] });
const ttSettings = (patch: Row) => {
  db.settings = db.settings.filter((x) => x.dmAccountId !== "tt");
  db.settings.push({ dmAccountId: "tt", enabled: true, mode: "autopilot", replyDelayMinSec: 0, replyDelayMaxSec: 0, typing: false, dailyCap: 50, ...patch });
};
const ttReset = () => {
  reset();
  ttSends.length = 0;
  ttMessages = [];
  ttFail = null;
};

// 20a. History from the first sync is never answered: the message came before AI replies were turned on.
ttReset();
ttSettings({ enabledAt: at(-60) });
ttChat(at(-120));
ttMessages = [ttIn("tm-old", at(-120))];
await aiTick(T0);
await aiTick(at(600));
assert.equal(db.drafts.length, 0, "a TikTok message from before the toggle gets no draft");
assert.equal(writes.length + ttSends.length, 0, "no model call and no TikTok send for history");
// Off: nothing, even for a fresh message.
ttReset();
ttSettings({ enabled: false, enabledAt: at(-3600) });
ttChat(at(-120));
ttMessages = [ttIn("tm-1", at(-120))];
await aiTick(T0);
assert.equal(db.drafts.length + writes.length + ttSends.length, 0, "TikTok AI is off until a person turns it on");

// 20b. A message after the toggle, past 24 hours but inside TikTok's 48: drafted, sent once with its key, the chat updated.
ttReset();
ttSettings({ enabledAt: at(-40 * 3600) });
const tt1 = ttChat(at(-30 * 3600));
ttMessages = [ttIn("tm-1", at(-30 * 3600))];
await aiTick(T0);
assert.equal(db.drafts.length, 1);
assert.equal(db.drafts[0]!.status, "queued", "autopilot queues a TikTok reply");
assert.equal(db.drafts[0]!.forExternalId, "tm-1");
assert.match(writes[0]!.system, /You answer TikTok direct messages/);
await aiTick(at(5));
assert.equal(ttSends.length, 1, "one TikTok send");
assert.equal(ttSends[0]!.conversationId, "conv-1");
assert.deepEqual(ttSends[0]!.input, { accountId: "z-tt", message: "Hi! We are open 7 AM to 8 PM." });
assert.equal(ttSends[0]!.key, `tf-ai-${db.drafts[0]!.id}-0`, "an Idempotency-Key per draft and bubble");
assert.equal(db.drafts[0]!.status, "sent");
assert.equal(db.drafts[0]!.sentHow, "auto");
assert.equal(tt1.lastDirection, "out");
// Never twice: more ticks, and a second pass over the same draft, send nothing more.
ttMessages = [ttIn("tm-1", at(-30 * 3600)), ttOut("tt-out-1", at(5))];
await aiTick(at(60));
await sendDueDrafts(at(120));
assert.equal(ttSends.length, 1, "no double send");
assert.equal(db.drafts.length, 1, "no second draft for the same message");

// 20c. A draft left mid-send ("sending", a crash) is never picked up again; a re-run of a queued one replays its keys.
ttReset();
ttSettings({ enabledAt: at(-3600) });
const tt2 = ttChat(at(-600));
ttMessages = [ttIn("tm-2", at(-600))];
db.drafts.push({ id: "dcrash", dmAccountId: "tt", threadId: tt2.id, forExternalId: "tm-2", status: "sending", origin: "auto", bubbles: ["Hi"], sendAt: at(-5), createdAt: at(-10), updatedAt: at(-10), costCents: 0 });
await sendDueDrafts(T0);
assert.equal(ttSends.length, 0, "a draft caught mid-send is not sent again");

// 20d. 10 replies used since their last message: no draft at all, and a queued one is not sent.
ttReset();
ttSettings({ enabledAt: at(-3600) });
ttChat(at(-600));
ttMessages = [ttIn("tm-3", at(-600)), ...Array.from({ length: 10 }, (_, i) => ttOut(`o${i}`, at(-500 + i)))];
await aiTick(T0);
assert.equal(db.drafts.length + writes.length, 0, "at 10 of 10 the AI does not write");
ttReset();
ttSettings({ enabledAt: at(-3600) });
const tt4 = ttChat(at(-600));
ttMessages = [ttIn("tm-4", at(-600))];
answer = { action: "reply", bubbles: ["First part.", "Second part."], stage: "engaged", note: "", reason: "fleet" };
await aiTick(T0);
assert.equal(db.drafts[0]!.status, "queued");
// Nine replies went out from the TikTok app meanwhile (read fresh from Zernio): someone answered, nothing is sent.
ttMessages = [ttIn("tm-4", at(-600)), ...Array.from({ length: 9 }, (_, i) => ttOut(`p${i}`, at(-500 + i)))];
await aiTick(at(5));
assert.equal(ttSends.length, 0, "never sends past TikTok's 10, nor over a reply made in the app");
assert.equal(db.drafts[0]!.status, "skipped");
assert.match(db.drafts[0]!.reason, /Someone already replied/);
assert.equal(tt4.lastDirection, "in");

// 20e. The 48 hour window closing before the send: skipped, nothing sent.
ttReset();
ttSettings({ enabledAt: at(-50 * 3600) });
ttChat(at(-47.9 * 3600));
ttMessages = [ttIn("tm-5", at(-47.9 * 3600))];
await aiTick(T0);
assert.equal(db.drafts[0]!.status, "queued");
await aiTick(at(3600));
assert.equal(ttSends.length, 0, "no send once the 48 hour window closed");
assert.equal(db.drafts[0]!.status, "skipped");
assert.match(db.drafts[0]!.reason, /48 hour TikTok reply window/);

// 20f. They wrote again while it waited: stale, discarded; the next tick writes for the new message.
ttReset();
ttSettings({ enabledAt: at(-3600) });
ttChat(at(-600));
ttMessages = [ttIn("tm-6", at(-600))];
await aiTick(T0);
ttMessages = [ttIn("tm-6", at(-600)), ttIn("tm-7", at(2), "Also what about Sunday?")];
await sendDueDrafts(at(5));
assert.equal(ttSends.length, 0);
assert.equal(db.drafts[0]!.status, "discarded");

// 20g. Zernio refuses (PLATFORM_LIMITATION): failed, a plain English reason, never Zernio's raw words.
ttReset();
ttSettings({ enabledAt: at(-3600) });
ttChat(at(-600));
ttMessages = [ttIn("tm-8", at(-600))];
await aiTick(T0);
ttFail = new ZernioError(400, "RAW platform text: developer app scope missing", "PLATFORM_LIMITATION");
await aiTick(at(5));
assert.equal(db.drafts[0]!.status, "failed");
assert.match(db.drafts[0]!.reason, /TikTok Business Account/);
assert.doesNotMatch(db.drafts[0]!.reason, /RAW platform text/);

// 20h. Drafts mode on TikTok: written, never sent; a person's request is answered inside the window only.
ttReset();
ttSettings({ enabledAt: at(-3600), mode: "drafts" });
const tt9 = ttChat(at(-600));
ttMessages = [ttIn("tm-9", at(-600))];
await aiTick(T0);
await aiTick(at(3600));
assert.equal(db.drafts[0]!.status, "draft");
assert.equal(ttSends.length, 0, "drafts mode never sends on TikTok");
ttMessages = [ttIn("tm-10", at(-49 * 3600))];
const late = await draftThread(tt9.id, "request", T0, "u1");
assert.equal(late!.status, "failed");
assert.match(late!.reason!, /48 hour TikTok reply window closed/);

console.log("aiReplies.check: ok");
