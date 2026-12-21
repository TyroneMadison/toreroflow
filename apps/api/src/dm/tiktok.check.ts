// TikTok DMs in the Inbox and AI replies (TT1), through the real auth hook and
// routes with Prisma and Zernio faked (no request leaves this process): the
// TikTok account in the DM status per brand (reply only, Zernio), the channel
// filter and the Zernio sync, the 48 hour window and replies left from the
// thread's newest messages, and every send rule checked before Zernio is
// asked: viewers 403, text or one JPG/PNG never both, 6,000 characters, 3 MB,
// the window, 10 replies, Zernio's refusals in plain English. AI replies list
// TikTok OFF by default and stamp when they are turned on: the Deploy gate
// of the AI Responder is Instagram's, so TikTok keeps the switch the released
// app gives it. Instagram and Messenger through Zernio answer exactly as before.
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

process.env.PUBLISH_PROVIDER = "zernio";
process.env.PUBLISH_PROVIDER_API_KEY = "sk_check";
process.env.TOKEN_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("base64");
process.env.JWT_SECRET = "tiktok-check-secret";
const STORAGE = mkdtempSync(path.join(tmpdir(), "tt1-check-"));
process.env.STORAGE_DIR = STORAGE;

const { default: Fastify } = await import("fastify");
const { default: jwt } = await import("@fastify/jwt");
const { getPrisma, setDmNotify } = await import("@toreroflow/db");
setDmNotify(async () => undefined);
const { env } = await import("../env");
Object.assign(env, { STORAGE_DIR: STORAGE, META_IG_APP_ID: "", META_IG_APP_SECRET: "", META_VERIFY_TOKEN: "", META_APP_SECRET: "" });
const { ZernioError } = await import("@toreroflow/publishers");
const { resetZernioSync, setZernio } = await import("./service");
const { dmRoutes } = await import("../routes/dm");
const { dmAiRoutes } = await import("../routes/dmAi");
const { fileLink } = await import("../files/link");

type Row = Record<string, any>;
let n = 0;
const T = () => new Date();
const hoursAgo = (h: number) => new Date(Date.now() - h * 3600_000).toISOString();

// ---------------------------------------------------------------------------
// Prisma, in memory
// ---------------------------------------------------------------------------

const CLIENTS: Row[] = [
  { id: "c1", agencyId: "A", providerProfileId: "prof-dud", name: "Sample Rentals" },
  { id: "c2", agencyId: "A", providerProfileId: "prof-other", name: "Other Brand" },
];
const SOCIALS: Row[] = [
  { id: "sa-ig", clientId: "c1", platform: "instagram", handle: "sample.ig", status: "connected", providerAccountId: "z-ig", createdAt: 1 },
  { id: "sa-fb", clientId: "c1", platform: "facebook", handle: "samplepage", status: "connected", providerAccountId: "z-fb", createdAt: 2 },
  { id: "sa-tt", clientId: "c1", platform: "tiktok", handle: "sample.tiktok", status: "connected", providerAccountId: "z-tt", createdAt: 3 },
  { id: "sa-tt2", clientId: "c2", platform: "tiktok", handle: "other.tiktok", status: "connected", providerAccountId: "z-tt2", createdAt: 4 },
  { id: "sa-yt", clientId: "c1", platform: "youtube", handle: "sample.yt", status: "connected", providerAccountId: "z-yt", createdAt: 5 },
];
const db = { accounts: [] as Row[], contacts: [] as Row[], threads: [] as Row[], settings: [] as Row[], settingsWrites: [] as Row[] };
const social = (id: string) => SOCIALS.find((s) => s.id === id)!;
const accountOf = (id: string) => db.accounts.find((a) => a.id === id)!;
const compose = (t: Row) => {
  const a = accountOf(t.dmAccountId);
  const s = social(a.socialAccountId);
  return {
    ...t,
    contact: { ...db.contacts.find((c) => c.id === t.contactId), tags: [] },
    dmAccount: { ...a, socialAccount: { id: s.id, handle: s.handle, providerAccountId: s.providerAccountId }, client: { providerProfileId: CLIENTS.find((c) => c.id === a.clientId)!.providerProfileId } },
  };
};
const prisma = getPrisma() as unknown as Record<string, unknown>;
const fake = (name: string, value: object) => Object.defineProperty(prisma, name, { value, configurable: true });
const USERS: Row[] = [
  { id: "u1", agencyId: "A", role: "owner" },
  { id: "v1", agencyId: "A", role: "viewer" },
];
fake("botIdentity", { findUnique: async () => null });
fake("user", { findFirst: async ({ where }: Row) => USERS.find((u) => u.id === where.id) ?? null, findUnique: async ({ where }: Row) => USERS.find((u) => u.id === where.id) ?? null });
fake("client", {
  findFirst: async ({ where }: Row) => CLIENTS.find((c) => c.id === where.id && c.agencyId === where.agencyId) ?? null,
  findUnique: async ({ where }: Row) => CLIENTS.find((c) => c.id === where.id) ?? null,
});
fake("socialAccount", {
  findMany: async ({ where }: Row) =>
    SOCIALS.filter((s) => s.clientId === where.clientId && where.platform.in.includes(s.platform))
      .sort((a, b) => a.createdAt - b.createdAt)
      .map((s) => ({ ...s, dmAccount: db.accounts.find((a) => a.socialAccountId === s.id) ?? null })),
});
fake("dmWebhookEvent", { findFirst: async () => null });
fake("dmAccount", {
  upsert: async ({ where, create }: Row) => {
    const had = db.accounts.find((a) => a.socialAccountId === where.socialAccountId);
    if (had) return had;
    const row = { id: `dm-${where.socialAccountId}`, status: "active", error: null, tokenExpiresAt: null, lastSyncAt: null, ...create };
    db.accounts.push(row);
    return row;
  },
});
fake("dmContact", {
  upsert: async ({ where, create }: Row) => {
    const k = where.dmAccountId_externalId;
    const had = db.contacts.find((c) => c.dmAccountId === k.dmAccountId && c.externalId === k.externalId);
    if (had) return had;
    const row = { id: `ct${++n}`, handle: null, stage: "new", notes: null, optIn: false, lastSeenAt: null, createdAt: T(), ...create };
    db.contacts.push(row);
    return row;
  },
  update: async ({ where, data }: Row) => Object.assign(db.contacts.find((c) => c.id === where.id)!, data),
  updateMany: async () => ({ count: 0 }),
  findMany: async () => [],
  count: async () => 0,
  groupBy: async () => [],
});
const threadScope = (where: Row) => {
  const ids: string[] | undefined = where.dmAccount?.socialAccountId?.in;
  return db.threads.filter((t) => {
    const a = accountOf(t.dmAccountId);
    return a.clientId === where.dmAccount.clientId && (!ids || ids.includes(a.socialAccountId));
  });
};
fake("dmThread", {
  findMany: async ({ where }: Row) => {
    if (where.externalId?.in) {
      return db.threads.filter((t) => t.dmAccountId === where.dmAccountId && where.externalId.in.includes(t.externalId)).map((t) => ({ ...t, contact: db.contacts.find((c) => c.id === t.contactId) }));
    }
    if (where.dmAccount?.socialAccountId) return threadScope(where).map(compose);
    return [];
  },
  findFirst: async ({ where }: Row) => {
    const t = db.threads.find((x) => x.id === where.id);
    if (!t || accountOf(t.dmAccountId).clientId !== where.dmAccount.clientId) return null;
    return compose(t);
  },
  findUniqueOrThrow: async ({ where }: Row) => compose(db.threads.find((x) => x.id === where.id)!),
  upsert: async ({ where, create, update }: Row) => {
    const k = where.dmAccountId_contactId;
    const had = db.threads.find((t) => t.dmAccountId === k.dmAccountId && t.contactId === k.contactId);
    if (had) return Object.assign(had, update);
    const row = { id: `t${++n}`, status: "open", pausedAt: null, readAt: null, lastInboundAt: null, windowEndsAt: null, aiOff: false, aiHandoffAt: null, aiHandoffReason: null, aiPausedUntil: null, ...create };
    db.threads.push(row);
    return row;
  },
  update: async ({ where, data }: Row) => compose(Object.assign(db.threads.find((t) => t.id === where.id)!, data)),
  groupBy: async ({ where }: Row) => {
    const rows = threadScope(where);
    return rows.length ? [{ status: "open", _count: { _all: rows.length }, _sum: { unread: rows.reduce((a, t) => a + (t.unread ?? 0), 0) } }] : [];
  },
  count: async () => 0,
  aggregate: async () => ({ _sum: { unread: 0 } }),
});
fake("dmMessage", { findMany: async () => [], count: async () => 0, findFirst: async () => null });
fake("dmAiSettings", {
  findUnique: async ({ where }: Row) => db.settings.find((s) => s.dmAccountId === where.dmAccountId) ?? null,
  findMany: async ({ where }: Row) => db.settings.filter((s) => (where.dmAccountId?.in ?? []).includes(s.dmAccountId)),
  upsert: async ({ where, create, update }: Row) => {
    const had = db.settings.find((s) => s.dmAccountId === where.dmAccountId);
    db.settingsWrites.push(had ? update : create);
    if (had) return Object.assign(had, update, { updatedAt: T() });
    const row = { ...create, updatedAt: T() };
    db.settings.push(row);
    return row;
  },
});
fake("dmAiDraft", { findFirst: async () => null, findMany: async () => [], updateMany: async () => ({ count: 0 }), groupBy: async () => [], aggregate: async () => ({ _sum: { costCents: 0 } }) });
fake("appSetting", { findUnique: async () => null });
fake("dmAiBrand", { findUnique: async () => null });
fake("knowledgeFile", { groupBy: async () => [] });

// ---------------------------------------------------------------------------
// Zernio, faked: reads answer from these maps, sends are recorded, never made
// ---------------------------------------------------------------------------

let lists: Record<string, Row[]> = {};
let pages: Record<string, Row[]> = {};
const sends: Array<{ conversationId: string; input: Row }> = [];
let sendFails: Error | null = null;
setZernio({
  conversations: async (_p: string, { accountId }: Row) => lists[accountId] ?? [],
  threadPage: async (cid: string) => ({ messages: pages[cid] ?? [], before: null, total: (pages[cid] ?? []).length }),
  sendMessage: async (conversationId: string, input: Row) => {
    if (sendFails) throw sendFails;
    sends.push({ conversationId, input });
    return { messageId: `zout${sends.length}` };
  },
} as never);
const zin = (id: string, h: number) => ({ id, message: "Is the Urus free?", direction: "incoming", createdAt: hoursAgo(h), attachments: [], senderId: null, senderName: null });
const zout = (id: string, h: number) => ({ id, message: "Yes", direction: "outgoing", createdAt: hoursAgo(h), attachments: [], senderId: null, senderName: null });
const conv = (id: string, who: string, h: number) => ({ id, participantId: who, participantName: `Person ${who}`, participantPicture: null, lastMessage: "Is the Urus free?", updatedTime: hoursAgo(h), unreadCount: 1 });

// ---------------------------------------------------------------------------
// The app
// ---------------------------------------------------------------------------

const app = Fastify();
await app.register(jwt, { secret: env.JWT_SECRET });
const { ZodError } = await import("zod");
app.setErrorHandler((e, _req, reply) => reply.status(e instanceof ZodError ? 400 : 500).send({ error: e instanceof Error ? e.message : "failed" }));
const { default: multipart } = await import("@fastify/multipart");
await app.register(multipart);
await app.register(dmRoutes);
await app.register(dmAiRoutes);
await app.ready();
const OWNER = `Bearer ${app.jwt.sign({ sub: "u1", agencyId: "A" } as never)}`;
const VIEWER = `Bearer ${app.jwt.sign({ sub: "v1", agencyId: "A", role: "viewer" } as never)}`;
const call = (method: string, url: string, auth = OWNER, payload?: unknown) =>
  app.inject({ method: method as "GET", url, payload: payload as string, headers: { authorization: auth } });

// 1. Status: the TikTok account per brand, Zernio, reply only; YouTube is not a DM channel.
let res = await call("GET", "/dm/status?clientId=c1");
assert.equal(res.statusCode, 200);
const accounts = res.json().accounts as Row[];
assert.deepEqual(accounts.map((a) => a.platform), ["instagram", "facebook", "tiktok"]);
const ttStatus = accounts.find((a) => a.platform === "tiktok")!;
assert.equal(ttStatus.handle, "sample.tiktok");
assert.equal(ttStatus.transport, "zernio");
assert.equal(ttStatus.state, "zernio");
assert.equal(ttStatus.replyOnly, true, "TikTok is reply only");
assert.equal(ttStatus.canConnect, false, "TikTok never connects through the Meta app");
assert.equal(accounts.find((a) => a.platform === "instagram")!.replyOnly, false, "Instagram reads as before");
assert.equal(accounts.find((a) => a.platform === "facebook")!.replyOnly, true, "Messenger reads as before");
assert.ok(!accounts.some((a) => a.handle === "other.tiktok"), "another brand's TikTok never shows");

// 2. The TikTok channel: synced through Zernio, the window on the row, only this brand's.
lists = { "z-tt": [conv("tc1", "p1", 2)], "z-tt2": [conv("other1", "x1", 1)] };
pages = { tc1: [zin("tm1", 2), zout("to1", 1.5), zout("to2", 1.2), zout("to3", 1)] };
res = await call("GET", "/clients/c1/dm/threads?platform=tiktok");
assert.equal(res.statusCode, 200);
let list = res.json();
assert.deepEqual(list.warnings, []);
assert.equal(list.threads.length, 1);
const row = list.threads[0] as Row;
assert.equal(row.platform, "tiktok");
assert.equal(row.source, "zernio");
assert.equal(row.accountHandle, "sample.tiktok");
assert.equal(row.canReply, true);
assert.equal(row.lastDirection, "out", "who wrote last, from TikTok's messages");
assert.equal(Date.parse(row.windowEndsAt) - Date.parse(hoursAgo(2)) <= 48 * 3600_000 + 5000, true);
assert.ok(Date.parse(row.windowEndsAt) > Date.now() + 45 * 3600_000, "48 hours from their last message");
assert.equal(db.accounts.find((a) => a.socialAccountId === "sa-tt")!.platform, "tiktok");
assert.ok(!db.accounts.some((a) => a.socialAccountId === "sa-tt2"), "the other brand's TikTok is not read");
// A second list (inside the poll throttle and after it): still one thread.
resetZernioSync();
res = await call("GET", "/clients/c1/dm/threads?platform=tiktok");
assert.equal(res.json().threads.length, 1, "re-sync makes no duplicate");
assert.equal(db.threads.length, 1);
const threadId = row.id as string;

// 3. Opening it: 3 of 10 used, 7 left, the window's end.
res = await call("GET", `/clients/c1/dm/threads/${threadId}`);
assert.equal(res.statusCode, 200);
let one = res.json();
assert.equal(one.thread.repliesLeft, 7);
assert.equal(one.messages.length, 4);
assert.equal(one.messages[0].direction, "in");
assert.ok(Date.parse(one.thread.windowEndsAt) > Date.now() + 45 * 3600_000);

// 4. Sending. A viewer reads but never sends.
res = await call("POST", `/clients/c1/dm/threads/${threadId}/reply`, VIEWER, { text: "Hi" });
assert.equal(res.statusCode, 403, "a viewer cannot send");
assert.equal(sends.length, 0);
// Text: sent through Zernio as text, replies left counted down.
res = await call("POST", `/clients/c1/dm/threads/${threadId}/reply`, OWNER, { text: "Yes, Saturday and Sunday." });
assert.equal(res.statusCode, 200);
assert.equal(res.json().repliesLeft, 6);
assert.deepEqual(sends[0], { conversationId: "tc1", input: { accountId: "z-tt", message: "Yes, Saturday and Sunday." } });
assert.equal(db.threads[0]!.lastDirection, "out");
// Text plus an image: refused before Zernio, with the plain reason.
res = await call("POST", `/clients/c1/dm/threads/${threadId}/reply`, OWNER, { text: "Look", media: { type: "image", url: "https://api.example/files/x.jpg" } });
assert.equal(res.statusCode, 400);
assert.equal(res.json().reason, "tiktok_text_and_image");
assert.match(res.json().error, /text or one image/);
// 6,000 characters is the cap.
res = await call("POST", `/clients/c1/dm/threads/${threadId}/reply`, OWNER, { text: "x".repeat(6001) });
assert.equal(res.statusCode, 400);
assert.equal(res.json().reason, "tiktok_text_too_long");
res = await call("POST", `/clients/c1/dm/threads/${threadId}/reply`, OWNER, { text: "x".repeat(6000) });
assert.equal(res.statusCode, 200, "6,000 characters goes");
assert.equal(sends.length, 2);
// Images: only one this server stored, a JPG or PNG, 3 MB at most.
mkdirSync(path.join(STORAGE, "c1", "dm"), { recursive: true });
writeFileSync(path.join(STORAGE, "c1", "dm", "small.jpg"), Buffer.alloc(1024));
writeFileSync(path.join(STORAGE, "c1", "dm", "big.png"), Buffer.alloc(3 * 1024 * 1024 + 1));
writeFileSync(path.join(STORAGE, "c1", "dm", "anim.gif"), Buffer.alloc(1024));
const link = (key: string) => `https://api.example${fileLink(key)}`;
res = await call("POST", `/clients/c1/dm/threads/${threadId}/reply`, OWNER, { media: { type: "image", url: link("c1/dm/big.png") } });
assert.equal(res.statusCode, 400);
assert.match(res.json().error, /3 MB/);
res = await call("POST", `/clients/c1/dm/threads/${threadId}/reply`, OWNER, { media: { type: "image", url: link("c1/dm/anim.gif") } });
assert.equal(res.statusCode, 400);
assert.match(res.json().error, /JPG or PNG/);
res = await call("POST", `/clients/c1/dm/threads/${threadId}/reply`, OWNER, { media: { type: "image", url: "https://elsewhere.example/a.jpg" } });
assert.equal(res.statusCode, 400, "a link this server did not sign is refused");
res = await call("POST", `/clients/c1/dm/threads/${threadId}/reply`, OWNER, { media: { type: "video", url: link("c1/dm/small.jpg") } });
assert.equal(res.statusCode, 400);
assert.equal(sends.length, 2, "nothing refused reached Zernio");
res = await call("POST", `/clients/c1/dm/threads/${threadId}/reply`, OWNER, { media: { type: "image", url: link("c1/dm/small.jpg") } });
assert.equal(res.statusCode, 200);
assert.deepEqual(Object.keys(sends[2]!.input).sort(), ["accountId", "attachmentType", "attachmentUrl"], "an image goes alone, no text");
assert.equal(sends[2]!.input.attachmentType, "image");
assert.equal(db.threads[0]!.lastPreview, "Photo");

// 5. 10 of 10: refused with the count, nothing sent.
pages.tc1 = [zin("tm1", 2), ...Array.from({ length: 10 }, (_, i) => zout(`o${i}`, 1.9 - i * 0.1))];
res = await call("GET", `/clients/c1/dm/threads/${threadId}`);
assert.equal(res.json().thread.repliesLeft, 0);
const before = sends.length;
res = await call("POST", `/clients/c1/dm/threads/${threadId}/reply`, OWNER, { text: "One more" });
assert.equal(res.statusCode, 400);
assert.equal(res.json().reason, "tiktok_reply_cap");
assert.equal(res.json().repliesLeft, 0);
assert.match(res.json().error, /10 replies/);
assert.equal(sends.length, before, "never past 10");

// 6. The 48 hour window closed: refused, nothing sent.
pages.tc1 = [zin("tm1", 49)];
res = await call("POST", `/clients/c1/dm/threads/${threadId}/reply`, OWNER, { text: "Late" });
assert.equal(res.statusCode, 400);
assert.equal(res.json().reason, "tiktok_window_closed");
assert.match(res.json().error, /48 hours/);
assert.equal(sends.length, before);

// 7. Zernio refuses: plain English, never Zernio's words.
pages.tc1 = [zin("tm2", 1)];
sendFails = new ZernioError(400, "RAW zernio: account on developer app", "PLATFORM_LIMITATION");
res = await call("POST", `/clients/c1/dm/threads/${threadId}/reply`, OWNER, { text: "Hi" });
assert.equal(res.statusCode, 400);
assert.equal(res.json().reason, "tiktok_platform_limitation");
assert.match(res.json().error, /TikTok Business Account/);
assert.doesNotMatch(JSON.stringify(res.json()), /RAW zernio/);
sendFails = new ZernioError(429, "RAW 40100");
res = await call("POST", `/clients/c1/dm/threads/${threadId}/reply`, OWNER, { text: "Hi" });
assert.equal(res.statusCode, 429);
assert.doesNotMatch(JSON.stringify(res.json()), /RAW/);
sendFails = null;

// 8. Instagram and Messenger through Zernio, as before: text only, 1,000 characters.
lists["z-ig"] = [conv("ic1", "q1", 1)];
pages.ic1 = [zin("im1", 1)];
resetZernioSync();
res = await call("GET", "/clients/c1/dm/threads?platform=instagram");
const igRow = res.json().threads[0] as Row;
assert.equal(igRow.platform, "instagram");
assert.equal(igRow.windowEndsAt, null, "Zernio Instagram applies Meta's window on its side, as before");
assert.equal("repliesLeft" in igRow, false);
res = await call("GET", `/clients/c1/dm/threads/${igRow.id}`);
assert.equal(res.json().thread.repliesLeft, undefined, "no reply count off TikTok");
res = await call("POST", `/clients/c1/dm/threads/${igRow.id}/reply`, OWNER, { text: "Hey there" });
assert.equal(res.statusCode, 200);
assert.deepEqual(sends.at(-1), { conversationId: "ic1", input: { accountId: "z-ig", message: "Hey there" } });
res = await call("POST", `/clients/c1/dm/threads/${igRow.id}/reply`, OWNER, { media: { type: "image", url: link("c1/dm/small.jpg") } });
assert.equal(res.statusCode, 400);
assert.equal(res.json().reason, "media_needs_native");
res = await call("POST", `/clients/c1/dm/threads/${igRow.id}/reply`, OWNER, { text: "x".repeat(1001) });
assert.equal(res.statusCode, 400);
assert.equal(res.json().reason, "text_too_long");

// 9. AI replies: TikTok listed beside Instagram and Messenger, OFF by default, autopilot allowed, turning on stamps the time.
res = await call("GET", "/clients/c1/dm/ai");
assert.equal(res.statusCode, 200);
const ai = res.json();
const ttAi = (ai.accounts as Row[]).find((a) => a.platform === "tiktok")!;
assert.ok(ttAi, "TikTok is in the AI replies account list");
assert.equal(ttAi.settings.enabled, false, "OFF by default");
assert.equal(ttAi.canAutopilot, true, "TikTok can answer on its own through Zernio");
assert.equal((ai.accounts as Row[]).find((a) => a.platform === "facebook")!.canAutopilot, false, "Messenger stays drafts only");
res = await call("PUT", "/clients/c1/dm/ai/sa-tt", VIEWER, { enabled: true });
assert.equal(res.statusCode, 403, "a viewer cannot turn AI replies on");
// TikTok is switched on here, on autopilot, as in the released app: the Deploy gate is Instagram's alone.
res = await call("PUT", "/clients/c1/dm/ai/sa-tt", OWNER, { enabled: true, mode: "autopilot" });
assert.equal(res.statusCode, 200);
assert.deepEqual([res.json().account.settings.enabled, res.json().account.settings.mode], [true, "autopilot"]);
assert.ok(db.settingsWrites.at(-1)!.enabledAt instanceof Date, "turning on stamps enabledAt");
const stamped = db.settings.find((s) => s.dmAccountId === "dm-sa-tt")!.enabledAt;
res = await call("PUT", "/clients/c1/dm/ai/sa-tt", OWNER, { enabled: true, dailyCap: 20 });
assert.equal(res.statusCode, 200);
assert.equal(db.settingsWrites.at(-1)!.enabledAt, undefined, "saving while on keeps the first time");
assert.equal(db.settings.find((s) => s.dmAccountId === "dm-sa-tt")!.enabledAt, stamped);
// The Instagram account beside it is not: that one is turned on with Deploy.
const writesBefore = db.settingsWrites.length;
res = await call("PUT", "/clients/c1/dm/ai/sa-ig", OWNER, { enabled: true });
assert.deepEqual([res.statusCode, res.json().reason, db.settingsWrites.length], [400, "use_deploy", writesBefore], "Instagram is not turned on here, and nothing was saved");
res = await call("PUT", "/clients/c1/dm/ai/sa-fb", OWNER, { mode: "autopilot" });
assert.equal(res.statusCode, 400, "Messenger autopilot is refused as before");
assert.equal(res.json().reason, "autopilot_needs_native");

console.log("tiktok.check: all checks passed");
