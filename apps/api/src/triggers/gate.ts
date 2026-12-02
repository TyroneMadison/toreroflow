import type { FastifyReply, FastifyRequest } from "fastify";
import { isOwnBrand, TORERONE_ONLY } from "@toreroflow/core";
import { getPrisma } from "@toreroflow/db";

/**
 * Torerone only (J1, J2). The brand name decides, through the same
 * isOwnBrand the calendar's "posted to X" tick has always used: there is no
 * own-brand flag on a client. Another brand of the caller's agency gets 403
 * with reason "torerone_only"; a brand outside the agency 404, as everywhere.
 *
 * An onRequest hook on the whole plugin, after requireAuth, so a route added
 * later is gated without anyone remembering to. Bots included: Polly acting on
 * another client is refused like anyone.
 */
export async function toreroneOnly(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  if (reply.sent) return;
  const clientId = (request.params as { id?: string } | undefined)?.id;
  if (!clientId) {
    await reply.status(404).send({ error: "client not found" });
    return;
  }
  const client = await getPrisma().client.findFirst({
    where: { id: clientId, agencyId: request.user.agencyId, deletedAt: null },
    select: { name: true },
  });
  if (!client) {
    await reply.status(404).send({ error: "client not found" });
    return;
  }
  if (!isOwnBrand(client.name)) await reply.status(403).send({ error: TORERONE_ONLY, reason: "torerone_only" });
}

/**
 * Platforms only Torerone may use, for routes outside a gated plugin: X
 * (keyword triggers, J1) and LinkedIn (video posts, J2). Connecting one, and
 * scheduling a calendar post to LinkedIn, is 403 torerone_only on any other brand.
 */
export const TORERONE_PLATFORMS = new Set(["x", "linkedin"]);
