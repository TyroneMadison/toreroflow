import { isOwnBrand, isValidKeyword, normalizeKeyword, NO_CTA_MESSAGE, type CtaHit, type CtaScan } from "@toreroflow/core";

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
  file: LandingFile | null;
  leads: number;
  createdAt: string;
  updatedAt: string;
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
}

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
