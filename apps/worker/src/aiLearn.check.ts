// The AI Responder learning from the owner's own answers, on an in-memory
// Prisma and a fake Claude: every native account of the brand is read (the one
// with its AI off too) and none is written to, only what the owner answered
// himself counts, lessons wait for "Use it", nothing private is stored, and a
// pass starts where the last one ended.
import assert from "node:assert/strict";

process.env.TOKEN_ENCRYPTION_KEY = Buffer.alloc(32, 9).toString("base64");

const { encryptSecret, getPrisma, Prisma } = await import("@toreroflow/db");
const { learnFromDms, lessonOf, setLearnClaude } = await import("./aiLearn");
const { env } = await import("./env");

type Row = Record<string, any>;
const NOW = new Date("2026-12-21T15:00:00Z");
const ago = (min: number) => new Date(+NOW - min * 60_000);
const prisma = getPrisma() as unknown as Record<string, unknown>;
// Only what is faked here can be called: a write to a chat, a draft or a label would throw.
const fake = (name: string, value: object) => Object.defineProperty(prisma, name, { value, configurable: true });

const accounts = [
  { id: "car", clientId: "c1", username: "dudthecarguy", ai: true },
  { id: "rents", clientId: "c1", username: "dud.rents_", ai: false },
];
const thread = (id: string, dmAccountId: string, over: Row = {}): Row => ({ id, dmAccountId, aiLabel: null, handle: `h_${id}`, displayName: null, tags: [], ...over });
const threads = [
  thread("t1", "car"),
  thread("t2", "rents", { displayName: "Marcus Bell" }),
  thread("t3", "rents", { aiLabel: "personal" }),
  thread("t4", "rents", { tags: ["Friend"] }),
  thread("t5", "rents", { handle: "dudthecarguy" }),
  thread("t6", "car"),
  thread("t7", "car"),
];
const m = (threadId: string, direction: "in" | "out", text: string, min: number): Row => ({ id: `${threadId}${min}`, externalId: `x_${threadId}_${min}`, threadId, direction, text, transcript: null, sentAt: ago(min), status: "sent", unsentAt: null });
const messages = [
  m("t1", "in", "can my dog ride in it", 100), m("t1", "out", "Lemme check on that", 99), m("t1", "out", "Yea small dogs are cool, just bring a blanket", 90),
  m("t2", "in", "Its Marcus Bell, do yall take the car to the airport? mail me at a@b.co", 80), m("t2", "out", "Yea we bring it to the airport", 75),
  ...["t3", "t4", "t5"].flatMap((t) => [m(t, "in", "yo", 70), m(t, "out", "whats good", 69)]),
  // Only the AI and an automation answered here.
  m("t6", "in", "is it open friday", 60), m("t6", "out", "yea its open friday", 59), m("t6", "in", "BOOK", 50), m("t6", "out", "here is the link", 49),
  // Still going on: read in the next pass.
  m("t7", "in", "can I smoke in it", 20), m("t7", "out", "nah no smoking", 10),
];
const drafts = [{ threadId: "t1", status: "sent", bubbles: ["Lemme check on that"] }, { threadId: "t6", status: "sent", bubbles: ["yea its open friday"] }];
let files: Row[] = [];
let mark: Row | null = null;
let backup: Row | null = null;
let firstEnc: string | null = encryptSecret("sk-test-brand");

fake("dmAccount", { findMany: async ({ where }: Row) => (where.aiSettings ? [{ clientId: "c1" }] : accounts.filter((a) => a.clientId === where.clientId && where.transport === "native")) });
fake("client", { findUnique: async () => ({ name: "Dud Rents", agencyId: "A", dmAiBrand: { anthropicKeyEnc: firstEnc } }) });
fake("appSetting", {
  findUnique: async ({ where }: Row) => (where.agencyId_key.key.startsWith("dm_ai_learn:") ? mark : where.agencyId_key.key === "dm_ai_backup_key:c1" ? backup : null),
  upsert: async ({ create, update }: Row) => (mark = { ...(mark ?? create), ...update }),
});
fake("dmThread", {
  findMany: async ({ where }: Row) => {
    const r = where.messages.some.sentAt;
    return threads
      .filter((t) => where.dmAccountId.in.includes(t.dmAccountId) && messages.some((x) => x.threadId === t.id && x.direction === "out" && x.sentAt > r.gt && x.sentAt <= r.lte))
      .map((t) => ({ ...t, dmAccount: { username: accounts.find((a) => a.id === t.dmAccountId)!.username }, contact: { externalId: `ig_${t.id}`, handle: t.handle, displayName: t.displayName, tags: t.tags.map((name: string) => ({ tag: { name } })) } }));
  },
});
fake("dmMessage", { findMany: async ({ where, take }: Row) => messages.filter((x) => x.threadId === where.threadId && x.sentAt <= where.sentAt.lte).sort((a, b) => +b.sentAt - +a.sentAt).slice(0, take) });
fake("dmAiDraft", { findMany: async ({ where }: Row) => drafts.filter((d) => d.threadId === where.threadId && where.status.in.includes(d.status)) });
fake("dmAutomationRun", { findMany: async ({ where }: Row) => (where.contactExternalId === "ig_t6" ? [{ messageId: "x_t6_49", sentAt: ago(49) }] : []) });
fake("knowledgeFile", {
  findMany: async ({ where }: Row) => files.filter((f) => (where.status === "review" ? f.status === "review" : f.status === "ready")),
  create: async ({ data }: Row) => {
    if (files.some((f) => f.sourceUrl === data.sourceUrl)) throw new Prisma.PrismaClientKnownRequestError("dup", { code: "P2002", clientVersion: "x" });
    files.push(data);
    return data;
  },
});

const asked: Array<{ body: Row; key: string }> = [];
let lessons: unknown = [];
let stop = "end_turn";
const reply = async (body: unknown, key: string) => {
  asked.push({ body: body as unknown as Row, key });
  return { content: [{ type: "text", text: typeof lessons === "string" ? lessons : JSON.stringify({ lessons }) }], stop_reason: stop, usage: { input_tokens: 1, output_tokens: 1 } } as never;
};
setLearnClaude(reply);

// 1. The first pass: both accounts, on the brand's own key, and only the chats he answered himself.
lessons = [
  { chat: 1, ask: "Can a dog ride in the car", say: "Yea small dogs are cool, just bring a blanket" },
  { chat: 2, ask: "Do you deliver to the airport", say: "Yea we bring it to the airport" },
  { chat: 2, ask: "How much is delivery", say: "100 a day for you" },
  { chat: 2, ask: "Where do I pick up", say: "pull up to 1420 ocean dr" },
  { chat: 9, ask: "A chat that is not there", say: "Nope nope" },
  { chat: 2, ask: "Do you bring it to the terminal", say: "Yea Marcus we bring it to you" },
  "junk",
];
await learnFromDms(NOW);
assert.equal(asked.length, 1);
assert.equal(asked[0]!.key, "sk-test-brand");
const read = String(asked[0]!.body.messages[0].content).split("CHATS\n")[1]!;
assert.equal(
  read,
  "Chat 1\nTHEM: can my dog ride in it\nAI: Lemme check on that\nOWNER: Yea small dogs are cool, just bring a blanket\n\nChat 2\nTHEM: Its , do yall take the car to the airport? mail me at [removed]\nOWNER: Yea we bring it to the airport",
  "both accounts, no friend, no private chat, no chat only the AI or an automation answered, none still going on, and no name or email",
);
assert.deepEqual(
  files.map((f) => [f.scope, f.kind, f.status, f.name, f.extractedText]),
  [
    ["responder", "correction", "review", "Learned from @dudthecarguy", "When they ask: Can a dog ride in the car\nSay: Yea small dogs are cool, just bring a blanket"],
    ["responder", "correction", "review", "Learned from @dud.rents_", "When they ask: Do you deliver to the airport\nSay: Yea we bring it to the airport"],
  ],
  "a price, an address, a name and a chat that is not there are dropped, and all of it waits for Use it",
);

// 2. The next pass starts where the last one ended, and knows what already waits.
lessons = [];
await learnFromDms(new Date(+NOW + 5 * 60_000));
assert.equal(asked.length, 1, "nothing new that is finished: no call");
await learnFromDms(new Date(+NOW + 60 * 60_000));
assert.equal(asked.length, 2);
assert.match(String(asked[1]!.body.messages[0].content), /Waiting for a check:\nWhen they ask: Can a dog ride in the car[\s\S]*CHATS\nChat 1\nTHEM: can I smoke in it\nOWNER: nah no smoking$/);

// 3. His old answers are context only, a removed lesson is named as removed, and the AI's own words never pass for his:
// a reply whose send timed out here, and a draft of two bubbles a person sent as one message.
const { forgetLesson } = await import("@toreroflow/db");
await forgetLesson(prisma as never, "A", "c1", files[0]!.extractedText);
files = files.slice(1);
drafts.push({ threadId: "t1", status: "failed", bubbles: ["yea smoking is fine"] }, { threadId: "t1", status: "sent", bubbles: ["one sec", "we bring it anywhere"] });
messages.push(m("t1", "in", "ok see you", -70), m("t1", "out", "yea smoking is fine", -71), m("t1", "out", "one sec\nwe bring it anywhere", -72), m("t1", "out", "bet see you then", -73));
await learnFromDms(new Date(+NOW + 180 * 60_000));
const third = String(asked[2]!.body.messages[0].content);
assert.match(third, /REMOVED\nWhen they ask: Can a dog ride in the car/);
assert.match(third, /EARLIER: Yea small dogs are cool, just bring a blanket\nTHEM: ok see you\nAI: yea smoking is fine\nAI: one sec we bring it anywhere\nOWNER: bet see you then$/);
assert.equal(((mark as Row | null)!.value as Row).removed.length, 1, "the mark keeps what was removed");

// 4. A call that fails is made again in the next pass. A chat Claude refuses, or an answer that cannot be read, is not.
messages.push(m("t1", "in", "is there a spare tire", -200), m("t1", "out", "yea in the trunk", -201));
const later = new Date(+NOW + 300 * 60_000);
const at = () => ((mark as Row | null)!.value as Row).at;
const before = at();
setLearnClaude(async () => { throw Object.assign(new Error("overloaded"), { status: 529 }); });
await learnFromDms(later);
assert.equal(at(), before, "busy: the mark stays");
let calls = 0;
setLearnClaude(async () => { calls++; throw Object.assign(new Error("no low surrogate in string"), { status: 400 }); });
await learnFromDms(later);
await learnFromDms(later);
assert.equal(calls, 1);
messages.push(m("t1", "in", `${"x".repeat(499)}\u{1F525} is it fast`, -320), m("t1", "out", "yea its quick", -321));
let sent = "";
setLearnClaude(async (body) => { sent = JSON.stringify(body); return { content: [{ type: "text", text: "{cut" }], stop_reason: "max_tokens", usage: { input_tokens: 1, output_tokens: 1 } } as never; });
await learnFromDms(new Date(+NOW + 400 * 60_000));
assert.ok(sent.includes("yea its quick") && !/\\ud83d(?!\\udd25)/i.test(sent), "no half emoji");

// 5. More chats than one pass reads: the next pass goes on where this one stopped, and none is lost.
for (let n = 0; n < 160; n++) {
  threads.push(thread(`b${n}`, "rents"));
  messages.push(m(`b${n}`, "in", `question ${n}?`, -500 - n), m(`b${n}`, "out", `answer ${n}`, -500.5 - n));
}
const seen: string[] = [];
let per: number[] = [];
setLearnClaude(async (body) => {
  const got = [...String((body.messages[0] as Row).content).split("CHATS\n")[1]!.matchAll(/OWNER: answer (\d+)/g)].map((x) => x[1]!);
  seen.push(...got);
  per.push(got.length);
  return { content: [{ type: "text", text: '{"lessons":[]}' }], stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 } } as never;
});
await learnFromDms(new Date(+NOW + 720 * 60_000));
assert.deepEqual(per, [25, 25, 25, 25, 25, 25]);
per = [];
await learnFromDms(new Date(+NOW + 720 * 60_000));
assert.deepEqual([per, seen.length, new Set(seen).size], [[10], 160, 160]);

// 6. His answer counts also when they wrote a lot after it.
messages.push(m("t1", "in", "do yall do weddings", -800), m("t1", "out", "yea we do weddings", -801));
for (let n = 0; n < 20; n++) messages.push(m("t1", "in", `more ${n}`, -802 - n));
let long = "";
setLearnClaude(async (body) => ((long = String((body.messages[0] as Row).content)), { content: [{ type: "text", text: '{"lessons":[]}' }], stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 } }) as never);
await learnFromDms(new Date(+NOW + 900 * 60_000));
assert.match(long, /THEM: do yall do weddings\nOWNER: yea we do weddings\nTHEM: more 0/);

// 7. What a lesson may never hold.
for (const [ask, say] of [["Rate", "its $300"], ["Rate", "300 a day"], ["Rate", "three hundred a day"], ["Rate", "Its 300 for the day"], ["Deposit", "Deposit is 1000 and you get it back"], ["Miles", "99 cents a mile"], ["Discount", "10% off"], ["Your number", "561-555-0100"], ["Where", "pull up to 5500 nw 7th ave"], ["Who made this", "Toreroflow does it"], ["Who to ask", "hit up @someone"], ["x", "yes it is"]])
  assert.equal(lessonOf({ ask, say }), null, say);
assert.deepEqual(lessonOf({ ask: "Minimum age", say: "18 \u2014 you just need a license" }), { ask: "Minimum age", say: "18, you just need a license" });

// 8. The backup key: used when the first one is out of credit, never when Claude is only busy.
backup = { value: { enc: encryptSecret("sk-test-backup") } };
messages.push(m("t1", "in", "yall got a boat", -1000), m("t1", "out", "nah just cars", -1001));
const boatPass = new Date(+NOW + 1100 * 60_000);
const boatMark = at();
let tried: string[] = [];
const firstFails = (status: number, message: string) =>
  setLearnClaude(async (body, key) => {
    tried.push(key);
    if (key === "sk-test-brand") throw Object.assign(new Error(message), { status });
    return reply(body, key);
  });
lessons = [];
firstFails(529, "overloaded");
await learnFromDms(boatPass);
assert.deepEqual([tried, at()], [["sk-test-brand"], boatMark], "busy: the first key only, and the mark stays");
tried = [];
firstFails(400, "Your credit balance is too low to access the API");
await learnFromDms(boatPass);
assert.deepEqual([tried, at() !== boatMark], [["sk-test-brand", "sk-test-backup"], true], "out of credit: read on the backup");
assert.match(String(asked.at(-1)!.body.messages[0].content), /OWNER: nah just cars$/);
// No first key and none on the server: the backup is the only one there is, so it reads.
firstEnc = null;
Object.assign(env, { ANTHROPIC_API_KEY: "" });
messages.push(m("t1", "in", "yall got a jet", -1200), m("t1", "out", "nah no jets", -1201));
tried = [];
await learnFromDms(new Date(+NOW + 1300 * 60_000));
assert.deepEqual(tried, ["sk-test-backup"]);

console.log("aiLearn check ok");
