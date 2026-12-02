import { access } from "node:fs/promises";
import nodePath from "node:path";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { linkedinCaptionLink, linkedinPostRef, linkedinStatus, linkedinVideoBlock, slugify } from "@toreroflow/core";
import { getPrisma, Prisma, tagLinkedInPost } from "@toreroflow/db";
import { linkedinFileProblems } from "@toreroflow/media";
import { env } from "../env";
import { pageTitleOf, uniqueSlug } from "./landingPages";
import { zernioProfileId, zernioProfileName, ZernioError, type AccountHealth, type ZernioAccount } from "@toreroflow/publishers";
import { isViewer } from "../auth/actingUser";
import { zernio } from "../dm/service";
import { requireAuth } from "../plugins/requireAuth";
import { toreroneOnly } from "../triggers/gate";

/**
 * LinkedIn (J2, Torerone only): the Connected Accounts row, and tying LinkedIn
 * videos Tyrone posts by hand to their calendar videos.
 *
 * Every route sits behind toreroneOnly (403 torerone_only for any other brand,
 * bots included) and only an operator may change anything: viewers and bot
 * tokens read, never write. Nothing here changes Zernio settings; the one
 * Zernio write is the import of a post Tyrone links (sync-external), which is
 * how Zernio reads a personal profile post made outside it.
 */

async function writeGuard(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  if (request.method === "GET" || request.method === "HEAD" || reply.sent) return;
  const role = (request.user as { role?: string } | undefined)?.role;
  if (role === "bot") await reply.status(403).send({ error: "bot tokens can read LinkedIn matches but cannot change them", reason: "bot_read_only" });
  else if (await isViewer(request)) await reply.status(403).send({ error: "viewers can read LinkedIn matches but cannot change them", reason: "viewer_read_only" });
}

const OPEN = "needs_confirm";
type Cand = { postId: string; title: string; score: number };
const cands = (v: unknown): Cand[] => (Array.isArray(v) ? (v as Cand[]).filter((c) => c && typeof c.postId === "string") : []);

export async function linkedinRoutes(app: FastifyInstance): Promise<void> {
  const prisma = getPrisma();
  app.addHook("onRequest", requireAuth);
  app.addHook("onRequest", toreroneOnly);
  app.addHook("onRequest", writeGuard);

  /** Torerone's LinkedIn account (the newest connected one), or null. */
  const accountOf = (clientId: string) =>
    prisma.socialAccount.findFirst({
      where: { clientId, platform: "linkedin", deletedAt: null, status: "connected" },
      orderBy: { connectedAt: "desc" },
      select: { id: true, handle: true, displayName: true, providerAccountId: true, scopes: true },
    });

  /** The read-only Connected Accounts row: connected, account type, Zernio profile, upload and analytics grants. */
  app.get<{ Params: { id: string } }>("/clients/:id/linkedin/status", async (request) => {
    const clientId = request.params.id;
    const client = await prisma.client.findUniqueOrThrow({ where: { id: clientId }, select: { providerProfileId: true } });
    const account = await accountOf(clientId);
    const z = zernio();
    let listed: ZernioAccount | null = null;
    let health: AccountHealth | null = null;
    let reachable = false;
    if (z) {
      try {
        const all = await z.listAccounts();
        reachable = true;
        listed = account?.providerAccountId
          ? (all.find((a) => a._id === account.providerAccountId) ?? null)
          : null;
        if (listed) health = await z.accountHealth(listed._id).catch(() => null);
      } catch (e) {
        request.log.warn({ err: e instanceof Error ? e.message : e }, "linkedin status: zernio unreachable");
      }
    }
    const [tagged, waiting] = account
      ? await Promise.all([
          prisma.linkedInManualPost.count({ where: { socialAccountId: account.id, status: { in: ["matched", "confirmed", "linked"] } } }),
          prisma.linkedInManualPost.count({ where: { socialAccountId: account.id, status: OPEN } }),
        ])
      : [0, 0];
    return linkedinStatus({
      account: account ? { handle: account.handle, displayName: account.displayName, providerAccountId: account.providerAccountId } : null,
      zernio: listed ? { profileId: zernioProfileId(listed), profileName: zernioProfileName(listed), accountType: listed.metadata?.accountType ?? null } : null,
      clientProfileId: client.providerProfileId,
      permissions: health?.permissions ?? null,
      storedScopes: account?.scopes ?? [],
      manual: { tagged, waiting },
      reachable,
    });
  });

  /**
   * What the schedule screen's LinkedIn box needs for a video (L3, items 25
   * and 26), before the calendar video exists: the landing page link to put
   * in the caption (the video's page when an earlier schedule made one, else
   * the slug its page will get), and the preflight on the file. Reads only;
   * the page is made when the video is scheduled with the link in its caption.
   */
  app.get<{ Params: { id: string }; Querystring: { assetId?: string } }>("/clients/:id/linkedin/upload-check", async (request, reply) => {
    const assetId = request.query.assetId;
    if (!assetId) return reply.status(400).send({ error: "assetId is required" });
    const asset = await prisma.mediaAsset.findFirst({
      where: { id: assetId, clientId: request.params.id },
      select: { id: true, kind: true, durationSec: true, storageKey: true, sourceDeletedAt: true, draftCopy: true, originalName: true },
    });
    if (!asset) return reply.status(404).send({ error: "video not found" });
    // The video's page when an earlier schedule of this same video made one.
    const mine =await prisma.post.findMany({ where: { clientId: request.params.id, mediaAssetId: asset.id, deletedAt: null }, select: { id: true } });
    const page = mine.length
      ? await prisma.landingPage.findFirst({ where: { calendarPostId: { in: mine.map((p) => p.id) }, enabled: true }, select: { slug: true }, orderBy: { createdAt: "desc" } })
      : null;
    const slug = page?.slug ?? (await uniqueSlug(slugify(pageTitleOf(asset))));
    const block = linkedinVideoBlock({ kind: asset.kind, durationSec: asset.durationSec });
    // The schedule route's rule: a file not on disk is left to the publish job's own check.
    const file = asset.kind === "video" && asset.storageKey && !asset.sourceDeletedAt ? nodePath.join(env.STORAGE_DIR, asset.storageKey) : null;
    const problems = block ? [block] : file && (await access(file).then(() => true, () => false)) ? await linkedinFileProblems(file) : [];
    return { slug, link: linkedinCaptionLink(env.LANDING_PAGE_BASE_URL, slug), existing: !!page, problems };
  });

  /**
   * The LinkedIn item for one calendar video: its LinkedIn post (published or
   * tagged), and any post made by hand that might be this video and waits for
   * Tyrone to confirm.
   */
  app.get<{ Params: { id: string }; Querystring: { postId?: string } }>("/clients/:id/linkedin/matches", async (request, reply) => {
    const clientId = request.params.id;
    const postId = request.query.postId;
    if (!postId) return reply.status(400).send({ error: "postId is required" });
    const account = await accountOf(clientId);
    if (!account) return { connected: false, linked: null, pending: [] };
    const target = await prisma.postTarget.findFirst({
      where: { postId, socialAccountId: account.id, post: { clientId, deletedAt: null } },
      select: { id: true, status: true, platformPostId: true, remoteUrl: true, publishedAt: true, options: true },
    });
    const manual = target
      ? await prisma.linkedInManualPost.findFirst({ where: { postTargetId: target.id, status: { in: ["matched", "confirmed", "linked"] } }, select: { id: true, status: true } })
      : null;
    const open = await prisma.linkedInManualPost.findMany({ where: { socialAccountId: account.id, status: OPEN }, orderBy: { postedAt: "desc" }, take: 50 });
    const pending = open
      .filter((r) => cands(r.candidates).some((c) => c.postId === postId))
      .map((r) => ({ id: r.id, url: r.url, content: r.content, postedAt: r.postedAt?.toISOString() ?? null, score: cands(r.candidates).find((c) => c.postId === postId)?.score ?? 0, others: cands(r.candidates).length - 1 }));
    return {
      connected: true,
      linked: target && target.platformPostId
        ? { targetId: target.id, url: target.remoteUrl, publishedAt: target.publishedAt?.toISOString() ?? null, byHand: !!manual || (target.options as { linkedinManual?: boolean } | null)?.linkedinManual === true, manualId: manual?.id ?? null }
        : null,
      scheduled: !!target && (target.status === "scheduled" || target.status === "publishing"),
      pending,
    };
  });

  /** Confirm match: this post made by hand is this calendar video. */
  app.post<{ Params: { id: string; matchId: string } }>("/clients/:id/linkedin/matches/:matchId/confirm", async (request, reply) => {
    const { postId } = z.object({ postId: z.string().min(1) }).parse(request.body);
    const row = await prisma.linkedInManualPost.findFirst({ where: { id: request.params.matchId, clientId: request.params.id } });
    if (!row) return reply.status(404).send({ error: "match not found" });
    if (row.status !== OPEN) return reply.status(409).send({ error: "this match was already settled" });
    if (!cands(row.candidates).some((c) => c.postId === postId)) return reply.status(400).send({ error: "that video was not one of the possible matches" });
    const tag = await tagLinkedInPost(prisma, { clientId: row.clientId, socialAccountId: row.socialAccountId, calendarPostId: postId, linkedinPostId: row.linkedinPostId, url: row.url, postedAt: row.postedAt });
    if (!tag.ok) return reply.status(409).send({ error: tag.message, reason: tag.reason });
    await prisma.linkedInManualPost.update({ where: { id: row.id }, data: { status: "confirmed", calendarPostId: postId, postTargetId: tag.targetId } });
    return { ok: true, targetId: tag.targetId };
  });

  /** Not this video: drops this video from the possible matches (rejected once none are left). */
  app.post<{ Params: { id: string; matchId: string } }>("/clients/:id/linkedin/matches/:matchId/reject", async (request, reply) => {
    const { postId } = z.object({ postId: z.string().min(1) }).parse(request.body);
    const row = await prisma.linkedInManualPost.findFirst({ where: { id: request.params.matchId, clientId: request.params.id } });
    if (!row) return reply.status(404).send({ error: "match not found" });
    if (row.status !== OPEN) return reply.status(409).send({ error: "this match was already settled" });
    const left = cands(row.candidates).filter((c) => c.postId !== postId);
    await prisma.linkedInManualPost.update({
      where: { id: row.id },
      data: { candidates: left as unknown as Prisma.InputJsonValue, status: left.length ? OPEN : "rejected" },
    });
    return { ok: true, status: left.length ? OPEN : "rejected" };
  });

  /**
   * A LinkedIn post Tyrone made by hand, by its link, onto this calendar
   * video. Zernio cannot list a personal profile's posts, so this is how a
   * post made outside Toreroflow gets its numbers: Zernio imports it by link
   * (sync-external) and the daily sync reads it from then on.
   */
  app.post<{ Params: { id: string } }>("/clients/:id/linkedin/link", async (request, reply) => {
    const body = z.object({ postId: z.string().min(1), url: z.string().min(1).max(2000) }).parse(request.body);
    const ref = linkedinPostRef(body.url);
    if (!ref) return reply.status(400).send({ error: "That is not a LinkedIn post link. Copy it from the post's menu (Copy link to post)." });
    const account = await accountOf(request.params.id);
    if (!account?.providerAccountId) return reply.status(409).send({ error: "LinkedIn is not connected for this brand." });
    const z0 = zernio();
    if (!z0) return reply.status(503).send({ error: "Zernio is not configured on this server.", reason: "provider_unset" });
    let synced;
    try {
      synced = await z0.syncExternalPost(account.providerAccountId, ref);
    } catch (e) {
      const why = e instanceof ZernioError ? e.message : "Zernio did not answer";
      return reply.status(502).send({ error: `Zernio could not import that post: ${why}` });
    }
    if (!synced) return reply.status(502).send({ error: "Zernio imported nothing for that link." });
    const postedAt = synced.publishedAt ? new Date(synced.publishedAt) : null;
    const known = await prisma.linkedInManualPost.findUnique({ where: { socialAccountId_linkedinPostId: { socialAccountId: account.id, linkedinPostId: synced.platformPostId } } });
    if (known?.calendarPostId && known.calendarPostId !== body.postId && known.status !== "rejected") {
      return reply.status(409).send({ error: "This LinkedIn post is already on another calendar video." });
    }
    const tag = await tagLinkedInPost(prisma, { clientId: request.params.id, socialAccountId: account.id, calendarPostId: body.postId, linkedinPostId: synced.platformPostId, url: synced.url ?? (ref.startsWith("http") ? ref : null), postedAt });
    if (!tag.ok) return reply.status(409).send({ error: tag.message, reason: tag.reason });
    const data = { status: "linked", calendarPostId: body.postId, postTargetId: tag.targetId, url: synced.url ?? null, postedAt, content: synced.content };
    await prisma.linkedInManualPost.upsert({
      where: { socialAccountId_linkedinPostId: { socialAccountId: account.id, linkedinPostId: synced.platformPostId } },
      create: { clientId: request.params.id, socialAccountId: account.id, linkedinPostId: synced.platformPostId, score: 1, ...data },
      update: data,
    });
    return { ok: true, targetId: tag.targetId, url: synced.url };
  });

  /**
   * Undo a post made by hand on the wrong video: its LinkedIn target goes
   * (only one this feature made) and the post is remembered as rejected, so
   * the detector never offers it for that video again.
   */
  app.delete<{ Params: { id: string; manualId: string } }>("/clients/:id/linkedin/manual/:manualId", async (request, reply) => {
    const row = await prisma.linkedInManualPost.findFirst({ where: { id: request.params.manualId, clientId: request.params.id } });
    if (!row) return reply.status(404).send({ error: "not found" });
    if (row.postTargetId) {
      const t = await prisma.postTarget.findUnique({ where: { id: row.postTargetId }, select: { id: true, options: true } });
      if (t && (t.options as { linkedinManual?: boolean } | null)?.linkedinManual === true) {
        await prisma.postMetric.deleteMany({ where: { postTargetId: t.id } });
        await prisma.postTarget.delete({ where: { id: t.id } });
      } else if (t) {
        await prisma.postTarget.update({ where: { id: t.id }, data: { status: "failed", platformPostId: null, remoteUrl: null, error: "The LinkedIn post tied to this video was removed. Schedule it again, or add the right link." } });
      }
    }
    await prisma.linkedInManualPost.update({ where: { id: row.id }, data: { status: "rejected", postTargetId: null, calendarPostId: null, candidates: [] } });
    return { ok: true };
  });
}
