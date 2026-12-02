import type { FastifyInstance } from "fastify";
import { getPrisma } from "@toreroflow/db";
import { fileLink } from "../files/link";
import { requireAuth } from "../plugins/requireAuth";
import { toreroneOnly } from "../triggers/gate";

/**
 * Measure's lead funnel (L3, item 22, Torerone only): per landing page video,
 * the keys of its platform posts, its landing page visits and its leads. The
 * screen joins the keys to the posts it already shows (core funnelViews), so
 * the funnel's views are Measure's own numbers, never a second read.
 *
 * Read only. Behind toreroneOnly like every Workflows feature: 403
 * torerone_only for any other brand, bots included.
 */
export interface FunnelPage {
  pageId: string;
  slug: string;
  title: string;
  thumbUrl: string | null;
  calendarPostId: string | null;
  /** "platform:platformPostId" for each of the video's posts that went up. */
  keys: string[];
  visits: number;
  leads: number;
}

export async function measureRoutes(app: FastifyInstance): Promise<void> {
  const prisma = getPrisma();
  app.addHook("onRequest", requireAuth);
  app.addHook("onRequest", toreroneOnly);

  app.get<{ Params: { id: string } }>("/clients/:id/measure/funnel", async (request): Promise<{ pages: FunnelPage[] }> => {
    const pages = await prisma.landingPage.findMany({
      where: { clientId: request.params.id, calendarPostId: { not: null } },
      select: { id: true, slug: true, title: true, thumbKey: true, calendarPostId: true, _count: { select: { leads: true } } },
      orderBy: { createdAt: "desc" },
      take: 500,
    });
    if (!pages.length) return { pages: [] };
    const [visits, targets] = await Promise.all([
      prisma.landingVisit.findMany({ where: { landingPageId: { in: pages.map((p) => p.id) } }, select: { landingPageId: true, count: true } }),
      prisma.postTarget.findMany({
        where: { postId: { in: pages.map((p) => p.calendarPostId!) }, platformPostId: { not: null } },
        select: { postId: true, platform: true, platformPostId: true },
      }),
    ]);
    return {
      pages: pages.map((p) => ({
        pageId: p.id,
        slug: p.slug,
        title: p.title,
        thumbUrl: p.thumbKey ? fileLink(p.thumbKey) : null,
        calendarPostId: p.calendarPostId,
        keys: targets.filter((t) => t.postId === p.calendarPostId).map((t) => `${t.platform}:${t.platformPostId}`),
        visits: visits.filter((v) => v.landingPageId === p.id).reduce((n, v) => n + v.count, 0),
        leads: p._count.leads,
      })),
    };
  });
}
