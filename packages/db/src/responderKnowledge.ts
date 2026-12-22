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
/** A learned answer a person removed is never offered again. The newest 500 are kept: the learner compares with all of them, and the model reads the newest 60. */
export async function forgetLesson(prisma: PrismaClient, agencyId: string, clientId: string, text: string): Promise<void> {
  const mark = await learnMark(prisma, agencyId, clientId);
  const value = { ...mark, removed: [text.slice(0, 600), ...mark.removed].slice(0, 500) };
  const id = { agencyId, key: learnKey(clientId) };
  await prisma.appSetting.upsert({ where: { agencyId_key: id }, create: { ...id, value }, update: { value } });
}

/** Learned answers are used with no "Use it", per brand, off unless it was turned on. A row of its own: the learner rewrites the mark above. */
export const learnAutoKey = (clientId: string): string => `dm_ai_learn_auto:${clientId}`;
export async function learnAuto(prisma: PrismaClient, agencyId: string, clientId: string): Promise<boolean> {
  return (await prisma.appSetting.findUnique({ where: { agencyId_key: { agencyId, key: learnAutoKey(clientId) } } }))?.value === true;
}
/** In the note of a learned answer the learner held back for a look while the setting was on (worker aiLearn.ts). */
export const LEARN_HELD = "The AI would say";
/** Turned on, every learned answer that waits is used from now on too: how many. Never a file or a link that waits, nor an answer held back for a look. Turned off, what is in use stays. */
export async function setLearnAuto(prisma: PrismaClient, agencyId: string, clientId: string, on: boolean): Promise<number> {
  const id = { agencyId, key: learnAutoKey(clientId) };
  const save = prisma.appSetting.upsert({ where: { agencyId_key: id }, create: { ...id, value: on }, update: { value: on } });
  if (!on) {
    await save;
    return 0;
  }
  const [, used] = await prisma.$transaction([
    save,
    prisma.knowledgeFile.updateMany({ where: { clientId, scope: KB_SCOPE, kind: "correction", status: "review", sourceUrl: { startsWith: "learn:" }, NOT: { note: { contains: LEARN_HELD } } }, data: { status: "ready" } }),
  ]);
  return used.count;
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
    select: { kind: true, name: true, extractedText: true, status: true, sourceUrl: true },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: 2000,
  });
  return rows.map((r) => ({ kind: r.kind, title: r.name, text: r.extractedText, status: r.status, ...(r.sourceUrl?.startsWith("learn:") ? { learned: true } : {}) }));
}
