import type { PrismaClient } from "@prisma/client";
import {
  bindStateOf,
  formLinkUrl,
  isOwnBrand,
  LANDING_BASE_DEFAULT,
  linkTarget,
  type LinkedVideo,
} from "@toreroflow/core";

/**
 * Keyword triggers linked to calendar videos (J1), the part the API and the
 * worker share: resolving a rule's link to its published post (the platform's
 * own post id), the linked video for {video_title} / {video_link}, and the
 * landing page form link for {form_link}.
 *
 * Torerone only. Every entry point here checks the rule's brand with
 * isOwnBrand and does nothing for any other brand, so neither the API nor the
 * worker can run these for another client even by mistake.
 */

/** What this needs from the Zernio provider. Structural, so packages/db does not depend on publishers. */
export interface TriggerZernio {
  postStatus(remotePostId: string): Promise<{
    platforms: Array<{ platform: string; accountId: string | null; platformPostId?: string | null; url: string | null }>;
  }>;
}

type Db = PrismaClient;

/** Zernio calls X "twitter". */
const zernioName = (p: string) => (p === "x" ? "twitter" : p);
const msg = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 300);

/** The calendar video's name, the way the calendar and queue name it. */
export function videoTitle(asset: { draftCopy?: unknown; originalName?: string | null } | null | undefined): string {
  const d = (asset?.draftCopy ?? null) as { name?: unknown; title?: unknown; hook?: unknown } | null;
  for (const v of [d?.name, d?.title, d?.hook]) if (typeof v === "string" && v.trim()) return v.trim();
  return asset?.originalName ?? "Video";
}

/**
 * The landing page slug for a calendar post, from K1's per-video landing pages
 * (model landingPage: slug, calendarPostId, enabled) once that model exists in
 * this build. Until then, and for a post without an enabled page, null: the
 * screen says "Landing page not created yet" and nothing links anywhere.
 * ponytail: one dynamic lookup instead of a hard dependency on a table that is
 * not merged yet; replace with a typed query once K1 is on main.
 */
export async function landingSlugFor(prisma: Db, postId: string | null | undefined): Promise<string | null> {
  if (!postId) return null;
  const pages = (prisma as unknown as { landingPage?: { findFirst(args: unknown): Promise<{ slug?: string } | null> } }).landingPage;
  if (!pages?.findFirst) return null;
  try {
    const row = await pages.findFirst({ where: { calendarPostId: postId, enabled: true }, select: { slug: true } });
    return typeof row?.slug === "string" ? row.slug : null;
  } catch {
    return null;
  }
}

export const landingBase = (): string => process.env.LANDING_PAGE_BASE_URL || LANDING_BASE_DEFAULT;

/** The tracked form link a rule's DM or reply carries, or null without a landing page. */
export async function formLinkFor(prisma: Db, rule: { linkedPostId: string | null; platform: string; delivery: string }, keyword: string | null): Promise<string | null> {
  const slug = await landingSlugFor(prisma, rule.linkedPostId);
  return formLinkUrl(landingBase(), slug, { keyword, platform: rule.platform, medium: rule.delivery === "reply" ? "comment" : "dm" });
}

/** The linked video for {video_title} and {video_link}. */
export async function linkedVideoFor(prisma: Db, rule: { linkedPostId: string | null; boundUrl: string | null }): Promise<LinkedVideo | null> {
  if (!rule.linkedPostId) return null;
  const post = await prisma.post.findUnique({ where: { id: rule.linkedPostId }, select: { mediaAsset: { select: { draftCopy: true, originalName: true } } } });
  return post ? { title: videoTitle(post.mediaAsset), link: rule.boundUrl ?? "" } : null;
}

async function loadRule(prisma: Db, id: string) {
  return prisma.dmAutomation.findUnique({
    where: { id },
    include: {
      client: { select: { name: true, providerProfileId: true } },
      socialAccount: { select: { providerAccountId: true, handle: true } },
      linkedPost: { select: { deletedAt: true, targets: true } },
    },
  });
}

/**
 * Where a linked rule stands now: bound once its video is up on the rule's
 * platform (the platform's own post id, from the target or the provider),
 * waiting otherwise. Unlinked rules are cleared. From then on the worker reads
 * the bound post's comments.
 */
export async function resolveBind(prisma: Db, zernio: TriggerZernio | null, ruleId: string): Promise<void> {
  const r = await loadRule(prisma, ruleId);
  if (!r || !isOwnBrand(r.client.name)) return;
  if (!r.linkedPostId || !r.linkedPost || r.linkedPost.deletedAt) {
    await prisma.dmAutomation.update({ where: { id: r.id }, data: { linkedPostId: null, bindStatus: null, boundPostId: null, boundUrl: null, bindError: null } });
  } else {
    const lt = linkTarget({ socialAccountId: r.socialAccountId, platform: r.platform, handle: r.socialAccount.handle }, r.linkedPost.targets);
    if (!lt.ok && r.platform === "x") {
      // X is not on the calendar: the rule keeps the video (its title and form link) and answers any X post.
      await prisma.dmAutomation.update({ where: { id: r.id }, data: { bindStatus: null, boundPostId: null, boundUrl: null, bindError: null } });
    } else if (!lt.ok) {
      await prisma.dmAutomation.update({ where: { id: r.id }, data: { bindStatus: "waiting", boundPostId: null, boundUrl: null, bindError: lt.reason } });
    } else {
      const t = lt.target;
      let ppid = t.platformPostId;
      let url = t.remoteUrl;
      if (!ppid && t.status === "posted" && t.remotePostId && zernio) {
        try {
          const st = await zernio.postStatus(t.remotePostId);
          const same = st.platforms.filter((e) => e.platform === zernioName(t.platform));
          const entry = same.length <= 1 ? same[0] : same.find((e) => e.accountId === r.socialAccount.providerAccountId);
          ppid = entry?.platformPostId ?? null;
          url = url ?? entry?.url ?? null;
          if (ppid) await prisma.postTarget.update({ where: { id: t.id }, data: { platformPostId: ppid, ...(url && !t.remoteUrl ? { remoteUrl: url } : {}) } });
        } catch {
          // A failed lookup is not a failed bind: it stays waiting and the worker tries again.
        }
      }
      const s = bindStateOf({ status: t.status, platform: t.platform, remoteUrl: url }, ppid);
      await prisma.dmAutomation.update({ where: { id: r.id }, data: s });
    }
  }
}

/** A target just published: bind the rules linked to its calendar video on that account. */
export async function bindPostTarget(prisma: Db, zernio: TriggerZernio | null, targetId: string): Promise<number> {
  const t = await prisma.postTarget.findUnique({ where: { id: targetId }, select: { postId: true, socialAccountId: true } });
  if (!t) return 0;
  const rules = await prisma.dmAutomation.findMany({
    where: { linkedPostId: t.postId, socialAccountId: t.socialAccountId, deletedAt: null, bindStatus: { not: "bound" } },
    select: { id: true, client: { select: { name: true } } },
  });
  let n = 0;
  for (const r of rules) {
    if (!isOwnBrand(r.client.name)) continue;
    await resolveBind(prisma, zernio, r.id);
    n++;
  }
  return n;
}

/** The worker's sweep: every waiting rule whose video may have gone up by another road. */
export async function rebindWaiting(prisma: Db, zernio: TriggerZernio | null, limit = 50): Promise<number> {
  const rules = await prisma.dmAutomation.findMany({
    where: { bindStatus: "waiting", deletedAt: null },
    select: { id: true, client: { select: { name: true } } },
    take: limit,
  });
  let n = 0;
  for (const r of rules) {
    if (!isOwnBrand(r.client.name)) continue;
    await resolveBind(prisma, zernio, r.id);
    n++;
  }
  return n;
}
