import Anthropic from "@anthropic-ai/sdk";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import {
  computeDmMetrics,
  DM_AI_HISTORY,
  DM_AI_WAITING_MS,
  DM_METRIC_RANGES,
  DM_STAGES,
  dmAiBrandOf,
  dmAiBrandPatchSchema,
  dmAiBrandViewOf,
  dmAiChannelOf,
  dmAiSettingsOf,
  dmAiSettingsPatchSchema,
  dmAiTurn,
  dmMetricsWindow,
  dmPlatformOf,
  driveRunState,
  fetchDmKnowledge,
  readDriveSource,
  type DmAiAccountView,
  type DmAiDraftView,
  type DmAiOverview,
  type DmAiQueueRow,
  type DmMetricRange,
  type DmStage,
} from "@toreroflow/core";
import { decryptSecret, dmAiWriter, encryptSecret, enqueue, getPrisma, Prisma, type DmAiDraft } from "@toreroflow/db";
import { actingUserId } from "../auth/actingUser";
import { dmWriteGuard } from "../dm/guard";
import { dmSocialAccounts, INBOX_PLATFORMS, ownedClient, threadInclude, threadView, transportOf, zernio, type DmSocial } from "../dm/service";
import { env } from "../env";
import { requireAuth } from "../plugins/requireAuth";

/**
 * AI replies and Metrics (F5).
 *
 * /clients/:id/dm/ai: the AI replies page (settings per account, the Needs
 * you queue, the period's numbers, the never-reply list), the per-account
 * settings, the agency kill switch, Try a test message, a draft on request and
 * the per-chat switch. /clients/:id/dm/metrics: the Metrics page, computed
 * from the Dm* rows (core computeDmMetrics). /clients/:id/dm/summary: the
 * Workflows rail's counts. Reads for anyone signed in; every write is an
 * operator's (dmWriteGuard: viewers and every bot get 403). AI replies are OFF
 * for an account until one of these PUTs turns them on.
 */

/** The agency kill switch for AI sending (the worker reads the same row). */
const KILL_KEY = "dm_ai_kill";
const DAY = 24 * 3600_000;

const toggleSchema = z.object({ off: z.boolean().optional(), resume: z.literal(true).optional() }).strict();
const killSchema = z.object({ stopped: z.boolean() }).strict();
/** lines: the chat before the test message, oldest first, for a question about the same chat. */
const testSchema = z
  .object({
    accountId: z.string().min(1).max(40),
    text: z.string().trim().min(1).max(1000),
    lines: z.array(z.object({ direction: z.enum(["in", "out"]), text: z.string().trim().min(1).max(1000) }).strict()).max(DM_AI_HISTORY).optional(),
  })
  .strict();

export function draftView(d: DmAiDraft): DmAiDraftView {
  return {
    id: d.id,
    status: d.status,
    origin: d.origin,
    bubbles: d.bubbles,
    note: d.note,
    reason: d.reason,
    sendAt: d.sendAt?.toISOString() ?? null,
    createdAt: d.createdAt.toISOString(),
  };
}

/** The same Claude call as the worker (db dmAiWriter): DM_AI_MODEL, on the brand's own key when it has one. */
let writer = dmAiWriter(Anthropic, env);
/** The check swaps the model. */
export const setTestWriter = (w: typeof writer): void => {
  writer = w;
};

export async function dmAiRoutes(app: FastifyInstance): Promise<void> {
  const prisma = getPrisma();
  app.addHook("onRequest", requireAuth);
  app.addHook("onRequest", dmWriteGuard);

  const killedAt = async (agencyId: string): Promise<Date | null> => {
    const row = await prisma.appSetting.findUnique({ where: { agencyId_key: { agencyId, key: KILL_KEY } } });
    const at = (row?.value as { at?: string } | null)?.at;
    return at ? new Date(at) : null;
  };

  const brandRow = (clientId: string) => prisma.dmAiBrand.findUnique({ where: { clientId } });
  /** Main array length of a source's JSON: the cars, the posts, the codes. */
  const countOf = (d: unknown): number | null =>
    Array.isArray(d) ? d.length : d && typeof d === "object" ? ((Object.values(d).find(Array.isArray) as unknown[] | undefined)?.length ?? null) : null;

  /** Where the AI can send on its own: Instagram through our Meta app, or TikTok through Zernio (TT1). */
  const canAutopilot = (s: DmSocial) =>
    s.platform === "tiktok"
      ? s.status === "connected" && !!s.providerAccountId && zernio() !== null
      : s.platform === "instagram" && transportOf(s) === "native" && s.dmAccount?.status === "active";

  async function accountViews(socials: DmSocial[], now: Date): Promise<DmAiAccountView[]> {
    const ids = socials.map((s) => s.dmAccount?.id).filter((x): x is string => !!x);
    const [rows, sent] = await Promise.all([
      prisma.dmAiSettings.findMany({ where: { dmAccountId: { in: ids } } }),
      prisma.dmAiDraft.groupBy({ by: ["dmAccountId"], where: { dmAccountId: { in: ids }, status: "sent", sentHow: "auto", sentAt: { gt: new Date(now.getTime() - DAY) } }, _count: { _all: true } }),
    ]);
    return socials.map((s) => {
      const row = rows.find((r) => r.dmAccountId === s.dmAccount?.id) ?? null;
      return {
        accountId: s.id,
        platform: dmPlatformOf(s.platform),
        handle: s.handle,
        transport: transportOf(s),
        canAutopilot: canAutopilot(s),
        settings: dmAiSettingsOf(row as unknown as Record<string, unknown> | null),
        updatedAt: row?.updatedAt.toISOString() ?? null,
        sentToday: sent.find((x) => x.dmAccountId === s.dmAccount?.id)?._count._all ?? 0,
      };
    });
  }

  // -------------------------------------------------------------------------
  // The AI replies page
  // -------------------------------------------------------------------------

  app.get<{ Params: { id: string }; Querystring: { range?: string } }>("/clients/:id/dm/ai", async (request, reply) => {
    const client = await ownedClient(request.params.id, request.user.agencyId);
    if (!client) return reply.status(404).send({ error: "client not found" });
    const now = new Date();
    const socials = await dmSocialAccounts(client.id, INBOX_PLATFORMS);
    const accounts = await accountViews(socials, now);
    const days = request.query.range === "today" ? 1 : request.query.range === "30" ? 30 : 7;
    const from = new Date(now.getTime() - days * DAY);
    if (days === 1) from.setTime(new Date(now).setUTCHours(0, 0, 0, 0));
    const monthFrom = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
    const scope = { dmAccount: { clientId: client.id } };

    const [handoffs, waitingNative, waitingZernio, drafts, monthCost, stageGroups, friends, offs, killed, brandSaved] = await Promise.all([
      prisma.dmThread.findMany({ where: { ...scope, aiHandoffAt: { not: null }, status: { not: "done" } }, include: threadInclude, orderBy: { aiHandoffAt: "desc" }, take: 50 }),
      prisma.dmThread.findMany({
        where: { ...scope, source: "native", aiHandoffAt: null, status: { not: "done" }, lastDirection: "in", lastInboundAt: { lt: new Date(now.getTime() - DM_AI_WAITING_MS) }, windowEndsAt: { gt: now } },
        include: threadInclude,
        orderBy: { lastInboundAt: "asc" },
        take: 50,
      }),
      // Zernio threads carry no direction: an unread one past the wait counts as waiting.
      prisma.dmThread.findMany({
        where: { ...scope, source: "zernio", aiHandoffAt: null, status: { not: "done" }, unread: { gt: 0 }, lastMessageAt: { lt: new Date(now.getTime() - DM_AI_WAITING_MS), gt: new Date(now.getTime() - DAY) } },
        include: threadInclude,
        orderBy: { lastMessageAt: "asc" },
        take: 50,
      }),
      prisma.dmAiDraft.findMany({ where: { dmAccount: { clientId: client.id }, createdAt: { gte: from } }, select: { status: true, kind: true, sentHow: true, costCents: true, threadId: true }, take: 20000 }),
      prisma.dmAiDraft.aggregate({ where: { dmAccount: { clientId: client.id }, createdAt: { gte: monthFrom } }, _sum: { costCents: true } }),
      prisma.dmContact.groupBy({ by: ["stage"], where: { dmAccount: { clientId: client.id } }, _count: { _all: true } }),
      prisma.dmContact.findMany({
        where: { dmAccount: { clientId: client.id }, tags: { some: { tag: { name: { equals: "friend", mode: "insensitive" } } } } },
        select: { id: true, displayName: true, handle: true, notes: true, tags: { select: { tag: { select: { name: true } } } }, dmAccount: { select: { platform: true } }, threads: { select: { id: true }, take: 1 } },
        take: 200,
      }),
      prisma.dmThread.findMany({ where: { ...scope, aiOff: true }, include: threadInclude, take: 200 }),
      killedAt(request.user.agencyId),
      brandRow(client.id),
    ]);

    const row = (t: (typeof handoffs)[number], why: "waiting" | "handoff"): DmAiQueueRow => {
      const v = threadView(t);
      return {
        threadId: t.id,
        accountId: v.accountId,
        platform: v.platform,
        contact: v.contact,
        why,
        reason: why === "handoff" ? (t.aiHandoffReason ?? "Not sure of the answer") : "No answer yet",
        since: (why === "handoff" ? t.aiHandoffAt : (t.lastInboundAt ?? t.lastMessageAt))?.toISOString() ?? null,
        preview: t.lastPreview,
        paused: !!t.pausedAt,
        aiOff: t.aiOff,
      };
    };
    const waiting = [...waitingNative, ...waitingZernio].map((t) => row(t, "waiting")).sort((a, b) => (a.since ?? "").localeCompare(b.since ?? ""));
    const queue = [...waiting, ...handoffs.map((t) => row(t, "handoff"))];

    const sent = drafts.filter((d) => d.status === "sent");
    // The holding line of a handoff is a sent row, yet the chat was handed off, not answered.
    const auto = sent.filter((d) => d.sentHow === "auto" && d.kind !== "handoff");
    const stages = Object.fromEntries(DM_STAGES.map((s) => [s, 0])) as Record<DmStage, number>;
    for (const g of stageGroups) if (g.stage in stages) stages[g.stage as DmStage] = g._count._all;
    const brand = dmAiBrandViewOf(brandSaved, decryptSecret);
    const out: DmAiOverview = {
      configured: !!env.ANTHROPIC_API_KEY || brand.hasAnthropicKey,
      brand,
      killedAt: killed?.toISOString() ?? null,
      timezone: env.BUSINESS_TIMEZONE,
      accounts,
      queue,
      counts: { all: queue.length, waiting: waiting.length, handoff: handoffs.length },
      period: { from: from.toISOString(), to: now.toISOString() },
      stats: {
        answered: new Set(auto.map((d) => d.threadId)).size,
        handedOff: drafts.filter((d) => d.kind === "handoff" || d.status === "handoff").length,
        drafts: drafts.filter((d) => d.kind !== "handoff" && ["draft", "queued", "sent", "discarded"].includes(d.status)).length,
        sentAsIs: sent.filter((d) => d.sentHow === "as_is").length,
        edited: sent.filter((d) => d.sentHow === "edited").length,
        autoSent: auto.length,
        discarded: drafts.filter((d) => d.status === "discarded").length,
        costCents: drafts.reduce((a, d) => a + d.costCents, 0),
      },
      monthCostCents: monthCost._sum.costCents ?? 0,
      stages,
      never: {
        friends: friends.length,
        off: offs.length,
        list: [
          ...offs.map((t) => ({
            contactId: t.contactId,
            threadId: t.id,
            name: t.contact.displayName ?? t.contact.handle ?? "Someone",
            handle: t.contact.handle,
            platform: dmPlatformOf(t.dmAccount.platform),
            note: t.contact.notes,
            tags: t.contact.tags.map((x) => x.tag.name),
            via: "off" as const,
          })),
          ...friends.map((c) => ({
            contactId: c.id,
            threadId: c.threads[0]?.id ?? null,
            name: c.displayName ?? c.handle ?? "Someone",
            handle: c.handle,
            platform: dmPlatformOf(c.dmAccount.platform),
            note: c.notes,
            tags: c.tags.map((x) => x.tag.name),
            via: "friend" as const,
          })),
        ],
      },
    };
    return out;
  });

  /** The brand's live sources, contact email, disclosure and Claude key. Keys are encrypted and never sent back. */
  app.put<{ Params: { id: string } }>("/clients/:id/dm/ai/brand", async (request, reply) => {
    const patch = dmAiBrandPatchSchema.parse(request.body ?? {});
    const client = await ownedClient(request.params.id, request.user.agencyId);
    if (!client) return reply.status(404).send({ error: "client not found" });
    const { sources, sourceKey, anthropicKey, ...rest } = patch;
    const enc = (v: string | null | undefined) => (v === undefined ? undefined : v === null ? null : encryptSecret(v));
    // The source key belongs to the sites it was saved for: a source on a new site drops it until it is pasted again.
    const origin = (u: string) => new URL(u).origin;
    const before = await brandRow(client.id);
    const known = new Set(dmAiBrandOf(before, decryptSecret).sources.map((s) => origin(s.url)));
    const newSite = !!sources && !!before?.sourceKeyEnc && sourceKey === undefined && sources.some((s) => s.kind !== "page" && !known.has(origin(s.url)));
    const data = {
      ...rest,
      ...(sources ? { sources: sources as unknown as Prisma.InputJsonValue } : {}),
      sourceKeyEnc: newSite ? null : enc(sourceKey),
      anthropicKeyEnc: enc(anthropicKey),
      updatedById: await actingUserId(request),
    };
    const row = await prisma.dmAiBrand.upsert({ where: { clientId: client.id }, create: { clientId: client.id, ...data }, update: data });
    return { brand: dmAiBrandViewOf(row, decryptSecret) };
  });

  /** Check sources: every source read now, fresh. Only whether it worked and how many rows, never the data or a key. */
  app.post<{ Params: { id: string } }>("/clients/:id/dm/ai/brand/check", async (request, reply) => {
    const client = await ownedClient(request.params.id, request.user.agencyId);
    if (!client) return reply.status(404).send({ error: "client not found" });
    const k = await fetchDmKnowledge(client.id, dmAiBrandOf(await brandRow(client.id), decryptSecret), { fresh: true });
    return { results: k.results.map((r) => ({ kind: r.kind, label: r.label, url: r.url, ok: r.ok, error: r.error, count: r.ok ? countOf(r.data) : null })) };
  });

  /** One account's settings. Autopilot only where the AI can actually send: Instagram through our Meta app, or TikTok. */
  app.put<{ Params: { id: string; accountId: string } }>("/clients/:id/dm/ai/:accountId", async (request, reply) => {
    const patch = dmAiSettingsPatchSchema.parse(request.body ?? {});
    const client = await ownedClient(request.params.id, request.user.agencyId);
    if (!client) return reply.status(404).send({ error: "client not found" });
    const socials = await dmSocialAccounts(client.id, INBOX_PLATFORMS);
    const s = socials.find((x) => x.id === request.params.accountId);
    if (!s) return reply.status(404).send({ error: "account not found" });
    if (patch.mode === "autopilot" && !canAutopilot(s)) {
      return reply.status(400).send({
        error:
          s.platform === "facebook"
            ? "Messenger is reply only through Zernio, so the AI never sends there on its own. It can write drafts for you to send."
            : "Autopilot needs this Instagram account connected through Torerone's Meta app. Until then the AI writes drafts only.",
        reason: "autopilot_needs_native",
      });
    }
    // Messenger, TikTok and Zernio Instagram get a DM row the first time anything hangs off them.
    const dm =
      s.dmAccount ??
      (await prisma.dmAccount.upsert({
        where: { socialAccountId: s.id },
        create: { clientId: client.id, socialAccountId: s.id, platform: s.platform, transport: "zernio", username: s.handle },
        update: {},
      }));
    const current = dmAiSettingsOf((await prisma.dmAiSettings.findUnique({ where: { dmAccountId: dm.id } })) as unknown as Record<string, unknown> | null);
    const min = patch.replyDelayMinSec ?? current.replyDelayMinSec;
    const max = patch.replyDelayMaxSec ?? current.replyDelayMaxSec;
    if (min > max) return reply.status(400).send({ error: "The shortest wait cannot be longer than the longest." });
    const userId = await actingUserId(request);
    const data = {
      ...patch,
      // Turned on now (TT1): TikTok answers only messages after this, never the history.
      ...(patch.enabled === true && !current.enabled ? { enabledAt: new Date() } : {}),
      ...(patch.links ? { links: patch.links as unknown as Prisma.InputJsonValue } : {}),
      ...(patch.lessons ? { lessons: patch.lessons as unknown as Prisma.InputJsonValue } : {}),
      updatedById: userId,
    };
    await prisma.dmAiSettings.upsert({ where: { dmAccountId: dm.id }, create: { dmAccountId: dm.id, ...data }, update: data });
    // Turned off, or back to drafts: nothing already queued goes out on its own.
    if (patch.enabled === false || patch.mode === "drafts") {
      await prisma.dmAiDraft.updateMany({ where: { dmAccountId: dm.id, status: "queued" }, data: { status: "draft", sendAt: null, reason: "Autopilot was turned off: left as a draft" } });
    }
    const fresh = await dmSocialAccounts(client.id, INBOX_PLATFORMS);
    return { account: (await accountViews(fresh.filter((x) => x.id === s.id), new Date()))[0] };
  });

  /** The agency's kill switch: no AI reply goes out on its own anywhere while it is on. Drafts keep coming. */
  app.post<{ Params: { id: string } }>("/clients/:id/dm/ai/kill", async (request, reply) => {
    const body = killSchema.parse(request.body ?? {});
    const client = await ownedClient(request.params.id, request.user.agencyId);
    if (!client) return reply.status(404).send({ error: "client not found" });
    const agencyId = request.user.agencyId;
    if (body.stopped) {
      const value = { at: new Date().toISOString(), by: await actingUserId(request) };
      await prisma.appSetting.upsert({ where: { agencyId_key: { agencyId, key: KILL_KEY } }, create: { agencyId, key: KILL_KEY, value }, update: { value } });
    } else {
      await prisma.appSetting.deleteMany({ where: { agencyId, key: KILL_KEY } });
    }
    return { killedAt: (await killedAt(agencyId))?.toISOString() ?? null };
  });

  /**
   * Try a test message: what the AI would answer, through the same steps as a
   * real chat (core dmAiTurn), counted as the start of a chat. Nothing is sent or saved.
   */
  app.post<{ Params: { id: string } }>("/clients/:id/dm/ai/test", async (request, reply) => {
    const body = testSchema.parse(request.body ?? {});
    const client = await ownedClient(request.params.id, request.user.agencyId);
    if (!client) return reply.status(404).send({ error: "client not found" });
    const s = (await dmSocialAccounts(client.id, INBOX_PLATFORMS)).find((x) => x.id === body.accountId);
    if (!s) return reply.status(404).send({ error: "account not found" });
    const saved = await brandRow(client.id);
    const brand = dmAiBrandOf(saved, decryptSecret);
    // A saved Claude key that cannot be read: say so, never the server's key in its place.
    if (saved?.anthropicKeyEnc && !brand.anthropicKey) {
      return reply.status(503).send({ error: "The brand's saved Claude key could not be read. Save it again in AI Replies.", reason: "ai_key_unreadable" });
    }
    if (!env.ANTHROPIC_API_KEY && !brand.anthropicKey) return reply.status(503).send({ error: "The server has no ANTHROPIC_API_KEY, so the AI cannot write.", reason: "ai_not_configured" });
    const row = s.dmAccount ? await prisma.dmAiSettings.findUnique({ where: { dmAccountId: s.dmAccount.id } }) : null;
    const settings = dmAiSettingsOf(row as unknown as Record<string, unknown> | null);
    const name = await prisma.client.findUnique({ where: { id: client.id }, select: { name: true } });
    try {
      const r = await dmAiTurn({
        clientId: client.id,
        brandName: name?.name ?? "this brand",
        handle: s.handle,
        channel: dmAiChannelOf(dmPlatformOf(s.platform)),
        settings,
        brand,
        text: body.text,
        name: "Test",
        lines: [...(body.lines ?? []), { direction: "in", text: body.text }],
        now: new Date(),
        timeZone: env.BUSINESS_TIMEZONE,
        rules: true,
        write: writer,
        needsDisclosure: () => true,
      });
      const sources = r.sources.length ? r.sources.map((x) => ({ kind: x.kind, label: x.label, ok: x.ok })) : undefined;
      // They asked not to be messaged: nothing is sent, and the AI stays out of the chat.
      if (r.step === "optout") return { action: "ignore", label: null, handoff: "none", asked: false, bubbles: [], reason: r.reason, optOut: true };
      // A handoff rule, a photo or a source that is down comes back as a handoff with its code and the holding line.
      const d = r.decision;
      return { action: d.action, label: d.label, handoff: d.handoff, asked: d.asked, bubbles: d.bubbles, reason: d.reason, note: d.note, sources };
    } catch (e) {
      return reply.status(502).send({ error: `The AI could not answer: ${e instanceof Error ? e.message : "request failed"}` });
    }
  });

  const ownedThread = (threadId: string, clientId: string, agencyId: string) =>
    prisma.dmThread.findFirst({ where: { id: threadId, dmAccount: { clientId, client: { agencyId, deletedAt: null } } }, include: threadInclude });

  /** The per-chat switch, and "Let the AI answer again" after a handoff or a pause. */
  app.post<{ Params: { id: string; threadId: string } }>("/clients/:id/dm/threads/:threadId/ai", async (request, reply) => {
    const body = toggleSchema.parse(request.body ?? {});
    const t = await ownedThread(request.params.threadId, request.params.id, request.user.agencyId);
    if (!t) return reply.status(404).send({ error: "thread not found" });
    const data: Prisma.DmThreadUpdateInput = body.resume
      ? { aiOff: false, aiHandoffAt: null, aiHandoffReason: null, aiPausedUntil: null }
      : body.off !== undefined
        ? { aiOff: body.off }
        : {};
    const fresh = await prisma.dmThread.update({ where: { id: t.id }, data, include: threadInclude });
    if (body.off) await prisma.dmAiDraft.updateMany({ where: { threadId: t.id, status: "queued" }, data: { status: "discarded", reason: "AI replies were turned off in this chat" } });
    return { thread: threadView(fresh) };
  });

  /** "Draft with AI": the worker writes it; the Inbox's poll shows it in the composer. Never sent. */
  app.post<{ Params: { id: string; threadId: string } }>("/clients/:id/dm/threads/:threadId/ai-draft", async (request, reply) => {
    const t = await ownedThread(request.params.threadId, request.params.id, request.user.agencyId);
    if (!t) return reply.status(404).send({ error: "thread not found" });
    const row = await prisma.dmAiSettings.findUnique({ where: { dmAccountId: t.dmAccountId } });
    if (!dmAiSettingsOf(row as unknown as Record<string, unknown> | null).enabled) {
      return reply.status(409).send({ error: "AI replies are off for this account. Turn them on in Workflows, AI replies.", reason: "ai_off" });
    }
    if (!env.ANTHROPIC_API_KEY && !dmAiBrandOf(await brandRow(request.params.id), decryptSecret).anthropicKey) {
      return reply.status(503).send({ error: "The server has no ANTHROPIC_API_KEY, so the AI cannot write.", reason: "ai_not_configured" });
    }
    await enqueue("dm", { kind: "ai-draft", threadId: t.id, by: await actingUserId(request) });
    return reply.status(202).send({ queued: true });
  });

  app.post<{ Params: { id: string; draftId: string } }>("/clients/:id/dm/ai/drafts/:draftId/discard", async (request, reply) => {
    const d = await prisma.dmAiDraft.findFirst({
      where: { id: request.params.draftId, dmAccount: { clientId: request.params.id, client: { agencyId: request.user.agencyId, deletedAt: null } } },
    });
    if (!d) return reply.status(404).send({ error: "draft not found" });
    if (d.status === "draft" || d.status === "queued") {
      await prisma.dmAiDraft.update({ where: { id: d.id }, data: { status: "discarded", reason: "Discarded by the team", sendAt: null } });
    }
    return { ok: true };
  });

  // -------------------------------------------------------------------------
  // Metrics
  // -------------------------------------------------------------------------

  app.get<{ Params: { id: string }; Querystring: { range?: string; accounts?: string } }>("/clients/:id/dm/metrics", async (request, reply) => {
    const client = await ownedClient(request.params.id, request.user.agencyId);
    if (!client) return reply.status(404).send({ error: "client not found" });
    const now = new Date();
    const range: DmMetricRange = (DM_METRIC_RANGES as readonly string[]).includes(request.query.range ?? "") ? (request.query.range as DmMetricRange) : "7";
    const socials = await dmSocialAccounts(client.id, INBOX_PLATFORMS);
    const pick = (request.query.accounts ?? "").split(",").filter(Boolean);
    const chosen = pick.length ? socials.filter((s) => pick.includes(s.id)) : socials;
    const dmIds = chosen.map((s) => s.dmAccount?.id).filter((x): x is string => !!x);
    const w = dmMetricsWindow(range, now);
    // ponytail: rows capped per query; a daily rollup table if a brand ever outgrows them.
    const CAP = 50000;
    const [messages, zernioThreads, contacts, runs, threads, drafts, automations] = await Promise.all([
      prisma.dmMessage.findMany({
        where: { thread: { dmAccountId: { in: dmIds } }, sentAt: { gte: w.earliest } },
        select: { sentAt: true, direction: true, status: true, threadId: true, attachments: true, thread: { select: { contact: { select: { externalId: true } } } } },
        orderBy: { sentAt: "asc" },
        take: CAP,
      }),
      prisma.dmThread.findMany({ where: { dmAccountId: { in: dmIds }, source: "zernio", lastMessageAt: { gte: w.earliest } }, select: { id: true, lastMessageAt: true }, take: CAP }),
      prisma.dmContact.findMany({ where: { dmAccountId: { in: dmIds }, createdAt: { gte: w.earliest } }, select: { createdAt: true }, take: CAP }),
      prisma.dmAutomationRun.findMany({
        where: { dmAccountId: { in: dmIds }, test: false, createdAt: { gte: w.earliest } },
        select: { createdAt: true, sentAt: true, status: true, trigger: true, automationId: true, contactExternalId: true, clicks: true, reason: true },
        take: CAP,
      }),
      prisma.dmThread.findMany({
        where: { dmAccountId: { in: dmIds }, createdAt: { gte: w.from } },
        select: { id: true, createdAt: true, dmAccount: { select: { platform: true } }, contact: { select: { externalId: true } } },
        take: CAP,
      }),
      prisma.dmAiDraft.findMany({ where: { dmAccountId: { in: dmIds }, createdAt: { gte: w.from } }, select: { createdAt: true, status: true, kind: true, sentHow: true, costCents: true }, take: CAP }),
      prisma.dmAutomation.findMany({ where: { clientId: client.id }, select: { id: true, name: true, status: true } }),
    ]);
    // A thread's first message says what started it, when it is one we hold.
    const firstIn = new Map<string, string | null>();
    for (const m of messages) {
      if (m.direction !== "in" || firstIn.has(m.threadId)) continue;
      const types = (Array.isArray(m.attachments) ? m.attachments : []).map((p) => (p as { type?: string } | null)?.type);
      firstIn.set(m.threadId, types.includes("story_reply") ? "story_reply" : types.includes("story_mention") ? "story_mention" : "dm");
    }
    const view = computeDmMetrics({
      now,
      range,
      messages: messages.map((m) => ({ at: m.sentAt, dir: m.direction === "out" ? "out" : "in", contact: m.thread.contact.externalId, failed: m.status === "failed" })),
      zernioThreads: zernioThreads.map((t) => ({ id: t.id, at: t.lastMessageAt! })),
      contacts: contacts.map((c) => ({ at: c.createdAt })),
      runs: runs.map((r) => ({ at: r.createdAt, sentAt: r.sentAt, status: r.status, trigger: r.trigger, automationId: r.automationId, contact: r.contactExternalId, clicks: r.clicks, reason: r.reason })),
      threads: threads.map((t) => ({
        createdAt: t.createdAt,
        platform: dmPlatformOf(t.dmAccount.platform),
        contact: t.contact.externalId,
        firstKind: (firstIn.get(t.id) ?? null) as "story_reply" | "story_mention" | "dm" | null,
      })),
      drafts: drafts.map((d) => ({ at: d.createdAt, status: d.status, kind: d.kind, sentHow: d.sentHow, costCents: d.costCents })),
      automations,
    });
    return {
      ...view,
      accounts: socials.map((s) => ({ accountId: s.id, platform: dmPlatformOf(s.platform), handle: s.handle, transport: transportOf(s), chosen: chosen.includes(s) })),
      partial: chosen.some((s) => transportOf(s) === "zernio"),
    };
  });

  // -------------------------------------------------------------------------
  // The Workflows rail's counts
  // -------------------------------------------------------------------------

  app.get<{ Params: { id: string } }>("/clients/:id/dm/summary", async (request, reply) => {
    const client = await ownedClient(request.params.id, request.user.agencyId);
    if (!client) return reply.status(404).send({ error: "client not found" });
    const scope = { dmAccount: { clientId: client.id } };
    const [unread, live, contacts, ai, drive, rules] = await Promise.all([
      prisma.dmThread.aggregate({ where: scope, _sum: { unread: true } }),
      prisma.dmAutomation.count({ where: { clientId: client.id, status: "live", deletedAt: null } }),
      prisma.dmContact.count({ where: scope }),
      prisma.dmAiSettings.findMany({ where: { enabled: true, dmAccount: { clientId: client.id } }, select: { mode: true } }),
      prisma.client.findUnique({ where: { id: client.id }, select: { driveSource: true } }),
      prisma.workflow.count({ where: { clientId: client.id } }),
    ]);
    const run = driveRunState(readDriveSource(drive?.driveSource));
    return {
      unread: unread._sum.unread ?? 0,
      liveAutomations: live,
      contacts,
      ai: { on: ai.length, autopilot: ai.filter((a) => a.mode === "autopilot").length },
      autoPost: { tone: run.tone, label: run.tone === "off" ? "Off" : run.text.split(".")[0]! },
      fanoutRules: rules,
    };
  });

}
