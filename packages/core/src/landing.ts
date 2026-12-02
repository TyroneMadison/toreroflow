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
export const HEARD_ABOUT_OPTIONS = ["Instagram", "TikTok", "YouTube", "X", "LinkedIn", "Friend / Referral", "Other"] as const;
export type HeardAbout = (typeof HEARD_ABOUT_OPTIONS)[number];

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
    heardAbout: z.enum(HEARD_ABOUT_OPTIONS, { errorMap: () => ({ message: "Pick how you heard about me" }) }),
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

/** The sender setting: a plain email, saved per brand. */
export const senderEmailSchema = z.object({ senderEmail: z.string().trim().toLowerCase().max(254).email("Enter a valid email") }).strict();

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
