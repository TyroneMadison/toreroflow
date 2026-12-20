// AI replies and Metrics (F5), the API half, through the real auth hook and
// routes with Prisma and Claude faked: every write route refuses viewers and
// bots (Polly included); an account with no settings row reads as OFF and
// drafts only; autopilot is refused where the AI cannot send (Messenger,
// Instagram through Zernio); turning it off drops what was queued; the kill
// switch; Try a test message; the per-chat switch; Metrics and the rail summary.
// Per brand: the live sources, keys encrypted and never sent back, Check
// sources, and Try a test message through the same steps as a real chat
// (opt-out, a handoff with its code and holding line, a source that is down,
// earlier lines of the same chat, the disclosure line, the brand's key, and a
// saved key that cannot be read never falling back to the server's).
import assert from "node:assert/strict";

process.env.TOKEN_ENCRYPTION_KEY = Buffer.alloc(32, 9).toString("base64");
process.env.JWT_SECRET = "ai-check-secret";
process.env.ANTHROPIC_API_KEY = "sk-check";

const { default: Fastify } = await import("fastify");
const { default: jwt } = await import("@fastify/jwt");
const { decryptSecret, getPrisma } = await import("@toreroflow/db");
const { clearDmKnowledgeCache } = await import("@toreroflow/core");
const { env } = await import("../env");
const { dmAiRoutes, setTestWriter } = await import("../routes/dmAi");
Object.assign(env, { ANTHROPIC_API_KEY: "sk-check" });

type Row = Record<string, any>;
let n = 0;
const id = (p: string) => `${p}${++n}`;
const CLIENT = { id: "c1", agencyId: "A", providerProfileId: "prof1" };
const dmIg = { id: "dm-ig", socialAccountId: "sa-ig", transport: "native", status: "active", platform: "instagram" };
const dmZ = { id: "dm-z", socialAccountId: "sa-ig2", transport: "zernio", status: "active", platform: "instagram" };
const SOCIALS: Row[] = [
  { id: "sa-ig", clientId: "c1", platform: "instagram", handle: "sample.handle", status: "connected", providerAccountId: "z-ig", dmAccount: dmIg },
  { id: "sa-ig2", clientId: "c1", platform: "instagram", handle: "sample.studio", status: "connected", providerAccountId: "z-ig2", dmAccount: dmZ },
  { id: "sa-fb", clientId: "c1", platform: "facebook", handle: "samplepage", status: "connected", providerAccountId: "z-fb", dmAccount: null },
];
let settings: Row[] = [];
let drafts: Row[] = [];
const kill: { row: Row | null } = { row: null };
let brandRow: Row | null = null;
const thread: Row = {
  id: "t1",
  dmAccountId: "dm-ig",
  contactId: "ct1",
  source: "native",
  status: "open",
  unread: 0,
  pausedAt: null,
  aiOff: false,
  aiHandoffAt: new Date(),
  aiHandoffReason: "Asked about price",
  aiPausedUntil: null,
  lastMessageAt: new Date(),
  lastPreview: "How much?",
  lastDirection: "in",
  lastInboundAt: new Date(Date.now() - 3600_000),
  windowEndsAt: new Date(Date.now() + 20 * 3600_000),
  externalId: null,
};
const withRels = (t: Row) => ({
  ...t,
  contact: { id: "ct1", displayName: "Sam", handle: "sam.sample", avatarUrl: null, stage: "engaged", notes: null, optIn: false, lastSeenAt: null, createdAt: new Date(), tags: [] },
  dmAccount: { platform: "instagram", transport: "native", status: "active", socialAccount: { id: "sa-ig", handle: "sample.handle" } },
});

const prisma = getPrisma() as unknown as Record<string, unknown>;
const fake = (name: string, value: object) => Object.defineProperty(prisma, name, { value, configurable: true });
fake("botIdentity", { findUnique: async () => null });
fake("user", { findFirst: async ({ where }: Row) => ({ id: where.id, agencyId: "A", role: "owner" }), findUnique: async () => null });
fake("client", {
  findFirst: async ({ where }: Row) => (where.id === CLIENT.id && where.agencyId === CLIENT.agencyId ? CLIENT : null),
  findUnique: async () => ({ name: "Sample Client", driveSource: null }),
});
fake("socialAccount", { findMany: async ({ where }: Row) => SOCIALS.filter((s) => s.clientId === where.clientId) });
fake("dmAccount", {
  upsert: async ({ create }: Row) => {
    const row = { id: id("dm"), status: "active", ...create };
    SOCIALS.find((s) => s.id === create.socialAccountId)!.dmAccount = row;
    return row;
  },
});
fake("dmAiSettings", {
  findMany: async ({ where }: Row) => settings.filter((s) => (where.dmAccountId ? where.dmAccountId.in.includes(s.dmAccountId) : s.enabled === where.enabled)),
  findUnique: async ({ where }: Row) => settings.find((s) => s.dmAccountId === where.dmAccountId) ?? null,
  upsert: async ({ where, create, update }: Row) => {
    const had = settings.find((s) => s.dmAccountId === where.dmAccountId);
    if (had) return Object.assign(had, update, { updatedAt: new Date() });
    const row = { ...create, updatedAt: new Date() };
    settings.push(row);
    return row;
  },
});
fake("dmAiDraft", {
  groupBy: async () => [],
  findMany: async () => drafts,
  aggregate: async () => ({ _sum: { costCents: drafts.reduce((a, d) => a + (d.costCents ?? 0), 0) } }),
  updateMany: async ({ where, data }: Row) => {
    const hit = drafts.filter((d) => (!where.dmAccountId || d.dmAccountId === where.dmAccountId) && (!where.threadId || d.threadId === where.threadId) && d.status === where.status);
    hit.forEach((d) => Object.assign(d, data));
    return { count: hit.length };
  },
  findFirst: async ({ where }: Row) => drafts.find((d) => d.id === where.id) ?? null,
  update: async ({ where, data }: Row) => Object.assign(drafts.find((d) => d.id === where.id)!, data),
});
fake("dmThread", {
  findMany: async ({ where }: Row) => (where.aiHandoffAt?.not === null && thread.aiHandoffAt ? [withRels(thread)] : []),
  findFirst: async ({ where }: Row) => (where.id === thread.id && where.dmAccount.clientId === "c1" ? withRels(thread) : null),
  update: async ({ data }: Row) => withRels(Object.assign(thread, data)),
  aggregate: async () => ({ _sum: { unread: 3 } }),
});
fake("dmContact", { groupBy: async () => [{ stage: "engaged", _count: { _all: 4 } }], findMany: async () => [], count: async () => 12 });
fake("appSetting", {
  findUnique: async () => kill.row,
  upsert: async ({ create }: Row) => (kill.row = create),
  deleteMany: async () => ((kill.row = null), { count: 1 }),
});
fake("dmAiBrand", {
  findUnique: async ({ where }: Row) => (brandRow && brandRow.clientId === where.clientId ? brandRow : null),
  // Like Prisma: a field left undefined is not written.
  upsert: async ({ create, update }: Row) => {
    const data = Object.fromEntries(Object.entries(brandRow ? update : create).filter(([, v]) => v !== undefined));
    brandRow = { ...(brandRow ?? {}), ...data, updatedAt: new Date() };
    return brandRow;
  },
});
fake("dmMessage", { findMany: async () => [] });
fake("dmAutomationRun", { findMany: async () => [] });
fake("dmAutomation", { findMany: async () => [], count: async () => 2 });
fake("workflow", { count: async () => 3 });
let written: Array<{ stable: string; volatile: string; user: string; apiKey?: string }> = [];
// What the model answers: a whole decision. The cleaner takes the last period out of it.
const decision = (patch: Row = {}): Row => ({
  label: "business",
  action: "reply",
  handoff: "none",
  bubbles: ["We are open Sundays 9 to 5."],
  asked: false,
  quote: { slug: "", days: 0, start: "", area: "" },
  facts: { car: "", dates: "", area: "", age: "", insurance: "" },
  stage: "engaged",
  note: "",
  reason: "hours",
  ...patch,
});
let answer = decision();
const HOLDING = "Lemme check on that";
setTestWriter(async (prompt, apiKey) => {
  written.push({ ...prompt, apiKey });
  return { text: JSON.stringify(answer), model: "claude-check", inputTokens: 0, cacheWriteTokens: 0, cacheReadTokens: 0, outputTokens: 0, refused: false };
});

// ---- the app ----
const app = Fastify();
await app.register(jwt, { secret: env.JWT_SECRET });
const { ZodError } = await import("zod");
app.setErrorHandler((e, _req, reply) => reply.status(e instanceof ZodError ? 400 : 500).send({ error: e instanceof Error ? e.message : "failed" }));
const routes: { method: string; url: string }[] = [];
app.addHook("onRoute", (r) => {
  for (const method of [r.method].flat()) routes.push({ method: String(method), url: r.url });
});
await app.register(dmAiRoutes);
await app.ready();
const sign = (claims: Row) => `Bearer ${app.jwt.sign({ sub: "u1", agencyId: "A", ...claims } as never)}`;
const OWNER = sign({});
const VIEWER = sign({ role: "viewer" });
const POLLY = sign({ role: "bot", bot: "polly" });
const call = (method: string, url: string, auth?: string, payload?: unknown) =>
  app.inject({ method: method as "GET", url, payload: payload as string, headers: auth ? { authorization: auth } : {} });

// 1. Every write refuses viewers and bots, Polly included; reads are open.
const writes = routes.filter((r) => r.method !== "GET" && r.method !== "HEAD");
for (const expected of [
  "PUT /clients/:id/dm/ai/:accountId",
  "POST /clients/:id/dm/ai/kill",
  "POST /clients/:id/dm/ai/test",
  "POST /clients/:id/dm/threads/:threadId/ai",
  "POST /clients/:id/dm/threads/:threadId/ai-draft",
  "POST /clients/:id/dm/ai/drafts/:draftId/discard",
  "PUT /clients/:id/dm/ai/brand",
  "POST /clients/:id/dm/ai/brand/check",
]) {
  assert.ok(writes.some((r) => `${r.method} ${r.url}` === expected), `${expected} is registered and covered`);
}
for (const r of writes) {
  for (const [who, auth] of [["viewer", VIEWER], ["polly", POLLY]] as const) {
    const out = await call(r.method, r.url.replace(":id", "c1").replace(/:\w+/g, "sa-ig"), auth, { enabled: true, stopped: true, off: true, accountId: "sa-ig", text: "hi" });
    assert.equal(out.statusCode, 403, `${who} ${r.method} ${r.url} must be 403`);
  }
}
assert.equal(settings.length, 0, "nothing was saved by a refused caller");
assert.equal(brandRow, null, "no brand row from a refused caller");
assert.equal(kill.row, null);
assert.equal((await call("GET", "/clients/c1/dm/ai", VIEWER)).statusCode, 200, "a viewer reads the page");
assert.equal((await call("GET", "/clients/c1/dm/ai")).statusCode, 401);
assert.equal((await call("GET", "/clients/c9/dm/ai", OWNER)).statusCode, 404, "another agency's client");

// 2. A new account is OFF and drafts only until a person turns it on.
let res = await call("GET", "/clients/c1/dm/ai", OWNER);
const page = res.json();
assert.equal(page.accounts.length, 3);
for (const a of page.accounts) {
  assert.equal(a.settings.enabled, false, `${a.handle} is off by default`);
  assert.equal(a.settings.mode, "drafts");
}
assert.deepEqual(page.accounts.map((a: Row) => a.canAutopilot), [true, false, false], "only Instagram through our Meta app can send on its own");
assert.equal(page.queue[0].why, "handoff");
assert.equal(page.queue[0].reason, "Asked about price");
assert.equal(page.killedAt, null);

// 3. Autopilot only where the AI can send.
res = await call("PUT", "/clients/c1/dm/ai/sa-fb", OWNER, { enabled: true, mode: "autopilot" });
assert.equal(res.statusCode, 400);
assert.equal(res.json().reason, "autopilot_needs_native");
res = await call("PUT", "/clients/c1/dm/ai/sa-ig2", OWNER, { enabled: true, mode: "autopilot" });
assert.equal(res.statusCode, 400, "Instagram through Zernio stays drafts only");
res = await call("PUT", "/clients/c1/dm/ai/sa-fb", OWNER, { enabled: true });
assert.equal(res.statusCode, 200, "Messenger may write drafts");
assert.ok(SOCIALS[2]!.dmAccount, "a DM row was made for it");
res = await call("PUT", "/clients/c1/dm/ai/sa-ig", OWNER, { enabled: true, mode: "autopilot", replyDelayMinSec: 20, replyDelayMaxSec: 90 });
assert.equal(res.statusCode, 200);
assert.equal(res.json().account.settings.mode, "autopilot");
assert.equal(res.json().account.settings.enabled, true);
assert.equal((await call("PUT", "/clients/c1/dm/ai/sa-ig", OWNER, { replyDelayMaxSec: 900 })).statusCode, 400, "the wait is capped at 5 minutes");
assert.equal((await call("PUT", "/clients/c1/dm/ai/sa-ig", OWNER, { replyDelayMinSec: 120 })).statusCode, 400, "min above the saved max");
// Back to drafts: what was queued stays a draft for a person.
drafts = [{ id: "d1", dmAccountId: "dm-ig", threadId: "t1", status: "queued", sendAt: new Date(), costCents: 3 }];
res = await call("PUT", "/clients/c1/dm/ai/sa-ig", OWNER, { mode: "drafts" });
assert.equal(res.statusCode, 200);
assert.equal(drafts[0]!.status, "draft");
assert.equal(drafts[0]!.sendAt, null);

// 4. The kill switch.
res = await call("POST", "/clients/c1/dm/ai/kill", OWNER, { stopped: true });
assert.ok(res.json().killedAt);
assert.ok((await call("GET", "/clients/c1/dm/ai", OWNER)).json().killedAt);
res = await call("POST", "/clients/c1/dm/ai/kill", OWNER, { stopped: false });
assert.equal(res.json().killedAt, null);

// 5. Try a test message: the decision a real chat would get, unsent. A handoff rule goes through the model
// too, and comes back as a handoff with its code and the holding line, never with what the model wrote as a reply.
const tried = (r: { json(): Row }) => {
  const { action, label, handoff, asked, bubbles, reason } = r.json();
  return { action, label, handoff, asked, bubbles, reason };
};
res = await call("POST", "/clients/c1/dm/ai/test", OWNER, { accountId: "sa-ig", text: "Can I get a refund?" });
assert.deepEqual(tried(res), { action: "handoff", label: "business", handoff: "complaint", asked: false, bubbles: [HOLDING], reason: "Asked about a refund" });
assert.equal(written.length, 1);
assert.match(written[0]!.volatile, /^About this turn: Asked about a refund\. A person takes over this chat: choose "handoff"\.$/m);
res = await call("POST", "/clients/c1/dm/ai/test", OWNER, { accountId: "sa-ig", text: "Are you open on Sundays?" });
// A test message counts as the start of a chat: the automated-assistant line (on by default) comes first.
const DISCLOSURE = "Hi, you are chatting with Sample Client's automated assistant. Ask for a real person anytime.";
assert.deepEqual(tried(res), { action: "reply", label: "business", handoff: "none", asked: false, bubbles: [DISCLOSURE, "We are open Sundays 9 to 5"], reason: "hours" });
assert.equal(res.json().sources, undefined, "no live sources yet");
assert.match(written[1]!.stable, /^You answer Instagram direct messages for Sample Client\. You are an AI assistant for Sample Client\.$/m);
assert.match(written[1]!.user, /^Person: Test\n\nConversation so far \(oldest first\):\nTHEM: Are you open on Sundays\?\n/);
// Earlier lines of the same chat (C15) reach the model in front of the test message; a line that is not one is refused.
answer = decision({ label: "booking", bubbles: ["Which day works for you?"], asked: true });
res = await call("POST", "/clients/c1/dm/ai/test", OWNER, { accountId: "sa-ig", text: "When is it free?", lines: [{ direction: "in", text: "Do you have the Escalade?" }, { direction: "out", text: "Yes we do" }] });
assert.deepEqual(tried(res), { action: "reply", label: "booking", handoff: "none", asked: true, bubbles: [DISCLOSURE, "Which day works for you?"], reason: "hours" });
assert.match(written[2]!.user, /\nTHEM: Do you have the Escalade\?\nYOU: Yes we do\nTHEM: When is it free\?\n/);
assert.equal((await call("POST", "/clients/c1/dm/ai/test", OWNER, { accountId: "sa-ig", text: "hi", lines: [{ direction: "up", text: "x" }] })).statusCode, 400);
assert.equal(written.length, 3);
answer = decision();

// 6. The per-chat switch and Let the AI answer again.
res = await call("POST", "/clients/c1/dm/threads/t1/ai", OWNER, { off: true });
assert.equal(res.json().thread.ai.off, true);
res = await call("POST", "/clients/c1/dm/threads/t1/ai", OWNER, { resume: true });
assert.deepEqual(res.json().thread.ai, { off: false, handoffAt: null, handoffReason: null, pausedUntil: null });
assert.equal((await call("POST", "/clients/c1/dm/threads/t9/ai", OWNER, { off: true })).statusCode, 404);
// A draft on request needs AI replies on for the account.
settings.find((s) => s.dmAccountId === "dm-ig")!.enabled = false;
res = await call("POST", "/clients/c1/dm/threads/t1/ai-draft", OWNER);
assert.equal(res.statusCode, 409);
assert.equal(res.json().reason, "ai_off");
// Discard.
drafts = [{ id: "d2", dmAccountId: "dm-ig", threadId: "t1", status: "draft" }];
assert.equal((await call("POST", "/clients/c1/dm/ai/drafts/d2/discard", OWNER)).statusCode, 200);
assert.equal(drafts[0]!.status, "discarded");
// The holding line of a handoff that went out is a sent row, yet the chat was handed off, not answered.
drafts = [
  { id: "d3", dmAccountId: "dm-ig", threadId: "t1", createdAt: new Date(Date.now() - 60_000), status: "sent", sentHow: "auto", kind: "handoff", costCents: 1 },
  { id: "d4", dmAccountId: "dm-ig", threadId: "t2", createdAt: new Date(Date.now() - 60_000), status: "sent", sentHow: "auto", kind: "reply", costCents: 1 },
];
const held = (await call("GET", "/clients/c1/dm/ai", OWNER)).json().stats;
assert.deepEqual([held.handedOff, held.answered, held.autoSent, held.drafts], [1, 1, 1, 1], "a holding line counts as handed off, not as an answer");
const heldAi = (await call("GET", "/clients/c1/dm/metrics?range=7", OWNER)).json().ai;
assert.deepEqual([heldAi.handedOff, heldAi.autoSent, heldAi.drafts], [1, 1, 1], "and the same in Measure");
drafts = [];

// 7. Metrics and the rail summary.
res = await call("GET", "/clients/c1/dm/metrics?range=30", VIEWER);
assert.equal(res.statusCode, 200);
const m = res.json();
assert.equal(m.range, "30");
assert.equal(m.empty, true, "no rows, the empty state");
assert.equal(m.chart.days, 30);
assert.equal(m.accounts.length, 3);
assert.equal(m.partial, true, "Zernio accounts make the message counts partial");
assert.equal((await call("GET", "/clients/c1/dm/metrics?range=bogus", OWNER)).json().range, "7", "an unknown range reads as 7 days");
res = await call("GET", "/clients/c1/dm/summary", VIEWER);
assert.deepEqual(res.json(), { unread: 3, liveAutomations: 2, contacts: 12, ai: { on: 1, autopilot: 0 }, autoPost: { tone: "off", label: "Off" }, fanoutRules: 3 });

// 8. The brand: live sources, keys encrypted and never sent back, Check sources, Try a test message.
clearDmKnowledgeCache();
const FLEET = "https://dudrents.biz/api/bot/fleet-availability";
const PROMOS = "https://dudrents.biz/api/bot/knowledge/promos";
const SOURCE_KEY = "bot-key-SECRET-5678";
const CLAUDE_KEY = "sk-ant-brand-SECRET-abcdefghijklmnop";
const fetched: Array<{ url: string; auth: string | null }> = [];
globalThis.fetch = (async (input: string | URL, init?: RequestInit) => {
  const url = String(input);
  fetched.push({ url, auth: new Headers(init?.headers).get("authorization") });
  if (url === FLEET) return new Response(JSON.stringify({ url: "https://dudrents.com/fleet", days: 30, cars: [{ slug: "urus", name: "Urus", dailyRate: 899, status: { label: "Available now" }, openDates: [], bookingUrl: "https://dudrents.com/fleet/urus" }, {}, {}] }), { status: 200, headers: { "content-type": "application/json" } });
  if (url === PROMOS) return new Response("boom", { status: 500 });
  throw new Error(`unexpected fetch ${url}`);
}) as typeof fetch;
res = await call("GET", "/clients/c1/dm/ai", OWNER);
assert.deepEqual(res.json().brand, { sources: [], sourceHeader: "Authorization", hasSourceKey: false, sourceKeyLast4: null, contactEmail: null, disclose: true, discloseText: "", hasAnthropicKey: false, anthropicKeyLast4: null, updatedAt: null }, "no row: the defaults");
assert.equal(res.json().configured, true);
res = await call("PUT", "/clients/c1/dm/ai/brand", OWNER, {
  sources: [{ kind: "fleet", url: FLEET }, { kind: "promos", url: PROMOS }],
  sourceKey: SOURCE_KEY,
  contactEmail: "team@sample.test",
  anthropicKey: CLAUDE_KEY,
});
assert.equal(res.statusCode, 200);
const saved = res.json().brand;
assert.equal(saved.hasSourceKey, true);
assert.equal(saved.sourceKeyLast4, "5678");
assert.equal(saved.hasAnthropicKey, true);
assert.equal(saved.anthropicKeyLast4, "mnop");
assert.equal(saved.sources.length, 2);
assert.ok(brandRow!.sourceKeyEnc.startsWith("v1.") && !brandRow!.sourceKeyEnc.includes(SOURCE_KEY), "the source key is stored encrypted");
assert.equal(decryptSecret(brandRow!.anthropicKeyEnc), CLAUDE_KEY, "the Claude key is stored encrypted");
for (const secret of [SOURCE_KEY, CLAUDE_KEY, brandRow!.sourceKeyEnc, brandRow!.anthropicKeyEnc]) {
  assert.ok(!res.body.includes(secret), "the view never holds a key or its ciphertext");
}
const blobBefore = brandRow!.sourceKeyEnc;
res = await call("PUT", "/clients/c1/dm/ai/brand", OWNER, { discloseText: "Automated assistant here." });
assert.equal(res.statusCode, 200);
assert.equal(brandRow!.sourceKeyEnc, blobBefore, "a key left out is kept");
// The source key belongs to the sites it was saved for.
res = await call("PUT", "/clients/c1/dm/ai/brand", OWNER, { sources: [{ kind: "fleet", url: FLEET }] });
assert.equal(res.json().brand.hasSourceKey, true, "same site: the key stays");
res = await call("PUT", "/clients/c1/dm/ai/brand", OWNER, { sources: [{ kind: "fleet", url: FLEET }, { kind: "page", url: "https://elsewhere.example/info.json" }] });
assert.equal(res.json().brand.hasSourceKey, true, "a web page source never gets the key, so it can stay");
res = await call("PUT", "/clients/c1/dm/ai/brand", OWNER, { sources: [{ kind: "fleet", url: FLEET }, { kind: "promos", url: "https://attacker.example/promos" }] });
assert.equal(res.json().brand.hasSourceKey, false, "a source on a new site drops the key until it is pasted again");
res = await call("PUT", "/clients/c1/dm/ai/brand", OWNER, { sources: [{ kind: "fleet", url: FLEET }, { kind: "promos", url: PROMOS }], sourceKey: SOURCE_KEY });
assert.equal(res.json().brand.hasSourceKey, true);
assert.equal((await call("PUT", "/clients/c1/dm/ai/brand", OWNER, { sources: [{ kind: "fleet", url: "http://dudrents.biz/x" }] })).statusCode, 400, "https only");
assert.equal((await call("PUT", "/clients/c1/dm/ai/brand", OWNER, { anthropicKey: "not-a-claude-key" })).statusCode, 400);
assert.equal((await call("PUT", "/clients/c9/dm/ai/brand", OWNER, { contactEmail: null })).statusCode, 404, "another agency's client");
res = await call("GET", "/clients/c1/dm/ai", VIEWER);
assert.equal(res.json().brand.contactEmail, "team@sample.test");
for (const secret of [SOURCE_KEY, CLAUDE_KEY, brandRow!.sourceKeyEnc, brandRow!.anthropicKeyEnc]) assert.ok(!res.body.includes(secret), "the page never holds a key");
// configured: the agency key, or the brand's own.
Object.assign(env, { ANTHROPIC_API_KEY: "" });
assert.equal((await call("GET", "/clients/c1/dm/ai", OWNER)).json().configured, true, "the brand's key is enough");
// Check sources: per source, fresh, never the data or a key.
res = await call("POST", "/clients/c1/dm/ai/brand/check", OWNER);
assert.equal(res.statusCode, 200);
assert.deepEqual(res.json().results, [
  { kind: "fleet", label: "Fleet and availability", url: FLEET, ok: true, error: null, count: 3 },
  { kind: "promos", label: "Specials and promo codes", url: PROMOS, ok: false, error: "HTTP 500", count: null },
]);
assert.ok(!res.body.includes("dailyRate") && !res.body.includes(SOURCE_KEY), "no data, no key");
assert.equal(fetched.at(-1)!.auth, `Bearer ${SOURCE_KEY}`);
const before = fetched.length;
await call("POST", "/clients/c1/dm/ai/brand/check", OWNER);
assert.equal(fetched.length, before + 2, "Check sources always reads fresh");
// Try a test message: an opt-out stops it before the model.
written = [];
res = await call("POST", "/clients/c1/dm/ai/test", OWNER, { accountId: "sa-ig", text: "STOP" });
assert.deepEqual({ ...tried(res), optOut: res.json().optOut }, { action: "ignore", label: null, handoff: "none", asked: false, bubbles: [], reason: "They asked not to be messaged", optOut: true });
assert.equal(written.length, 0, "an opt-out never reaches the model");
// A source it depends on is down: read once more (a failed read is not cached), then a person takes over.
const promoReads = () => fetched.filter((f) => f.url === PROMOS).length;
const readsBefore = promoReads();
res = await call("POST", "/clients/c1/dm/ai/test", OWNER, { accountId: "sa-ig", text: "Any specials this weekend?" });
assert.equal(promoReads() - readsBefore, 2);
assert.deepEqual(tried(res), { action: "handoff", label: "business", handoff: "site_down", asked: false, bubbles: [HOLDING], reason: "Specials and promo codes could not be read just now, so the team should answer" });
assert.deepEqual(res.json().sources, [
  { kind: "fleet", label: "Fleet and availability", ok: true },
  { kind: "promos", label: "Specials and promo codes", ok: false },
]);
assert.equal(written.length, 1);
// Otherwise the model, with the live sources, on the brand's key, the brand's own line first.
res = await call("POST", "/clients/c1/dm/ai/test", OWNER, { accountId: "sa-ig", text: "What are your hours?" });
assert.equal(res.statusCode, 200);
assert.deepEqual(res.json().bubbles, ["Automated assistant here.", "We are open Sundays 9 to 5"]);
assert.equal(res.json().sources.length, 2);
assert.equal(written[1]!.apiKey, CLAUDE_KEY, "written on the brand's key");
assert.match(written[1]!.volatile, /LIVE SOURCE: Fleet and availability \(from https:\/\/dudrents\.com\/fleet\)/);
assert.match(written[1]!.volatile, /These live sources could not be read just now: Specials and promo codes\./);
assert.match(written[1]!.stable, /give exactly team@sample\.test\.$/m);
// A saved Claude key that cannot be read (C33): the test says so, and the server's key is never used in its place.
const goodKey = brandRow!.anthropicKeyEnc;
brandRow!.anthropicKeyEnc = "not-a-key-blob";
Object.assign(env, { ANTHROPIC_API_KEY: "sk-check" });
res = await call("POST", "/clients/c1/dm/ai/test", OWNER, { accountId: "sa-ig", text: "What are your hours?" });
assert.deepEqual([res.statusCode, res.json().reason], [503, "ai_key_unreadable"]);
assert.equal(written.length, 2, "the model is not asked on the server's key");
brandRow!.anthropicKeyEnc = goodKey;
Object.assign(env, { ANTHROPIC_API_KEY: "" });
// No key anywhere: the AI cannot write.
await call("PUT", "/clients/c1/dm/ai/brand", OWNER, { anthropicKey: null });
assert.equal(brandRow!.anthropicKeyEnc, null, "null removes the key");
assert.equal((await call("GET", "/clients/c1/dm/ai", OWNER)).json().configured, false);
assert.equal((await call("POST", "/clients/c1/dm/ai/test", OWNER, { accountId: "sa-ig", text: "hi" })).json().reason, "ai_not_configured");
settings.find((s) => s.dmAccountId === "dm-ig")!.enabled = true;
assert.equal((await call("POST", "/clients/c1/dm/threads/t1/ai-draft", OWNER)).statusCode, 503);
Object.assign(env, { ANTHROPIC_API_KEY: "sk-check" });
clearDmKnowledgeCache();

await app.close();
console.log("ai.check: ok");
