// LinkedIn (J2), the worker half, on an in-memory Prisma with Zernio faked:
//  - posts made by hand: a sure match is tagged on its calendar video, two
//    equally likely videos wait for a confirm, nothing near is left alone,
//    Toreroflow's own posts and images are skipped, a video scheduled to
//    LinkedIn is never a candidate, and a second pass changes nothing;
//  - per-video numbers: every LinkedIn post on a calendar video is read once
//    a day into PostMetric and the stored video row Measure reads;
//  - nothing at all is read or written for another brand.
import assert from "node:assert/strict";

const { getPrisma, Prisma } = await import("@toreroflow/db");
const { ZernioError } = await import("@toreroflow/publishers");
const { detectLinkedInUploads, syncLinkedInAnalytics } = await import("./linkedin");

type Row = Record<string, any>;
const NOW = new Date("2026-12-03T12:00:00Z");
const d = (day: number, h = 15) => new Date(Date.UTC(2026, 11, day, h));
const CLIENTS: Row = { tor: { name: "Torerone" }, dud: { name: "Dud Rents" } };
const SOCIALS: Row[] = [
  { id: "sa-li", clientId: "tor", platform: "linkedin", providerAccountId: "z-li", status: "connected", tokensEncrypted: "provider:zernio", deletedAt: null },
  { id: "sa-dli", clientId: "dud", platform: "linkedin", providerAccountId: "z-dli", status: "connected", tokensEncrypted: "provider:zernio", deletedAt: null },
];
const asset = (title: string, durationSec: number | null = 42) => ({ draftCopy: { name: title }, originalName: "v.mp4", durationSec, kind: "video" });
const POSTS: Row[] = [
  { id: "p-guide", clientId: "tor", deletedAt: null, mediaAsset: asset("Free starter guide for new creators") },
  { id: "p-studio", clientId: "tor", deletedAt: null, mediaAsset: asset("Studio tour of the new space", 90) },
  { id: "p-twinA", clientId: "tor", deletedAt: null, mediaAsset: asset("Morning routine for creators", null) },
  { id: "p-twinB", clientId: "tor", deletedAt: null, mediaAsset: asset("Morning routine for creators", null) },
  { id: "p-sched", clientId: "tor", deletedAt: null, mediaAsset: asset("Launch day recap video", 30) },
  { id: "p-dud", clientId: "dud", deletedAt: null, mediaAsset: asset("Free starter guide for new creators") },
];
let n = 0;
let TARGETS: Row[] = [];
let MANUAL: Row[] = [];
let METRICS: Row[] = [];
let VIDEOS: Row[] = [];
let VMETRICS: Row[] = [];
const reset = () => {
  TARGETS = [
    { id: "t-guide-ig", postId: "p-guide", socialAccountId: "sa-ig", platform: "instagram", status: "posted", caption: "Comment GUIDE below for the free starter guide", scheduledAt: d(1), publishedAt: d(1), platformPostId: "ig1", remoteUrl: null, options: null },
    { id: "t-studio-tt", postId: "p-studio", socialAccountId: "sa-tt", platform: "tiktok", status: "posted", caption: "A walk through the studio", scheduledAt: d(1), publishedAt: d(1), platformPostId: "tt1", remoteUrl: null, options: null },
    { id: "t-twinA", postId: "p-twinA", socialAccountId: "sa-ig", platform: "instagram", status: "posted", caption: "", scheduledAt: d(1), publishedAt: d(1), platformPostId: "ig2", remoteUrl: null, options: null },
    { id: "t-twinB", postId: "p-twinB", socialAccountId: "sa-ig", platform: "instagram", status: "posted", caption: "", scheduledAt: d(1), publishedAt: d(1), platformPostId: "ig3", remoteUrl: null, options: null },
    { id: "t-sched-li", postId: "p-sched", socialAccountId: "sa-li", platform: "linkedin", status: "scheduled", caption: "Launch day recap", scheduledAt: d(4), publishedAt: null, platformPostId: null, remoteUrl: null, options: null },
    // Published by Toreroflow itself: confirm stored LinkedIn's id.
    { id: "t-ours-li", postId: "p-studio", socialAccountId: "sa-li", platform: "linkedin", status: "posted", caption: "", scheduledAt: d(1), publishedAt: d(1, 16), platformPostId: "urn:li:share:9000", remoteUrl: "https://www.linkedin.com/feed/update/urn:li:share:9000/", options: null },
    { id: "t-dud-li", postId: "p-dud", socialAccountId: "sa-dli", platform: "linkedin", status: "posted", caption: "", scheduledAt: d(1), publishedAt: d(1), platformPostId: "urn:li:share:5555", remoteUrl: null, options: null },
  ];
  MANUAL = [];
  METRICS = [];
  VIDEOS = [];
  VMETRICS = [];
};
reset();

const inRange = (v: Date | null, c: Row | undefined) => !c || (v != null && (!c.gte || v >= c.gte) && (!c.lte || v <= c.lte));
const prisma = getPrisma() as unknown as Record<string, unknown>;
const fake = (name: string, value: object) => Object.defineProperty(prisma, name, { value, configurable: true });
fake("socialAccount", {
  findMany: async ({ where }: Row) =>
    SOCIALS.filter((s) => s.platform === where.platform && s.status === where.status && s.tokensEncrypted === where.tokensEncrypted).map((s) => ({ ...s, client: CLIENTS[s.clientId] })),
});
fake("client", { findUnique: async ({ where }: Row) => CLIENTS[where.id] ?? null });
fake("linkedInManualPost", {
  findUnique: async ({ where }: Row) => MANUAL.find((m) => m.socialAccountId === where.socialAccountId_linkedinPostId.socialAccountId && m.linkedinPostId === where.socialAccountId_linkedinPostId.linkedinPostId) ?? null,
  create: async ({ data }: Row) => {
    if (MANUAL.some((m) => m.socialAccountId === data.socialAccountId && m.linkedinPostId === data.linkedinPostId))
      throw new Prisma.PrismaClientKnownRequestError("dup", { code: "P2002", clientVersion: "x" });
    const row = { id: `m${++n}`, ...data };
    MANUAL.push(row);
    return row;
  },
});
fake("post", {
  findMany: async ({ where }: Row) => {
    const or = where.targets.some.OR as Row[];
    return POSTS.filter((p) => p.clientId === where.clientId && !p.deletedAt)
      .map((p) => ({ ...p, targets: TARGETS.filter((t) => t.postId === p.id) }))
      .filter((p) => p.targets.some((t: Row) => or.some((c) => (c.scheduledAt && inRange(t.scheduledAt, c.scheduledAt)) || (c.publishedAt && inRange(t.publishedAt, c.publishedAt)))));
  },
  findFirst: async ({ where, select }: Row) => {
    const p = POSTS.find((x) => x.id === where.id && x.clientId === where.clientId && !x.deletedAt);
    if (!p) return null;
    const sa = select.targets.where.socialAccountId;
    return { id: p.id, targets: TARGETS.filter((t) => t.postId === p.id && t.socialAccountId === sa) };
  },
});
fake("postTarget", {
  findFirst: async ({ where }: Row) => TARGETS.find((t) => t.socialAccountId === where.socialAccountId && t.platformPostId === where.platformPostId) ?? null,
  findMany: async ({ where, take }: Row) =>
    TARGETS.filter((t) => t.socialAccountId === where.socialAccountId && t.status === where.status && t.platformPostId != null && inRange(t.publishedAt, where.publishedAt))
      .sort((a, b) => b.publishedAt - a.publishedAt)
      .slice(0, take)
      .map((t) => ({ ...t, post: { mediaAsset: POSTS.find((p) => p.id === t.postId)!.mediaAsset } })),
  update: async ({ where, data }: Row) => Object.assign(TARGETS.find((t) => t.id === where.id)!, data),
  create: async ({ data }: Row) => {
    const row = { id: `t${++n}`, ...data };
    TARGETS.push(row);
    return row;
  },
});
fake("postMetric", {
  findFirst: async ({ where }: Row) => METRICS.find((m) => m.postTargetId === where.postTargetId && m.capturedAt >= where.capturedAt.gte) ?? null,
  update: async ({ where, data }: Row) => Object.assign(METRICS.find((m) => m.id === where.id)!, data),
  create: async ({ data }: Row) => {
    const row = { id: `pm${++n}`, ...data };
    METRICS.push(row);
    return row;
  },
});
fake("externalVideo", {
  upsert: async ({ where, create, update }: Row) => {
    const k = where.socialAccountId_platformVideoId;
    let v = VIDEOS.find((x) => x.socialAccountId === k.socialAccountId && x.platformVideoId === k.platformVideoId);
    if (v) Object.assign(v, update);
    else VIDEOS.push((v = { id: `ev${++n}`, ...create }));
    return v;
  },
});
fake("externalVideoMetric", {
  upsert: async ({ where, create, update }: Row) => {
    const k = where.externalVideoId_capturedOn;
    let v = VMETRICS.find((x) => x.externalVideoId === k.externalVideoId && +x.capturedOn === +k.capturedOn);
    if (v) Object.assign(v, update);
    else VMETRICS.push((v = { ...create }));
    return v;
  },
});

// ---- Zernio, faked: what each account lists, and the numbers per urn ----
const listed: string[] = [];
const ext = (id: string, content: string, at: Date, extra: Row = {}) => ({ platform: "linkedin", platformPostId: id, url: `https://www.linkedin.com/feed/update/${id}/`, content, publishedAt: at.toISOString(), mediaType: "video", durationSec: null, ...extra });
const zernio = {
  externalPosts: async (accountId: string) => {
    listed.push(accountId);
    if (accountId !== "z-li") return [ext("urn:li:share:6666", "Free starter guide for new creators", d(2))];
    return [
      ext("urn:li:share:7401", "Free starter guide for new creators. Comment GUIDE below!", d(2), { durationSec: 42 }),
      ext("urn:li:share:7402", "Morning routine for creators", d(2)),
      ext("urn:li:share:7403", "Car meet vlog with the crew", d(2)),
      ext("urn:li:share:9000", "Studio tour of the new space", d(1, 16)),
      ext("urn:li:share:7404", "Studio tour of the new space", d(2), { mediaType: "image" }),
      ext("urn:li:share:7405", "Launch day recap video", d(2)),
    ];
  },
};

// ---- detector ----
const first = await detectLinkedInUploads(zernio);
assert.deepEqual(listed, ["z-li"], "only Torerone's LinkedIn is listed; Dud Rents is never read");
assert.deepEqual(first, { seen: 4, matched: 1, confirm: 1 }, "ours and the image skipped; four new videos looked at");
const tagged = TARGETS.find((t) => t.platformPostId === "urn:li:share:7401")!;
assert.ok(tagged, "the sure match is tagged");
assert.equal(tagged.postId, "p-guide", "on the right calendar video");
assert.equal(tagged.platform, "linkedin");
assert.equal(tagged.status, "posted");
assert.equal(tagged.socialAccountId, "sa-li");
assert.equal(tagged.remoteUrl, "https://www.linkedin.com/feed/update/urn:li:share:7401/");
assert.deepEqual(tagged.options, { linkedinManual: true }, "marked as made by hand, never published by the worker");
const matched = MANUAL.find((m) => m.linkedinPostId === "urn:li:share:7401")!;
assert.equal(matched.status, "matched");
assert.equal(matched.postTargetId, tagged.id);
const waiting = MANUAL.find((m) => m.linkedinPostId === "urn:li:share:7402")!;
assert.equal(waiting.status, "needs_confirm", "two equally likely videos: Tyrone decides");
assert.equal(waiting.calendarPostId, null);
assert.equal(waiting.postTargetId, null, "nothing tagged for a close call");
assert.deepEqual(waiting.candidates.map((c: Row) => c.postId).sort(), ["p-twinA", "p-twinB"]);
assert.equal(MANUAL.some((m) => m.linkedinPostId === "urn:li:share:7403"), false, "no match: ignored");
assert.equal(MANUAL.some((m) => m.linkedinPostId === "urn:li:share:9000"), false, "Toreroflow's own post is not a manual upload");
assert.equal(MANUAL.some((m) => m.linkedinPostId === "urn:li:share:7404"), false, "an image is not a video");
assert.equal(MANUAL.some((m) => m.linkedinPostId === "urn:li:share:7405"), false, "a video scheduled to LinkedIn from Toreroflow is never a candidate");
assert.equal(TARGETS.find((t) => t.id === "t-sched-li")!.status, "scheduled", "and its scheduled post is untouched");
assert.equal(TARGETS.filter((t) => t.socialAccountId === "sa-dli").length, 1, "nothing written for Dud Rents");

// Second pass: deduped by post id, nothing new.
const before = { targets: TARGETS.length, manual: MANUAL.length };
const second = await detectLinkedInUploads(zernio);
assert.deepEqual(second, { seen: 2, matched: 0, confirm: 0 }, "only the two with no match are looked at again");
assert.deepEqual({ targets: TARGETS.length, manual: MANUAL.length }, before, "idempotent");
assert.deepEqual(await detectLinkedInUploads(null), { seen: 0, matched: 0, confirm: 0 }, "no Zernio, nothing");

// ---- per-video numbers ----
const reads: string[] = [];
const numbers = {
  linkedinPostAnalytics: async (accountId: string, urn: string) => {
    reads.push(`${accountId}|${urn}`);
    return { analytics: { impressions: 1200, reach: 800, likes: 40, comments: 6, shares: 2, saves: 3, clicks: 9, views: urn.endsWith("7401") ? 650 : 210, engagementRate: 5 }, lastUpdated: "2026-12-03T10:00:00Z", accountType: "personal" };
  },
};
const sync1 = await syncLinkedInAnalytics(numbers, NOW);
assert.deepEqual(sync1, { read: 2, failed: 0 });
assert.deepEqual(reads.sort(), ["z-li|urn:li:share:7401", "z-li|urn:li:share:9000"], "both LinkedIn posts read; Dud Rents never");
const m7401 = METRICS.find((m) => m.postTargetId === tagged.id)!;
assert.deepEqual({ views: m7401.views, likes: m7401.likes, comments: m7401.comments, shares: m7401.shares, saves: m7401.saves }, { views: 650, likes: 40, comments: 6, shares: 2, saves: 3 });
const row = VIDEOS.find((v) => v.platformVideoId === "urn:li:share:7401")!;
assert.equal(row.platform, "linkedin");
assert.equal(row.socialAccountId, "sa-li");
assert.equal(row.title, "Free starter guide for new creators", "titled like the calendar video");
assert.equal(row.views, 650, "video views, not impressions");
assert.equal(row.impressions, 1200);
assert.equal(row.reach, 800);
assert.equal(row.clicks, 9);
assert.equal(row.avgWatchSec, null, "no watch time on LinkedIn");
assert.equal(VMETRICS.length, 2, "one day row per video");
await syncLinkedInAnalytics(numbers, NOW);
assert.equal(METRICS.length, 2, "same day: updated, not duplicated");
assert.equal(VMETRICS.length, 2);

// A missing grant stops the account's pass instead of failing every post.
let calls = 0;
const denied = await syncLinkedInAnalytics({
  linkedinPostAnalytics: async () => {
    calls++;
    throw new ZernioError(403, "missing_scope", "missing_scope");
  },
}, NOW);
assert.deepEqual(denied, { read: 0, failed: 1 });
assert.equal(calls, 1);

// ---- L3 item 21: the weekly snapshot (Torerone only, one per post per week) ----
const { snapshotLinkedInMetrics, uploadIds } = await import("./linkedin");
let SNAPS: Row[] = [];
fake("linkedInMetricSnapshot", {
  findMany: async ({ where }: Row) => SNAPS.filter((s) => s.socialAccountId === where.socialAccountId && +s.weekOf === +where.weekOf),
  findFirst: async ({ where }: Row) => SNAPS.filter((s) => s.postTargetId === where.postTargetId).sort((x, y) => y.capturedAt - x.capturedAt)[0] ?? null,
  create: async ({ data }: Row) => {
    if (SNAPS.some((s) => s.postTargetId === data.postTargetId && +s.weekOf === +data.weekOf))
      throw new Prisma.PrismaClientKnownRequestError("dup", { code: "P2002", clientVersion: "x" });
    const row = { id: `ls${++n}`, ...data };
    SNAPS.push(row);
    return row;
  },
});
const snapReads: string[] = [];
let snapAnswer: Row = { impressions: 1200, reach: 800, likes: 40, comments: 6, shares: 2, clicks: 9, views: 650 };
const snapZ = {
  linkedinPostAnalytics: async (accountId: string, urn: string) => {
    snapReads.push(`${accountId}|${urn}`);
    return { analytics: snapAnswer, lastUpdated: null, accountType: "personal" };
  },
};
const week1 = await snapshotLinkedInMetrics(snapZ, NOW);
assert.deepEqual(week1, { taken: 2, kept: 0, skipped: 0, failed: 0 }, "both of Torerone's LinkedIn posts snapshotted (the backfill run)");
assert.deepEqual(snapReads.sort(), ["z-li|urn:li:share:7401", "z-li|urn:li:share:9000"], "Dud Rents' LinkedIn is never read");
assert.equal(SNAPS.some((s) => s.clientId === "dud"), false, "and nothing is written for it");
const s7401 = SNAPS.find((s) => s.platformPostId === "urn:li:share:7401")!;
assert.deepEqual(
  { views: s7401.views, impressions: s7401.impressions, membersReached: s7401.membersReached, reactions: s7401.reactions, comments: s7401.comments, reposts: s7401.reposts, clicks: s7401.clicks, watchTimeSec: s7401.watchTimeSec },
  { views: 650, impressions: 1200, membersReached: 800, reactions: 40, comments: 6, reposts: 2, clicks: 9, watchTimeSec: null },
  "typed columns",
);
assert.equal(s7401.weekOf.toISOString(), "2026-11-30T00:00:00.000Z", "Monday of the week");
assert.equal(s7401.postUrn, "urn:li:share:7401");
assert.equal(s7401.title, "Free starter guide for new creators", "titled like the calendar video, kept with the history");
assert.deepEqual(s7401.metrics, snapAnswer, "what Zernio sent, as JSON");
snapReads.length = 0;
const again = await snapshotLinkedInMetrics(snapZ, new Date(NOW.getTime() + 2 * 86_400_000));
assert.deepEqual(again, { taken: 0, kept: 0, skipped: 2, failed: 0 }, "the Monday cron in the same week changes nothing (idempotent per week)");
assert.equal(snapReads.length, 0, "and reads nothing");
snapAnswer = { impressions: 0, views: 0 };
const later = await snapshotLinkedInMetrics(snapZ, new Date("2027-06-14T05:00:00Z"));
assert.deepEqual(later, { taken: 0, kept: 2, skipped: 0, failed: 0 }, "past LinkedIn's history the read comes back empty: the numbers already kept are not buried");
assert.equal(SNAPS.length, 2);
snapAnswer = { impressions: 1500, views: 700 };
const next = await snapshotLinkedInMetrics(snapZ, new Date("2026-12-07T05:00:00Z"));
assert.equal(next.taken, 2, "a new week, a new row each");
assert.equal(SNAPS.length, 4);
let snapCalls = 0;
const deniedSnap = await snapshotLinkedInMetrics({ linkedinPostAnalytics: async () => (snapCalls++, Promise.reject(new ZernioError(402, "analytics_addon_required", "x"))) }, new Date("2026-12-14T05:00:00Z"));
assert.deepEqual([deniedSnap.failed, snapCalls], [1, 1], "no analytics access stops the account's pass");
assert.deepEqual(await snapshotLinkedInMetrics(null, NOW), { taken: 0, kept: 0, skipped: 0, failed: 0 }, "no Zernio, nothing");

// ---- L3 item 21: the urn kept from the upload's own answer ----
const entry = (platform: string, accountId: string | null, platformPostId: string | null, url: string | null = null) => ({ platform, accountId, status: "published", error: null, url, platformPostId });
assert.deepEqual(uploadIds([entry("linkedin", "z-li", "urn:li:share:7700", "https://www.linkedin.com/feed/update/urn:li:share:7700/")], "z-li"), { platformPostId: "urn:li:share:7700", remoteUrl: "https://www.linkedin.com/feed/update/urn:li:share:7700/" });
assert.deepEqual(uploadIds([entry("linkedin", "z-li", "urn:li:share:7701")], "z-li"), { platformPostId: "urn:li:share:7701" }, "no link yet: the id alone");
assert.equal(uploadIds([entry("linkedin", "z-li", null)], "z-li"), null, "not up yet: the confirm pass fills it in");
assert.equal(uploadIds(undefined, "z-li"), null);
assert.equal(uploadIds([entry("youtube", "z-yt", "abc")], "z-li"), null, "only LinkedIn's");
assert.equal(uploadIds([entry("linkedin", "z-a", "urn:li:share:1"), entry("linkedin", "z-li", "urn:li:share:2")], "z-li")!.platformPostId, "urn:li:share:2", "two LinkedIn entries: this account's");

// ---- publish confirm stores LinkedIn's post id and link (the upload path) ----
const { confirmPublishing } = await import("./confirmPublish");
const pub: Row = { id: "t-pub", postId: "p-guide", platform: "linkedin", status: "publishing", remotePostId: "zp-9", socialAccount: { providerAccountId: "z-li", platform: "linkedin" } };
let stored: Row = {};
fake("postTarget", {
  findMany: async ({ where }: Row) => (where.status === "publishing" ? [pub] : [{ ...pub, ...stored }]),
  update: async ({ data }: Row) => (stored = data),
  findUnique: async () => null,
});
fake("post", { update: async () => ({}) });
await confirmPublishing({
  postStatus: async () => ({ status: "published", platforms: [{ platform: "linkedin", accountId: "z-li", status: "published", error: null, url: "https://www.linkedin.com/feed/update/urn:li:share:7500/", platformPostId: "urn:li:share:7500" }] }),
} as never);
assert.equal(stored.status, "posted");
assert.equal(stored.platformPostId, "urn:li:share:7500", "LinkedIn's own post id is stored on the target");
assert.equal(stored.remoteUrl, "https://www.linkedin.com/feed/update/urn:li:share:7500/", "and its link");

console.log("linkedin.check (worker) ok");
