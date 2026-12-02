// Video keyword triggers in Create > Workflows (J1): the picker's tabs and
// search, inserting a variable at the caret, the commenter preview ({form_link}
// expansion and the append toggle, no made-up link without a landing page),
// the honest delivery lines and the Save state.
/** Local so the file stays part of the app typecheck without node types. */
const assert = {
  equal(a: unknown, b: unknown, m = "") {
    if (a !== b) throw new Error(`${m}: expected ${String(b)}, got ${String(a)}`);
  },
  deepEqual(a: unknown, b: unknown, m = "") {
    if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${m}: expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`);
  },
};
import { badgeItems, cardGroup, deliveryLines, entryDirty, hasFormLinkVar, insertToken, moveItem, parseWords, pickerList, pipelineLines, previewMessage, quotaPct, safetySummary, type PickerVideo } from "./videoTriggers";
import { entryFields } from "@toreroflow/core";

const t = (postId: string, platform: string, status: string, scheduledAt: string) => ({
  id: `${postId}-${platform}`, postId, platform, socialAccountId: `sa-${platform}`, linkable: true, accountHandle: "torerone", status, scheduledAt, publishedAt: null, error: null,
  remotePostId: null, remoteUrl: null, youtube: null, caption: null, hashtags: [], youtubeTitle: null, mediaAssetId: null, queueDismissed: false,
  assetName: postId, thumbUrl: null, assetKind: "video", slideCount: 0,
});
const v = (postId: string, title: string, tab: PickerVideo["tab"], at: string): PickerVideo => ({
  postId, title, thumbUrl: null, tab, landingSlug: null,
  targets: [t(postId, "tiktok", tab === "previous" ? "posted" : "scheduled", at), t(postId, "instagram", tab === "previous" ? "posted" : "scheduled", at)] as never,
});
const videos = [
  v("p1", "How I run a 50-video system", "upcoming", "2026-12-03T12:00:00Z"),
  v("p2", "Lean editing workflow", "upcoming", "2026-12-02T23:00:00Z"),
  v("p3", "Why views do not pay bills", "previous", "2026-11-28T16:00:00Z"),
  v("p4", "Daily content over paid ads", "previous", "2026-11-30T02:00:00Z"),
  v("p5", "Q1 plan", "scheduled", "2027-01-10T12:00:00Z"),
];

// The calendar's own grouping: one card, the earliest platform leads.
assert.equal(cardGroup(videos[0]!)?.targets.length, 2);
// Tabs: soonest first; Previous newest first; search by title words, any case.
assert.deepEqual(pickerList(videos, "upcoming", "").map((x) => x.postId), ["p2", "p1"]);
assert.deepEqual(pickerList(videos, "previous", "").map((x) => x.postId), ["p4", "p3"]);
assert.deepEqual(pickerList(videos, "upcoming", "50-VIDEO system").map((x) => x.postId), ["p1"]);
assert.deepEqual(pickerList(videos, "scheduled", "nothing here"), []);

// Insert at the caret, with spaces where needed.
assert.deepEqual(insertToken("Get it here", "{form_link}"), { text: "Get it here {form_link}", caret: 23 });
assert.deepEqual(insertToken("Hi , here", "{first_name}", 3), { text: "Hi {first_name} , here", caret: 15 });
assert.equal(insertToken("", "{form_link}").text, "{form_link}");
assert.equal(hasFormLinkVar("x {form_link}"), true);

// The preview: {form_link} expands; the append toggle adds it; no landing page, no link.
const L = "https://torerone.com/v/ai-content-system";
const p = (message: string, formLink: string | null, appendFormLink: boolean) => previewMessage(message, { title: "50-video system", formLink, appendFormLink });
assert.equal(p("Hey {first_name}! The guide: {form_link}", L, true), `Hey Jordan! The guide: ${L}`);
assert.equal(p("Hey! Grab the {video_title} guide", L, true), `Hey! Grab the 50-video system guide ${L}`, "appended when the toggle is on");
assert.equal(p("Hey! Grab the guide", L, false), "Hey! Grab the guide", "toggle off: nothing appended");
assert.equal(p("Form: {form_link}", null, true), "Form:", "no landing page: the placeholder is dropped, never a fake link");

// Delivery lines are honest per platform.
const entry = {
  platforms: [
    { platform: "instagram", label: "Instagram DM", note: "Sent as a private reply", available: true, reason: null },
    { platform: "tiktok", label: "TikTok public reply", note: "TikTok does not let an app message a commenter privately", available: true, reason: null },
    { platform: "youtube", label: "YouTube public reply", note: "n", available: false, reason: "This video is not scheduled to YouTube." },
    { platform: "x", label: "X DM (any X post)", note: "n", available: false, reason: "Connect X first." },
  ],
} as never;
assert.deepEqual(deliveryLines(entry, ["tiktok"]), [
  "TikTok public reply: TikTok does not let an app message a commenter privately",
  "YouTube public reply: This video is not scheduled to YouTube.",
  "X DM (any X post): Connect X first.",
]);

// Save is enabled only when something changed.
const saved = { keyword: "SYSTEM", message: "Hi", appendFormLink: true, platforms: [{ platform: "tiktok", on: true }, { platform: "instagram", on: false }] } as never;
assert.equal(entryDirty(saved, { keyword: "SYSTEM ", message: "Hi", appendFormLink: true, platforms: ["tiktok"] }), false);
assert.equal(entryDirty(saved, { keyword: "SYSTEM", message: "Hi", appendFormLink: true, platforms: ["tiktok", "instagram"] }), true);
assert.equal(entryDirty(saved, { keyword: "SYSTEM", message: "Hi", appendFormLink: false, platforms: ["tiktok"] }), true);

// ---- L1 reply safety ----
// Item 9: a YouTube (or TikTok) only video hides the DM box; Instagram and X keep it.
assert.deepEqual(entryFields(["youtube"]), { dm: false, replies: "required" }, "YouTube shows only the public reply variants");
assert.equal(entryFields(["instagram", "x"]).dm, true);
assert.equal(entryDirty(saved, { keyword: "SYSTEM", message: "changed while hidden", appendFormLink: true, platforms: ["tiktok"] }), false, "a hidden DM box never makes it dirty");
// Item 1: the variants make it dirty; blanks do not.
const savedL1 = { ...(saved as object), replies: ["A", "B"], safety: { extraKeywords: [], excludeWords: [], delayMinSec: 20, delayMaxSec: 90, autoPauseAfter: 5 }, platforms: [{ platform: "tiktok", on: true, accountId: "sa-tt", hourlyCap: 30 }] } as never;
const S = { extraKeywords: [], excludeWords: [], delayMinSec: 20, delayMaxSec: 90, autoPauseAfter: 5 };
assert.equal(entryDirty(savedL1, { keyword: "SYSTEM", message: "", appendFormLink: true, platforms: ["tiktok"], replies: ["A", "B", " "], safety: S, caps: { "sa-tt": 30 } }), false);
assert.equal(entryDirty(savedL1, { keyword: "SYSTEM", message: "", appendFormLink: true, platforms: ["tiktok"], replies: ["B", "A"], safety: S, caps: { "sa-tt": 30 } }), true, "reordered");
assert.equal(entryDirty(savedL1, { keyword: "SYSTEM", message: "", appendFormLink: true, platforms: ["tiktok"], replies: ["A", "B"], safety: { ...S, delayMaxSec: 120 }, caps: { "sa-tt": 30 } }), true, "a safety setting");
assert.equal(entryDirty(savedL1, { keyword: "SYSTEM", message: "", appendFormLink: true, platforms: ["tiktok"], replies: ["A", "B"], safety: S, caps: { "sa-tt": 12 } }), true, "a channel's cap");
assert.deepEqual(moveItem(["a", "b", "c"], 0, 1), ["b", "a", "c"]);
assert.deepEqual(moveItem(["a", "b", "c"], 2, -1), ["a", "c", "b"]);
assert.deepEqual(moveItem(["a", "b"], 0, -1), ["a", "b"], "the first cannot go up");
assert.deepEqual(parseWords("guide, Link\nfree guide,, LINK, "), ["guide", "Link", "free guide"]);
// Item 7: the preview fills the merge fields with sample values.
assert.equal(previewMessage("{commenter_name} said {keyword} for /v/{slug}", { title: "T", formLink: null, appendFormLink: false, keyword: "LINK", slug: "my-video" }), "Jordan Reyes said LINK for /v/my-video");
assert.equal(previewMessage("{keyword} {slug}", { title: "T", formLink: null, appendFormLink: false }), "LINK sample-video", "sample values before a keyword is typed");
assert.deepEqual(
  pipelineLines({ variant: { index: 1, of: 5 }, pipeline: { link: "https://torerone.com/v/x?utm_source=youtube", delaySec: 47, hourly: { used: 3, cap: 30, wouldQueue: false }, quota: { repliesLeft: 180, wouldQueue: false, resetsAt: "", line: "180 replies left today, resets at midnight Pacific" }, posted: false } }),
  ["Variant 2 of 5", "Waits 47 s first", "This hour: 3 of 30 replies", "YouTube quota: 180 replies left today, resets at midnight Pacific", "Link: https://torerone.com/v/x?utm_source=youtube"],
);
assert.equal(/midnight Pacific/.test(pipelineLines({ variant: null, pipeline: { link: null, delaySec: null, hourly: null, quota: { repliesLeft: 0, wouldQueue: true, resetsAt: "", line: "" }, posted: false } })[0]!), true);
// Items 2, 5, 8: the quota bar, the safety summary, the card's badges (compact, no rate without clicks).
assert.equal(pipelineLines({ variant: null, wouldSend: { text: "Here https://torerone.com/v/x?a=1" }, pipeline: { link: "https://torerone.com/v/x?a=1", delaySec: 5, hourly: null, quota: null, posted: false } }).join("|"), "Waits 5 s first", "the link is not repeated when the text shows it");
assert.equal(quotaPct({ units: 2500, budget: 10000 }), 25);
assert.equal(quotaPct({ units: 12000, budget: 10000 }), 100);
assert.equal(safetySummary(S, 30), "Waits 20 to 90 s, 30 replies an hour, pauses after 5 failures");
assert.equal(safetySummary({ ...S, autoPauseAfter: 0 }, null), "Waits 20 to 90 s, never pauses itself");
assert.deepEqual(badgeItems({ replies: 12, visits: 40, leads: 5, rate: 0.125 }).map((b) => b.text), ["12 replies", "40 clicks", "5 leads", "13%"]);
assert.deepEqual(badgeItems({ replies: 1, visits: 0, leads: 1, rate: null }).map((b) => b.text), ["1 reply", "0 clicks", "1 lead"]);
assert.deepEqual(badgeItems(undefined), [], "an older API: no badges");
assert.equal(badgeItems({ replies: 1234, visits: 5678, leads: 90, rate: 0.016 }).every((b) => b.text.length <= 14), true, "short enough for a 360px card");

console.log("videoTriggers.check ok");
