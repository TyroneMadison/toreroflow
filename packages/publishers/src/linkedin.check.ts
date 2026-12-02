// LinkedIn through Zernio (J2): the upload payload, the read calls and the
// import by link, with fetch captured (nothing leaves the machine).
import assert from "node:assert/strict";
import {
  accountHealth,
  buildPostExtras,
  externalPost,
  ZernioProvider,
  zernioProfileName,
  zernioScopes,
} from "./index";

type Call = { method: string; url: string; body: unknown };
const calls: Call[] = [];
let answer: unknown = {};
globalThis.fetch = (async (url: string, init?: RequestInit) => {
  calls.push({ method: init?.method ?? "GET", url: String(url), body: init?.body ? JSON.parse(String(init.body)) : undefined });
  return new Response(JSON.stringify(answer), { status: 200, headers: { "Content-Type": "application/json" } });
}) as typeof fetch;

const z = new ZernioProvider("test-key");

// ---- the upload payload: one video, platform "linkedin", the account id, no options ----
const extras = buildPostExtras({ platform: "linkedin", format: "short_form", durationSec: 42, coverUrl: "https://cdn/cover.jpg", caption: "Hello" });
assert.deepEqual(extras, {}, "LinkedIn takes no title, visibility or cover options (docs: no LinkedIn video title field)");
answer = { post: { _id: "zp-li-1" } };
const made = await z.createPost({
  content: "Free starter guide for new creators",
  mediaUrl: "https://media.zernio/v.mp4",
  mediaThumbnail: extras.mediaThumbnail,
  targets: [{ platform: "linkedin", accountId: "z-li", platformSpecificData: extras.platformSpecificData }],
  tiktokSettings: extras.tiktokSettings,
  publishNow: true,
});
assert.equal(made.remotePostId, "zp-li-1");
assert.equal(made.platforms, undefined, "no entries in the answer, none returned");
const post = calls.at(-1)!;
assert.equal(post.method, "POST");
assert.match(post.url, /\/api\/v1\/posts$/);
assert.deepEqual(post.body, {
  content: "Free starter guide for new creators",
  platforms: [{ platform: "linkedin", accountId: "z-li" }],
  mediaItems: [{ url: "https://media.zernio/v.mp4", type: "video" }],
  publishNow: true,
});

// ---- L3 item 21: publishNow answers with LinkedIn's urn and link, kept at upload ----
answer = { post: { _id: "zp-li-2", status: "published", platforms: [{ platform: "linkedin", accountId: "z-li", status: "published", platformPostId: "urn:li:share:7600", platformPostUrl: "https://www.linkedin.com/feed/update/urn:li:share:7600/" }] } };
const made2 = await z.createPost({ content: "x", mediaUrl: "https://media.zernio/v.mp4", targets: [{ platform: "linkedin", accountId: "z-li" }], publishNow: true });
assert.deepEqual(made2.platforms, [{ platform: "linkedin", accountId: "z-li", status: "published", error: null, url: "https://www.linkedin.com/feed/update/urn:li:share:7600/", platformPostId: "urn:li:share:7600" }]);

// ---- publish confirm reads LinkedIn's post id and link from the post ----
answer = { post: { status: "published", platforms: [{ platform: "linkedin", accountId: { _id: "z-li" }, status: "published", platformPostId: "urn:li:share:7400", platformPostUrl: "https://www.linkedin.com/feed/update/urn:li:share:7400/" }] } };
const st = await z.postStatus("zp-li-1");
assert.deepEqual(st.platforms[0], { platform: "linkedin", accountId: "z-li", status: "published", error: null, url: "https://www.linkedin.com/feed/update/urn:li:share:7400/", platformPostId: "urn:li:share:7400" });

// ---- per-post analytics ----
answer = { accountId: "z-li", platform: "linkedin", accountType: "personal", postUrn: "urn:li:share:7400", analytics: { impressions: 900, views: 420, likes: 12 }, lastUpdated: "2026-12-02T10:00:00Z" };
const pa = await z.linkedinPostAnalytics("z-li", "urn:li:share:7400");
assert.match(calls.at(-1)!.url, /\/accounts\/z-li\/linkedin-post-analytics\?urn=urn%3Ali%3Ashare%3A7400$/);
assert.equal(calls.at(-1)!.method, "GET");
assert.deepEqual(pa, { analytics: { impressions: 900, views: 420, likes: 12 }, lastUpdated: "2026-12-02T10:00:00Z", accountType: "personal" });

// ---- external posts and the import by link ----
answer = { posts: [{ platform: "linkedin", platformPostId: "urn:li:share:7401", platformPostUrl: "https://www.linkedin.com/feed/update/urn:li:share:7401/", content: "Studio tour", publishedAt: "2026-12-01T15:00:00Z", mediaType: "video", mediaItems: [{ type: "video", duration: 61 }] }, { platform: "linkedin" }] };
const ext = await z.externalPosts("z-li", 20);
assert.match(calls.at(-1)!.url, /\/posts\?source=external&accountId=z-li&limit=20$/);
assert.equal(ext.length, 1, "an entry without a post id is dropped");
assert.deepEqual(ext[0], { platform: "linkedin", platformPostId: "urn:li:share:7401", url: "https://www.linkedin.com/feed/update/urn:li:share:7401/", content: "Studio tour", publishedAt: "2026-12-01T15:00:00Z", mediaType: "video", durationSec: 61 });
answer = { post: { platform: "linkedin", platformPostId: "urn:li:activity:7402", platformPostUrl: "https://www.linkedin.com/feed/update/urn:li:activity:7402/", publishedAt: "2026-12-02T09:00:00Z" } };
const synced = await z.syncExternalPost("z-li", "https://www.linkedin.com/feed/update/urn:li:activity:7402/");
assert.deepEqual(calls.at(-1)!.body, { accountId: "z-li", url: "https://www.linkedin.com/feed/update/urn:li:activity:7402/" });
assert.equal(calls.at(-1)!.method, "POST");
assert.equal(synced?.platformPostId, "urn:li:activity:7402");
assert.equal(synced?.content, null, "imported personal posts carry no content");
assert.equal(externalPost(null), null);

// ---- health and scopes ----
const h = accountHealth({ status: "healthy", tokenStatus: { valid: true, expiresAt: "2027-01-31T08:22:36Z" }, permissions: { posting: [{ scope: "w_member_social", granted: true, required: true }], analytics: [{ scope: "r_member_postAnalytics", granted: true }, { nope: 1 }], optional: [{ scope: "email", granted: true }] } });
assert.deepEqual(h, { status: "healthy", tokenValid: true, tokenExpiresAt: "2027-01-31T08:22:36Z", permissions: { posting: [{ scope: "w_member_social", granted: true }], analytics: [{ scope: "r_member_postAnalytics", granted: true }] } });
assert.deepEqual(accountHealth({}).permissions, { posting: [], analytics: [] });
assert.deepEqual(zernioScopes({ _id: "a", platform: "linkedin", permissions: ["w_member_social", 3, "r_member_postAnalytics"] }), ["w_member_social", "r_member_postAnalytics"]);
assert.deepEqual(zernioScopes({ _id: "a", platform: "linkedin", metadata: { scope: "w_member_social,r_member_postAnalytics" } }), ["w_member_social", "r_member_postAnalytics"]);
assert.equal(zernioProfileName({ _id: "a", platform: "linkedin", profileId: { _id: "p", name: "Default" } }), "Default");
assert.equal(zernioProfileName({ _id: "a", platform: "linkedin", profileId: "p" }), null);

console.log("linkedin.check (publishers) ok");
