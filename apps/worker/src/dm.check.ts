// Native Instagram DMs, the worker half, on an in-memory Prisma: the same
// delivery twice is one message, our own send and its echo are one row,
// reactions, edits and unsends land on the message, the missed-DM sync only
// adds what is missing, and token refresh re-encrypts or marks revoked.
// AI Responder (A1): a message the owner typed in the Instagram app pauses the
// AI in that chat and drops what it had waiting, our own sends coming back as
// echoes never do (C18: known by the id of the message, never by its words),
// an old message from the sync pauses nothing (C17), a contact first mirrored
// through Zernio keeps its row (C30), and a message they took back takes the
// reply that waited for it along and gives the message before it its turn back.
import assert from "node:assert/strict";

process.env.TOKEN_ENCRYPTION_KEY = Buffer.alloc(32, 9).toString("base64");

const { decryptSecret, encryptSecret, getPrisma, Prisma, setDmNotify, DM_CHANNEL } = await import("@toreroflow/db");
const { otherBot, processWebhookEvent, refreshTokens, sentByAi, syncAccount, WROTE_AGAIN } = await import("./dm");

type Row = Record<string, any>;
const db = { accounts: [] as Row[], contacts: [] as Row[], threads: [] as Row[], messages: [] as Row[], events: [] as Row[], alerts: [] as Row[], settings: [] as Row[], drafts: [] as Row[], runs: [] as Row[] };
/** A Prisma where, as far as these fakes need it: equality, in, has, not, startsWith, gt, lt, OR. */
const match = (row: Row, where: Row): boolean =>
  Object.entries(where).every(([k, v]) => {
    if (k === "OR") return (v as Row[]).some((w) => match(row, w));
    if (v === null || typeof v !== "object" || v instanceof Date) return (row[k] ?? null) === v;
    return Object.entries(v as Row).every(([op, y]) => (op === "in" ? y.includes(row[k]) : op === "has" ? (row[k] ?? []).includes(y) : op === "not" ? (row[k] ?? null) !== y : op === "startsWith" ? String(row[k] ?? "").startsWith(y) : op === "gt" ? row[k] != null && row[k] > y : op === "lt" ? row[k] != null && row[k] < y : true));
  });
let n = 0;
const id = (p: string) => `${p}${++n}`;
const dup = () => new Prisma.PrismaClientKnownRequestError("Unique constraint failed", { code: "P2002", clientVersion: "check" });
const apply = (row: Row, data: Row) => {
  for (const [k, v] of Object.entries(data)) {
    if (v && typeof v === "object" && "increment" in v) row[k] = (row[k] ?? 0) + v.increment;
    else if (v === Prisma.JsonNull) row[k] = null;
    else if (v !== undefined) row[k] = v;
  }
  return row;
};
const prisma = getPrisma() as unknown as Record<string, unknown>;
const fake = (name: string, value: object) => Object.defineProperty(prisma, name, { value, configurable: true });
fake("dmAccount", {
  findFirst: async ({ where }: Row) => db.accounts.find((a) => a.externalId === where.externalId && a.transport === where.transport) ?? null,
  findMany: async ({ where }: Row) => db.accounts.filter((a) => a.status === where.status && a.transport === where.transport),
  update: async ({ where, data }: Row) => apply(db.accounts.find((a) => a.id === where.id)!, data),
});
fake("dmContact", {
  findUnique: async ({ where }: Row) => {
    const k = where.dmAccountId_externalId;
    return db.contacts.find((c) => c.dmAccountId === k.dmAccountId && c.externalId === k.externalId) ?? null;
  },
  findUniqueOrThrow: async (args: Row) => (await (prisma.dmContact as Row).findUnique(args))!,
  // The contacts of an account that only have Zernio threads, by handle or by the name Zernio gave (C30).
  findMany: async ({ where, take }: Row) =>
    db.contacts
      .filter((c) => {
        const sources = db.threads.filter((t) => t.contactId === c.id).map((t) => t.source);
        const name = where.OR[0].handle.equals.toLowerCase();
        return c.dmAccountId === where.dmAccountId && sources.includes("zernio") && !sources.includes("native") && (c.handle ? c.handle.toLowerCase() === name : c.displayName === where.OR[1].displayName);
      })
      .slice(0, take),
  create: async ({ data }: Row) => {
    if (db.contacts.some((c) => c.dmAccountId === data.dmAccountId && c.externalId === data.externalId)) throw dup();
    const row = { id: id("ct"), lastSeenAt: null, ...data };
    db.contacts.push(row);
    return row;
  },
  update: async ({ where, data }: Row) => apply(db.contacts.find((c) => c.id === where.id)!, data),
});
fake("dmThread", {
  upsert: async ({ where, create, update }: Row) => {
    const k = where.dmAccountId_contactId;
    const have = db.threads.find((t) => t.dmAccountId === k.dmAccountId && t.contactId === k.contactId);
    if (have) return apply(have, update);
    const row = { id: id("th"), status: "open", unread: 0, lastMessageAt: null, lastInboundAt: null, readAt: null, ...create };
    db.threads.push(row);
    return row;
  },
  update: async ({ where, data }: Row) => apply(db.threads.find((t) => t.id === where.id)!, data),
  findUnique: async ({ where }: Row) => db.threads.find((t) => t.id === where.id) ?? null,
});
fake("dmMessage", {
  findUnique: async ({ where }: Row) => {
    const k = where.threadId_externalId;
    return db.messages.find((m) => m.threadId === k.threadId && m.externalId === k.externalId) ?? null;
  },
  create: async ({ data }: Row) => {
    if (db.messages.some((m) => m.threadId === data.threadId && m.externalId === data.externalId)) throw dup();
    const row = { id: id("m"), reactions: null, ...data, attachments: data.attachments === Prisma.JsonNull ? null : data.attachments };
    db.messages.push(row);
    return row;
  },
  findMany: async ({ where, take }: Row) =>
    db.messages.filter((m) => m.threadId === where.threadId && +m.sentAt <= +(where.sentAt?.lte ?? Infinity)).sort((a, b) => +b.sentAt - +a.sentAt).slice(0, take),
  // Any message of theirs in a chat (their first ever), or with an order their newest one that is still there.
  findFirst: async ({ where, orderBy }: Row) =>
    where.threadId
      ? ((orderBy ? [...db.messages].sort((a, b) => +b.sentAt - +a.sentAt) : db.messages).find((m) => m.threadId === where.threadId && m.direction === where.direction && (where.unsentAt !== null || !m.unsentAt)) ?? null)
      : (db.messages.find((m) => m.externalId === where.externalId && db.threads.find((t) => t.id === m.threadId)?.dmAccountId === where.thread.dmAccountId) ?? null),
  update: async ({ where, data }: Row) => apply(db.messages.find((m) => m.id === where.id)!, data),
});
fake("dmWebhookEvent", {
  findUnique: async ({ where }: Row) => db.events.find((e) => e.id === where.id) ?? null,
  update: async ({ where, data }: Row) => apply(db.events.find((e) => e.id === where.id)!, data),
});
fake("client", { findUnique: async () => ({ agencyId: "A" }) });
// No automations here (automations.check.ts covers them): every message passes through untouched.
fake("dmAutomation", { findMany: async () => [], findFirst: async () => null });
Object.assign((prisma as Row).dmThread, {
  updateMany: async ({ where, data }: Row) => {
    const hit = db.threads.filter((t) => t.id === where.id && +t.lastMessageAt === +where.lastMessageAt);
    hit.forEach((t) => apply(t, data));
    return { count: hit.length };
  },
});
fake("systemAlert", { upsert: async ({ create }: Row) => (db.alerts.push(create), create) });
fake("dmAiSettings", { findUnique: async ({ where }: Row) => db.settings.find((s) => s.dmAccountId === where.dmAccountId) ?? null });
fake("dmAiDraft", {
  findMany: async ({ where }: Row) => db.drafts.filter((d) => match(d, where)),
  findFirst: async ({ where }: Row) => db.drafts.find((d) => match(d, where)) ?? null,
  updateMany: async ({ where, data }: Row) => {
    const hit = db.drafts.filter((d) => match(d, where));
    hit.forEach((d) => apply(d, data));
    return { count: hit.length };
  },
  deleteMany: async ({ where }: Row) => {
    const hit = db.drafts.filter((d) => match(d, where));
    db.drafts = db.drafts.filter((d) => !hit.includes(d));
    return { count: hit.length };
  },
});
fake("dmAutomationRun", { findFirst: async ({ where }: Row) => db.runs.find((r) => match(r, where)) ?? null });

let conversations: Row = { data: [] };
let refusedChat = "";
let refreshAnswer: Row = { access_token: "IG-REFRESHED", expires_in: 5184000 };
const urls: string[] = [];
globalThis.fetch = (async (input: string | URL) => {
  const url = String(input);
  urls.push(url);
  const ok = (b: object, status = 200) => new Response(JSON.stringify(b), { status, headers: { "Content-Type": "application/json" } });
  if (url.includes("/999?fields=name,username,profile_pic")) return ok({ username: "jordan.sample", name: "Jordan", profile_pic: "https://scontent.cdninstagram.com/p.jpg" });
  if (/\/77[78]\?fields=name,username,profile_pic/.test(url)) return ok({ username: url.includes("/777?") ? "casey.sample" : "robin.sample", name: "Sample Person" });
  // As Instagram does: only the fields asked for, and one chat when a person is named.
  if (url.includes("/me/conversations")) {
    const q = new URL(url).searchParams;
    const who = q.get("user_id");
    if (who && who === refusedChat) return ok({ error: { message: "An unknown error has occurred", code: 1 } }, 500);
    const rows = conversations.data.filter((c: Row) => !who || c.participants.data.some((p: Row) => p.id === who));
    return ok({ data: q.get("fields")!.includes("messages") ? rows : rows.map(({ messages: _, ...c }: Row) => c) });
  }
  if (url.includes("refresh_access_token")) return ok(refreshAnswer, refreshAnswer.error ? 400 : 200);
  return ok({ error: { message: "not stubbed" } }, 500);
}) as typeof fetch;

// H1: every stored change is announced on dm_events, ids only.
const notified: Row[] = [];
setDmNotify(async (channel, payload) => {
  assert.equal(channel, DM_CHANNEL);
  notified.push(JSON.parse(payload));
});
const lastEvent = () => notified[notified.length - 1]!;

const ME = "17841400000000001";
db.accounts.push({ id: "acc1", clientId: "c1", platform: "instagram", transport: "native", status: "active", externalId: ME, username: "sample.studio", accessTokenEnc: encryptSecret("IG-TOKEN"), lastSyncAt: null });

const deliver = async (messaging: Row[], account = ME) => {
  const e = { id: id("ev"), signatureOk: true, processedAt: null, payload: { object: "instagram", entry: [{ id: account, time: 1, messaging }] } };
  db.events.push(e);
  await processWebhookEvent(e.id);
  return e;
};
const T0 = Date.parse("2026-11-27T10:00:00Z");
const inbound = (mid: string, message: Row, at = T0) => ({ sender: { id: "999" }, recipient: { id: ME }, timestamp: at, message: { mid, ...message } });

// 1. An inbound message: contact (with profile), thread, row, window.
let ev = await deliver([inbound("mid.1", { text: "Do you still have the guide?" })]);
assert.ok(ev.processedAt, "processed");
assert.equal(db.messages.length, 1);
assert.equal(db.contacts[0]!.handle, "jordan.sample", "profile read once on first sight");
const t = db.threads[0]!;
assert.equal(t.unread, 1);
assert.equal(t.lastDirection, "in");
assert.equal(t.lastInboundAt.getTime(), T0);
assert.equal(t.windowEndsAt.getTime(), T0 + 24 * 3600_000, "the 24h window starts at their message");
assert.equal(notified.length, 1, "one event for one new message");
assert.deepEqual(
  { ...lastEvent(), at: undefined },
  { clientId: "c1", threadId: t.id, messageId: db.messages[0]!.id, kind: "in", at: undefined },
  "the event names the brand, thread and row",
);
assert.ok(!JSON.stringify(notified).includes("guide"), "no message text on the channel");

// 2. The same delivery again (Meta retries): still one message, still one unread.
await deliver([inbound("mid.1", { text: "Do you still have the guide?" })]);
assert.equal(db.messages.length, 1, "idempotent on the platform message id");
assert.equal(t.unread, 1);
assert.equal(notified.length, 1, "a redelivery announces nothing");

// 3. Our reply, recorded by the API at send time, then its echo: one row.
db.messages.push({ id: "sent1", threadId: t.id, externalId: "mid.out1", direction: "out", text: "Here it is", sentByUserId: "u1", reactions: null });
await deliver([{ sender: { id: ME }, recipient: { id: "999" }, timestamp: T0 + 60_000, message: { mid: "mid.out1", text: "Here it is", is_echo: true } }]);
assert.equal(db.messages.filter((m) => m.externalId === "mid.out1").length, 1, "send and echo are one row");
// An echo typed in the Instagram app is ours too, and does not count as unread.
await deliver([{ sender: { id: ME }, recipient: { id: "999" }, timestamp: T0 + 120_000, message: { mid: "mid.out2", text: "From my phone", is_echo: true } }]);
const phone = db.messages.find((m) => m.externalId === "mid.out2")!;
assert.equal(phone.direction, "out");
assert.equal(phone.sentByUserId, undefined);
assert.equal(t.unread, 1, "echoes are not unread");
assert.equal(t.lastPreview, "From my phone");
assert.deepEqual([lastEvent().kind, lastEvent().messageId], ["out", phone.id], "an echo from the Instagram app is announced as ours");

// 4. Reactions, edits, unsends.
await deliver([{ sender: { id: "999" }, recipient: { id: ME }, timestamp: T0, reaction: { mid: "mid.out1", action: "react", emoji: "❤" } }]);
assert.deepEqual(db.messages.find((m) => m.externalId === "mid.out1")!.reactions, { contact: "❤️" }, "a bare heart gets the emoji selector");
assert.deepEqual([lastEvent().kind, lastEvent().messageId, lastEvent().threadId], ["reaction", "sent1", t.id], "a reaction is announced on its message");
await deliver([{ sender: { id: "999" }, recipient: { id: ME }, timestamp: T0, reaction: { mid: "mid.out1", action: "unreact" } }]);
assert.equal(db.messages.find((m) => m.externalId === "mid.out1")!.reactions, null);
await deliver([{ sender: { id: "999" }, recipient: { id: ME }, timestamp: T0, message_edit: { mid: "mid.1", text: "Do you have the guide?" } }]);
const first = db.messages.find((m) => m.externalId === "mid.1")!;
assert.equal(first.text, "Do you have the guide?");
assert.ok(first.editedAt);
await deliver([inbound("mid.1", { is_deleted: true })]);
assert.equal(first.text, null, "an unsent message keeps nothing it said");
assert.ok(first.unsentAt);

// 5. Rich parts: story reply, the share/ig_post double, a voice note.
await deliver([
  inbound("mid.story", { text: "love this", reply_to: { story: { url: "https://scontent.cdninstagram.com/s.mp4", id: "st1" } } }, T0 + 3 * 60_000),
  inbound("mid.post", { attachments: [{ type: "share", payload: { ig_post_media_id: "1789", url: "https://x.fbcdn.net/a" } }, { type: "ig_post", payload: { ig_post_media_id: "1789", url: "https://x.fbcdn.net/a", title: "Post" } }] }, T0 + 4 * 60_000),
  inbound("mid.voice", { attachments: [{ type: "audio", payload: { url: "https://cdn.fbsbx.com/v.mp4" } }] }, T0 + 5 * 60_000),
]);
assert.deepEqual(db.messages.find((m) => m.externalId === "mid.story")!.attachments.map((p: Row) => p.type), ["story_reply"]);
assert.deepEqual(db.messages.find((m) => m.externalId === "mid.post")!.attachments.map((p: Row) => p.type), ["post"], "one post, not two");
assert.deepEqual(db.messages.find((m) => m.externalId === "mid.voice")!.attachments.map((p: Row) => p.type), ["audio"]);
assert.equal(t.lastPreview, "Voice note");
assert.equal(t.unread, 4);

// 6. An account that is not connected here: ignored, not an error.
const before = db.messages.length;
await deliver([{ sender: { id: "555" }, recipient: { id: "178999" }, timestamp: T0, message: { mid: "mid.x", text: "hi" } }], "178999");
assert.equal(db.messages.length, before);

// 7. The missed-DM sync adds only what is missing, skips group chats, sets the watermark.
conversations = {
  data: [
    {
      id: "conv-a",
      updated_time: new Date(T0 + 10 * 60_000).toISOString(),
      participants: { data: [{ id: ME }, { id: "999" }] },
      messages: { data: [
        { id: "mid.voice", created_time: new Date(T0 + 5 * 60_000).toISOString(), from: { id: "999" }, attachments: { data: [{ mime_type: "audio/mp4", video_data: { url: "https://cdn.fbsbx.com/v.mp4" } }] } },
        { id: "mid.missed", created_time: new Date(T0 + 10 * 60_000).toISOString(), from: { id: "999" }, message: "Hello? Still there?" },
      ] },
    },
    { id: "conv-group", updated_time: new Date(T0 + 9 * 60_000).toISOString(), participants: { data: [{ id: ME }, { id: "1" }, { id: "2" }] }, messages: { data: [{ id: "mid.g", created_time: new Date(T0).toISOString(), from: { id: "1" }, message: "group" }] } },
  ],
};
const added = await syncAccount(db.accounts[0] as never, new Date(T0 + 11 * 60_000));
assert.equal(added, 1, "only the missed message");
assert.ok(db.messages.some((m) => m.externalId === "mid.missed"));
assert.ok(!db.messages.some((m) => m.externalId === "mid.g"), "group chats are left alone");
assert.equal(t.externalId, "conv-a", "the conversation id is learned");
assert.equal(db.accounts[0]!.lastSyncAt.getTime(), T0 + 10 * 60_000);
assert.ok(urls.filter((u) => u.includes("/me/conversations")).every((u) => !u.includes("IG-TOKEN")), "the token is never in a URL");
const lists = () => urls.filter((u) => u.includes("/me/conversations") && !u.includes("user_id="));
const chatsRead = () => urls.filter((u) => u.includes("/me/conversations") && u.includes("user_id=")).map((u) => new URL(u).searchParams.get("user_id"));
assert.ok(lists().length && lists().every((u) => !u.includes("messages")), "the list asks for no messages: 25 chats with them is more than Instagram answers in time");

// 7b. The next run reads only the chats that changed. One Instagram refuses does not hold back the others,
// and the watermark waits for it, so the run after that picks it up.
const chat = (cid: string, who: string, min: number, mid: string) => ({
  id: cid,
  updated_time: new Date(T0 + min * 60_000).toISOString(),
  participants: { data: [{ id: ME }, { id: who }] },
  messages: { data: [{ id: mid, created_time: new Date(T0 + min * 60_000).toISOString(), from: { id: who }, message: "Hi" }] },
});
conversations = { data: [chat("conv-b", "777", 30, "mid.b"), chat("conv-c", "778", 25, "mid.c"), chat("conv-old", "776", 1, "mid.old")] };
refusedChat = "777";
urls.length = 0;
await assert.rejects(syncAccount(db.accounts[0] as never, new Date(T0 + 31 * 60_000)), /unknown error/);
assert.deepEqual(chatsRead(), ["777", "778"], "a chat with nothing new is not read");
assert.ok(db.messages.some((m) => m.externalId === "mid.c"), "the other chat's message is saved");
assert.equal(db.accounts[0]!.lastSyncAt.getTime(), T0 + 10 * 60_000, "the watermark waits");
refusedChat = "";
assert.equal(await syncAccount(db.accounts[0] as never, new Date(T0 + 36 * 60_000)), 1, "the refused chat is picked up next time");
assert.ok(db.messages.some((m) => m.externalId === "mid.b"));
assert.equal(db.accounts[0]!.lastSyncAt.getTime(), T0 + 30 * 60_000);

// 8. Token refresh: re-encrypted on success, revoked and raised on code 190.
db.accounts[0]!.tokenExpiresAt = new Date(Date.now() + 10 * 86400_000);
await refreshTokens();
assert.equal(decryptSecret(db.accounts[0]!.accessTokenEnc), "IG-REFRESHED");
assert.ok(db.accounts[0]!.tokenExpiresAt.getTime() > Date.now() + 59 * 86400_000);
refreshAnswer = { error: { message: "Error validating access token", code: 190 } };
db.accounts[0]!.tokenRefreshedAt = new Date(Date.now() - 2 * 86400_000);
await refreshTokens();
assert.equal(db.accounts[0]!.status, "revoked");
assert.equal(db.alerts[0]!.kind, "dm_token");
assert.match(db.alerts[0]!.message, /Reconnect/);

// ---------------------------------------------------------------------------
// AI Responder (A1): the owner's own reply from the Instagram app.
// ---------------------------------------------------------------------------
const ME2 = "17841400000000002";
db.accounts.push({ id: "acc2", clientId: "c1", platform: "instagram", transport: "native", status: "active", externalId: ME2, username: "sample.rentals", accessTokenEnc: encryptSecret("IG-TOKEN"), lastSyncAt: null });
db.settings.push({ dmAccountId: "acc2", enabled: true, mode: "autopilot", pauseOnTeamReply: true, resumeAfterHours: 12 });
const NOW = Date.now();
const HOUR = 3600_000;
const theirs = (mid: string, text: string, at: number, from = "888") => ({ sender: { id: from }, recipient: { id: ME2 }, timestamp: at, message: { mid, text } });
const echo = (mid: string, text: string, at: number, to = "888") => ({ sender: { id: ME2 }, recipient: { id: to }, timestamp: at, message: { mid, text, is_echo: true } });
const draft = (patch: Row): Row => {
  const d = { id: id("d"), threadId: t2.id, status: "queued", bubbles: [], sentAt: null, createdAt: new Date(NOW - 50_000), updatedAt: new Date(NOW - 50_000), ...patch };
  db.drafts.push(d);
  return d;
};
await deliver([theirs("mid.a1", "Is the car free Friday?", NOW - 60_000)], ME2);
const t2 = db.threads.find((x) => x.dmAccountId === "acc2")!;
assert.equal(t2.aiPausedUntil ?? null, null);

// 9. A message typed in the Instagram app: the AI stays out for 12 hours, and what it had waiting from before it is dropped.
const waiting = draft({});
const later = draft({ createdAt: new Date(NOW + 5_000) });
await deliver([echo("mid.p1", "Yes it is, call me", NOW - 30_000)], ME2);
assert.equal(+t2.aiPausedUntil, NOW - 30_000 + 12 * HOUR, "12 hours from the owner's own message");
assert.deepEqual([waiting.status, waiting.reason, waiting.sendAt], ["discarded", "The owner replied from his phone", null]);
assert.equal(later.status, "queued", "a row made after his message is not his to cancel (C17)");

// 10. Our own sends come back as echoes too, and never count as the owner.
const own = async (mid: string, text: string, at = NOW - 20_000) => {
  t2.aiPausedUntil = null;
  await deliver([echo(mid, text, at)], ME2);
  return t2.aiPausedUntil;
};
db.drafts.length = 0;
// The AI's send has started (C18): whatever words Instagram gives back for it (it may not return them letter for letter).
const sending = draft({ status: "sending", sentAt: new Date(NOW - 21_000), bubbles: ["Still want the Urus?"] });
assert.equal(await own("mid.o1", "Still want the Urus\uFF1F"), null, "a draft being sent is the AI itself");
// Sent a moment ago: the AI named the message the moment Instagram gave its id back (aiReplies.ts), so its echo
// is known by that id, whenever it comes.
Object.assign(sending, { status: "sent", sentAt: new Date(NOW - 10 * 60_000), updatedAt: new Date(NOW - 19_000), bubbles: ["Lemme check on that"] });
sentByAi("mid.o2");
assert.equal(await own("mid.o2", "Lemme check on that"), null, "a message the AI just sent is the AI itself");
// By its id, never by its words: the owner typing the very words of an AI reply is the owner.
assert.ok(await own("mid.o2b", "Lemme check on that"), "the same words from the owner's phone are the owner");
assert.ok(await own("mid.o3", "Different words"), "other words in that chat are the owner");
// Only the newest 500 ids are kept.
sentByAi("mid.o3b");
for (let i = 0; i < 500; i++) sentByAi(`mid.fill${i}`);
assert.ok(await own("mid.o3b", "An id long forgotten"), "the list of ids does not grow without end");
// A row that is leased but has not started to send (the look before a send): the owner wrote first.
db.drafts.length = 0;
draft({ status: "sending", sentAt: null, updatedAt: new Date(NOW - 20_000), bubbles: ["Hi there"] });
assert.ok(await own("mid.o4", "I got this one"), "a leased row does not hide the owner");
// An automation's message: by its message id, or a run for this person that sent, or is sending, in the same two minutes.
db.drafts.length = 0;
db.runs.push({ dmAccountId: "acc2", contactExternalId: "888", status: "sent", messageId: "mid.o5", sentAt: new Date(NOW - HOUR), updatedAt: new Date(NOW - HOUR) });
assert.equal(await own("mid.o5", "Here is the guide"), null, "an automation's own message");
db.runs[0]!.messageId = null;
assert.ok(await own("mid.o6", "Hey"), "an old run does not hide the owner");
Object.assign(db.runs[0]!, { sentAt: new Date(NOW - 20_500), updatedAt: new Date(NOW - 20_500) });
assert.equal(await own("mid.o7", "Here is the link"), null, "an automation that just sent");
Object.assign(db.runs[0]!, { status: "queued", sentAt: null, updatedAt: new Date(NOW - 20_500) });
assert.equal(await own("mid.o8", "Here is the link"), null, "an automation whose send is under way");
// A run that sent nothing (a comment no automation matched) is not the sender: the owner's reply still pauses the AI.
Object.assign(db.runs[0]!, { status: "ignored", reason: "No keyword matched" });
assert.ok(await own("mid.o9", "Saw your comment, I can do Friday"), "a comment nobody answered does not hide the owner");
db.runs.length = 0;

// An old keyword bot in a tool of its own answers in 2 to 5 seconds, and Instagram does not say who sent it. It is not
// the owner: a whole sentence right behind theirs, and the one line that follows it at once. His next one is him.
const BOT = "Hey, wussup! What are you looking to do?";
await deliver([theirs("mid.b0", "Invest", NOW - 19_000, "55501")], ME2);
const lead = db.threads.at(-1)!;
const pausedBy = async (mid: string, text: string, at: number) => {
  lead.aiPausedUntil = null;
  await deliver([echo(mid, text, at, "55501")], ME2);
  return lead.aiPausedUntil;
};
const queuedNow = draft({ threadId: lead.id });
assert.equal(await pausedBy("mid.b1", BOT, NOW - 16_000), null, "the bot's answer pauses nothing");
assert.equal(queuedNow.status, "queued", "and drops nothing");
assert.equal(lead.lastDirection, "in", "their message still waits for the AI");
assert.equal(await pausedBy("mid.b2", "Any questions?", NOW - 11_000), null, "nor does its next line");
await deliver([theirs("mid.b3", "how I start?", NOW - 10_000, "55501")], ME2);
assert.ok(await pausedBy("mid.b4", "what car do you have?", NOW - 2_000), "a short line 8 seconds after theirs is the owner");
assert.equal(lead.lastDirection, "out");
assert.ok(await pausedBy("mid.b5", "I can call you tomorrow about the car if you want", NOW - 1_000), "and so is what he types after it");
assert.deepEqual(otherBot([["in", 0, "Invest"], ["out", 5, BOT], ["out", 20, "Any questions?"], ["out", 36, "you still there"], ["in", 50, "yes"], ["out", 56, "ok send me the car and the year"], ["in", 70, "ok"], ["out", 73, "Yea its open friday, I got you"], ["out", 83, "Ill bring it to you myself"], ["out", 95, "Send me your license when you can"]].map(([direction, s, text]) => ({ direction: direction as string, sentAt: new Date(+s! * 1000), text: text as string }))), [false, true, true, false, false, false, false, true, true, false]);
// The old bot's own investor questions: a short line and the third in a row are the bot's too, or they read as the owner and shut the AI out of a live lead.
const LONG = "Here is a quick breakdown of how it works. ".repeat(12);
const told = (rows: Array<[string, number, string]>) => otherBot(rows.map(([direction, s, text]) => ({ direction, sentAt: new Date(s * 1000), text })));
assert.deepEqual(told([["in", 0, "30 days"], ["out", 4, "Got you. Based on that range, here is what we look for."], ["out", 11, "What is your credit range?"], ["in", 14, "700+"], ["out", 18, "Thats great."], ["out", 23, LONG], ["out", 34, "Any questions?"], ["out", 44, "Call me when you can"]]), [false, true, true, false, true, true, true, false]);
// The AI answers in seconds, so its line lands between two of the bot's. The bot's next line is still the bot's, the AI's is not, and the owner's still counts.
assert.deepEqual(
  otherBot([["in", 0, "700+"], ["out", 4, "Got you. Based on that range, here is what we look for."], ["out", 6, "ours"], ["out", 11, "What is your credit range?"], ["out", 40, "Call me when you can"]].map(([direction, s, text]) => ({ direction: direction as string, sentAt: new Date(+s! * 1000), text: text as string })), (m) => m.text === "ours"),
  [false, true, false, true, false],
);
lead.aiPausedUntil = null;
await deliver([theirs("mid.c0", "invest", NOW - 900, "55501")], ME2);
await deliver([echo("mid.c1", BOT, NOW - 800, "55501")], ME2);
sentByAi("mid.c2");
await deliver([echo("mid.c2", "bet. which car you want to put on the fleet?", NOW - 700, "55501")], ME2);
lead.lastDirection = "out"; // the send itself writes that
assert.equal(await pausedBy("mid.c3", "What is your credit range?", NOW - 600), null, "the bot's next line pauses nothing");
assert.equal(lead.lastDirection, "out", "and a message the AI answered does not wait again");
// The echo of the AI's own reply says nothing about whose turn it is: they may have written while it left.
await deliver([theirs("mid.e0", "a corvette", NOW + 1_000, "55501")], ME2);
sentByAi("mid.e1");
await deliver([echo("mid.e1", "bet. when you trying to start?", NOW + 5_000, "55501")], ME2);
assert.equal(lead.lastDirection, "in", "the send itself writes that, once it is done");
// A message of theirs that reaches us after the reply, written before it: the AI never saw it, so it still waits.
lead.lastDirection = "out";
await deliver([theirs("mid.e2", "or an amg", NOW + 3_000, "55501")], ME2);
assert.deepEqual([lead.lastDirection, +lead.lastInboundAt], ["in", NOW + 3_000]);
// An old bot's line after it answered nobody either.
await deliver([theirs("mid.e5", "yo", NOW + 10_000, "55501")], ME2);
await deliver([echo("mid.e6", BOT, NOW + 13_000, "55501")], ME2);
sentByAi("mid.e7");
await deliver([echo("mid.e7", "wsp. which car", NOW + 16_000, "55501")], ME2);
lead.lastDirection = "out";
await deliver([theirs("mid.e8", "how much do I need to start", NOW + 12_000, "55501")], ME2);
assert.equal(lead.lastDirection, "in");
// Nor does the bot's next line take it off the list: they wrote right before the AI's reply left.
await deliver([theirs("mid.e9", "and where are you at", NOW + 18_000, "55501")], ME2);
sentByAi("mid.e10");
await deliver([echo("mid.e10", "bet", NOW + 19_000, "55501")], ME2);
await deliver([echo("mid.e11", "What is your credit range? We look at 700 and up", NOW + 21_000, "55501")], ME2);
assert.deepEqual([lead.lastDirection, lead.aiPausedUntil], ["in", null]);
// A person who wrote after it has seen it.
lead.aiPausedUntil = null;
await deliver([echo("mid.e4", "call me tomorrow and we go over it", NOW + 40_000, "55501")], ME2);
lead.aiPausedUntil = null;
await deliver([theirs("mid.e3", "you there", NOW + 30_000, "55501")], ME2);
assert.equal(lead.lastDirection, "out");
// With no bot line near it, a quick short answer is the owner's, and so is one an hour after the bot's last.
assert.deepEqual(told([["in", 0, "yo"], ["out", 4, "Wsp"], ["out", 9, "What you need"]]), [false, false, false]);
assert.deepEqual(told([["in", 0, "Invest"], ["out", 4, "Hey, wussup! What are you looking to do?"], ["in", 3600, "you there"], ["out", 3604, "Yea"]]), [false, true, false, false]);
db.drafts.length = 0;

// The sync reads the newest line first. The bot is still told by the message it answered.
conversations = { data: [{ id: "conv-bot", updated_time: new Date(NOW - 10_000).toISOString(), participants: { data: [{ id: ME2 }, { id: "55502" }] }, messages: { data: [
  { id: "mid.s2", created_time: new Date(NOW - 10_000).toISOString(), from: { id: ME2 }, message: BOT },
  { id: "mid.s1", created_time: new Date(NOW - 13_000).toISOString(), from: { id: "55502" }, message: "Invest" },
] } }] };
assert.equal(await syncAccount(db.accounts.find((a) => a.externalId === ME2) as never, new Date(NOW)), 2);
assert.deepEqual([db.threads.at(-1)!.aiPausedUntil ?? null, db.threads.at(-1)!.lastDirection], [null, "in"]);

// 11. An old message the sync brings in pauses nothing, and a later pause is never shortened (C17).
const kept = draft({ createdAt: new Date(NOW - 12 * HOUR) });
assert.equal(await own("mid.old", "From last night", NOW - 13 * HOUR), null, "13 hours old: its 12 hours are over");
assert.equal(kept.status, "queued", "and a row made after it stays");
t2.aiPausedUntil = new Date(NOW + 20 * HOUR);
await deliver([echo("mid.p2", "One more thing", NOW - 10_000)], ME2);
assert.equal(+t2.aiPausedUntil, NOW + 20 * HOUR, "a pause that ends later stays");
// 0 hours: until a person lets the AI back in.
db.settings[0]!.resumeAfterHours = 0;
assert.equal((await own("mid.p3", "Stay out", NOW - 9_000))!.getUTCFullYear(), 9999);
db.settings[0]!.resumeAfterHours = 12;
// "Pause when your team replies" off: no pause, but what waited is still dropped.
db.settings[0]!.pauseOnTeamReply = false;
db.drafts.length = 0;
const waiting2 = draft({});
assert.equal(await own("mid.p4", "Got it", NOW - 8_000), null);
assert.equal(waiting2.status, "discarded");
db.settings[0]!.pauseOnTeamReply = true;

// 12. AI replies off for the account: the pause is kept all the same, so turning the AI on an hour later does not
// cut into a chat a person has.
db.settings[0]!.enabled = false;
assert.equal(+(await own("mid.p5", "Hello", NOW - 7_000)), NOW - 7_000 + 12 * HOUR);
db.settings[0]!.enabled = true;

// 12b. A chat mirrored through Zernio guessed "they wrote last" from an unread dot, with the time of the owner's own
// reply in milliseconds. Instagram's read gives that reply in whole seconds: it is still the newest message.
const replied = Math.floor(NOW / 1000) * 1000 - 60_000;
db.contacts.push({ id: "ct-g", dmAccountId: "acc2", externalId: "779", handle: "sam.sample", displayName: "sam.sample", lastSeenAt: null });
db.threads.push({ id: "th-g", dmAccountId: "acc2", contactId: "ct-g", source: "zernio", externalId: "g1", status: "open", unread: 1, lastDirection: "in", lastMessageAt: new Date(replied + 640), lastInboundAt: null, readAt: null, aiPausedUntil: null });
await deliver([echo("mid.g1", "Send me the dates", replied, "779")], ME2);
const tg = db.threads.find((x) => x.id === "th-g")!;
assert.deepEqual([tg.lastDirection, +tg.lastMessageAt], ["out", replied + 640], "our reply was the last word, and its time does not go back");

// 13. C30: someone first mirrored through Zernio keeps their row, so their tags, an AI off and a pause carry over,
// and the chat becomes a native one.
db.contacts.push({ id: "ct-z", dmAccountId: "acc2", externalId: "conv:z1", handle: null, displayName: "casey.sample", lastSeenAt: null });
db.threads.push({ id: "th-z", dmAccountId: "acc2", contactId: "ct-z", source: "zernio", externalId: "z1", status: "open", unread: 0, lastMessageAt: null, lastInboundAt: null, readAt: null, aiOff: true });
const contactsBefore = db.contacts.length;
await deliver([theirs("mid.z1", "hey again", NOW - 5_000, "777")], ME2);
assert.equal(db.contacts.length, contactsBefore, "no second row for the same person");
assert.deepEqual([db.contacts.find((c) => c.id === "ct-z")!.externalId, db.contacts.find((c) => c.id === "ct-z")!.handle], ["777", "casey.sample"], "the mirrored row takes the IGSID");
const tz = db.threads.find((x) => x.id === "th-z")!;
assert.deepEqual([tz.source, tz.aiOff, db.messages.find((m) => m.externalId === "mid.z1")!.threadId], ["native", true, "th-z"], "the chat is native now and AI off carried over");
// Two mirrored rows it could be: neither is taken, a new row is made.
db.contacts.push({ id: "ct-r1", dmAccountId: "acc2", externalId: "conv:r1", handle: null, displayName: "robin.sample" }, { id: "ct-r2", dmAccountId: "acc2", externalId: "conv:r2", handle: null, displayName: "robin.sample" });
db.threads.push({ id: "th-r1", dmAccountId: "acc2", contactId: "ct-r1", source: "zernio" }, { id: "th-r2", dmAccountId: "acc2", contactId: "ct-r2", source: "zernio" });
await deliver([theirs("mid.r1", "hello", NOW - 4_000, "778")], ME2);
assert.deepEqual([db.contacts.find((c) => c.id === "ct-r1")!.externalId, db.contacts.find((c) => c.id === "ct-r2")!.externalId], ["conv:r1", "conv:r2"]);
assert.ok(db.contacts.some((c) => c.externalId === "778" && c.handle === "robin.sample"), "an unsure match makes a new row");

// 14. A message they took back, and what the AI held for it. A reply that was waiting for it is dropped and the
// note about it goes. The message before it gets its turn back: its reply was dropped only because they wrote
// again, so that row is removed, and the worker (which picks a chat whose newest message that is still there has
// no row) writes for it on its next tick.
db.drafts.length = 0;
await deliver([theirs("mid.u0", "Do you deliver?", NOW - 4_000), theirs("mid.u1", "How much is the Urus?", NOW - 3_000), theirs("mid.u2", "for saturday", NOW - 2_000)], ME2);
const oldest = draft({ forExternalId: "mid.u0", status: "discarded", reason: WROTE_AGAIN, note: "Asked about delivery" });
const prior = draft({ forExternalId: "mid.u1", status: "discarded", reason: WROTE_AGAIN, note: "Asked for the Urus rate" });
const reply = draft({ forExternalId: "mid.u2", status: "queued", note: "Wants it Saturday", bubbles: ["Saturday works"], sendAt: new Date(NOW + 40_000) });
const nudge = draft({ forExternalId: "mid.u2#follow1", status: "queued", note: null, sendAt: new Date(NOW + 300_000) });
const said = draft({ forExternalId: "mid.u2#request:1", status: "sent", note: "Wants it Saturday", bubbles: ["Saturday works"] });
await deliver([{ sender: { id: "888" }, recipient: { id: ME2 }, timestamp: NOW, message: { mid: "mid.u2", is_deleted: true } }], ME2);
assert.ok(db.messages.find((m) => m.externalId === "mid.u2")!.unsentAt);
assert.deepEqual([reply.status, reply.reason, reply.note, reply.sendAt], ["discarded", "They took the message back", null, null], "the reply that waited for it is dropped, with its note");
assert.deepEqual([nudge.status, nudge.reason], ["discarded", "They took the message back"], "and so is a follow-up of it");
assert.deepEqual([said.status, said.note, said.bubbles], ["sent", null, ["Saturday works"]], "what was already said stays said, without the note about their message");
assert.equal(db.drafts.includes(prior), false, "the message before it has no row any more, so it is written for again");
assert.deepEqual([db.drafts.includes(oldest), oldest.note], [true, "Asked about delivery"], "only their newest message that is still there, and no other row is touched");
// The same with a like: one that was dropped because they wrote again goes with its turn, so the emoji gets its like after all. One that went out stays.
db.drafts.length = 0;
await deliver([theirs("mid.k1", "\u{1F525}", NOW - 1_500), theirs("mid.k2", "wait", NOW - 1_000)], ME2);
const turn = draft({ forExternalId: "mid.k1", status: "skipped", reason: "No reply needed: an emoji on a story" });
const dropped = draft({ forExternalId: "mid.k1#react", kind: "like", status: "discarded", reason: WROTE_AGAIN });
const tookSecond = () => deliver([{ sender: { id: "888" }, recipient: { id: ME2 }, timestamp: NOW, message: { mid: "mid.k2", is_deleted: true } }], ME2);
await tookSecond();
assert.deepEqual([db.drafts.includes(turn), db.drafts.includes(dropped)], [false, false]);
const wentOut = [draft({ forExternalId: "mid.k1", status: "skipped" }), draft({ forExternalId: "mid.k1#react", kind: "like", status: "sent" })];
await tookSecond();
assert.ok(wentOut.every((d) => db.drafts.includes(d)), "a like that went out is not sent twice");

console.log("dm.check (worker): all checks passed");
