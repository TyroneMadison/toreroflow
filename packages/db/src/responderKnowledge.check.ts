// "Use learned answers automatically", on a Prisma made of arrays: off until
// it is turned on, its own row next to the learner's, and turning it on uses
// the learned answers that wait, of that brand alone. A file or a link that
// waits because it disagrees with the website keeps waiting, and so does an
// answer the learner held back for a look. Turning it off takes nothing out of
// use. And what a person removed or typed holds when many answers are learned.
import assert from "node:assert/strict";
import type { PrismaClient } from "@prisma/client";
import { pinKnowledge } from "@toreroflow/core";
import { forgetLesson, KB_SCOPE, LEARN_HELD, learnAuto, learnAutoKey, learnKey, learnMark, responderDocs, setLearnAuto } from "./responderKnowledge";

type Row = Record<string, any>;
const settings: Row[] = [{ agencyId: "A", key: learnKey("c1"), value: { at: "2026-12-21T15:00:00.000Z", removed: ["gone"] } }];
const setting = (w: Row) => settings.find((s) => s.agencyId === w.agencyId_key.agencyId && s.key === w.agencyId_key.key);
const learned = { clientId: "c1", scope: KB_SCOPE, kind: "correction", status: "review", sourceUrl: "learn:mid.1:0", note: "They ask: dogs. You answered: Yea small ones" };
const files: Row[] = [
  { id: "waits", ...learned },
  { id: "waits too", ...learned, sourceUrl: "learn:mid.2:0" },
  { id: "used already", ...learned, sourceUrl: "learn:mid.3:0", status: "ready" },
  { id: "held back", ...learned, sourceUrl: "learn:mid.5:0", note: `They ask: insurance. ${LEARN_HELD}: Its free for everybody` },
  { id: "another brand", ...learned, clientId: "c2" },
  { id: "of Ideas", ...learned, scope: "studio" },
  { id: "a file", ...learned, kind: "pdf", sourceUrl: null },
  { id: "a link", ...learned, kind: "page", sourceUrl: "https://example.com/faq" },
  { id: "another kind", ...learned, kind: "text", sourceUrl: "learn:mid.4:0" },
  { id: "a typed correction", ...learned, sourceUrl: "draft:d1" },
];
const matches = (r: Row, where: Row): boolean =>
  Object.entries(where).every(([k, v]) => (k === "NOT" ? !matches(r, v) : typeof v !== "object" ? r[k] === v : v.not ? r[k] !== v.not : v.contains ? !!r[k]?.includes(v.contains) : !!r[k]?.startsWith(v.startsWith)));
const db = {
  appSetting: {
    findUnique: async ({ where }: Row) => setting(where) ?? null,
    upsert: async ({ where, create, update }: Row) => (setting(where) ? Object.assign(setting(where)!, update) : (settings.push(create), create)),
  },
  knowledgeFile: {
    findMany: async ({ where }: Row) => files.filter((f) => matches(f, where)),
    updateMany: async ({ where, data }: Row) => {
      const hit = files.filter((f) => matches(f, where));
      hit.forEach((f) => Object.assign(f, data));
      return { count: hit.length };
    },
  },
  $transaction: async (writes: Promise<unknown>[]) => Promise.all(writes),
} as unknown as PrismaClient;
const waiting = () => files.filter((f) => f.status === "review").map((f) => f.id);

assert.equal(learnAutoKey("c1"), "dm_ai_learn_auto:c1");
assert.equal(await learnAuto(db, "A", "c1"), false, "off unless it was turned on");
assert.equal(await setLearnAuto(db, "A", "c1", false), 0);
assert.equal(waiting().length, 9, "off uses nothing");

assert.equal(await setLearnAuto(db, "A", "c1", true), 2, "how many waited");
assert.deepEqual(waiting(), ["held back", "another brand", "of Ideas", "a file", "a link", "another kind", "a typed correction"], "only the learned answers of this brand");
assert.deepEqual([await learnAuto(db, "A", "c1"), await learnAuto(db, "A", "c2"), await learnAuto(db, "B", "c1")], [true, false, false], "for this brand of this agency");
assert.deepEqual(settings[0]!.value, { at: "2026-12-21T15:00:00.000Z", removed: ["gone"] }, "the learner's own row is not touched");
assert.equal(await setLearnAuto(db, "A", "c1", true), 0, "a second time finds nothing, and what was held back still waits for a tap");

assert.equal(await setLearnAuto(db, "A", "c1", false), 0);
assert.equal(await learnAuto(db, "A", "c1"), false);
assert.equal(waiting().length, 7, "turned off, what is in use stays in use");

// The screen says a removed answer will not come back: it is still known after many more were removed.
for (let i = 0; i < 100; i++) await forgetLesson(db, "A", "c1", `later ${i}`);
assert.equal((await learnMark(db, "A", "c1")).removed.at(-1), "gone");

// Newest first as the database gives them: many learned answers and, the oldest, one a person typed.
files.length = 0;
for (let i = 0; i < 90; i++) files.push({ ...learned, status: "ready", name: "Learned from your DMs", sourceUrl: `learn:mid.${i}:0`, extractedText: `When they ask: sample ${i}\nSay: ${"word ".repeat(30)}` });
files.push({ ...learned, status: "ready", name: "Correction, Dec 1", sourceUrl: "draft:d1", extractedText: "When they ask: tolls\nSay: TYPED-FIX" });
const pinned = pinKnowledge(await responderDocs(db, "c1"));
assert.ok(pinned.includes("TYPED-FIX") && pinned.includes("sample 0\n") && !pinned.includes("sample 89\n"), "learned answers never push out what a person typed");

console.log("responderKnowledge check ok");
