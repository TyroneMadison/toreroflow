import type { FastifyInstance, FastifyRequest } from "fastify";
import { getPrisma } from "@toreroflow/db";
import { botZernioKey, ZernioProvider } from "@toreroflow/publishers";
import { env } from "../env";
import { requireAuth } from "../plugins/requireAuth";

/**
 * The same Instagram publishing allowance the long-form checks show, for an
 * account rather than a video, so the composer can show it before anything
 * is uploaded. Informational: null when the provider cannot say.
 */
export async function instagramLimitRoutes(app: FastifyInstance): Promise<void> {
  const prisma = getPrisma();
  app.addHook("onRequest", requireAuth);

  /** The bot's own key when it has one, the agency key otherwise. */
  const providerFor = (request: FastifyRequest): ZernioProvider | null => {
    if (env.PUBLISH_PROVIDER !== "zernio") return null;
    const own = request.user.role === "bot" ? botZernioKey(request.user.bot, process.env) : null;
    const key = own ?? env.PUBLISH_PROVIDER_API_KEY;
    return key ? new ZernioProvider(key) : null;
  };

  app.get<{ Params: { id: string }; Querystring: { accountId?: string } }>(
    "/clients/:id/instagram-limit",
    async (request, reply) => {
      const client = await prisma.client.findFirst({
        where: { id: request.params.id, agencyId: request.user.agencyId, deletedAt: null },
        include: {
          socialAccounts: {
            where: { deletedAt: null, tokensEncrypted: "provider:zernio" },
            select: { id: true, platform: true, handle: true, providerAccountId: true },
          },
        },
      });
      if (!client) return reply.status(404).send({ error: "client not found" });
      const account = client.socialAccounts.find(
        (a) => a.platform === "instagram" && (!request.query.accountId || a.id === request.query.accountId),
      );
      const zernio = providerFor(request);
      if (!zernio || !account?.providerAccountId) return { limit: null };
      const limit = await zernio.instagramPublishingLimit(account.providerAccountId).catch(() => null);
      return { limit, accountId: account.id };
    },
  );
}
