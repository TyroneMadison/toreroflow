// The Zernio inbox mirror (TT1), on an in-memory Prisma with Zernio faked:
// TikTok conversations land as threads and contacts with their 48 hour window
// read from the newest messages, a second run over the same list (a restart)
// adds nothing, the API's poll and the worker's pass running at once make one
// row each, a moved thread refreshes its window, and Instagram and Messenger
// mirror exactly as before (no message reads).
import assert from "node:assert/strict";
import { Prisma } from "@prisma/client";
import { setDmNotify } from "./dmEvents";
import { getPrisma } from "./index";
import { pullZernioThreads, tiktokThreadData, tiktokThreadState, type ZernioDmReader, type ZernioDmTarget } from "./zernioDm";

type Row = Record<string, any>;
const events: Row[] = [];
setDmNotify(async (_c, payload) => void events.push(JSON.parse(payload)));
let n = 0;
const db = { accounts: [] as Row[], contacts: [] as Row[], threads: [] as Row[] };
const dup = () => new Prisma.PrismaClientKnownRequestError("Unique constraint failed", { code: "P2002", clientVersion: "check" });
// A race: the next create of this kind finds the row "made by the other sync" first.
let raceOnce: "contact" | "thread" | null = null;

const prisma = getPrisma() as unknown as Record<string, unknown>;
const fake = (name: string, value: object) => Object.defineProperty(prisma, name, { value, configurable: true });
fake("dmAccount", {
  upsert: async ({ where, create }: Row) => {
    const had = db.accounts.find((a) => a.socialAccountId === where.socialAccountId);
    if (had) return had;
    const row = { id: `dm${++n}`, ...create };
    db.accounts.push(row);
    return row;
  },
});
fake("dmContact", {
  upsert: async ({ where, create, update }: Row) => {
    const k = where.dmAccountId_externalId;
    const had = db.contacts.find((c) => c.dmAccountId === k.dmAccountId && c.externalId === k.externalId);
    if (had) return Object.assign(had, Object.fromEntries(Object.entries(update).filter(([, v]) => v !== undefined)));
    const row = { id: `c${++n}`, avatarUrl: null, displayName: null, lastSeenAt: null, ...create };
    db.contacts.push(row);
    if (raceOnce === "contact") {
      raceOnce = null;
      throw dup();
    }
    return row;
  },
  update: async ({ where, data }: Row) => Object.assign(db.contacts.find((c) => c.id === where.id)!, data),
});
fake("dmThread", {
  findMany: async ({ where }: Row) =>
    db.threads
      .filter((t) => t.dmAccountId === where.dmAccountId && where.externalId.in.includes(t.externalId))
      .map((t) => ({ ...t, contact: db.contacts.find((c) => c.id === t.contactId) })),
  upsert: async ({ where, create, update }: Row) => {
    const k = where.dmAccountId_contactId;
    const had = db.threads.find((t) => t.dmAccountId === k.dmAccountId && t.contactId === k.contactId);
    if (had) return Object.assign(had, update);
    const row = { id: `t${++n}`, status: "open", readAt: null, lastInboundAt: null, windowEndsAt: null, ...create };
    db.threads.push(row);
    if (raceOnce === "thread") {
      raceOnce = null;
      throw dup();
    }
    return row;
  },
  update: async ({ where, data }: Row) => Object.assign(db.threads.find((t) => t.id === where.id)!, data),
});

// ---- Zernio, faked: reads only ----
const T0 = new Date("2026-12-02T15:00:00Z");
const ago = (h: number) => new Date(T0.getTime() - h * 3600_000).toISOString();
let lists: Record<string, Row[]> = {};
let pages: Record<string, Row[]> = {};
const reads: string[] = [];
const z: ZernioDmReader = {
  conversations: async (_profile, { accountId }) => (lists[accountId!] ?? []) as never,
  threadPage: async (conversationId) => {
    reads.push(conversationId);
    return { messages: (pages[conversationId] ?? []) as never };
  },
};
const client = { id: "client-dud", providerProfileId: "prof-dud" };
const TT: ZernioDmTarget = { id: "sa-tt", platform: "tiktok", handle: "sample.tiktok", providerAccountId: "z-tt", dmAccount: null };
const IG: ZernioDmTarget = { id: "sa-ig", platform: "instagram", handle: "sample.ig", providerAccountId: "z-ig", dmAccount: null };
const FB: ZernioDmTarget = { id: "sa-fb", platform: "facebook", handle: "samplepage", providerAccountId: "z-fb", dmAccount: null };
const conv = (id: string, who: string, last: string, at: string, unread = 1) => ({
  id,
  participantId: who,
  participantName: `Person ${who}`,
  participantPicture: null,
  lastMessage: last,
  updatedTime: at,
  unreadCount: unread,
});
const msg = (id: string, direction: "incoming" | "outgoing", at: string) => ({ id, direction, createdAt: at, message: "words" });

// 1. State from messages.
const st = tiktokThreadState([msg("a", "incoming", ago(5)), msg("b", "outgoing", ago(4)), msg("c", "incoming", ago(3)), msg("d", "outgoing", ago(2)), msg("e", "outgoing", ago(1))]);
assert.equal(st.lastInboundAt!.toISOString(), ago(3));
assert.equal(st.outSince, 2);
assert.equal(st.lastDirection, "out");
assert.deepEqual(tiktokThreadData(tiktokThreadState([msg("x", "outgoing", ago(1))]), { lastInboundAt: new Date(ago(10)) }).lastInboundAt, new Date(ago(10)), "a page with nothing from them keeps the known time");

// 2. First sync of a TikTok account: threads, contacts, the window, one message read per thread.
lists = {
  "z-tt": [conv("tc1", "p1", "Is the Urus free?", ago(2)), conv("tc2", "p2", "Thanks!", ago(30), 0), conv("tc3", "p3", "Hello", ago(60), 0)],
};
pages = {
  tc1: [msg("m1", "incoming", ago(2))],
  tc2: [msg("m2", "incoming", ago(31)), msg("m3", "outgoing", ago(30))],
  tc3: [msg("m4", "incoming", ago(60))],
};
let warnings = await pullZernioThreads(z, client, [TT]);
assert.deepEqual(warnings, []);
assert.equal(db.accounts.length, 1);
assert.equal(db.accounts[0]!.platform, "tiktok");
assert.equal(db.accounts[0]!.transport, "zernio");
assert.equal(db.threads.length, 3);
assert.equal(db.contacts.length, 3);
const t1 = db.threads.find((t) => t.externalId === "tc1")!;
assert.equal(t1.source, "zernio");
assert.equal(t1.lastDirection, "in");
assert.equal(t1.lastInboundAt.toISOString(), ago(2));
assert.equal(t1.windowEndsAt.toISOString(), new Date(T0.getTime() + 46 * 3600_000).toISOString(), "48 hours from their last message");
assert.equal(t1.unread, 1);
const t2 = db.threads.find((t) => t.externalId === "tc2")!;
assert.equal(t2.lastDirection, "out", "who wrote last comes from the messages on TikTok");
assert.equal(t2.lastInboundAt.toISOString(), ago(31));
assert.equal(db.contacts.find((c) => c.id === t1.contactId)!.displayName, "Person p1");
assert.equal(db.contacts.find((c) => c.id === t1.contactId)!.lastSeenAt.toISOString(), ago(2));
assert.equal(reads.length, 3);
assert.equal(events.length, 3, "each new thread tells open Inboxes");

// 3. A restart, or the next pass over the same list: nothing new, nothing re-read.
const before = JSON.stringify(db);
reads.length = 0;
events.length = 0;
TT.dmAccount = db.accounts[0] as never;
warnings = await pullZernioThreads(z, client, [TT]);
assert.equal(JSON.stringify(db), before, "idempotent: the same rows, the same values");
assert.equal(reads.length, 0, "an unmoved thread is not read again");
assert.equal(events.length, 0);

// 4. The API's poll and the worker's pass at once: the second create of a person loses the race and reads the winner's row.
lists["z-tt"]!.unshift(conv("tc4", "p4", "New here", ago(0.5)));
pages.tc4 = [msg("m5", "incoming", ago(0.5))];
raceOnce = "contact";
await pullZernioThreads(z, client, [TT]);
assert.equal(db.contacts.filter((c) => c.externalId === "p4").length, 1, "one contact per person");
assert.equal(db.threads.filter((t) => t.externalId === "tc4").length, 1, "one thread per conversation");
raceOnce = "thread";
lists["z-tt"]!.unshift(conv("tc5", "p5", "Hi", ago(0.4)));
pages.tc5 = [msg("m6", "incoming", ago(0.4))];
await Promise.all([pullZernioThreads(z, client, [TT]), pullZernioThreads(z, client, [TT])]);
assert.equal(db.threads.filter((t) => t.externalId === "tc5").length, 1, "two passes at once: one thread");
assert.equal(db.contacts.filter((c) => c.externalId === "p5").length, 1);

// 5. They wrote again: the thread moves, its window is read again and refreshed; done reopens.
reads.length = 0;
t1.status = "done";
lists["z-tt"]![lists["z-tt"]!.findIndex((c) => c.id === "tc1")] = conv("tc1", "p1", "And Sunday?", ago(0.1));
pages.tc1 = [msg("m1", "incoming", ago(2)), msg("m7", "outgoing", ago(1)), msg("m8", "incoming", ago(0.1))];
await pullZernioThreads(z, client, [TT]);
assert.deepEqual(reads, ["tc1"], "only the moved thread is read");
assert.equal(t1.lastInboundAt.toISOString(), ago(0.1));
assert.equal(t1.lastDirection, "in");
assert.equal(t1.status, "open");

// 6. Instagram and Messenger through Zernio mirror as before: no message reads, no window on the row.
reads.length = 0;
lists["z-ig"] = [conv("ic1", "q1", "hey", ago(1))];
lists["z-fb"] = [conv("fc1", "r1", "hello", ago(1), 0)];
await pullZernioThreads(z, client, [IG, FB]);
assert.equal(reads.length, 0, "Instagram and Messenger threads are never read by the mirror");
const ig = db.threads.find((t) => t.externalId === "ic1")!;
assert.equal(ig.lastInboundAt, null);
assert.equal(ig.windowEndsAt, null);
assert.equal(ig.lastDirection, "in", "unread words are theirs, as before");
assert.equal(db.threads.find((t) => t.externalId === "fc1")!.lastDirection, null, "nothing guessed, as before");

// 7. A Zernio failure on one account is a warning; the others still sync. No profile: nothing at all.
const broken: ZernioDmReader = { ...z, conversations: async (_p, { accountId }) => (accountId === "z-bad" ? Promise.reject(new Error("401")) : (lists[accountId!] ?? []) as never) };
warnings = await pullZernioThreads(broken, client, [{ ...TT, providerAccountId: "z-bad", handle: "broken" }, TT]);
assert.equal(warnings.length, 1);
assert.match(warnings[0]!, /@broken/);
assert.deepEqual(await pullZernioThreads(z, { id: "x", providerProfileId: null }, [TT]), []);

console.log("zernioDm.check: ok");
