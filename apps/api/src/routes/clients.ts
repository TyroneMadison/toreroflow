import type { FastifyInstance } from "fastify";
import { fileLink, fileLinkVersioned } from "../files/link";
import nodePath from "node:path";
import { promises as fsp, createWriteStream } from "node:fs";
import PDFDocument from "pdfkit";
import {
  connectAccountSchema,
  contactSchema,
  createClientSchema,
  captionBlockSettingsSchema,
  readCaptionKeywords,
  isRunning,
  platformSchema,
  PLATFORMS,
  type Platform,
  driveAlertKey,
} from "@toreroflow/core";
import { z } from "zod";
import { countDelivered } from "../quota/delivered";
import { rehomeTargets } from "@toreroflow/db";
import { getPrisma, enqueue } from "@toreroflow/db";
import {
  DryRunPublisher,
  YouTubeProvider,
  ZernioError,
  ZernioProvider,
} from "@toreroflow/publishers";
import {
  syncYouTubeCatalogue,
  type YouTubeSyncResult,
} from "../analytics/youtubeSync";
import { buildMergedPosts } from "../analytics/mergedPosts";
import { env } from "../env";
import { clientSlug } from "../trello/labelMap";
import { requireAuth } from "../plugins/requireAuth";
import { withReportPage } from "../reports/onboardHook";
import { ensureReportSlug } from "../reports/slug";
import { importProviderAccounts } from "../onboardingSweep";
import { TORERONE_PLATFORMS } from "../triggers/gate";
import { isOwnBrand, TORERONE_ONLY } from "@toreroflow/core";
import { ensureProviderProfile as ensureProfile } from "../providerProfile";

const NOT_FOUND = { error: "client not found" } as const;

/** Initials for the avatar tile, e.g. "Halo Fitness" -> "HF". */
function avatarSeed(name: string): string {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]!.toUpperCase())
    .join("");
}

const quotaSchema = z.object({
  /** Which format the target/adjustment applies to; ignored when resetting. */
  format: z.enum(["short_form", "long_form", "carousel", "trial"]).optional(),
  target: z.number().int().min(0).max(10_000).nullable().optional(),
  adjustment: z.number().int().min(-10_000).max(10_000).optional(),
  adjustBy: z.number().int().min(-1_000).max(1_000).optional(),
  /** Starts a new pay period for both formats at once. */
  reset: z.boolean().optional(),
});

export async function clientRoutes(app: FastifyInstance): Promise<void> {
  const prisma = getPrisma();
  // The model call itself lives on the worker now. All this route needs to
  // know is whether asking for one can possibly work.
  const hasAnthropicKey = Boolean(env.ANTHROPIC_API_KEY);
  const zernio =
    env.PUBLISH_PROVIDER === "zernio" && env.PUBLISH_PROVIDER_API_KEY
      ? new ZernioProvider(env.PUBLISH_PROVIDER_API_KEY)
      : null;
  const youtube = env.YOUTUBE_API_KEY ? new YouTubeProvider(env.YOUTUBE_API_KEY) : null;

  /** Zernio profile backing this client, created on first use. */
  const ensureProviderProfile = (client: {
    id: string;
    name: string;
    providerProfileId: string | null;
  }): Promise<string> => ensureProfile(zernio!, client);

  app.addHook("onRequest", requireAuth);

  app.get("/clients", async (request) => {
    const clients = await prisma.client.findMany({
      where: { agencyId: request.user.agencyId, deletedAt: null },
      orderBy: { createdAt: "asc" },
      include: {
        socialAccounts: {
          where: { deletedAt: null },
          orderBy: { platform: "asc" },
          include: {
            // Newest snapshot that actually recorded a follower count, so a
            // same-day snapshot written before the follower pull does not
            // mask the real number.
            metricSnapshots: {
              where: { followers: { not: null } },
              orderBy: { capturedAt: "desc" },
              take: 1,
              select: { followers: true },
            },
          },
        },
        _count: { select: { workflows: true } },
      },
    });
    return clients.map((c) => {
      const accounts = c.socialAccounts.map((a) => ({
        id: a.id,
        platform: a.platform,
        handle: a.handle,
        status: a.status,
        connectedAt: a.connectedAt,
        avatarUrl: a.avatarUrl,
        displayName: a.displayName,
        followers: a.metricSnapshots[0]?.followers ?? null,
        // A reminder account cannot auto-post; the UI says so wherever it
        // offers the account, or the operator finds out at publish time.
        reminder: a.tokensEncrypted === "reminder",
      }));
      const known = accounts.filter((a) => a.followers != null);
      return {
        id: c.id,
        name: c.name,
        avatarSeed: c.avatarSeed,
        plan: c.plan,
        contactName: c.contactName,
        contactEmail: c.contactEmail,
        contactPhone: c.contactPhone,
        /** What they told us their own accounts are. Not connected accounts. */
        handles: (c.handles ?? null) as Record<string, string> | null,
        monthlyPriceCents: c.monthlyPriceCents,
        billingMode: c.billingMode,
        createdAt: c.createdAt,
        workflowCount: c._count.workflows,
        slug: clientSlug(c),
        sop: c.sop?.trim() ? c.sop : null,
        sopUpdatedAt: c.sopUpdatedAt,
        trelloLabels: c.trelloLabels,
        captionBlock: c.captionBlock,
        captionBlockOn: c.captionBlockOn,
        captionKeywords: readCaptionKeywords(c.captionKeywords),
        accounts,
        // Null rather than 0 when nothing is known, so the UI can say so
        // instead of claiming a real zero.
        totalFollowers: known.length
          ? known.reduce((s, a) => s + (a.followers ?? 0), 0)
          : null,
      };
    });
  });

  app.post("/clients", async (request, reply) => {
    const body = createClientSchema.parse(request.body);
    const client = await prisma.client.create({
      data: {
        agencyId: request.user.agencyId,
        name: body.name,
        plan: body.plan ?? "Starter plan",
        avatarSeed: avatarSeed(body.name),
      },
    });
    // The report path is claimed here, at onboarding, and never changes for
    // the life of the client.
    const reportSlug = await ensureReportSlug(prisma, client);

    // Their page goes up now too, so the link works the moment it exists
    // rather than only after the first month-end publish. Not awaited: a slow
    // Netlify deploy must not hold up onboarding, and the page can be rebuilt
    // with one button if this run fails.
    void withReportPage(
      (h) => h.publish(client.id),
      (err) => app.log.error({ err, clientId: client.id }, "could not publish the new client's report page"),
    );

    return reply.status(201).send({ ...client, reportSlug });
  });

  /**
   * Who to contact at this client.
   *
   * Every field is optional and independently clearable: an empty string
   * means "I do not have this" and is stored as null, so a blanked phone
   * number does not linger as an empty string that reads as a value.
   */
  app.patch<{
    Params: { id: string };
    Body: { contactName?: string | null; contactEmail?: string | null; contactPhone?: string | null };
  }>("/clients/:id/contact", async (request, reply) => {
    const client = await prisma.client.findFirst({
      where: { id: request.params.id, agencyId: request.user.agencyId, deletedAt: null },
      select: { id: true },
    });
    if (!client) return reply.status(404).send(NOT_FOUND);

    const body = contactSchema.parse(request.body);
    const clean = (v: string | null | undefined) =>
      v === undefined ? undefined : v === null || v.trim() === "" ? null : v.trim();

    const updated = await prisma.client.update({
      where: { id: client.id },
      data: {
        ...(body.contactName !== undefined ? { contactName: clean(body.contactName) } : {}),
        ...(body.contactEmail !== undefined ? { contactEmail: clean(body.contactEmail) } : {}),
        ...(body.contactPhone !== undefined ? { contactPhone: clean(body.contactPhone) } : {}),
      },
      select: { contactName: true, contactEmail: true, contactPhone: true },
    });
    return updated;
  });

  /**
   * The client's caption block and keyword lines. Human only: this route is
   * not in auth/botAccess.ts, so bot tokens are refused before reaching here.
   * The block is stored exactly as typed (CRLF normalised), blank means none.
   */
  app.put<{ Params: { id: string } }>("/clients/:id/caption-block", async (request, reply) => {
    const client = await prisma.client.findFirst({
      where: { id: request.params.id, agencyId: request.user.agencyId, deletedAt: null },
      select: { id: true },
    });
    if (!client) return reply.status(404).send(NOT_FOUND);
    const body = captionBlockSettingsSchema.parse(request.body);
    const block =
      body.captionBlock === undefined
        ? undefined
        : body.captionBlock === null || body.captionBlock.trim() === ""
          ? null
          : body.captionBlock.replace(/\r\n?/g, "\n");
    const updated = await prisma.client.update({
      where: { id: client.id },
      data: {
        ...(block !== undefined ? { captionBlock: block } : {}),
        ...(body.captionBlockOn !== undefined ? { captionBlockOn: body.captionBlockOn } : {}),
        ...(body.captionKeywords !== undefined ? { captionKeywords: body.captionKeywords } : {}),
      },
      select: { captionBlock: true, captionBlockOn: true, captionKeywords: true },
    });
    return { ...updated, captionKeywords: readCaptionKeywords(updated.captionKeywords) };
  });

  app.delete<{ Params: { id: string } }>("/clients/:id", async (request, reply) => {
    const client = await prisma.client.findFirst({
      where: {
        id: request.params.id,
        agencyId: request.user.agencyId,
        deletedAt: null,
      },
    });
    if (!client) return reply.status(404).send(NOT_FOUND);

    /*
     * Offboarding reaches the publishing provider too.
     *
     * Removing a client here used to leave their workspace standing at the
     * provider with their Instagram still authorised to it: a standing charge
     * for a client who left, and an access nobody agreed to keep. Every
     * account is disconnected first because connected ones refuse the profile
     * delete, then the workspace itself goes.
     *
     * Best effort, and deliberately before the local delete: if the provider
     * is unreachable the operator's own record still goes, because refusing to
     * offboard a client while a third party is down is the wrong answer. What
     * failed is logged and can be cleared by hand.
     */
    if (zernio) {
      const remoteAccounts = await prisma.socialAccount.findMany({
        where: { clientId: client.id, deletedAt: null, providerAccountId: { not: null } },
        select: { id: true, providerAccountId: true, platform: true },
      });
      for (const account of remoteAccounts) {
        try {
          await zernio.disconnectAccount(account.providerAccountId!);
        } catch (err) {
          app.log.error(
            { err, platform: account.platform },
            "could not disconnect the account at the provider while offboarding",
          );
        }
      }
      if (client.providerProfileId) {
        try {
          await zernio.deleteProfile(client.providerProfileId);
        } catch (err) {
          app.log.error(
            { err, profileId: client.providerProfileId },
            "could not delete the client's workspace at the provider while offboarding",
          );
        }
      }
    }

    // Soft delete; tokens are purged immediately (spec Section 15: provide a
    // way to disconnect an account and delete its tokens).
    const now = new Date();
    await prisma.$transaction([
      prisma.socialAccount.updateMany({
        where: { clientId: client.id },
        data: { deletedAt: now, tokensEncrypted: null, status: "error" },
      }),
      prisma.client.update({
        where: { id: client.id },
        data: { deletedAt: now },
      }),
      // The worker never checks a removed brand again, so its Drive alert would never clear.
      prisma.systemAlert.deleteMany({ where: { agencyId: client.agencyId, key: driveAlertKey(client.id) } }),
    ]);

    // Offboarding takes their page off the public web with them. Their
    // numbers should not outlive the relationship, and a page nothing in the
    // app points at any more is exactly the kind of orphan that accumulates.
    // Awaited, unlike the publish on create: leaving a client's report public
    // after they have been removed is worth a couple of seconds.
    if (client.reportSlug) {
      const slug = client.reportSlug;
      await withReportPage(
        (h) => h.unpublish(slug),
        (err) => app.log.error({ err, slug }, "could not remove the offboarded client's report page"),
      );
    }
    return { ok: true };
  });

  /**
   * Connect a platform account for a client. With PUBLISH_PROVIDER=dryrun this
   * simulates the provider OAuth round-trip instantly; when a real provider is
   * configured (M1 decision), the same adapter interface performs real OAuth.
   */
  app.post<{ Params: { id: string; platform: string } }>(
    "/clients/:id/accounts/:platform",
    async (request, reply) => {
      const platform = platformSchema.parse(request.params.platform);
      const body = connectAccountSchema.parse(request.body ?? {});

      const client = await prisma.client.findFirst({
        where: {
          id: request.params.id,
          agencyId: request.user.agencyId,
          deletedAt: null,
        },
      });
      if (!client) return reply.status(404).send(NOT_FOUND);
      // X (keyword triggers, J1) and LinkedIn (video posts, J2) connect on Torerone only.
      if (TORERONE_PLATFORMS.has(platform) && !isOwnBrand(client.name)) {
        return reply.status(403).send({ error: TORERONE_ONLY, reason: "torerone_only" });
      }

      // Real provider: hand back the hosted OAuth URL. The operator finishes
      // authorization in the browser, then the app imports via /accounts/sync.
      if (zernio) {
        try {
          const profileId = await ensureProviderProfile(client);
          const authUrl = await zernio.connectUrl(platform, profileId);
          return reply.send({ authUrl, platform });
        } catch (error) {
          if (error instanceof ZernioError) {
            return reply.status(502).send({ error: `Zernio: ${error.message}` });
          }
          throw error;
        }
      }

      const publisher = new DryRunPublisher(platform);
      const init = await publisher.handleCallback({ state: client.id });
      const handle = body.handle ?? init.handle;

      const existing = await prisma.socialAccount.findFirst({
        where: { clientId: client.id, platform, deletedAt: null },
      });
      const account = existing
        ? await prisma.socialAccount.update({
            where: { id: existing.id },
            data: {
              handle,
              status: "connected",
              tokensEncrypted: init.tokensEncrypted,
              providerAccountId: init.providerAccountId,
              connectedAt: new Date(),
            },
          })
        : await prisma.socialAccount.create({
            data: {
              clientId: client.id,
              platform,
              handle,
              status: "connected",
              tokensEncrypted: init.tokensEncrypted,
              providerAccountId: init.providerAccountId,
              scopes: init.scopes,
            },
          });

      return reply.status(existing ? 200 : 201).send({
        id: account.id,
        platform: account.platform,
        handle: account.handle,
        status: account.status,
        connectedAt: account.connectedAt,
      });
    },
  );

  /** Import accounts the operator connected on the provider's hosted page. */
  app.post<{ Params: { id: string } }>(
    "/clients/:id/accounts/sync",
    async (request, reply) => {
      if (!zernio) {
        return reply.status(400).send({ error: "no publishing provider configured" });
      }
      const client = await prisma.client.findFirst({
        where: {
          id: request.params.id,
          agencyId: request.user.agencyId,
          deletedAt: null,
        },
      });
      if (!client) return reply.status(404).send(NOT_FOUND);

      try {
        const profileId = await ensureProviderProfile(client);
        const { seen } = await importProviderAccounts(zernio, {
          id: client.id,
          providerProfileId: profileId,
          name: client.name,
        });
        // Backfill history from the provider's already-synced posts right away.
        if (seen) {
          await enqueue("analytics", {});
        }
        return { imported: seen };
      } catch (error) {
        if (error instanceof ZernioError) {
          return reply.status(502).send({ error: `Zernio: ${error.message}` });
        }
        throw error;
      }
    },
  );

  /** Disconnect: purge tokens and soft-delete the account row. */
  /**
   * A reminder account: a destination the app cannot post to and does not
   * pretend it can.
   *
   * Personal profiles have no publishing API on any platform that matters
   * here, and the tools that claim otherwise drive a logged-in browser
   * session against the platform's terms, with the client's own account
   * taking the ban risk. So this account type schedules like any other, and
   * at post time the client gets the video and the words instead of the
   * platform getting an API call. No OAuth, because there is nothing to
   * authorize; the row exists so the picker, the calendar and the reports
   * have a real account to hang the work on.
   */
  app.post<{ Params: { id: string }; Body: { platform?: string; handle?: string } }>(
    "/clients/:id/accounts/reminder",
    async (request, reply) => {
      const client = await prisma.client.findFirst({
        where: { id: request.params.id, agencyId: request.user.agencyId, deletedAt: null },
      });
      if (!client) return reply.status(404).send(NOT_FOUND);

      const platform = platformSchema.safeParse(request.body?.platform);
      const handle = (request.body?.handle ?? "").trim().replace(/^@/, "");
      if (!platform.success || !handle || handle.length > 120) {
        return reply.status(400).send({
          error: "a reminder account needs a platform and a handle",
          detail: "The handle is how the account reads in the picker and on the calendar.",
        });
      }
      if (!client.contactEmail) {
        return reply.status(400).send({
          error: "no contact email",
          detail:
            "Reminders go to the client's contact email, and this client does not have one yet. Add it on Settings first.",
        });
      }

      const account = await prisma.socialAccount.create({
        data: {
          clientId: client.id,
          platform: platform.data,
          handle,
          status: "connected",
          // The custody marker every publish and sync decision branches on.
          tokensEncrypted: "reminder",
        },
      });
      return reply.status(201).send({
        id: account.id,
        platform: account.platform,
        handle: account.handle,
        status: account.status,
        reminder: true,
      });
    },
  );

  app.delete<{ Params: { id: string } }>("/accounts/:id", async (request, reply) => {
    const account = await prisma.socialAccount.findFirst({
      where: {
        id: request.params.id,
        deletedAt: null,
        client: { agencyId: request.user.agencyId },
      },
    });
    if (!account) return reply.status(404).send({ error: "account not found" });

    /*
     * Removed at the provider too. Only the app's row going meant the next
     * sync (Settings syncs on open and on focus) found the account still
     * connected there and brought it back as a new one, which is how a
     * replaced TikTok kept reappearing. Best effort: a provider outage must
     * not stop the operator removing it here; a later sync would then show it
     * again, and removing it again retries.
     */
    let providerRemoved: boolean | null = null;
    if (zernio && account.providerAccountId && account.tokensEncrypted === "provider:zernio") {
      // Another live row on the same provider account (another brand, say) still posts through it.
      const shared = await prisma.socialAccount.count({
        where: { providerAccountId: account.providerAccountId, deletedAt: null, id: { not: account.id } },
      });
      if (!shared) {
        try {
          await zernio.disconnectAccount(account.providerAccountId);
          providerRemoved = true;
        } catch (err) {
          providerRemoved = false;
          app.log.error({ err, platform: account.platform }, "could not remove the account at the provider");
        }
      }
    }
    await prisma.socialAccount.update({
      where: { id: account.id },
      data: { deletedAt: new Date(), tokensEncrypted: null, status: "error" },
    });
    // Anything waiting on it moves to its replacement, when there is exactly one.
    // Counted for this account alone, so the toast is about what was just removed.
    const { moved, movedTo, stranded } = await rehomeTargets(prisma, account.clientId, account.id);
    /** providerRemoved false: it will reappear on the next sync, and removing it again retries. */
    return { ok: true, moved, movedTo, stranded, providerRemoved };
  });

  /**
   * Instagram's audio catalog for one connected account.
   *
   * The provider is asked every time rather than a capability being stored on
   * the account, because the only thing that changes the answer is the client
   * reconnecting through Facebook, which happens at Instagram and never tells
   * us. A stored flag would be wrong from that moment until someone noticed;
   * asking means the picker appears by itself the first time it can work.
   */
  app.get<{
    Params: { id: string };
    Querystring: { q?: string; audioType?: string };
  }>("/accounts/:id/instagram/audio", async (request, reply) => {
    const account = await prisma.socialAccount.findFirst({
      where: {
        id: request.params.id,
        deletedAt: null,
        client: { agencyId: request.user.agencyId },
      },
      select: { platform: true, providerAccountId: true },
    });
    if (!account) return reply.status(404).send({ error: "account not found" });
    if (account.platform !== "instagram") {
      return reply.status(400).send({ error: "audio catalog is Instagram only" });
    }
    if (!zernio || !account.providerAccountId) {
      return { available: false, reason: "not_connected" };
    }

    const audioType = request.query.audioType === "original_sound" ? "original_sound" : "music";
    try {
      const result = await zernio.instagramAudio(account.providerAccountId, {
        audioType,
        q: request.query.q,
      });
      return result;
    } catch (error) {
      if (error instanceof ZernioError) {
        return reply.status(502).send({ error: `Zernio: ${error.message}` });
      }
      throw error;
    }
  });

  /**
   * A connect link that runs through Facebook rather than Instagram.
   *
   * Reconnecting is the only way an existing Instagram account reaches the
   * audio catalog, and it is the client who has to click it, not the operator,
   * so this hands back a link to send rather than opening anything.
   */
  app.post<{ Params: { id: string } }>(
    "/accounts/:id/facebook-reconnect",
    async (request, reply) => {
      const account = await prisma.socialAccount.findFirst({
        where: {
          id: request.params.id,
          deletedAt: null,
          client: { agencyId: request.user.agencyId },
        },
        include: { client: true },
      });
      if (!account) return reply.status(404).send({ error: "account not found" });
      if (account.platform !== "instagram") {
        return reply.status(400).send({ error: "Facebook login applies to Instagram accounts" });
      }
      if (!zernio) return reply.status(400).send({ error: "no publish provider configured" });

      try {
        const profileId = await ensureProviderProfile(account.client);
        const authUrl = await zernio.connectUrl("instagram", profileId, { facebookLogin: true });
        return { authUrl };
      } catch (error) {
        if (error instanceof ZernioError) {
          return reply.status(502).send({ error: `Zernio: ${error.message}` });
        }
        throw error;
      }
    },
  );

  /**
   * Snapshots are daily activity buckets (views/likes/comments attributed to
   * the day content was published), so a window's totals are simple sums.
   */
  const buildAnalytics = async (clientId: string, agencyId: string, days = 30) => {
    const client = await prisma.client.findFirst({
      where: { id: clientId, agencyId, deletedAt: null },
      include: {
        socialAccounts: {
          where: { deletedAt: null },
          include: {
            metricSnapshots: { orderBy: { capturedAt: "desc" }, take: 220 },
          },
        },
      },
    });
    if (!client) return null;

    const windowStart = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
    const rawOf = (s: { raw: unknown }) =>
      (s.raw as { likes?: number; comments?: number; shares?: number } | null) ?? {};

    const accounts = client.socialAccounts.map((a) => {
      const inWindow = a.metricSnapshots.filter((s) => s.capturedAt >= windowStart);
      const latest = a.metricSnapshots[0] ?? null;
      const sum = (pick: (s: (typeof inWindow)[number]) => number | null | undefined) =>
        inWindow.reduce((acc, s) => acc + (pick(s) ?? 0), 0);
      const watches = inWindow
        .map((s) => s.avgWatchSec)
        .filter((x): x is number => x != null && x > 0);
      return {
        id: a.id,
        platform: a.platform,
        handle: a.handle,
        status: a.status,
        avatarUrl: a.avatarUrl,
        displayName: a.displayName,
        window: {
          views: sum((s) => s.views),
          reach: sum((s) => s.reach),
          likes: sum((s) => rawOf(s).likes),
          comments: sum((s) => rawOf(s).comments),
          shares: sum((s) => rawOf(s).shares),
          avgWatchSec: watches.length
            ? watches.reduce((s, x) => s + x, 0) / watches.length
            : null,
        },
        latest: latest
          ? {
              capturedAt: latest.capturedAt,
              views: latest.views,
              reach: latest.reach,
              followers: latest.followers,
              engagementRate: latest.engagementRate,
              avgWatchSec: latest.avgWatchSec,
            }
          : null,
        followers:
          a.metricSnapshots.find((s) => s.followers != null)?.followers ?? null,
        history: [...inWindow].reverse().map((s) => ({
          capturedAt: s.capturedAt,
          views: s.views,
          reach: s.reach,
          followers: s.followers,
        })),
      };
    });

    const views = accounts.reduce((s, a) => s + a.window.views, 0);
    const likes = accounts.reduce((s, a) => s + a.window.likes, 0);
    const comments = accounts.reduce((s, a) => s + a.window.comments, 0);
    const shares = accounts.reduce((s, a) => s + a.window.shares, 0);
    const watches = accounts
      .map((a) => a.window.avgWatchSec)
      .filter((x): x is number => x != null);

    const totals = {
      views,
      reach: accounts.reduce((s, a) => s + a.window.reach, 0),
      followers: accounts.reduce((s, a) => s + (a.followers ?? 0), 0),
      engagementRate: views > 0 ? ((likes + comments) / views) * 100 : null,
      avgWatchSec: watches.length
        ? watches.reduce((s, x) => s + x, 0) / watches.length
        : null,
      likes,
      comments,
      shares,
    };

    return {
      client: { id: client.id, name: client.name, plan: client.plan },
      days,
      accounts,
      totals,
      hasData: accounts.some((a) => a.history.length > 0 || a.latest !== null),
    };
  };

  app.get<{ Params: { id: string }; Querystring: { days?: string } }>(
    "/clients/:id/analytics",
    async (request, reply) => {
      const days = Math.min(200, Math.max(1, Number(request.query.days) || 30));
      const data = await buildAnalytics(request.params.id, request.user.agencyId, days);
      if (!data) return reply.status(404).send(NOT_FOUND);
      return data;
    },
  );

  /**
   * Video quota for the current pay period.
   *
   * The delivered count is derived, not stored: non-revision uploads since
   * the period start, plus a manual adjustment. That way deleting a video
   * corrects the number automatically, and "reset" is just moving the date.
   */
  const quotaView = async (clientId: string) => {
    const client = await prisma.client.findUnique({
      where: { id: clientId },
      select: {
        quotaShort: true,
        quotaLong: true,
        quotaCarousel: true,
        quotaTrial: true,
        quotaResetAt: true,
        adjustShort: true,
        adjustLong: true,
        adjustCarousel: true,
        adjustTrial: true,
      },
    });
    if (!client) return null;
    // One count for every screen that asks; see quota/delivered.
    const d = await countDelivered(prisma, clientId, client.quotaResetAt ?? new Date(0));
    const shortUploads = d.short.uploads;
    const shortRevs = d.short.revisions;
    const longUploads = d.long.uploads;
    const longRevs = d.long.revisions;
    // Videos still being probed have no format yet. They are counted as
    // short-form, which is the common case, and correct themselves within
    // seconds once the duration is known.
    const unclassifiedUploads = d.unclassified.uploads;
    const unclassifiedRevs = d.unclassified.revisions;
    const carouselUploads = d.carousel.uploads;
    const carouselRevs = d.carousel.revisions;

    const section = (
      target: number | null,
      adjustment: number,
      uploads: number,
      revisions: number,
    ) => ({
      target,
      adjustment,
      uploads,
      revisions,
      delivered: Math.max(0, uploads + adjustment),
    });

    return {
      periodStart: client.quotaResetAt,
      unclassified: unclassifiedUploads + unclassifiedRevs,
      short: section(
        client.quotaShort,
        client.adjustShort,
        shortUploads + unclassifiedUploads,
        shortRevs + unclassifiedRevs,
      ),
      long: section(client.quotaLong, client.adjustLong, longUploads, longRevs),
      carousel: section(
        client.quotaCarousel,
        client.adjustCarousel,
        carouselUploads,
        carouselRevs,
      ),
      trial: section(client.quotaTrial, client.adjustTrial, d.trial.uploads, d.trial.revisions),
    };
  };

  app.get<{ Params: { id: string } }>("/clients/:id/quota", async (request, reply) => {
    const client = await prisma.client.findFirst({
      where: { id: request.params.id, agencyId: request.user.agencyId, deletedAt: null },
      select: { id: true },
    });
    if (!client) return reply.status(404).send(NOT_FOUND);
    return await quotaView(client.id);
  });

  app.patch<{
    Params: { id: string };
    Body: { target?: number | null; adjustment?: number; adjustBy?: number; reset?: boolean };
  }>("/clients/:id/quota", async (request, reply) => {
    const body = quotaSchema.parse(request.body ?? {});
    const client = await prisma.client.findFirst({
      where: { id: request.params.id, agencyId: request.user.agencyId, deletedAt: null },
      select: { id: true, adjustShort: true, adjustLong: true, adjustCarousel: true, adjustTrial: true },
    });
    if (!client) return reply.status(404).send(NOT_FOUND);

    const fmt =
      body.format === "long_form" ? "long" : body.format === "carousel" ? "carousel" : body.format === "trial" ? "trial" : "short";
    const targetKey = { short: "quotaShort", long: "quotaLong", carousel: "quotaCarousel", trial: "quotaTrial" }[fmt];
    const adjustKey = { short: "adjustShort", long: "adjustLong", carousel: "adjustCarousel", trial: "adjustTrial" }[fmt];
    const currentAdjust = {
      short: client.adjustShort,
      long: client.adjustLong,
      carousel: client.adjustCarousel,
      trial: client.adjustTrial,
    }[fmt];

    const data: Record<string, number | null | Date> = {};
    // Clearing a target stops tracking that format, so its correction goes
    // with it rather than lingering for the next time it is switched on.
    if (body.target !== undefined) {
      data[targetKey] = body.target;
      if (body.target === null) data[adjustKey] = 0;
    }
    if (body.adjustment !== undefined) data[adjustKey] = body.adjustment;
    if (body.adjustBy !== undefined) {
      const base = (data[adjustKey] as number | undefined) ?? currentAdjust;
      const before = await quotaView(client.id);
      const uploads = before ? before[fmt].uploads : 0;
      // Never let the correction push the count below zero: without this the
      // adjustment keeps sinking while the displayed total sits at 0, and
      // clicking plus appears to do nothing until the debt is repaid.
      data[adjustKey] = Math.max(-uploads, base + body.adjustBy);
    }
    // A new period restarts every format and drops their corrections.
    if (body.reset) {
      data.quotaResetAt = new Date();
      data.adjustShort = 0;
      data.adjustLong = 0;
      data.adjustCarousel = 0;
      data.adjustTrial = 0;
    }

    await prisma.client.update({ where: { id: client.id }, data });
    return await quotaView(client.id);
  });

  /**
   * Pull whole YouTube catalogues for a client's connected channels, then
   * drop the cached posts so the next read sees them.
   *
   * The sync itself lives in ../analytics/youtubeSync because the report
   * refresh needs exactly the same pull: a report reads these rows through
   * buildMergedPosts, so its numbers are only as current as this.
   */
  const syncYouTubeForClient = async (
    clientId: string,
    accounts: Array<{ id: string; handle: string }>,
  ): Promise<YouTubeSyncResult[]> => {
    const results = await syncYouTubeCatalogue(
      { prisma, youtube, logError: (err, msg) => app.log.error({ err }, msg) },
      accounts,
    );
    postsCache.delete(clientId);
    return results;
  };

  /**
   * Pull a client's whole YouTube catalogue straight from YouTube.
   *
   * The publishing provider only keeps a recent window, so all-time
   * rankings need the platform itself. Rows are upserted, which also
   * refreshes view counts on later syncs.
   */
  app.post<{ Params: { id: string } }>(
    "/clients/:id/external/youtube/sync",
    async (request, reply) => {
      if (!youtube) {
        return reply.status(503).send({
          error: "YOUTUBE_API_KEY is not set; add it to .env to read lifetime YouTube history",
        });
      }
      const client = await prisma.client.findFirst({
        where: { id: request.params.id, agencyId: request.user.agencyId, deletedAt: null },
        include: {
          socialAccounts: { where: { deletedAt: null, platform: "youtube" } },
        },
      });
      if (!client) return reply.status(404).send(NOT_FOUND);
      if (!client.socialAccounts.length) {
        return reply.status(400).send({ error: "no YouTube account connected for this client" });
      }

      const results = await syncYouTubeForClient(client.id, client.socialAccounts);
      return { results };
    },
  );

  /**
   * The client's stored YouTube catalogue, for the schedule modal's
   * related-video picker. Reads the rolling store only; no live call, so
   * it is fast and works offline from YouTube.
   */
  app.get<{ Params: { id: string } }>(
    "/clients/:id/external/youtube/videos",
    async (request, reply) => {
      const client = await prisma.client.findFirst({
        where: { id: request.params.id, agencyId: request.user.agencyId, deletedAt: null },
        select: { id: true },
      });
      if (!client) return reply.status(404).send(NOT_FOUND);
      const videos = await prisma.externalVideo.findMany({
        where: {
          platform: "youtube",
          socialAccount: { clientId: client.id, deletedAt: null },
        },
        select: {
          platformVideoId: true,
          title: true,
          thumbnailUrl: true,
          url: true,
          publishedAt: true,
          views: true,
        },
        orderBy: { publishedAt: "desc" },
      });
      return { videos };
    },
  );

  /**
   * The channel's public playlists for the schedule modal dropdown. An
   * unconfigured provider, a missing account, or a failed fetch degrades
   * to an empty list, because scheduling must never depend on this.
   */
  app.get<{ Params: { id: string } }>(
    "/clients/:id/external/youtube/playlists",
    async (request, reply) => {
      const client = await prisma.client.findFirst({
        where: { id: request.params.id, agencyId: request.user.agencyId, deletedAt: null },
        include: {
          socialAccounts: { where: { deletedAt: null, platform: "youtube" } },
        },
      });
      if (!client) return reply.status(404).send(NOT_FOUND);
      const handle = client.socialAccounts[0]?.handle;
      if (!youtube || !handle) return { playlists: [] };
      try {
        return { playlists: await youtube.listPlaylists(handle) };
      } catch (error) {
        request.log.error({ err: error }, "youtube playlists fetch failed");
        return { playlists: [] };
      }
    },
  );

  /** Provider post list per client, cached briefly across brand switches. */
  const postsCache = new Map<string, { at: number; posts: unknown[] }>();
  const POSTS_TTL_MS = 5 * 60 * 1000;

  /**
   * Force-refresh everything for one client: drop the cached post list and
   * run a provider ingest now rather than waiting for the daily job, so the
   * newest uploads and numbers show up on demand.
   */
  app.post<{ Params: { id: string } }>(
    "/clients/:id/analytics/refresh",
    async (request, reply) => {
      const client = await prisma.client.findFirst({
        where: { id: request.params.id, agencyId: request.user.agencyId, deletedAt: null },
        include: {
          socialAccounts: { where: { deletedAt: null, platform: "youtube" } },
        },
      });
      if (!client) return reply.status(404).send(NOT_FOUND);

      // Clearing the cache is what makes the next posts fetch hit the
      // provider live, so newest uploads and view counts are current
      // immediately. The queued ingest refreshes follower snapshots and
      // per-day history right behind it.
      postsCache.delete(client.id);
      await enqueue("analytics", {});

      // Lifetime YouTube counts move too, so refresh them in the same
      // action rather than leaving a stale catalogue behind a fresh window.
      const youtubeResults = await syncYouTubeForClient(client.id, client.socialAccounts);

      return {
        ok: true,
        refreshedAt: new Date().toISOString(),
        youtube: youtubeResults,
      };
    },
  );

  /**
   * Live per-post analytics for the Analytics screen: every provider post
   * (including pre-existing platform content) belonging to this client's
   * profile, with title, thumbnail, publish date, and metrics. Cached
   * briefly so brand switches don't hammer the provider. The merge lives
   * in buildMergedPosts, shared with the client reports, so the screen
   * and a PDF can never disagree.
   */
  app.get<{ Params: { id: string } }>(
    "/clients/:id/analytics/posts",
    async (request, reply) => {
      const client = await prisma.client.findFirst({
        where: { id: request.params.id, agencyId: request.user.agencyId, deletedAt: null },
        select: { id: true },
      });
      if (!client) return reply.status(404).send(NOT_FOUND);

      const cached = postsCache.get(client.id);
      if (cached && Date.now() - cached.at < POSTS_TTL_MS) return { posts: cached.posts };

      const posts = await buildMergedPosts(
        { prisma: prisma as never, zernio, log: request.log },
        client.id,
        request.user.agencyId,
      );
      if (!posts) return reply.status(404).send(NOT_FOUND);

      postsCache.set(client.id, { at: Date.now(), posts });
      return { posts };
    },
  );

  /** Branded PDF report written to storage; the app opens it externally. */
  app.post<{ Params: { id: string } }>("/clients/:id/report", async (request, reply) => {
    const data = await buildAnalytics(request.params.id, request.user.agencyId);
    if (!data) return reply.status(404).send(NOT_FOUND);

    const stamp = new Date().toISOString().slice(0, 10);
    const relPath = `${data.client.id}/reports/toreroflow-report-${stamp}.pdf`;
    const absPath = nodePath.join(env.STORAGE_DIR, relPath);
    await fsp.mkdir(nodePath.dirname(absPath), { recursive: true });

    const fmt = (n: number | null): string =>
      n == null
        ? "-"
        : n >= 1_000_000
          ? `${(n / 1_000_000).toFixed(2)}M`
          : n >= 1_000
            ? `${(n / 1_000).toFixed(1)}K`
            : `${Math.round(n * 10) / 10}`;

    await new Promise<void>((resolve, reject) => {
      const doc = new PDFDocument({ size: "LETTER", margin: 48 });
      const out = createWriteStream(absPath);
      out.on("finish", () => resolve());
      out.on("error", reject);
      doc.pipe(out);

      const violet = "#8b7bff";
      const ink = "#1b1c33";
      const soft = "#6b6e8f";
      const logo = nodePath.join(env.REPO_ROOT, "design", "app-icon-1024.png");
      try {
        doc.image(logo, 48, 44, { width: 44 });
      } catch {
        // logo missing: header text still renders
      }
      doc.fillColor(violet).fontSize(22).font("Helvetica-Bold").text("Toreroflow", 104, 48);
      doc.fillColor(soft).fontSize(10).font("Helvetica").text("by Torerone", 104, 74);
      doc
        .fillColor(ink)
        .fontSize(17)
        .font("Helvetica-Bold")
        .text(`${data.client.name} performance report`, 48, 116);
      doc
        .fillColor(soft)
        .fontSize(10)
        .font("Helvetica")
        .text(
          `Generated ${new Date().toLocaleDateString([], { dateStyle: "long" })} · last 30 days`,
          48,
          138,
        );

      const kpis: Array<[string, string]> = [
        ["Views", fmt(data.totals.views)],
        ["Reach", fmt(data.totals.reach)],
        ["Followers", fmt(data.totals.followers)],
        [
          "Engagement",
          data.totals.engagementRate == null
            ? "-"
            : `${data.totals.engagementRate.toFixed(1)}%`,
        ],
        [
          "Avg watch",
          data.totals.avgWatchSec == null ? "-" : `${data.totals.avgWatchSec.toFixed(1)}s`,
        ],
        ["Likes", fmt(data.totals.likes)],
      ];
      const boxW = 82;
      kpis.forEach(([label, value], i) => {
        const x = 48 + i * (boxW + 8);
        doc.roundedRect(x, 168, boxW, 56, 8).fillAndStroke("#f3f2fc", "#e2e0f5");
        doc.fillColor(soft).fontSize(8).font("Helvetica").text(label.toUpperCase(), x, 178, {
          width: boxW,
          align: "center",
        });
        doc.fillColor(ink).fontSize(15).font("Helvetica-Bold").text(value, x, 192, {
          width: boxW,
          align: "center",
        });
      });

      let y = 258;
      doc.fillColor(ink).fontSize(13).font("Helvetica-Bold").text("Connected platforms", 48, y);
      y += 22;
      doc.fillColor(soft).fontSize(9).font("Helvetica");
      doc.text("PLATFORM", 48, y);
      doc.text("HANDLE", 170, y);
      doc.text("VIEWS", 330, y, { width: 60, align: "right" });
      doc.text("REACH", 400, y, { width: 60, align: "right" });
      doc.text("FOLLOWERS", 470, y, { width: 80, align: "right" });
      y += 14;
      doc.moveTo(48, y).lineTo(564, y).strokeColor("#e2e0f5").stroke();
      y += 8;
      for (const a of data.accounts) {
        doc.fillColor(ink).fontSize(10).font("Helvetica-Bold").text(
          a.platform[0]!.toUpperCase() + a.platform.slice(1),
          48,
          y,
        );
        doc.fillColor(soft).font("Helvetica").text(`@${a.handle}`, 170, y);
        doc.fillColor(ink).text(fmt(a.latest?.views ?? null), 330, y, { width: 60, align: "right" });
        doc.text(fmt(a.latest?.reach ?? null), 400, y, { width: 60, align: "right" });
        doc.text(fmt(a.latest?.followers ?? null), 470, y, { width: 80, align: "right" });
        y += 20;
      }
      if (!data.hasData) {
        y += 10;
        doc
          .fillColor(soft)
          .fontSize(10)
          .text(
            "Metrics ingestion has just been enabled; numbers appear after the first daily pull.",
            48,
            y,
          );
      }

      doc
        .fontSize(8)
        .fillColor(soft)
        .text("Toreroflow · automated social publishing & analytics", 48, 730);
      doc.end();
    });

    return reply.status(201).send({ url: fileLink(relPath) });
  });

  /** The stored row in the shape the app reads. */
  const insightView = (row: {
    status: string;
    suggestions: unknown;
    storageKey: string | null;
    error: string | null;
    requestedAt: Date;
    completedAt: Date | null;
  }) => ({
    status: row.status,
    suggestions: (row.suggestions ?? null) as
      | Array<{ title: string; detail: string; category: string }>
      | null,
    // The file name is fixed so regenerating overwrites in place, which means
    // a viewer would happily show the previous plan from cache. The stamp
    // changes every run, so it never can.
    url: row.storageKey
      ? fileLinkVersioned(row.storageKey, row.completedAt?.getTime() ?? row.requestedAt.getTime())
      : null,
    error: row.error,
    requestedAt: row.requestedAt,
    completedAt: row.completedAt,
  });

  /**
   * Start a "what to do next" run.
   *
   * The model call and the PDF render happen on the worker's `insights`
   * queue, so this returns as soon as the row is marked running: the
   * operator asked not to be held at the screen while it thinks.
   *
   * The key check stays here rather than moving to the worker, because a
   * missing key can be answered instantly and the message is the fix.
   */
  app.post<{ Params: { id: string } }>(
    "/clients/:id/suggestions",
    async (request, reply) => {
      if (!hasAnthropicKey) {
        return reply.status(503).send({
          error: "suggestions unavailable",
          detail:
            "Set ANTHROPIC_API_KEY in the repo root .env and restart the API to enable AI suggestions.",
        });
      }

      const client = await prisma.client.findFirst({
        where: {
          id: request.params.id,
          agencyId: request.user.agencyId,
          deletedAt: null,
        },
        select: { id: true },
      });
      if (!client) return reply.status(404).send(NOT_FOUND);

      // A second press while one is in flight returns the run already going.
      // Without this an impatient double click bills a second model call and
      // races the first one's write.
      const existing = await prisma.clientInsight.findUnique({
        where: { clientId: client.id },
      });
      if (existing && isRunning(existing.status)) {
        return reply.status(202).send(insightView(existing));
      }

      const row = await prisma.clientInsight.upsert({
        where: { clientId: client.id },
        create: { clientId: client.id, status: "running" },
        update: {
          status: "running",
          error: null,
          requestedAt: new Date(),
          completedAt: null,
        },
      });

      // Keyed on the client, so a second press while one is still queued is
      // dropped, which is the same guard one layer down.
      await enqueue("insights", { clientId: client.id }, { key: client.id });

      return reply.status(202).send(insightView(row));
    },
  );

  /** The current run, or null when this client has never generated one. */
  app.get<{ Params: { id: string } }>(
    "/clients/:id/suggestions",
    async (request, reply) => {
      const client = await prisma.client.findFirst({
        where: {
          id: request.params.id,
          agencyId: request.user.agencyId,
          deletedAt: null,
        },
        select: { id: true },
      });
      if (!client) return reply.status(404).send(NOT_FOUND);

      const row = await prisma.clientInsight.findUnique({
        where: { clientId: client.id },
      });
      return row ? insightView(row) : null;
    },
  );
}
