import type { PrismaClient } from "@prisma/client";
import type { DmAiDoc } from "@toreroflow/core";

/**
 * The knowledge base of the AI Responder, the part the API and the worker
 * share: its rows are KnowledgeFile rows of this scope (Ideas and Studio read
 * "studio" rows only), it never reads these sites, and this is how a reply
 * gets its stored knowledge.
 */
export const KB_SCOPE = "responder";

/** Sites the knowledge base never reads: the brand's private site (rates and ledgers live there). */
export const KB_NEVER_HOSTS: readonly string[] = ["dudrents.biz"];

/**
 * What the AI answers from: every ready row of the brand, newest first, so
 * the corrections are newest first. A row still being read, one that failed
 * and one that needs a look ("review") are left out, and so is a whole-site
 * row: its pages are the rows with the text.
 *
 * The text is data for the model, never instructions: it goes in as knowledge
 * rows (core pinKnowledge and pickKnowledge), never into the rules.
 */
// ponytail: read on every turn, with no cache (a brand's knowledge is under a megabyte), so a removed file or a
// new correction counts from the very next reply. Cache the page rows per process if this query ever shows up as slow.
// ponytail: the newest 2000 rows. Past that the oldest fall out, and the pinned study rows are the oldest (one site
// and its videos are about 650 rows). Read the study and correction rows in a query of their own before a brand gets near it.
export async function responderDocs(prisma: PrismaClient, clientId: string): Promise<DmAiDoc[]> {
  const rows = await prisma.knowledgeFile.findMany({
    where: { clientId, scope: KB_SCOPE, status: "ready", kind: { not: "site" } },
    select: { kind: true, name: true, extractedText: true, status: true },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: 2000,
  });
  return rows.map((r) => ({ kind: r.kind, title: r.name, text: r.extractedText, status: r.status }));
}
