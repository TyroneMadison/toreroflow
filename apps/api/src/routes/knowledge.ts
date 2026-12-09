import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { getPrisma } from "@toreroflow/db";
import { requireAuth } from "../plugins/requireAuth";

/**
 * The knowledge base: a brand's notes (offers, objections, the questions
 * customers ask). Studio's Ideas, Brainstorm, Analyze, the insights game plan
 * and Super generate read them through groundingFor in @toreroflow/db; this is
 * where they are listed, added and deleted (Create > Knowledge base).
 */

const noteSchema = z.object({
  title: z.string().min(1).max(160),
  body: z.string().min(1).max(20_000),
});

export async function knowledgeRoutes(app: FastifyInstance): Promise<void> {
  const prisma = getPrisma();

  app.addHook("onRequest", requireAuth);

  /** Confirms the client belongs to the operator's workspace before anything else. */
  const ownedClient = async (clientId: string, agencyId: string) =>
    prisma.client.findFirst({
      where: { id: clientId, agencyId, deletedAt: null },
      select: { id: true, name: true },
    });

  /* ---- the knowledge base ---- */

  app.get<{ Params: { clientId: string } }>(
    "/clients/:clientId/knowledge",
    async (request, reply) => {
      const client = await ownedClient(request.params.clientId, request.user.agencyId);
      if (!client) return reply.status(404).send({ error: "brand not found" });
      return prisma.knowledgeNote.findMany({
        where: { clientId: client.id },
        orderBy: { createdAt: "desc" },
      });
    },
  );

  app.post<{ Params: { clientId: string } }>(
    "/clients/:clientId/knowledge",
    async (request, reply) => {
      const client = await ownedClient(request.params.clientId, request.user.agencyId);
      if (!client) return reply.status(404).send({ error: "brand not found" });
      const parsed = noteSchema.safeParse(request.body ?? {});
      if (!parsed.success) {
        return reply.status(400).send({
          error: "that note could not be saved",
          detail: parsed.error.issues[0]?.message ?? "A note needs a title and something in it.",
        });
      }
      return reply.status(201).send(
        await prisma.knowledgeNote.create({
          data: { clientId: client.id, ...parsed.data },
        }),
      );
    },
  );

  app.delete<{ Params: { clientId: string; noteId: string } }>(
    "/clients/:clientId/knowledge/:noteId",
    async (request, reply) => {
      const client = await ownedClient(request.params.clientId, request.user.agencyId);
      if (!client) return reply.status(404).send({ error: "brand not found" });
      const { count } = await prisma.knowledgeNote.deleteMany({
        where: { id: request.params.noteId, clientId: client.id },
      });
      if (!count) return reply.status(404).send({ error: "note not found" });
      return { ok: true };
    },
  );
}
