// Keyword triggers on more platforms (J1): delivery per platform, the
// Torerone-only predicate, problems, calendar links and binding, the Zernio
// reply input (no DM fields), the video and form link variables, the picker
// tabs and the dry run.
import assert from "node:assert/strict";
import {
  bindStateOf,
  deliveryOf,
  DELIVERY_LABEL,
  fillFormLink,
  fillText,
  fillVideo,
  formLinkUrl,
  isLandingSlug,
  isNewTriggerPlatform,
  isOwnBrand,
  linkAllows,
  linkTarget,
  pickAutomation,
  simulateTrigger,
  triggerPatchSchema,
  triggerProblems,
  triggerTemplate,
  videoTab,
  dmAutomationPatchSchema,
  type DmAutomationConfig,
} from "./index";

// The Torerone-only gate: the brand name, as the calendar's X tick always did.
assert.equal(isOwnBrand("Torerone"), true);
assert.equal(isOwnBrand("  TORERONE "), true);
for (const n of ["Dud Rents", "Caleb", "Jacoby", "Dudley", "Torerone LLC", "", null, undefined]) assert.equal(isOwnBrand(n), false, `not own brand: ${n}`);

// Delivery per platform: DMs only where an API can send one.
assert.equal(deliveryOf("instagram"), "dm");
assert.equal(deliveryOf("x"), "dm");
for (const p of ["tiktok", "youtube"]) {
  assert.equal(deliveryOf(p), "reply", `${p} is public reply only`);
  assert.equal(DELIVERY_LABEL(p), "Posts a public reply");
}
assert.equal(DELIVERY_LABEL("instagram"), "Sends a DM");
assert.equal(DELIVERY_LABEL("x"), "Sends a DM, or a public reply");
assert.equal(isNewTriggerPlatform("tiktok"), true);
assert.equal(isNewTriggerPlatform("instagram"), false, "Instagram stays on the F4 routes");
assert.equal(isNewTriggerPlatform("linkedin"), false, "LinkedIn keyword replies are not offered");

// The F4 patch route stays exactly as it was: the new fields are refused there.
assert.equal(dmAutomationPatchSchema.safeParse({ replyIfDmFails: true }).success, false);
assert.equal(dmAutomationPatchSchema.safeParse({ appendFormLink: false }).success, false);
assert.equal(dmAutomationPatchSchema.safeParse({ keywords: ["GUIDE"] }).success, true);
assert.equal(triggerPatchSchema.safeParse({ replyIfDmFails: true, appendFormLink: false }).success, true);

const cfg = (p: Partial<DmAutomationConfig> = {}, platform: "tiktok" | "youtube" | "x" = "tiktok"): DmAutomationConfig => ({
  ...triggerTemplate(platform, "comment_link"),
  keywords: ["GUIDE"],
  steps: [{ type: "message", text: "Here it is: {video_link}", button: null }],
  ...p,
});

// Templates: X falls back to a public reply by default; the others reply only.
assert.equal(triggerTemplate("x", "comment_link").replyIfDmFails, true);
assert.ok(triggerTemplate("x", "comment_link").publicReplies.length > 0);
assert.equal(triggerTemplate("tiktok", "comment_link").replyIfDmFails, false);
assert.equal(triggerTemplate("youtube", "blank").trigger, "comment");
// Public replies answer every matching comment (once per comment); a DM goes once per person.
for (const p of ["tiktok", "youtube"] as const) assert.equal(triggerTemplate(p, "comment_link").oncePerContact, false, `${p} replies to every comment`);
assert.equal(triggerTemplate("x", "comment_link").oncePerContact, true);

// Problems, per platform.
assert.deepEqual(triggerProblems(cfg(), { platform: "tiktok", linked: true }), []);
assert.ok(triggerProblems(cfg({ steps: [{ type: "message", text: " ", button: null }] }), { platform: "youtube", linked: false }).includes("Write the reply."));
assert.ok(triggerProblems(cfg({ steps: [{ type: "message", text: " ", button: null }] }, "x"), { platform: "x", linked: false }).includes("Write the DM."));
assert.deepEqual(triggerProblems(cfg({ steps: [{ type: "message", text: "Hi {first_name}", button: null }] }), { platform: "youtube", linked: false }), [], "the worker fills names on every platform");
assert.deepEqual(triggerProblems(cfg({ steps: [{ type: "message", text: "Hi {first_name}", button: null }] }, "x"), { platform: "x", linked: false }), []);
assert.ok(triggerProblems(cfg(), { platform: "tiktok", linked: false }).some((p) => p.includes("Link a calendar video")), "video variables need a linked video");
assert.ok(triggerProblems(cfg({ trigger: "dm_keyword" }), { platform: "youtube", linked: true }).some((p) => p.startsWith("Only comment keywords")));
assert.ok(triggerProblems(cfg({ publicReplyOn: true, publicReplies: [] }, "x"), { platform: "x", linked: false }).some((p) => p.startsWith("Add a public reply")));
// {form_link}: only with a landing page behind it.
const withForm = cfg({ steps: [{ type: "message", text: "Fill out the form: {form_link}", button: null }] });
assert.ok(triggerProblems(withForm, { platform: "tiktok", linked: true, formLink: null }).some((p) => p.includes("no landing page yet")));
assert.ok(triggerProblems(withForm, { platform: "tiktok", linked: false }).some((p) => p.includes("with a landing page")));
assert.deepEqual(triggerProblems(withForm, { platform: "tiktok", linked: true, formLink: "https://torerone.com/v/guide" }), []);

// Calendar links: the target on the rule's account and platform, or a clear refusal.
const targets = [
  { socialAccountId: "sa-ig", platform: "instagram", status: "posted", scheduledAt: null, platformPostId: "17900000000000001", remoteUrl: "https://instagram.com/p/x" },
  { socialAccountId: "sa-tt", platform: "tiktok", status: "scheduled", scheduledAt: "2026-12-10T15:00:00Z", platformPostId: null, remoteUrl: null },
];
const tt = linkTarget({ socialAccountId: "sa-tt", platform: "tiktok" }, targets);
assert.ok(tt.ok && tt.target.platform === "tiktok");
const wrong = linkTarget({ socialAccountId: "sa-yt", platform: "youtube", handle: "samplechannel" }, targets);
assert.ok(!wrong.ok && wrong.reason.startsWith("This video is not scheduled to YouTube on @samplechannel."), "wrong platform is blocked with a clear message");
assert.equal(linkTarget({ socialAccountId: "sa-ig2", platform: "instagram" }, targets).ok, false, "same platform, other account: blocked too");

// Binding: a previous video binds at once, a scheduled one waits for its post id.
assert.deepEqual(bindStateOf(targets[0]!, "17900000000000001"), { bindStatus: "bound", boundPostId: "17900000000000001", boundUrl: "https://instagram.com/p/x", bindError: null });
const waiting = bindStateOf(targets[1]!, null);
assert.equal(waiting.bindStatus, "waiting");
assert.match(waiting.bindError!, /^Waiting for publish/);
assert.match(bindStateOf({ status: "failed", platform: "tiktok", remoteUrl: null }, null).bindError!, /failed/);
assert.match(bindStateOf({ status: "posted", platform: "youtube", remoteUrl: "u" }, null).bindError!, /post id/);

// linkAllows and the picker: unlinked answers everything, bound only its post, waiting nothing.
assert.equal(linkAllows({}, "p1"), true);
assert.equal(linkAllows({ bindStatus: "bound", boundPostId: "p1" }, "p1"), true);
assert.equal(linkAllows({ bindStatus: "bound", boundPostId: "p1" }, "p2"), false);
assert.equal(linkAllows({ bindStatus: "waiting", boundPostId: null }, "p1"), false);
const at = new Date("2026-12-01T00:00:00Z");
const rules = [
  { id: "wide", config: cfg(), createdAt: new Date(at.getTime() - 3000) },
  { id: "bound", config: cfg(), createdAt: new Date(at.getTime() - 1000), bindStatus: "bound", boundPostId: "v2" },
  { id: "wait", config: cfg(), createdAt: new Date(at.getTime() - 2000), bindStatus: "waiting", boundPostId: null },
];
assert.equal(pickAutomation(rules, { kind: "comment", text: "guide pls", mediaId: "v2", at })?.automation.id, "bound", "the rule bound to that video wins");
assert.equal(pickAutomation(rules, { kind: "comment", text: "guide pls", mediaId: "v9", at })?.automation.id, "wide", "other videos: the account-wide rule");
assert.equal(pickAutomation([rules[2]!], { kind: "comment", text: "guide pls", mediaId: "v2", at }), null, "a waiting rule answers nothing");
// Existing Instagram rules (no link) behave exactly as before.
assert.equal(pickAutomation([{ config: { ...cfg(), scope: "posts", postIds: ["17900000000000001"] }, createdAt: at }], { kind: "comment", text: "guide", mediaId: "17900000000000001", at })?.keyword, "GUIDE");

const video = { title: "Free starter guide", link: "https://www.tiktok.com/@s/video/7" };

// Template variables.
assert.equal(fillVideo("Watch {video_title}: {video_link}", video), "Watch Free starter guide: https://www.tiktok.com/@s/video/7");
assert.equal(fillVideo("Watch {video_title}", null), "Watch");
assert.equal(fillText("Hi {first_name} ({username})", { name: "Maya Rivera", username: "maya" }), "Hi Maya (@maya)");

// The form link: slug resolution, tracking, expansion and the append toggle.
assert.equal(isLandingSlug("free-starter-guide"), true);
for (const bad of ["Free Guide", "a/b", "-x", "", null, "x".repeat(81)]) assert.equal(isLandingSlug(bad), false, `bad slug ${bad}`);
assert.equal(formLinkUrl("https://torerone.com/", "free-guide"), "https://torerone.com/v/free-guide");
assert.equal(formLinkUrl("", "free-guide"), "https://torerone.com/v/free-guide", "defaults to torerone.com");
assert.equal(formLinkUrl("https://torerone.com", null), null, "no slug: no link, never a made-up one");
assert.equal(
  formLinkUrl("https://torerone.com", "free-guide", { keyword: "GUIDE", platform: "tiktok", medium: "comment" }),
  "https://torerone.com/v/free-guide?kw=GUIDE&utm_source=tiktok&utm_medium=comment&utm_campaign=free-guide&utm_content=GUIDE",
);
const L = "https://torerone.com/v/g";
assert.equal(fillFormLink("Fill this out: {form_link} thanks", L, true), `Fill this out: ${L} thanks`, "placeholder expands in place");
assert.equal(fillFormLink("Fill out the form", L, true), `Fill out the form ${L}`, "appended when missing and the toggle is on");
assert.equal(fillFormLink("Fill out the form", L, false), "Fill out the form", "toggle off: nothing appended");
assert.equal(fillFormLink("{form_link}", L, true), L, "placeholder only");
assert.equal(fillFormLink("Form: {form_link}", null, true), "Form:", "no landing page: the placeholder is dropped, not sent");
assert.equal(fillFormLink("Plain text", null, true), "Plain text", "unlinked rules are untouched");

// Picker tabs.
const now = new Date("2026-12-02T12:00:00Z");
assert.equal(videoTab([{ status: "posted", scheduledAt: "2026-11-30T12:00:00Z" }], now), "previous");
assert.equal(videoTab([{ status: "scheduled", scheduledAt: "2026-12-05T12:00:00Z" }], now), "upcoming");
assert.equal(videoTab([{ status: "scheduled", scheduledAt: "2026-12-20T12:00:00Z" }, { status: "posted", scheduledAt: null }], now), "scheduled");
assert.equal(videoTab([{ status: "failed", scheduledAt: "2026-12-01T12:00:00Z" }], now), "previous");

// The dry run: matched video, exact text, delivery; nothing is sent.
const sim = simulateTrigger(cfg(), { platform: "tiktok", link: { bindStatus: "bound", boundPostId: "7" }, video }, { text: "can I get the guide", postId: "7" }, fillText);
assert.equal(sim.matched, true);
assert.equal(sim.delivery, "reply");
assert.equal(sim.wouldSend!.text, "Here it is: https://www.tiktok.com/@s/video/7");
assert.equal(sim.video!.bound, true);
assert.equal(simulateTrigger(cfg(), { platform: "tiktok", link: { bindStatus: "bound", boundPostId: "7" }, video }, { text: "guide", postId: "8" }, fillText).reason, "a comment on another video");
assert.equal(simulateTrigger(cfg(), { platform: "tiktok", link: { bindStatus: "waiting", boundPostId: null }, video }, { text: "guide", postId: null }, fillText).reason, "the linked video is not published yet");
const xs = simulateTrigger(cfg({ steps: [{ type: "message", text: "Hi {first_name}, here: {form_link}", button: null }] }, "x"), { platform: "x", link: null, video: null, formLink: L }, { text: "GUIDE" }, fillText);
assert.equal(xs.wouldSend!.text, `Hi Jordan, here: ${L}`, "X DMs fill names and the form link");
assert.ok(xs.wouldSend!.fallback, "X shows the public reply it falls back to");
assert.equal(simulateTrigger(cfg(), { platform: "youtube", link: null, video: null }, { text: "hello" }, fillText).matched, false);

console.log("triggers.check ok");
