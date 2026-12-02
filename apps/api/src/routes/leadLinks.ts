import type { FastifyInstance, FastifyReply } from "fastify";
import { isOwnBrand } from "@toreroflow/core";
import { getPrisma, readLeadLinkToken, verifySvix } from "@toreroflow/db";
import { env } from "../env";
import { absoluteFileLink } from "./landingPages";

/**
 * The links in a lead's email (L2), on api.torerone.com, no login:
 *
 * - GET /public/leads/verify?t=  the email's download button. The first click
 *   marks the lead Verified (it proves the address), then opens the file.
 * - GET /public/unsubscribe?t=   a page with one Unsubscribe button.
 * - POST /public/unsubscribe?t=  the button, and the one-click unsubscribe
 *   Gmail and Yahoo send from the List-Unsubscribe-Post header (RFC 8058).
 *   GET never unsubscribes, so a mail scanner opening links cannot.
 *
 * And POST /webhooks/resend: what Resend reports after it accepted an email
 * (delivered, bounced, complained, opened), signed with RESEND_WEBHOOK_SECRET.
 * Without that secret it answers 503 (dark launch). A complaint unsubscribes.
 *
 * Torerone only: a token for any other brand's lead answers 403.
 */

const PAGE_CSP = "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'";

function esc(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/** A small black page in the torerone.com look: one heading, one line, an optional button. */
function page(reply: FastifyReply, status: number, title: string, body: string, form?: { action: string; label: string }): FastifyReply {
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${esc(title)} | Torerone</title>
<style>body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#000;color:#fff;font:16px/1.5 Inter,Arial,Helvetica,sans-serif;padding:24px;box-sizing:border-box}main{max-width:460px;width:100%}h1{font:700 32px/1.05 Anton,Impact,Arial Narrow,sans-serif;text-transform:uppercase;margin:0 0 14px;letter-spacing:.01em}p{color:rgba(255,255,255,.7);margin:0 0 24px}button{width:100%;min-height:52px;border:0;border-radius:999px;background:#FA614B;color:#fff;font:700 18px Inter,Arial,sans-serif;text-transform:uppercase;letter-spacing:.04em;cursor:pointer}button:focus-visible{outline:2px solid #fff;outline-offset:4px}a{color:#FA614B}</style></head>
<body><main><h1>${esc(title)}</h1><p>${body}</p>${form ? `<form method="post" action="${esc(form.action)}"><button type="submit">${esc(form.label)}</button></form>` : ""}</main></body></html>`;
  return reply
    .status(status)
    .header("Content-Type", "text/html; charset=utf-8")
    .header("Cache-Control", "no-store")
    .header("X-Robots-Tag", "noindex")
    .header("Referrer-Policy", "no-referrer")
    .header("Content-Security-Policy", PAGE_CSP)
    .send(html);
}

/** "j***n@example.com": enough for the person to know it is theirs, not enough to harvest. */
export const maskEmail = (email: string): string => {
  const [user = "", domain = ""] = email.split("@");
  return `${user.length <= 2 ? user[0] ?? "" : `${user[0]}***${user.at(-1)}`}@${domain}`;
};

export async function publicLeadRoutes(app: FastifyInstance): Promise<void> {
  const prisma = getPrisma();
  // The unsubscribe button and the one-click POST send a form body; the token is in the query, so the body is not read.
  app.addContentTypeParser("application/x-www-form-urlencoded", { parseAs: "string", bodyLimit: 4096 }, (_req, body, done) => done(null, body));
  app.addContentTypeParser("text/plain", { parseAs: "string", bodyLimit: 4096 }, (_req, body, done) => done(null, body));

  const leadFor = async (token: unknown, purpose: "verify" | "unsub") => {
    const id = readLeadLinkToken(token, purpose, env.JWT_SECRET);
    if (!id) return null;
    const lead = await prisma.landingLead.findUnique({
      where: { id },
      select: { id: true, clientId: true, email: true, verifiedAt: true, unsubscribedAt: true, page: { select: { fileKey: true, destinationUrl: true, client: { select: { name: true } } } } },
    });
    if (!lead) return null;
    // LD1: the lead of a deleted page keeps working links; its brand comes from the lead itself.
    const brand = lead.page?.client.name ?? (await prisma.client.findUnique({ where: { id: lead.clientId }, select: { name: true } }))?.name ?? null;
    return { ...lead, brand };
  };

  app.get<{ Querystring: { t?: string } }>("/public/leads/verify", async (request, reply) => {
    const lead = await leadFor(request.query.t, "verify");
    if (!lead) return page(reply, 404, "Link not valid", "This link is not valid. Use the newest email, or fill in the form again.");
    if (!isOwnBrand(lead.brand)) return page(reply, 403, "Link not valid", "This link is not valid.");
    if (!lead.verifiedAt) {
      await prisma.landingLead.update({ where: { id: lead.id }, data: { verifiedAt: new Date() } });
      request.log.info({ leadId: lead.id }, "lead verified from the email link");
    }
    const target = lead.page?.fileKey ? absoluteFileLink(lead.page.fileKey) : (lead.page?.destinationUrl ?? null);
    if (!target) return page(reply, 410, "File not available", "The file is not available any more. Thanks for confirming your email.");
    return reply.header("Cache-Control", "no-store").header("Referrer-Policy", "no-referrer").redirect(target, 302);
  });

  app.get<{ Querystring: { t?: string } }>("/public/unsubscribe", async (request, reply) => {
    const lead = await leadFor(request.query.t, "unsub");
    if (!lead) return page(reply, 404, "Link not valid", "This unsubscribe link is not valid. Reply to the email and ask to be taken off the list.");
    if (!isOwnBrand(lead.brand)) return page(reply, 403, "Link not valid", "This link is not valid.");
    if (lead.unsubscribedAt) return page(reply, 200, "You are unsubscribed", `${esc(maskEmail(lead.email))} gets no more emails from Tyrone, only files you ask for again.`);
    return page(reply, 200, "Unsubscribe?", `Stop emails from Tyrone to ${esc(maskEmail(lead.email))}. Files you ask for on torerone.com still arrive.`, {
      action: `/public/unsubscribe?t=${encodeURIComponent(String(request.query.t))}`,
      label: "Unsubscribe",
    });
  });

  app.post<{ Querystring: { t?: string } }>("/public/unsubscribe", async (request, reply) => {
    const lead = await leadFor(request.query.t, "unsub");
    if (!lead) return page(reply, 404, "Link not valid", "This unsubscribe link is not valid.");
    if (!isOwnBrand(lead.brand)) return page(reply, 403, "Link not valid", "This link is not valid.");
    // Every lead row of this brand with this address: one person, one choice.
    const r = await prisma.landingLead.updateMany({ where: { clientId: lead.clientId, email: lead.email, unsubscribedAt: null }, data: { unsubscribedAt: new Date() } });
    request.log.info({ leadId: lead.id, rows: r.count }, "lead unsubscribed");
    return page(reply, 200, "You are unsubscribed", `${esc(maskEmail(lead.email))} gets no more emails from Tyrone, only files you ask for again.`);
  });
}

/** Resend's event types, and what each sets. */
const EVENT: Record<string, string> = {
  "email.delivered": "delivered",
  "email.bounced": "bounced",
  "email.complained": "complained",
  "email.delivery_delayed": "delivery_delayed",
  "email.opened": "opened",
  "email.clicked": "clicked",
  "email.failed": "failed",
};
/** A later event never hides a worse one: a bounce stays a bounce when an "opened" arrives. */
const RANK: Record<string, number> = { delivery_delayed: 1, delivered: 2, opened: 3, clicked: 4, failed: 5, bounced: 6, complained: 7 };

export async function resendWebhookRoutes(app: FastifyInstance): Promise<void> {
  const prisma = getPrisma();
  // The signature covers the exact bytes, so the body stays a string here.
  app.addContentTypeParser("application/json", { parseAs: "string", bodyLimit: 256 * 1024 }, (_req, body, done) => done(null, body));

  app.post("/webhooks/resend", async (request, reply) => {
    if (!env.RESEND_WEBHOOK_SECRET) return reply.status(503).send({ error: "disabled", reason: "RESEND_WEBHOOK_SECRET is not set on the server" });
    const raw = typeof request.body === "string" ? request.body : "";
    const h = (k: string) => (typeof request.headers[k] === "string" ? (request.headers[k] as string) : undefined);
    if (!verifySvix(env.RESEND_WEBHOOK_SECRET, { id: h("svix-id"), timestamp: h("svix-timestamp"), signature: h("svix-signature") }, raw)) {
      return reply.status(401).send({ error: "bad signature" });
    }
    let evt: { type?: string; data?: { email_id?: string } };
    try {
      evt = JSON.parse(raw);
    } catch {
      return reply.status(400).send({ error: "bad json" });
    }
    const delivery = EVENT[evt.type ?? ""];
    const providerId = evt.data?.email_id;
    if (!delivery || !providerId) return { ok: true, ignored: true };
    const send = await prisma.emailSend.findUnique({ where: { providerId } });
    if (!send) return { ok: true, ignored: true };
    const client = await prisma.client.findUnique({ where: { id: send.clientId }, select: { name: true } });
    if (!client || !isOwnBrand(client.name)) return { ok: true, ignored: true };
    const at = new Date();
    if ((RANK[delivery] ?? 0) >= (RANK[send.delivery ?? ""] ?? 0)) {
      await prisma.emailSend.update({ where: { id: send.id }, data: { delivery, deliveryAt: at } });
    }
    if (send.leadId) {
      const lead = await prisma.landingLead.findUnique({ where: { id: send.leadId }, select: { id: true, clientId: true, email: true, emailDelivery: true, openedAt: true, emailMessageId: true } });
      if (lead && lead.emailMessageId === providerId) {
        if (delivery === "opened" || delivery === "clicked") {
          if (!lead.openedAt) await prisma.landingLead.update({ where: { id: lead.id }, data: { openedAt: at } });
        } else if ((RANK[delivery] ?? 0) >= (RANK[lead.emailDelivery ?? ""] ?? 0)) {
          await prisma.landingLead.update({ where: { id: lead.id }, data: { emailDelivery: delivery } });
        }
        // A spam complaint is the strongest "stop": unsubscribe that address for the brand.
        if (delivery === "complained") {
          await prisma.landingLead.updateMany({ where: { clientId: lead.clientId, email: lead.email, unsubscribedAt: null }, data: { unsubscribedAt: at } });
        }
      }
    }
    request.log.info({ providerId, delivery }, "resend webhook");
    return { ok: true };
  });
}
