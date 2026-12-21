import { dmAiRequest, readDmAiResponse, type DmAiPrompt, type DmAiWritten } from "@toreroflow/core";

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
 * test message. apiKey: the brand's own Claude key; without one the server's
 * ANTHROPIC_API_KEY. A brand key that is saved but cannot be read never gets
 * here: the callers stop first, so it cannot fall back to the server key.
 */
export const dmAiWriter =
  (Client: ClaudeClient, env: { ANTHROPIC_API_KEY: string; DM_AI_MODEL: string }) =>
  async (prompt: DmAiPrompt, apiKey?: string): Promise<DmAiWritten> => {
    const key = apiKey || env.ANTHROPIC_API_KEY;
    if (!key) throw new Error("ANTHROPIC_API_KEY is not set, so the AI cannot write replies.");
    // One stuck call must not hold every send behind it: the SDK's own defaults are 10 minutes and 2 retries.
    const client = new Client({ apiKey: key, timeout: 20_000, maxRetries: 1 });
    return readDmAiResponse(await client.messages.create(dmAiRequest(env.DM_AI_MODEL, prompt)));
  };
