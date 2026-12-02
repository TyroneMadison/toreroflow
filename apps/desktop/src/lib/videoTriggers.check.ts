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
import { cardGroup, deliveryLines, entryDirty, hasFormLinkVar, insertToken, pickerList, previewMessage, type PickerVideo } from "./videoTriggers";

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

console.log("videoTriggers.check ok");
