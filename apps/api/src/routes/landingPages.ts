import { createWriteStream, promises as fs } from "node:fs";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import {
  DEFAULT_FORM_DM,
  DEFAULT_SENDER_EMAIL,
  fieldErrors,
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
  transcriptFromSegments,
  type LeadRow,
} from "@toreroflow/core";
import { getPrisma, signedFilePath, videoTitle, type Prisma } from "@toreroflow/db";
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

/** An absolute signed link to a stored file (7 days), or null without a public API address. */
export function absoluteFileLink(key: string | null | undefined): string | null {
  if (!key) return null;
  const rel = signedFilePath(key, env.JWT_SECRET);
  return env.PUBLIC_API_URL ? `${env.PUBLIC_API_URL}${rel}` : rel;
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

async function uniqueSlug(base: string): Promise<string> {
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

export interface LandingPageView {
  id: string;
  slug: string;
  title: string;
  keyword: string | null;
  enabled: boolean;
  calendarPostId: string | null;
  thumbUrl: string | null;
  destinationUrl: string | null;
  /** https://torerone.com/v/<slug>, no tracking (the copy button's link). */
  formLink: string | null;
  file: { name: string; size: number | null; sizeLabel: string; type: string | null; url: string | null } | null;
  leads: number;
  createdAt: string;
  updatedAt: string;
}

export function pageView(p: PageRow & { _count?: { leads: number } }): LandingPageView {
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
    file: p.fileKey ? { name: p.fileName ?? "file", size: p.fileSize, sizeLabel: fileSizeLabel(p.fileSize), type: p.fileType, url: fileLink(p.fileKey) } : null,
    leads: p._count?.leads ?? 0,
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
  const title = (input.title?.trim() || videoTitle(post.mediaAsset).replace(/\.(mp4|mov|m4v|webm|mkv)$/i, "").trim() || "Video").slice(0, 200);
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
  })
  .strict();

const createSchema = z.object({ postId: z.string().min(1).max(64), keyword: z.string().max(60).optional(), title: z.string().trim().max(200).optional() }).strict();

const scanSchema = z.object({ transcript: z.string().max(200_000).optional(), assetId: z.string().max(64).optional(), postId: z.string().max(64).optional() }).strict();

export async function landingPageRoutes(app: FastifyInstance): Promise<void> {
  const prisma = getPrisma();
  app.addHook("onRequest", requireAuth);
  app.addHook("onRequest", toreroneOnly);
  app.addHook("onRequest", landingWriteGuard);

  const owned = (clientId: string, pid: string) => prisma.landingPage.findFirst({ where: { id: pid, clientId }, include: pageSelectCounts });

  app.get<{ Params: { id: string } }>("/clients/:id/landing-pages", async (request) => {
    const rows = await prisma.landingPage.findMany({ where: { clientId: request.params.id }, include: pageSelectCounts, orderBy: { createdAt: "desc" }, take: 500 });
    return { pages: rows.map(pageView), base: env.LANDING_PAGE_BASE_URL, fileHint: LANDING_FILE_HINT, fileMaxBytes: LANDING_FILE_MAX_BYTES };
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
    return reply.status(created ? 201 : 200).send({ page: pageView((await owned(request.params.id, page.id))!), created });
  });

  app.get<{ Params: { id: string; pid: string } }>("/clients/:id/landing-pages/:pid", async (request, reply) => {
    const p = await owned(request.params.id, request.params.pid);
    if (!p) return reply.status(404).send({ error: "landing page not found" });
    return { page: pageView(p) };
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
      },
      include: pageSelectCounts,
    });
    return { page: pageView(updated) };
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
    return { page: pageView(updated) };
  });

  app.delete<{ Params: { id: string; pid: string } }>("/clients/:id/landing-pages/:pid/file", async (request, reply) => {
    const p = await owned(request.params.id, request.params.pid);
    if (!p) return reply.status(404).send({ error: "landing page not found" });
    const updated = await prisma.landingPage.update({ where: { id: p.id }, data: { fileKey: null, fileName: null, fileSize: null, fileType: null }, include: pageSelectCounts });
    if (p.fileKey) await fs.rm(path.join(env.STORAGE_DIR, p.fileKey), { force: true });
    return { page: pageView(updated) };
  });

  /** Leads, newest first, filtered by page (video) and keyword. */
  const leadsQuery = z.object({ pageId: z.string().max(64).optional(), keyword: z.string().max(60).optional(), limit: z.coerce.number().int().min(1).max(5000).optional() });
  async function leadRows(clientId: string, q: z.infer<typeof leadsQuery>) {
    const rows = await prisma.landingLead.findMany({
      where: { clientId, ...(q.pageId ? { landingPageId: q.pageId } : {}), ...(q.keyword ? { keyword: normalizeKeyword(q.keyword) || q.keyword } : {}) },
      orderBy: { createdAt: "desc" },
      take: q.limit ?? 500,
      include: { page: { select: { title: true, slug: true } } },
    });
    return rows;
  }

  app.get<{ Params: { id: string } }>("/clients/:id/landing-pages/leads", async (request, reply) => {
    const parsedQ = leadsQuery.safeParse(request.query ?? {});
    if (!parsedQ.success) return invalid(reply, parsedQ.error);
    const rows = await leadRows(request.params.id, parsedQ.data);
    const keywords = await prisma.landingLead.findMany({ where: { clientId: request.params.id, keyword: { not: null } }, distinct: ["keyword"], select: { keyword: true }, take: 200 });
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
        videoTitle: l.page.title,
        slug: l.page.slug,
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
      })),
      keywords: keywords.map((k) => k.keyword!).filter(Boolean).sort(),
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
          videoTitle: l.page.title,
          slug: l.page.slug,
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

  // The sender address (Settings > Connected Accounts, Torerone's card).
  app.get<{ Params: { id: string } }>("/clients/:id/sender-email", async (request) => {
    const c = await prisma.client.findUniqueOrThrow({ where: { id: request.params.id }, select: { senderEmail: true } });
    return { senderEmail: c.senderEmail ?? DEFAULT_SENDER_EMAIL, isDefault: !c.senderEmail, emailConfigured: !!env.RESEND_API_KEY };
  });
  app.put<{ Params: { id: string } }>("/clients/:id/sender-email", async (request, reply) => {
    const parsed = senderEmailSchema.safeParse(request.body ?? {});
    if (!parsed.success) return reply.status(400).send({ error: "validation", fields: fieldErrors(parsed.error) });
    const c = await prisma.client.update({ where: { id: request.params.id }, data: { senderEmail: parsed.data.senderEmail }, select: { senderEmail: true } });
    return { senderEmail: c.senderEmail ?? DEFAULT_SENDER_EMAIL, isDefault: !c.senderEmail, emailConfigured: !!env.RESEND_API_KEY };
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
    const fresh = (await owned(request.params.id, page.id))!;
    request.log.info({ landingPageId: page.id, created, rules: rules.length }, "one-click landing page and keyword rules");
    return reply.status(created || rules.some((r) => r.created) ? 201 : 200).send({
      page: pageView(fresh),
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

  const livePage = (slug: string) =>
    /^[a-z0-9-]{1,80}$/.test(slug) ? prisma.landingPage.findFirst({ where: { slug, enabled: true, client: { deletedAt: null } } }) : Promise.resolve(null);

  app.get<{ Params: { slug: string } }>("/public/landing-pages/:slug", async (request, reply) => {
    reply.header("Cache-Control", "no-store").header("X-Robots-Tag", "noindex");
    const p = await livePage(request.params.slug);
    if (!p) return reply.status(404).send({ error: "not_found" });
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
    const repeat = !!(await prisma.landingLead.findFirst({ where: { landingPageId: p.id, email: v.email }, select: { id: true } }));
    const emailStatus = !p.fileKey ? "skipped_no_file" : env.RESEND_API_KEY ? "queued" : "not_configured";
    const lead = await prisma.landingLead.create({
      data: {
        landingPageId: p.id,
        clientId: p.clientId,
        firstName: v.firstName,
        lastName: v.lastName,
        email: v.email,
        heardAbout: v.heardAbout,
        heardAboutOther: v.heardAbout === "Other" ? (v.heardAboutOther?.trim() ?? null) : null,
        calendarPostId: p.calendarPostId,
        keyword: (v.kw && normalizeKeyword(v.kw)) || p.keyword,
        platform: leadPlatform(v.platform, v.utm_source),
        utmSource: v.utm_source || null,
        utmMedium: v.utm_medium || null,
        utmCampaign: v.utm_campaign || null,
        utmContent: v.utm_content || null,
        referrer: v.referrer || (typeof request.headers.referer === "string" ? request.headers.referer.slice(0, 500) : null),
        repeat,
        emailStatus,
        emailError: emailStatus === "not_configured" ? "RESEND_API_KEY is not set on the server" : null,
      },
      select: { id: true },
    });
    request.log.info({ landingPageId: p.id, leadId: lead.id, emailStatus, repeat }, "landing lead saved");
    const downloadUrl = p.fileKey ? absoluteFileLink(p.fileKey) : p.destinationUrl;
    return reply.status(201).send({ ok: true, emailStatus, ...(downloadUrl ? { downloadUrl } : {}) });
  });
}

