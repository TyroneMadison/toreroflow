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

/** Where the learner (worker aiLearn.ts) stands for a brand, an AppSetting: the owner's lines up to "at" are read, "removed" are lessons a person threw away. */
export const learnKey = (clientId: string): string => `dm_ai_learn:${clientId}`;
export interface LearnMark {
  at?: string;
  removed: string[];
}
export async function learnMark(prisma: PrismaClient, agencyId: string, clientId: string): Promise<LearnMark> {
  const v = (await prisma.appSetting.findUnique({ where: { agencyId_key: { agencyId, key: learnKey(clientId) } } }))?.value as Partial<LearnMark> | null | undefined;
  return { ...(typeof v?.at === "string" ? { at: v.at } : {}), removed: Array.isArray(v?.removed) ? v.removed : [] };
}
/** A learned answer a person removed is never offered again. The newest 60 are kept. */
export async function forgetLesson(prisma: PrismaClient, agencyId: string, clientId: string, text: string): Promise<void> {
  const mark = await learnMark(prisma, agencyId, clientId);
  const value = { ...mark, removed: [text.slice(0, 600), ...mark.removed].slice(0, 60) };
  const id = { agencyId, key: learnKey(clientId) };
  await prisma.appSetting.upsert({ where: { agencyId_key: id }, create: { ...id, value }, update: { value } });
}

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
