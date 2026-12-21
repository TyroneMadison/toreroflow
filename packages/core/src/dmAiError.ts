/**
 * Why a Claude call failed, read from the SDK's error. Pure: no SDK import, so
 * the worker, the API and their checks all ask this one function.
 *
 * The shapes come from the Claude API's own error pages:
 * - 401 authentication_error and 403 permission_error: the key is wrong or revoked.
 * - 402 billing_error: billing or payment.
 * - A spend limit set in the Console answers 400 invalid_request_error with a
 *   message that starts "You have reached your specified API usage limits"
 *   (or "specified workspace API usage limits"). It is NOT a 429.
 * - The tier's monthly cap answers 429 with details.error_code
 *   "enforced_spend_limit_reached" and no retry-after: a retry cannot help.
 * - Any other 429, 5xx, 529 or a timeout passes on its own.
 */
export type DmAiErrorKind = "key" | "limit" | "billing" | "busy" | "other";

interface SdkErrorLike {
  status?: unknown;
  message?: unknown;
  error?: { error?: { type?: unknown; message?: unknown; details?: { error_code?: unknown } | null } | null } | null;
}

export function dmAiErrorKind(e: unknown): DmAiErrorKind {
  const x: SdkErrorLike = typeof e === "object" && e !== null ? (e as SdkErrorLike) : {};
  const status = typeof x.status === "number" ? x.status : 0;
  const inner = x.error?.error ?? null;
  const type = typeof inner?.type === "string" ? inner.type : "";
  const text = `${typeof inner?.message === "string" ? inner.message : ""} ${typeof x.message === "string" ? x.message : ""}`;
  if (status === 401 || status === 403 || type === "authentication_error" || type === "permission_error") return "key";
  if (inner?.details?.error_code === "enforced_spend_limit_reached" || /reached your (specified )?(workspace )?API usage limits/i.test(text)) return "limit";
  if (status === 402 || type === "billing_error" || /credit balance/i.test(text)) return "billing";
  if (status === 429 || status === 408 || status >= 500 || /overloaded|timed out|timeout|connection error|ECONNRESET|ETIMEDOUT|fetch failed/i.test(`${type} ${text}`)) return "busy";
  return "other";
}

/** True when no later try can work until a person acts: the AI is stopped, the owner gets the ai_stopped text. */
export const dmAiErrorStops = (kind: DmAiErrorKind): boolean => kind === "key" || kind === "limit" || kind === "billing";

/** The sentence a person reads. Never the SDK's JSON, a key or a request id. */
export const DM_AI_ERROR_TEXT: Record<DmAiErrorKind, string> = {
  key: "The Claude key was refused. Paste a working key in Keys and live sources.",
  limit: "The Claude key reached its spend limit. Raise the limit in the Claude Console, or wait for the new month.",
  billing: "The Claude account has a billing problem or no credit left. Check billing in the Claude Console.",
  busy: "Claude did not answer in time. Try again in a minute.",
  other: "Claude could not write this reply.",
};
