// Keyword triggers on X, TikTok and YouTube (J1), the worker half,
// on an in-memory Prisma with Zernio and Google faked:
//  - YouTube: every matching comment gets one reply (not once per person),
//    across several linked videos, a video bound later, overlapping polls and
//    a restart; Zernio first, the channel's own Google connection as fallback;
//  - TikTok: public reply, the comment-to-message switch says why it is off;
//  - X: DM in an existing chat, public reply otherwise, reason recorded;
//  - nothing at all for another brand; dry run.
import assert from "node:assert/strict";

process.env.TOKEN_ENCRYPTION_KEY = Buffer.alloc(32, 6).toString("base64");

const { encryptSecret, getPrisma, Prisma } = await import("@toreroflow/db");
const { triggerTemplate } = await import("@toreroflow/core");
const { env } = await import("./env");
const { pollCommentTriggers, NO_X_CHAT, tiktokDmPath } = await import("./commentTriggers");

type Row = Record<string, any>;
const NOW = new Date("2026-12-02T12:00:00Z");
const LIVE_AT = new Date("2026-12-01T00:00:00Z");
const clients: Row = { tor: { name: "Torerone", providerProfileId: "prof-t" }, dud: { name: "Dud Rents", providerProfileId: "prof-d" } };
const socials: Row = {
  "sa-x": { providerAccountId: "z-x", handle: "torerone" },
  "sa-yt": { providerAccountId: "z-yt", handle: "torerone" },
  "sa-tt": { providerAccountId: "z-tt", handle: "torerone" },
  "sa-dx": { providerAccountId: "z-dx", handle: "dudrents" },
  "sa-dyt": { providerAccountId: "z-dyt", handle: "dudrents" },
};
let rules: Row[] = [];
let runs: Row[] = [];
let accounts: Row[] = [];
let n = 0;
const inc = (row: Row, data: Row) => {
  for (const [k, v] of Object.entries(data)) row[k] = v && typeof v === "object" && "increment" in (v as Row) ? (row[k] ?? 0) + (v as Row).increment : v;
  return row;
};

const prisma = getPrisma() as unknown as Record<string, unknown>;
const fake = (name: string, value: object) => Object.defineProperty(prisma, name, { value, configurable: true });
// K1's landing pages: none for these videos (the form link stays empty).
fake("landingPage", { findFirst: async () => null });
fake("dmAutomation", {
  findMany: async ({ where }: Row) =>
    rules
      .filter((r) => where.platform.in.includes(r.platform) && r.status === where.status && !r.deletedAt && r.published)
      .map((r) => ({ ...r, client: clients[r.clientId], socialAccount: socials[r.socialAccountId] })),
  update: async ({ where, data }: Row) => inc(rules.find((x) => x.id === where.id)!, data),
});
fake("dmAccount", {
  upsert: async ({ where, create }: Row) => {
    let a = accounts.find((x) => x.socialAccountId === where.socialAccountId);
    if (!a) accounts.push((a = { id: `dm-${where.socialAccountId}`, automationsPausedAt: null, ...create }));
    return a;
  },
});
fake("dmAutomationRun", {
  create: async ({ data }: Row) => {
    if (runs.some((r) => r.dmAccountId === data.dmAccountId && r.eventKey === data.eventKey)) {
      throw new Prisma.PrismaClientKnownRequestError("Unique constraint failed", { code: "P2002", clientVersion: "check" });
    }
    const row = { id: `run${++n}`, test: false, attempts: 0, ...data };
    runs.push(row);
    return row;
  },
  findFirst: async ({ where }: Row) => runs.find((r) => r.automationId === where.automationId && r.contactExternalId === where.contactExternalId && where.status.in.includes(r.status) && r.id !== where.id.not) ?? null,
  update: async ({ where, data }: Row) => inc(runs.find((x) => x.id === where.id)!, data),
});
fake("post", {
  findUnique: async ({ where }: Row) => ({ mediaAsset: { draftCopy: { title: `Video ${where.id}` }, originalName: "g.mp4" } }),
});
fake("platformConnection", {
  findUnique: async ({ where }: Row) =>
    where.socialAccountId === "sa-yt" ? { status: "active", scopes: ["https://www.googleapis.com/auth/youtube.force-ssl"], refreshTokenEnc: encryptSecret("REFRESH") } : null,
});

// Google, faked: the token refresh and comments.insert (the YouTube fallback).
const google: Row[] = [];
globalThis.fetch = (async (input: string | URL, init?: RequestInit) => {
  const url = String(input);
  const json = (b: object) => new Response(JSON.stringify(b), { status: 200, headers: { "Content-Type": "application/json" } });
  if (url.includes("oauth2.googleapis.com/token")) return json({ access_token: "AT", expires_in: 3600 });
  if (url.startsWith("https://www.googleapis.com/youtube/v3/comments")) {
    google.push(JSON.parse(String(init?.body)));
    return json({ id: "yt-native-1" });
  }
  throw new Error(`unexpected fetch ${url}`);
}) as typeof fetch;
Object.assign(env, { GOOGLE_CLIENT_ID: "cid", GOOGLE_CLIENT_SECRET: "csecret" });

const calls: Row[] = [];
const comment = (id: string, message: string, authorId: string | null, p: Row = {}) => ({
  id, authorId, message, createdTime: "2026-12-02T10:00:00Z", username: `user_${id}`, name: `Sam ${id}`, picture: null, isOwner: false, likeCount: 0, canReply: true, canDelete: false, canHide: false, isHidden: false, replies: [], ...p,
});
const COMMENTS: Record<string, Row[]> = {
  "post-1": [
    comment("c1", "GUIDE please", "u-chat"),
    comment("c2", "guide!!", "u-nochat"),
    comment("c3", "love this", "u-chat"),
    comment("c4", "GUIDE", "u-me", { isOwner: true }),
    comment("c5", "GUIDE", "u-old", { createdTime: "2026-11-20T10:00:00Z" }),
    comment("c6", "GUIDE now", "u-refuses"),
  ],
  "yt-1": [comment("y1", "GUIDE", "fan"), comment("y2", "guide again pls", "fan"), comment("y3", "nice", "fan2")],
  "yt-2": [comment("y4", "GUIDE", "fan3")],
  "yt-late": [comment("y5", "GUIDE", "fan4")],
  "yt-fail": [comment("y6", "GUIDE", "fan5")],
  "tt-1": [comment("t1", "GUIDE", "tt-user")],
  "post-dud": [comment("d1", "GUIDE", "u-d")],
};
const zernio = {
  commentedPosts: async (profileId: string, opts: Row) => {
    calls.push({ fn: "commentedPosts", profileId, platform: opts.platform });
    if (profileId !== "prof-t") return [{ id: "post-dud", accountId: "z-dx" }];
    if (opts.platform === "twitter") return [{ id: "post-1", accountId: "z-x" }, { id: "post-other", accountId: "z-other" }];
    return [];
  },
  postComments: async (postId: string) => {
    calls.push({ fn: "postComments", postId });
    return COMMENTS[postId] ?? [];
  },
  conversations: async (profileId: string) => {
    calls.push({ fn: "conversations", profileId });
    return [{ id: "conv-1", participantId: "u-chat" }, { id: "conv-2", participantId: "u-refuses" }];
  },
  sendMessage: async (conversationId: string, input: Row) => {
    calls.push({ fn: "sendMessage", conversationId, ...input });
    if (conversationId === "conv-2") throw new Error("dm-recipient-not-accepting");
  },
  replyToComment: async (postId: string, input: Row) => {
    calls.push({ fn: "replyToComment", postId, ...input });
    if (postId === "yt-fail") throw new Error("zernio 502");
  },
} as never;

const cfg = (platform: "x" | "youtube" | "tiktok", p: Row = {}) => ({ ...triggerTemplate(platform, "comment_link"), keywords: ["GUIDE"], steps: [{ type: "message", text: "Hi {first_name}, here it is", button: null }], ...p });
const rule = (p: Row) => ({ clientId: "tor", status: "live", deletedAt: null, publishedAt: LIVE_AT, createdAt: LIVE_AT, bindStatus: null, boundPostId: null, boundUrl: null, linkedPostId: null, runCount: 0, sentCount: 0, failedCount: 0, ...p });
const byComment = (id: string) => runs.find((r) => r.commentId === id);
const replies = (postId: string) => calls.filter((c) => c.fn === "replyToComment" && c.postId === postId);

// ---------------------------------------------------------------------------
// 1. X: DM in the existing chat, public reply otherwise (with the reason)
// ---------------------------------------------------------------------------
rules = [rule({ id: "r-x", socialAccountId: "sa-x", platform: "x", published: cfg("x") }), rule({ id: "r-dx", clientId: "dud", socialAccountId: "sa-dx", platform: "x", published: cfg("x") })];
await pollCommentTriggers(zernio, NOW);
assert.equal(byComment("c1")?.status, "sent");
assert.ok(calls.some((c) => c.fn === "sendMessage" && c.conversationId === "conv-1" && c.message === "Hi Sam, here it is"));
assert.equal(byComment("c2")?.status, "replied");
assert.equal(byComment("c2")?.reason, `Public reply instead: ${NO_X_CHAT}`);
assert.equal(byComment("c3")?.status, "ignored");
assert.equal(byComment("c4"), undefined, "own comment skipped");
assert.equal(byComment("c5"), undefined, "older than the rule going live");
assert.match(byComment("c6")!.reason, /dm-recipient-not-accepting/);

// ---------------------------------------------------------------------------
// 2. YouTube: every matching comment, several videos, once each, restart-safe
// ---------------------------------------------------------------------------
runs = [];
calls.length = 0;
rules = [
  rule({ id: "r-yt1", socialAccountId: "sa-yt", platform: "youtube", delivery: "reply", bindStatus: "bound", boundPostId: "yt-1", linkedPostId: "cal-1", boundUrl: "https://youtu.be/1", published: cfg("youtube", { steps: [{ type: "message", text: "Get it here: {video_link}", button: null }] }) }),
  rule({ id: "r-yt2", socialAccountId: "sa-yt", platform: "youtube", delivery: "reply", bindStatus: "bound", boundPostId: "yt-2", linkedPostId: "cal-2", boundUrl: "https://youtu.be/2", published: cfg("youtube", { steps: [{ type: "message", text: "Here: {video_link}", button: null }] }) }),
  rule({ id: "r-ytl", socialAccountId: "sa-yt", platform: "youtube", delivery: "reply", bindStatus: "waiting", boundPostId: null, linkedPostId: "cal-late", published: cfg("youtube", { steps: [{ type: "message", text: "Late: {video_link}", button: null }] }) }),
  rule({ id: "r-dyt", clientId: "dud", socialAccountId: "sa-dyt", platform: "youtube", delivery: "reply", published: cfg("youtube") }),
];
// Two overlapping polls at once: each comment still answered exactly once.
await Promise.all([pollCommentTriggers(zernio, NOW), pollCommentTriggers(zernio, NOW)]);
assert.equal(byComment("y1")?.status, "replied");
assert.equal(byComment("y2")?.status, "replied", "the same person's second keyword comment is answered too");
assert.equal(byComment("y3")?.status, "ignored");
assert.equal(byComment("y4")?.status, "replied", "the second linked video is read as well");
assert.deepEqual(replies("yt-1").map((c) => [c.commentId, c.message]).sort(), [["y1", "Get it here: https://youtu.be/1"], ["y2", "Get it here: https://youtu.be/1"]]);
assert.equal(replies("yt-2").length, 1);
assert.equal(byComment("y5"), undefined, "the waiting video is not read yet");
assert.equal(calls.some((c) => c.postId === "yt-late"), false);
// The video publishes later and binds: its comments are answered from the next pass.
rules[2]!.bindStatus = "bound";
rules[2]!.boundPostId = "yt-late";
rules[2]!.boundUrl = "https://youtu.be/late";
// A restart: nothing in memory survives, only the run rows.
const sentBefore = calls.filter((c) => c.fn === "replyToComment").length;
await pollCommentTriggers(zernio, NOW);
assert.equal(byComment("y5")?.status, "replied", "the later-bound video answers");
assert.equal(calls.filter((c) => c.fn === "replyToComment").length, sentBefore + 1, "only the new comment was answered after the restart");
assert.equal(rules[0]!.sentCount, 2);
assert.equal(calls.some((c) => c.profileId === "prof-d" || c.postId === "post-dud"), false, "never reads another brand");
assert.equal(accounts.some((a) => a.socialAccountId === "sa-dyt" || a.socialAccountId === "sa-dx"), false);

// YouTube fallback: Zernio fails, the channel's own Google connection replies.
rules = [rule({ id: "r-ytf", socialAccountId: "sa-yt", platform: "youtube", delivery: "reply", bindStatus: "bound", boundPostId: "yt-fail", linkedPostId: "cal-f", boundUrl: "https://youtu.be/f", published: cfg("youtube") })];
await pollCommentTriggers(zernio, NOW);
assert.equal(byComment("y6")?.status, "replied");
assert.match(byComment("y6")!.reason, /^Replied through YouTube directly: Zernio said zernio 502/);
assert.deepEqual(google.at(-1), { snippet: { parentId: "y6", textOriginal: "Hi Sam, here it is" } });

// ---------------------------------------------------------------------------
// 3. TikTok replies; its DM switch says why it is off
// ---------------------------------------------------------------------------
rules = [
  rule({ id: "r-tt", socialAccountId: "sa-tt", platform: "tiktok", delivery: "reply", bindStatus: "bound", boundPostId: "tt-1", linkedPostId: "cal-tt", published: cfg("tiktok") }),
];
process.env.TIKTOK_COMMENT_TO_MESSAGE = "1";
await pollCommentTriggers(zernio, NOW);
assert.equal(byComment("t1")?.status, "replied");
assert.match(byComment("t1")!.reason, /not built yet/);
assert.equal(replies("tt-1")[0]!.commentId, "t1");
delete process.env.TIKTOK_COMMENT_TO_MESSAGE;
assert.equal(tiktokDmPath(false).on, false);

// ---------------------------------------------------------------------------
// 4. Dry run and no Zernio
// ---------------------------------------------------------------------------
runs = [];
calls.length = 0;
rules = [rule({ id: "r-dry", socialAccountId: "sa-yt", platform: "youtube", delivery: "reply", bindStatus: "bound", boundPostId: "yt-1", linkedPostId: "c", published: cfg("youtube") })];
Object.assign(env, { DM_AUTOMATIONS_DRY_RUN: true });
await pollCommentTriggers(zernio, NOW);
assert.equal(byComment("y1")?.status, "dry_run");
assert.equal(calls.some((c) => c.fn === "replyToComment"), false);
Object.assign(env, { DM_AUTOMATIONS_DRY_RUN: false });
assert.deepEqual(await pollCommentTriggers(null, NOW), { accounts: 0, comments: 0, answered: 0 });

console.log("commentTriggers.check ok");
