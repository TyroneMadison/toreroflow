import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import dns from "node:dns/promises";
import type { PrismaClient } from "@prisma/client";
import { fromHeaderFor } from "@toreroflow/core";

/**
 * Outbound email for a brand (L2): one send path for the landing page file
 * email (worker) and the Settings test email (API), through Resend's REST
 * endpoint. Every send is logged as an EmailSend row with Resend's id, so the
 * Resend webhook (and the status API, when the key may read it) can say
 * whether it was delivered, bounced or opened.
 *
 * Also the signed links a lead email carries: the tracked "verify" link that
 * marks the lead Verified and the unsubscribe link. They never expire (an old
 * email's unsubscribe must keep working) and say nothing but the lead's id.
 */

export interface OutboundEmail {
  clientId: string;
  kind: "test" | "lead_file";
  to: string;
  from: { email: string; name: string };
  replyTo?: string | null;
  subject: string;
  html: string;
  text?: string;
  headers?: Record<string, string>;
  attachments?: Array<{ filename: string; content: string }>;
  leadId?: string | null;
}

export interface SendResult {
  /** The EmailSend row. */
  id: string;
  status: "accepted" | "failed" | "not_configured";
  providerId: string | null;
  error: string | null;
}

type Db = Pick<PrismaClient, "emailSend">;

/** Send through Resend and log it. Never throws for a provider answer: the result says what happened. */
export async function sendEmail(e: OutboundEmail, deps: { prisma: Db; apiKey: string; fetch?: typeof fetch }): Promise<SendResult> {
  const doFetch = deps.fetch ?? fetch;
  let status: SendResult["status"] = "accepted";
  let providerId: string | null = null;
  let error: string | null = null;
  if (!deps.apiKey) {
    status = "not_configured";
    error = "RESEND_API_KEY is not set on the server";
  } else {
    try {
      const res = await doFetch("https://api.resend.com/emails", {
        method: "POST",
        headers: { Authorization: `Bearer ${deps.apiKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          from: fromHeaderFor(e.from.name, e.from.email),
          to: [e.to],
          subject: e.subject,
          html: e.html,
          ...(e.text ? { text: e.text } : {}),
          ...(e.replyTo ? { reply_to: e.replyTo } : {}),
          ...(e.headers && Object.keys(e.headers).length ? { headers: e.headers } : {}),
          ...(e.attachments?.length ? { attachments: e.attachments } : {}),
        }),
        signal: AbortSignal.timeout(30_000),
      });
      const body = await res.text();
      if (!res.ok) throw new Error(`Resend answered ${res.status}: ${body.slice(0, 300)}`);
      providerId = (JSON.parse(body) as { id?: string }).id ?? null;
    } catch (err) {
      status = "failed";
      error = (err instanceof Error ? err.message : String(err)).slice(0, 500);
    }
  }
  const row = await deps.prisma.emailSend.create({
    data: {
      clientId: e.clientId,
      kind: e.kind,
      toEmail: e.to,
      fromEmail: e.from.email,
      fromName: e.from.name,
      replyTo: e.replyTo ?? null,
      subject: e.subject.slice(0, 300),
      leadId: e.leadId ?? null,
      status,
      error,
      providerId,
    },
    select: { id: true },
  });
  return { id: row.id, status, providerId, error };
}

/**
 * What Resend says happened to one email since it was accepted (its status
 * API). A send-only key cannot read it: that comes back as `restricted`, and
 * the webhook is the way to get delivery then.
 */
export async function resendLastEvent(providerId: string, apiKey: string, doFetch: typeof fetch = fetch): Promise<{ event: string | null; restricted: boolean; error: string | null }> {
  if (!apiKey) return { event: null, restricted: false, error: "RESEND_API_KEY is not set on the server" };
  try {
    const res = await doFetch(`https://api.resend.com/emails/${encodeURIComponent(providerId)}`, { headers: { Authorization: `Bearer ${apiKey}` }, signal: AbortSignal.timeout(15_000) });
    const body = await res.text();
    if (res.status === 401 || res.status === 403) return { event: null, restricted: true, error: "The Resend key can only send, so it cannot read delivery. The Resend webhook reports it instead." };
    if (!res.ok) return { event: null, restricted: false, error: `Resend answered ${res.status}` };
    return { event: (JSON.parse(body) as { last_event?: string }).last_event ?? null, restricted: false, error: null };
  } catch (err) {
    return { event: null, restricted: false, error: (err instanceof Error ? err.message : String(err)).slice(0, 200) };
  }
}

// ---------------------------------------------------------------------------
// Lead links
// ---------------------------------------------------------------------------

export type LeadLinkPurpose = "verify" | "unsub";

const leadSig = (leadId: string, purpose: LeadLinkPurpose, secret: string) =>
  createHmac("sha256", secret).update(`lead-link:${purpose}:${leadId}`).digest("base64url").slice(0, 32);

/** `<leadId>.<signature>`, for the verify or unsubscribe link of one lead. */
export function leadLinkToken(leadId: string, purpose: LeadLinkPurpose, secret: string): string {
  return `${leadId}.${leadSig(leadId, purpose, secret)}`;
}

/** The lead id a token names, or null when it was not signed for this purpose. Constant time. */
export function readLeadLinkToken(token: unknown, purpose: LeadLinkPurpose, secret: string): string | null {
  if (typeof token !== "string" || token.length > 200 || !secret) return null;
  const dot = token.lastIndexOf(".");
  if (dot <= 0) return null;
  const leadId = token.slice(0, dot);
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(leadId)) return null;
  const a = Buffer.from(leadSig(leadId, purpose, secret));
  const b = Buffer.from(token.slice(dot + 1));
  return a.length === b.length && timingSafeEqual(a, b) ? leadId : null;
}

/** A browser's user agent as 16 hex characters: enough to tell touches apart, never the raw string. */
export const uaHash = (ua: string | null | undefined): string | null => (ua ? createHash("sha256").update(ua).digest("hex").slice(0, 16) : null);

const mxCache = new Map<string, { at: number; has: boolean }>();
/**
 * Whether a domain takes mail (has MX records), cached an hour. A lead email
 * offers a mailto unsubscribe only when the sender's domain has a mailbox.
 */
export async function hasMx(domain: string, resolve: (d: string) => Promise<unknown[]> = dns.resolveMx): Promise<boolean> {
  const hit = mxCache.get(domain);
  if (hit && Date.now() - hit.at < 3_600_000) return hit.has;
  let has = false;
  try {
    has = (await resolve(domain)).length > 0;
  } catch {
    has = false;
  }
  mxCache.set(domain, { at: Date.now(), has });
  return has;
}

/**
 * The unsubscribe headers every lead email carries (RFC 2369 + RFC 8058):
 * the https one-click link first, a mailto when a mailbox exists, and
 * List-Unsubscribe-Post so Gmail and Yahoo can unsubscribe in one click.
 */
export function unsubscribeHeaders(httpsUrl: string, mailto: string | null): Record<string, string> {
  return {
    "List-Unsubscribe": [`<${httpsUrl}>`, ...(mailto ? [`<mailto:${mailto}?subject=unsubscribe>`] : [])].join(", "),
    "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
  };
}

// ---------------------------------------------------------------------------
// Resend webhook signature (Svix)
// ---------------------------------------------------------------------------

/**
 * Whether a Resend webhook really came from Resend: Svix signs
 * `<svix-id>.<svix-timestamp>.<raw body>` with the endpoint's whsec_ secret.
 * The timestamp must be within five minutes, so an old capture cannot replay.
 */
export function verifySvix(secret: string, headers: { id?: string; timestamp?: string; signature?: string }, rawBody: string, nowMs = Date.now()): boolean {
  if (!secret || !headers.id || !headers.timestamp || !headers.signature) return false;
  const ts = Number(headers.timestamp);
  if (!Number.isFinite(ts) || Math.abs(nowMs / 1000 - ts) > 300) return false;
  const key = Buffer.from(secret.replace(/^whsec_/, ""), "base64");
  const expected = createHmac("sha256", key).update(`${headers.id}.${headers.timestamp}.${rawBody}`).digest("base64");
  const a = Buffer.from(expected);
  return headers.signature.split(" ").some((part) => {
    const sig = part.split(",")[1] ?? "";
    const b = Buffer.from(sig);
    return a.length === b.length && timingSafeEqual(a, b);
  });
}
