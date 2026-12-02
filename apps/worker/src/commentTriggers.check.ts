// Keyword triggers on X, TikTok and YouTube (J1) with reply safety (L1), the
// worker half, on an in-memory Prisma with Zernio and Google faked:
//  - comments are matched and QUEUED with a random delay inside the rule's
//    bounds, then sent by the drain once due;
//  - X: DM in an existing chat, public reply otherwise, reason recorded;
//  - YouTube: one reply per commenter per video, variants never repeat back to
//    back on a video, several linked videos, a video bound later, overlapping
//    polls and a restart; Zernio first, the channel's own Google connection as
//    fallback;
//  - loop prevention: the channel's own comments and the app's own replies;
//  - the per-hour cap per channel, the YouTube quota (queued until midnight
//    Pacific, quotaExceeded handled the same way), failure kinds and the
//    auto-pause, held-for-review detection (Zernio thread and comments.list);
//  - TikTok public reply; nothing at all for another brand; dry run.
import assert from "node:assert/strict";

process.env.TOKEN_ENCRYPTION_KEY = Buffer.alloc(32, 6).toString("base64");

const { encryptSecret, getPrisma, Prisma } = await import("@toreroflow/db");
const { triggerTemplate, HELD_REASON, pacificDay, pacificMidnightAfter } = await import("@toreroflow/core");
const { env } = await import("./env");
const { pollCommentTriggers, drainCommentReplies, NO_X_CHAT, tiktokDmPath } = await import("./commentTriggers");

type Row = Record<string, any>;
const NOW = new Date("2026-12-02T12:00:00Z");
const LIVE_AT = new Date("2026-12-01T00:00:00Z");
const at = (ms: number) => new Date(NOW.getTime() + ms);
const MIN = 60_000;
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
const quota = new Map<string, Row>();
let n = 0;
let nativeYouTube = true;
const apply = (row: Row, data: Row) => {
  for (const [k, v] of Object.entries(data)) row[k] = v && typeof v === "object" && !(v instanceof Date) && "increment" in (v as Row) ? (row[k] ?? 0) + (v as Row).increment : v;
  return row;
};
function m(row: Row, where: Row = {}): boolean {
  for (const [k, c] of Object.entries(where)) {
    if (c === undefined) continue;
    if (k === "dmAccount") {
      const a = accounts.find((x) => x.id === row.dmAccountId);
      if (!a || !m(a, c)) return false;
      continue;
    }
    const v = row[k];
    if (c === null) {
      if (v != null) return false;
    } else if (c instanceof Date) {
      if (!(v instanceof Date) || v.getTime() !== c.getTime()) return false;
    } else if (typeof c === "object") {
      if ("in" in c && !c.in.includes(v)) return false;
      if ("notIn" in c && c.notIn.includes(v)) return false;
      if ("not" in c && (c.not === null ? v == null : v === c.not)) return false;
      if ("lte" in c && !(v != null && +v <= +c.lte)) return false;
      if ("gte" in c && !(v != null && +v >= +c.gte)) return false;
    } else if (v !== c) return false;
  }
  return true;
}
const joinRun = (r: Row) => {
  const a = rules.find((x) => x.id === r.automationId);
  return { ...r, dmAccount: accounts.find((x) => x.id === r.dmAccountId), automation: a ? { ...a, client: clients[a.clientId], socialAccount: socials[a.socialAccountId] } : null };
};

const prisma = getPrisma() as unknown as Record<string, unknown>;
const fake = (name: string, value: object) => Object.defineProperty(prisma, name, { value, configurable: true });
// K1's landing pages: one for cal-1 (the form link with its tracking), none for the rest.
fake("landingPage", { findFirst: async ({ where }: Row) => (where.calendarPostId === "cal-1" ? { slug: "guide-video" } : null) });
fake("dmAutomation", {
  findMany: async ({ where }: Row) => rules.filter((r) => m(r, where)).map((r) => ({ ...r, client: clients[r.clientId], socialAccount: socials[r.socialAccountId] })),
  update: async ({ where, data }: Row) => apply(rules.find((x) => x.id === where.id)!, data),
});
fake("dmAccount", {
  upsert: async ({ where, create }: Row) => {
    let a = accounts.find((x) => x.socialAccountId === where.socialAccountId);
    if (!a) accounts.push((a = { id: `dm-${where.socialAccountId}`, automationsPausedAt: null, replyHourlyCap: 30, ...create }));
    return a;
  },
});
fake("dmAutomationRun", {
  create: async ({ data }: Row) => {
    if (runs.some((r) => r.dmAccountId === data.dmAccountId && r.eventKey === data.eventKey)) {
      throw new Prisma.PrismaClientKnownRequestError("Unique constraint failed", { code: "P2002", clientVersion: "check" });
    }
    const row = { id: `run${++n}`, test: false, attempts: 0, variant: null, sentAt: null, retryAt: null, checkAt: null, checkedAt: null, messageId: null, replyText: null, failKind: null, createdAt: NOW, ...data };
    runs.push(row);
    return row;
  },
  findFirst: async ({ where, orderBy }: Row) => {
    const list = runs.filter((r) => m(r, where));
    if (orderBy?.sentAt === "desc") list.sort((a, b) => (b.sentAt?.getTime() ?? 0) - (a.sentAt?.getTime() ?? 0));
    return list[0] ?? null;
  },
  findMany: async ({ where, include, take }: Row) => {
    const list = runs.filter((r) => m(r, where)).sort((a, b) => (a.retryAt?.getTime() ?? 0) - (b.retryAt?.getTime() ?? 0)).slice(0, take ?? 1000);
    return include ? list.map(joinRun) : list;
  },
  update: async ({ where, data }: Row) => apply(runs.find((x) => x.id === where.id)!, data),
  updateMany: async ({ where, data }: Row) => ({ count: runs.filter((r) => m(r, where)).map((r) => apply(r, data)).length }),
});
fake("post", {
  findUnique: async ({ where }: Row) => ({ mediaAsset: { draftCopy: { title: `Video ${where.id}` }, originalName: "g.mp4" } }),
});
fake("platformConnection", {
  findUnique: async ({ where }: Row) =>
    nativeYouTube && where.socialAccountId === "sa-yt" ? { status: "active", scopes: ["https://www.googleapis.com/auth/youtube.force-ssl"], refreshTokenEnc: encryptSecret("REFRESH") } : null,
});
fake("youTubeQuotaDay", {
  findUnique: async ({ where }: Row) => quota.get(where.day) ?? null,
  upsert: async ({ where, create, update }: Row) => {
    const q = quota.get(where.day);
    if (q) return apply(q, update);
    quota.set(where.day, { ...create });
    return create;
  },
});

// Google, faked: the token refresh, comments.insert (the YouTube fallback) and comments.list (held check).
const google: Row[] = [];
let ytStatus = "published";
globalThis.fetch = (async (input: string | URL, init?: RequestInit) => {
  const url = String(input);
  const json = (b: object) => new Response(JSON.stringify(b), { status: 200, headers: { "Content-Type": "application/json" } });
  if (url.includes("oauth2.googleapis.com/token")) return json({ access_token: "AT", expires_in: 3600 });
  if (url.startsWith("https://www.googleapis.com/youtube/v3/comments?part=snippet&id=")) return json({ items: ytStatus === "gone" ? [] : [{ snippet: { moderationStatus: ytStatus } }] });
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
  "yt-2": [comment("y4", "Guide.", "fan3")],
  "yt-late": [comment("y5", "GUIDE", "fan4")],
  "yt-fail": [comment("y6", "GUIDE", "fan5")],
  "tt-1": [comment("t1", "GUIDE", "tt-user")],
  "post-dud": [comment("d1", "GUIDE", "u-d")],
};
let replyError: string | null = null;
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
    if (replyError) throw new Error(replyError);
    return { commentId: `reply-${input.commentId}` };
  },
} as never;

const cfg = (platform: "x" | "youtube" | "tiktok", p: Row = {}) => ({ ...triggerTemplate(platform, "comment_link"), keywords: ["GUIDE"], steps: [{ type: "message", text: "Hi {first_name}, here it is", button: null }], ...p });
const rule = (p: Row) => ({ clientId: "tor", status: "live", deletedAt: null, publishedAt: LIVE_AT, createdAt: LIVE_AT, bindStatus: null, boundPostId: null, boundUrl: null, linkedPostId: null, runCount: 0, sentCount: 0, failedCount: 0, replyDelayMinSec: 20, replyDelayMaxSec: 90, autoPauseAfter: 5, consecutiveFailures: 0, autoPausedAt: null, pauseReason: null, delivery: "reply", ...p });
const ytRule = (id: string, post: string, p: Row = {}) => rule({ id, socialAccountId: "sa-yt", platform: "youtube", bindStatus: "bound", boundPostId: post, linkedPostId: `cal-${post}`, boundUrl: `https://youtu.be/${post}`, published: cfg("youtube"), ...p });
const byComment = (id: string) => runs.find((r) => r.commentId === id);
const replies = (postId: string) => calls.filter((c) => c.fn === "replyToComment" && c.postId === postId);
const reset = () => {
  runs = [];
  calls.length = 0;
  accounts = [];
  quota.clear();
  replyError = null;
};

// ---------------------------------------------------------------------------
// 1. X: queued with a random delay, then a DM in the existing chat, a public reply otherwise
// ---------------------------------------------------------------------------
rules = [rule({ id: "r-x", socialAccountId: "sa-x", platform: "x", delivery: "dm", published: cfg("x") }), rule({ id: "r-dx", clientId: "dud", socialAccountId: "sa-dx", platform: "x", delivery: "dm", published: cfg("x") })];
await pollCommentTriggers(zernio, NOW);
for (const id of ["c1", "c2", "c6"]) {
  const r = byComment(id)!;
  assert.equal(r.status, "queued", `${id} waits in the queue`);
  const wait = r.retryAt.getTime() - NOW.getTime();
  assert.ok(wait >= 20_000 && wait <= 90_000, `${id}: the delay is inside 20 to 90 seconds (${wait} ms)`);
}
assert.equal(byComment("c3")?.status, "ignored");
assert.equal(byComment("c4"), undefined, "own comment skipped");
assert.equal(byComment("c5"), undefined, "older than the rule going live");
assert.equal(calls.some((c) => c.fn === "sendMessage" || c.fn === "replyToComment"), false, "nothing goes out on the poll");
assert.equal((await drainCommentReplies(zernio, at(5_000))).sent, 0, "nothing is due before its delay");
await drainCommentReplies(zernio, at(2 * MIN));
assert.equal(byComment("c1")?.status, "sent");
assert.ok(calls.some((c) => c.fn === "sendMessage" && c.conversationId === "conv-1" && c.message === "Hi user_c1, here it is"));
assert.equal(byComment("c2")?.status, "replied");
assert.equal(byComment("c2")?.reason, `Public reply instead: ${NO_X_CHAT}`);
assert.match(byComment("c6")!.reason, /dm-recipient-not-accepting/);
assert.equal(calls.some((c) => c.profileId === "prof-d" || c.postId === "post-dud"), false, "never reads another brand");

// ---------------------------------------------------------------------------
// 2. YouTube: once per commenter per video, several videos, overlapping polls, restart-safe
// ---------------------------------------------------------------------------
reset();
rules = [
  ytRule("r-yt1", "yt-1", { linkedPostId: "cal-1", published: cfg("youtube", { matchMode: "word", steps: [{ type: "message", text: "Get it here {keyword}: {form_link}", button: null }] }) }),
  ytRule("r-yt2", "yt-2", { published: cfg("youtube", { matchMode: "word", steps: [{ type: "message", text: "Here: {video_link}", button: null }] }) }),
  ytRule("r-ytl", "yt-late", { bindStatus: "waiting", boundPostId: null, published: cfg("youtube", { steps: [{ type: "message", text: "Late: {video_link}", button: null }] }) }),
  rule({ id: "r-dyt", clientId: "dud", socialAccountId: "sa-dyt", platform: "youtube", published: cfg("youtube") }),
];
await Promise.all([pollCommentTriggers(zernio, NOW), pollCommentTriggers(zernio, NOW)]);
assert.equal(byComment("y1")?.status, "queued");
assert.equal(byComment("y2")?.status, "repeat", "the same person on the same video gets one reply");
assert.equal(byComment("y2")?.reason, "Already answered this person on this video");
assert.equal(byComment("y3")?.status, "ignored");
assert.equal(byComment("y4")?.status, "queued", "Guide. matches GUIDE (punctuation and case normalised)");
assert.equal(byComment("y5"), undefined, "the waiting video is not read yet");
await drainCommentReplies(zernio, at(2 * MIN));
assert.equal(byComment("y1")?.status, "replied");
assert.deepEqual(
  replies("yt-1").map((c) => [c.commentId, c.message]),
  [["y1", "Get it here GUIDE: https://torerone.com/v/guide-video?kw=GUIDE&utm_source=youtube&utm_medium=comment&utm_campaign=guide-video&utm_content=GUIDE"]],
  "{keyword} and the tracked form link filled",
);
assert.equal(byComment("y1")?.messageId, "reply-y1", "the reply's id is kept (loop prevention, held check)");
assert.equal(replies("yt-2").length, 1, "the second linked video is read as well");
assert.equal(quota.get(pacificDay(at(2 * MIN)))!.units, 100, "two YouTube replies: 100 units");
assert.equal(quota.get(pacificDay(at(2 * MIN)))!.replies, 2);
// The video publishes later and binds; a restart keeps nothing in memory but the rows.
Object.assign(rules[2]!, { bindStatus: "bound", boundPostId: "yt-late", boundUrl: "https://youtu.be/late" });
const sentBefore = calls.filter((c) => c.fn === "replyToComment").length;
await pollCommentTriggers(zernio, at(3 * MIN));
await drainCommentReplies(zernio, at(5 * MIN));
assert.equal(byComment("y5")?.status, "replied", "the later-bound video answers");
assert.equal(calls.filter((c) => c.fn === "replyToComment").length, sentBefore + 1, "only the new comment was answered after the restart");
assert.equal(rules[0]!.sentCount, 1);
assert.equal(accounts.some((a) => a.socialAccountId === "sa-dyt" || a.socialAccountId === "sa-dx"), false);

// ---------------------------------------------------------------------------
// 3. Loop prevention: the app's own replies and the channel's comments are never answered
// ---------------------------------------------------------------------------
COMMENTS["yt-1"]!.push(comment("reply-y1", "GUIDE", "someone"), comment("y7", "Get it here GUIDE: https://torerone.com/v/guide-video?kw=GUIDE&utm_source=youtube&utm_medium=comment&utm_campaign=guide-video&utm_content=GUIDE", "bot-mirror"));
await pollCommentTriggers(zernio, at(6 * MIN));
assert.equal(byComment("reply-y1"), undefined, "a comment that is the app's own reply is skipped");
assert.equal(byComment("y7"), undefined, "the app's own words echoed back are skipped");
COMMENTS["yt-1"]!.splice(3);

// ---------------------------------------------------------------------------
// 4. Rotating variants: never the same one twice in a row on a video
// ---------------------------------------------------------------------------
reset();
const VARS = ["One {first_name}", "Two {first_name}", "Three {first_name}"];
COMMENTS["yt-rot"] = Array.from({ length: 12 }, (_, i) => comment(`v${i}`, "guide", `viewer-${i}`));
rules = [ytRule("r-rot", "yt-rot", { published: cfg("youtube", { publicReplies: VARS }) })];
accounts.push({ id: "dm-sa-yt", socialAccountId: "sa-yt", platform: "youtube", automationsPausedAt: null, replyHourlyCap: 200 });
await pollCommentTriggers(zernio, NOW);
await drainCommentReplies(zernio, at(2 * MIN));
const seq = runs.filter((r) => r.mediaId === "yt-rot" && r.status === "replied").sort((a, b) => a.commentId.localeCompare(b.commentId, "en", { numeric: true }));
assert.equal(seq.length, 12);
const order = replies("yt-rot").map((c) => VARS.findIndex((v) => c.message.startsWith(v.split(" ")[0]!)));
assert.ok(order.every((v) => v >= 0), "each reply is one of the variants");
for (let i = 1; i < order.length; i++) assert.notEqual(order[i], order[i - 1], `variant repeated back to back at ${i}: ${order.join(",")}`);
assert.ok(new Set(order).size > 1, "more than one variant used");

// ---------------------------------------------------------------------------
// 5. Per-hour cap per channel: the rest wait until the hour rolls
// ---------------------------------------------------------------------------
reset();
COMMENTS["yt-cap"] = Array.from({ length: 4 }, (_, i) => comment(`k${i}`, "GUIDE", `capper-${i}`));
rules = [ytRule("r-cap", "yt-cap")];
accounts.push({ id: "dm-sa-yt", socialAccountId: "sa-yt", platform: "youtube", automationsPausedAt: null, replyHourlyCap: 2 });
await pollCommentTriggers(zernio, NOW);
const c1 = await drainCommentReplies(zernio, at(2 * MIN));
assert.equal(c1.sent, 2);
assert.equal(c1.waiting, 2);
const held = runs.filter((r) => r.mediaId === "yt-cap" && r.status === "queued");
assert.equal(held.length, 2);
assert.match(held[0]!.reason, /already posted 2 replies in the last hour/);
assert.equal(held[0]!.retryAt.getTime(), at(2 * MIN + 60 * MIN + 1000).getTime(), "waits until the oldest reply leaves the hour");
assert.equal((await drainCommentReplies(zernio, at(30 * MIN))).sent, 0, "still inside the hour");
assert.equal((await drainCommentReplies(zernio, at(63 * MIN))).sent, 2, "the hour rolled: the rest go out");

// ---------------------------------------------------------------------------
// 6. YouTube quota: over the budget it waits for midnight Pacific; quotaExceeded the same
// ---------------------------------------------------------------------------
reset();
COMMENTS["yt-q"] = [comment("q1", "GUIDE", "quota-1"), comment("q2", "GUIDE", "quota-2")];
rules = [ytRule("r-q", "yt-q")];
quota.set(pacificDay(NOW), { day: pacificDay(NOW), units: 9960, replies: 0 });
await pollCommentTriggers(zernio, NOW);
await drainCommentReplies(zernio, at(2 * MIN));
const reset0 = pacificMidnightAfter(NOW);
assert.equal(reset0.toISOString(), "2026-12-03T08:00:00.000Z", "midnight in Los Angeles (PST) is 08:00 UTC");
for (const id of ["q1", "q2"]) {
  assert.equal(byComment(id)!.status, "queued");
  assert.match(byComment(id)!.reason, /quota is used up/);
  assert.equal(byComment(id)!.retryAt.getTime(), reset0.getTime() + 60_000, "retries a minute after the reset");
}
assert.equal(replies("yt-q").length, 0);
// After the reset (a new Pacific day), the queue drains.
const after = new Date(reset0.getTime() + 2 * MIN);
assert.equal((await drainCommentReplies(zernio, after)).sent, 2);
assert.equal(quota.get(pacificDay(after))!.units, 100);
// quotaExceeded from the API: back in the queue until the next reset, and the day counts as spent.
COMMENTS["yt-q"]!.push(comment("q3", "GUIDE", "quota-3"));
await pollCommentTriggers(zernio, after);
replyError = "YouTube API error 403: The request cannot be completed because you have exceeded your quota. [quotaExceeded]";
nativeYouTube = false;
await drainCommentReplies(zernio, new Date(after.getTime() + 2 * MIN));
assert.equal(byComment("q3")!.status, "queued");
assert.equal(byComment("q3")!.retryAt.getTime(), pacificMidnightAfter(after).getTime() + 60_000);
assert.ok(quota.get(pacificDay(after))!.units >= 10_000, "the day is marked spent");
assert.equal(rules[0]!.consecutiveFailures, 0, "quota is not a failure");
replyError = null;

// ---------------------------------------------------------------------------
// 7. Failures: classified, and the rule pauses itself after N in a row
// ---------------------------------------------------------------------------
reset();
COMMENTS["yt-bad"] = Array.from({ length: 5 }, (_, i) => comment(`b${i}`, "GUIDE", `bad-${i}`));
rules = [ytRule("r-bad", "yt-bad", { autoPauseAfter: 3 })];
accounts.push({ id: "dm-sa-yt", socialAccountId: "sa-yt", platform: "youtube", automationsPausedAt: null, replyHourlyCap: 200 });
await pollCommentTriggers(zernio, NOW);
replyError = "Zernio 400: comment not found, it has been deleted";
const one = runs.find((r) => r.commentId === "b0")!;
one.retryAt = at(MIN);
for (const r of runs.filter((x) => x.commentId !== "b0")) r.retryAt = at(10 * MIN);
await drainCommentReplies(zernio, at(2 * MIN));
assert.equal(byComment("b0")!.failKind, "comment_deleted");
assert.equal(rules[0]!.consecutiveFailures, 0, "a deleted comment is not the rule's fault");
replyError = "Zernio 401: the YouTube token has been revoked, reconnect the account (invalid_grant)";
await drainCommentReplies(zernio, at(11 * MIN));
const kinds = runs.filter((r) => r.mediaId === "yt-bad").map((r) => [r.commentId, r.status, r.failKind]);
assert.deepEqual(kinds.filter((k) => k[2] === "token").length, 3, `three token failures: ${JSON.stringify(kinds)}`);
assert.equal(rules[0]!.status, "paused", "paused after 3 in a row");
assert.ok(rules[0]!.autoPausedAt instanceof Date);
assert.match(rules[0]!.pauseReason, /^Paused after 3 failed replies in a row\. Last one: Reconnect needed/);
const skipped = runs.find((r) => r.mediaId === "yt-bad" && r.status === "skipped");
assert.ok(skipped, "the reply still queued is not sent once paused");
assert.match(skipped!.reason, /paused itself/);
replyError = null;

// ---------------------------------------------------------------------------
// 8. Held for review: a reply with a link is looked at again
// ---------------------------------------------------------------------------
reset();
COMMENTS["yt-1"] = [comment("h1", "GUIDE", "held-fan")];
rules = [ytRule("r-held", "yt-1", { linkedPostId: "cal-1" })];
nativeYouTube = false;
await pollCommentTriggers(zernio, NOW);
await drainCommentReplies(zernio, at(2 * MIN));
const h1 = byComment("h1")!;
assert.equal(h1.status, "replied");
assert.equal(h1.checkAt.getTime(), at(2 * MIN + 12 * MIN).getTime(), "through Zernio: looked at after its 10 minute cache");
// Zernio's thread does not show our reply: held.
await drainCommentReplies(zernio, at(15 * MIN));
assert.equal(h1.status, "needs_approval");
assert.equal(h1.failKind, "held");
assert.equal(h1.reason, HELD_REASON);
assert.equal(quota.get(pacificDay(NOW))!.units, 51, "the reply and the look both count");
// Visible: it stays replied.
COMMENTS["yt-1"] = [comment("h2", "GUIDE", "ok-fan", { replies: [comment("reply-h2", "x", "me", { isOwner: true })] })];
await pollCommentTriggers(zernio, at(20 * MIN));
await drainCommentReplies(zernio, at(22 * MIN));
await drainCommentReplies(zernio, at(40 * MIN));
assert.equal(byComment("h2")!.status, "replied");
assert.ok(byComment("h2")!.checkedAt instanceof Date);
// With the channel's own Google connection: comments.list by id, moderationStatus.
nativeYouTube = true;
ytStatus = "heldForReview";
COMMENTS["yt-1"] = [comment("h3", "GUIDE", "native-fan")];
await pollCommentTriggers(zernio, at(41 * MIN));
await drainCommentReplies(zernio, at(43 * MIN));
assert.equal(byComment("h3")!.checkAt.getTime(), at(43 * MIN + 12 * MIN).getTime());
await drainCommentReplies(zernio, at(60 * MIN));
assert.equal(byComment("h3")!.status, "needs_approval", "moderationStatus heldForReview");
ytStatus = "published";

// YouTube fallback: Zernio fails, the channel's own Google connection replies.
reset();
rules = [ytRule("r-ytf", "yt-fail")];
await pollCommentTriggers(zernio, NOW);
await drainCommentReplies(zernio, at(2 * MIN));
assert.equal(byComment("y6")?.status, "replied");
assert.match(byComment("y6")!.reason, /^Replied through YouTube directly: Zernio said zernio 502/);
assert.deepEqual(google.at(-1), { snippet: { parentId: "y6", textOriginal: "Hi user_y6, here it is" } });

// ---------------------------------------------------------------------------
// 9. TikTok replies; its DM switch says why it is off
// ---------------------------------------------------------------------------
reset();
rules = [rule({ id: "r-tt", socialAccountId: "sa-tt", platform: "tiktok", bindStatus: "bound", boundPostId: "tt-1", linkedPostId: "cal-tt", published: cfg("tiktok") })];
process.env.TIKTOK_COMMENT_TO_MESSAGE = "1";
await pollCommentTriggers(zernio, NOW);
await drainCommentReplies(zernio, at(2 * MIN));
assert.equal(byComment("t1")?.status, "replied");
assert.match(byComment("t1")!.reason, /not built yet/);
assert.equal(replies("tt-1")[0]!.commentId, "t1");
delete process.env.TIKTOK_COMMENT_TO_MESSAGE;
assert.equal(tiktokDmPath(false).on, false);

// ---------------------------------------------------------------------------
// 10. Another brand's queued run is never touched; dry run; no Zernio
// ---------------------------------------------------------------------------
reset();
rules = [rule({ id: "r-dyt", clientId: "dud", socialAccountId: "sa-dyt", platform: "youtube", published: cfg("youtube") })];
accounts.push({ id: "dm-sa-dyt", socialAccountId: "sa-dyt", platform: "youtube", automationsPausedAt: null, replyHourlyCap: 30 });
runs.push({ id: "run-dud", dmAccountId: "dm-sa-dyt", automationId: "r-dyt", eventKey: "comment:d9", status: "queued", retryAt: NOW, test: false, attempts: 0, mediaId: "post-dud", commentId: "d9", text: "GUIDE" });
await drainCommentReplies(zernio, at(2 * MIN));
assert.equal(runs.find((r) => r.id === "run-dud")!.status, "queued", "another brand: skipped, untouched");
assert.equal(calls.length, 0);

reset();
rules = [ytRule("r-dry", "yt-1")];
COMMENTS["yt-1"] = [comment("y1", "GUIDE", "fan")];
Object.assign(env, { DM_AUTOMATIONS_DRY_RUN: true });
await pollCommentTriggers(zernio, NOW);
await drainCommentReplies(zernio, at(2 * MIN));
assert.equal(byComment("y1")?.status, "dry_run");
assert.equal(calls.some((c) => c.fn === "replyToComment"), false);
Object.assign(env, { DM_AUTOMATIONS_DRY_RUN: false });
assert.deepEqual(await pollCommentTriggers(null, NOW), { accounts: 0, comments: 0, answered: 0 });
assert.deepEqual(await drainCommentReplies(null, NOW), { sent: 0, waiting: 0, failed: 0, checked: 0 });

console.log("commentTriggers.check ok");
