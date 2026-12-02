import { getPrisma, Prisma, tagLinkedInPost, upsertExternalVideo, videoTitle } from "@toreroflow/db";
import { isOwnBrand, linkedinMetrics, linkedinSnapshotMetrics, linkedinUrn, matchManualUpload, snapshotHasData, weekOf, type ManualCandidate } from "@toreroflow/core";
import { ZernioError, type PlatformEntry, type ZernioProvider } from "@toreroflow/publishers";

/**
 * LinkedIn (J2, Torerone only): videos Tyrone posts by hand, and per-video
 * numbers for every LinkedIn post Toreroflow knows. Every other brand is
 * skipped before anything is read.
 */

const WINDOW_MS = 7 * 86_400_000;

/** Torerone's LinkedIn accounts Toreroflow can reach through Zernio. */
async function ownLinkedInAccounts() {
  const rows = await getPrisma().socialAccount.findMany({
    where: { platform: "linkedin", deletedAt: null, status: "connected", providerAccountId: { not: null }, tokensEncrypted: "provider:zernio" },
    select: { id: true, clientId: true, providerAccountId: true, client: { select: { name: true } } },
  });
  return rows.filter((a) => isOwnBrand(a.client.name));
}

/**
 * Posts made outside Toreroflow, matched to calendar videos.
 *
 * Reads Zernio's list of posts made outside it for each account (GET
 * /v1/posts?source=external). For a LinkedIn personal profile that list is
 * empty: "LinkedIn has no listing API for personal profiles" (Zernio). So
 * today this finds nothing for Tyrone, and the calendar post details take the
 * link instead; it starts working the day Zernio lists them. Each new video
 * post that Toreroflow did not publish is matched (matchManualUpload): a sure
 * match is tagged on its video, a close call waits as needs_confirm, nothing
 * near is left alone (and looked at again next pass, in case its video is
 * scheduled later). One row per LinkedIn post, so it is never handled twice.
 */
export async function detectLinkedInUploads(
  zernio: Pick<ZernioProvider, "externalPosts"> | null,
): Promise<{ seen: number; matched: number; confirm: number }> {
  const out = { seen: 0, matched: 0, confirm: 0 };
  if (!zernio) return out;
  const prisma = getPrisma();
  for (const acc of await ownLinkedInAccounts()) {
    let posts;
    try {
      posts = await zernio.externalPosts(acc.providerAccountId!, 50);
    } catch (e) {
      console.error(`[linkedin] could not list posts: ${e instanceof Error ? e.message : e}`);
      continue;
    }
    for (const p of posts) {
      if (p.platform !== "linkedin" || (p.mediaType && p.mediaType !== "video")) continue;
      const known = await prisma.linkedInManualPost.findUnique({
        where: { socialAccountId_linkedinPostId: { socialAccountId: acc.id, linkedinPostId: p.platformPostId } },
        select: { id: true },
      });
      if (known) continue;
      // Ours: Toreroflow published it, and the publish confirmation already stored it.
      const ours = await prisma.postTarget.findFirst({ where: { socialAccountId: acc.id, platformPostId: p.platformPostId }, select: { id: true } });
      if (ours) continue;
      out.seen++;
      const postedAt = p.publishedAt ? new Date(p.publishedAt) : new Date();
      const from = new Date(postedAt.getTime() - WINDOW_MS);
      const to = new Date(postedAt.getTime() + WINDOW_MS);
      const calendar = await prisma.post.findMany({
        where: {
          clientId: acc.clientId,
          deletedAt: null,
          targets: { some: { OR: [{ scheduledAt: { gte: from, lte: to } }, { publishedAt: { gte: from, lte: to } }] } },
        },
        select: {
          id: true,
          mediaAsset: { select: { draftCopy: true, originalName: true, durationSec: true, kind: true } },
          targets: { select: { caption: true, scheduledAt: true, publishedAt: true, socialAccountId: true, status: true, platformPostId: true } },
        },
        take: 100,
      });
      const candidates: ManualCandidate[] = calendar
        // A video already on LinkedIn, or on its way there from Toreroflow, is not a candidate.
        .filter((c) => c.mediaAsset?.kind !== "carousel" && !c.targets.some((t) => t.socialAccountId === acc.id && (t.platformPostId || t.status === "scheduled" || t.status === "publishing")))
        .map((c) => ({
          postId: c.id,
          title: videoTitle(c.mediaAsset),
          text: c.targets.map((t) => t.caption ?? "").join(" "),
          at: c.targets.map((t) => t.publishedAt ?? t.scheduledAt).filter((d): d is Date => !!d).sort((a, b) => a.getTime() - b.getTime())[0] ?? null,
          durationSec: c.mediaAsset?.durationSec ?? null,
        }));
      const m = matchManualUpload({ content: p.content, postedAt, durationSec: p.durationSec }, candidates);
      if (m.status === "none") continue;
      let status: string = m.status;
      let postTargetId: string | null = null;
      if (m.status === "matched") {
        const tag = await tagLinkedInPost(prisma, { clientId: acc.clientId, socialAccountId: acc.id, calendarPostId: m.postId!, linkedinPostId: p.platformPostId, url: p.url, postedAt });
        if (tag.ok) postTargetId = tag.targetId;
        else status = "needs_confirm"; // Could not tag it after all: Tyrone decides.
      }
      try {
        await prisma.linkedInManualPost.create({
          data: {
            clientId: acc.clientId,
            socialAccountId: acc.id,
            linkedinPostId: p.platformPostId,
            url: p.url,
            content: p.content?.slice(0, 2000) ?? null,
            postedAt,
            durationSec: p.durationSec,
            status,
            calendarPostId: status === "matched" ? m.postId : null,
            postTargetId,
            score: m.score,
            candidates: m.candidates as unknown as Prisma.InputJsonValue,
          },
        });
      } catch (e) {
        if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") continue; // Another pass got it first.
        throw e;
      }
      if (status === "matched") out.matched++;
      else out.confirm++;
    }
  }
  if (out.matched || out.confirm) console.log(`[linkedin] posts made by hand: ${out.seen} new, ${out.matched} tagged, ${out.confirm} waiting for a confirm`);
  return out;
}

/** Most posts read per account per pass: Zernio allows 120 account reads an hour. */
const MAX_READS = 100;
const YEAR_MS = 365 * 86_400_000;

/**
 * Per-video LinkedIn numbers, on the daily analytics beat (after the general
 * provider pull, like the YouTube sync). For each LinkedIn post on a calendar
 * video (published by Toreroflow or tagged as made by hand), LinkedIn's own
 * figures through Zernio (linkedin-post-analytics): one PostMetric per post per
 * day for the calendar, and the stored video row Measure and the monthly
 * report read (the only writer of LinkedIn rows, see mapProviderEntry).
 */
export async function syncLinkedInAnalytics(
  zernio: Pick<ZernioProvider, "linkedinPostAnalytics"> | null,
  now = new Date(),
): Promise<{ read: number; failed: number }> {
  const out = { read: 0, failed: 0 };
  if (!zernio) return out;
  const prisma = getPrisma();
  const todayStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  for (const acc of await ownLinkedInAccounts()) {
    const targets = await prisma.postTarget.findMany({
      where: { socialAccountId: acc.id, status: "posted", platformPostId: { not: null }, publishedAt: { gte: new Date(now.getTime() - YEAR_MS) } },
      orderBy: { publishedAt: "desc" },
      take: MAX_READS,
      select: { id: true, platformPostId: true, remoteUrl: true, publishedAt: true, post: { select: { mediaAsset: { select: { draftCopy: true, originalName: true, durationSec: true } } } } },
    });
    for (const t of targets) {
      const urn = linkedinUrn(t.platformPostId, t.remoteUrl);
      if (!urn) continue;
      let res;
      try {
        res = await zernio.linkedinPostAnalytics(acc.providerAccountId!, urn);
      } catch (e) {
        out.failed++;
        console.error(`[linkedin] numbers for ${urn} failed: ${e instanceof Error ? e.message : e}`);
        // A missing grant or no analytics access applies to every post on the account.
        if (e instanceof ZernioError && (e.status === 402 || e.status === 403)) break;
        continue;
      }
      const m = linkedinMetrics(res.analytics);
      const day = { views: m.views, likes: m.likes, comments: m.comments, shares: m.shares, saves: m.saves };
      const today = await prisma.postMetric.findFirst({ where: { postTargetId: t.id, capturedAt: { gte: todayStart } }, select: { id: true } });
      if (today) await prisma.postMetric.update({ where: { id: today.id }, data: { ...day, capturedAt: now } });
      else await prisma.postMetric.create({ data: { postTargetId: t.id, capturedAt: now, ...day } });
      const updated = res.lastUpdated ? new Date(res.lastUpdated) : null;
      await upsertExternalVideo(
        prisma,
        {
          socialAccountId: acc.id,
          platform: "linkedin",
          platformVideoId: t.platformPostId!,
          mediaType: "video",
          title: videoTitle(t.post.mediaAsset),
          thumbnailUrl: null,
          url: t.remoteUrl,
          publishedAt: t.publishedAt ?? now,
          ...m,
          metricsUpdatedAt: updated && !Number.isNaN(updated.getTime()) ? updated : null,
          source: "zernio",
          durationSec: t.post.mediaAsset?.durationSec ?? null,
        },
        now,
      );
      out.read++;
    }
  }
  if (out.read || out.failed) console.log(`[linkedin] numbers read for ${out.read} posts, ${out.failed} failed`);
  return out;
}

// ---------------------------------------------------------------------------
// L3 (Torerone only)
// ---------------------------------------------------------------------------

/**
 * LinkedIn's post id and link from Zernio's answer to the upload (item 21).
 * With publishNow a post that went up carries both already, so the target
 * keeps its urn from the upload itself; the confirm pass still fills it in
 * when the answer did not have it yet.
 */
export function uploadIds(platforms: readonly PlatformEntry[] | undefined, providerAccountId: string | null): { platformPostId: string; remoteUrl?: string } | null {
  const li = (platforms ?? []).filter((p) => p.platform === "linkedin" && p.platformPostId);
  const mine = li.length > 1 ? li.find((p) => p.accountId === providerAccountId) : li[0];
  if (!mine?.platformPostId) return null;
  return { platformPostId: mine.platformPostId, ...(mine.url ? { remoteUrl: mine.url } : {}) };
}

/** Most snapshot reads per account per run (Zernio allows 120 account reads an hour; the daily sync runs at another hour). */
const SNAPSHOT_MAX = 100;

/**
 * The weekly LinkedIn snapshot (item 21): every LinkedIn post on a calendar
 * video (published by Toreroflow or tagged as made by hand) gets one row per
 * week with LinkedIn's numbers, kept for good. LinkedIn's API only answers
 * for recent posts, so these rows are what Measure and the monthly report
 * fall back to for older months.
 *
 * Idempotent per week (one row per post per Monday, unique in the database),
 * so the boot run that backfills on deploy and the Monday cron can both run
 * in the same week. A read that comes back empty never buries numbers already
 * kept: it is skipped when the post has a snapshot with numbers. Torerone
 * only: other brands' accounts are never read.
 */
export async function snapshotLinkedInMetrics(
  zernio: Pick<ZernioProvider, "linkedinPostAnalytics"> | null,
  now = new Date(),
): Promise<{ taken: number; kept: number; skipped: number; failed: number }> {
  const out = { taken: 0, kept: 0, skipped: 0, failed: 0 };
  if (!zernio) return out;
  const prisma = getPrisma();
  const week = weekOf(now);
  for (const acc of await ownLinkedInAccounts()) {
    const targets = await prisma.postTarget.findMany({
      where: { socialAccountId: acc.id, status: "posted", platformPostId: { not: null } },
      orderBy: { publishedAt: "desc" },
      take: SNAPSHOT_MAX,
      select: { id: true, platformPostId: true, remoteUrl: true, publishedAt: true, post: { select: { mediaAsset: { select: { draftCopy: true, originalName: true } } } } },
    });
    const done = new Set(
      (await prisma.linkedInMetricSnapshot.findMany({ where: { socialAccountId: acc.id, weekOf: week }, select: { postTargetId: true } })).map((r) => r.postTargetId),
    );
    for (const t of targets) {
      if (done.has(t.id)) {
        out.skipped++;
        continue;
      }
      const urn = linkedinUrn(t.platformPostId, t.remoteUrl);
      if (!urn) continue;
      let res;
      try {
        res = await zernio.linkedinPostAnalytics(acc.providerAccountId!, urn);
      } catch (e) {
        out.failed++;
        console.error(`[linkedin] snapshot of ${urn} failed: ${e instanceof Error ? e.message : e}`);
        if (e instanceof ZernioError && (e.status === 402 || e.status === 403)) break;
        continue;
      }
      const m = linkedinSnapshotMetrics(res.analytics);
      if (!snapshotHasData(m)) {
        const last = await prisma.linkedInMetricSnapshot.findFirst({ where: { postTargetId: t.id }, orderBy: { capturedAt: "desc" } });
        if (last && snapshotHasData(last)) {
          out.kept++;
          continue;
        }
      }
      try {
        await prisma.linkedInMetricSnapshot.create({
          data: {
            clientId: acc.clientId,
            socialAccountId: acc.id,
            postTargetId: t.id,
            platformPostId: t.platformPostId!,
            postUrn: urn,
            title: videoTitle(t.post.mediaAsset),
            url: t.remoteUrl,
            publishedAt: t.publishedAt,
            weekOf: week,
            capturedAt: now,
            ...m,
            metrics: (res.analytics ?? {}) as Prisma.InputJsonValue,
          },
        });
        out.taken++;
      } catch (e) {
        if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") {
          out.skipped++; // Another run took this week's first.
          continue;
        }
        throw e;
      }
    }
  }
  if (out.taken || out.kept || out.failed) console.log(`[linkedin] weekly snapshot: ${out.taken} taken, ${out.kept} kept from earlier, ${out.skipped} already this week, ${out.failed} failed`);
  return out;
}
