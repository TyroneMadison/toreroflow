import { z } from "zod";
import { isLandingSlug } from "./triggers";

/**
 * Per-video landing pages and their leads (K1), the parts the API, the worker
 * and the screen share. The public page itself lives on torerone.com (the
 * hero-app site); Toreroflow serves its JSON (docs/landing-pages-public-api.md).
 */

/* Torerone only: isOwnBrand, TORERONE_ONLY, isLandingSlug and formLinkUrl are J1's (./triggers). */

/** The four form fields, in order. */
export const LEAD_FIELDS = ["firstName", "lastName", "email", "heardAbout"] as const;
/** The fixed "How did you hear about me?" options (L2 order). */
export const HEARD_ABOUT_OPTIONS = ["YouTube", "LinkedIn", "Instagram", "TikTok", "X", "Friend", "Other"] as const;
export type HeardAbout = (typeof HEARD_ABOUT_OPTIONS)[number];
/** K1's labels that a page loaded before L2 may still post; stored as the new label. */
const HEARD_ABOUT_LEGACY: Record<string, HeardAbout> = { "Friend / Referral": "Friend" };
/** The option a utm_source preselects (the page may let the person change it). */
export function heardAboutFromUtm(utmSource: string | null | undefined): HeardAbout | null {
  const map: Record<string, HeardAbout> = { youtube: "YouTube", yt: "YouTube", linkedin: "LinkedIn", li: "LinkedIn", instagram: "Instagram", ig: "Instagram", tiktok: "TikTok", tt: "TikTok", x: "X", twitter: "X" };
  return map[(utmSource ?? "").trim().toLowerCase()] ?? null;
}

/** Where an email to a lead stands. */
export const EMAIL_STATUSES = ["queued", "sending", "sent", "failed", "skipped_no_file", "not_configured"] as const;
export type EmailStatus = (typeof EMAIL_STATUSES)[number];
export const EMAIL_STATUS_LABEL: Record<EmailStatus, string> = {
  queued: "Queued",
  sending: "Sending",
  sent: "Sent",
  failed: "Failed",
  skipped_no_file: "No file attached",
  not_configured: "Email not configured",
};

/** The sender when Settings has none saved. */
export const DEFAULT_SENDER_EMAIL = "tyrone@torerone.com";
/** The DM a one-click rule starts with. {form_link} becomes the video's tracked form link. */
export const DEFAULT_FORM_DM = "Thanks for commenting! Fill out this quick form and I will email you the file: {form_link}";

/** The downloadable file: one per landing page. */
export const LANDING_FILE_MAX_BYTES = 25 * 1024 * 1024;
/** Above this the email carries only the download link (Resend takes 40 MB per email, inboxes far less). */
export const LANDING_ATTACH_MAX_BYTES = 8 * 1024 * 1024;
export const LANDING_FILE_TYPES: Record<string, string> = {
  "application/pdf": "pdf",
  "text/plain": "txt",
  "text/csv": "csv",
  "application/zip": "zip",
  "application/x-zip-compressed": "zip",
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": "pptx",
  "application/msword": "doc",
  "application/vnd.ms-excel": "xls",
  "application/epub+zip": "epub",
  "audio/mpeg": "mp3",
  "video/mp4": "mp4",
};
export const LANDING_FILE_HINT = "PDF, text, CSV, ZIP, images, Office files, EPUB, MP3 or MP4, up to 25 MB";

/** A slug from a title: "How I Run a 50-Video System" becomes "how-i-run-a-50-video-system". */
export function slugify(title: string, fallback = "video"): string {
  const s = title
    .normalize("NFKD")
    .replace(/[\u0300-\u036F]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60)
    .replace(/-+$/g, "");
  return isLandingSlug(s) ? s : fallback;
}

/** The platforms a lead's platform can be, from the link's platform or utm_source. */
const LEAD_PLATFORMS: Record<string, string> = {
  instagram: "instagram",
  ig: "instagram",
  tiktok: "tiktok",
  tt: "tiktok",
  youtube: "youtube",
  yt: "youtube",
  x: "x",
  twitter: "x",
  linkedin: "linkedin",
  li: "linkedin",
  facebook: "facebook",
  fb: "facebook",
};
export function leadPlatform(platform?: string | null, utmSource?: string | null): string | null {
  for (const raw of [platform, utmSource]) {
    const p = LEAD_PLATFORMS[(raw ?? "").trim().toLowerCase()];
    if (p) return p;
  }
  return null;
}

const opt = (max: number) => z.string().trim().max(max).optional().nullable();

/** What the torerone.com form posts. heardAboutOther is required when heardAbout is Other. */
export const leadSubmitSchema = z
  .object({
    firstName: z.string({ required_error: "Enter your first name" }).trim().min(1, "Enter your first name").max(80, "Use at most 80 characters"),
    lastName: z.string({ required_error: "Enter your last name" }).trim().min(1, "Enter your last name").max(80, "Use at most 80 characters"),
    email: z.string({ required_error: "Enter your email" }).trim().toLowerCase().max(254, "That email is too long").email("Enter a valid email"),
    heardAbout: z.preprocess((v) => (typeof v === "string" ? HEARD_ABOUT_LEGACY[v] ?? v : v), z.enum(HEARD_ABOUT_OPTIONS, { errorMap: () => ({ message: "Pick how you heard about me" }) })),
    heardAboutOther: opt(120),
    utm_source: opt(100),
    utm_medium: opt(100),
    utm_campaign: opt(100),
    utm_content: opt(100),
    kw: opt(60),
    platform: opt(40),
    referrer: opt(500),
    /** Honeypot: people never see it, so anything in it is a bot. */
    website: opt(500),
  })
  .superRefine((v, ctx) => {
    if (v.heardAbout === "Other" && !v.heardAboutOther?.trim()) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["heardAboutOther"], message: "Tell me where you heard about me" });
    }
  });
export type LeadSubmit = z.infer<typeof leadSubmitSchema>;

/** A Zod error as { field: first message }, the shape the form shows under each field. */
export function fieldErrors(err: z.ZodError): Record<string, string> {
  const out: Record<string, string> = {};
  for (const i of err.issues) {
    const k = String(i.path[0] ?? "form");
    out[k] ??= i.message;
  }
  return out;
}

/** The From name when Settings has none saved (L2). */
export const DEFAULT_SENDER_NAME = "Tyrone Madison";
/** Where the Settings test email goes unless changed: a different domain from the sender (L2). */
export const TEST_EMAIL_DEFAULT_TO = "tye@mail.grokbot.com";
/** Test emails a brand may send per hour (L2). */
export const TEST_EMAIL_PER_HOUR = 5;

/**
 * The sender settings, saved per brand: address, From name and Reply-To.
 * Each is optional so a screen can save one field at a time (and a desktop
 * from before L2 still saves the address alone). An empty name or Reply-To
 * clears it back to the default.
 */
export const senderEmailSchema = z
  .object({
    senderEmail: z.string().trim().toLowerCase().max(254).email("Enter a valid email").optional(),
    senderName: z
      .string()
      .trim()
      .max(80, "Use at most 80 characters")
      .refine((s) => !/[\r\n"<>\\]/.test(s), "Letters, spaces and simple punctuation only")
      .optional()
      .nullable(),
    replyTo: z.union([z.literal(""), z.string().trim().toLowerCase().max(254).email("Enter a valid email")]).optional().nullable(),
  })
  .strict()
  .refine((v) => v.senderEmail !== undefined || v.senderName !== undefined || v.replyTo !== undefined, { message: "Nothing to save", path: ["senderEmail"] });

/** The sender a brand's email goes out as, with the defaults filled in. Read at send time. */
export function senderOf(c: { senderEmail?: string | null; senderName?: string | null; replyTo?: string | null }): { email: string; name: string; replyTo: string | null } {
  const email = c.senderEmail?.trim() || DEFAULT_SENDER_EMAIL;
  const replyTo = c.replyTo?.trim() || null;
  return { email, name: c.senderName?.trim() || DEFAULT_SENDER_NAME, replyTo: replyTo && replyTo !== email ? replyTo : null };
}

/** `"Tyrone Madison" <tyrone@torerone.com>`: the name quoted, so commas and dots are safe. */
export function fromHeaderFor(name: string, email: string): string {
  const clean = name.replace(/[\r\n"<>\\]/g, "").trim();
  return clean ? `"${clean}" <${email}>` : email;
}

/** The thank-you next step on a landing page (L2): a label and an http(s) link. Empty clears. */
export const nextStepFields = {
  nextStepLabel: z.string().trim().max(60, "Use at most 60 characters").optional().nullable(),
  nextStepUrl: z
    .string()
    .trim()
    .max(1000)
    .refine((u) => u === "" || /^https?:\/\/[^\s/]+\.[^\s]+/i.test(u), "Use an http or https link")
    .optional()
    .nullable(),
};
/** Both halves or neither: a label with no link (or the other way) is refused. Untouched (both undefined) is fine. */
export const nextStepPairOk = (v: { nextStepLabel?: string | null; nextStepUrl?: string | null }): boolean =>
  (v.nextStepLabel === undefined && v.nextStepUrl === undefined) || !v.nextStepLabel === !v.nextStepUrl;

/** The public next step, or null when either half is empty (hidden on the page). */
export const nextStepOf = (p: { nextStepLabel?: string | null; nextStepUrl?: string | null }): { label: string; url: string } | null =>
  p.nextStepLabel?.trim() && p.nextStepUrl?.trim() ? { label: p.nextStepLabel.trim(), url: p.nextStepUrl.trim() } : null;

/** Where a lead stands (L2): unsubscribed beats verified beats unverified. */
export type LeadState = "unsubscribed" | "verified" | "unverified";
export const leadState = (l: { verifiedAt?: Date | string | null; unsubscribedAt?: Date | string | null }): LeadState =>
  l.unsubscribedAt ? "unsubscribed" : l.verifiedAt ? "verified" : "unverified";
export const LEAD_STATE_LABEL: Record<LeadState, string> = { unsubscribed: "Unsubscribed", verified: "Verified", unverified: "Unverified" };

/**
 * Whether an email may go to a lead. The file they asked for (transactional)
 * always goes, even after an unsubscribe: they just asked for it again.
 * Anything else (marketing) skips unsubscribed leads.
 */
export const leadMaySend = (l: { unsubscribedAt?: Date | string | null }, kind: "transactional" | "marketing"): boolean => kind === "transactional" || !l.unsubscribedAt;

// ---------------------------------------------------------------------------
// Sender health (L2): SPF, DKIM and DMARC for the sender domain, for Resend
// ---------------------------------------------------------------------------

/** What DNS answered for the sender domain. Empty arrays for no record. */
export interface SenderDns {
  domain: string;
  /** TXT on send.<domain>, Resend's return-path subdomain. */
  spfSend: string[];
  /** MX on send.<domain> (bounces come back here). */
  mxSend: string[];
  /** TXT on resend._domainkey.<domain>. */
  dkim: string[];
  /** TXT on _dmarc.<domain>. */
  dmarc: string[];
  /** TXT on the domain itself (an SPF there is fine, not needed for Resend). */
  root: string[];
}

export interface HealthRow {
  key: "spf" | "dkim" | "dmarc";
  label: string;
  ok: boolean;
  /** Plain words: what was found, or what is missing. */
  reason: string;
  /** The exact record to add when failing (host, type, value). */
  fix: { host: string; type: "TXT" | "MX"; value: string } | null;
}

export const senderDomain = (email: string): string => (email.split("@")[1] ?? "").trim().toLowerCase();

/**
 * The pass/fail rows for a sender domain, from the DNS answers. Resend sends
 * from Amazon SES: SPF lives on send.<domain> (include:amazonses.com) with an
 * MX there for bounces, DKIM at resend._domainkey.<domain>, and DMARC at
 * _dmarc.<domain>. Pure, so it is checked without DNS.
 */
export function evaluateSenderDns(d: SenderDns): HealthRow[] {
  const dom = d.domain;
  const spf = d.spfSend.find((t) => /^v=spf1\b/i.test(t.trim()));
  const spfOk = !!spf && /\binclude:amazonses\.com\b/i.test(spf);
  const mxOk = d.mxSend.some((m) => /amazonses\.com\.?$/i.test(m));
  const dkim = d.dkim.find((t) => /(^|;)\s*p=[A-Za-z0-9+/=]{20,}/.test(t));
  const dmarc = d.dmarc.find((t) => /^v=DMARC1\b/i.test(t.trim()));
  const policy = dmarc ? (/(?:^|;)\s*p\s*=\s*(none|quarantine|reject)/i.exec(dmarc)?.[1]?.toLowerCase() ?? null) : null;
  return [
    {
      key: "spf",
      label: "SPF",
      ok: spfOk && mxOk,
      reason: spfOk && mxOk
        ? `send.${dom} allows Resend (include:amazonses.com) and takes bounces.`
        : !spf
          ? `No SPF record on send.${dom}, so receivers cannot tell Resend may send for ${dom}.`
          : !spfOk
            ? `The SPF record on send.${dom} does not include amazonses.com.`
            : `send.${dom} has SPF but no MX record for bounces.`,
      fix: spfOk && mxOk ? null : !spfOk ? { host: `send.${dom}`, type: "TXT", value: "v=spf1 include:amazonses.com ~all" } : { host: `send.${dom}`, type: "MX", value: "10 feedback-smtp.us-east-1.amazonses.com" },
    },
    {
      key: "dkim",
      label: "DKIM",
      ok: !!dkim,
      reason: dkim ? `resend._domainkey.${dom} has a signing key.` : `No DKIM key at resend._domainkey.${dom}, so emails are not signed for ${dom}.`,
      fix: dkim ? null : { host: `resend._domainkey.${dom}`, type: "TXT", value: "p=<the key Resend shows under Domains, torerone.com, DKIM>" },
    },
    {
      key: "dmarc",
      label: "DMARC",
      ok: !!policy,
      reason: !dmarc
        ? `No DMARC record at _dmarc.${dom}. Gmail and Yahoo expect one from bulk senders.`
        : !policy
          ? `The DMARC record at _dmarc.${dom} has no policy (p=).`
          : policy === "none"
            ? `Policy p=none: present and monitoring only. Raise it to quarantine once mail is clean.`
            : `Policy p=${policy}.`,
      fix: policy ? null : { host: `_dmarc.${dom}`, type: "TXT", value: "v=DMARC1; p=none;" },
    },
  ];
}

export interface LeadRow {
  createdAt: Date | string;
  firstName: string;
  lastName: string;
  email: string;
  heardAbout: string;
  heardAboutOther: string | null;
  videoTitle: string;
  slug: string;
  keyword: string | null;
  platform: string | null;
  utmSource: string | null;
  utmMedium: string | null;
  utmCampaign: string | null;
  utmContent: string | null;
  referrer: string | null;
  emailStatus: string;
  emailError: string | null;
  repeat: boolean;
  touchCount?: number;
  lastTouchAt?: Date | string | null;
  verifiedAt?: Date | string | null;
  unsubscribedAt?: Date | string | null;
  /** L1: the newest submit's tracking (the columns above are the first touch), and when Tyrone marked them contacted. */
  lastTouch?: { utmSource: string | null; utmMedium: string | null; utmCampaign: string | null; utmContent: string | null; createdAt: Date | string } | null;
  contactedAt?: Date | string | null;
}

export const LEAD_CSV_HEADER = [
  "Date",
  "First name",
  "Last name",
  "Email",
  "How they heard",
  "Other",
  "Video",
  "Landing page",
  "Keyword",
  "Platform",
  "utm_source",
  "utm_medium",
  "utm_campaign",
  "utm_content",
  "Referrer",
  "Email status",
  "Email error",
  "Repeat email",
  "Status",
  "Submits",
  "Last submit",
  // L1: first and last touch, and the Contacted toggle.
  "First touch",
  "Last touch",
  "Last touch utm_source",
  "Last touch utm_medium",
  "Last touch utm_campaign",
  "Last touch utm_content",
  "Contacted",
  "Contacted at",
];

/**
 * One CSV cell: quoted when it has to be, and a leading = + - @ or tab
 * neutralised so a spreadsheet never runs a lead's name as a formula.
 */
export function csvCell(v: unknown): string {
  let s = v === null || v === undefined ? "" : v instanceof Date ? v.toISOString() : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

const iso = (d: Date | string) => (typeof d === "string" ? d : d.toISOString());

/** The leads export, header first, CRLF lines (what Excel and Sheets expect). */
export function leadsCsv(rows: LeadRow[]): string {
  const lines = [LEAD_CSV_HEADER.map(csvCell).join(",")];
  for (const r of rows) {
    lines.push(
      [
        typeof r.createdAt === "string" ? r.createdAt : r.createdAt.toISOString(),
        r.firstName,
        r.lastName,
        r.email,
        r.heardAbout,
        r.heardAboutOther ?? "",
        r.videoTitle,
        r.slug,
        r.keyword ?? "",
        r.platform ?? "",
        r.utmSource ?? "",
        r.utmMedium ?? "",
        r.utmCampaign ?? "",
        r.utmContent ?? "",
        r.referrer ?? "",
        EMAIL_STATUS_LABEL[r.emailStatus as EmailStatus] ?? r.emailStatus,
        r.emailError ?? "",
        r.repeat ? "yes" : "",
        LEAD_STATE_LABEL[leadState(r)],
        r.touchCount ?? 1,
        r.lastTouchAt ? (typeof r.lastTouchAt === "string" ? r.lastTouchAt : r.lastTouchAt.toISOString()) : "",
        iso(r.createdAt),
        iso(r.lastTouch?.createdAt ?? r.lastTouchAt ?? r.createdAt),
        (r.lastTouch ? r.lastTouch.utmSource : r.utmSource) ?? "",
        (r.lastTouch ? r.lastTouch.utmMedium : r.utmMedium) ?? "",
        (r.lastTouch ? r.lastTouch.utmCampaign : r.utmCampaign) ?? "",
        (r.lastTouch ? r.lastTouch.utmContent : r.utmContent) ?? "",
        r.contactedAt ? "yes" : "",
        r.contactedAt ? iso(r.contactedAt) : "",
      ]
        .map(csvCell)
        .join(","),
    );
  }
  return `${lines.join("\r\n")}\r\n`;
}

/** "2.4 MB", "820 KB". */
export function fileSizeLabel(bytes: number | null | undefined): string {
  if (!bytes || bytes < 0) return "";
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

/** The message must still carry the form link, as {form_link} or the link itself. */
export const hasFormLink = (text: string, link: string | null | undefined): boolean => text.includes("{form_link}") || (!!link && text.includes(link.split("?")[0]!));
