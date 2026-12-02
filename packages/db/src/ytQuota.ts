import type { PrismaClient } from "@prisma/client";
import { pacificDay, quotaBudget, quotaState, youtubeCallCost, type QuotaState } from "@toreroflow/core";

/**
 * The YouTube Data API quota meter (L1): units spent per Pacific day for the
 * whole project, in Postgres, so the API's meter and the worker's reply queue
 * read the same number. YouTube resets the project quota at midnight
 * America/Los_Angeles; the day key follows that.
 */

type Db = Pick<PrismaClient, "youTubeQuotaDay">;

export async function recordYouTubeUnits(prisma: Db, units: number, replies = 0, now = new Date()): Promise<void> {
  if (units <= 0 && replies <= 0) return;
  const day = pacificDay(now);
  await prisma.youTubeQuotaDay.upsert({ where: { day }, create: { day, units, replies }, update: { units: { increment: units }, replies: { increment: replies } } });
}

export async function youtubeQuota(prisma: Db, now = new Date()): Promise<QuotaState> {
  const row = await prisma.youTubeQuotaDay.findUnique({ where: { day: pacificDay(now) } });
  return quotaState(row?.units ?? 0, quotaBudget(process.env.YOUTUBE_QUOTA_DAILY_UNITS), now);
}

/** YouTube said quotaExceeded: treat today's budget as spent, so queued replies wait for the reset instead of trying again. */
export async function markQuotaSpent(prisma: Db, now = new Date()): Promise<void> {
  const q = await youtubeQuota(prisma, now);
  if (q.left > 0) await recordYouTubeUnits(prisma, q.left, 0, now);
}

let installed = false;

/**
 * Counts every YouTube Data API call this process makes at its documented
 * cost (youtubeCallCost), whichever code makes it: uploads metadata, analytics
 * lookups, hook research, the reply fallback. One wrapper on fetch, installed
 * once at boot by the API and the worker. Never changes the call or its
 * answer; a failed count is dropped.
 * ponytail: counts per call answered, not per unit YouTube actually billed; swap for the Cloud Monitoring quota metric if they drift.
 */
export function installYouTubeMeter(prisma: Db): void {
  if (installed) return;
  installed = true;
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const res = await original(input, init);
    try {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const method = init?.method ?? (typeof input === "object" && "method" in input ? input.method : "GET");
      const cost = youtubeCallCost(url, method);
      if (cost) void recordYouTubeUnits(prisma, cost).catch(() => undefined);
    } catch {
      // Counting never breaks the call.
    }
    return res;
  }) as typeof fetch;
}
