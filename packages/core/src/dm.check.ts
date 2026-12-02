// The DM rules the server enforces and the screen explains: Meta's 24h window,
// the HUMAN_AGENT stretch, and which ids can scope a DM campaign. TikTok
// (TT1): 10 replies within 48 hours of their last message, text up to 6,000
// characters or one JPG/PNG never both, and Zernio's refusals in plain English.
import assert from "node:assert/strict";
import {
  dmPlatformOf,
  dmReplySchema,
  dmThreadPatchSchema,
  isPlatformPostId,
  replyWindow,
  TIKTOK_DM,
  tiktokCounts,
  tiktokReplyProblem,
  tiktokSendError,
  tiktokWindow,
} from "./dm";

const t0 = new Date("2026-11-27T12:00:00Z");
const h = (n: number) => new Date(t0.getTime() + n * 3600_000);

assert.deepEqual(replyWindow(null, t0), { open: false, reason: "never_messaged", endsAt: null });
const open = replyWindow(t0, h(23.9));
assert.equal(open.open && open.tag, null, "inside 24h: a plain reply");
assert.equal(replyWindow(t0, h(24)).open, false, "24h exactly is closed");
assert.equal(replyWindow(t0, h(30)).open, false, "closed without the human agent feature");
const tagged = replyWindow(t0, h(30), true);
assert.equal(tagged.open && tagged.tag, "HUMAN_AGENT", "day 2-7 with the feature: tagged");
assert.equal(replyWindow(t0, h(24 * 7), true).open, false, "7 days is the hard stop");

assert.equal(isPlatformPostId("instagram", "17895695668004550"), true);
assert.equal(isPlatformPostId("instagram", "dQw4w9WgXcQ"), false, "a YouTube id is not an Instagram post");
assert.equal(isPlatformPostId("instagram", "123"), false);
assert.equal(isPlatformPostId("facebook", "104857600000000_987654321012345"), true);
assert.equal(isPlatformPostId("facebook", "dQw4w9WgXcQ"), false);
assert.equal(isPlatformPostId("youtube", "17895695668004550"), false);

assert.equal(dmReplySchema.safeParse({}).success, false, "an empty reply is refused");
assert.equal(dmReplySchema.safeParse({ text: "  " }).success, false, "whitespace is not a reply");
assert.equal(dmReplySchema.safeParse({ media: { type: "image", url: "http://x.test/a.jpg" } }).success, false, "http media refused");
assert.equal(dmReplySchema.safeParse({ text: "hi", media: { type: "image", url: "https://x.test/a.jpg" } }).success, true);
assert.equal(dmThreadPatchSchema.safeParse({ stage: "won", tags: ["vip"] }).success, true);
assert.equal(dmThreadPatchSchema.safeParse({ stage: "bogus" }).success, false);
assert.equal(dmThreadPatchSchema.safeParse({ sneaky: 1 }).success, false, "unknown fields are refused");

// ---- TikTok (TT1) ----
assert.equal(dmPlatformOf("tiktok"), "tiktok");
assert.equal(dmPlatformOf("facebook"), "facebook");
assert.equal(dmPlatformOf("instagram"), "instagram");
assert.equal(dmPlatformOf("youtube"), "instagram", "anything else reads as before");
// The window: 48 hours from their last message, 10 replies since it.
assert.deepEqual(tiktokWindow(null, 0, t0), { open: false, reason: "never_messaged", endsAt: null, used: 0, left: 10 });
const tw = tiktokWindow(t0, 3, h(47.9));
assert.ok(tw.open && tw.left === 7 && tw.used === 3, "inside 48h with 3 used: 7 left");
assert.equal(tw.endsAt!.getTime(), h(48).getTime());
assert.equal(tiktokWindow(t0, 0, h(30)).open, true, "30 hours is still open on TikTok (Instagram's 24 is not)");
const closed = tiktokWindow(t0, 0, h(48));
assert.ok(!closed.open && closed.reason === "closed", "48h exactly is closed");
const capped = tiktokWindow(t0, 10, h(1));
assert.ok(!capped.open && capped.reason === "cap" && capped.left === 0, "10 of 10 used: no more");
assert.equal(tiktokWindow(t0, 12, h(1)).left, 0, "never negative");
// Counting from a thread: only our messages after their newest one.
const counts = tiktokCounts([
  { direction: "out", at: h(-5) },
  { direction: "in", at: h(-3) },
  { direction: "out", at: h(-2) },
  { direction: "in", at: h(-1) },
  { direction: "out", at: h(-0.5) },
  { direction: "out", at: h(-0.2) },
]);
assert.equal(counts.lastInboundAt!.getTime(), h(-1).getTime());
assert.equal(counts.outSince, 2);
assert.deepEqual(tiktokCounts([{ direction: "out", at: h(-1) }]), { lastInboundAt: null, outSince: 0 });
// What a reply may be.
const ok = tiktokWindow(t0, 0, h(1));
assert.equal(tiktokReplyProblem({ text: "Hi" }, ok), null);
assert.equal(tiktokReplyProblem({ media: { type: "image" } }, ok), null);
assert.equal(tiktokReplyProblem({ text: "Hi", media: { type: "image" } }, ok)!.reason, "tiktok_text_and_image", "never text plus image");
assert.equal(tiktokReplyProblem({ text: "x".repeat(TIKTOK_DM.textMax) }, ok), null, "6,000 characters is fine");
assert.equal(tiktokReplyProblem({ text: "x".repeat(TIKTOK_DM.textMax + 1) }, ok)!.reason, "tiktok_text_too_long");
assert.equal(tiktokReplyProblem({ media: { type: "video" } }, ok)!.reason, "tiktok_image_only");
assert.equal(tiktokReplyProblem({ text: "  " }, ok)!.reason, "tiktok_empty");
assert.equal(tiktokReplyProblem({ text: "Hi" }, closed)!.reason, "tiktok_window_closed");
assert.equal(tiktokReplyProblem({ text: "Hi" }, capped)!.reason, "tiktok_reply_cap");
assert.equal(tiktokReplyProblem({ text: "Hi" }, capped)!.status, 400);
assert.doesNotMatch(tiktokReplyProblem({ text: "Hi" }, capped)!.error, /\u2014/);
// The schema takes TikTok's 6,000 (the route holds Instagram and Messenger to 1,000).
assert.equal(dmReplySchema.safeParse({ text: "x".repeat(6000) }).success, true);
assert.equal(dmReplySchema.safeParse({ text: "x".repeat(6001) }).success, false);
// Zernio refusals, mapped; the raw words never come through.
const lim = tiktokSendError({ status: 400, code: "PLATFORM_LIMITATION", message: "RAW: TikTok developer app" });
assert.equal(lim.reason, "tiktok_platform_limitation");
assert.match(lim.error, /Business Account/);
assert.match(lim.error, /48 hour/);
assert.doesNotMatch(lim.error, /RAW/);
assert.equal(tiktokSendError({ status: 400, code: "PLATFORM_LIMITATION", message: "message and an attachment cannot be combined" }).reason, "tiktok_text_and_image");
assert.equal(tiktokSendError({ status: 429, message: "40100" }).status, 429);
assert.equal(tiktokSendError({ status: 400, code: "platform_api_error", message: "RAW" }).reason, "tiktok_refused");
assert.equal(tiktokSendError({ status: 500, message: "boom" }).reason, "tiktok_unavailable");
for (const e of [lim, tiktokSendError({ status: 429 }), tiktokSendError({ status: 500 })]) assert.doesNotMatch(e.error, /\u2014/, "no em dashes");

console.log("dm.check: all checks passed");
