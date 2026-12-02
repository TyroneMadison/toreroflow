// Reply safety (L1): the pure rules the API, the worker and the screen share.
import assert from "node:assert/strict";
import { fillText, keywordHit, matchText } from "./automations";
import {
  afterOutcome,
  classifyFailure,
  entryFields,
  fillKeywordSlug,
  hourlyNextSlot,
  isOwnOrApp,
  ownText,
  pacificDay,
  pacificMidnightAfter,
  pickDelaySec,
  pickRotating,
  quotaBudget,
  quotaLine,
  quotaState,
  rateLabel,
  replyPool,
  videoIssue,
  videoStats,
  youtubeCallCost,
} from "./replySafety";
import { entryConfig, entryInputProblems, entryReplies, simulateTrigger } from "./triggers";

// ---- Item 4: matching normalises case, punctuation, emoji and spaces ----
const kw = { keywords: ["LINK"], matchMode: "word" as const, excludeKeywords: [] as string[] };
for (const t of ["link", "LINK", "link!", "Link.", "  link  ", "🔗 link 🔥", "can I get the link pls", "LINK!!!"]) assert.equal(keywordHit(kw, t), "LINK", `"${t}" matches`);
for (const t of ["linkedin", "unlinked", "links", ""]) assert.equal(keywordHit(kw, t), null, `"${t}" does not`);
assert.equal(keywordHit({ ...kw, keywords: ["guía"] }, "GUIA please"), "guía", "accents do not matter");
assert.equal(keywordHit({ ...kw, keywords: ["free guide"] }, "free-guide!"), "free guide", "two words, any punctuation between");
assert.equal(keywordHit({ ...kw, matchMode: "contains", keywords: ["free-guide"] }, "the free guide"), "free-guide");
assert.equal(keywordHit({ ...kw, matchMode: "contains", keywords: ["🔥"] }, "love it 🔥"), "🔥", "an emoji-only keyword matches as typed");
assert.equal(keywordHit({ ...kw, keywords: ["LINK", "guide"] }, "guide?"), "guide", "extra keyword variants");
assert.equal(keywordHit({ ...kw, excludeKeywords: ["spam"] }, "LINK spam"), null, "an exclude word stops it");
assert.equal(keywordHit({ ...kw, excludeKeywords: ["SPAM!"] }, "link, spam."), null, "excludes are normalised too");
assert.equal(keywordHit({ ...kw, excludeKeywords: ["🙄"] }, "link"), "LINK", "an emoji-only exclude never blocks everything");
assert.equal(matchText("  Héllo,   WORLD!! "), "hello world");

// ---- Item 4: loop prevention ----
const own = { replyIds: new Set(["r1"]), texts: new Set([ownText("Here you go: https://torerone.com/v/x")]), authorIds: new Set(["UCme"]) };
const c = (p: Partial<{ id: string; authorId: string | null; isOwner: boolean; message: string }>) => ({ id: "c", authorId: "fan", isOwner: false, message: "LINK", ...p });
assert.equal(isOwnOrApp(c({}), own), false);
assert.equal(isOwnOrApp(c({ isOwner: true }), own), true, "the channel's own comment");
assert.equal(isOwnOrApp(c({ id: "r1" }), own), true, "the app's own reply");
assert.equal(isOwnOrApp(c({ authorId: "UCme" }), own), true);
assert.equal(isOwnOrApp(c({ message: "here you go:  https://torerone.com/v/x" }), own), true, "the app's words echoed back");

// ---- Item 1: variants rotate, never the same one twice in a row ----
assert.deepEqual(replyPool({ steps: [{ text: "only" }], publicReplies: [] }), ["only"]);
assert.deepEqual(replyPool({ steps: [{ text: "x" }], publicReplies: [" a ", "", "b"] }), ["a", "b"]);
assert.equal(pickRotating(1, 0, 0.9), 0);
assert.equal(pickRotating(0, null, 0.5), 0);
for (let last = 0; last < 5; last++) for (let r = 0; r < 1; r += 0.01) assert.notEqual(pickRotating(5, last, r), last, `never ${last} again`);
const seen = new Set<number>();
for (let r = 0; r < 1; r += 0.01) seen.add(pickRotating(5, 2, r));
assert.deepEqual([...seen].sort(), [0, 1, 3, 4], "every other variant can come up");
assert.equal(pickRotating(3, 7, 0.99), 2, "an out-of-range last is ignored");

// ---- Item 2: the quota day is Los Angeles' date; the reset is DST correct ----
assert.equal(pacificDay(new Date("2026-12-02T07:59:00Z")), "2026-12-01", "before midnight Pacific (PST, UTC-8)");
assert.equal(pacificDay(new Date("2026-12-02T08:00:00Z")), "2026-12-02");
assert.equal(pacificMidnightAfter(new Date("2026-12-02T12:00:00Z")).toISOString(), "2026-12-03T08:00:00.000Z", "winter: 08:00 UTC");
assert.equal(pacificMidnightAfter(new Date("2026-07-04T12:00:00Z")).toISOString(), "2026-07-05T07:00:00.000Z", "summer (PDT, UTC-7): 07:00 UTC");
// DST starts Sunday March 8 2026 at 2 AM: the midnight before it is still PST, the one after is PDT.
assert.equal(pacificMidnightAfter(new Date("2026-03-07T20:00:00Z")).toISOString(), "2026-03-08T08:00:00.000Z");
assert.equal(pacificMidnightAfter(new Date("2026-03-08T12:00:00Z")).toISOString(), "2026-03-09T07:00:00.000Z");
// DST ends Sunday November 1 2026 at 2 AM: the midnight starting it is PDT, the next one PST.
assert.equal(pacificMidnightAfter(new Date("2026-10-31T20:00:00Z")).toISOString(), "2026-11-01T07:00:00.000Z");
assert.equal(pacificMidnightAfter(new Date("2026-11-01T12:00:00Z")).toISOString(), "2026-11-02T08:00:00.000Z");
assert.equal(pacificMidnightAfter(new Date("2026-12-31T09:00:00Z")).toISOString(), "2027-01-01T08:00:00.000Z", "over the new year");
const q = quotaState(9_960, 10_000, new Date("2026-12-02T12:00:00Z"));
assert.deepEqual([q.left, q.repliesLeft, q.canReply, q.day], [40, 0, false, "2026-12-02"]);
assert.equal(quotaState(0, 10_000).repliesLeft, 200);
assert.equal(quotaLine(1), "1 reply left today, resets at midnight Pacific");
assert.equal(quotaLine(1200), "1,200 replies left today, resets at midnight Pacific");
assert.equal(quotaBudget(undefined), 10_000);
assert.equal(quotaBudget("50000"), 50_000);
assert.equal(quotaBudget("nope"), 10_000);

// The documented costs of the calls the app makes.
const Y = "https://www.googleapis.com/youtube/v3";
assert.equal(youtubeCallCost(`${Y}/comments?part=snippet`, "POST"), 50, "comments.insert");
assert.equal(youtubeCallCost(`${Y}/comments?part=snippet&id=abc`), 1, "comments.list");
assert.equal(youtubeCallCost(`${Y}/commentThreads?videoId=x`), 1);
assert.equal(youtubeCallCost(`${Y}/videos?id=a,b&part=statistics`), 1);
assert.equal(youtubeCallCost(`${Y}/search?q=x`), 100, "search.list");
assert.equal(youtubeCallCost(`${Y}/videos?part=snippet`, "PUT"), 50, "videos.update");
assert.equal(youtubeCallCost("https://www.googleapis.com/upload/youtube/v3/thumbnails/set?videoId=x", "POST"), 50);
assert.equal(youtubeCallCost("https://www.googleapis.com/upload/youtube/v3/captions?uploadType=multipart&part=snippet", "POST"), 400);
assert.equal(youtubeCallCost("https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable", "POST"), 0, "uploads spend their own bucket");
assert.equal(youtubeCallCost("https://youtubeanalytics.googleapis.com/v2/reports"), null, "Analytics has its own quota");
assert.equal(youtubeCallCost("https://zernio.com/api/v1/inbox/comments/x", "POST"), null);
assert.equal(youtubeCallCost("not a url"), null);

// ---- Item 5: delay inside its bounds, the hourly cap ----
for (let r = 0; r <= 1; r += 0.05) {
  const d = pickDelaySec(20, 90, r);
  assert.ok(Number.isInteger(d) && d >= 20 && d <= 90, `delay ${d}`);
}
assert.equal(pickDelaySec(20, 90, 0), 20);
assert.equal(pickDelaySec(20, 90, 0.9999999), 90);
assert.equal(pickDelaySec(90, 20, 0), 20, "backwards bounds are swapped");
assert.equal(pickDelaySec(-5, 99999, 1), 3600, "clamped to an hour");
assert.equal(pickDelaySec(30, 30, 0.5), 30);
const t0 = new Date("2026-12-02T12:00:00Z");
const ago = (min: number) => new Date(t0.getTime() - min * 60_000);
assert.equal(hourlyNextSlot([ago(10), ago(5)], 3, t0), null, "under the cap");
assert.equal(hourlyNextSlot([ago(10), ago(5), ago(1)], 3, t0)!.toISOString(), new Date(ago(10).getTime() + 3600_000 + 1000).toISOString(), "at the cap: when the oldest leaves the hour");
assert.equal(hourlyNextSlot([ago(70), ago(65), ago(1)], 3, t0), null, "older than an hour does not count");

// ---- Item 6: failure kinds and the auto-pause ----
assert.equal(classifyFailure("YouTube comments.insert failed (403): quota [quotaExceeded]"), "quota");
assert.equal(classifyFailure("you have exceeded your quota"), "quota");
assert.equal(classifyFailure("Zernio 429 Too Many Requests"), "rate_limited");
assert.equal(classifyFailure("x", 429), "rate_limited");
assert.equal(classifyFailure("[rateLimitExceeded]"), "rate_limited");
assert.equal(classifyFailure("invalid_grant: Token has been expired or revoked."), "token");
assert.equal(classifyFailure("Unauthorized"), "token");
assert.equal(classifyFailure("YouTube comments.insert failed (404): The comment could not be found [commentNotFound]"), "comment_deleted");
assert.equal(classifyFailure("comment not found, it has been deleted"), "comment_deleted");
assert.equal(classifyFailure("Comment held for review"), "held");
assert.equal(classifyFailure("zernio 502 bad gateway"), "unknown");
let s = { consecutiveFailures: 0, autoPauseAfter: 3 };
for (const k of ["token", "comment_deleted", "quota", "unknown"] as const) s = { ...s, ...afterOutcome(s, k) };
assert.equal(s.consecutiveFailures, 2, "deleted and quota do not count");
const third = afterOutcome(s, "held");
assert.deepEqual(third, { consecutiveFailures: 3, pause: true }, "the third in a row pauses it");
assert.deepEqual(afterOutcome(s, "ok"), { consecutiveFailures: 0, pause: false }, "a success resets the streak");
assert.equal(afterOutcome({ consecutiveFailures: 40, autoPauseAfter: 0 }, "token").pause, false, "0 means never");
const rules = [{ id: "a", platform: "youtube", autoPausedAt: null, pauseReason: null }];
const run = (status: string, failKind: string | null, min: number) => ({ automationId: "a", status, failKind, reason: `r-${status}`, at: ago(min) });
assert.equal(videoIssue(rules, [run("replied", null, 1), run("failed", "token", 5)]), null, "a later success clears it");
assert.equal(videoIssue(rules, [run("failed", "token", 1), run("replied", null, 5)])!.fix, "reconnect");
assert.equal(videoIssue(rules, [{ automationId: "a", status: "failed", failKind: "token", reason: "Reconnect needed: invalid_grant", at: ago(1) }])!.reason, "invalid_grant", "the label is not repeated in the reason");
assert.equal(videoIssue(rules, [run("needs_approval", "held", 1)])!.fix, "studio");
assert.equal(videoIssue(rules, [run("failed", "comment_deleted", 1)]), null, "a deleted comment is not a problem");
assert.equal(videoIssue([{ ...rules[0]!, autoPausedAt: new Date(), pauseReason: "Paused after 5" }], [])!.fix, "resume");

// ---- Item 7: merge fields and the dry run ----
assert.equal(fillText("Hi {commenter_name} ({first_name})", { name: "Jordan Reyes", username: "jordan_r" }), "Hi Jordan Reyes (Jordan)");
assert.equal(fillText("Hi {commenter_name}", { name: null, username: "@jordan_r" }), "Hi jordan_r");
assert.equal(fillKeywordSlug("{keyword} at /v/{slug}", { keyword: "LINK", slug: "abc" }), "LINK at /v/abc");
const ytCfg = entryConfig("youtube", { keyword: "LINK", message: "", replies: ["A {commenter_name} {keyword} {slug} {form_link}", "B {first_name}"], appendFormLink: true });
const sim = simulateTrigger(ytCfg, { platform: "youtube", link: null, video: null, formLink: "https://torerone.com/v/abc?utm_source=youtube", slug: "abc", lastVariant: 1, rand: 0.9 }, { text: "Link!", who: { name: "Jordan Reyes", username: "jr" } }, fillText);
assert.equal(sim.matched, true);
assert.deepEqual(sim.variant, { index: 0, of: 2 }, "not the variant used last on this video");
assert.equal(sim.wouldSend!.text, "A Jordan Reyes LINK abc https://torerone.com/v/abc?utm_source=youtube");

// ---- Item 9: YouTube shows only the public reply; Instagram, X keep the DM ----
assert.deepEqual(entryFields(["youtube"]), { dm: false, replies: "required" });
assert.deepEqual(entryFields(["tiktok"]), { dm: false, replies: "required" });
assert.deepEqual(entryFields(["instagram"]), { dm: true, replies: null });
assert.deepEqual(entryFields(["x"]), { dm: true, replies: "optional" });
assert.deepEqual(entryFields(["instagram", "youtube"]), { dm: true, replies: "required" });
assert.deepEqual(entryFields([]), { dm: true, replies: "optional" });
assert.equal(ytCfg.steps[0]!.text.startsWith("A "), true, "YouTube posts a variant, not a DM");
assert.deepEqual(ytCfg.publicReplies.length, 2);
assert.equal(ytCfg.matchMode, "word");
const xCfg = entryConfig("x", { keyword: "LINK", message: "DM text", replies: [], appendFormLink: true });
assert.deepEqual([xCfg.steps[0]!.text, xCfg.publicReplies], ["DM text", ["DM text"]], "X falls back to the DM words when there are no variants");
const igCfg = entryConfig("instagram", { keyword: "LINK", message: "DM text", replies: ["public"], appendFormLink: true, extraKeywords: ["guide", "link"], excludeWords: ["no"] });
assert.deepEqual([igCfg.steps[0]!.text, igCfg.publicReplies, igCfg.keywords, igCfg.excludeKeywords], ["DM text", [], ["LINK", "guide"], ["no"]]);
assert.deepEqual(entryReplies({ message: "old screen", replies: [] }), ["old screen"], "an older screen sending only the message still works");
assert.deepEqual(entryInputProblems({ message: "", replies: [], platforms: ["youtube"] }), ["Add at least one public reply."]);
assert.deepEqual(entryInputProblems({ message: "", replies: ["r"], platforms: ["youtube"] }), []);
assert.deepEqual(entryInputProblems({ message: "", replies: ["r"], platforms: ["instagram"] }), ["Write the DM message."]);
assert.deepEqual(entryInputProblems({ message: "x", replies: [], platforms: [], delayMinSec: 60, delayMaxSec: 10 }), ["The shortest wait has to be less than the longest."]);

// ---- Item 8: conversion ----
assert.deepEqual(videoStats(12, 40, 5), { replies: 12, visits: 40, leads: 5, rate: 0.125 });
assert.equal(videoStats(3, 0, 1).rate, null, "no visits: no rate");
assert.equal(videoStats(3, 2, 5).rate, 1, "never over 100%");
assert.equal(rateLabel(0.125), "13%");
assert.equal(rateLabel(null), "no visits yet");

console.log("replySafety.check: ok");
