// LinkedIn video posts (J2): the matcher for posts made by hand, link
// parsing, the analytics mapping, the Connected Accounts row and the limits.
import assert from "node:assert/strict";
import {
  captionLimits,
  checkCaption,
  linkedinMetrics,
  linkedinPostRef,
  linkedinStatus,
  linkedinUrn,
  linkedinVideoBlock,
  matchManualUpload,
  PLATFORMS,
  uploadSizeError,
  type LinkedInStatusInput,
  type ManualCandidate,
} from "./index";

assert.ok((PLATFORMS as readonly string[]).includes("linkedin"), "linkedin is a platform");

// ---- matcher ----
const day = (d: number) => new Date(Date.UTC(2026, 11, d, 15));
const cands: ManualCandidate[] = [
  { postId: "p-guide", title: "Free starter guide for new creators", text: "Comment GUIDE below for the free starter guide", at: day(1), durationSec: 42 },
  { postId: "p-studio", title: "Studio tour", text: "A walk through the studio setup", at: day(1), durationSec: 90 },
  { postId: "p-old", title: "Free starter guide for new creators", text: "", at: day(1) },
];
const exact = matchManualUpload({ content: "Free starter guide for new creators. Comment GUIDE below!", postedAt: day(2), durationSec: 42 }, cands.slice(0, 2));
assert.equal(exact.status, "matched", "a clear caption match within the week is tagged");
assert.equal(exact.postId, "p-guide");
const twins = matchManualUpload({ content: "Free starter guide for new creators", postedAt: day(2) }, [cands[0]!, cands[2]!]);
assert.equal(twins.status, "needs_confirm", "two equally good videos wait for Tyrone");
assert.equal(twins.postId, null, "and nothing is picked silently");
assert.equal(twins.candidates.length, 2);
const vague = matchManualUpload({ content: "My starter guide for creators is free", postedAt: day(2) }, cands.slice(0, 2));
assert.equal(vague.status, "needs_confirm", "a weak but real match waits");
assert.equal(matchManualUpload({ content: "Behind the scenes at a car meet", postedAt: day(2) }, cands.slice(0, 2)).status, "none");
assert.equal(matchManualUpload({ content: "Free starter guide for new creators", postedAt: day(25) }, cands.slice(0, 1)).status, "none", "outside the week: none");
assert.equal(matchManualUpload({ content: "anything", postedAt: day(2) }, []).status, "none");
assert.equal(
  matchManualUpload({ content: "Free starter guide for new creators", postedAt: day(2), durationSec: 120 }, cands.slice(0, 1)).status,
  "none",
  "a video of a different length is ruled out",
);
const lifted = matchManualUpload({ content: "starter guide creators", postedAt: day(2), durationSec: 41 }, cands.slice(0, 1));
const flat = matchManualUpload({ content: "starter guide creators", postedAt: day(2) }, cands.slice(0, 1));
assert.ok(lifted.score > flat.score, "the same length lifts the score");

// ---- links ----
assert.equal(linkedinPostRef("https://www.linkedin.com/feed/update/urn:li:activity:7400000000000000000/"), "https://www.linkedin.com/feed/update/urn:li:activity:7400000000000000000/");
assert.equal(linkedinPostRef("https://www.linkedin.com/posts/tyrone-madison_ai-activity-7400-abcd?utm_source=share"), "https://www.linkedin.com/posts/tyrone-madison_ai-activity-7400-abcd");
assert.equal(linkedinPostRef(" urn:li:share:7200000000000000000 "), "urn:li:share:7200000000000000000");
assert.equal(linkedinPostRef("https://www.linkedin.com/in/tyrone-madison/"), null, "a profile is not a post");
assert.equal(linkedinPostRef("http://www.linkedin.com/posts/x"), null, "https only");
assert.equal(linkedinPostRef("https://evil.example/linkedin.com/posts/x"), null);
assert.equal(linkedinPostRef("not a link"), null);
assert.equal(linkedinUrn("urn:li:share:1"), "urn:li:share:1");
assert.equal(linkedinUrn("7200", "https://www.linkedin.com/feed/update/urn:li:ugcPost:7200/"), "urn:li:ugcPost:7200");
assert.equal(linkedinUrn(null, null), null);

// ---- metrics ----
const m = linkedinMetrics({ impressions: 1200, reach: 800, likes: 40, comments: 6, shares: 2, saves: 3, sends: 1, clicks: 9, views: 650, engagementRate: 5.1 });
assert.deepEqual(m, { views: 650, likes: 40, comments: 6, shares: 2, saves: 3, reach: 800, impressions: 1200, clicks: 9, engagementRate: 5.1 });
const noViews = linkedinMetrics({ impressions: 300, reactions: 4 });
assert.equal(noViews.views, 0, "impressions never stand in for video views");
assert.equal(noViews.impressions, 300);
assert.equal(noViews.likes, 4, "reactions are likes");
assert.equal(linkedinMetrics(null).clicks, null, "an absent metric stays absent");

// ---- limits ----
assert.equal(linkedinVideoBlock({ kind: "video", durationSec: 120 }), null);
assert.match(linkedinVideoBlock({ kind: "video", durationSec: 601 }) ?? "", /10:00 .* 10:01/);
assert.match(linkedinVideoBlock({ kind: "video", durationSec: 2 }) ?? "", /3 seconds/);
assert.match(linkedinVideoBlock({ kind: "carousel" }) ?? "", /not a carousel/);
assert.equal(captionLimits("linkedin")?.chars, 3000);
assert.equal(checkCaption("linkedin", "x".repeat(3001)).problems.length, 1);
assert.equal(uploadSizeError("linkedin", 4 * 1024 ** 3), null);
assert.ok(uploadSizeError("linkedin", 6 * 1024 ** 3));

// ---- Connected Accounts row ----
const base: LinkedInStatusInput = {
  account: { handle: "Tyrone Madison", displayName: "Tyrone Madison", providerAccountId: "z-li" },
  zernio: { profileId: "prof-default", profileName: "Default", accountType: "personal" },
  clientProfileId: "prof-tor",
  permissions: {
    posting: [{ scope: "w_member_social", granted: true }],
    analytics: [
      { scope: "r_member_postAnalytics", granted: true },
      { scope: "r_organization_social", granted: true },
    ],
  },
  storedScopes: [],
  manual: { tagged: 2, waiting: 1 },
  reachable: true,
};
const today = linkedinStatus(base);
assert.equal(today.connected, true);
assert.equal(today.accountType, "personal");
assert.deepEqual(today.zernioProfile, { id: "prof-default", name: "Default", isBrandProfile: false });
assert.deepEqual(today.uploads, { scope: "w_member_social", granted: true });
assert.deepEqual(today.analytics, { scope: "r_member_postAnalytics", granted: true });
assert.match(today.note, /Default.*Nothing to move/, "the Default profile works and says so");
assert.deepEqual(today.manual, { tagged: 2, waiting: 1 });
assert.equal(linkedinStatus({ ...base, zernio: { ...base.zernio!, profileId: "prof-tor", profileName: "Torerone" } }).note, "Ready for uploads and analytics.");
const none = linkedinStatus({ ...base, account: null, zernio: null, permissions: null });
assert.equal(none.connected, false);
assert.match(none.note, /Not connected/);
const gone = linkedinStatus({ ...base, zernio: null, permissions: null });
assert.equal(gone.connected, false, "Zernio no longer lists it");
assert.match(gone.note, /Reconnect it in Zernio/);
const offline = linkedinStatus({ ...base, zernio: null, permissions: null, reachable: false, storedScopes: ["w_member_social"] });
assert.equal(offline.connected, true, "Zernio unreachable: the stored account still counts");
assert.equal(offline.live, false);
assert.equal(offline.uploads.granted, true, "stored scopes are the fallback");
assert.equal(offline.analytics.granted, false);
const noPost = linkedinStatus({ ...base, permissions: { posting: [{ scope: "w_member_social", granted: false }], analytics: base.permissions!.analytics } });
assert.equal(noPost.uploads.granted, false);
assert.match(noPost.note, /did not grant posting/);
const noStats = linkedinStatus({ ...base, permissions: { posting: base.permissions!.posting, analytics: [] } });
assert.match(noStats.note, /post analytics/);

console.log("linkedin.check ok");
