import type { FastifyInstance } from "fastify";
import { z } from "zod";
import {
  bindStateOf,
  configOf,
  DELIVERY_LABEL,
  ENTRY_PLATFORMS,
  entryConfig,
  entryLabel,
  formLinkUrl,
  trackedLinks,
  videoEntrySchema,
  videoEntryTestSchema,
  X_ANY_POST,
  type VideoEntryPlatform,
  type VideoEntryView,
  DELIVERY_NOTE,
  deliveryOf,
  DM_CONFIG_KEYS,
  fillText,
  isNewTriggerPlatform,
  linkTarget,
  NEW_TRIGGER_PLATFORMS,
  platformLabel,
  simulateTrigger,
  triggerCreateSchema,
  triggerLinkSchema,
  triggerPatchSchema,
  triggerProblems,
  triggerTemplate,
  videoTab,
  NO_LANDING_PAGE,
  type DmAutomationConfig,
  type NewTriggerPlatform,
  type TriggerLinkView,
  type TriggerTestResult,
  type TriggerView,
} from "@toreroflow/core";
import { formLinkFor, getPrisma, landingBase, landingSlugFor, linkedVideoFor, Prisma, resolveBind, videoTitle, type DmAutomation } from "@toreroflow/db";
import { actingUserId } from "../auth/actingUser";
import { dmWriteGuard } from "../dm/guard";
import { zernio } from "../dm/service";
import { fileLink } from "../files/link";
import { requireAuth } from "../plugins/requireAuth";
import { toreroneOnly } from "../triggers/gate";

/**
 * Keyword triggers on TikTok, YouTube and X, and calendar video
 * links for any rule (J1). Torerone only: toreroneOnly answers 403 for every
 * other brand on every route here. Reads for anyone signed in on Torerone;
 * writes are an operator's (dmWriteGuard: viewers and bots 403), the same as
 * the Instagram automations. Instagram and Messenger rules stay on the F4
 * routes (/dm/automations); here they can only be linked to a calendar video.
 */

const SPARK_DAYS = 8;
type Row = DmAutomation;

const linkSelect = { id: true, deletedAt: true, mediaAsset: { select: { id: true, draftCopy: true, originalName: true, coverKey: true, thumbDeletedAt: true } }, clientId: true } as const;

function thumbOf(post: { clientId: string; mediaAsset: { id: string; coverKey: string | null; thumbDeletedAt: Date | null } | null }): string | null {
  const a = post.mediaAsset;
  if (!a || a.thumbDeletedAt) return null;
  return a.coverKey ? fileLink(a.coverKey) : fileLink(`${post.clientId}/${a.id}/thumb.jpg`);
}

function toColumns(c: Partial<DmAutomationConfig>): Prisma.DmAutomationUncheckedUpdateInput {
  const out: Record<string, unknown> = {};
  for (const k of DM_CONFIG_KEYS) if (c[k] !== undefined) out[k] = c[k];
  if (c.steps) out.steps = c.steps as unknown as Prisma.InputJsonValue;
  return out as Prisma.DmAutomationUncheckedUpdateInput;
}

const testSchema = z.object({ text: z.string().max(1000).default(""), postId: z.string().max(80).nullable().optional() }).strict();

/**
 * A calendar video's entry, read and saved: the one create/validate/publish
 * path for calendar-linked keyword rules. The entry PUT below uses it, and so
 * does K1's one-click (routes/landingPages.ts), which runs it for Polly too
 * after its own Torerone and viewer checks. Set when this plugin registers.
 */
export interface VideoEntryApi {
  get(clientId: string, postId: string): Promise<VideoEntryView | null>;
  save(
    clientId: string,
    postId: string,
    body: z.infer<typeof videoEntrySchema>,
    createdById: string | null,
  ): Promise<{ ok: true; entry: VideoEntryView } | { ok: false; status: 400 | 404; error: string; problems?: string[] }>;
}
export let videoEntry: VideoEntryApi | null = null;

export async function triggerRoutes(app: FastifyInstance): Promise<void> {
  const prisma = getPrisma();
  app.addHook("onRequest", requireAuth);
  app.addHook("onRequest", toreroneOnly);
  app.addHook("onRequest", dmWriteGuard);

  const clientOf = (id: string) => prisma.client.findUniqueOrThrow({ where: { id }, select: { id: true, name: true, providerProfileId: true } });
  const socialsOf = (clientId: string) =>
    prisma.socialAccount.findMany({
      where: { clientId, deletedAt: null, platform: { in: ["instagram", ...NEW_TRIGGER_PLATFORMS] } },
      select: { id: true, platform: true, handle: true, status: true, providerAccountId: true, dmAccount: { select: { automationsPausedAt: true, transport: true, status: true } } },
      orderBy: { createdAt: "asc" },
    });
  type Social = Awaited<ReturnType<typeof socialsOf>>[number];

  /** A rule of this brand. `any`: Instagram and Messenger rules too (linking); else the new platforms only. */
  const owned = (clientId: string, id: string, any = false) =>
    prisma.dmAutomation.findFirst({ where: { id, clientId, ...(any ? {} : { platform: { in: [...NEW_TRIGGER_PLATFORMS] } }) } });

  async function linkView(r: Row): Promise<TriggerLinkView | null> {
    if (!r.linkedPostId || (!r.bindStatus && r.platform !== "x")) return null;
    const post = await prisma.post.findUnique({ where: { id: r.linkedPostId }, select: { ...linkSelect, targets: { where: { socialAccountId: r.socialAccountId }, select: { scheduledAt: true, publishedAt: true } } } });
    if (!post) return null;
    const t = post.targets[0];
    return {
      postId: post.id,
      title: videoTitle(post.mediaAsset),
      thumbUrl: thumbOf(post),
      at: (t?.publishedAt ?? t?.scheduledAt)?.toISOString() ?? null,
      bindStatus: r.bindStatus === "bound" ? "bound" : r.bindStatus === "waiting" ? "waiting" : "any",
      boundPostId: r.boundPostId,
      boundUrl: r.boundUrl,
      bindError: r.bindError,
    };
  }

  /** The form link for a linked rule, or why there is none. */
  async function formLinkState(r: Row): Promise<{ formLink: string | null; formLinkBare: string | null; formLinkNote: string | null }> {
    if (!r.linkedPostId) return { formLink: null, formLinkBare: null, formLinkNote: "Link a calendar video to get its form link." };
    const cfg = configOf(r as unknown as Record<string, unknown>);
    const formLink = await formLinkFor(prisma, r, cfg.keywords[0] ?? null);
    return { formLink, formLinkBare: formLink ? formLink.split("?")[0]! : null, formLinkNote: formLink ? null : NO_LANDING_PAGE };
  }

  function waiting(r: Row, s: Social | undefined, client: { providerProfileId: string | null }): string | null {
    if (r.status !== "live") return null;
    if (!s) return "The account is gone";
    if (!zernio() || !client.providerProfileId || !s.providerAccountId) return "Zernio is not connected for this account";
    if (s.dmAccount?.automationsPausedAt) return "Automations are paused for this account";
    if (r.bindStatus === "waiting") return r.bindError ?? "Waiting for publish";
    return null;
  }

  async function view(r: Row, s: Social | undefined, client: { providerProfileId: string | null }): Promise<TriggerView> {
    const config = configOf(r as unknown as Record<string, unknown>);
    const live = r.published ? configOf(r.published as Record<string, unknown>) : null;
    return {
      id: r.id,
      source: "native",
      name: r.name,
      status: r.status === "live" || r.status === "paused" ? r.status : "draft",
      folder: r.folder,
      socialAccountId: r.socialAccountId,
      accountHandle: s?.handle ?? "",
      platform: r.platform as TriggerView["platform"],
      delivery: deliveryOf(r.platform),
      link: await linkView(r),
      config,
      hasUnpublished: !!live && JSON.stringify(live) !== JSON.stringify(config),
      publishedAt: r.publishedAt?.toISOString() ?? null,
      updatedAt: r.updatedAt.toISOString(),
      lastRunAt: r.lastRunAt?.toISOString() ?? null,
      deletedAt: r.deletedAt?.toISOString() ?? null,
      stats: { runs: r.runCount, sent: r.sentCount, failed: r.failedCount, clicks: r.clickCount, ctr: null },
      spark: new Array(SPARK_DAYS).fill(0),
      waiting: waiting(r, s, client),
      testCode: null,
      testCodeExpiresAt: null,
      lastTestAt: r.lastTestAt?.toISOString() ?? null,
    };
  }

  async function single(r: Row) {
    const client = await clientOf(r.clientId);
    const socials = await socialsOf(r.clientId);
    const automation = await view(r, socials.find((s) => s.id === r.socialAccountId), client);
    const fl = await formLinkState(r);
    return { automation, ...fl, problems: triggerProblems(automation.config, { platform: r.platform, linked: !!r.linkedPostId, formLink: fl.formLink }) };
  }

  /** The list: the brand's new-platform rules, its accounts per platform, and the calendar link of every rule (Instagram too). */
  app.get<{ Params: { id: string }; Querystring: { trash?: string } }>("/clients/:id/triggers", async (request) => {
    const client = await clientOf(request.params.id);
    const socials = await socialsOf(client.id);
    const trash = request.query.trash === "1";
    const rows = await prisma.dmAutomation.findMany({
      where: { clientId: client.id, platform: { in: [...NEW_TRIGGER_PLATFORMS] }, deletedAt: trash ? { not: null } : null },
      orderBy: { createdAt: "asc" },
    });
    const linked = await prisma.dmAutomation.findMany({ where: { clientId: client.id, linkedPostId: { not: null }, deletedAt: null } });
    const links: Record<string, TriggerLinkView> = {};
    for (const r of linked) {
      const l = await linkView(r);
      if (l) links[r.id] = l;
    }
    return {
      rules: await Promise.all(rows.map((r) => view(r, socials.find((s) => s.id === r.socialAccountId), client))),
      links,
      accounts: socials
        .filter((s) => isNewTriggerPlatform(s.platform))
        .map((s) => ({
          accountId: s.id,
          platform: s.platform,
          handle: s.handle,
          connected: s.status === "connected" && !!s.providerAccountId,
          delivery: deliveryOf(s.platform),
          deliveryLabel: DELIVERY_LABEL(s.platform),
          note: DELIVERY_NOTE[s.platform as NewTriggerPlatform],
        })),
      missing: NEW_TRIGGER_PLATFORMS.filter((p) => !socials.some((s) => s.platform === p)),
      zernioConfigured: !!zernio() && !!client.providerProfileId,
    };
  });

  /**
   * The calendar video picker: the brand's calendar posts (not drafts), each
   * with its platforms, in the calendar's own card shape, sorted into
   * Upcoming, Scheduled and Previous. 90 days back, 180 ahead.
   */
  app.get<{ Params: { id: string }; Querystring: { accountId?: string } }>("/clients/:id/triggers/videos", async (request) => {
    const now = new Date();
    const from = new Date(now.getTime() - 90 * 86_400_000);
    const to = new Date(now.getTime() + 180 * 86_400_000);
    const posts = await prisma.post.findMany({
      where: { clientId: request.params.id, deletedAt: null, status: { not: "draft" }, targets: { some: { scheduledAt: { gte: from, lte: to } } } },
      select: { ...linkSelect, targets: { include: { socialAccount: { select: { handle: true } } } } },
      orderBy: { createdAt: "desc" },
      take: 200,
    });
    const videos = [];
    for (const p of posts) {
      const title = videoTitle(p.mediaAsset);
      const thumbUrl = thumbOf(p);
      const tab = videoTab(p.targets, now);
      const slug = await landingSlugFor(prisma, p.id);
      videos.push({
        postId: p.id,
        title,
        thumbUrl,
        tab,
        landingSlug: slug,
        /** Each platform in the calendar's PostTargetInfo shape, so the screen draws the calendar's own card. */
        targets: p.targets.map((t) => ({
          id: t.id,
          postId: p.id,
          platform: t.platform,
          socialAccountId: t.socialAccountId,
          accountHandle: t.socialAccount.handle,
          status: t.status,
          scheduledAt: t.scheduledAt?.toISOString() ?? null,
          publishedAt: t.publishedAt?.toISOString() ?? null,
          error: t.error,
          remotePostId: t.remotePostId,
          remoteUrl: t.remoteUrl,
          youtube: null,
          caption: null,
          hashtags: [],
          youtubeTitle: null,
          mediaAssetId: p.mediaAsset?.id ?? null,
          queueDismissed: false,
          assetName: title,
          thumbUrl,
          assetKind: "video",
          slideCount: 0,
          /** Whether a rule on this account could link here. */
          linkable: !request.query.accountId || t.socialAccountId === request.query.accountId,
        })),
      });
    }
    return { videos };
  });

  app.post<{ Params: { id: string } }>("/clients/:id/triggers", async (request, reply) => {
    const body = triggerCreateSchema.parse(request.body ?? {});
    const socials = await socialsOf(request.params.id);
    const social = socials.find((s) => s.id === body.socialAccountId);
    if (!social) return reply.status(404).send({ error: "account not found" });
    if (!isNewTriggerPlatform(social.platform)) {
      return reply.status(400).send({ error: "Instagram and Messenger automations are made in Automations, not here.", reason: "use_automations" });
    }
    const config = triggerTemplate(social.platform, body.template);
    const row = await prisma.dmAutomation.create({
      data: {
        clientId: request.params.id,
        socialAccountId: social.id,
        name: body.name ?? `${platformLabel(social.platform)} comment keyword`,
        folder: body.folder ?? null,
        createdById: await actingUserId(request),
        platform: social.platform,
        delivery: deliveryOf(social.platform),
        ...(toColumns(config) as object),
        trigger: config.trigger,
      },
    });
    if (body.linkedPostId) {
      const err = await link(row, body.linkedPostId);
      if (err) {
        await prisma.dmAutomation.delete({ where: { id: row.id } });
        return reply.status(400).send({ error: err, reason: "wrong_platform" });
      }
    }
    return reply.status(201).send(await single((await owned(request.params.id, row.id))!));
  });

  /** Link a rule to a calendar video (or unlink with null). Null means the reason it cannot. */
  async function link(r: Row, postId: string | null): Promise<string | null> {
    if (postId) {
      const post = await prisma.post.findFirst({ where: { id: postId, clientId: r.clientId, deletedAt: null }, select: { targets: true } });
      if (!post) return "That calendar video is not in this brand.";
      const social = await prisma.socialAccount.findUnique({ where: { id: r.socialAccountId }, select: { handle: true } });
      const lt = linkTarget({ socialAccountId: r.socialAccountId, platform: r.platform, handle: social?.handle }, post.targets);
      // X is not on the calendar: the rule keeps the video for its title and form link (X_ANY_POST).
      if (!lt.ok && r.platform !== "x") return lt.reason;
      // Publishing problems are checked again; the Instagram rule takes the link through its columns, not its config.
      await prisma.dmAutomation.update({ where: { id: r.id }, data: { linkedPostId: postId, bindStatus: "waiting", boundPostId: null, boundUrl: null, bindError: null, ...(r.platform === "instagram" ? { scope: "all", postIds: [] } : {}) } });
    } else {
      await prisma.dmAutomation.update({ where: { id: r.id }, data: { linkedPostId: null } });
    }
    await resolveBind(prisma, zernio(), r.id);
    return null;
  }

  app.get<{ Params: { id: string; aid: string } }>("/clients/:id/triggers/:aid/link", async (request, reply) => {
    const r = await owned(request.params.id, request.params.aid, true);
    if (!r) return reply.status(404).send({ error: "automation not found" });
    return { link: await linkView(r), ...(await formLinkState(r)) };
  });

  app.put<{ Params: { id: string; aid: string } }>("/clients/:id/triggers/:aid/link", async (request, reply) => {
    const body = triggerLinkSchema.parse(request.body ?? {});
    const r = await owned(request.params.id, request.params.aid, true);
    if (!r || r.deletedAt) return reply.status(404).send({ error: "automation not found" });
    if (r.platform === "facebook") return reply.status(400).send({ error: "Messenger automations run at Zernio and cannot be linked to a calendar video.", reason: "messenger" });
    const err = await link(r, body.postId);
    if (err) return reply.status(400).send({ error: err, reason: "wrong_platform" });
    const fresh = (await prisma.dmAutomation.findUnique({ where: { id: r.id } }))!;
    return { link: await linkView(fresh), ...(await formLinkState(fresh)), ...(isNewTriggerPlatform(r.platform) ? await single(fresh) : {}) };
  });

  app.get<{ Params: { id: string; aid: string } }>("/clients/:id/triggers/:aid", async (request, reply) => {
    const r = await owned(request.params.id, request.params.aid);
    if (!r) return reply.status(404).send({ error: "automation not found" });
    return single(r);
  });

  app.patch<{ Params: { id: string; aid: string } }>("/clients/:id/triggers/:aid", async (request, reply) => {
    const body = triggerPatchSchema.parse(request.body ?? {});
    const r = await owned(request.params.id, request.params.aid);
    if (!r || r.deletedAt) return reply.status(404).send({ error: "automation not found" });
    if (body.trigger && body.trigger !== "comment") return reply.status(400).send({ error: `Only comment keywords work on ${platformLabel(r.platform)}.`, reason: "comment_only" });
    const { name, folder, ...config } = body;
    const updated = await prisma.dmAutomation.update({
      where: { id: r.id },
      data: { ...(name !== undefined ? { name } : {}), ...(folder !== undefined ? { folder: folder || null } : {}), ...toColumns(config) },
    });
    return single(updated);
  });

  /**
   * Publish: the working copy becomes what people get. The worker reads the
   * comments from then on (apps/worker/src/commentTriggers.ts), on the bound
   * video only once one is linked, nothing while it waits for the video.
   */
  app.post<{ Params: { id: string; aid: string } }>("/clients/:id/triggers/:aid/publish", async (request, reply) => {
    const r = await owned(request.params.id, request.params.aid);
    if (!r || r.deletedAt) return reply.status(404).send({ error: "automation not found" });
    const client = await clientOf(r.clientId);
    const social = (await socialsOf(r.clientId)).find((s) => s.id === r.socialAccountId);
    if (!social) return reply.status(404).send({ error: "account not found" });
    const cfg = configOf(r as unknown as Record<string, unknown>);
    const { formLink } = await formLinkState(r);
    const problems = triggerProblems(cfg, { platform: r.platform, linked: !!r.linkedPostId, formLink });
    if (problems.length) return reply.status(400).send({ error: problems.join(" "), problems, reason: "incomplete" });
    if (!zernio() || !client.providerProfileId || !social.providerAccountId) {
      return reply.status(409).send({ error: `Connect ${platformLabel(r.platform)} through Zernio first.`, reason: "zernio_unavailable" });
    }
    await prisma.dmAutomation.update({ where: { id: r.id }, data: { status: "live", published: cfg as unknown as Prisma.InputJsonValue, publishedAt: new Date() } });
    return single((await owned(r.clientId, r.id))!);
  });

  app.post<{ Params: { id: string; aid: string } }>("/clients/:id/triggers/:aid/status", async (request, reply) => {
    const body = z.object({ status: z.enum(["live", "paused"]) }).strict().parse(request.body ?? {});
    const r = await owned(request.params.id, request.params.aid);
    if (!r || r.deletedAt) return reply.status(404).send({ error: "automation not found" });
    if (body.status === "live" && !r.published) return reply.status(409).send({ error: "Publish it first.", reason: "not_published" });
    await prisma.dmAutomation.update({ where: { id: r.id }, data: { status: body.status } });
    return single((await owned(r.clientId, r.id))!);
  });

  app.post<{ Params: { id: string; aid: string } }>("/clients/:id/triggers/:aid/duplicate", async (request, reply) => {
    const r = await owned(request.params.id, request.params.aid);
    if (!r || r.deletedAt) return reply.status(404).send({ error: "automation not found" });
    const cfg = configOf(r as unknown as Record<string, unknown>);
    const copy = await prisma.dmAutomation.create({
      data: {
        clientId: r.clientId,
        socialAccountId: r.socialAccountId,
        name: `${r.name} (copy)`.slice(0, 120),
        folder: r.folder,
        createdById: await actingUserId(request),
        platform: r.platform,
        delivery: r.delivery,
        ...(toColumns(cfg) as object),
        trigger: cfg.trigger,
      },
    });
    if (r.linkedPostId) await link(copy, r.linkedPostId);
    return reply.status(201).send(await single((await owned(r.clientId, copy.id))!));
  });

  app.delete<{ Params: { id: string; aid: string } }>("/clients/:id/triggers/:aid", async (request, reply) => {
    const r = await owned(request.params.id, request.params.aid);
    if (!r) return reply.status(404).send({ error: "automation not found" });
    await prisma.dmAutomation.update({ where: { id: r.id }, data: { deletedAt: new Date(), ...(r.status === "live" ? { status: "paused" } : {}) } });
    return { ok: true };
  });

  app.post<{ Params: { id: string; aid: string } }>("/clients/:id/triggers/:aid/restore", async (request, reply) => {
    const r = await owned(request.params.id, request.params.aid);
    if (!r) return reply.status(404).send({ error: "automation not found" });
    const updated = await prisma.dmAutomation.update({ where: { id: r.id }, data: { deletedAt: null } });
    return single(updated);
  });

  // -------------------------------------------------------------------------
  // The per-video entry (Create > Workflows, approved v2 mockup): one keyword
  // and one message for a calendar video, switched on per platform. Each
  // platform stays its own rule (one platform, one account), linked to the video.
  // -------------------------------------------------------------------------

  async function entryOf(clientId: string, postId: string): Promise<VideoEntryView | null> {
    const post = await prisma.post.findFirst({ where: { id: postId, clientId, deletedAt: null }, select: { ...linkSelect, targets: true } });
    if (!post) return null;
    const client = await clientOf(clientId);
    const socials = await socialsOf(clientId);
    const rules = await prisma.dmAutomation.findMany({ where: { clientId, linkedPostId: postId, deletedAt: null }, orderBy: { createdAt: "asc" } });
    const xAccount = socials.find((s) => s.platform === "x");
    const platforms: VideoEntryPlatform[] = [];
    for (const p of ENTRY_PLATFORMS) {
      const target = post.targets.find((t) => t.platform === p);
      const social = p === "x" ? xAccount : socials.find((s) => s.id === target?.socialAccountId);
      const rule = social ? rules.find((r) => r.platform === p && r.socialAccountId === social.id) : undefined;
      const available = p === "x" ? !!xAccount : !!target && !!social;
      const reason =
        p === "x" ? (xAccount ? X_ANY_POST : "Connect X first.")
        : !target ? `This video is not scheduled to ${platformLabel(p)}.`
        : !social ? `The ${platformLabel(p)} account is gone.`
        : null;
      let wait: string | null = null;
      if (rule && rule.status === "live" && social) {
        if (p === "instagram") {
          wait = social.dmAccount?.transport !== "native" ? "Waits for Instagram to connect through Torerone's Meta app" : social.dmAccount.status !== "active" ? "Reconnect Instagram to keep it running" : rule.bindStatus === "waiting" ? (rule.bindError ?? "Waiting for publish") : null;
        } else wait = waiting(rule, social, client);
      }
      platforms.push({
        platform: p,
        label: entryLabel(p),
        delivery: deliveryOf(p),
        note: DELIVERY_NOTE[p],
        accountId: social?.id ?? null,
        handle: social?.handle ?? null,
        available,
        reason,
        on: rule?.status === "live",
        ruleId: rule?.id ?? null,
        status: rule ? (rule.status === "live" || rule.status === "paused" ? rule.status : "draft") : null,
        waiting: wait,
        runs: rule?.runCount ?? 0,
        sent: rule?.sentCount ?? 0,
      });
    }
    const first = rules[0];
    const cfg = first ? configOf(first as unknown as Record<string, unknown>) : null;
    const keyword = cfg?.keywords[0] ?? "";
    const slug = await landingSlugFor(prisma, postId);
    const formLinkBare = formLinkUrl(landingBase(), slug);
    return {
      postId,
      title: videoTitle(post.mediaAsset),
      thumbUrl: thumbOf(post),
      keyword,
      message: cfg?.steps[0]?.text ?? "",
      appendFormLink: cfg?.appendFormLink ?? true,
      formLink: formLinkUrl(landingBase(), slug, { keyword: keyword || null, platform: null, medium: "dm" }),
      formLinkBare,
      formLinkNote: formLinkBare ? null : NO_LANDING_PAGE,
      trackedLinks: trackedLinks(landingBase(), slug, keyword || null),
      platforms,
    };
  }

  app.get<{ Params: { id: string; postId: string } }>("/clients/:id/triggers/video/:postId", async (request, reply) => {
    const e = await entryOf(request.params.id, request.params.postId);
    return e ?? reply.status(404).send({ error: "calendar video not found" });
  });

  /** Save the entry: each platform switched on gets its rule (created, linked, published); each switched off is turned off. */
  videoEntry = {
    get: entryOf,
    async save(clientId, postId, body, createdById) {
      const before = await entryOf(clientId, postId);
      if (!before) return { ok: false, status: 404, error: "calendar video not found" };
      const slug = await landingSlugFor(prisma, before.postId);
      const problems: string[] = [];
      for (const p of body.platforms) {
        const row = before.platforms.find((x) => x.platform === p)!;
        if (!row.available) problems.push(`${row.label}: ${row.reason}`);
        const formLink = formLinkUrl(landingBase(), slug, { keyword: body.keyword, platform: p, medium: deliveryOf(p) === "reply" ? "comment" : "dm" });
        for (const why of triggerProblems(entryConfig(p, body), { platform: p, linked: true, formLink })) problems.push(`${row.label}: ${why}`);
      }
      if (problems.length) return { ok: false, status: 400, error: problems.join(" "), problems };
      await saveRules(clientId, before, body, createdById);
      return { ok: true, entry: (await entryOf(clientId, postId))! };
    },
  };
  app.put<{ Params: { id: string; postId: string } }>("/clients/:id/triggers/video/:postId", async (request, reply) => {
    const body = videoEntrySchema.parse(request.body ?? {});
    const r = await videoEntry!.save(request.params.id, request.params.postId, body, await actingUserId(request));
    if (!r.ok) return reply.status(r.status).send(r.status === 404 ? { error: r.error } : { error: r.error, problems: r.problems, reason: "incomplete" });
    return r.entry;
  });

  async function saveRules(clientId: string, before: VideoEntryView, body: z.infer<typeof videoEntrySchema>, createdById: string | null): Promise<void> {
    for (const row of before.platforms) {
      const on = body.platforms.includes(row.platform);
      if (!on) {
        if (row.ruleId && row.status === "live") await prisma.dmAutomation.update({ where: { id: row.ruleId }, data: { status: "paused" } });
        if (row.ruleId) await prisma.dmAutomation.update({ where: { id: row.ruleId }, data: toColumns(entryConfig(row.platform, body)) });
        continue;
      }
      const cfg = entryConfig(row.platform, body);
      let id = row.ruleId;
      if (!id) {
        const created = await prisma.dmAutomation.create({
          data: {
            clientId,
            socialAccountId: row.accountId!,
            name: `${before.title} (${row.label})`.slice(0, 120),
            createdById,
            platform: row.platform,
            delivery: deliveryOf(row.platform),
            ...(toColumns(cfg) as object),
            trigger: cfg.trigger,
          },
        });
        id = created.id;
        await link(created, before.postId);
      } else {
        await prisma.dmAutomation.update({ where: { id }, data: toColumns(cfg) });
      }
      await prisma.dmAutomation.update({ where: { id }, data: { status: "live", published: cfg as unknown as Prisma.InputJsonValue, publishedAt: new Date() } });
    }
  }

  /** Test the entry as typed (saved or not): what each platform would send for a sample comment. Nothing is sent. */
  app.post<{ Params: { id: string; postId: string } }>("/clients/:id/triggers/video/:postId/test", async (request, reply) => {
    const body = videoEntryTestSchema.parse(request.body ?? {});
    const e = await entryOf(request.params.id, request.params.postId);
    if (!e) return reply.status(404).send({ error: "calendar video not found" });
    const post = await prisma.post.findFirst({ where: { id: e.postId, clientId: request.params.id, deletedAt: null }, select: { targets: true } });
    const slug = await landingSlugFor(prisma, e.postId);
    const entry = { keyword: body.keyword ?? e.keyword, message: body.message ?? e.message, appendFormLink: body.appendFormLink ?? e.appendFormLink };
    const results = [];
    for (const p of body.platforms ?? e.platforms.filter((x) => x.on).map((x) => x.platform)) {
      const row = e.platforms.find((x) => x.platform === p)!;
      const target = post?.targets.find((t) => t.platform === p);
      const bind = p === "x" || !target ? null : bindStateOf({ status: target.status, platform: p, remoteUrl: target.remoteUrl }, target.platformPostId);
      const formLink = formLinkUrl(landingBase(), slug, { keyword: entry.keyword, platform: p, medium: deliveryOf(p) === "reply" ? "comment" : "dm" });
      const cfg = entryConfig(p, entry);
      const sim = simulateTrigger(
        cfg,
        { platform: p, link: bind ? { bindStatus: bind.bindStatus, boundPostId: bind.boundPostId } : null, video: { title: e.title, link: bind?.boundUrl ?? "" }, formLink },
        { text: body.text, ...(bind ? { postId: bind.boundPostId } : {}) },
        fillText,
      );
      results.push({ platform: p, label: row.label, available: row.available, ...sim, problems: triggerProblems(cfg, { platform: p, linked: true, formLink }) });
    }
    return { results };
  });

  /** Test: the matcher on a sample comment and the exact text that would go out. Nothing is sent or saved. */
  app.post<{ Params: { id: string; aid: string } }>("/clients/:id/triggers/:aid/test", async (request, reply) => {
    const body = testSchema.parse(request.body ?? {});
    const r = await owned(request.params.id, request.params.aid);
    if (!r) return reply.status(404).send({ error: "automation not found" });
    const cfg = configOf(r as unknown as Record<string, unknown>);
    const { formLink } = await formLinkState(r);
    const video = await linkedVideoFor(prisma, r);
    const result: TriggerTestResult = {
      ...simulateTrigger(
        cfg,
        { platform: r.platform, link: r.bindStatus ? { bindStatus: r.bindStatus, boundPostId: r.boundPostId } : null, video, formLink },
        { text: body.text, ...(body.postId !== undefined ? { postId: body.postId } : r.bindStatus === "bound" ? { postId: r.boundPostId } : {}) },
        fillText,
      ),
      problems: triggerProblems(cfg, { platform: r.platform, linked: !!r.linkedPostId, formLink }),
    };
    return result;
  });
}
