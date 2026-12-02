/**
 * LinkedIn video posts (J2, Torerone only), through Zernio, on Tyrone's
 * personal profile. Sources, quoted: the J2 evidence file
 * linkedin-capabilities.md (docs.zernio.com).
 *
 * - Video: one per post, 3 seconds to 10 minutes on a personal profile, up to
 *   5 GB (https://docs.zernio.com/platforms/linkedin). Caption 3,000 characters.
 * - Zernio cannot list a personal profile's posts ("LinkedIn has no listing API
 *   for personal profiles", https://docs.zernio.com/analytics/sync-external-posts),
 *   so a post made by hand reaches Toreroflow by its link, or by the worker
 *   when Zernio does list it.
 * - Per-post numbers: GET /v1/accounts/{id}/linkedin-post-analytics?urn=
 *   (https://docs.zernio.com/analytics/get-linkedin-post-analytics).
 */

export const LINKEDIN_VIDEO_MIN_SEC = 3;
export const LINKEDIN_PERSONAL_VIDEO_MAX_SEC = 600;
export const LINKEDIN_CAPTION_MAX = 3000;
export const LINKEDIN_MAX_UPLOAD_BYTES = 5 * 1024 * 1024 * 1024;
/** The grant that lets Toreroflow post videos to a member's profile. */
export const LINKEDIN_UPLOAD_SCOPE = "w_member_social";
/** The grant behind per-post numbers on a member's profile. */
export const LINKEDIN_ANALYTICS_SCOPE = "r_member_postAnalytics";

/** Why this asset cannot go to a LinkedIn personal profile, or null if it can. */
export function linkedinVideoBlock(asset: { kind?: string | null; durationSec?: number | null }): string | null {
  if (asset.kind && asset.kind !== "video") return "LinkedIn takes one video per post here, not a carousel.";
  const d = asset.durationSec;
  if (d != null && d > LINKEDIN_PERSONAL_VIDEO_MAX_SEC) {
    const t = Math.ceil(d);
    return `LinkedIn takes videos up to 10:00 on a personal profile. This one is ${Math.floor(t / 60)}:${String(t % 60).padStart(2, "0")}.`;
  }
  if (d != null && d < LINKEDIN_VIDEO_MIN_SEC) return "LinkedIn needs a video of at least 3 seconds.";
  return null;
}

// ---------------------------------------------------------------------------
// Which calendar video a LinkedIn post made by hand is
// ---------------------------------------------------------------------------

export interface ManualCandidate {
  postId: string;
  title: string;
  /** Captions of the video's other platforms, for the text match. */
  text: string;
  /** When the video went (or goes) up elsewhere. */
  at: Date | string | null;
  durationSec?: number | null;
}
export interface ManualMatch {
  status: "matched" | "needs_confirm" | "none";
  postId: string | null;
  score: number;
  candidates: Array<{ postId: string; title: string; score: number }>;
}

const norm = (s: string) => s.toLowerCase().normalize("NFKC").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const tokens = (s: string) => new Set(norm(s).split(" ").filter((w) => w.length > 2));

/**
 * The calendar video a LinkedIn post most likely is: caption and title words
 * in common, within a week of when the video went up elsewhere, and the same
 * length when both lengths are known (more than 5 seconds apart rules a video
 * out; within 2 seconds lifts it). Sure only when the best is clearly ahead
 * (matched); close calls wait for Tyrone (needs_confirm); nothing near enough
 * is none. Never a silent guess.
 */
export function matchManualUpload(
  post: { content: string | null; postedAt: Date | string | null; durationSec?: number | null },
  candidates: ManualCandidate[],
  windowDays = 7,
): ManualMatch {
  const mine = tokens(post.content ?? "");
  const at = post.postedAt ? new Date(post.postedAt).getTime() : null;
  const content = norm(post.content ?? "");
  const scored = candidates
    .map((c) => {
      const days = at !== null && c.at ? Math.abs(new Date(c.at).getTime() - at) / 86_400_000 : 0;
      if (days > windowDays) return null;
      const gap = post.durationSec != null && c.durationSec != null ? Math.abs(post.durationSec - c.durationSec) : null;
      if (gap !== null && gap > 5) return null;
      const theirs = tokens(`${c.title} ${c.text}`);
      const both = [...mine].filter((w) => theirs.has(w)).length;
      const union = new Set([...mine, ...theirs]).size;
      let sim = union ? both / union : 0;
      const title = norm(c.title);
      if (title.length >= 8 && content.includes(title)) sim = Math.max(sim, 0.9);
      if (gap !== null && gap <= 2 && sim > 0) sim = Math.min(1, sim + 0.1);
      const score = Math.round(sim * (1 - (days / windowDays) * 0.3) * 1000) / 1000;
      return { postId: c.postId, title: c.title, score };
    })
    .filter((x): x is { postId: string; title: string; score: number } => !!x && x.score > 0)
    .sort((a, b) => b.score - a.score);
  const [best, second] = scored;
  const top = scored.slice(0, 3);
  if (!best || best.score < 0.25) return { status: "none", postId: null, score: best?.score ?? 0, candidates: top };
  const clear = best.score >= 0.6 && (!second || best.score - second.score >= 0.15);
  return { status: clear ? "matched" : "needs_confirm", postId: clear ? best.postId : null, score: best.score, candidates: top };
}

/**
 * A LinkedIn post link or urn as Zernio's sync-external takes it, or null.
 * linkedin.com/posts/..., linkedin.com/feed/update/urn:li:activity|share|ugcPost:...,
 * or a bare urn:li:share / ugcPost / activity urn.
 */
export function linkedinPostRef(raw: string): string | null {
  const s = raw.trim();
  if (/^urn:li:(share|ugcPost|activity):[\w-]+$/.test(s)) return s;
  let u: URL;
  try {
    u = new URL(s);
  } catch {
    return null;
  }
  if (u.protocol !== "https:" || !/(^|\.)linkedin\.com$/.test(u.hostname)) return null;
  if (/^\/posts\/[^/]+/.test(u.pathname) || /^\/feed\/update\/urn:li:(activity|share|ugcPost):[\w-]+/.test(u.pathname)) {
    return `${u.origin}${u.pathname}`;
  }
  return null;
}

/** The urn inside a LinkedIn post link (or the id itself when it is one), for the analytics read. */
export function linkedinUrn(platformPostId: string | null, url?: string | null): string | null {
  if (platformPostId && /^urn:li:/.test(platformPostId)) return platformPostId;
  const m = url?.match(/urn:li:(share|ugcPost|activity):[\w-]+/);
  return m ? m[0] : null;
}

// ---------------------------------------------------------------------------
// Per-post numbers
// ---------------------------------------------------------------------------

export interface LinkedInMetrics {
  views: number;
  likes: number;
  comments: number;
  shares: number;
  saves: number;
  reach: number;
  impressions: number | null;
  clicks: number | null;
  engagementRate: number | null;
}

const n = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : typeof v === "string" && v !== "" && Number.isFinite(Number(v)) ? Number(v) : null);

/**
 * Zernio's linkedin-post-analytics `analytics` object to Toreroflow's metric
 * names. Views are video views ("video posts only"), never impressions under
 * another name: a video with no views figure counts 0 views and keeps its
 * impressions apart. Likes are LinkedIn reactions. Watch time is not
 * reported for LinkedIn, so it is never filled.
 */
export function linkedinMetrics(analytics: unknown): LinkedInMetrics {
  const a = (analytics ?? {}) as Record<string, unknown>;
  return {
    views: n(a.views) ?? 0,
    likes: n(a.likes) ?? n(a.reactions) ?? 0,
    comments: n(a.comments) ?? 0,
    shares: n(a.shares) ?? 0,
    saves: n(a.saves) ?? 0,
    reach: n(a.reach) ?? 0,
    impressions: n(a.impressions),
    clicks: n(a.clicks),
    engagementRate: n(a.engagementRate),
  };
}

// ---------------------------------------------------------------------------
// Connected Accounts: the LinkedIn row
// ---------------------------------------------------------------------------

export interface LinkedInStatusInput {
  /** The account Toreroflow holds for the brand (imported from Zernio), if any. */
  account: { handle: string; displayName: string | null; providerAccountId: string | null } | null;
  /** The same account as Zernio lists it now, or null when Zernio has none or could not be read. */
  zernio: { profileId: string | null; profileName: string | null; accountType: string | null } | null;
  /** The brand's own Zernio profile id. */
  clientProfileId: string | null;
  /** Zernio account health permissions, when read: scope lists per area. */
  permissions: { posting: Array<{ scope: string; granted: boolean }>; analytics: Array<{ scope: string; granted: boolean }> } | null;
  /** Scopes stored at import, the fallback when health could not be read. */
  storedScopes: string[];
  manual: { tagged: number; waiting: number };
  reachable: boolean;
}

export interface LinkedInStatus {
  connected: boolean;
  handle: string | null;
  accountType: "personal" | "organization" | null;
  zernioProfile: { id: string | null; name: string | null; isBrandProfile: boolean } | null;
  uploads: { scope: string; granted: boolean };
  analytics: { scope: string; granted: boolean };
  /** Plain words for the row. */
  note: string;
  manual: { tagged: number; waiting: number };
  /** False when Zernio could not be read just now (the row says so). */
  live: boolean;
}

/**
 * What the read-only LinkedIn row says. Only the two grants that matter for
 * a personal profile are shown: posting videos (w_member_social) and per-post
 * numbers (r_member_postAnalytics). A profile other than the brand's own is
 * fine (the API key reaches every profile) and is named, not flagged.
 */
export function linkedinStatus(i: LinkedInStatusInput): LinkedInStatus {
  const granted = (area: Array<{ scope: string; granted: boolean }> | undefined, scope: string) =>
    area ? area.some((p) => p.scope === scope && p.granted) : i.storedScopes.includes(scope);
  const uploads = { scope: LINKEDIN_UPLOAD_SCOPE, granted: granted(i.permissions?.posting, LINKEDIN_UPLOAD_SCOPE) };
  const analytics = { scope: LINKEDIN_ANALYTICS_SCOPE, granted: granted(i.permissions?.analytics, LINKEDIN_ANALYTICS_SCOPE) };
  const type = i.zernio?.accountType === "personal" || i.zernio?.accountType === "organization" ? i.zernio.accountType : null;
  const profile = i.zernio
    ? { id: i.zernio.profileId, name: i.zernio.profileName, isBrandProfile: !!i.zernio.profileId && i.zernio.profileId === i.clientProfileId }
    : null;
  const connected = !!i.account?.providerAccountId && (!i.reachable || !!i.zernio);
  let note: string;
  if (!i.account) note = "Not connected. Connect LinkedIn in Zernio; it shows here on the next account sync.";
  else if (i.reachable && !i.zernio) note = "Zernio no longer lists this account. Reconnect it in Zernio.";
  else if (!uploads.granted) note = "LinkedIn did not grant posting. Reconnect it in Zernio with posting allowed.";
  else if (!analytics.granted) note = "Posts work. LinkedIn did not grant post analytics, so its numbers stay blank.";
  else if (profile && !profile.isBrandProfile) note = `Works from the Zernio profile "${profile.name ?? "unnamed"}". Nothing to move.`;
  else note = "Ready for uploads and analytics.";
  return {
    connected,
    handle: i.account?.displayName ?? i.account?.handle ?? null,
    accountType: type,
    zernioProfile: profile,
    uploads,
    analytics,
    note,
    manual: i.manual,
    live: i.reachable,
  };
}
