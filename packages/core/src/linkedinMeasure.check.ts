// L3 (items 21, 25, 26), the pure half: the weekly snapshot's week and
// columns, which snapshot stands in for a stored row, the LinkedIn caption
// box (link with UTM, prefill, counter, slug swap) and the preflight rules.
import assert from "node:assert/strict";
const EM_DASH = new RegExp(String.fromCharCode(0x2014));
import {
  ENTRY_PLATFORMS,
  landingSlugIn,
  linkedinCaptionLink,
  linkedinCaptionPrefill,
  linkedinCounter,
  linkedinPostedWords,
  linkedinPreflight,
  linkedinSnapshotMetrics,
  newestSnapshots,
  schedulePostSchema,
  snapshotHasData,
  snapshotWins,
  swapLandingSlug,
  weekOf,
  type LinkedInFileFacts,
} from "./index";

// ---- item 21: one snapshot per post per week (Monday, UTC) ----
assert.equal(weekOf(new Date("2026-12-07T05:00:00Z")).toISOString(), "2026-12-07T00:00:00.000Z", "a Monday is its own week");
assert.equal(weekOf(new Date("2026-12-13T23:59:00Z")).toISOString(), "2026-12-07T00:00:00.000Z", "Sunday night is still that week");
assert.equal(weekOf(new Date("2026-12-03T12:00:00Z")).toISOString(), "2026-11-30T00:00:00.000Z", "a Thursday belongs to the Monday before");
assert.equal(weekOf(new Date("2027-01-01T08:00:00Z")).toISOString(), "2026-12-28T00:00:00.000Z", "across the year end");

const cols = linkedinSnapshotMetrics({ impressions: 1200, reach: 800, likes: 40, comments: 6, shares: 2, clicks: 9, views: "650", engagementRate: 5 });
assert.deepEqual(cols, { views: 650, watchTimeSec: null, impressions: 1200, membersReached: 800, reactions: 40, comments: 6, reposts: 2, clicks: 9 }, "Zernio's names to the typed columns; reach is members reached");
assert.deepEqual(linkedinSnapshotMetrics(null), { views: null, watchTimeSec: null, impressions: null, membersReached: null, reactions: null, comments: null, reposts: null, clicks: null }, "absent stays null, never 0");
assert.equal(linkedinSnapshotMetrics({ watchTimeSec: 93.5 }).watchTimeSec, 93.5, "watch time is kept the day Zernio sends it");
assert.equal(snapshotHasData(cols), true);
assert.equal(snapshotHasData(linkedinSnapshotMetrics({ views: 0, impressions: 0 })), false, "a read past LinkedIn's history is empty");

const snaps = [
  { platformPostId: "urn:li:share:1", capturedAt: "2026-05-04T05:00:00Z", views: 300, impressions: 900 },
  { platformPostId: "urn:li:share:1", capturedAt: "2026-06-01T05:00:00Z", views: 410, impressions: 1300 },
  { platformPostId: "urn:li:share:1", capturedAt: "2026-12-07T05:00:00Z", views: 0, impressions: 0 },
  { platformPostId: "urn:li:share:2", capturedAt: "2026-06-01T05:00:00Z", views: 0, impressions: 0 },
];
const newest = newestSnapshots(snaps);
assert.equal(newest.get("urn:li:share:1")!.views, 410, "the newest snapshot WITH numbers, not the empty one after it");
assert.equal(newest.has("urn:li:share:2"), false, "a post with only empty snapshots has none to stand in");
assert.equal(snapshotWins(null, { views: 410 }), true, "no stored row: the snapshot");
assert.equal(snapshotWins({ views: 0, impressions: 0 }, { views: 410, impressions: 1300 }), true, "a row wiped to zero loses");
assert.equal(snapshotWins({ views: 500, impressions: 1500 }, { views: 410, impressions: 1300 }), false, "a fresher row with more views stays");
assert.equal(snapshotWins({ views: 410, impressions: 1300 }, { views: 410, impressions: 1300 }), false, "a tie keeps the row");
assert.equal(snapshotWins({ views: 0, impressions: 200 }, { views: 0, impressions: 900 }), true, "no views either side: impressions decide");

// ---- item 25: the caption box ----
const link = linkedinCaptionLink("https://torerone.com", "ai-content-system")!;
const q = new URL(link).searchParams;
assert.equal(link.split("?")[0], "https://torerone.com/v/ai-content-system");
assert.equal(q.get("utm_source"), "linkedin");
assert.equal(q.get("utm_medium"), "post");
assert.equal(q.get("utm_campaign"), "ai-content-system");
assert.equal(q.has("kw"), false, "no keyword on LinkedIn: there is no LinkedIn keyword rule");
assert.equal(linkedinCaptionLink("https://torerone.com", "Bad Slug"), null);
assert.equal(linkedinCaptionPrefill("  How I run 50 videos  ", link), `How I run 50 videos\n\n${link}`);
assert.equal(linkedinCaptionPrefill("", link), link);
assert.equal(linkedinCaptionPrefill("Caption", null), "Caption");
assert.equal(linkedinPostedWords("Box", ["ai", "#creators"]), "Box\n\n#ai #creators", "hashtags after a blank line, as the publish job joins them");
assert.equal(linkedinPostedWords("Box", []), "Box");
assert.deepEqual(linkedinCounter("x".repeat(3000)), { used: 3000, max: 3000, over: false, label: "3,000 / 3,000" });
assert.equal(linkedinCounter("x".repeat(3001)).over, true);
assert.equal(linkedinCounter("😀").used, 1, "counted as characters, not UTF-16 units");
const cap = `Watch this\n\n${link}`;
assert.equal(landingSlugIn(cap, "https://torerone.com"), "ai-content-system");
assert.equal(landingSlugIn("no link here", "https://torerone.com"), null);
assert.equal(landingSlugIn("https://evil.example/v/x", "https://torerone.com"), null, "only the landing site's links");
const swapped = swapLandingSlug(cap, "ai-content-system", "ai-content-system-2");
assert.equal(landingSlugIn(swapped, "https://torerone.com"), "ai-content-system-2");
assert.match(swapped, /utm_campaign=ai-content-system-2(&|$)/, "the campaign follows the slug");
assert.equal(swapLandingSlug("/v/ai-content-system-old", "ai-content-system", "z"), "/v/ai-content-system-old", "a longer slug is not touched");
assert.equal(swapLandingSlug(cap, "x", "x"), cap);
const body = schedulePostSchema.parse({ platforms: ["linkedin"], scheduledAt: "2026-12-10T15:00:00Z", linkedin: { caption: "Hi", slug: "ai" } });
assert.deepEqual(body.linkedin, { caption: "Hi", slug: "ai" });
assert.throws(() => schedulePostSchema.parse({ platforms: ["linkedin"], scheduledAt: "2026-12-10T15:00:00Z", linkedin: { caption: "x".repeat(3001) } }), "the box itself caps at 3,000");

// No LinkedIn keyword trigger and no Company Page field (scope: personal profile uploads and analytics only).
assert.equal((ENTRY_PLATFORMS as readonly string[]).includes("linkedin"), false, "no LinkedIn keyword trigger");
assert.equal("organizationUrn" in (schedulePostSchema.shape.linkedin.unwrap().shape as object), false, "no Company Page option on the box");

// ---- item 26: preflight ----
const ok: LinkedInFileFacts = { formatName: "mov,mp4,m4a,3gp,3g2,mj2", videoCodec: "h264", audioCodec: "aac", durationSec: 42, width: 1080, height: 1920, fps: 29.97, bytes: 80 * 1024 * 1024 };
assert.deepEqual(linkedinPreflight(ok), [], "a 1080x1920 H.264/AAC MP4 of 42 s passes");
assert.deepEqual(linkedinPreflight({ ...ok, audioCodec: "" }), [], "a silent video passes");
assert.deepEqual(linkedinPreflight({ ...ok, formatName: "avi" }), [], "AVI is accepted (Zernio)");
const fails = (f: Partial<LinkedInFileFacts>, re: RegExp, why: string) => {
  const p = linkedinPreflight({ ...ok, ...f });
  assert.equal(p.length, 1, `${why}: one problem, got ${JSON.stringify(p)}`);
  assert.match(p[0]!, re, why);
};
fails({ formatName: "matroska,webm" }, /MP4, MOV or AVI/, "WebM is refused");
fails({ videoCodec: "hevc" }, /H\.264.*HEVC/, "HEVC is refused with the fix");
fails({ videoCodec: "" }, /video track/, "no video track");
fails({ audioCodec: "opus" }, /AAC audio.*OPUS/, "Opus audio is refused");
fails({ bytes: 5 * 1024 ** 3 + 1 }, /up to 5 GB/, "over 5 GB");
fails({ bytes: 70 * 1024 }, /at least 75 KB/, "under 75 KB");
fails({ durationSec: 2.4 }, /at least 3 seconds.*2\.4/, "under 3 seconds");
fails({ durationSec: 601 }, /up to 10:00.*10:01/, "over 10 minutes on a personal profile");
fails({ width: 200, height: 120 }, /at least 256 x 144/, "too small");
fails({ width: 3840, height: 3840 }, /up to 4096 x 2304/, "too large on the short side");
fails({ width: 1080, height: 2700 }, /1:2\.4 to 2\.4:1/, "taller than 1:2.4");
fails({ fps: 8 }, /10 to 60 frames/, "under 10 fps");
fails({ fps: 120 }, /10 to 60 frames.*120/, "over 60 fps");
assert.deepEqual(linkedinPreflight({ ...ok, durationSec: 3 }), [], "exactly 3 s passes");
assert.deepEqual(linkedinPreflight({ ...ok, durationSec: 600 }), [], "exactly 10:00 passes");
assert.deepEqual(linkedinPreflight({ ...ok, width: 1000, height: 2400 }), [], "exactly 1:2.4 passes");
assert.deepEqual(linkedinPreflight({ ...ok, fps: 59.94 }), [], "59.94 fps passes");
assert.deepEqual(linkedinPreflight({ ...ok, fps: null, bytes: null }), [], "unknown fps and size are not guessed at");
assert.equal(linkedinPreflight({ ...ok, durationSec: 0 }).some((p) => /how long/.test(p)), true, "an unreadable length is a problem, not a pass");
for (const p of linkedinPreflight({ ...ok, formatName: "x", videoCodec: "vp9", audioCodec: "opus", durationSec: 700, fps: 5 })) {
  assert.equal(EM_DASH.test(p), false, "no em dashes in any message");
}

console.log("linkedinMeasure.check ok");
