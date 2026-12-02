import { z } from "zod";
import { DM_TEMPLATES, dmAutomationConfigSchema, keywordHit, linkAllows, type DmAutomationConfig, type DmAutomationView } from "./automations";
import { SAMPLE_MERGE, AUTO_PAUSE_DEFAULT, DELAY_DEFAULT, DELAY_MAX_SEC, entryFields, fillKeywordSlug, isReplyOnly, MAX_VARIANTS, pickRotating, replyPool, type QuotaState, type VideoIssue, type VideoStats } from "./replySafety";
import { PLATFORM_LABELS } from "./types";

/**
 * Keyword triggers on more platforms (J1): TikTok, YouTube and X
 * beside the Instagram automations, each rule on one platform and one account,
 * optionally linked to a calendar video. What each platform can really send is
 * decided here, once, so the API, the worker and the screen say the same thing:
 *
 *  - Instagram: a private DM (the F4 native path, unchanged).
 *  - TikTok, YouTube: a public reply under the comment, every matching
 *    comment, once per comment. Their APIs have no
 *    private reply to a commenter (TikTok's comment-to-message needs an
 *    approved Business Messaging app: a switch, off, see the worker).
 *  - X: a DM when Zernio already has a conversation with that person, else a
 *    public reply (when the rule allows).
 *  All three run in Toreroflow's worker (apps/worker/src/commentTriggers.ts):
 *  comments are read through Zernio's inbox and every processed comment id is
 *  stored, so each comment is answered exactly once, across restarts.
 *
 * Torerone only: every route, screen and worker path for these checks
 * isOwnBrand first (see docs/keyword-triggers-platforms.md, Gating).
 */

/**
 * Tyrone's own brand. There is no own-brand flag on a client, so the brand
 * name decides: the calendar's "posted to X" tick used this first, and every
 * Torerone-only feature now shares this one predicate (API, worker, screen).
 */
export const isOwnBrand = (name: string | null | undefined): boolean => name?.trim().toLowerCase() === "torerone";
export const TORERONE_ONLY = "This is only available on the Torerone brand.";

/** The platforms the new trigger routes run. Instagram and Messenger keep the F4 routes. */
export const NEW_TRIGGER_PLATFORMS = ["tiktok", "youtube", "x"] as const;
export type NewTriggerPlatform = (typeof NEW_TRIGGER_PLATFORMS)[number];
export type TriggerPlatform = "instagram" | "facebook" | NewTriggerPlatform;
export const isNewTriggerPlatform = (p: string): p is NewTriggerPlatform => (NEW_TRIGGER_PLATFORMS as readonly string[]).includes(p);
/** The order the screen offers them in. */
export const TRIGGER_PLATFORM_ORDER: TriggerPlatform[] = ["instagram", "tiktok", "youtube", "x"];

export type Delivery = "dm" | "reply";
export const deliveryOf = (p: string): Delivery => (p === "tiktok" || p === "youtube" ? "reply" : "dm");

export const DELIVERY_LABEL = (p: string): string => (p === "x" ? "Sends a DM, or a public reply" : deliveryOf(p) === "dm" ? "Sends a DM" : "Posts a public reply");

/** The honest one-liner under the delivery label. */
export const DELIVERY_NOTE: Record<"instagram" | NewTriggerPlatform, string> = {
  instagram: "Sent as a private reply to the comment, through Torerone's Meta app.",
  tiktok: "TikTok does not let an app message a commenter privately, so the reply goes under the comment where everyone can see it. Every matching comment gets one reply. Comments are checked about every 2 minutes (Zernio can lag up to 10).",
  youtube: "YouTube has no private messages in its API, so the reply goes under the comment where everyone can see it. Every matching comment gets one reply. Comments are checked about every 2 minutes (Zernio can lag up to 10).",
  x: "X only lets the app DM someone who already has a chat with you. Anyone else gets the public reply instead, when that is on. Checked about every 2 minutes, and X comments can lag up to 10 more.",
};

export const platformLabel = (p: string): string => PLATFORM_LABELS[p as keyof typeof PLATFORM_LABELS] ?? p;
/** "video" where the platform calls it that, else "post". */
export const postWord = (p: string): string => (p === "youtube" || p === "tiktok" ? "video" : "post");

/** Templates a new-platform rule may start from: comment ones only. */
export const NEW_PLATFORM_TEMPLATES: Array<(typeof DM_TEMPLATES)[number]> = ["comment_link", "blank"];

const VIDEO_VARS = /\{video_(title|link)\}/;
export const usesVideoVars = (text: string): boolean => VIDEO_VARS.test(text);

export interface LinkedVideo {
  title: string;
  /** The published post's link; empty while it is not up yet. */
  link: string;
}

/** {video_title} and {video_link}, for the linked calendar video ("" when none). */
export function fillVideo(text: string, v: LinkedVideo | null): string {
  return text
    .replace(/\{video_title\}/g, v?.title ?? "")
    .replace(/\{video_link\}/g, v?.link ?? "")
    .replace(/[ \t]{2,}/g, " ")
    .trim();
}

/** Save in the editor for a new-platform rule: the full config, X's fallback included. */
export const triggerPatchSchema = dmAutomationConfigSchema
  .partial()
  .extend({
    name: z.string().trim().min(1).max(120).optional(),
    folder: z.string().trim().max(40).nullable().optional(),
  })
  .strict();

export const triggerCreateSchema = z
  .object({
    socialAccountId: z.string().min(1).max(64),
    template: z.enum(["comment_link", "blank"]),
    name: z.string().trim().min(1).max(120).optional(),
    folder: z.string().trim().max(40).nullable().optional(),
    /** Start linked to this calendar video (J2's "Add keyword trigger"). */
    linkedPostId: z.string().min(1).max(64).optional(),
  })
  .strict();

export const triggerLinkSchema = z.object({ postId: z.string().min(1).max(64).nullable() }).strict();

/** A new-platform rule's starting config. */
export function triggerTemplate(p: NewTriggerPlatform, template: "comment_link" | "blank"): DmAutomationConfig {
  const base: DmAutomationConfig = {
    trigger: "comment",
    keywords: [],
    matchMode: "contains",
    excludeKeywords: [],
    scope: "all",
    postIds: [],
    steps: [{ type: "message", text: "", button: null }],
    publicReplyOn: false,
    publicReplies: [],
    oncePerContact: true,
    followersOnly: false,
    trackLinks: false,
    alsoDmKeyword: false,
    replyIfDmFails: false,
    appendFormLink: true,
  };
  // Public replies answer every matching comment; a DM goes once per person.
  if (deliveryOf(p) === "reply") base.oncePerContact = false;
  if (template === "blank") return base;
  if (p === "x") return { ...base, replyIfDmFails: true, publicReplies: ["Sent you a DM! If it is not there, check your message requests."] };
  return base;
}

/**
 * What stops a new-platform rule going live, in plain words. Empty means it
 * can publish. `linked`: a calendar video is linked (needed for the video
 * variables).
 */
export function triggerProblems(c: DmAutomationConfig, ctx: { platform: string; linked: boolean; formLink?: string | null }): string[] {
  const out: string[] = [];
  const reply = deliveryOf(ctx.platform) === "reply";
  const text = c.steps[0]?.text ?? "";
  if (c.trigger !== "comment") out.push(`Only comment keywords work on ${platformLabel(ctx.platform)}.`);
  if (c.matchMode !== "any" && !c.keywords.length) out.push("Add at least one keyword, or pick Any.");
  if (!text.trim()) out.push(reply ? "Write the reply." : "Write the DM.");
  if (!reply && c.publicReplyOn && !c.publicReplies.some((r) => r.trim())) out.push("Add a public reply, or turn public replies off.");
  const all = [text, ...c.publicReplies].join(" ");
  if (usesVideoVars(all) && !ctx.linked) out.push("Link a calendar video to use {video_title} or {video_link}.");
  if (all.includes("{form_link}") && !ctx.formLink) out.push(ctx.linked ? "The linked video has no landing page yet, so {form_link} has nothing to point to. Take it out, or create the landing page first." : "Link a calendar video with a landing page to use {form_link}.");
  return out;
}

// ---------------------------------------------------------------------------
// Calendar links
// ---------------------------------------------------------------------------

export interface LinkTargetRow {
  socialAccountId: string;
  platform: string;
  status: string;
  scheduledAt: Date | string | null;
  platformPostId: string | null;
  remoteUrl: string | null;
}

/** The calendar post's target on the rule's account, or why it cannot be linked. */
export function linkTarget<T extends LinkTargetRow>(rule: { socialAccountId: string; platform: string; handle?: string }, targets: T[]): { ok: true; target: T } | { ok: false; reason: string } {
  const target = targets.find((t) => t.socialAccountId === rule.socialAccountId && t.platform === rule.platform);
  if (target) return { ok: true, target };
  const name = platformLabel(rule.platform);
  const on = rule.handle ? ` on @${rule.handle.replace(/^@/, "")}` : "";
  return { ok: false, reason: `This video is not scheduled to ${name}${on}. Pick a video that posts there, or add ${name} to it on the calendar.` };
}

export interface BindState {
  bindStatus: "bound" | "waiting";
  boundPostId: string | null;
  boundUrl: string | null;
  bindError: string | null;
}

/** Where a linked rule stands for its target: bound once the platform's post id is known, else waiting. */
export function bindStateOf(target: Pick<LinkTargetRow, "status" | "platform" | "remoteUrl">, platformPostId: string | null): BindState {
  const name = platformLabel(target.platform);
  if (target.status === "posted" && platformPostId) return { bindStatus: "bound", boundPostId: platformPostId, boundUrl: target.remoteUrl, bindError: null };
  const why =
    target.status === "posted" ? `Published, waiting for ${name} to report the post id.`
    : target.status === "failed" ? `The ${name} post failed. It binds once it is retried and goes up.`
    : `Waiting for publish: it binds when the video goes up on ${name}.`;
  return { bindStatus: "waiting", boundPostId: null, boundUrl: null, bindError: why };
}

// ---------------------------------------------------------------------------
// The calendar video picker
// ---------------------------------------------------------------------------

export const VIDEO_TABS = [
  { id: "upcoming", label: "Upcoming" },
  { id: "scheduled", label: "Scheduled" },
  { id: "previous", label: "Previous" },
] as const;
export type VideoTab = (typeof VIDEO_TABS)[number]["id"];
const WEEK = 7 * 24 * 3600_000;

/**
 * Previous: nothing left to publish. Upcoming: the next platform goes up within
 * a week. Scheduled: later than that.
 */
export function videoTab(targets: Array<{ status: string; scheduledAt: Date | string | null }>, now = new Date()): VideoTab {
  const open = targets.filter((t) => t.status === "scheduled" || t.status === "publishing");
  if (!open.length) return "previous";
  const next = Math.min(...open.map((t) => (t.scheduledAt ? new Date(t.scheduledAt).getTime() : Infinity)));
  return next - now.getTime() <= WEEK ? "upcoming" : "scheduled";
}

export interface CalendarVideoView {
  postId: string;
  title: string;
  thumbUrl: string | null;
  /** The next publish time, or when it went up. */
  at: string | null;
  tab: VideoTab;
  targets: Array<{ platform: string; socialAccountId: string; handle: string | null; status: string; remoteUrl: string | null }>;
}

export interface TriggerLinkView {
  postId: string;
  title: string;
  thumbUrl: string | null;
  at: string | null;
  /** any: an X rule, which answers the keyword on any X post (X is not on the calendar). */
  bindStatus: "bound" | "waiting" | "any";
  boundPostId: string | null;
  boundUrl: string | null;
  bindError: string | null;
}

/** A rule as the trigger routes return it: the F4 view plus where it runs and what it is linked to. */
export type TriggerView = Omit<DmAutomationView, "platform"> & {
  platform: TriggerPlatform;
  delivery: Delivery;
  link: TriggerLinkView | null;
};

export interface TriggerTestResult {
  matched: boolean;
  keyword: string | null;
  reason: string | null;
  delivery: Delivery;
  video: { title: string; link: string; bound: boolean } | null;
  /** L1: which public reply variant it would post (YouTube, TikTok, X's fallback). */
  variant: { index: number; of: number } | null;
  wouldSend: {
    /** What goes out first: the DM (Instagram, X) or the public reply (TikTok, YouTube). */
    text: string;
    /** A public reply posted after the DM (X with public replies on). */
    publicReply: string | null;
    /** X: what is posted in public when the DM cannot go. */
    fallback: string | null;
  } | null;
  problems: string[];
}

/** The dry run: the matcher on a sample comment, and what would go out. Nothing is sent. */
export function simulateTrigger(
  c: DmAutomationConfig,
  ctx: {
    platform: string;
    link: { bindStatus: string | null; boundPostId: string | null } | null;
    video: LinkedVideo | null;
    formLink?: string | null;
    /** L1: the landing page slug for {slug}, the variant used last on this video, and the random pick (tests). */
    slug?: string | null;
    lastVariant?: number | null;
    rand?: number;
  },
  sample: { text: string; postId?: string | null; who?: { name?: string | null; username?: string | null } },
  fill: (text: string, who: { name?: string | null; username?: string | null }) => string,
): Omit<TriggerTestResult, "problems"> {
  const delivery = deliveryOf(ctx.platform);
  const video = ctx.video ? { ...ctx.video, bound: ctx.link?.bindStatus === "bound" } : null;
  const base = { delivery, video, variant: null };
  if (ctx.link?.bindStatus && sample.postId !== undefined && !linkAllows(ctx.link, sample.postId ?? null)) {
    return { ...base, matched: false, keyword: null, reason: ctx.link.bindStatus === "waiting" ? "the linked video is not published yet" : "a comment on another video", wouldSend: null };
  }
  const k = keywordHit(c, sample.text);
  if (k === null) return { ...base, matched: false, keyword: null, reason: "no keyword", wouldSend: null };
  const who = sample.who ?? { name: SAMPLE_MERGE.name, username: SAMPLE_MERGE.username };
  const f = (t: string) => fillFormLink(fillVideo(fillKeywordSlug(fill(t, who), { keyword: k || c.keywords[0] || "", slug: ctx.slug ?? null }), ctx.video), ctx.formLink ?? null, c.appendFormLink);
  // L1: public replies rotate through the variants; the dry run shows the one it would pick.
  const pool = replyPool(c);
  const variant = pickRotating(pool.length, ctx.lastVariant ?? null, ctx.rand);
  const chosen = pool[variant] ?? null;
  const first = delivery === "reply" ? f(chosen ?? "") : f(c.steps[0]?.text ?? "");
  const pub = c.publicReplies.find((r) => r.trim()) ?? null;
  return {
    ...base,
    matched: true,
    keyword: k,
    reason: null,
    variant: delivery === "reply" || ctx.platform === "x" ? { index: variant, of: pool.length } : null,
    wouldSend: {
      text: first,
      publicReply: delivery === "dm" && c.publicReplyOn && pub ? f(pub) : null,
      fallback: ctx.platform === "x" && c.replyIfDmFails ? f(chosen ?? c.steps[0]?.text ?? "") : null,
    },
  };
}

// ---------------------------------------------------------------------------
// The video's form link: https://torerone.com/v/<slug> (K1 landing pages)
// ---------------------------------------------------------------------------

export const FORM_LINK_VAR = "{form_link}";
export const LANDING_BASE_DEFAULT = "https://torerone.com";
/** Shown where the link would be when the video has no landing page yet. Never a made-up link. */
export const NO_LANDING_PAGE = "Landing page not created yet";

/** Landing page slugs are lower case words and digits joined by dashes (K1's model). */
export const isLandingSlug = (s: string | null | undefined): s is string => !!s && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(s) && s.length <= 80;

/**
 * The form link a DM or reply carries, with the tracking K1's leads read:
 * kw, utm_source (the platform), utm_medium (dm, or comment for a public
 * reply, or post for a link in a post's caption, L3) and utm_campaign (the
 * slug). Null without a valid slug.
 */
export function formLinkUrl(base: string, slug: string | null | undefined, track?: { keyword?: string | null; platform?: string | null; medium?: "dm" | "comment" | "post" }): string | null {
  if (!isLandingSlug(slug)) return null;
  const root = `${(base || LANDING_BASE_DEFAULT).replace(/\/+$/, "")}/v/${slug}`;
  if (!track) return root;
  const q = new URLSearchParams();
  if (track.keyword) q.set("kw", track.keyword);
  if (track.platform) q.set("utm_source", track.platform);
  q.set("utm_medium", track.medium ?? "dm");
  q.set("utm_campaign", slug);
  // L2: the keyword rides along as utm_content too, so leads read it per touch.
  if (track.keyword) q.set("utm_content", track.keyword);
  return `${root}?${q}`;
}

/** The utm_source values a tracked link can carry (L2). LinkedIn is for links pasted into a post, never a keyword rule. */
export const UTM_SOURCES = ["youtube", "instagram", "tiktok", "x", "linkedin"] as const;
export type UtmSource = (typeof UTM_SOURCES)[number];
export const UTM_SOURCE_LABEL: Record<UtmSource, string> = { youtube: "YouTube", instagram: "Instagram", tiktok: "TikTok", x: "X", linkedin: "LinkedIn" };

/** utm_medium for a link on a platform: dm where the keyword answer is a private message, comment where it is a public reply or a post. */
export const utmMediumFor = (platform: string): "dm" | "comment" => (platform === "instagram" || platform === "x" ? "dm" : "comment");

/** The tracked link for each source, the Copy button's choices (L2). Null without a valid slug. */
export function trackedLinks(base: string, slug: string | null | undefined, keyword: string | null | undefined): Record<UtmSource, string> | null {
  if (!isLandingSlug(slug)) return null;
  return Object.fromEntries(UTM_SOURCES.map((s) => [s, formLinkUrl(base, slug, { keyword: keyword || null, platform: s, medium: utmMediumFor(s) })!])) as Record<UtmSource, string>;
}

/**
 * The message with its form link: {form_link} expands to the link; with no
 * {form_link} in it and appendFormLink on, the link goes at the end. No link
 * (no landing page yet, or no linked video): the text goes out as written and
 * any {form_link} is dropped rather than sent as a placeholder.
 */
export function fillFormLink(text: string, link: string | null, appendFormLink: boolean): string {
  const has = text.includes(FORM_LINK_VAR);
  let out = link ? text.split(FORM_LINK_VAR).join(link) : text.split(FORM_LINK_VAR).join("");
  if (link && !has && appendFormLink) out = `${out.trimEnd()}${out.trim() ? " " : ""}${link}`;
  return out.replace(/[ \t]{2,}/g, " ").trim();
}

// ---------------------------------------------------------------------------
// The per-video entry (Create > Workflows, the approved v2 mockup): one
// keyword and one message for a calendar video, switched on per platform.
// Each platform is still its own rule underneath (one platform, one account).
// ---------------------------------------------------------------------------

export const ENTRY_PLATFORMS = ["instagram", "tiktok", "youtube", "x"] as const;
export type EntryPlatform = (typeof ENTRY_PLATFORMS)[number];

/** The chip's honest label: what really goes out on that platform. */
export const entryLabel = (p: string): string =>
  p === "instagram" ? "Instagram DM" : p === "x" ? "X DM (any X post)" : `${platformLabel(p)} public reply`;

/**
 * X is not on the calendar (Toreroflow never posts to X), so an X rule in a
 * video's entry carries that video's title and form link and answers its
 * keyword on any X post; the keyword is what picks the video.
 */
export const X_ANY_POST = "X posts are not on the calendar, so this answers the keyword on any of your X posts, with this video's form link.";

const word = z.string().trim().min(1).max(60);

export const videoEntrySchema = z
  .object({
    keyword: z.string().trim().min(1, "Type the trigger keyword.").max(60),
    /** The DM (Instagram, X). Empty is fine when only public-reply platforms are on (L1, item 9). */
    message: z.string().trim().max(1000).default(""),
    appendFormLink: z.boolean().default(true),
    platforms: z.array(z.enum(ENTRY_PLATFORMS)).max(4),
    /** L1: the public reply variants (YouTube, TikTok; X's fallback), one picked per reply. */
    replies: z.array(z.string().trim().max(1000)).max(MAX_VARIANTS).default([]),
    /** L1: more words that trigger it, and words that stop it. */
    extraKeywords: z.array(word).max(10).default([]),
    excludeWords: z.array(word).max(20).default([]),
    /** L1: the random wait before each reply, and the auto-pause threshold. */
    delayMinSec: z.number().int().min(0).max(DELAY_MAX_SEC).optional(),
    delayMaxSec: z.number().int().min(0).max(DELAY_MAX_SEC).optional(),
    autoPauseAfter: z.number().int().min(0).max(50).optional(),
  })
  .strict();
export type VideoEntryInput = z.input<typeof videoEntrySchema>;

export const videoEntryTestSchema = videoEntrySchema.partial().extend({ text: z.string().max(1000).default("") }).strict();

/**
 * The reply variants the entry really uses: the list as typed (blanks
 * dropped), else the message as the one variant (an older screen that only
 * sends the message keeps working).
 */
export const entryReplies = (e: { message?: string; replies?: string[] }): string[] => {
  const list = (e.replies ?? []).map((r) => r.trim()).filter(Boolean);
  return list.length ? list : (e.message ?? "").trim() ? [(e.message ?? "").trim()] : [];
};

/** One platform's rule config from the entry. */
export function entryConfig(p: string, e: Pick<VideoEntryInput, "keyword" | "message" | "appendFormLink" | "replies" | "extraKeywords" | "excludeWords">): DmAutomationConfig {
  const base = p === "instagram" ? null : triggerTemplate(p as NewTriggerPlatform, "comment_link");
  const replies = entryReplies(e);
  const message = (e.message ?? "").trim();
  const extra = (e.extraKeywords ?? []).map((k) => k.trim()).filter((k) => k && k.toLowerCase() !== e.keyword.trim().toLowerCase());
  return {
    trigger: "comment",
    keywords: [e.keyword.trim(), ...new Set(extra)].slice(0, 20),
    // L1: whole words after normalising case, punctuation and emoji ("link!", "Link." match LINK; "linkedin" does not).
    matchMode: "word",
    excludeKeywords: [...new Set((e.excludeWords ?? []).map((k) => k.trim()).filter(Boolean))].slice(0, 20),
    scope: "all",
    postIds: [],
    // YouTube and TikTok post a reply variant; Instagram and X send the DM.
    steps: [{ type: "message", text: isReplyOnly(p) ? (replies[0] ?? "") : message, button: null }],
    publicReplyOn: false,
    // The variants: YouTube and TikTok rotate through them; X falls back to them (else to the DM).
    publicReplies: isReplyOnly(p) ? replies : p === "x" ? (replies.length ? replies : message ? [message] : []) : [],
    // L1: every platform answers a commenter once per video (the worker dedupes by commenter and video).
    oncePerContact: deliveryOf(p) === "dm",
    followersOnly: false,
    trackLinks: p === "instagram",
    alsoDmKeyword: false,
    replyIfDmFails: base?.replyIfDmFails ?? false,
    appendFormLink: e.appendFormLink ?? true,
  };
}

/** What the entry needs before it saves, per entryFields: the DM when a DM platform is on, a variant when a reply platform is. */
export function entryInputProblems(e: Pick<VideoEntryInput, "message" | "replies" | "platforms" | "delayMinSec" | "delayMaxSec">): string[] {
  const f = entryFields(e.platforms);
  const out: string[] = [];
  if (e.platforms.length && f.dm && !(e.message ?? "").trim()) out.push("Write the DM message.");
  if (f.replies === "required" && !entryReplies(e).length) out.push("Add at least one public reply.");
  if (e.delayMinSec !== undefined && e.delayMaxSec !== undefined && e.delayMinSec > e.delayMaxSec) out.push("The shortest wait has to be less than the longest.");
  return out;
}

export interface VideoEntryPlatform {
  platform: EntryPlatform;
  label: string;
  delivery: Delivery;
  note: string;
  accountId: string | null;
  handle: string | null;
  available: boolean;
  /** Why the chip cannot switch on, or what it means (X), for the screen. */
  reason: string | null;
  on: boolean;
  ruleId: string | null;
  status: "draft" | "live" | "paused" | null;
  /** Live but not answering yet, and why. */
  waiting: string | null;
  runs: number;
  sent: number;
  /** L1: replies this channel may post per hour (TikTok, YouTube, X), null for Instagram. */
  hourlyCap: number | null;
  /** L1: set when the worker paused this platform's rule after failures in a row. */
  autoPaused: { at: string; reason: string } | null;
}

/** L1: the reply safety settings an entry carries (the same on each of its platform rules). */
export interface EntrySafety {
  extraKeywords: string[];
  excludeWords: string[];
  delayMinSec: number;
  delayMaxSec: number;
  autoPauseAfter: number;
}
export const ENTRY_SAFETY_DEFAULT: EntrySafety = { extraKeywords: [], excludeWords: [], delayMinSec: DELAY_DEFAULT.min, delayMaxSec: DELAY_DEFAULT.max, autoPauseAfter: AUTO_PAUSE_DEFAULT };

/** L1: what the video's card and entry show about its replies. */
export interface VideoHealth {
  issue: VideoIssue | null;
  queued: number;
  /** Why the oldest queued reply waits (quota, hourly cap, delay), or null. */
  queuedReason: string | null;
  needsApproval: number;
}

export interface VideoEntryView {
  postId: string;
  title: string;
  thumbUrl: string | null;
  keyword: string;
  message: string;
  appendFormLink: boolean;
  formLink: string | null;
  formLinkBare: string | null;
  formLinkNote: string | null;
  /** L2: the tracked link per utm_source, what the entry's Copy copies. Null without a landing page. */
  trackedLinks: Record<UtmSource, string> | null;
  platforms: VideoEntryPlatform[];
  /** L1: the public reply variants, the safety settings, replies and conversion, and problems. */
  replies: string[];
  safety: EntrySafety;
  slug: string | null;
  stats: VideoStats;
  health: VideoHealth;
}

/** L1: GET /clients/:id/triggers/quota. */
export type TriggerQuotaView = QuotaState & { line: string; queued: number; hasYouTube: boolean };
