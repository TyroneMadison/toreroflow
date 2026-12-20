// The Dud Rents seed knowledge of the AI Responder: two hand-written files
// that are pinned in every prompt. A price, a name or a stray handle in them
// would reach a customer, and every number in them is one the reply guard
// lets through. Pure: this only reads the two files.
import assert from "node:assert/strict";
import fs from "node:fs";

const dir = new URL("../prisma/seed/ai-responder/dud-rents/", import.meta.url);
const read = (name: string): string => fs.readFileSync(new URL(name, dir), "utf8").replace(/\r/g, "");
const answers = read("answers.md");
const style = read("style.md");

/** The public line of dudrents.com (business.phone in its lib/config.ts). */
const BUSINESS_PHONE = "(561) 517-3771";
const HANDLES = ["@dud.rents_", "@dudthecarguy"];
/** The two study rows are pinned together inside this many characters. */
const MAX_CHARS = 24_000;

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
  // Every run of 3 or more digits is a part of the business number: no price, no year, no ZIP, no other phone.
  for (const n of text.match(/\d{3,}/g) ?? []) assert.ok(BUSINESS_PHONE.includes(n), `${name} holds the number ${n}`);
}

assert.ok(answers.includes(BUSINESS_PHONE), "answers.md holds the business number for the wants a person case");
assert.match(answers, /full coverage/i, "answers.md says full coverage is required");
assert.match(answers, /does not sell insurance/i, "answers.md says Dud Rents does not sell insurance");
for (const h of HANDLES) assert.ok(style.includes(h), `style.md covers ${h}`);
assert.ok(answers.length + style.length <= MAX_CHARS, `the two files are ${answers.length + style.length} characters, over ${MAX_CHARS}`);

console.log(`seedAiResponder.check ok (answers ${answers.length}, style ${style.length} characters)`);
