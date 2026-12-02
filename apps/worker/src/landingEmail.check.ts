// Landing page emails (K1): queued leads get the video's file through Resend,
// From the brand's sender setting read at send time, with every outcome on
// the lead's row. Prisma and Resend are faked; nothing is sent.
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
const client: Row = { senderEmail: null };
const pages: Record<string, Row> = {
  small: { id: "small", title: "How I Run a 50-Video System", fileKey: "c1/landing/small/file.pdf", fileName: "50-Video-System-Playbook.pdf", fileSize: 20, fileType: "application/pdf", client },
  big: { id: "big", title: "Big one", fileKey: "c1/landing/big/file.zip", fileName: "big.zip", fileSize: 30 * 1024 * 1024, fileType: "application/zip", client },
  none: { id: "none", title: "No file", fileKey: null, fileName: null, fileSize: null, fileType: null, client },
};
mkdirSync(path.join(storage, "c1/landing/small"), { recursive: true });
writeFileSync(path.join(storage, "c1/landing/small/file.pdf"), "%PDF-1.4 tiny test");

let leads: Row[] = [];
const lead = (id: string, page: string, extra: Row = {}) => leads.push({ id, landingPageId: page, firstName: "Jordan", email: `${id}@example.test`, emailStatus: "queued", emailAttempts: 0, emailError: null, emailSentAt: null, createdAt: new Date(leads.length * 1000), updatedAt: new Date(), ...extra });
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
      return r ? { ...r, page: pages[r.landingPageId] } : null;
    },
    update: async ({ where, data }: Row) => apply(leads.find((x) => x.id === where.id)!, data),
  },
} as never;

const sent: Row[] = [];
let resendStatus = 200;
const fakeFetch = (async (_url: string, init: { body: string }) => {
  const body = JSON.parse(init.body);
  sent.push(body);
  return new Response(resendStatus === 200 ? '{"id":"em_1"}' : '{"message":"The torerone.com domain is not verified."}', { status: resendStatus });
}) as unknown as typeof fetch;
const logs: string[] = [];
const run = () => landingEmailTick({ prisma, fetch: fakeFetch, log: (l) => logs.push(l) });
const byId = (id: string) => leads.find((l) => l.id === id)!;

// 1. A small file goes as an attachment plus a signed download link, From the default sender.
lead("a", "small");
await run();
assert.equal(byId("a").emailStatus, "sent");
assert.ok(byId("a").emailSentAt instanceof Date);
assert.equal(sent.length, 1);
assert.equal(sent[0]!.from, "Torerone <tyrone@torerone.com>", "default sender when Settings has none");
assert.deepEqual(sent[0]!.to, ["a@example.test"]);
assert.equal(sent[0]!.attachments[0].filename, "50-Video-System-Playbook.pdf");
assert.equal(Buffer.from(sent[0]!.attachments[0].content, "base64").toString(), "%PDF-1.4 tiny test");
assert.match(sent[0]!.html, /https:\/\/api\.example\.test\/files\/c1\/landing\/small\/file\.pdf\?e=\d+&amp;s=/);
assert.match(sent[0]!.subject, /How I Run a 50-Video System/);

// 2. The configured sender is read at send time: a change takes effect on the next email.
client.senderEmail = "hello@torerone.com";
lead("b", "small");
await run();
assert.equal(sent[1]!.from, "Torerone <hello@torerone.com>");
client.senderEmail = "tyrone@torerone.com";
lead("b2", "small");
await run();
assert.equal(sent[2]!.from, "Torerone <tyrone@torerone.com>");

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

// 7. Only queued rows are sent, once: a sent row is never sent again; a stale "sending" row is requeued.
await run();
assert.equal(sent.length, before);
lead("g", "small", { emailStatus: "sending", updatedAt: new Date(Date.now() - 11 * 60_000) });
const r = await run();
assert.equal(r.requeued, 1);
assert.equal(byId("g").emailStatus, "sent");

// The body escapes what a lead typed.
assert.ok(!leadEmailHtml({ firstName: "<script>", title: "T", fileName: "f.pdf", fileSize: 1, downloadUrl: null, attached: true }).includes("<script>"));

console.log("landingEmail.check: ok");
