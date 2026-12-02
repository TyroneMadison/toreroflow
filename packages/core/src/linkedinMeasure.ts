/**
 * LinkedIn, L3 (Torerone only): the weekly numbers snapshot (item 21), the
 * caption box link (item 25) and the preflight before an upload (item 26).
 * Sources are quoted in the L3 evidence (sources.md) and the J2 evidence
 * (linkedin-capabilities.md, docs.zernio.com).
 */
import { formLinkUrl } from "./triggers";
import { LINKEDIN_CAPTION_MAX, LINKEDIN_MAX_UPLOAD_BYTES, LINKEDIN_PERSONAL_VIDEO_MAX_SEC, LINKEDIN_VIDEO_MIN_SEC } from "./linkedin";

// ---------------------------------------------------------------------------
// Item 21: the weekly snapshot
// ---------------------------------------------------------------------------

/** Monday 00:00 UTC of the week `at` falls in: one snapshot per post per week. */
export function weekOf(at: Date): Date {
  const d = new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate()));
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return d;
}

export interface LinkedInSnapshotMetrics {
  views: number | null;
  watchTimeSec: number | null;
  impressions: number | null;
  membersReached: number | null;
  reactions: number | null;
  comments: number | null;
  reposts: number | null;
  clicks: number | null;
}

const num = (v: unknown): number | null =>
  typeof v === "number" && Number.isFinite(v) ? v : typeof v === "string" && v !== "" && Number.isFinite(Number(v)) ? Number(v) : null;
const int = (v: unknown): number | null => {
  const x = num(v);
  return x === null ? null : Math.round(x);
};

/**
 * Zernio's linkedin-post-analytics object to the snapshot's typed columns.
 * Absent stays null (never a made-up 0). Zernio's reach is LinkedIn's
 * members reached, its likes are reactions and its shares are reposts.
 * Watch time is not in Zernio's LinkedIn response today; any field it starts
 * sending is picked up.
 */
export function linkedinSnapshotMetrics(analytics: unknown): LinkedInSnapshotMetrics {
  const a = (analytics ?? {}) as Record<string, unknown>;
  return {
    views: int(a.views ?? a.videoViews),
    watchTimeSec: num(a.watchTimeSec ?? a.totalWatchTimeSec ?? a.videoWatchTimeSec),
    impressions: int(a.impressions),
    membersReached: int(a.reach ?? a.membersReached),
    reactions: int(a.likes ?? a.reactions),
    comments: int(a.comments),
    reposts: int(a.shares ?? a.reposts ?? a.reshares),
    clicks: int(a.clicks),
  };
}

/** True when a snapshot carries any number above zero (a read past LinkedIn's history comes back empty). */
export function snapshotHasData(m: Partial<LinkedInSnapshotMetrics>): boolean {
  return Object.values(m).some((v) => typeof v === "number" && v > 0);
}

export interface SnapshotRow extends Partial<LinkedInSnapshotMetrics> {
  platformPostId: string;
  capturedAt: Date | string;
}

/** The newest snapshot with numbers for each LinkedIn post id. */
export function newestSnapshots<T extends SnapshotRow>(rows: readonly T[]): Map<string, T> {
  const out = new Map<string, T>();
  for (const r of rows) {
    if (!snapshotHasData(r)) continue;
    const had = out.get(r.platformPostId);
    if (!had || +new Date(r.capturedAt) > +new Date(had.capturedAt)) out.set(r.platformPostId, r);
  }
  return out;
}

/**
 * Whether a snapshot should stand in for the stored row: the stored row is
 * missing, or carries fewer views (then impressions) than the snapshot.
 * Lifetime counts only climb, so the bigger one is the newer true figure; a
 * row a late read wiped to zero loses to the history it already had.
 */
export function snapshotWins(stored: { views: number; impressions: number | null } | null, snap: Partial<LinkedInSnapshotMetrics>): boolean {
  if (!stored) return true;
  const sv = snap.views ?? 0;
  if (sv !== stored.views) return sv > stored.views;
  return (snap.impressions ?? 0) > (stored.impressions ?? 0);
}

// ---------------------------------------------------------------------------
// Item 25: the LinkedIn caption box
// ---------------------------------------------------------------------------

/** https://torerone.com/v/<slug>?utm_source=linkedin&utm_medium=post&utm_campaign=<slug>, or null without a valid slug. */
export function linkedinCaptionLink(base: string, slug: string | null | undefined): string | null {
  return formLinkUrl(base, slug, { platform: "linkedin", medium: "post" });
}

/** What the LinkedIn box starts with: the caption, a blank line, then the link (or the caption alone). */
export function linkedinCaptionPrefill(caption: string, link: string | null): string {
  const c = caption.trim();
  if (!link) return c;
  return c ? `${c}\n\n${link}` : link;
}

/** The words that post on LinkedIn, the way the publish job joins them: the box, then the hashtags. */
export function linkedinPostedWords(box: string, hashtags: readonly string[]): string {
  const tags = hashtags.map((h) => `#${h.replace(/^#/, "")}`).join(" ");
  return [box, tags].filter(Boolean).join("\n\n");
}

/** The counter under the box: used of 3,000, and whether it is over. */
export function linkedinCounter(words: string): { used: number; max: number; over: boolean; label: string } {
  const used = [...words].length;
  return { used, max: LINKEDIN_CAPTION_MAX, over: used > LINKEDIN_CAPTION_MAX, label: `${used.toLocaleString("en-US")} / ${LINKEDIN_CAPTION_MAX.toLocaleString("en-US")}` };
}

/**
 * The caption with a landing link moved to the page's real slug. The box is
 * filled before the calendar video exists, so the slug it shows is the one
 * the page will get; when another page took that slug in the meantime, the
 * link is pointed at the one that was made.
 */
export function swapLandingSlug(caption: string, from: string, to: string): string {
  if (!from || from === to) return caption;
  const esc = from.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return caption.replace(new RegExp(`/v/${esc}(?=[?#\\s]|$)`, "g"), `/v/${to}`).replace(new RegExp(`utm_campaign=${esc}(?=[&#\\s]|$)`, "g"), `utm_campaign=${to}`);
}

/** The landing slug a caption links to (torerone.com/v/<slug>), or null. */
export function landingSlugIn(caption: string, base: string): string | null {
  const host = base.replace(/^https?:\/\//, "").replace(/\/+$/, "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const m = caption.match(new RegExp(`https?://${host}/v/([a-z0-9]+(?:-[a-z0-9]+)*)`));
  return m ? m[1]! : null;
}

// ---------------------------------------------------------------------------
// Item 26: preflight before a LinkedIn upload
// ---------------------------------------------------------------------------

/** What ffprobe says about the file, plus its size on disk. */
export interface LinkedInFileFacts {
  /** ffprobe format_name, e.g. "mov,mp4,m4a,3gp,3g2,mj2" or "avi". */
  formatName: string;
  videoCodec: string;
  audioCodec: string;
  durationSec: number;
  width: number;
  height: number;
  fps: number | null;
  bytes: number | null;
}

/** Containers LinkedIn takes through Zernio: MP4, MOV or AVI (docs.zernio.com/platforms/linkedin/media). */
const CONTAINERS = ["mp4", "mov", "avi"];
/**
 * H.264 video with AAC audio: Zernio's recommendation for LinkedIn and
 * LinkedIn's own video spec. No source promises anything else works, so
 * anything else is stopped here rather than risked at publish (sources.md).
 */
export const LINKEDIN_VIDEO_CODECS = ["h264"];
/** AAC audio, or a silent video. */
export const LINKEDIN_AUDIO_CODECS = ["aac"];
/** LinkedIn Help's smallest video file (75 KB). */
export const LINKEDIN_MIN_UPLOAD_BYTES = 75 * 1024;
export const LINKEDIN_MIN_SIDE = { long: 256, short: 144 };
export const LINKEDIN_MAX_SIDE = { long: 4096, short: 2304 };
export const LINKEDIN_ASPECT = { min: 1 / 2.4, max: 2.4 };
export const LINKEDIN_FPS = { min: 10, max: 60 };

const mmss = (sec: number) => {
  const t = Math.round(sec);
  return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, "0")}`;
};
const gb = (b: number) => `${(b / 1024 ** 3).toFixed(1)} GB`;

/**
 * Why this file cannot go to a LinkedIn personal profile, in plain words, or
 * an empty list. Checked before Zernio is called at all (when scheduling and
 * again right before the upload): container, video and audio codec, size,
 * length, frame size, shape and frame rate.
 */
export function linkedinPreflight(f: LinkedInFileFacts): string[] {
  const out: string[] = [];
  const kinds = f.formatName.toLowerCase().split(",").map((s) => s.trim());
  if (!kinds.some((k) => CONTAINERS.includes(k))) out.push(`LinkedIn takes MP4, MOV or AVI files. This file is ${f.formatName || "not a video LinkedIn can read"}.`);
  if (!f.videoCodec) out.push("LinkedIn needs a video track. This file has none.");
  else if (!LINKEDIN_VIDEO_CODECS.includes(f.videoCodec.toLowerCase())) out.push(`LinkedIn needs H.264 video. This file is ${f.videoCodec.toUpperCase()}. Export it again as H.264 MP4.`);
  if (f.audioCodec && !LINKEDIN_AUDIO_CODECS.includes(f.audioCodec.toLowerCase())) out.push(`LinkedIn needs AAC audio. This file's audio is ${f.audioCodec.toUpperCase()}. Export it again with AAC audio.`);
  if (f.bytes != null && f.bytes > LINKEDIN_MAX_UPLOAD_BYTES) out.push(`LinkedIn takes files up to 5 GB. This one is ${gb(f.bytes)}.`);
  if (f.bytes != null && f.bytes < LINKEDIN_MIN_UPLOAD_BYTES) out.push(`LinkedIn needs a file of at least 75 KB. This one is ${Math.round(f.bytes / 1024)} KB.`);
  if (f.durationSec > 0 && f.durationSec < LINKEDIN_VIDEO_MIN_SEC) out.push(`LinkedIn needs a video of at least 3 seconds. This one is ${f.durationSec.toFixed(1)} seconds.`);
  if (f.durationSec > LINKEDIN_PERSONAL_VIDEO_MAX_SEC) out.push(`LinkedIn takes videos up to 10:00 on a personal profile. This one is ${mmss(f.durationSec)}.`);
  if (!(f.durationSec > 0)) out.push("Could not read how long this video is, so it cannot be checked for LinkedIn.");
  if (f.width > 0 && f.height > 0) {
    const long = Math.max(f.width, f.height);
    const short = Math.min(f.width, f.height);
    if (long < LINKEDIN_MIN_SIDE.long || short < LINKEDIN_MIN_SIDE.short) out.push(`LinkedIn needs at least 256 x 144 pixels. This video is ${f.width} x ${f.height}.`);
    if (long > LINKEDIN_MAX_SIDE.long || short > LINKEDIN_MAX_SIDE.short) out.push(`LinkedIn takes up to 4096 x 2304 pixels. This video is ${f.width} x ${f.height}.`);
    const ratio = f.width / f.height;
    if (ratio < LINKEDIN_ASPECT.min - 1e-6 || ratio > LINKEDIN_ASPECT.max + 1e-6) out.push(`LinkedIn takes shapes from 1:2.4 to 2.4:1. This video is ${f.width} x ${f.height}.`);
  }
  if (f.fps != null && (f.fps < LINKEDIN_FPS.min || f.fps > LINKEDIN_FPS.max + 0.5)) out.push(`LinkedIn takes 10 to 60 frames per second. This video is ${Math.round(f.fps)}.`);
  return out;
}
