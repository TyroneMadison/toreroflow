import { formLinkUrl, isOwnBrand, isValidKeyword, normalizeKeyword, NO_CTA_MESSAGE, utmMediumFor, type CtaHit, type CtaScan } from "@toreroflow/core";

/**
 * Landing pages and leads on screen (K1): the upload transcript check, the
 * one-click button, Workflows' landing pages and leads. Pure, so the rules
 * that decide what shows and what is allowed are checked on their own
 * (landing.check.ts). Torerone only: every K1 surface asks showLanding first
 * and renders nothing at all for any other brand.
 */

/** Whether the K1 features exist for this brand. Same predicate the API gate uses. */
export const showLanding = (client: { name: string } | null | undefined): boolean => !!client && isOwnBrand(client.name);

export interface LandingFile {
  name: string;
  size: number | null;
  sizeLabel: string;
  type: string | null;
  url: string | null;
}

/** LD1: the calendar video a page belongs to, as the card shows it. */
export interface LinkedVideo {
  id: string;
  title: string;
  thumbUrl: string | null;
  status: string;
  scheduledAt: string | null;
  publishedAt: string | null;
  platforms: string[];
}

export interface LandingPage {
  id: string;
  slug: string;
  title: string;
  keyword: string | null;
  enabled: boolean;
  calendarPostId: string | null;
  thumbUrl: string | null;
  destinationUrl: string | null;
  formLink: string | null;
  /** L2: the tracked link per utm_source (what Copy copies). */
  trackedLinks?: Record<string, string> | null;
  /** L2: the thank-you state's one next step. */
  nextStep?: { label: string; url: string } | null;
  file: LandingFile | null;
  leads: number;
  /** LD1: the linked calendar video; null when not linked or its post was deleted. */
  video?: LinkedVideo | null;
  createdAt: string;
  updatedAt: string;
}

/** LD1: the post status chip on a page's connected video, and the date beside it. */
export function videoChip(v: LinkedVideo, fmt: (iso: string) => string = shortDate): { label: string; tone: "ok" | "bad" | "info" | ""; date: string | null } {
  const label: Record<string, string> = { draft: "Draft", scheduled: "Scheduled", publishing: "Publishing", posted: "Posted", failed: "Failed" };
  const tone: Record<string, "ok" | "bad" | "info" | ""> = { posted: "ok", failed: "bad", scheduled: "info", publishing: "info" };
  const when = v.status === "posted" ? (v.publishedAt ?? v.scheduledAt) : v.scheduledAt;
  return { label: label[v.status] ?? v.status, tone: tone[v.status] ?? "", date: when ? fmt(when) : null };
}

const shortDate = (iso: string) => new Date(iso).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

/** LD1: the page's public address as the delete confirmation names it: torerone.com/v/<slug>. */
export const pageAddress = (p: Pick<LandingPage, "slug" | "formLink">): string => (p.formLink ? p.formLink.replace(/^https?:\/\//, "").replace(/[?#].*$/, "") : `torerone.com/v/${p.slug}`);

/** LD1: what deleting a page does, line by line, for the confirmation. */
export function deleteSummary(p: Pick<LandingPage, "slug" | "formLink" | "file" | "leads" | "calendarPostId">): string[] {
  const out = [`${pageAddress(p)} stops working for good. Anyone with the link sees "not found".`];
  if (p.file) out.push(`The attached file ${p.file.name} is deleted from storage.`);
  out.push(p.leads ? `Its ${p.leads} ${p.leads === 1 ? "lead stays" : "leads stay"} in Leads and the CSV, under this page's name.` : "It has no leads yet.");
  out.push("Its page views are removed.");
  if (p.calendarPostId) out.push("Keyword rules on this video that send {form_link} are paused.");
  return out;
}

export interface LandingLead {
  id: string;
  createdAt: string;
  firstName: string;
  lastName: string;
  email: string;
  heardAbout: string;
  heardAboutOther: string | null;
  landingPageId: string;
  videoTitle: string;
  slug: string;
  keyword: string | null;
  platform: string | null;
  utmSource: string | null;
  utmMedium: string | null;
  utmCampaign: string | null;
  utmContent: string | null;
  referrer: string | null;
  repeat: boolean;
  emailStatus: string;
  emailError: string | null;
  emailSentAt: string | null;
  /** L2: submits by this address on this page, the last one, and the lead's state. */
  touchCount?: number;
  lastTouchAt?: string;
  state?: "verified" | "unverified" | "unsubscribed";
  verifiedAt?: string | null;
  openedAt?: string | null;
  unsubscribedAt?: string | null;
  emailDelivery?: string | null;
  /** L1: when Tyrone marked them contacted, or null. */
  contactedAt?: string | null;
}

/** L1: the Leads filters as the API's query (video, keyword, source, how they heard), "" when none. */
export function leadsQuery(f: { pageId?: string; keyword?: string; source?: string; heard?: string }): string {
  const q = new URLSearchParams();
  for (const k of ["pageId", "keyword", "source", "heard"] as const) if (f[k]) q.set(k, f[k]!);
  const s = q.toString();
  return s ? `?${s}` : "";
}

/** L1: how many filters are set, for the phone's Filters button. */
export const activeFilters = (f: Record<string, string | undefined>): number => Object.values(f).filter(Boolean).length;

export interface LeadTouch {
  id: string;
  createdAt: string;
  slug: string;
  utmSource: string | null;
  utmMedium: string | null;
  utmCampaign: string | null;
  utmContent: string | null;
  keyword: string | null;
  platform: string | null;
  heardAbout: string | null;
  heardAboutOther: string | null;
  referrer: string | null;
}

/** L2: Verified / Unverified / Unsubscribed, as a pill. */
export const LEAD_STATE_PILL: Record<string, { label: string; tone: "ok" | "bad" | "info" | "warn" | "" }> = {
  verified: { label: "Verified", tone: "ok" },
  unverified: { label: "Unverified", tone: "" },
  unsubscribed: { label: "Unsubscribed", tone: "warn" },
};
export const leadStatePill = (l: Pick<LandingLead, "state">) => LEAD_STATE_PILL[l.state ?? "unverified"] ?? LEAD_STATE_PILL.unverified!;

/** What the provider said after it accepted the email (Resend webhook), in words. Null when nothing yet. */
export function deliveryLabel(d: string | null | undefined): string | null {
  const m: Record<string, string> = { delivered: "Delivered", bounced: "Bounced", complained: "Marked as spam", delivery_delayed: "Delayed", opened: "Opened", clicked: "Clicked", failed: "Failed" };
  return d ? m[d] ?? d : null;
}

/** "1 submit", "3 submits". */
export const submitsLabel = (n: number | undefined) => `${n ?? 1} ${(n ?? 1) === 1 ? "submit" : "submits"}`;

/** The Copy choices for a tracked link (L2), in the order the picker shows them. */
export const COPY_SOURCES: Array<{ id: string; label: string }> = [
  { id: "youtube", label: "YouTube" },
  { id: "instagram", label: "Instagram" },
  { id: "tiktok", label: "TikTok" },
  { id: "x", label: "X" },
  { id: "linkedin", label: "LinkedIn" },
];
/** The link Copy copies: the tracked one for the source, else the bare link. */
export const copyLinkFor = (links: Record<string, string> | null | undefined, source: string, bare: string | null): string | null => links?.[source] ?? bare;
/**
 * The tracked link built from the bare https://torerone.com/v/<slug> link, for
 * a source and the keyword as typed (the keyword entry's Copy follows the
 * field before it is saved). Null without a valid landing page link.
 */
export function trackedFromBare(bare: string | null, source: string, keyword: string): string | null {
  if (!bare) return null;
  try {
    const u = new URL(bare);
    const slug = u.pathname.split("/v/")[1]?.replace(/\/+$/, "") ?? "";
    const k = normalizeKeyword(keyword);
    return formLinkUrl(u.origin, slug, { keyword: k || null, platform: source, medium: utmMediumFor(source) }) ?? bare;
  } catch {
    return bare;
  }
}
/** Copy's starting source: the first platform switched on that has a tracked link, else YouTube. */
export const defaultCopySource = (on: string[]): string => on.find((p) => COPY_SOURCES.some((s) => s.id === p)) ?? "youtube";

export interface OneClickRule {
  id: string;
  platform: string;
  /** J1's delivery label: "Instagram DM", "TikTok reply", "YouTube reply", "X DM". */
  label: string;
  handle: string | null;
  status: string;
  waiting: string | null;
  created: boolean;
}

export interface OneClickResult {
  page: LandingPage;
  created: { page: boolean; rules: number };
  keyword: string;
  detected: boolean;
  rules: OneClickRule[];
  /** Why no rule could be made, when none was. */
  ruleProblems: string[];
}

/** What the transcript check settled on for one video. */
export interface CtaChoice {
  /** The keyword the button would use, normalized; "" for none. */
  keyword: string;
  /** Typed by hand rather than found in the transcript. */
  manual: boolean;
  /** The transcript text the scan ran on. */
  transcript: string;
}

/**
 * Whether the one-click button may be pressed, and the reason shown next to
 * it when not. Off by default when the transcript asks for no keyword; the
 * only way on without one is the explicit "type a keyword" choice.
 */
export function oneClickGate(scan: CtaScan, choice: { keyword: string; manual: boolean }): { enabled: boolean; reason: string | null } {
  const k = normalizeKeyword(choice.keyword);
  if (choice.manual) {
    return isValidKeyword(k) ? { enabled: true, reason: null } : { enabled: false, reason: "Type the keyword people should comment (one to three words)." };
  }
  if (!scan.best) return { enabled: false, reason: NO_CTA_MESSAGE };
  const found = [scan.best, ...scan.alternatives].map((h) => h.keyword);
  if (!k) return { enabled: false, reason: "Pick the keyword to use." };
  if (!found.includes(k)) return { enabled: false, reason: `The transcript asks for ${found.join(", ")}. Pick one, or choose "Type my own keyword".` };
  return { enabled: true, reason: null };
}

/** The matched snippet split around the keyword, for the highlight. */
export function snippetParts(hit: CtaHit): Array<{ text: string; mark: boolean }> {
  const s = hit.snippet;
  const lower = s.toLowerCase();
  const word = hit.original.toLowerCase();
  // The occurrence inside the prompt itself (after the verb), not an earlier mention.
  const verb = s.search(/\b(comment|drop|type|write|leave|put|reply)\b/i);
  const after = verb >= 0 ? lower.indexOf(word, verb) : -1;
  const pos = after >= 0 ? after : lower.indexOf(word);
  if (pos < 0) return [{ text: s, mark: false }];
  return [
    { text: s.slice(0, pos), mark: false },
    { text: s.slice(pos, pos + hit.original.length), mark: true },
    { text: s.slice(pos + hit.original.length), mark: false },
  ].filter((p) => p.text);
}

/** The calendar post an uploaded video became, once it is scheduled. */
export function postIdForAsset(posts: Array<{ postId: string; mediaAssetId: string | null; scheduledAt: string | null }>, assetId: string): string | null {
  return posts.find((p) => p.mediaAssetId === assetId)?.postId ?? null;
}

/** "Sent", "Failed: <why>", for a lead's email. */
export const EMAIL_PILL: Record<string, { label: string; tone: "ok" | "bad" | "info" | "warn" | "" }> = {
  queued: { label: "Queued", tone: "info" },
  sending: { label: "Sending", tone: "info" },
  sent: { label: "Sent", tone: "ok" },
  failed: { label: "Failed", tone: "bad" },
  skipped_no_file: { label: "No file", tone: "" },
  not_configured: { label: "Email not set up", tone: "warn" },
};
export const emailPill = (status: string) => EMAIL_PILL[status] ?? { label: status, tone: "" as const };

export const leadName = (l: { firstName: string; lastName: string }) => `${l.firstName} ${l.lastName}`.trim();
export const heardLabel = (l: { heardAbout: string; heardAboutOther: string | null }) => (l.heardAbout === "Other" && l.heardAboutOther ? `Other: ${l.heardAboutOther}` : l.heardAbout);

/** The video's keyword entry in Create > Workflows > Automations. */
export const entryPath = (postId: string | null) => `/create/workflows/automations${postId ? `?video=${encodeURIComponent(postId)}` : ""}`;

/** The Leads page's address, filtered to one landing page when given. */
export const leadsPath = (pageId?: string | null) => `/create/workflows/automations/leads${pageId ? `?page=${encodeURIComponent(pageId)}` : ""}`;
