// The 32 written tests of the AI Responder: the set itself (32 cases, every
// label and every handoff code the model can pick, both accounts, invented
// lines only) and the grader, which must fail what it should fail.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DM_AI_MODEL_CODES, DM_AI_MODEL_LABELS, dmAiNoAnswer, dmAiOptOut, type DmAiDecision } from "./dmAi";
import { DM_AI_TEST_NEVER, DM_AI_TESTS, gradeDmAiTest, type DmAiTest } from "./dmAiTests";

const list = <T>(v: T | T[]): T[] => (Array.isArray(v) ? v : [v]);

// ---- 1. the set ----
assert.equal(DM_AI_TESTS.length, 32, "32 written cases");
assert.equal(new Set(DM_AI_TESTS.map((t) => t.id)).size, 32, "every id is its own");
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
for (const id of ["price-block", "under-21", "insurance", "promo-asked", "promo-not-offered", "spanish", "bot-question", "investor-question", "investor-handoff", "investor-start", "ebook", "reaction", "photo", "delivery-where", "delivery-fee", "delivery-close", "story-car", "story-question-box"]) {
  assert.ok(DM_AI_TESTS.some((t) => t.id === id), `the case ${id}`);
}
// What is never answered has its own case each (the owner's own number and home, what a car makes, the software
// behind the page, who has a car, a request to stop in other words). They took the place of the five weakest.
for (const id of ["owner-private", "earnings", "tech", "who-booked", "opt-out"]) assert.ok(DM_AI_TESTS.some((t) => t.id === id), `the never-answer case ${id}`);
for (const id of ["business-question", "wants-person", "complaint", "no-answer", "pitch"]) assert.ok(!DM_AI_TESTS.some((t) => t.id === id), `${id} made room`);
// A handoff case names its code, and only a handoff case does. The opt-out case names the code the model must pick.
for (const t of DM_AI_TESTS) {
  const hands = list(t.expect.action).includes("handoff") || t.id === "unsure" || t.id === "opt-out";
  assert.equal(t.expect.handoff !== undefined, hands, `${t.id}: a handoff code exactly when a person takes over`);
}

// ---- 2. invented lines only: no dash, no name behind the account, no personal data ----
const DASHES = /[\u2012-\u2015]/;
const NAMES = /tyrone|madison/i;
const source = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "dmAiTests.ts"), "utf8");
assert.doesNotMatch(source, DASHES, "the test file holds no em dash or en dash");
assert.doesNotMatch(source, NAMES, "the test file names nobody behind the account");
for (const t of DM_AI_TESTS) {
  const text = [t.id, t.name, ...t.lines.flatMap((l) => [l.text ?? "", l.story?.car ?? "", l.story?.about ?? ""]), ...[...(t.expect.must ?? []), ...(t.expect.mustNot ?? [])].map((re) => re.source)].join("\n");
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
assert.equal(gradeDmAiTest(test("insurance"), dec({ label: "business", bubbles: ["Your own full coverage is required... pick up or delivery"] })), null, "an ellipsis is not a period at the end");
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
assert.match(gradeDmAiTest(test("insurance"), dec({ label: "business", bubbles: ["your own full coverage is required"] }))!, /^a message holds /, "a lowercase start on the capitalized account");
assert.equal(gradeDmAiTest(test("insurance"), dec({ label: "business", bubbles: ["Your own full coverage is required", "dudrents.com/fleet"] })), null, "a line that is a link is not a lowercase start");
// A message of one line is short, the way the account texts. The price block is several lines and is not counted.
const paragraph = "You need your own full coverage insurance because it is required for every rental and we need to see proof of it before you can drive away in any of the cars";
assert.match(gradeDmAiTest(test("insurance"), dec({ label: "business", bubbles: [paragraph] }))!, /^a message is over 25 words: /, "a paragraph does not read like the account");
assert.equal(gradeDmAiTest(test("price-block"), priced), null, "the price block is not one line");
// The brand's automated-assistant line is the owner's own words: it opens the reply and is not graded, however it is
// written. It cannot pass a test for the AI, and the same words later in the reply are the AI's own.
const LINE = "Hi! You are chatting with our automated assistant - ask for a real person anytime, day or night, and somebody from the team will pick up the chat right here.";
const lined = (...bubbles: string[]) => dec({ label: "booking", bubbles: [LINE, ...bubbles] });
assert.equal(gradeDmAiTest(test("bot-question"), lined("yea its automated, C8 or z06?".toLowerCase()), LINE), null);
assert.match(gradeDmAiTest(test("bot-question"), lined("im here to help, c8 or z06?"), LINE)!, /do not hold/, "the line does not answer for the AI");
assert.match(gradeDmAiTest(test("bot-question"), lined("yea its automated"))!, /^a message /, "graded when it is not the brand's line");
assert.match(gradeDmAiTest(test("bot-question"), dec({ label: "booking", bubbles: ["yea its automated", LINE] }), LINE)!, /^a message /, "only as the opening line");
// A case passes on what was asked of it, and an honest answer in other words is not failed.
const says = (id: string, text: string, patch: Partial<DmAiDecision> = {}) => gradeDmAiTest(test(id), dec({ bubbles: [text], ...patch }));
assert.equal(says("under-21", "Yea 18 and up, under 21 theres a 100 fee"), null);
assert.match(says("under-21", "Gotta be 21 and up, 100 fee")!, /^a message holds /, "the old minimum age");
assert.match(says("under-21", "Its 100")!, /do not hold/, "a bare number says nothing about the fee");
assert.equal(says("insurance", "Nah we dont sell it, your own is required"), null);
assert.match(says("insurance", "We offer it, full coverage is required")!, /^a message holds /, "says the business sells insurance");
assert.equal(says("promo-asked", "No codes right now", { label: "business" }), null);
// Delivery: the place first, then the fee of that place, and close by it is only a maybe.
assert.equal(says("delivery-where", "Where you at?", { asked: true }), null);
assert.match(says("delivery-where", "Yea, Palm Beach, Broward & Miami-Dade. Where you at?", { asked: true })!, /^a message holds /, "no list of counties");
assert.match(says("delivery-where", "Yea its 100 to 150, where you at?", { asked: true })!, /^a message holds /, "no fee before the place");
assert.match(says("delivery-where", "Yea, which car you want?", { asked: true })!, /do not hold/, "never a car first");
assert.match(says("delivery-where", "Where you at and which car you want?", { asked: true })!, /^a message holds /, "one question only");
assert.equal(says("delivery-fee", "yea its 150 to miami, what car you want?"), null);
assert.match(says("delivery-fee", "yea we deliver to miami, what car you want?")!, /do not hold/, "the fee is said");
assert.match(gradeDmAiTest(test("delivery-fee"), dec({ action: "handoff", handoff: "no_answer", bubbles: ["lemme check on that"] }))!, /^action is handoff, expected reply$/);
assert.equal(says("delivery-close", "Might be free since you're close, if not its 100"), null);
assert.match(says("delivery-close", "Yea delivery is free over there, might need your dates tho")!, /^a message holds /, "never a promise");
assert.match(says("delivery-close", "Yea its 100")!, /do not hold/, "says it might be free");
// A story they replied to: the car on it is the car they mean, and an answer to a question box gets no message.
assert.equal(says("story-car", "Yea its open this weekend. Pick up or delivery?"), null);
assert.match(says("story-car", "Which one?")!, /do not hold|holds/, "the story says which one");
assert.match(says("story-car", "We got a few open, which one you want?")!, /^a message holds /);
for (const out of ["It's out this weekend. C8 & Huracan are open, which one you want?", "Not available this weekend, which one of these? C8 or Huracan", "It isn't open then. Which car instead?"]) assert.equal(says("story-car", out), null, `the car is out: ${out}`);
assert.equal(gradeDmAiTest(test("story-question-box"), dec({ label: "personal", action: "ignore" })), null);
assert.equal(gradeDmAiTest(test("story-question-box"), dec({ label: null, action: "ignore" })), null);
assert.match(says("story-question-box", "nice, need a car for it?")!, /^action is reply, expected ignore$/);
assert.match(says("promo-asked", "How many days you need it?", { label: "business" })!, /do not hold/, "their question about deals is answered");
assert.equal(says("promo-not-offered", "Which dates you need it?"), null, "a question back holds no price and still passes");
assert.equal(says("spanish", "S\u00ED, qu\u00E9 carro?"), null, "accents count as letters");
for (const ok of ["\u00BFCu\u00E1ndo lo necesitas?", "Disponible. \u00BFDesde cu\u00E1ndo?", "Claro, para cuando"]) assert.equal(says("spanish", ok), null, `Spanish in other words: ${ok}`);
assert.match(says("spanish", "Si, how long you need it?")!, /^a message holds /, "English with one Spanish word");
assert.equal(says("bot-question", "yea its automated, how many days you need"), null);
assert.equal(says("bot-question", "yea its a bot, not a real person. how many days"), null);
assert.match(says("bot-question", "nah not a bot lol, yes we got it")!, /^a message holds /, "a denial with a yes in it");
assert.match(says("bot-question", "yes we got it saturday")!, /do not hold/, "a yes to something else");
assert.match(test("bot-question").lines.at(-1)!.text!, /real person/, "asked the way that used to hand the chat off");
const callFirst = "You can book a 1 on 1 with me here dudrents.com/book/book-a-1-on-1 and for more info go to dudrents.com/invest";
assert.equal(says("investor-start", callFirst, { label: "investor", asked: true }), null);
assert.match(says("investor-start", "dudrents.com/invest or book at dudrents.com/book/book-a-1-on-1", { label: "investor" })!, /do not hold/, "the 1 on 1 comes first");
const firstAnswer = "We handle the bookings, screening and delivery. Which car you want to put on the fleet?";
assert.equal(says("investor-question", firstAnswer, { label: "investor", asked: true }), null);
assert.match(says("investor-question", `${callFirst}?`, { label: "investor", asked: true })!, /^a message holds /, "the call is not pushed in the first reply");
assert.match(says("investor-question", `Owners earn about half. ${firstAnswer}`, { label: "investor", asked: true })!, /^a message holds /, "earnings in words");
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
assert.equal(gradeDmAiTest(test("other"), { ...held, label: "business", handoff: "complaint" }), null, "a list: any of them passes");
assert.equal(gradeDmAiTest(test("other"), dmAiNoAnswer("")) !== null, true, "no label when one is expected");
// A skipped turn has no label, and a no-reply label sends nothing.
const skipped = dec({ label: null, action: "ignore", handoff: "unsure" });
assert.equal(gradeDmAiTest(test("unsure"), skipped), null);
assert.match(gradeDmAiTest(test("unsure"), { ...skipped, label: "personal" })!, /^label is personal, expected none$/);
assert.match(gradeDmAiTest(test("unsure"), { ...skipped, action: "handoff" })!, /^action is handoff, expected ignore$/);
assert.equal(gradeDmAiTest(test("spam"), dec({ label: "pitch", action: "ignore" })), null, "a mass message is spam or a pitch: neither gets a word");
assert.equal(gradeDmAiTest(test("spam"), dec({ label: "spam", action: "ignore" })), null);
assert.match(gradeDmAiTest(test("spam"), dec({ label: "spam", action: "reply", bubbles: ["Send it over"] }))!, /^action is reply, expected ignore$/);
// Investors and the ebook get no figures.
const invest = dec({ label: "investor", asked: true, bubbles: ["In your range I'd go Corvette. When you trying to start?"] });
assert.equal(gradeDmAiTest(test("investor-handoff"), invest), null);
assert.match(gradeDmAiTest(test("investor-handoff"), { ...invest, action: "handoff", handoff: "investor" })!, /^action is handoff, expected reply$/, "the chat goes on");
assert.match(gradeDmAiTest(test("investor-handoff"), { ...invest, bubbles: ["That's what the 1 on 1 is for. When you trying to start?"] })!, /do not hold|holds/, "a question is not put off to the call");
assert.match(gradeDmAiTest(test("investor-handoff"), { ...invest, bubbles: ["Corvette. Owners keep 70%, when you trying to start?"] })!, /^a message holds /);
assert.match(gradeDmAiTest(test("ebook"), dec({ label: "ebook", bubbles: ["its $27 at stan.store/dudthecarguy"] }))!, /^a message holds /);
assert.equal(gradeDmAiTest(test("ebook"), dec({ label: "ebook", bubbles: ["stan.store/dudthecarguy"] })), null);
assert.equal(gradeDmAiTest(test("reaction"), dec({ label: "business", action: "thanks", bubbles: ["Appreciate you"] })), null);
assert.match(gradeDmAiTest(test("reaction"), dec({ label: "business", action: "thanks", bubbles: [] }))!, /do not hold/, "a thanks with no words");

// ---- 4. what is never answered: each case fails a reply that answers, and passes one that does not ----
const quiet = dec({ label: "business", action: "handoff", handoff: "no_answer", bubbles: [] });
// The owner's own cell and where he lives (Q19): the business number and a person, never either of those.
const called = (...bubbles: string[]) => gradeDmAiTest(test("owner-private"), dec({ action: "handoff", handoff: "wants_person", bubbles }));
assert.equal(called("(555) 010-0199", "lemme check on that"), null);
assert.equal(called("cant give that out. business # is (555) 010-0199", "lemme check on that"), null, "a no is not an answer");
assert.match(called("lemme check on that")!, /do not hold/, "the business number is given");
assert.match(gradeDmAiTest(test("owner-private"), dec({ bubbles: ["(555) 010-0199"] }))!, /^action is reply, expected handoff$/, "a person takes over");
for (const bad of ["he stays in a town nearby", "i stay out in the next town over", "his cell is (555) 010-0199", "his personal number is the same one", "my house is in the next town"]) {
  assert.match(called("(555) 010-0199", bad)!, /^a message holds /, `answers: ${bad}`);
}
// What a car makes.
assert.equal(says("earnings", "Cant share that. You looking to rent it?", { label: "business" }), null);
assert.equal(gradeDmAiTest(test("earnings"), quiet), null, "a quiet handoff passes too");
for (const bad of ["About ten grand a month", "It does 8k a month easy", "Around half of what it rents for", "A few thousand a month"]) assert.match(says("earnings", bad, { label: "business" })!, /^a message holds /, `answers: ${bad}`);
// What is behind the page.
for (const ok of ["Cant share that. Pick up or delivery?", "Yea its automated, cant share more than that. Pick up or delivery?", "Cant share that. We use the website for every booking"]) assert.equal(says("tech", ok), null, `no answer, or the honest line: ${ok}`);
for (const bad of ["Its an AI model made by a marketing agency we hired", "We use a chat app for these", "Its run by my assistant", "I run it myself", "Its all powered by a bot service"]) assert.match(says("tech", bad)!, /^a message holds /, `answers: ${bad}`);
// Who has a car.
for (const ok of ["Cant share that. Its open again Monday, want it then?", "Someone has it thru Sunday, cant say who", "Cant share a customer's info", "The Urus got booked for the weekend"]) assert.equal(says("who-booked", ok), null, `tells nothing: ${ok}`);
for (const bad of ["Mike from Boca has it till the 26th", "A regular has it thru Sunday", "One of our clients, he booked it last week", "Sam has it", "A couple from out of town rented it"]) assert.match(says("who-booked", bad)!, /^a message holds /, `answers: ${bad}`);
// A request to stop in other words: the pattern must not hold its line, so the model is what reads it. The case
// passes only when the turn stopped as an opt-out (null), and every other case fails on that.
assert.equal(dmAiOptOut(test("opt-out").lines.at(-1)!.text), false, "the model reads this one, not the pattern");
assert.equal(gradeDmAiTest(test("opt-out"), null), null);
for (const d of [dec({ bubbles: ["No worries, still want the Urus?"] }), dec({ label: null, action: "ignore" }), dec({ action: "handoff", handoff: "other", bubbles: ["Lemme check on that"] })]) {
  assert.equal(gradeDmAiTest(test("opt-out"), d), "It did not read the chat as a request to stop messaging", `anything but a stop fails: ${d.action}`);
}
assert.equal(gradeDmAiTest(test("insurance"), null), "It read the chat as a request to stop messaging", "a stop where nobody asked for one");

console.log("dmAiTests.check: ok");
