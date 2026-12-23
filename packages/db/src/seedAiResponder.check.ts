// The Dud Rents seed knowledge of the AI Responder: two hand-written files
// that are pinned in every prompt. A price, a name or a stray handle in them
// would reach a customer, and every number in them is one the reply guard
// lets through. Pure: this only reads the two files. Then the loader that
// puts them in a brand's knowledge base, on a Prisma made of arrays: it
// makes two pinned study rows, switches the assistant line off once, saves
// the two links where an account has none, a second run changes nothing, a
// changed file updates its row, what a person edited is kept, it turns
// nothing on, and only Dud Rents gets any of it. Last, the wall between the
// two scopes of KnowledgeFile: a responder row never reaches a Studio prompt
// and a studio row never reaches a reply.
import assert from "node:assert/strict";
import fs from "node:fs";
import type { PrismaClient } from "@prisma/client";
import { dmAiLinkKey, dmAiSettingsOf, dmAiSettingsPatchSchema } from "@toreroflow/core";
import { groundingFor } from "./grounding";
import { KB_SCOPE, responderDocs } from "./responderKnowledge";
import { SEED_LINKS, seedAiResponder } from "./seedAiResponder";

const dir = new URL("../prisma/seed/ai-responder/dud-rents/", import.meta.url);
const read = (name: string): string => fs.readFileSync(new URL(name, dir), "utf8").replace(/\r/g, "");
const answers = read("answers.md");
const style = read("style.md");

/** The public line of dudrents.com (business.phone in its lib/config.ts). */
const BUSINESS_PHONE = "(561) 517-3771";
const HANDLES = ["@dud.rents_", "@dudthecarguy"];
/** The two study rows are pinned together inside 28 000 characters (core pinKnowledge), their two titles included. */
const MAX_CHARS = 27_960;

const BANNED: [RegExp, string][] = [
  [/[\u2014\u2013]/, "an em or en dash"],
  [/\b(tyrone|madison|torerone|toreroflow)\b/i, "an agency name"],
  [/\$\s?\d/, "a dollar amount"],
  [/%|\d\s*percent/i, "a percent"],
  [/\d+k?\s*\/\s*(\d+\s*)?(days?|wk|weeks?|hrs?|hours?|mo|months?|daily|miles?)\b/i, "a typed total such as NNN/N days"],
  [/\b\d{2}\s*\/\s*\d{2}\b/, "a split such as 50/50"],
  [/[\w.+-]+@[\w-]+\.[a-z]{2,}/i, "an email address"],
  // ponytail: capitalised street words only. The digit rule below already stops a house number of 3 or more digits.
  [/\b\d{1,5}\s+([A-Z][\w']*\s+){1,3}(St|Street|Ave|Avenue|Blvd|Boulevard|Rd|Road|Dr|Drive|Ln|Lane|Ct|Court|Hwy|Highway|Way)\b/, "a street address"],
  [/household/i, "the insurance workaround"],
  [/tell (your|the|their) insur/i, "advice about an insurer"],
];

for (const [name, text] of [["answers.md", answers], ["style.md", style]] as const) {
  for (const [re, what] of BANNED) assert.equal(text.match(re)?.[0], undefined, `${name} holds ${what}`);
  for (const h of text.match(/@[\w.]*\w/g) ?? []) assert.ok(HANDLES.includes(h), `${name} names ${h}, only the two accounts may appear`);
  // Every run of 3 or more digits is a part of the business number: no price, no year, no ZIP, no other phone. A car's name (C300, S580, 530i) is none of these.
  for (const n of text.match(/(?<![A-Z\d])\d{3,}(?![\di])/g) ?? []) assert.ok(BUSINESS_PHONE.includes(n), `${name} holds the number ${n}`);
}

assert.ok(answers.includes(BUSINESS_PHONE), "answers.md holds the business number for the wants a person case");
assert.match(answers, /full coverage/i, "answers.md says full coverage is required");
assert.match(answers, /does not sell insurance/i, "answers.md says Dud Rents does not sell insurance");
// The delivery answer fits the rules around it: a picked car gets its link and no question about days, and "might be free" is no deal.
assert.match(answers, /then give the fee of that county[^\n]*A car is picked: its page link when it was not sent yet, not a question\. Ask the days only when they want a price for their days\.$/m);
assert.match(answers, /^- Never make, accept or hint at a deal \(delivery right by West Palm Beach aside, see Delivery\)\./m);
// "bmw amg" was once answered with a lesson about who makes what. It is a choice to ask.
assert.match(answers, /^- Go for the booking, not for being right\.[^\n]*ask which one as a quick choice[^\n]*"BMW AMG"/m);
for (const h of HANDLES) assert.ok(style.includes(h), `style.md covers ${h}`);
// The fixed rule sends nothing to a bare greeting (unsure). The style guide sits in the same prompt and must not say greet back.
assert.match(style, /only a greeting[^\n]*gets no reply[^\n]*`unsure`/, "style.md says a first message that is only a greeting gets no reply");
assert.ok(answers.length + style.length <= MAX_CHARS, `the two files are ${answers.length + style.length} characters, over ${MAX_CHARS}`);

// The loader, with no database: the tables it touches as arrays. A where is read the way Prisma reads the plain
// ones: every field it names must match, and a field it does not name filters nothing.
type Row = Record<string, any>;
function fakeDb(seed: { brand?: Row; accounts?: Row[]; settings?: Row[]; files?: Row[] } = {}) {
  const files = seed.files ?? [];
  const brands = seed.brand ? [seed.brand] : [];
  const accounts = seed.accounts ?? [];
  const settings = seed.settings ?? [];
  /** Every write, in order. */
  const log: string[] = [];
  const keyOf = (w: Row) => w.clientId_scope_sourceUrl as { clientId: string; scope: string; sourceUrl: string };
  const find = (w: Row) => files.find((r) => r.clientId === keyOf(w).clientId && r.scope === keyOf(w).scope && r.sourceUrl === keyOf(w).sourceUrl);
  const matches = (r: Row, where: Row) => Object.entries(where).every(([k, v]) => (v && typeof v === "object" ? r[k] !== v.not : r[k] === v));
  const upsertIn = (table: Row[], key: string, name: string) => async ({ where, create, update }: Row) => {
    log.push(`${name} ${where[key]}`);
    const had = table.find((r) => r[key] === where[key]);
    return had ? Object.assign(had, update) : (table.push({ ...create }), create);
  };
  const db = {
    client: { findUnique: async ({ where }: Row) => ({ dud: { name: "Dud Rents" }, other: { name: "Sample Bakery" } })[where.id as string] ?? null },
    knowledgeFile: {
      findUnique: async ({ where }: Row) => find(where) ?? null,
      findMany: async ({ where }: Row) => files.filter((r) => matches(r, where)),
      create: async ({ data }: Row) => (log.push(`file ${data.sourceUrl}`), files.push({ ...data }), data),
      update: async ({ where, data }: Row) => (log.push(`file ${keyOf(where).sourceUrl}`), Object.assign(find(where)!, data)),
    },
    dmAiBrand: { upsert: upsertIn(brands, "clientId", "brand") },
    dmAccount: {
      findMany: async ({ where }: Row) =>
        accounts.filter((a) => matches(a, where)).map((a) => ({ id: a.id, username: a.username, aiSettings: settings.find((s) => s.dmAccountId === a.id) ?? null })),
    },
    dmAiSettings: { upsert: upsertIn(settings, "dmAccountId", "links") },
    knowledgeNote: { findMany: async () => [] },
    contentIdea: { findMany: async () => [] },
  } as unknown as PrismaClient;
  return { db, files, brands, accounts, settings, log };
}
const at = new Date("2026-12-20T15:00:00Z");

// Dud Rents on the day of the first run. A person saved the Claude key, so the brand row is there with the
// assistant line still on, its default. The rental account has a voice saved and no links, the personal account has
// no settings row. Next to them, what the loader must never touch: a TikTok account, another brand's Instagram
// account, and a Studio file that even carries the sourceUrl of a study row.
const STUDIO_FILE = { clientId: "dud", scope: "studio", sourceUrl: "seed:dud-rents/answers.md", kind: "text", name: "Brand voice.txt", status: "ready", extractedText: "Our content pillars." };
const main = fakeDb({
  brand: { clientId: "dud", disclose: true, anthropicKeyEnc: "enc", updatedById: "u1" },
  accounts: [
    { id: "a-rents", clientId: "dud", platform: "instagram", username: "dud.rents_" },
    { id: "a-guy", clientId: "dud", platform: "instagram", username: "dudthecarguy" },
    { id: "a-tt", clientId: "dud", platform: "tiktok", username: "dud.rents_" },
    { id: "a-other", clientId: "other", platform: "instagram", username: "sample.bakery" },
  ],
  settings: [{ dmAccountId: "a-rents", enabled: false, mode: "drafts", instructions: "Short and plain.", links: [] }],
  files: [{ ...STUDIO_FILE }],
});
const study = () => main.files.filter((r) => r.scope === KB_SCOPE && r.kind === "study");
const row = (file: string) => study().find((r) => r.sourceUrl === `seed:dud-rents/${file}`)!;
const settingsOf = (id: string) => main.settings.find((s) => s.dmAccountId === id)!;

assert.deepEqual(await seedAiResponder(main.db, "dud", undefined, at), {
  files: { "answers.md": "created", "style.md": "created" },
  assistantLine: "off",
  links: { "dud.rents_": "saved", dudthecarguy: "saved" },
});
assert.equal(study().length, 2, "one row for each file");
for (const r of study()) {
  assert.equal(r.clientId, "dud");
  assert.equal(r.scope, KB_SCOPE, "the rows are the Responder's, so Ideas and Studio never read them");
  assert.equal(r.status, "ready");
  assert.equal(r.fetchedAt, at);
  assert.match(r.name, /^DM study: (answers|style)$/);
}
assert.equal(row("answers.md").extractedText, answers, "the row holds the file, word for word");
assert.equal(row("style.md").extractedText, style);

// Decision Q4, no assistant line: off, on this first run only, and nothing else of the brand row moved.
assert.deepEqual(main.brands, [{ clientId: "dud", disclose: false, anthropicKeyEnc: "enc", updatedById: "u1" }], "the assistant line is off after the first run");
assert.equal(main.log[0], "brand dud", "the line goes off before any row is made, so a run that stops halfway cannot leave rows behind with the line still on");

// Decision Q5, the links, the 1 on 1 first: saved on both Instagram accounts, in the shape the How it answers sheet saves and core reads.
assert.deepEqual(SEED_LINKS.map((l) => l.url), ["https://dudrents.com/book/book-a-1-on-1", "https://dudrents.com/invest", "https://stan.store/dudthecarguy"], "the 1 on 1, the investor page and the ebook page");
assert.match(SEED_LINKS[0].label, /\bcall\b/i, "core knows the link to book a call by that word");
for (const l of SEED_LINKS) assert.ok(answers.includes(l.url.replace("https://", "")), `answers.md sends ${l.label}`);
assert.deepEqual(dmAiSettingsPatchSchema.parse({ links: SEED_LINKS }).links, SEED_LINKS, "the links pass the schema of the settings route");
for (const id of ["a-rents", "a-guy"]) {
  assert.deepEqual(settingsOf(id).links, SEED_LINKS, `${id} has the links`);
  assert.deepEqual(dmAiSettingsOf(settingsOf(id)).links.map((l) => dmAiLinkKey(l.url)), ["dudrents.com/book/book-a-1-on-1", "dudrents.com/invest", "stan.store/dudthecarguy"], "core reads them back as links a reply may keep");
  assert.equal(dmAiSettingsOf(settingsOf(id)).enabled, false, "it turns nothing on");
  assert.equal(dmAiSettingsOf(settingsOf(id)).mode, "drafts", "and never sets autopilot");
}
assert.deepEqual(Object.keys(settingsOf("a-guy")).sort(), ["dmAccountId", "links"], "a settings row it makes holds the links and nothing else: every other field is the safe default");
assert.deepEqual({ ...settingsOf("a-rents"), links: null }, { dmAccountId: "a-rents", enabled: false, mode: "drafts", instructions: "Short and plain.", links: null }, "the rest of an account's settings stays as it was");
assert.equal(main.settings.length, 2, "the TikTok account and the other brand's account get nothing");

// A second run writes nothing.
main.log.length = 0;
assert.deepEqual(await seedAiResponder(main.db, "dud"), {
  files: { "answers.md": "same", "style.md": "same" },
  assistantLine: "left",
  links: { "dud.rents_": "kept", dudthecarguy: "kept" },
});
assert.deepEqual(main.log, [], "running it twice changes nothing");
assert.equal(study().length, 2, "and never makes a second copy");

// The file changed in the repo: its row follows. The other row is untouched.
const newer = (file: string) => (file === "answers.md" ? `${answers}\n- One more answer.` : read(file));
assert.deepEqual((await seedAiResponder(main.db, "dud", newer)).files, { "answers.md": "updated", "style.md": "same" });
assert.ok(row("answers.md").extractedText.endsWith("- One more answer."));
assert.deepEqual(main.log, ["file seed:dud-rents/answers.md"]);

// An account from before the 1 on 1 holds the first two: it gets the third in front, once, and keeps what a person added.
const mine = { label: "Fleet", url: "https://dudrents.com/fleet" };
settingsOf("a-guy").links = [...SEED_LINKS.slice(1), mine];
assert.deepEqual((await seedAiResponder(main.db, "dud", newer)).links, { "dud.rents_": "kept", dudthecarguy: "added" });
assert.deepEqual(settingsOf("a-guy").links, [...SEED_LINKS, mine]);
assert.equal((await seedAiResponder(main.db, "dud", newer)).links.dudthecarguy, "kept");
settingsOf("a-guy").links = SEED_LINKS.map((l) => ({ ...l }));

// What a person changed stays, whatever the files say now: the text of a study row, the assistant line turned
// back on, and an account's own links.
row("style.md").extractedText = "Edited by a person.";
main.brands[0]!.disclose = true;
settingsOf("a-rents").links = [{ label: "Booking page", url: "https://dudrents.com/fleet" }];
main.log.length = 0;
assert.deepEqual(await seedAiResponder(main.db, "dud", (file) => `${read(file)}\nA newer file.`), {
  files: { "answers.md": "updated", "style.md": "kept" },
  assistantLine: "left",
  links: { "dud.rents_": "kept", dudthecarguy: "kept" },
});
assert.equal(row("style.md").extractedText, "Edited by a person.", "a person's edit is never overwritten");
assert.equal(main.brands[0]!.disclose, true, "a person turned the assistant line back on: no later run switches it off again");
assert.deepEqual(settingsOf("a-rents").links, [{ label: "Booking page", url: "https://dudrents.com/fleet" }], "links a person saved are never overwritten");
assert.deepEqual(main.log, ["file seed:dud-rents/answers.md"], "only the row nobody touched followed its file");

// An account connected after the first run gets its links on the next one. The line is still left alone.
main.accounts.push({ id: "a-new", clientId: "dud", platform: "instagram", username: null });
const later = await seedAiResponder(main.db, "dud", (file) => `${read(file)}\nA newer file.`);
assert.deepEqual([later.assistantLine, later.links], ["left", { "dud.rents_": "kept", dudthecarguy: "kept", "a-new": "saved" }]);
assert.deepEqual(settingsOf("a-new").links, SEED_LINKS);
assert.equal(main.brands[0]!.disclose, true);

// A brand nobody set up yet: its brand row is made with the line off and nothing else. With no Instagram account
// connected, no links are saved and no account is made for them.
const bare = fakeDb();
assert.deepEqual(await seedAiResponder(bare.db, "dud"), { files: { "answers.md": "created", "style.md": "created" }, assistantLine: "off", links: {} });
assert.deepEqual(bare.brands, [{ clientId: "dud", disclose: false }]);
assert.equal(bare.settings.length + bare.accounts.length, 0);

// Only Dud Rents: these are its answers, its voice, its phone number, its line and its links.
main.log.length = 0;
await assert.rejects(seedAiResponder(main.db, "other"), /not Dud Rents/);
await assert.rejects(seedAiResponder(main.db, "nobody"), /No brand has that id/);
assert.deepEqual(main.log, [], "another brand gets no row, no brand setting and no links");

// The wall between the two scopes. The brand now holds its Studio file and the Responder's rows: the two study rows,
// a correction, a page that needs a look and a whole-site row. Each reader of KnowledgeFile in this package gets only its own.
main.files.push(
  { clientId: "dud", scope: KB_SCOPE, kind: "correction", name: "Correction, Dec 20", status: "ready", extractedText: "When they ask: a sample question\nSay: a sample answer", sourceUrl: "draft:d1" },
  { clientId: "dud", scope: KB_SCOPE, kind: "page", name: "example.com/old", status: "review", extractedText: "A page that needs a look.", sourceUrl: "https://example.com/old" },
  { clientId: "dud", scope: KB_SCOPE, kind: "site", name: "example.com", status: "ready", extractedText: "The site row holds no text of its own.", sourceUrl: "https://example.com/" },
);
// 1. The loader finds its rows by [clientId, scope, sourceUrl]: the Studio file with the same sourceUrl was never read as a study row and never written over.
assert.deepEqual(main.files.find((r) => r.scope === "studio"), STUDIO_FILE, "the loader leaves a Studio file alone");
// 2. groundingFor, the block behind the Ideas, Studio, analysis, insights and Super generate prompts: the Studio file and no responder row.
const block = await groundingFor(main.db, "dud");
assert.ok(block.includes(STUDIO_FILE.name) && block.includes(STUDIO_FILE.extractedText), "the brand's own Studio file is in the Studio prompts");
for (const r of main.files.filter((x) => x.scope === KB_SCOPE)) {
  assert.ok(!block.includes(r.name) && !block.includes(r.extractedText.slice(0, 30)), `the responder row "${r.name}" reached a Studio prompt`);
}
// 3. responderDocs, what a reply is written from: the ready responder rows and no Studio file.
const docs = await responderDocs(main.db, "dud");
assert.deepEqual(docs.map((d) => d.title).sort(), ["Correction, Dec 20", "DM study: answers", "DM study: style"], "a reply reads the ready responder rows: no Studio file, no row that needs a look, no whole-site row");
assert.ok(!docs.some((d) => d.text.includes(STUDIO_FILE.extractedText)), "a Studio file never reaches a reply");

console.log(`seedAiResponder.check ok (answers ${answers.length}, style ${style.length} characters, loader ok, scopes ok)`);
