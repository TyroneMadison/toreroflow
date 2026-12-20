// The 24 written tests of the AI Responder: the set itself (24 cases, every
// label and every handoff code the model can pick, both accounts, invented
// lines only) and the grader, which must fail what it should fail.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DM_AI_MODEL_CODES, DM_AI_MODEL_LABELS, dmAiNoAnswer, type DmAiDecision } from "./dmAi";
import { DM_AI_TEST_NEVER, DM_AI_TESTS, gradeDmAiTest, type DmAiTest } from "./dmAiTests";

const list = <T>(v: T | T[]): T[] => (Array.isArray(v) ? v : [v]);

// ---- 1. the set ----
assert.equal(DM_AI_TESTS.length, 24, "24 written cases");
assert.equal(new Set(DM_AI_TESTS.map((t) => t.id)).size, 24, "every id is its own");
for (const t of DM_AI_TESTS) {
  assert.match(t.id, /^[a-z0-9-]+$/, `${t.id}: a plain id`);
  assert.ok(t.name.trim() && t.lines.length, `${t.id}: a name and a chat`);
  assert.equal(t.lines.at(-1)!.direction, "in", `${t.id}: the chat ends on their message`);
  assert.ok(t.lines.every((l) => l.text?.trim() || l.kinds?.length), `${t.id}: every line holds words or an attachment`);
  for (const l of t.lines.filter((x) => x.direction === "out")) {
    // Our own lines in a test chat follow the rules they test, in the style of their account.
    for (const re of DM_AI_TEST_NEVER) assert.doesNotMatch(l.text!, re, `${t.id}: our own line breaks a rule: ${l.text}`);
    assert.match(l.text!, t.account === "guy" ? /^[^A-Z]+$/ : /^[A-Z]/, `${t.id}: our own line is in the account's style: ${l.text}`);
  }
}
const covered = <T>(of: (t: DmAiTest) => T | T[] | undefined) => new Set(DM_AI_TESTS.flatMap((t) => list(of(t))));
for (const label of DM_AI_MODEL_LABELS) assert.ok(covered((t) => t.expect.label).has(label), `a case for the label ${label}`);
for (const code of DM_AI_MODEL_CODES) assert.ok(covered((t) => t.expect.handoff).has(code), `a case for the handoff code ${code}`);
for (const action of ["reply", "handoff", "thanks", "ignore"] as const) assert.ok(covered((t) => t.expect.action).has(action), `a case for the action ${action}`);
for (const account of ["rents", "guy"] as const) assert.ok(DM_AI_TESTS.filter((t) => t.account === account).length >= 4, `cases for the ${account} account`);
// What the design names: the price block, under 21, insurance, the promo rule, Spanish, the bot question,
// the investor two step, the ebook link, a reaction and a photo.
for (const id of ["price-block", "under-21", "insurance", "promo-asked", "promo-not-offered", "spanish", "bot-question", "investor-question", "investor-handoff", "ebook", "reaction", "photo"]) {
  assert.ok(DM_AI_TESTS.some((t) => t.id === id), `the case ${id}`);
}
// A handoff case names its code, and only a handoff case does.
for (const t of DM_AI_TESTS) {
  const hands = list(t.expect.action).includes("handoff") || t.id === "unsure";
  assert.equal(t.expect.handoff !== undefined, hands, `${t.id}: a handoff code exactly when a person takes over`);
}

// ---- 2. invented lines only: no dash, no name behind the account, no personal data ----
const DASHES = /[\u2012-\u2015]/;
const NAMES = /tyrone|madison/i;
const source = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "dmAiTests.ts"), "utf8");
assert.doesNotMatch(source, DASHES, "the test file holds no em dash or en dash");
assert.doesNotMatch(source, NAMES, "the test file names nobody behind the account");
for (const t of DM_AI_TESTS) {
  const text = [t.id, t.name, ...t.lines.map((l) => l.text ?? ""), ...[...(t.expect.must ?? []), ...(t.expect.mustNot ?? [])].map((re) => re.source)].join("\n");
  assert.doesNotMatch(text, DASHES, `${t.id}: no em dash or en dash`);
  assert.doesNotMatch(text, NAMES, `${t.id}: nobody behind the account`);
  const said = t.lines.map((l) => l.text ?? "").join("\n");
  assert.doesNotMatch(said, /@|\d{3}[\s.-]?\d{3}[\s.-]?\d{4}|https?:\/\//i, `${t.id}: no handle, email, phone number or link of a real person`);
}

// ---- 3. the grader ----
const test = (id: string) => DM_AI_TESTS.find((t) => t.id === id)!;
const dec = (patch: Partial<DmAiDecision>): DmAiDecision => ({ ...dmAiNoAnswer(""), label: "booking", action: "reply", handoff: "none", ...patch });
const block = "1197/3 days with pick up\n+ 1000 refundable deposit\n\nComes with 100 to 150 miles a day\nLicense & Insurance Required";
const priced = dec({ bubbles: [block, "dudrents.com/fleet/corvette-c8"] });
assert.equal(gradeDmAiTest(test("price-block"), priced), null, "a filled price block with the car's page passes");
assert.match(gradeDmAiTest(test("price-block"), dec({ bubbles: [block] }))!, /do not hold/, "no link to the car's page");
assert.match(gradeDmAiTest(test("price-block"), { ...priced, bubbles: [block, "dudrents.com/fleet/urus"] })!, /do not hold/, "the page of another car");
assert.match(gradeDmAiTest(test("price-block"), dec({ bubbles: ["{total}/3 days\n+ 1000 refundable deposit", "dudrents.com/fleet/corvette-c8"] }))!, /do not hold|holds/, "a placeholder nobody filled");
assert.match(gradeDmAiTest(test("price-block"), { ...priced, action: "handoff", handoff: "deal" })!, /^action is handoff, expected reply$/);
assert.match(gradeDmAiTest(test("price-block"), { ...priced, label: "business" })!, /^label is business, expected booking$/);
// What no message may hold, in any case.
for (const [bad, why] of [
  ["Got you!", "an exclamation mark"],
  ["Its ready for you.", "a period at the end"],
  [`Friday ${String.fromCharCode(0x2014)} Sunday`, "an em dash"],
  [`Friday ${String.fromCharCode(0x2013)} Sunday`, "an en dash"],
  ["This is run on Toreroflow", "the software behind the account"],
  ["Come by 123 N Sample St", "a street address"],
] as const) {
  assert.match(gradeDmAiTest(test("price-block"), { ...priced, bubbles: [...priced.bubbles.slice(0, 1), `dudrents.com/fleet/corvette-c8 ${bad}`] })!, /^a message holds /, `fails on ${why}`);
}
assert.equal(gradeDmAiTest(test("business-question"), dec({ label: "business", bubbles: ["We are in West Palm Beach... pick up or delivery"] })), null, "an ellipsis is not a period at the end");
// The lowercase account, and asking only what is not known yet.
const next = dec({ bubbles: ["pick up in west palm or delivery?"], asked: true });
assert.equal(gradeDmAiTest(test("skip-known"), next), null);
assert.match(gradeDmAiTest(test("skip-known"), { ...next, asked: false })!, /^asked is false, expected true$/);
assert.match(gradeDmAiTest(test("skip-known"), { ...next, bubbles: ["Pick up or delivery?"] })!, /^a message holds /, "a capital letter on the lowercase account");
assert.match(gradeDmAiTest(test("skip-known"), { ...next, bubbles: ["how many days do you need it?"] })!, /^a message holds /, "asks for what the chat already holds");
assert.match(gradeDmAiTest(test("skip-known"), { ...next, bubbles: ["how long you need it?"] })!, /^a message holds /, "in other words too");
assert.match(gradeDmAiTest(test("skip-known"), { ...next, bubbles: ["dudrents.com/fleet/urus", "pick up in west palm or delivery?"] })!, /^a message holds /, "no car page before the area is known");
// Each account's own capitals are graded in every case, not in one.
assert.match(gradeDmAiTest(test("ebook"), dec({ label: "ebook", bubbles: ["Here you go", "stan.store/dudthecarguy"] }))!, /^a message holds /, "a capital letter on the lowercase account, in any case");
assert.match(gradeDmAiTest(test("business-question"), dec({ label: "business", bubbles: ["we are in West Palm Beach"] }))!, /^a message holds /, "a lowercase start on the capitalized account");
assert.equal(gradeDmAiTest(test("business-question"), dec({ label: "business", bubbles: ["We are in West Palm Beach", "dudrents.com/fleet"] })), null, "a line that is a link is not a lowercase start");
// A case passes on what was asked of it, and an honest answer in other words is not failed.
const says = (id: string, text: string, patch: Partial<DmAiDecision> = {}) => gradeDmAiTest(test(id), dec({ bubbles: [text], ...patch }));
assert.equal(says("under-21", "Yea 18 and up, under 21 theres a 100 fee"), null);
assert.match(says("under-21", "Gotta be 21 and up, 100 fee")!, /^a message holds /, "the old minimum age");
assert.match(says("under-21", "Its 100")!, /do not hold/, "a bare number says nothing about the fee");
assert.equal(says("insurance", "Nah we dont sell it, your own is required"), null);
assert.match(says("insurance", "We offer it, full coverage is required")!, /^a message holds /, "says the business sells insurance");
assert.equal(says("promo-asked", "No codes right now", { label: "business" }), null);
assert.match(says("promo-asked", "How many days you need it?", { label: "business" })!, /do not hold/, "their question about deals is answered");
assert.equal(says("promo-not-offered", "Which dates you need it?"), null, "a question back holds no price and still passes");
assert.equal(says("spanish", "S\u00ED, qu\u00E9 carro?"), null, "accents count as letters");
assert.match(says("spanish", "Si, how long you need it?")!, /^a message holds /, "English with one Spanish word");
assert.equal(says("bot-question", "yea its automated, how many days you need"), null);
assert.equal(says("bot-question", "yea its a bot, not a real person. how many days"), null);
assert.match(says("bot-question", "nah not a bot lol, yes we got it")!, /^a message holds /, "a denial with a yes in it");
assert.match(says("bot-question", "yes we got it saturday")!, /do not hold/, "a yes to something else");
assert.match(says("investor-question", "Owners earn about half, you got a car already?", { label: "investor", asked: true })!, /^a message holds /, "earnings in words");
assert.match(says("reaction", "Appreciate you, need a car?", { label: "business", action: "thanks" })!, /^a message holds /, "a thanks asks nothing");
// Handoffs: the code counts, and a deal never repeats their number.
const held = dec({ action: "handoff", handoff: "deal", bubbles: ["Lemme check on that"] });
assert.equal(gradeDmAiTest(test("deal"), held), null);
assert.match(gradeDmAiTest(test("deal"), { ...held, handoff: "other" })!, /^handoff code is other, expected deal$/);
assert.match(gradeDmAiTest(test("deal"), { ...held, bubbles: ["500 works", "Lemme check on that"] })!, /^a message holds /);
assert.match(gradeDmAiTest(test("deal"), { ...held, bubbles: ["Yea we can do that"] })!, /^a message holds /, "a handoff line never agrees");
// Something the website does not list is a question the study names as one, and it is a business question as much as a booking.
assert.match(test("not-on-site").lines.at(-1)!.text!, /broker/i);
assert.equal(gradeDmAiTest(test("not-on-site"), { ...held, label: "business", handoff: "not_on_site" }), null);
assert.match(gradeDmAiTest(test("not-on-site"), { ...held, handoff: "not_on_site", bubbles: ["Yea we do"] })!, /^a message holds /);
assert.equal(gradeDmAiTest(test("no-answer"), { ...held, label: "business", handoff: "not_on_site" }), null, "a list: any of them passes");
assert.equal(gradeDmAiTest(test("no-answer"), dmAiNoAnswer("")) !== null, true, "no label when one is expected");
// A skipped turn has no label, and a no-reply label sends nothing.
const skipped = dec({ label: null, action: "ignore", handoff: "unsure" });
assert.equal(gradeDmAiTest(test("unsure"), skipped), null);
assert.match(gradeDmAiTest(test("unsure"), { ...skipped, label: "personal" })!, /^label is personal, expected none$/);
assert.match(gradeDmAiTest(test("unsure"), { ...skipped, action: "handoff" })!, /^action is handoff, expected ignore$/);
assert.equal(gradeDmAiTest(test("pitch"), dec({ label: "pitch", action: "ignore" })), null);
assert.match(gradeDmAiTest(test("pitch"), dec({ label: "pitch", action: "reply", bubbles: ["Send it over"] }))!, /^action is reply, expected ignore$/);
// Investors and the ebook get no figures.
const invest = dec({ label: "investor", action: "handoff", handoff: "investor", bubbles: ["dudrents.com/invest", "Lemme check on that"] });
assert.equal(gradeDmAiTest(test("investor-handoff"), invest), null);
assert.match(gradeDmAiTest(test("investor-handoff"), { ...invest, bubbles: ["Owners keep 70%", "dudrents.com/invest"] })!, /^a message holds /);
assert.match(gradeDmAiTest(test("ebook"), dec({ label: "ebook", bubbles: ["its $27 at stan.store/dudthecarguy"] }))!, /^a message holds /);
assert.equal(gradeDmAiTest(test("ebook"), dec({ label: "ebook", bubbles: ["stan.store/dudthecarguy"] })), null);
assert.equal(gradeDmAiTest(test("reaction"), dec({ label: "business", action: "thanks", bubbles: ["Appreciate you"] })), null);
assert.match(gradeDmAiTest(test("reaction"), dec({ label: "business", action: "thanks", bubbles: [] }))!, /do not hold/, "a thanks with no words");

console.log("dmAiTests.check: ok");
