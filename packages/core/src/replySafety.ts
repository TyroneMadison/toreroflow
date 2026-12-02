/**
 * Reply safety for the keyword triggers (L1, Torerone only): the rules the
 * API, the worker and the Workflows screen share, pure so replySafety.check.ts
 * pins them. Rotating reply variants, the YouTube quota day (it resets at
 * midnight America/Los_Angeles), the random delay and per-hour cap, failure
 * kinds and auto-pause, loop prevention, merge fields and conversion.
 */

// ---------------------------------------------------------------------------
// Which fields a video's entry shows (item 9)
// ---------------------------------------------------------------------------

/** Platforms whose keyword answer is a public reply only (platform-capabilities.md): no DM box for them. */
export const REPLY_ONLY_PLATFORMS = ["youtube", "tiktok"] as const;
export const isReplyOnly = (p: string): boolean => (REPLY_ONLY_PLATFORMS as readonly string[]).includes(p);

/**
 * What the entry asks for, given the platforms switched on: the DM box only
 * when a platform that really sends a DM is on (Instagram, X), the reply
 * variants when a public-reply platform is on (required), or as X's fallback
 * public reply (optional). Nothing on yet: the DM box and optional variants.
 */
export function entryFields(platforms: string[]): { dm: boolean; replies: "required" | "optional" | null } {
  if (!platforms.length) return { dm: true, replies: "optional" };
  const dm = platforms.some((p) => !isReplyOnly(p));
  const replies = platforms.some(isReplyOnly) ? "required" : platforms.includes("x") ? "optional" : null;
  return { dm, replies };
}

// ---------------------------------------------------------------------------
// Rotating reply variants (item 1)
// ---------------------------------------------------------------------------

export const MAX_VARIANTS = 20;
export const VARIANT_HINT_AT = 5;
export const VARIANT_HINT = "Add at least 5 so YouTube does not see the same reply";

/** The variants a public reply is picked from: the rule's list, else its one message. */
export function replyPool(c: { steps: Array<{ text: string }>; publicReplies: string[] }): string[] {
  const list = c.publicReplies.map((r) => r.trim()).filter(Boolean);
  if (list.length) return list;
  const one = c.steps[0]?.text.trim() ?? "";
  return one ? [one] : [];
}

/**
 * A random variant index out of n, never `last` (the variant this rule used
 * on the same video last time) when there is another to pick.
 */
export function pickRotating(n: number, last: number | null | undefined, rand = Math.random()): number {
  if (n <= 1) return 0;
  const r = Math.min(Math.max(rand, 0), 0.999999);
  if (last === null || last === undefined || last < 0 || last >= n) return Math.floor(r * n);
  const i = Math.floor(r * (n - 1));
  return i >= last ? i + 1 : i;
}

// ---------------------------------------------------------------------------
// Merge fields (item 7)
// ---------------------------------------------------------------------------

export const MERGE_FIELDS = ["{commenter_name}", "{first_name}", "{keyword}", "{slug}", "{form_link}", "{video_title}"] as const;
export const SAMPLE_MERGE = { name: "Jordan Reyes", username: "jordan_r", slug: "sample-video", keyword: "LINK" } as const;

/** {keyword} and {slug}: the keyword that matched and the landing page slug ("" without one). */
export function fillKeywordSlug(text: string, v: { keyword?: string | null; slug?: string | null }): string {
  return text.replace(/\{keyword\}/g, v.keyword ?? "").replace(/\{slug\}/g, v.slug ?? "");
}

// ---------------------------------------------------------------------------
// YouTube quota (item 2): the project budget, per Pacific day
// ---------------------------------------------------------------------------

export const QUOTA_TZ = "America/Los_Angeles";
export const YT_DAILY_DEFAULT = 10_000;
/** comments.insert (https://developers.google.com/youtube/v3/docs/comments/insert). */
export const YT_REPLY_UNITS = 50;
/** comments.list / commentThreads.list: the held-for-review check. */
export const YT_CHECK_UNITS = 1;

const fmt = new Map<string, Intl.DateTimeFormat>();
function zoned(t: number, tz: string): { y: number; mo: number; d: number; h: number; mi: number; s: number } {
  let f = fmt.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" });
    fmt.set(tz, f);
  }
  const p = Object.fromEntries(f.formatToParts(new Date(t)).map((x) => [x.type, x.value]));
  return { y: +p.year!, mo: +p.month!, d: +p.day!, h: +p.hour! % 24, mi: +p.minute!, s: +p.second! };
}
/** How far the zone's wall clock is ahead of UTC at instant t, in ms. */
function offsetMs(t: number, tz: string): number {
  const z = zoned(t, tz);
  return Date.UTC(z.y, z.mo - 1, z.d, z.h, z.mi, z.s) - Math.floor(t / 1000) * 1000;
}

/** The quota day: the date in Los Angeles, YYYY-MM-DD. */
export function pacificDay(now: Date = new Date()): string {
  const z = zoned(now.getTime(), QUOTA_TZ);
  return `${z.y}-${String(z.mo).padStart(2, "0")}-${String(z.d).padStart(2, "0")}`;
}

/** The next midnight in Los Angeles after `now`, as an instant. DST correct (the wall clock is solved twice). */
export function pacificMidnightAfter(now: Date = new Date()): Date {
  const z = zoned(now.getTime(), QUOTA_TZ);
  const wall = Date.UTC(z.y, z.mo - 1, z.d + 1);
  let t = wall - offsetMs(wall, QUOTA_TZ);
  t = wall - offsetMs(t, QUOTA_TZ);
  return new Date(t);
}

export interface QuotaState {
  day: string;
  budget: number;
  units: number;
  left: number;
  repliesLeft: number;
  resetsAt: string;
  canReply: boolean;
}

export function quotaState(units: number, budget: number, now: Date = new Date()): QuotaState {
  const left = Math.max(0, budget - units);
  return { day: pacificDay(now), budget, units, left, repliesLeft: Math.floor(left / YT_REPLY_UNITS), resetsAt: pacificMidnightAfter(now).toISOString(), canReply: left >= YT_REPLY_UNITS };
}

export const quotaLine = (repliesLeft: number): string => `${repliesLeft.toLocaleString("en-US")} ${repliesLeft === 1 ? "reply" : "replies"} left today, resets at midnight Pacific`;

/** The daily budget from YOUTUBE_QUOTA_DAILY_UNITS (default 10,000, Google's default project quota). */
export function quotaBudget(raw: string | undefined): number {
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : YT_DAILY_DEFAULT;
}

/** Write calls that cost more than the usual 50 (https://developers.google.com/youtube/v3/determine_quota_cost). */
const WRITE_COST: Record<string, number> = { "POST captions": 400, "PUT captions": 450 };

/**
 * The documented quota cost of one YouTube Data API call, or null when the URL
 * is not the Data API (YouTube Analytics has its own quota). videos.insert is
 * 0 here: it spends the separate Video Uploads bucket, not the 10,000 units.
 */
export function youtubeCallCost(url: string, method = "GET"): number | null {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  if (u.hostname !== "www.googleapis.com" && u.hostname !== "youtube.googleapis.com") return null;
  const m = u.pathname.match(/^\/(?:upload\/)?youtube\/v3\/([a-zA-Z]+)(?:\/([^/?]+))?/);
  if (!m) return null;
  const resource = m[1]!;
  const sub = m[2];
  const verb = method.toUpperCase();
  if (verb === "GET") {
    if (resource === "search") return 100;
    if (resource === "captions" && sub) return 200; // captions.download
    return 1;
  }
  if (resource === "videos" && verb === "POST" && !sub) return 0;
  return WRITE_COST[`${verb} ${resource}`] ?? 50;
}

// ---------------------------------------------------------------------------
// Random delay and per-hour cap (item 5)
// ---------------------------------------------------------------------------

export const DELAY_DEFAULT = { min: 20, max: 90 } as const;
export const DELAY_MAX_SEC = 3600;
export const HOURLY_CAP_DEFAULT = 30;
export const HOURLY_CAP_MAX = 200;
const HOUR = 3600_000;

/** A whole number of seconds in [min, max] (clamped to 0..1 hour, swapped when given backwards). */
export function pickDelaySec(min: number, max: number, rand = Math.random()): number {
  const clamp = (n: number) => Math.min(DELAY_MAX_SEC, Math.max(0, Math.round(Number.isFinite(n) ? n : 0)));
  let a = clamp(min);
  let b = clamp(max);
  if (a > b) [a, b] = [b, a];
  return a + Math.floor(Math.min(Math.max(rand, 0), 0.999999) * (b - a + 1));
}

/** Under the cap: null. At or over it: when the oldest reply of the last hour leaves the window. */
export function hourlyNextSlot(sentAt: Date[], cap: number, now: Date = new Date()): Date | null {
  const inWindow = sentAt.filter((t) => now.getTime() - t.getTime() < HOUR).sort((a, b) => a.getTime() - b.getTime());
  if (inWindow.length < Math.max(1, cap)) return null;
  const k = inWindow.length - Math.max(1, cap);
  return new Date(inWindow[k]!.getTime() + HOUR + 1000);
}

// ---------------------------------------------------------------------------
// Failures and auto-pause (item 6)
// ---------------------------------------------------------------------------

export const FAIL_KINDS = ["comment_deleted", "token", "held", "quota", "rate_limited", "unknown"] as const;
export type FailKind = (typeof FAIL_KINDS)[number];
export type FixAction = "reconnect" | "studio" | "resume" | null;

export const FAIL_INFO: Record<FailKind, { label: string; fix: FixAction; /** Counts toward auto-pause. */ counts: boolean }> = {
  comment_deleted: { label: "Comment deleted", fix: null, counts: false },
  token: { label: "Reconnect needed", fix: "reconnect", counts: true },
  held: { label: "Needs approval", fix: "studio", counts: true },
  quota: { label: "Quota used up", fix: null, counts: false },
  rate_limited: { label: "Rate limited", fix: null, counts: false },
  unknown: { label: "Reply failed", fix: null, counts: true },
};

export const AUTO_PAUSE_DEFAULT = 5;
export const YOUTUBE_STUDIO_COMMENTS = "https://studio.youtube.com/";
export const HELD_REASON = "YouTube is holding this reply for review, most likely because of the link. Approve it in YouTube Studio, Comments, Held for review.";

/** What kind of failure an error message describes (Zernio, YouTube or X wording). */
export function classifyFailure(message: string, status?: number | null): FailKind {
  const m = message || "";
  if (/quotaExceeded|dailyLimitExceeded|quota (exceeded|used up)|exceeded your quota/i.test(m)) return "quota";
  if (status === 429 || /rateLimitExceeded|userRateLimitExceeded|rate.?limit|too many requests|\(429\)/i.test(m)) return "rate_limited";
  if (/heldForReview|likelySpam|held for review/i.test(m)) return "held";
  if (status === 401 || /invalid_grant|token.{0,20}(expired|revoked|invalid)|revoked|unauthori[sz]ed|\(401\)|reconnect|invalid credentials|authError|forbidden.{0,40}(token|auth)/i.test(m)) return "token";
  if (status === 404 || /commentNotFound|parentNotFound|comment.{0,30}(not found|deleted|no longer)|has been deleted|\(404\)/i.test(m)) return "comment_deleted";
  return "unknown";
}

/** The rule's failure streak after one outcome, and whether to pause it now. */
export function afterOutcome(rule: { consecutiveFailures: number; autoPauseAfter: number }, outcome: "ok" | FailKind): { consecutiveFailures: number; pause: boolean } {
  if (outcome === "ok") return { consecutiveFailures: 0, pause: false };
  if (!FAIL_INFO[outcome].counts) return { consecutiveFailures: rule.consecutiveFailures, pause: false };
  const n = rule.consecutiveFailures + 1;
  return { consecutiveFailures: n, pause: rule.autoPauseAfter > 0 && n >= rule.autoPauseAfter };
}

export const pausedReasonText = (n: number, kind: FailKind, reason: string | null): string => `Paused after ${n} failed ${n === 1 ? "reply" : "replies"} in a row. Last one: ${FAIL_INFO[kind].label}${reason ? `, ${reason}` : ""}`.slice(0, 500);

export interface VideoIssue {
  kind: "paused" | FailKind;
  label: string;
  reason: string;
  fix: FixAction;
  platform: string | null;
}

/**
 * The one problem a video's card shows: a paused rule first, else the newest
 * outcome of each rule when it is a failure (a later success clears it).
 * Deleted comments are not a problem; quota and rate limits show as queued.
 */
export function videoIssue(
  rules: Array<{ id: string; platform: string; autoPausedAt: Date | string | null; pauseReason: string | null }>,
  runs: Array<{ automationId: string | null; status: string; failKind: string | null; reason: string | null; at: Date | string }>,
): VideoIssue | null {
  const paused = rules.find((r) => r.autoPausedAt);
  if (paused) return { kind: "paused", label: "Paused", reason: paused.pauseReason ?? "Paused after too many failed replies in a row.", fix: "resume", platform: paused.platform };
  const order: FailKind[] = ["token", "held", "unknown"];
  let best: VideoIssue | null = null;
  for (const r of rules) {
    const mine = runs
      .filter((x) => x.automationId === r.id && ["replied", "sent", "failed", "needs_approval"].includes(x.status))
      .sort((a, b) => new Date(b.at).getTime() - new Date(a.at).getTime());
    const last = mine[0];
    if (!last || (last.status !== "failed" && last.status !== "needs_approval")) continue;
    const kind = (last.status === "needs_approval" ? "held" : (FAIL_KINDS as readonly string[]).includes(last.failKind ?? "") ? last.failKind : "unknown") as FailKind;
    if (!order.includes(kind)) continue;
    const label = FAIL_INFO[kind].label;
    // Failed runs store "<label>: <why>"; the card shows the label once, as its pill.
    const why = (last.reason ?? "").replace(new RegExp(`^${label}: `), "").trim() || label;
    if (!best || order.indexOf(kind) < order.indexOf(best.kind as FailKind)) best = { kind, label, reason: why, fix: FAIL_INFO[kind].fix, platform: r.platform };
  }
  return best;
}

// ---------------------------------------------------------------------------
// Loop prevention (item 4)
// ---------------------------------------------------------------------------

const flat = (s: string) => s.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();

/** The channel's own comments and the app's own replies are never answered. */
export function isOwnOrApp(
  c: { id: string; authorId: string | null; isOwner: boolean; message: string },
  own: { replyIds: Set<string>; texts: Set<string>; authorIds: Set<string> },
): boolean {
  if (c.isOwner) return true;
  if (own.replyIds.has(c.id)) return true;
  if (c.authorId && own.authorIds.has(c.authorId)) return true;
  return !!c.message.trim() && own.texts.has(flat(c.message));
}
export const ownText = flat;

// ---------------------------------------------------------------------------
// Conversion badges (item 8)
// ---------------------------------------------------------------------------

export interface VideoStats {
  replies: number;
  visits: number;
  leads: number;
  /** leads / visits, 0..1, null with no visits. */
  rate: number | null;
}

export const videoStats = (replies: number, visits: number, leads: number): VideoStats => ({ replies, visits, leads, rate: visits > 0 ? Math.min(1, leads / visits) : null });
export const rateLabel = (rate: number | null): string => (rate === null ? "no visits yet" : `${Math.round(rate * 100)}%`);
