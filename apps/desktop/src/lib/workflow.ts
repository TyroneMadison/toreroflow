import { POLLY, type Principal, type QueueItem } from "@toreroflow/contracts";

/*
 * The upload queue's logic (W3), kept out of the component so the check file
 * can run it without a DOM. Types come from @toreroflow/contracts.
 */

/** Operator or Polly. The server decides; this only hides what it would refuse. */
export function principalFrom(role: "owner" | "viewer" | undefined, token: string | null): Principal {
  const bot = botName(token);
  if (bot) return { role: "bot", bot: bot === POLLY.name ? POLLY : { name: bot, fullAccess: false } };
  return role === "owner" ? { role: "owner" } : { role: "viewer" };
}

function botName(token: string | null): string | null {
  try {
    const part = token?.split(".")[1];
    if (!part) return null;
    const payload = JSON.parse(atob(part.replace(/-/g, "+").replace(/_/g, "/"))) as { role?: string; bot?: string };
    return payload.role === "bot" ? (payload.bot ?? "bot") : null;
  } catch {
    return null;
  }
}

// ---- W3 queue ----

/** Moves one id to a new index, for drag and for Move up / Move down. */
export function moveId(ids: string[], id: string, to: number): string[] {
  const from = ids.indexOf(id);
  if (from < 0) return ids;
  const next = ids.filter((x) => x !== id);
  next.splice(Math.max(0, Math.min(to, next.length)), 0, id);
  return next;
}

/** Rush first, then position: the order GET /queue already returns, kept after local moves. */
export function queueOrder(items: QueueItem[]): QueueItem[] {
  return [...items].sort((a, b) => Number(b.priority === "rush") - Number(a.priority === "rush") || a.position - b.position);
}
