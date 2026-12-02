// Landing page emails (K1, L2): queued leads get the video's file through
// Resend, From the brand's sender address, From name and Reply-To read at send
// time, with a visible unsubscribe link, List-Unsubscribe headers and the
// tracked verify link, and every outcome on the lead's row. Torerone only.
// Prisma and Resend are faked; nothing is sent.
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const storage = mkdtempSync(path.join(os.tmpdir(), "k1-landing-email-"));
process.env.STORAGE_DIR = storage;
const { env } = await import("./env");
const { landingEmailTick, leadEmailHtml } = await import("./landingEmail");
Object.assign(env, { STORAGE_DIR: storage, RESEND_API_KEY: "re_test_key", PUBLIC_API_URL: "https://api.example.test", JWT_SECRET: "landing-email-check" });

type Row = Record<string, any>;
const client: Row = { name: "Torerone", senderEmail: null, senderName: null, replyTo: null };
const dud: Row = { name: "Dud Rents", senderEmail: null, senderName: null, replyTo: null };
const pages: Record<string, Row> = {
  small: { id: "small", title: "How I Run a 50-Video System", fileKey: "c1/landing/small/file.pdf", fileName: "50-Video-System-Playbook.pdf", fileSize: 20, fileType: "application/pdf", client },
  big: { id: "big", title: "Big one", fileKey: "c1/landing/big/file.zip", fileName: "big.zip", fileSize: 30 * 1024 * 1024, fileType: "application/zip", client },
  none: { id: "none", title: "No file", fileKey: null, fileName: null, fileSize: null, fileType: null, client },
  dud: { id: "dud", title: "Dud page", fileKey: "c1/landing/small/file.pdf", fileName: "x.pdf", fileSize: 20, fileType: "application/pdf", client: dud },
};
mkdirSync(path.join(storage, "c1/landing/small"), { recursive: true });
writeFileSync(path.join(storage, "c1/landing/small/file.pdf"), "%PDF-1.4 tiny test");

let leads: Row[] = [];
const lead = (id: string, page: string, extra: Row = {}) => leads.push({ id, landingPageId: page, clientId: page === "dud" ? "c-dud" : "c1", unsubscribedAt: null, firstName: "Jordan", email: `${id}@example.test`, emailStatus: "queued", emailAttempts: 0, emailError: null, emailSentAt: null, createdAt: new Date(leads.length * 1000), updatedAt: new Date(), ...extra });
const matches = (r: Row, where: Row) =>
  Object.entries(where).every(([k, v]) => (v && typeof v === "object" && "lt" in v ? r[k] < v.lt : r[k] === v));
const apply = (r: Row, data: Row) => {
  for (const [k, v] of Object.entries(data)) r[k] = v && typeof v === "object" && "increment" in v ? (r[k] ?? 0) + v.increment : v;
  r.updatedAt = new Date();
  return r;
};
const prisma = {
  landingLead: {
    updateMany: async ({ where, data }: Row) => ({ count: leads.filter((r) => matches(r, where)).map((r) => apply(r, data)).length }),
    findMany: async ({ where, take }: Row) => leads.filter((r) => matches(r, where)).slice(0, take).map((r) => ({ id: r.id })),
    findUnique: async ({ where }: Row) => {
      const r = leads.find((x) => x.id === where.id);
      return r ? { ...r, page: r.landingPageId ? pages[r.landingPageId] : null } : null;
    },
    update: async ({ where, data }: Row) => apply(leads.find((x) => x.id === where.id)!, data),
  },
  emailSend: { create: async ({ data }: Row) => (sends.push(data), { id: `es${sends.length}` }) },
} as never;
const sends: Row[] = [];

const sent: Row[] = [];
let resendStatus = 200;
const fakeFetch = (async (_url: string, init: { body: string }) => {
  const body = JSON.parse(init.body);
  sent.push(body);
  return new Response(resendStatus === 200 ? `{"id":"em_${sent.length}"}` : '{"message":"The torerone.com domain is not verified."}', { status: resendStatus });
}) as unknown as typeof fetch;
const logs: string[] = [];
let mailbox = true;
const run = () => landingEmailTick({ prisma, fetch: fakeFetch, log: (l) => logs.push(l), mx: async () => mailbox });
const byId = (id: string) => leads.find((l) => l.id === id)!;

// 1. A small file goes as an attachment plus the tracked verify link, From the default sender and name.
lead("a", "small");
await run();
assert.equal(byId("a").emailStatus, "sent");
assert.ok(byId("a").emailSentAt instanceof Date);
assert.equal(byId("a").emailMessageId, "em_1", "Resend's id is kept on the lead");
assert.equal(sent.length, 1);
assert.equal(sent[0]!.from, '"Tyrone Madison" <tyrone@torerone.com>', "default sender and From name when Settings has none");
assert.equal(sent[0]!.reply_to, undefined, "no Reply-To: replies go to the sender");
assert.deepEqual(sends[0], { clientId: "c1", kind: "lead_file", toEmail: "a@example.test", fromEmail: "tyrone@torerone.com", fromName: "Tyrone Madison", replyTo: null, subject: sent[0]!.subject, leadId: "a", status: "accepted", error: null, providerId: "em_1" });
assert.deepEqual(sent[0]!.to, ["a@example.test"]);
assert.equal(sent[0]!.attachments[0].filename, "50-Video-System-Playbook.pdf");
assert.equal(Buffer.from(sent[0]!.attachments[0].content, "base64").toString(), "%PDF-1.4 tiny test");
assert.match(sent[0]!.html, /href="https:\/\/api\.example\.test\/public\/leads\/verify\?t=a\.[A-Za-z0-9_-]{32}"/, "the download button is the tracked verify link");
assert.match(sent[0]!.subject, /How I Run a 50-Video System/);
// Unsubscribe: a visible link, the https one-click header, a mailto when the domain has a mailbox, and the one-click Post header.
assert.match(sent[0]!.html, /<a href="https:\/\/api\.example\.test\/public\/unsubscribe\?t=a\.[A-Za-z0-9_-]{32}"[^>]*>Unsubscribe<\/a>/);
assert.match(sent[0]!.headers["List-Unsubscribe"], /^<https:\/\/api\.example\.test\/public\/unsubscribe\?t=a\.[A-Za-z0-9_-]{32}>, <mailto:tyrone@torerone\.com\?subject=unsubscribe>$/);
assert.equal(sent[0]!.headers["List-Unsubscribe-Post"], "List-Unsubscribe=One-Click");
assert.match(sent[0]!.text, /Unsubscribe: https:\/\/api\.example\.test\/public\/unsubscribe\?t=a\./, "plain-text part too");
assert.notEqual(sent[0]!.html.match(/verify\?t=([^"]+)/)![1], sent[0]!.html.match(/unsubscribe\?t=([^"]+)/)![1], "verify and unsubscribe tokens differ");

// 2. The sender address, From name and Reply-To are read at send time: a change takes effect on the next email.
Object.assign(client, { senderEmail: "hello@torerone.com", senderName: "Tyrone at Torerone", replyTo: "tye@mail.grokbot.com" });
mailbox = false;
lead("b", "small");
await run();
assert.equal(sent[1]!.from, '"Tyrone at Torerone" <hello@torerone.com>');
assert.equal(sent[1]!.reply_to, "tye@mail.grokbot.com");
assert.match(sent[1]!.html, /Tyrone at Torerone<\/p>/, "signed with the From name");
assert.ok(!sent[1]!.headers["List-Unsubscribe"].includes("mailto:"), "no mailbox on the domain: https only");
assert.equal(sends[1]!.replyTo, "tye@mail.grokbot.com");
mailbox = true;
Object.assign(client, { senderEmail: "tyrone@torerone.com", senderName: null, replyTo: null });
lead("b2", "small");
await run();
assert.equal(sent[2]!.from, '"Tyrone Madison" <tyrone@torerone.com>');
assert.equal(sent[2]!.reply_to, undefined);

// 3. Too big to attach: the link alone.
lead("c", "big");
await run();
assert.equal(byId("c").emailStatus, "sent");
assert.equal(sent[3]!.attachments, undefined);
assert.match(sent[3]!.html, /Download the file/);

// 4. The file was removed after the lead came in: skipped, with the reason.
lead("d", "none");
await run();
assert.equal(byId("d").emailStatus, "skipped_no_file");
assert.equal(sent.length, 4);

// 4b. LD1: the landing page was deleted after the lead came in (its link is null): skipped, nothing sent.
lead("d2", null as never);
await run();
assert.equal(byId("d2").emailStatus, "skipped_no_file");
assert.match(byId("d2").emailError, /landing page was deleted/);
assert.equal(sent.length, 4);

// 5. Resend refuses (domain not verified): retried, then failed with Resend's words.
resendStatus = 403;
lead("e", "small");
await run();
assert.equal(byId("e").emailStatus, "queued", "first failure is retried");
assert.match(byId("e").emailError, /403/);
await run();
await run();
assert.equal(byId("e").emailStatus, "failed");
assert.equal(byId("e").emailAttempts, 3);
assert.match(byId("e").emailError, /domain is not verified/);
assert.ok(logs.some((l) => l.includes("[landing-email] failed lead=e")));
resendStatus = 200;

// 6. No Resend key on the server: not_configured, nothing sent.
Object.assign(env, { RESEND_API_KEY: "" });
const before = sent.length;
lead("f", "small");
await run();
assert.equal(byId("f").emailStatus, "not_configured");
assert.match(byId("f").emailError, /RESEND_API_KEY/);
assert.equal(sent.length, before);
Object.assign(env, { RESEND_API_KEY: "re_test_key" });

// 6b. Torerone only: another brand's lead is never sent.
const beforeDud = sent.length;
lead("dud1", "dud");
await run();
assert.equal(byId("dud1").emailStatus, "failed");
assert.match(byId("dud1").emailError, /Torerone only/);
assert.equal(sent.length, beforeDud);

// 6c. Unsubscribed, then asked again: the file they asked for still goes (it is transactional).
lead("u1", "small", { unsubscribedAt: new Date() });
await run();
assert.equal(byId("u1").emailStatus, "sent");
assert.ok(sent.at(-1)!.headers["List-Unsubscribe"]);

// 7. Only queued rows are sent, once: a sent row is never sent again; a stale "sending" row is requeued.
const settled = sent.length;
await run();
assert.equal(sent.length, settled);
lead("g", "small", { emailStatus: "sending", updatedAt: new Date(Date.now() - 11 * 60_000) });
const r = await run();
assert.equal(r.requeued, 1);
assert.equal(byId("g").emailStatus, "sent");

// The body escapes what a lead typed.
assert.ok(!leadEmailHtml({ firstName: "<script>", title: "T", fileName: "f.pdf", fileSize: 1, downloadUrl: null, attached: true, unsubscribeUrl: "https://x.test/u", senderName: "<b>" }).includes("<script>"));

console.log("landingEmail.check: ok");
