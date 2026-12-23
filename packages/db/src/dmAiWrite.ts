import type { DmAiBrand, PrismaClient } from "@prisma/client";
import { dmAiRequest, dmAiWarmRequest, readDmAiResponse, type DmAiPrompt, type DmAiWritten } from "@toreroflow/core";

/** The brand's backup Claude key, an AppSetting: value { enc }, encrypted like DmAiBrand.anthropicKeyEnc. */
export const backupKeyName = (clientId: string): string => `dm_ai_backup_key:${clientId}`;
/** The brand's row with its backup key on it (backupKeyEnc). Whoever needs the brand's Claude keys gives core dmAiBrandOf this one. */
export async function withBackupKey(prisma: PrismaClient, agencyId: string, clientId: string, row: DmAiBrand | null): Promise<Partial<DmAiBrand> & { backupKeyEnc: string | null }> {
  const v = (await prisma.appSetting.findUnique({ where: { agencyId_key: { agencyId, key: backupKeyName(clientId) } } }))?.value as { enc?: unknown } | null | undefined;
  return { ...row, backupKeyEnc: typeof v?.enc === "string" ? v.enc : null };
}

/**
 * The part of @anthropic-ai/sdk the writer needs. The worker and the API own
 * the SDK and pass its class in, so both share this one call and this package
 * does not depend on it.
 */
type ClaudeClient = new (o: { apiKey: string; timeout: number; maxRetries: number }) => {
  messages: { create: (body: ReturnType<typeof dmAiRequest>) => PromiseLike<Parameters<typeof readDmAiResponse>[0]> };
};

/**
 * The one Claude call behind an AI reply, the same in the worker and in Try a
 * test message. apiKey: one of the brand's own Claude keys; without one the server's
 * ANTHROPIC_API_KEY. A brand key that is saved but cannot be read never gets
 * here: the callers stop first, so it cannot fall back to the server key.
 */
export const dmAiWriter =
  (Client: ClaudeClient, env: { ANTHROPIC_API_KEY: string; DM_AI_MODEL: string }) =>
  async (prompt: DmAiPrompt, apiKey?: string, warm = false): Promise<DmAiWritten> => {
    const key = apiKey || env.ANTHROPIC_API_KEY;
    // Read like a refused key (core dmAiErrorKind), so the brand's backup key takes over from a server that has none.
    if (!key) throw Object.assign(new Error("ANTHROPIC_API_KEY is not set, so the AI cannot write replies."), { status: 401 });
    // One stuck call must not hold every send behind it: the SDK's own defaults are 10 minutes and 2 retries.
    const client = new Client({ apiKey: key, timeout: 20_000, maxRetries: 1 });
    return readDmAiResponse(await client.messages.create((warm ? dmAiWarmRequest : dmAiRequest)(env.DM_AI_MODEL, prompt)));
  };
