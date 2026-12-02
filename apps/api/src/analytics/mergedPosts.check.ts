// Guards the merge preference. YouTube's stored rows are the platform's
// own lifetime numbers and must always win. Every other platform's stored
// rows are yesterday's copy of the same provider feed: the live post is
// fresher and carries shares and watch time the store does not, so a
// stored row that shadowed it would silently degrade the screen.
import assert from "node:assert/strict";
import { buildMergedPosts, entryPlatformKey, keepStoredRow, storedWatch } from "./mergedPosts";

assert.equal(keepStoredRow("youtube", true), true);
assert.equal(keepStoredRow("youtube", false), true);
assert.equal(keepStoredRow("instagram", true), false);
assert.equal(keepStoredRow("instagram", false), true);
assert.equal(keepStoredRow("tiktok", true), false);
assert.equal(keepStoredRow("facebook", false), true);

// entryPlatformKey: known accountId maps to its platform through the account
// lookup, an unknown accountId falls back to the entry's own platform field,
// and a missing platformPostId has nothing to key on.
assert.equal(
  entryPlatformKey({ accountId: "za1", platformPostId: "p1" }, new Map([["za1", "instagram"]])),
  "instagram:p1",
);
assert.equal(
  entryPlatformKey({ accountId: "za9", platform: "tiktok", platformPostId: "p2" }, new Map()),
  "tiktok:p2",
);
assert.equal(entryPlatformKey({ accountId: "za1" }, new Map([["za1", "instagram"]])), null);

/* ---- a stored row keeps the watch time it was captured with ---- */

assert.equal(
  storedWatch(9.25),
  9.25,
  "a post that has aged out of the window keeps the watch time captured when it was visible",
);
assert.equal(storedWatch(null), null, "the store never measured it, so nothing is shown");
assert.equal(
  storedWatch(0),
  null,
  "a zero is a metric the provider never computed, not a video watched for zero seconds",
);
assert.equal(storedWatch(-1), null, "a negative is nonsense and reads as unmeasured too");

/* ---- timestamp parsing: never throw, garbage yields null ---- */

// Verify that buildMergedPosts uses the same parser as providerDate and handles
// zone-marked timestamps and garbage without throwing. A malformed timestamp
// must yield null, never throw RangeError from toISOString().

const mockDeps = {
  prisma: {
    client: {
      findFirst: async () => ({
        id: "client1",
        providerProfileId: null,
        socialAccounts: [{ id: "za1", platform: "instagram" as const, providerAccountId: "pa1" }],
      }),
    },
    postTarget: { findMany: async () => [] },
    externalVideo: { findMany: async () => [] },
  },
  zernio: {
    analytics: async () => [
      // Zone-marked timestamp: "2026-08-10 21:16:37+00:00" already has a zone marker.
      // The parser must not append "Z", must not throw, must parse correctly.
      {
        _id: "post1",
        content: "Zone marked",
        publishedAt: "2026-08-10T21:16:37Z",
        platforms: [{ accountId: "pa1", platformPostId: "plat1" }],
        analytics: { lastUpdated: "2026-08-10 21:16:37+00:00", views: 10 },
      },
      // Garbage timestamp: must not throw toISOString() RangeError,
      // must yield null in metricsUpdatedAt.
      {
        _id: "post2",
        content: "Garbage time",
        publishedAt: "2026-08-10T21:16:37Z",
        platforms: [{ accountId: "pa1", platformPostId: "plat2" }],
        analytics: { lastUpdated: "not-a-date", views: 20 },
      },
    ],
  },
};

const result = await buildMergedPosts(mockDeps as any, "client1", "agency1");
assert(result, "buildMergedPosts must return posts");
assert.equal(result.length, 2, "both posts should be included");

const zoneMarked = result.find((p) => p.id === "post1");
assert(zoneMarked, "zone-marked post must be found");
assert(zoneMarked.metricsUpdatedAt, "zone-marked timestamp must parse successfully");
assert(typeof zoneMarked.metricsUpdatedAt === "string", "parsed timestamp must be ISO string");

const garbage = result.find((p) => p.id === "post2");
assert(garbage, "garbage-timestamp post must be found");
assert.equal(garbage.metricsUpdatedAt, null, "garbage timestamp must yield null, not throw");

console.log("mergedPosts.check: all checks passed");

// LinkedIn (J2): the stored row is LinkedIn's own per-post read and wins over the provider copy.
assert.equal(keepStoredRow("linkedin", true), true);
assert.equal(keepStoredRow("linkedin", false), true);
assert.equal(keepStoredRow("tiktok", true), false, "other platforms unchanged");
console.log("mergedPosts.check: linkedin checks passed");

/* ---- L3 item 21: LinkedIn's weekly snapshots keep history past LinkedIn's retention ---- */
{
  const { applyLinkedInSnapshots } = await import("./mergedPosts");
  const snap = (id: string, capturedAt: string, views: number, extra: Record<string, unknown> = {}) => ({
    socialAccountId: "sa-li",
    platformPostId: id,
    title: `Video ${id}`,
    url: `https://www.linkedin.com/feed/update/${id}/`,
    publishedAt: new Date("2026-03-02T15:00:00Z"),
    capturedAt: new Date(capturedAt),
    views,
    watchTimeSec: null,
    impressions: views * 3,
    membersReached: views * 2,
    reactions: 12,
    comments: 3,
    reposts: 1,
    clicks: 4,
    ...extra,
  });
  const stored = (id: string, views: number) => ({
    id: `ext:${id}`,
    platformKey: `linkedin:${id}`,
    mediaType: "video",
    title: `Video ${id}`,
    publishedAt: "2026-03-02T15:00:00.000Z",
    thumbnailUrl: null,
    url: null,
    platforms: ["linkedin"],
    views,
    likes: 0,
    comments: 0,
    shares: 0,
    saves: 0,
    reach: 0,
    follows: 0,
    impressions: views ? views * 3 : 0,
    clicks: null,
    dms: null,
    dmClicks: null,
    totalWatchSec: null,
    metricsUpdatedAt: "2026-12-01T04:00:00.000Z",
    avgWatchSec: null,
    durationSec: 42,
    byPlatform: [{ platform: "linkedin", views, accountId: "sa-li", likes: 0, comments: 0, shares: 0, saves: 0, reach: 0, impressions: views * 3, clicks: null, avgWatchSec: null, totalWatchSec: null }],
    lifetime: true,
  });
  const ig = { ...stored("ig1", 5000), platformKey: "instagram:ig1", platforms: ["instagram"], byPlatform: [{ ...stored("ig1", 5000).byPlatform[0]!, platform: "instagram" }] };
  const posts = [stored("urn:li:share:1", 0), stored("urn:li:share:2", 900), ig] as Parameters<typeof applyLinkedInSnapshots>[0];
  applyLinkedInSnapshots(posts, [
    // A March post: weekly rows through the spring, then LinkedIn's API stopped answering (an empty week).
    snap("urn:li:share:1", "2026-03-09T05:00:00Z", 200),
    snap("urn:li:share:1", "2026-06-01T05:00:00Z", 640),
    snap("urn:li:share:1", "2026-11-30T05:00:00Z", 0, { impressions: 0, membersReached: 0, reactions: 0, comments: 0, reposts: 0, clicks: 0 }),
    // The stored row is fresher than its last snapshot.
    snap("urn:li:share:2", "2026-11-30T05:00:00Z", 850),
    // A post whose stored row is gone altogether.
    snap("urn:li:share:3", "2026-05-04T05:00:00Z", 77),
  ]);
  const p1 = posts.find((p) => p.platformKey === "linkedin:urn:li:share:1")!;
  assert.equal(p1.views, 640, "the row wiped to zero takes its newest snapshot with numbers, months later");
  assert.deepEqual([p1.likes, p1.comments, p1.shares, p1.reach, p1.impressions, p1.clicks], [12, 3, 1, 1280, 1920, 4], "reactions, comments, reposts, members reached, impressions, clicks");
  assert.equal(p1.byPlatform[0]!.views, 640, "the per-platform entry too, which is what the report totals");
  assert.equal(p1.metricsUpdatedAt, "2026-06-01T05:00:00.000Z", "dated when the snapshot was taken");
  assert.equal(p1.durationSec, 42, "what the snapshot does not carry stays");
  assert.equal(posts.find((p) => p.platformKey === "linkedin:urn:li:share:2")!.views, 900, "a fresher stored row keeps its own numbers");
  const p3 = posts.find((p) => p.platformKey === "linkedin:urn:li:share:3")!;
  assert.ok(p3, "a post with history but no stored row comes back from its snapshot");
  assert.deepEqual([p3.title, p3.views, p3.platforms, p3.publishedAt, p3.id], ["Video urn:li:share:3", 77, ["linkedin"], "2026-03-02T15:00:00.000Z", "lisnap:urn:li:share:3"]);
  assert.equal(posts.find((p) => p.platformKey === "instagram:ig1")!.views, 5000, "other platforms untouched");
  assert.equal(posts.length, 4);

  // Through buildMergedPosts, as the report and Measure call it: snapshots of a removed account are ignored.
  const withSnaps = {
    ...mockDeps,
    prisma: {
      ...mockDeps.prisma,
      client: { findFirst: async () => ({ id: "client1", providerProfileId: null, socialAccounts: [{ id: "sa-li", platform: "linkedin", providerAccountId: "z-li" }] }) },
      linkedInMetricSnapshot: { findMany: async () => [snap("urn:li:share:9", "2026-05-04T05:00:00Z", 55), { ...snap("urn:li:share:8", "2026-05-04T05:00:00Z", 66), socialAccountId: "sa-gone" }] },
    },
    zernio: null,
  };
  const merged = (await buildMergedPosts(withSnaps as any, "client1", "agency1"))!;
  assert.deepEqual(merged.map((p) => p.platformKey), ["linkedin:urn:li:share:9"], "the live account's history only");
  console.log("mergedPosts.check: linkedin snapshot checks passed");
}
