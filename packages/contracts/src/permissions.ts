import { z } from "zod";

/** owner and viewer match the UserRole enum; bot is a minted bot token. */
export const RoleSchema = z.enum(["owner", "viewer", "bot"]);
export type Role = z.infer<typeof RoleSchema>;

/**
 * A bot identity. fullAccess = read, write, edit and publish across all of
 * Toreroflow, as the operator. Only Polly has it; every other bot stays on
 * the route whitelist in apps/api/src/auth/botAccess.ts. Defaults to false.
 */
export const BotIdentitySchema = z.object({
  name: z.string().min(1),
  fullAccess: z.boolean().default(false),
});
export type BotIdentity = z.infer<typeof BotIdentitySchema>;

export const POLLY: BotIdentity = { name: "polly", fullAccess: true };

export type Principal = { role: "owner" } | { role: "viewer" } | { role: "bot"; bot: BotIdentity };
