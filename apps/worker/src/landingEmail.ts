import { promises as fs } from "node:fs";
import path from "node:path";
import { fileSizeLabel, isOwnBrand, LANDING_ATTACH_MAX_BYTES, leadMaySend, senderDomain, senderOf } from "@toreroflow/core";
import { getPrisma, hasMx, leadLinkToken, sendEmail, unsubscribeHeaders } from "@toreroflow/db";
import { env } from "./env";

/**
 * Landing page emails (K1, L2): a lead who submitted a torerone.com form gets
 * that video's file. The form only saves the lead as "queued" and answers at
 * once; this tick sends, every few seconds, so the form never waits on email.
 *
 * L2: one send path (sendEmail in @toreroflow/db, also the Settings test
 * email) with the brand's sender address, From name and Reply-To read here at
 * send time, so a change takes effect on the next email. Every email carries
 * a visible unsubscribe link plus List-Unsubscribe and List-Unsubscribe-Post
 * headers, and its download button is the tracked verify link: the first
 * click marks the lead Verified, then opens the file. Files up to 8 MB also
 * ride along as an attachment. The file is what the person asked for
 * (transactional), so it goes even after an unsubscribe.
 *
 * Torerone only, like every landing page feature: a lead of any other brand
 * is never sent (failed, with the reason).
 *
 * Each lead's row carries where its email stands: queued, sending, sent,
 * failed (with the reason), skipped_no_file, not_configured.
 */

const MAX_ATTEMPTS = 3;
/** A "sending" row older than this was cut off mid-send (a restart): it goes back in the queue. */
const STALE_MS = 10 * 60_000;

type Db = ReturnType<typeof getPrisma>;
export interface LandingEmailDeps {
  prisma?: Db;
  fetch?: typeof fetch;
  now?: () => Date;
  log?: (line: string) => void;
  /** MX lookup for the mailto unsubscribe; DNS by default. */
  mx?: (domain: string) => Promise<boolean>;
}

/** The API's own domain (api.torerone.com) for the links, else PUBLIC_API_URL (the Tailscale name on the server). */
const apiBase = (): string => (/^[a-z0-9.-]+$/i.test(process.env.API_DOMAIN ?? "") ? `https://${process.env.API_DOMAIN}` : env.PUBLIC_API_URL);

function esc(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

export interface LeadEmailInput {
  firstName: string;
  title: string;
  fileName: string;
  fileSize: number | null;
  /** The tracked verify link: marks the lead Verified, then opens the file. */
  downloadUrl: string | null;
  attached: boolean;
  unsubscribeUrl: string;
  senderName: string;
}

export function leadEmailSubject(i: { title: string }): string {
  return `Your file from Torerone: ${i.title}`.slice(0, 200);
}

/** The email body, plain and short: the file, the link, who it is from and how to stop. */
export function leadEmailHtml(i: LeadEmailInput): string {
  const size = fileSizeLabel(i.fileSize);
  return `
<div style="font-family:Arial,Helvetica,sans-serif;max-width:560px;margin:0 auto;color:#111">
  <h2 style="margin:18px 0 6px">Here is your file, ${esc(i.firstName)}</h2>
  <p style="margin:0 0 14px;color:#444">Thanks for filling out the form for <b>${esc(i.title)}</b>.</p>
  <p style="margin:0 0 6px"><b>${esc(i.fileName)}</b>${size ? ` <span style="color:#777">(${esc(size)})</span>` : ""}${i.attached ? " is attached to this email." : ""}</p>
  ${
    i.downloadUrl
      ? `<p style="margin:14px 0"><a href="${esc(i.downloadUrl)}" style="display:inline-block;background:#FA614B;color:#fff;padding:12px 22px;border-radius:999px;text-decoration:none;font-weight:bold">Download the file</a></p>`
      : ""
  }
  <p style="margin:18px 0 0">${esc(i.senderName)}</p>
  <p style="font-size:12px;color:#888;margin-top:22px">You are getting this because you asked for it on torerone.com. <a href="${esc(i.unsubscribeUrl)}" style="color:#888">Unsubscribe</a></p>
</div>`;
}

/** The same email as plain text (some inboxes score HTML-only mail lower). */
export function leadEmailText(i: LeadEmailInput): string {
  return [
    `Here is your file, ${i.firstName}`,
    "",
    `Thanks for filling out the form for ${i.title}.`,
    `${i.fileName}${i.attached ? " is attached to this email." : ""}`,
    ...(i.downloadUrl ? ["", `Download the file: ${i.downloadUrl}`] : []),
    "",
    i.senderName,
    "",
    `You are getting this because you asked for it on torerone.com. Unsubscribe: ${i.unsubscribeUrl}`,
  ].join("\n");
}

/** One pass: send every queued lead email (at most 10), retrying failures up to three tries. */
export async function landingEmailTick(deps: LandingEmailDeps = {}): Promise<{ sent: number; failed: number; requeued: number }> {
  const prisma = deps.prisma ?? getPrisma();
  const doFetch = deps.fetch ?? fetch;
  const now = deps.now ?? (() => new Date());
  const log = deps.log ?? ((l: string) => console.log(l));
  const mx = deps.mx ?? ((d: string) => hasMx(d));
  const out = { sent: 0, failed: 0, requeued: 0 };

  const stale = await prisma.landingLead.updateMany({
    where: { emailStatus: "sending", updatedAt: { lt: new Date(now().getTime() - STALE_MS) } },
    data: { emailStatus: "queued" },
  });
  out.requeued = stale.count;

  const queued = await prisma.landingLead.findMany({ where: { emailStatus: "queued" }, orderBy: { createdAt: "asc" }, take: 10, select: { id: true } });
  for (const { id } of queued) {
    // Claim it: two workers (or a slow tick) never send the same email twice.
    const claimed = await prisma.landingLead.updateMany({ where: { id, emailStatus: "queued" }, data: { emailStatus: "sending", emailAttempts: { increment: 1 } } });
    if (claimed.count !== 1) continue;
    const lead = await prisma.landingLead.findUnique({
      where: { id },
      include: {
        page: { select: { id: true, title: true, fileKey: true, fileName: true, fileSize: true, fileType: true, client: { select: { name: true, senderEmail: true, senderName: true, replyTo: true } } } },
      },
    });
    if (!lead) continue;
    const done = (data: { emailStatus: string; emailError?: string | null; emailSentAt?: Date | null; emailMessageId?: string | null; emailDelivery?: string | null }) =>
      prisma.landingLead.update({ where: { id }, data: { emailError: null, ...data } });
    // LD1: the page (and its file) was deleted after the lead was queued.
    if (!lead.page) {
      await done({ emailStatus: "skipped_no_file", emailError: "The landing page was deleted before the email went" });
      log(`[landing-email] skipped lead=${id}: landing page deleted`);
      continue;
    }

    if (!isOwnBrand(lead.page.client.name)) {
      await done({ emailStatus: "failed", emailError: "Landing page emails are Torerone only" });
      out.failed++;
      log(`[landing-email] skipped lead=${id}: not Torerone`);
      continue;
    }
    if (!env.RESEND_API_KEY) {
      await done({ emailStatus: "not_configured", emailError: "RESEND_API_KEY is not set on the server" });
      log(`[landing-email] not configured lead=${id} (set RESEND_API_KEY)`);
      continue;
    }
    if (!lead.page.fileKey) {
      await done({ emailStatus: "skipped_no_file", emailError: "The file was removed from the landing page before it was sent" });
      log(`[landing-email] skipped lead=${id} page=${lead.page.id}: no file attached`);
      continue;
    }
    // The file is the thing they asked for: it goes even to an unsubscribed lead.
    if (!leadMaySend(lead, "transactional")) continue;
    const base = apiBase();
    if (!base || !env.JWT_SECRET) {
      await done({ emailStatus: "failed", emailError: "No public API address (API_DOMAIN or PUBLIC_API_URL) for the download and unsubscribe links" });
      out.failed++;
      log(`[landing-email] failed lead=${id}: no public API address`);
      continue;
    }
    const sender = senderOf(lead.page.client);
    const fileName = lead.page.fileName ?? path.basename(lead.page.fileKey);
    const downloadUrl = `${base}/public/leads/verify?t=${encodeURIComponent(leadLinkToken(id, "verify", env.JWT_SECRET))}`;
    const unsubscribeUrl = `${base}/public/unsubscribe?t=${encodeURIComponent(leadLinkToken(id, "unsub", env.JWT_SECRET))}`;
    let attachment: { filename: string; content: string } | null = null;
    try {
      if ((lead.page.fileSize ?? Infinity) <= LANDING_ATTACH_MAX_BYTES) {
        attachment = { filename: fileName, content: (await fs.readFile(path.join(env.STORAGE_DIR, lead.page.fileKey))).toString("base64") };
      }
    } catch {
      attachment = null;
    }
    const input: LeadEmailInput = { firstName: lead.firstName, title: lead.page.title, fileName, fileSize: lead.page.fileSize, downloadUrl, attached: !!attachment, unsubscribeUrl, senderName: sender.name };
    // A mailto unsubscribe only when the sender's domain has a mailbox to receive it.
    const mailto = (await mx(senderDomain(sender.replyTo ?? sender.email))) ? (sender.replyTo ?? sender.email) : null;
    const r = await sendEmail(
      {
        clientId: lead.clientId,
        kind: "lead_file",
        leadId: id,
        to: lead.email,
        from: { email: sender.email, name: sender.name },
        replyTo: sender.replyTo,
        subject: leadEmailSubject(input),
        html: leadEmailHtml(input),
        text: leadEmailText(input),
        headers: unsubscribeHeaders(unsubscribeUrl, mailto),
        ...(attachment ? { attachments: [attachment] } : {}),
      },
      { prisma, apiKey: env.RESEND_API_KEY, fetch: doFetch },
    );
    if (r.status === "accepted") {
      await done({ emailStatus: "sent", emailSentAt: now(), emailMessageId: r.providerId, emailDelivery: null });
      out.sent++;
      log(`[landing-email] sent lead=${id} page=${lead.page.id} from=${sender.email} attached=${!!attachment} provider=${r.providerId ?? "none"} headers=List-Unsubscribe,List-Unsubscribe-Post${mailto ? " mailto=yes" : ""}`);
    } else {
      const reason = r.error ?? "Resend did not accept the email";
      const last = lead.emailAttempts >= MAX_ATTEMPTS;
      await done({ emailStatus: last ? "failed" : "queued", emailError: reason });
      if (last) out.failed++;
      log(`[landing-email] ${last ? "failed" : "will retry"} lead=${id} attempt=${lead.emailAttempts}: ${reason}`);
    }
  }
  return out;
}
