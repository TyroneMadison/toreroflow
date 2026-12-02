import { createWriteStream, promises as fs } from "node:fs";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import dns from "node:dns/promises";
import {
  configOf,
  DEFAULT_FORM_DM,
  FORM_LINK_VAR,
  evaluateSenderDns,
  fieldErrors,
  leadState,
  nextStepFields,
  nextStepOf,
  nextStepPairOk,
  senderDomain,
  senderOf,
  TEST_EMAIL_DEFAULT_TO,
  TEST_EMAIL_PER_HOUR,
  trackedLinks,
  UTM_SOURCES,
  type HealthRow,
  type SenderDns,
  fileSizeLabel,
  HEARD_ABOUT_OPTIONS,
  LANDING_FILE_HINT,
  LANDING_FILE_MAX_BYTES,
  LANDING_FILE_TYPES,
  formLinkUrl,
  LEAD_FIELDS,
  leadPlatform,
  leadsCsv,
  leadSubmitSchema,
  NO_CTA_MESSAGE,
  normalizeKeyword,
  scanCta,
  senderEmailSchema,
  slugify,
  landingSlugIn,
  swapLandingSlug,
  transcriptFromSegments,
  type LeadRow,
} from "@toreroflow/core";
import { getPrisma, resendLastEvent, sendEmail, signedFilePath, uaHash, videoTitle, type Prisma } from "@toreroflow/db";
import { actingUserId, isViewer } from "../auth/actingUser";
import { env } from "../env";
import { fileLink } from "../files/link";
import { clientIp, rateLimiter } from "../ideas/rateLimit";
import { requireAuth } from "../plugins/requireAuth";
import { toreroneOnly } from "../triggers/gate";
import { videoEntry } from "./triggers";

/**
 * Per-video landing pages, their leads and the one-click "Create landing page
 * & keyword rule" (K1). Torerone only, like every Create > Workflows feature
 * J1 added: toreroneOnly answers 403 for any other brand on every route here,
 * bots included. Reads for anyone signed in on Torerone; writes for the
 * operator and full-access bots (Polly), never a viewer.
 *
 * The public page is on torerone.com (hero-app); this API serves it JSON at
 * /public/landing-pages/:slug and takes the form at .../submit. See
 * docs/landing-pages-public-api.md.
 */

// ---------------------------------------------------------------------------
// Shared bits
// ---------------------------------------------------------------------------

/** An absolute signed link to a stored file (7 days by default), or null without a public API address. */
export function absoluteFileLink(key: string | null | undefined, ttlMs?: number): string | null {
  if (!key) return null;
  const rel = signedFilePath(key, env.JWT_SECRET, Date.now(), ttlMs);
  return env.PUBLIC_API_URL ? `${env.PUBLIC_API_URL}${rel}` : rel;
}

/** How long the thank-you state's instant download link works (L2). The emailed link is the long-lived one. */
export const INSTANT_DOWNLOAD_TTL_MS = 30 * 60_000;

// ---------------------------------------------------------------------------
// Sender health and test emails (L2)
// ---------------------------------------------------------------------------

/** Deliveries that will not change again: the status API is not asked about them. */
const FINAL_DELIVERY = new Set(["delivered", "bounced", "complained", "opened", "clicked"]);

type SendRow = Prisma.EmailSendGetPayload<object>;
const sendView = (r: SendRow) => ({
  id: r.id,
  to: r.toEmail,
  from: r.fromEmail,
  fromName: r.fromName,
  replyTo: r.replyTo,
  status: r.status,
  error: r.error,
  providerId: r.providerId,
  delivery: r.delivery,
  deliveryAt: r.deliveryAt?.toISOString() ?? null,
  createdAt: r.createdAt.toISOString(),
});

function escHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function testEmailHtml(i: { name: string; email: string; replyTo: string | null; at: string }): string {
  return `
<div style="font-family:Arial,Helvetica,sans-serif;max-width:560px;margin:0 auto;color:#111">
  <h2 style="margin:18px 0 6px">Test email from Toreroflow</h2>
  <p style="margin:0 0 14px;color:#444">Landing page emails go out exactly like this one.</p>
  <p style="margin:0;line-height:1.6">From: <b>${escHtml(i.name)}</b> &lt;${escHtml(i.email)}&gt;<br>Reply-To: ${escHtml(i.replyTo ?? i.email)}<br>Sent: ${escHtml(i.at)}</p>
</div>`;
}

export interface SenderHealth {
  domain: string;
  checkedAt: string;
  cached: boolean;
  rows: HealthRow[];
  allOk: boolean;
  provider: { name: "Resend"; domainStatus: string | null; note: string | null };
}

const healthCache = new Map<string, { at: number; value: SenderHealth }>();
/** DNS and fetch for the sender-health route; the check swaps in fakes, the server uses real DNS. */
export const healthDeps: Omit<HealthDeps, "refresh" | "now"> = {};
const HEALTH_TTL_MS = 5 * 60_000;

export interface HealthDeps {
  resolveTxt?: (host: string) => Promise<string[][]>;
  resolveMx?: (host: string) => Promise<Array<{ exchange: string }>>;
  fetch?: typeof fetch;
  refresh?: boolean;
  now?: number;
}

/**
 * SPF, DKIM and DMARC of a sender domain for Resend, from live DNS, plus the
 * domain's status in Resend when the key may read it (a send-only key cannot:
 * that is said, not hidden). Cached five minutes per domain.
 */
export async function senderHealth(domain: string, deps: HealthDeps = {}): Promise<SenderHealth> {
  const now = deps.now ?? Date.now();
  const hit = healthCache.get(domain);
  if (hit && !deps.refresh && now - hit.at < HEALTH_TTL_MS) return { ...hit.value, cached: true };
  const txt = deps.resolveTxt ?? dns.resolveTxt;
  const mx = deps.resolveMx ?? dns.resolveMx;
  const txtOf = async (host: string) => (await txt(host).catch(() => [] as string[][])).map((parts) => parts.join(""));
  const answers: SenderDns = {
    domain,
    spfSend: await txtOf(`send.${domain}`),
    mxSend: (await mx(`send.${domain}`).catch(() => [])).map((m) => m.exchange),
    dkim: await txtOf(`resend._domainkey.${domain}`),
    dmarc: await txtOf(`_dmarc.${domain}`),
    root: await txtOf(domain),
  };
  const rows = evaluateSenderDns(answers);
  let provider: SenderHealth["provider"] = { name: "Resend", domainStatus: null, note: env.RESEND_API_KEY ? null : "RESEND_API_KEY is not set on the server." };
  if (env.RESEND_API_KEY) {
    try {
      const res = await (deps.fetch ?? fetch)("https://api.resend.com/domains", { headers: { Authorization: `Bearer ${env.RESEND_API_KEY}` }, signal: AbortSignal.timeout(10_000) });
      if (res.status === 401 || res.status === 403) provider = { name: "Resend", domainStatus: null, note: "The Resend key can only send, so Resend's own domain status is not shown. The DNS rows above are checked live." };
      else if (res.ok) {
        const list = ((await res.json()) as { data?: Array<{ name?: string; status?: string }> }).data ?? [];
        const d = list.find((x) => x.name?.toLowerCase() === domain);
        provider = { name: "Resend", domainStatus: d?.status ?? null, note: d ? null : `${domain} is not added in Resend > Domains.` };
      }
    } catch {
      provider = { name: "Resend", domainStatus: null, note: "Resend did not answer. The DNS rows above are checked live." };
    }
  }
  const value: SenderHealth = { domain, checkedAt: new Date(now).toISOString(), cached: false, rows, allOk: rows.every((r) => r.ok), provider };
  healthCache.set(domain, { at: now, value });
  return value;
}

/** Writes are the operator's and full-access bots' (Polly); viewers read only. */
async function landingWriteGuard(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  if (request.method === "GET" || request.method === "HEAD" || reply.sent) return;
  // The transcript scan is a POST only for the size of its body: it reads and changes nothing.
  if (request.routeOptions.url === "/clients/:id/landing-pages/scan") return;
  if (await isViewer(request)) {
    await reply.status(403).send({ error: "viewers can see landing pages and leads but cannot change them", reason: "viewer_read_only" });
  }
}

/** A bad body or query: 400 in the shape the server's error handler gives every route. */
const invalid = (reply: FastifyReply, err: z.ZodError) =>
  reply.status(400).send({ error: "validation failed", issues: err.issues.map((i) => ({ path: i.path.join("."), message: i.message })) });

type PageRow = Prisma.LandingPageGetPayload<object>;

const pageSelectCounts = { _count: { select: { leads: true } } } as const;

/** The page name a lead shows when its page is gone and no title was copied onto it (LD1). */
const DELETED_PAGE_TITLE = "Deleted landing page";

/** The page title a video gets: its calendar name without a file extension (public on torerone.com). */
export function pageTitleOf(asset: Parameters<typeof videoTitle>[0], given?: string | null): string {
  return (given?.trim() || videoTitle(asset).replace(/\.(mp4|mov|m4v|webm|mkv)$/i, "").trim() || "Video").slice(0, 200);
}

export async function uniqueSlug(base: string): Promise<string> {
  const prisma = getPrisma();
  for (let i = 1; i < 50; i++) {
    const candidate = i === 1 ? base : `${base.slice(0, 56)}-${i}`;
    if (!(await prisma.landingPage.findUnique({ where: { slug: candidate }, select: { id: true } }))) return candidate;
  }
  return `${base.slice(0, 50)}-${Date.now().toString(36)}`;
}

/** Copy the video's thumbnail next to the page, so the month-after-posting image sweep cannot break it. */
async function copyThumb(clientId: string, pageId: string, asset: { id: string; coverKey: string | null; thumbDeletedAt: Date | null } | null): Promise<string | null> {
  if (!asset || asset.thumbDeletedAt) return null;
  const from = asset.coverKey ?? `${clientId}/${asset.id}/thumb.jpg`;
  const ext = path.extname(from) || ".jpg";
  const to = `${clientId}/landing/${pageId}/thumb${ext}`;
  try {
    await fs.mkdir(path.dirname(path.join(env.STORAGE_DIR, to)), { recursive: true });
    await fs.copyFile(path.join(env.STORAGE_DIR, from), path.join(env.STORAGE_DIR, to));
    return to;
  } catch {
    return null;
  }
}

/** The calendar video a page belongs to, for the card (LD1). Null: none linked, or that post is gone. */
export interface LinkedVideo {
  id: string;
  title: string;
  thumbUrl: string | null;
  /** The post's own status: draft | scheduled | publishing | posted | failed. */
  status: string;
  /** The earliest platform time it is scheduled for, and the first time it went out. */
  scheduledAt: string | null;
  publishedAt: string | null;
  platforms: string[];
}

export interface LandingPageView {
  id: string;
  slug: string;
  title: string;
  keyword: string | null;
  enabled: boolean;
  calendarPostId: string | null;
  thumbUrl: string | null;
  destinationUrl: string | null;
  /** https://torerone.com/v/<slug>, no tracking (the Open button). */
  formLink: string | null;
  /** The tracked link per utm_source, what Copy copies (L2). */
  trackedLinks: Record<string, string> | null;
  /** The thank-you state's one next step (L2), or null when not set. */
  nextStep: { label: string; url: string } | null;
  file: { name: string; size: number | null; sizeLabel: string; type: string | null; url: string | null } | null;
  leads: number;
  /** LD1: the linked calendar video; null when not linked or the post was deleted. */
  video?: LinkedVideo | null;
  createdAt: string;
  updatedAt: string;
}

export function pageView(p: PageRow & { _count?: { leads: number } }, video?: LinkedVideo | null): LandingPageView {
  return {
    id: p.id,
    slug: p.slug,
    title: p.title,
    keyword: p.keyword,
    enabled: p.enabled,
    calendarPostId: p.calendarPostId,
    thumbUrl: p.thumbKey ? fileLink(p.thumbKey) : null,
    destinationUrl: p.destinationUrl,
    formLink: formLinkUrl(env.LANDING_PAGE_BASE_URL, p.slug),
    trackedLinks: trackedLinks(env.LANDING_PAGE_BASE_URL, p.slug, p.keyword),
    nextStep: nextStepOf(p),
    file: p.fileKey ? { name: p.fileName ?? "file", size: p.fileSize, sizeLabel: fileSizeLabel(p.fileSize), type: p.fileType, url: fileLink(p.fileKey) } : null,
    leads: p._count?.leads ?? 0,
    ...(video !== undefined ? { video } : {}),
    createdAt: p.createdAt.toISOString(),
    updatedAt: p.updatedAt.toISOString(),
  };
}

/**
 * Find or make the landing page for a calendar video: one page per video, so
 * a second call returns the first page (the one-click is idempotent). A
 * keyword given again replaces the page's keyword.
 */
export async function ensureLandingPage(input: {
  clientId: string;
  postId: string;
  /** Null keeps the page's keyword (or none, for a new page). */
  keyword: string | null;
  title?: string | null;
  createdById?: string | null;
}): Promise<{ page: PageRow; created: boolean }> {
  const prisma = getPrisma();
  const existing = await prisma.landingPage.findUnique({ where: { calendarPostId: input.postId } });
  if (existing) {
    if (existing.clientId !== input.clientId) throw Object.assign(new Error("That calendar video belongs to another brand."), { statusCode: 400 });
    if (input.keyword && existing.keyword !== input.keyword) {
      return { page: await prisma.landingPage.update({ where: { id: existing.id }, data: { keyword: input.keyword } }), created: false };
    }
    return { page: existing, created: false };
  }
  const post = await prisma.post.findFirst({
    where: { id: input.postId, clientId: input.clientId, deletedAt: null },
    select: { id: true, mediaAsset: { select: { id: true, draftCopy: true, originalName: true, coverKey: true, thumbDeletedAt: true } } },
  });
  if (!post) throw Object.assign(new Error("That calendar video is not in this brand."), { statusCode: 404 });
  // The calendar's name for it, without a file extension (the title is public on torerone.com).
  const title = pageTitleOf(post.mediaAsset, input.title);
  const slug = await uniqueSlug(slugify(title));
  let page: PageRow;
  try {
    page = await prisma.landingPage.create({
      data: { clientId: input.clientId, calendarPostId: post.id, slug, title, keyword: input.keyword, createdById: input.createdById ?? null },
    });
  } catch (e) {
    // Two presses at once: the unique calendarPostId lets one win; the other returns it.
    const again = await prisma.landingPage.findUnique({ where: { calendarPostId: input.postId } });
    if (again) return { page: again, created: false };
    throw e;
  }
  const thumbKey = await copyThumb(input.clientId, page.id, post.mediaAsset);
  if (thumbKey) page = await prisma.landingPage.update({ where: { id: page.id }, data: { thumbKey } });
  return { page, created: true };
}

/**
 * The landing page a LinkedIn caption links to (L3, item 25). The schedule
 * screen fills the box before the calendar video exists, with the slug its
 * page will get. A link to a page that does not exist yet makes the video's
 * page now; if it came out under another slug (taken in the meantime), the
 * caption's link moves to it. A link to a page that exists is left as typed,
 * and a caption with no landing link changes nothing. Returns what to post.
 */
export async function ensureCaptionLanding(input: { clientId: string; postId: string; caption: string; createdById: string | null }): Promise<string> {
  const slug = landingSlugIn(input.caption, env.LANDING_PAGE_BASE_URL);
  if (!slug) return input.caption;
  if (await getPrisma().landingPage.findUnique({ where: { slug }, select: { id: true } })) return input.caption;
  const { page } = await ensureLandingPage({ clientId: input.clientId, postId: input.postId, keyword: null, createdById: input.createdById });
  return page.slug === slug ? input.caption : swapLandingSlug(input.caption, slug, page.slug);
}

const firstIso = (ds: Array<Date | null>): string | null => ds.filter((d): d is Date => !!d).sort((a, b) => +a - +b)[0]?.toISOString() ?? null;

/**
 * The linked calendar videos of a brand's pages (LD1), in one query whatever
 * the number of pages. Only that brand's posts that are not deleted: a page
 * whose post is gone (or another brand's id) gets nothing, the card's "Not
 * linked" state.
 */
export async function linkedVideos(clientId: string, postIds: Array<string | null>): Promise<Map<string, LinkedVideo>> {
  const ids = [...new Set(postIds.filter((x): x is string => !!x))];
  if (!ids.length) return new Map();
  const posts = await getPrisma().post.findMany({
    where: { id: { in: ids }, clientId, deletedAt: null },
    select: {
      id: true,
      clientId: true,
      status: true,
      mediaAsset: { select: { id: true, draftCopy: true, originalName: true, coverKey: true, thumbDeletedAt: true } },
      targets: { select: { platform: true, scheduledAt: true, publishedAt: true } },
    },
  });
  return new Map(
    posts.map((p) => {
      const a = p.mediaAsset;
      const video: LinkedVideo = {
        id: p.id,
        title: pageTitleOf(a),
        thumbUrl: a && !a.thumbDeletedAt ? fileLink(a.coverKey ?? `${p.clientId}/${a.id}/thumb.jpg`) : null,
        status: String(p.status),
        scheduledAt: firstIso(p.targets.map((t) => t.scheduledAt)),
        publishedAt: firstIso(p.targets.map((t) => t.publishedAt)),
        platforms: [...new Set(p.targets.map((t) => String(t.platform)))],
      };
      return [p.id, video];
    }),
  );
}

/** Pages as the management routes show them, with their linked videos (one extra query in all). */
export async function pageViews(clientId: string, rows: Array<PageRow & { _count?: { leads: number } }>): Promise<LandingPageView[]> {
  const videos = await linkedVideos(clientId, rows.map((r) => r.calendarPostId));
  return rows.map((r) => pageView(r, (r.calendarPostId && videos.get(r.calendarPostId)) || null));
}

/** Why a rule was paused when its video's landing page was deleted (LD1). */
export const PAGE_DELETED_PAUSE = "Its landing page was deleted, so {form_link} has nothing to point to. Take {form_link} out of the message or create the landing page again, then resume.";

export interface LandingDeleteSummary {
  deleted: true;
  pageId: string;
  slug: string;
  title: string;
  /** Leads kept as history: their page link is cleared and the page's title and slug copied onto them. */
  leadsKept: number;
  /** Of those, emails still queued for the file, marked skipped (the file goes with the page). */
  emailsSkipped: number;
  /** Live keyword rules on the page's video whose message uses {form_link}, paused (they would send it blank). */
  rulesPaused: number;
  /** Page views (the Workflows "clicks") removed with the page. */
  visitsRemoved: number;
  /** Whether the attached file was found in storage and removed. */
  fileRemoved: boolean;
}

/**
 * Delete one landing page for good (LD1), in one transaction: its leads stay
 * (page link set to null, title and slug copied onto them, their touches
 * kept), emails still waiting for its file are skipped, live keyword rules
 * whose message needs {form_link} are paused (the link would go out blank),
 * its daily view rows go with it. The stored file and thumbnail are removed
 * after the commit, best effort: a missing file is fine and a storage error
 * is logged, never undoing the delete. Null when there is no such page for
 * this brand, including the second of two deletes racing (P2025).
 */
export async function deleteLandingPage(clientId: string, pageId: string, log: (o: object, m: string) => void = () => undefined): Promise<LandingDeleteSummary | null> {
  const prisma = getPrisma();
  let gone: { summary: Omit<LandingDeleteSummary, "fileRemoved">; fileKey: string | null; thumbKey: string | null } | null;
  try {
    gone = await prisma.$transaction(async (tx) => {
      const p = await tx.landingPage.findFirst({ where: { id: pageId, clientId } });
      if (!p) return null;
      const leadsKept = (await tx.landingLead.updateMany({ where: { landingPageId: p.id }, data: { pageTitle: p.title, pageSlug: p.slug } })).count;
      const emailsSkipped = (
        await tx.landingLead.updateMany({ where: { landingPageId: p.id, emailStatus: "queued" }, data: { emailStatus: "skipped_no_file", emailError: "The landing page was deleted before the email went" } })
      ).count;
      const visitsRemoved = (await tx.landingVisit.aggregate({ where: { landingPageId: p.id }, _sum: { count: true } }))._sum.count ?? 0;
      const live = p.calendarPostId
        ? await tx.dmAutomation.findMany({ where: { clientId, linkedPostId: p.calendarPostId, status: "live", deletedAt: null }, select: { id: true, published: true } })
        : [];
      const needLink = live.filter((r) => {
        const c = configOf((r.published ?? {}) as Record<string, unknown>);
        return [c.steps[0]?.text ?? "", ...c.publicReplies].join(" ").includes(FORM_LINK_VAR);
      });
      if (needLink.length) {
        await tx.dmAutomation.updateMany({ where: { id: { in: needLink.map((r) => r.id) } }, data: { status: "paused", autoPausedAt: new Date(), pauseReason: PAGE_DELETED_PAUSE } });
      }
      // Leads: SET NULL (kept). Visits: CASCADE. Already deleted by a racing call: P2025.
      await tx.landingPage.delete({ where: { id: p.id } });
      return { summary: { deleted: true as const, pageId: p.id, slug: p.slug, title: p.title, leadsKept, emailsSkipped, rulesPaused: needLink.length, visitsRemoved }, fileKey: p.fileKey, thumbKey: p.thumbKey };
    });
  } catch (e) {
    if ((e as { code?: string }).code === "P2025") return null;
    throw e;
  }
  if (!gone) return null;
  const rm = async (key: string | null): Promise<boolean> => {
    if (!key) return false;
    try {
      await fs.rm(path.join(env.STORAGE_DIR, key));
      return true;
    } catch (e) {
      if ((e as { code?: string }).code !== "ENOENT") log({ err: String(e), key }, "landing page file could not be removed");
      return false;
    }
  };
  const fileRemoved = await rm(gone.fileKey);
  await rm(gone.thumbKey);
  // The page's own folder, once nothing else is in it.
  await fs.rmdir(path.join(env.STORAGE_DIR, clientId, "landing", gone.summary.pageId)).catch(() => undefined);
  return { ...gone.summary, fileRemoved };
}

/**
 * Which keyword a create may use. A keyword the transcript asked for (the
 * best CTA or one of the others) is always fine; anything else needs
 * manualKeyword, the explicit "I typed it myself". No CTA and no manual
 * keyword: refused with the same words the screen shows.
 */
export function pickKeyword(transcript: string, keyword: string | null | undefined, manualKeyword: boolean): { ok: true; keyword: string; detected: boolean } | { ok: false; error: string; reason: string } {
  const scan = scanCta(transcript);
  const found = scan.best ? [scan.best, ...scan.alternatives].map((h) => h.keyword) : [];
  if (keyword !== undefined && keyword !== null && keyword !== "") {
    const k = normalizeKeyword(keyword);
    if (!k) return { ok: false, error: "That keyword cannot be used. Use one to three words of letters and digits.", reason: "bad_keyword" };
    if (found.includes(k)) return { ok: true, keyword: k, detected: true };
    if (manualKeyword) return { ok: true, keyword: k, detected: false };
    return { ok: false, error: found.length ? `The transcript asks for ${found.join(", ")}, not ${k}. Pick one of those, or mark the keyword as typed by hand.` : NO_CTA_MESSAGE, reason: found.length ? "keyword_not_in_transcript" : "no_cta" };
  }
  if (scan.best) return { ok: true, keyword: scan.best.keyword, detected: true };
  return { ok: false, error: NO_CTA_MESSAGE, reason: "no_cta" };
}

// ---------------------------------------------------------------------------
// Management (Create > Workflows), Torerone only
// ---------------------------------------------------------------------------

const patchSchema = z
  .object({
    enabled: z.boolean().optional(),
    title: z.string().trim().min(1).max(200).optional(),
    destinationUrl: z.string().trim().url().max(1000).refine((u) => /^https?:\/\//i.test(u), "Use an http or https link").nullable().optional().or(z.literal("").transform(() => null)),
    keyword: z.string().trim().max(60).optional(),
    ...nextStepFields,
  })
  .strict()
  .refine(nextStepPairOk, { message: "Give the next step both a label and a link, or clear both", path: ["nextStepUrl"] });

const createSchema = z.object({ postId: z.string().min(1).max(64), keyword: z.string().max(60).optional(), title: z.string().trim().max(200).optional() }).strict();

const scanSchema = z.object({ transcript: z.string().max(200_000).optional(), assetId: z.string().max(64).optional(), postId: z.string().max(64).optional() }).strict();

export async function landingPageRoutes(app: FastifyInstance): Promise<void> {
  const prisma = getPrisma();
  app.addHook("onRequest", requireAuth);
  app.addHook("onRequest", toreroneOnly);
  app.addHook("onRequest", landingWriteGuard);

  const owned = (clientId: string, pid: string) => prisma.landingPage.findFirst({ where: { id: pid, clientId }, include: pageSelectCounts });
  const oneView = async (clientId: string, row: PageRow & { _count?: { leads: number } }) => (await pageViews(clientId, [row]))[0]!;

  app.get<{ Params: { id: string } }>("/clients/:id/landing-pages", async (request) => {
    const rows = await prisma.landingPage.findMany({ where: { clientId: request.params.id }, include: pageSelectCounts, orderBy: { createdAt: "desc" }, take: 500 });
    return { pages: await pageViews(request.params.id, rows), base: env.LANDING_PAGE_BASE_URL, fileHint: LANDING_FILE_HINT, fileMaxBytes: LANDING_FILE_MAX_BYTES };
  });

  /**
   * The landing page alone for a calendar video (Workflows' keyword entry,
   * "Create landing page"): no rule is touched, the entry saves those. One per
   * video, so a second call returns the first page.
   */
  app.post<{ Params: { id: string } }>("/clients/:id/landing-pages", async (request, reply) => {
    const parsedBody = createSchema.safeParse(request.body ?? {});
    if (!parsedBody.success) return invalid(reply, parsedBody.error);
    const keyword = parsedBody.data.keyword ? normalizeKeyword(parsedBody.data.keyword) : "";
    if (parsedBody.data.keyword && !keyword) return reply.status(400).send({ error: "That keyword cannot be used. Use one to three words of letters and digits.", reason: "bad_keyword" });
    const { page, created } = await ensureLandingPage({ clientId: request.params.id, postId: parsedBody.data.postId, keyword: keyword || null, title: parsedBody.data.title, createdById: await actingUserId(request) });
    return reply.status(created ? 201 : 200).send({ page: await oneView(request.params.id, (await owned(request.params.id, page.id))!), created });
  });

  app.get<{ Params: { id: string; pid: string } }>("/clients/:id/landing-pages/:pid", async (request, reply) => {
    const p = await owned(request.params.id, request.params.pid);
    if (!p) return reply.status(404).send({ error: "landing page not found" });
    return { page: await oneView(request.params.id, p) };
  });

  /**
   * Delete a page for good (LD1). Owner and Polly; viewers 403 (the write
   * guard); another brand's page id is 404, never told apart from a missing
   * one. 200 with what happened (deleteLandingPage); a second call is 404.
   */
  app.delete<{ Params: { id: string; pid: string } }>("/clients/:id/landing-pages/:pid", async (request, reply) => {
    const r = await deleteLandingPage(request.params.id, request.params.pid, (o, m) => request.log.warn(o, m));
    if (!r) return reply.status(404).send({ error: "landing page not found" });
    request.log.info({ landingPageId: r.pageId, leadsKept: r.leadsKept, rulesPaused: r.rulesPaused, visitsRemoved: r.visitsRemoved, fileRemoved: r.fileRemoved }, "landing page deleted");
    return r;
  });

  app.patch<{ Params: { id: string; pid: string } }>("/clients/:id/landing-pages/:pid", async (request, reply) => {
    const parsedBody = patchSchema.safeParse(request.body ?? {});
    if (!parsedBody.success) return invalid(reply, parsedBody.error);
    const body = parsedBody.data;
    const p = await owned(request.params.id, request.params.pid);
    if (!p) return reply.status(404).send({ error: "landing page not found" });
    let keyword: string | undefined;
    if (body.keyword !== undefined) {
      keyword = normalizeKeyword(body.keyword);
      if (!keyword) return reply.status(400).send({ error: "That keyword cannot be used. Use one to three words of letters and digits.", reason: "bad_keyword" });
    }
    const updated = await prisma.landingPage.update({
      where: { id: p.id },
      data: {
        ...(body.enabled !== undefined ? { enabled: body.enabled } : {}),
        ...(body.title !== undefined ? { title: body.title } : {}),
        ...(body.destinationUrl !== undefined ? { destinationUrl: body.destinationUrl } : {}),
        ...(keyword !== undefined ? { keyword } : {}),
        ...(body.nextStepLabel !== undefined ? { nextStepLabel: body.nextStepLabel || null } : {}),
        ...(body.nextStepUrl !== undefined ? { nextStepUrl: body.nextStepUrl || null } : {}),
      },
      include: pageSelectCounts,
    });
    return { page: await oneView(request.params.id, updated) };
  });

  /**
   * The per-video file: one per page, replaced by the next upload, emailed to
   * every lead. Same storage as every other upload (STORAGE_DIR, served by the
   * signed /files route).
   */
  app.put<{ Params: { id: string; pid: string } }>("/clients/:id/landing-pages/:pid/file", async (request, reply) => {
    const p = await owned(request.params.id, request.params.pid);
    if (!p) return reply.status(404).send({ error: "landing page not found" });
    const file = await request.file({ limits: { fileSize: LANDING_FILE_MAX_BYTES + 1 } });
    if (!file) return reply.status(400).send({ error: "no file uploaded" });
    const ext = LANDING_FILE_TYPES[file.mimetype];
    if (!ext) {
      file.file.resume();
      return reply.status(415).send({ error: `That file type is not allowed. Use ${LANDING_FILE_HINT}.`, reason: "file_type" });
    }
    const name = (path.basename(file.filename || `file.${ext}`).replace(/[\u0000-\u001f"\\/<>]/g, "").trim() || `file.${ext}`).slice(0, 160);
    const key = `${p.clientId}/landing/${p.id}/file-${Date.now().toString(36)}.${ext}`;
    const full = path.join(env.STORAGE_DIR, key);
    await fs.mkdir(path.dirname(full), { recursive: true });
    let bytes = 0;
    let over = false;
    file.file.on("data", (chunk: Buffer) => {
      bytes += chunk.length;
      if (bytes > LANDING_FILE_MAX_BYTES && !over) {
        over = true;
        file.file.destroy(new Error("over"));
      }
    });
    try {
      await pipeline(file.file, createWriteStream(full));
    } catch (e) {
      if (!over) throw e;
    }
    if (over || file.file.truncated || bytes === 0) {
      await fs.rm(full, { force: true });
      return reply.status(bytes === 0 ? 400 : 413).send({ error: bytes === 0 ? "That file is empty." : `The file can be at most ${Math.round(LANDING_FILE_MAX_BYTES / 1024 / 1024)} MB.`, reason: bytes === 0 ? "empty" : "too_big" });
    }
    const updated = await prisma.landingPage.update({ where: { id: p.id }, data: { fileKey: key, fileName: name, fileSize: bytes, fileType: file.mimetype }, include: pageSelectCounts });
    if (p.fileKey && p.fileKey !== key) await fs.rm(path.join(env.STORAGE_DIR, p.fileKey), { force: true });
    request.log.info({ landingPageId: p.id, bytes }, "landing page file attached");
    return { page: await oneView(request.params.id, updated) };
  });

  app.delete<{ Params: { id: string; pid: string } }>("/clients/:id/landing-pages/:pid/file", async (request, reply) => {
    const p = await owned(request.params.id, request.params.pid);
    if (!p) return reply.status(404).send({ error: "landing page not found" });
    const updated = await prisma.landingPage.update({ where: { id: p.id }, data: { fileKey: null, fileName: null, fileSize: null, fileType: null }, include: pageSelectCounts });
    if (p.fileKey) await fs.rm(path.join(env.STORAGE_DIR, p.fileKey), { force: true });
    return { page: await oneView(request.params.id, updated) };
  });

  /**
   * Leads, newest first, filtered by page (video), keyword, source (L1: the
   * lead's platform or utm_source) and how they heard (L1).
   */
  const leadsQuery = z.object({
    pageId: z.string().max(64).optional(),
    keyword: z.string().max(60).optional(),
    source: z.string().trim().toLowerCase().max(40).optional(),
    heard: z.string().trim().max(60).optional(),
    limit: z.coerce.number().int().min(1).max(5000).optional(),
  });
  async function leadRows(clientId: string, q: z.infer<typeof leadsQuery>) {
    const rows = await prisma.landingLead.findMany({
      where: {
        clientId,
        ...(q.pageId ? { landingPageId: q.pageId } : {}),
        ...(q.keyword ? { keyword: normalizeKeyword(q.keyword) || q.keyword } : {}),
        ...(q.source ? { OR: [{ platform: q.source }, { utmSource: q.source }] } : {}),
        ...(q.heard ? { heardAbout: q.heard } : {}),
      },
      orderBy: { createdAt: "desc" },
      take: q.limit ?? 500,
      include: { page: { select: { title: true, slug: true } }, touches: { orderBy: { createdAt: "desc" }, take: 1, select: { utmSource: true, utmMedium: true, utmCampaign: true, utmContent: true, createdAt: true } } },
    });
    return rows;
  }

  app.get<{ Params: { id: string } }>("/clients/:id/landing-pages/leads", async (request, reply) => {
    const parsedQ = leadsQuery.safeParse(request.query ?? {});
    if (!parsedQ.success) return invalid(reply, parsedQ.error);
    const rows = await leadRows(request.params.id, parsedQ.data);
    const keywords = await prisma.landingLead.findMany({ where: { clientId: request.params.id, keyword: { not: null } }, distinct: ["keyword"], select: { keyword: true }, take: 200 });
    // L1: the choices for the Source and How they heard filters, from the brand's own leads.
    const facets = await prisma.landingLead.findMany({ where: { clientId: request.params.id }, select: { platform: true, utmSource: true, heardAbout: true }, take: 5000 });
    const sources = [...new Set(facets.flatMap((l) => [l.platform, l.utmSource]).filter((x): x is string => !!x).map((x) => x.toLowerCase()))].sort();
    const heard = [...new Set(facets.map((l) => l.heardAbout).filter(Boolean))].sort();
    return {
      leads: rows.map((l) => ({
        id: l.id,
        createdAt: l.createdAt.toISOString(),
        firstName: l.firstName,
        lastName: l.lastName,
        email: l.email,
        heardAbout: l.heardAbout,
        heardAboutOther: l.heardAboutOther,
        landingPageId: l.landingPageId,
        // LD1: a deleted page's leads keep its title and slug.
        videoTitle: l.page?.title ?? l.pageTitle ?? DELETED_PAGE_TITLE,
        slug: l.page?.slug ?? l.pageSlug ?? "",
        pageDeleted: !l.page,
        keyword: l.keyword,
        platform: l.platform,
        utmSource: l.utmSource,
        utmMedium: l.utmMedium,
        utmCampaign: l.utmCampaign,
        utmContent: l.utmContent,
        referrer: l.referrer,
        repeat: l.repeat,
        emailStatus: l.emailStatus,
        emailError: l.emailError,
        emailSentAt: l.emailSentAt?.toISOString() ?? null,
        // L2: one lead per (page, email), every submit a touch; verified by the email link; unsubscribed by its link.
        touchCount: l.touchCount,
        lastTouchAt: l.lastTouchAt.toISOString(),
        state: leadState(l),
        verifiedAt: l.verifiedAt?.toISOString() ?? null,
        openedAt: l.openedAt?.toISOString() ?? null,
        unsubscribedAt: l.unsubscribedAt?.toISOString() ?? null,
        emailDelivery: l.emailDelivery,
        contactedAt: l.contactedAt?.toISOString() ?? null,
      })),
      keywords: keywords.map((k) => k.keyword!).filter(Boolean).sort(),
      sources,
      heard,
    };
  });

  /** L1: the Contacted toggle on a lead (who Tyrone already got back to). Writes: operator and Polly, never a viewer. */
  app.patch<{ Params: { id: string; lid: string } }>("/clients/:id/landing-pages/leads/:lid", async (request, reply) => {
    const parsed = z.object({ contacted: z.boolean() }).strict().safeParse(request.body ?? {});
    if (!parsed.success) return invalid(reply, parsed.error);
    const lead = await prisma.landingLead.findFirst({ where: { id: request.params.lid, clientId: request.params.id }, select: { id: true, contactedAt: true } });
    if (!lead) return reply.status(404).send({ error: "lead not found" });
    const contactedAt = parsed.data.contacted ? (lead.contactedAt ?? new Date()) : null;
    await prisma.landingLead.update({ where: { id: lead.id }, data: { contactedAt } });
    return { id: lead.id, contactedAt: contactedAt?.toISOString() ?? null };
  });

  /** Every submit of one lead, newest first (L2): the attribution of each touch. */
  app.get<{ Params: { id: string; lid: string } }>("/clients/:id/landing-pages/leads/:lid/touches", async (request, reply) => {
    const lead = await prisma.landingLead.findFirst({ where: { id: request.params.lid, clientId: request.params.id }, select: { id: true } });
    if (!lead) return reply.status(404).send({ error: "lead not found" });
    const rows = await prisma.leadTouch.findMany({ where: { leadId: lead.id }, orderBy: { createdAt: "desc" }, take: 100 });
    return {
      touches: rows.map((t) => ({
        id: t.id,
        createdAt: t.createdAt.toISOString(),
        slug: t.slug,
        utmSource: t.utmSource,
        utmMedium: t.utmMedium,
        utmCampaign: t.utmCampaign,
        utmContent: t.utmContent,
        keyword: t.keyword,
        platform: t.platform,
        heardAbout: t.heardAbout,
        heardAboutOther: t.heardAboutOther,
        referrer: t.referrer,
      })),
    };
  });

  app.get<{ Params: { id: string } }>("/clients/:id/landing-pages/leads.csv", async (request, reply) => {
    const parsedQ = leadsQuery.safeParse(request.query ?? {});
    if (!parsedQ.success) return invalid(reply, parsedQ.error);
    const rows = await leadRows(request.params.id, { ...parsedQ.data, limit: parsedQ.data.limit ?? 5000 });
    const csv = leadsCsv(
      rows.map(
        (l): LeadRow => ({
          createdAt: l.createdAt,
          firstName: l.firstName,
          lastName: l.lastName,
          email: l.email,
          heardAbout: l.heardAbout,
          heardAboutOther: l.heardAboutOther,
          videoTitle: l.page?.title ?? l.pageTitle ?? DELETED_PAGE_TITLE,
          slug: l.page?.slug ?? l.pageSlug ?? "",
          keyword: l.keyword,
          platform: l.platform,
          utmSource: l.utmSource,
          utmMedium: l.utmMedium,
          utmCampaign: l.utmCampaign,
          utmContent: l.utmContent,
          referrer: l.referrer,
          emailStatus: l.emailStatus,
          emailError: l.emailError,
          repeat: l.repeat,
          touchCount: l.touchCount,
          lastTouchAt: l.lastTouchAt,
          verifiedAt: l.verifiedAt,
          unsubscribedAt: l.unsubscribedAt,
          lastTouch: l.touches[0] ?? null,
          contactedAt: l.contactedAt,
        }),
      ),
    );
    const day = new Date().toISOString().slice(0, 10);
    return reply.header("Content-Type", "text/csv; charset=utf-8").header("Content-Disposition", `attachment; filename="leads-${day}.csv"`).send(`\uFEFF${csv}`);
  });

  /**
   * The transcript check on the server: the same scanner the upload screen
   * runs, over the text given or the video's stored transcript.
   */
  app.post<{ Params: { id: string } }>("/clients/:id/landing-pages/scan", async (request, reply) => {
    const parsedBody = scanSchema.safeParse(request.body ?? {});
    if (!parsedBody.success) return invalid(reply, parsedBody.error);
    const body = parsedBody.data;
    let transcript = body.transcript;
    if (transcript === undefined && (body.assetId || body.postId)) {
      const asset = body.assetId
        ? await prisma.mediaAsset.findFirst({ where: { id: body.assetId, clientId: request.params.id }, select: { transcript: true } })
        : (await prisma.post.findFirst({ where: { id: body.postId, clientId: request.params.id }, select: { mediaAsset: { select: { transcript: true } } } }))?.mediaAsset;
      if (!asset) return reply.status(404).send({ error: "video not found" });
      transcript = transcriptFromSegments(asset.transcript);
    }
    const scan = scanCta(transcript ?? "");
    return { ...scan, hasTranscript: !!transcript?.trim(), message: scan.best ? null : NO_CTA_MESSAGE };
  });

  // The sender (Settings > Connected Accounts, Torerone's card): address, From name and Reply-To (L2).
  const senderSelect = { senderEmail: true, senderName: true, replyTo: true } as const;
  const senderView = (c: { senderEmail: string | null; senderName: string | null; replyTo: string | null }) => {
    const s = senderOf(c);
    return { senderEmail: s.email, isDefault: !c.senderEmail, senderName: s.name, senderNameIsDefault: !c.senderName, replyTo: c.replyTo ?? "", emailConfigured: !!env.RESEND_API_KEY };
  };
  app.get<{ Params: { id: string } }>("/clients/:id/sender-email", async (request) => {
    return senderView(await prisma.client.findUniqueOrThrow({ where: { id: request.params.id }, select: senderSelect }));
  });
  app.put<{ Params: { id: string } }>("/clients/:id/sender-email", async (request, reply) => {
    const parsed = senderEmailSchema.safeParse(request.body ?? {});
    if (!parsed.success) return reply.status(400).send({ error: "validation", fields: fieldErrors(parsed.error) });
    const v = parsed.data;
    const c = await prisma.client.update({
      where: { id: request.params.id },
      data: {
        ...(v.senderEmail !== undefined ? { senderEmail: v.senderEmail } : {}),
        ...(v.senderName !== undefined ? { senderName: v.senderName?.trim() || null } : {}),
        ...(v.replyTo !== undefined ? { replyTo: v.replyTo || null } : {}),
      },
      select: senderSelect,
    });
    return senderView(c);
  });

  /** SPF, DKIM and DMARC for the sender's domain, pass or fail with the record to add (L2). Cached five minutes; refresh=1 rechecks. */
  app.get<{ Params: { id: string }; Querystring: { refresh?: string } }>("/clients/:id/sender-health", async (request) => {
    const c = await prisma.client.findUniqueOrThrow({ where: { id: request.params.id }, select: senderSelect });
    return senderHealth(senderDomain(senderOf(c).email), { ...healthDeps, refresh: request.query.refresh === "1" });
  });

  /**
   * Send a test email through the real send path (sendEmail, the one the
   * lead emails use), From the saved sender, name and Reply-To (L2). Five an
   * hour per brand. The answer carries Resend's id and whether it accepted.
   */
  const testLimit = rateLimiter("sender-test", 60 * 60_000, TEST_EMAIL_PER_HOUR);
  const testBody = z.object({ to: z.string().trim().toLowerCase().max(254).email("Enter a valid email").optional() }).strict();
  app.post<{ Params: { id: string } }>("/clients/:id/sender-email/test", async (request, reply) => {
    const parsed = testBody.safeParse(request.body ?? {});
    if (!parsed.success) return reply.status(400).send({ error: "validation", fields: fieldErrors(parsed.error) });
    const limit = await testLimit(request.params.id);
    if (!limit.allowed) return reply.status(429).send({ error: "rate_limited", detail: `At most ${TEST_EMAIL_PER_HOUR} test emails an hour. Try again later.` });
    const c = await prisma.client.findUniqueOrThrow({ where: { id: request.params.id }, select: { name: true, ...senderSelect } });
    const s = senderOf(c);
    const to = parsed.data.to ?? TEST_EMAIL_DEFAULT_TO;
    const at = new Date().toUTCString();
    const r = await sendEmail(
      {
        clientId: request.params.id,
        kind: "test",
        to,
        from: { email: s.email, name: s.name },
        replyTo: s.replyTo,
        subject: `Test email from ${s.name}`,
        html: testEmailHtml({ name: s.name, email: s.email, replyTo: s.replyTo, at }),
        text: `This is a test email from Toreroflow.\n\nFrom: ${s.name} <${s.email}>\nReply-To: ${s.replyTo ?? s.email}\nSent: ${at}\n\nLanding page emails go out exactly like this one.`,
      },
      { prisma, apiKey: env.RESEND_API_KEY },
    );
    request.log.info({ clientId: request.params.id, status: r.status, providerId: r.providerId }, "sender test email");
    const row = await prisma.emailSend.findUniqueOrThrow({ where: { id: r.id } });
    return reply.status(r.status === "accepted" ? 201 : 200).send({ send: sendView(row) });
  });

  /** The latest test emails with what Resend said since; refresh=1 asks Resend's status API about the newest. */
  app.get<{ Params: { id: string }; Querystring: { refresh?: string } }>("/clients/:id/sender-email/tests", async (request) => {
    let note: string | null = null;
    const rows = await prisma.emailSend.findMany({ where: { clientId: request.params.id, kind: "test" }, orderBy: { createdAt: "desc" }, take: 5 });
    const newest = rows[0];
    if (request.query.refresh === "1" && newest?.providerId && !FINAL_DELIVERY.has(newest.delivery ?? "")) {
      const r = await resendLastEvent(newest.providerId, env.RESEND_API_KEY);
      if (r.event && r.event !== newest.delivery) {
        rows[0] = await prisma.emailSend.update({ where: { id: newest.id }, data: { delivery: r.event, deliveryAt: new Date() } });
      }
      note = r.error;
    }
    return { sends: rows.map(sendView), note, webhook: !!env.RESEND_WEBHOOK_SECRET };
  });

  /**
   * One click (upload flow, or Polly): the landing page for a calendar video
   * and its calendar-linked keyword rules, in one call. Idempotent: the page
   * is one per video and each rule one per (video, account), so pressing twice
   * returns what the first press made. The rules go through J1's own create
   * path (ensureKeywordRules), not a second one.
   */
  app.post<{ Params: { id: string } }>("/clients/:id/landing-pages/one-click", async (request, reply) => {
    const parsedBody = oneClickSchema.safeParse(request.body ?? {});
    if (!parsedBody.success) return invalid(reply, parsedBody.error);
    const body = parsedBody.data;
    const post = body.postId
      ? await prisma.post.findFirst({ where: { id: body.postId, clientId: request.params.id, deletedAt: null }, select: { id: true, mediaAsset: { select: { transcript: true } } } })
      : await prisma.post.findFirst({ where: { mediaAssetId: body.assetId, clientId: request.params.id, deletedAt: null }, orderBy: { createdAt: "desc" }, select: { id: true, mediaAsset: { select: { transcript: true } } } });
    if (!post) {
      return reply.status(404).send({ error: body.postId ? "That calendar video is not in this brand." : "That video is not on the calendar yet. Schedule it first.", reason: "no_post" });
    }
    const transcript = body.transcript ?? transcriptFromSegments(post.mediaAsset?.transcript);
    const pick = pickKeyword(transcript, body.keyword, body.manualKeyword);
    if (!pick.ok) return reply.status(400).send({ error: pick.error, reason: pick.reason });
    const dmText = body.dmText ?? undefined;
    if (dmText !== undefined && !dmText.includes("{form_link}")) {
      return reply.status(400).send({ error: "The message has to keep {form_link}, so people get the form.", reason: "no_form_link" });
    }
    const createdById = await actingUserId(request);
    const { page, created } = await ensureLandingPage({ clientId: request.params.id, postId: post.id, keyword: pick.keyword, title: body.title, createdById });
    const { rules, problems } = await ensureKeywordRules({ clientId: request.params.id, postId: post.id, keyword: pick.keyword, dmText, createdById });
    const fresh = await oneView(request.params.id, (await owned(request.params.id, page.id))!);
    request.log.info({ landingPageId: page.id, created, rules: rules.length }, "one-click landing page and keyword rules");
    return reply.status(created || rules.some((r) => r.created) ? 201 : 200).send({
      page: fresh,
      created: { page: created, rules: rules.filter((r) => r.created).length },
      keyword: pick.keyword,
      detected: pick.detected,
      rules,
      ruleProblems: problems,
    });
  });
}

const oneClickSchema = z
  .object({
    postId: z.string().min(1).max(64).optional(),
    assetId: z.string().min(1).max(64).optional(),
    keyword: z.string().max(60).optional().nullable(),
    manualKeyword: z.boolean().default(false),
    transcript: z.string().max(200_000).optional(),
    dmText: z.string().trim().min(1).max(1000).optional(),
    title: z.string().trim().max(200).optional(),
  })
  .strict()
  .refine((b) => !!b.postId || !!b.assetId, { message: "Give postId (the calendar video) or assetId (the uploaded video)." });

export interface OneClickRule {
  /** The rule's id (the editor and the entry find it by this). */
  id: string;
  platform: string;
  /** J1's real delivery label: "Instagram DM", "TikTok reply", "YouTube reply", "X DM". */
  label: string;
  handle: string | null;
  status: string;
  /** Why it is not answering yet ("Waiting for publish: ..."), or null. */
  waiting: string | null;
  created: boolean;
}

/**
 * The calendar-linked keyword rules for a video, through J1's entry save
 * (routes/triggers.ts videoEntry): the same create, validate, link and publish
 * path the Workflows entry uses. Switched on: every platform the entry offers
 * for this video (the accounts it is scheduled to, and X, which answers any X
 * post). Platforms already on stay on; a message already saved is kept unless
 * a new one is given, so a second press changes nothing.
 */
async function ensureKeywordRules(input: { clientId: string; postId: string; keyword: string; dmText: string | undefined; createdById: string | null }): Promise<{ rules: OneClickRule[]; problems: string[] }> {
  if (!videoEntry) return { rules: [], problems: ["Keyword rules are not running on this server."] };
  const before = await videoEntry.get(input.clientId, input.postId);
  if (!before) return { rules: [], problems: ["That calendar video is not in this brand."] };
  const platforms = before.platforms.filter((p) => p.available || p.on).map((p) => p.platform);
  if (!platforms.length) return { rules: [], problems: ["The video is not scheduled to Instagram, TikTok or YouTube, and X is not connected, so no keyword rule can run."] };
  const message = input.dmText ?? (before.message.trim() || DEFAULT_FORM_DM);
  const saved = await videoEntry.save(input.clientId, input.postId, { keyword: input.keyword, message, appendFormLink: true, platforms }, input.createdById);
  if (!saved.ok) return { rules: [], problems: saved.problems ?? [saved.error] };
  const had = new Set(before.platforms.map((p) => p.ruleId).filter(Boolean));
  return {
    rules: saved.entry.platforms
      .filter((p) => p.on && p.ruleId)
      .map((p) => ({ id: p.ruleId!, platform: p.platform, label: p.label, handle: p.handle, status: p.status ?? "live", waiting: p.waiting, created: !had.has(p.ruleId) })),
    problems: [],
  };
}
// ---------------------------------------------------------------------------
// Public JSON for torerone.com
// ---------------------------------------------------------------------------

const submitLimit = rateLimiter("landing-submit", 10 * 60_000, 8);

export async function publicLandingRoutes(app: FastifyInstance): Promise<void> {
  const prisma = getPrisma();

  /** One page view per (page, UTC day, utm_source when the page passes it). Views, not unique people. */
  const countVisit = async (landingPageId: string, utm: unknown) => {
    const source = typeof utm === "string" && (UTM_SOURCES as readonly string[]).includes(utm) ? utm : "";
    const day = new Date().toISOString().slice(0, 10);
    await prisma.landingVisit.upsert({ where: { landingPageId_day_source: { landingPageId, day, source } }, create: { landingPageId, day, source, count: 1 }, update: { count: { increment: 1 } } });
  };

  const livePage = (slug: string) =>
    /^[a-z0-9-]{1,80}$/.test(slug) ? prisma.landingPage.findFirst({ where: { slug, enabled: true, client: { deletedAt: null } } }) : Promise.resolve(null);

  app.get<{ Params: { slug: string } }>("/public/landing-pages/:slug", async (request, reply) => {
    reply.header("Cache-Control", "no-store").header("X-Robots-Tag", "noindex");
    const p = await livePage(request.params.slug);
    if (!p) return reply.status(404).send({ error: "not_found" });
    // L1: torerone.com loads this JSON on every page view: that view is the "click" on the Workflows card.
    void countVisit(p.id, (request.query as { utm_source?: unknown } | undefined)?.utm_source).catch(() => undefined);
    const targets = p.calendarPostId
      ? await prisma.postTarget.findMany({ where: { postId: p.calendarPostId }, select: { platform: true, publishedAt: true } })
      : [];
    const published = targets.map((t) => t.publishedAt).filter((d): d is Date => !!d).sort((a, b) => +a - +b)[0];
    return {
      slug: p.slug,
      title: p.title,
      thumbnailUrl: absoluteFileLink(p.thumbKey),
      video: {
        calendarPostId: p.calendarPostId,
        platforms: [...new Set(targets.map((t) => String(t.platform)))],
        ...(published ? { publishedAt: published.toISOString() } : {}),
      },
      keyword: p.keyword,
      form: { fields: [...LEAD_FIELDS], heardAboutOptions: [...HEARD_ABOUT_OPTIONS] },
      hasFile: !!p.fileKey,
      ...(p.fileKey ? { fileName: p.fileName ?? "file" } : {}),
      // L2: the thank-you state's one next step, or null (hidden).
      nextStep: nextStepOf(p),
    };
  });

  app.post<{ Params: { slug: string } }>("/public/landing-pages/:slug/submit", async (request, reply) => {
    reply.header("Cache-Control", "no-store");
    const limit = await submitLimit(clientIp(request));
    if (!limit.allowed) return reply.status(429).send({ error: "rate_limited", detail: "Too many tries. Wait a few minutes and try again." });
    const p = await livePage(request.params.slug);
    if (!p) return reply.status(404).send({ error: "not_found" });
    const raw = (request.body ?? {}) as Record<string, unknown>;
    const parsed = leadSubmitSchema.safeParse(raw);
    // The honeypot: a filled hidden field is a bot. It gets the same answer a
    // person would and nothing is saved or sent.
    const honey = typeof raw.website === "string" && raw.website.trim() !== "";
    if (honey) {
      request.log.info({ landingPageId: p.id }, "landing submit dropped by honeypot");
      return reply.status(201).send({ ok: true, emailStatus: p.fileKey ? "queued" : "skipped_no_file" });
    }
    if (!parsed.success) return reply.status(400).send({ error: "validation", fields: fieldErrors(parsed.error) });
    const v = parsed.data;
    const emailStatus = !p.fileKey ? "skipped_no_file" : env.RESEND_API_KEY ? "queued" : "not_configured";
    const emailError = emailStatus === "not_configured" ? "RESEND_API_KEY is not set on the server" : null;
    // This submit's attribution: the lead keeps its first one; every submit is a touch.
    const touch = {
      keyword: (v.kw && normalizeKeyword(v.kw)) || p.keyword,
      platform: leadPlatform(v.platform, v.utm_source),
      utmSource: v.utm_source || null,
      utmMedium: v.utm_medium || null,
      utmCampaign: v.utm_campaign || null,
      utmContent: v.utm_content || null,
      heardAbout: v.heardAbout,
      heardAboutOther: v.heardAbout === "Other" ? (v.heardAboutOther?.trim() ?? null) : null,
      referrer: v.referrer || (typeof request.headers.referer === "string" ? request.headers.referer.slice(0, 500) : null),
    };
    // L2: one lead per (page, lower-cased email). A repeat submit sends the file
    // again and logs a touch; it never makes a second lead or moves the first touch.
    const again = async (id: string) =>
      prisma.landingLead.update({
        where: { id },
        data: { firstName: v.firstName, lastName: v.lastName, touchCount: { increment: 1 }, lastTouchAt: new Date(), repeat: true, emailStatus, emailError, emailAttempts: 0 },
        select: { id: true },
      });
    const existing = await prisma.landingLead.findFirst({ where: { landingPageId: p.id, email: v.email }, select: { id: true } });
    let lead: { id: string };
    if (existing) lead = await again(existing.id);
    else {
      try {
        lead = await prisma.landingLead.create({
          data: { landingPageId: p.id, clientId: p.clientId, firstName: v.firstName, lastName: v.lastName, email: v.email, calendarPostId: p.calendarPostId, ...touch, emailStatus, emailError },
          select: { id: true },
        });
      } catch (e) {
        // Two submits at once: the unique (page, email) lets one create; the other is a repeat.
        const raced = (e as { code?: string }).code === "P2002" ? await prisma.landingLead.findFirst({ where: { landingPageId: p.id, email: v.email }, select: { id: true } }) : null;
        if (!raced) throw e;
        lead = await again(raced.id);
      }
    }
    await prisma.leadTouch.create({
      data: { leadId: lead.id, landingPageId: p.id, clientId: p.clientId, slug: p.slug, ...touch, uaHash: uaHash(typeof request.headers["user-agent"] === "string" ? request.headers["user-agent"] : null) },
    });
    const repeat = !!existing;
    request.log.info({ landingPageId: p.id, leadId: lead.id, emailStatus, repeat }, "landing lead saved");
    // The instant download on the thank-you state is short-lived; the email carries the lasting link.
    const downloadUrl = p.fileKey ? absoluteFileLink(p.fileKey, INSTANT_DOWNLOAD_TTL_MS) : p.destinationUrl;
    return reply.status(201).send({ ok: true, emailStatus, ...(downloadUrl ? { downloadUrl } : {}), repeat, nextStep: nextStepOf(p) });
  });
}

