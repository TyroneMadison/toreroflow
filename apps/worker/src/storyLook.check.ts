// What a story they replied to shows (storyLook.ts), on an in-memory Prisma,
// a fake CDN and a fake Claude, with the real ffmpeg: one look per story
// whoever replies, no look for a reply without words, an account that is not
// native or a story with no link, a host or a redirect outside Meta refused,
// a file that is too big not read on, a clip with no picture left near its end
// still looked at, a look that fails keeps nothing and is tried again, the
// temp files are gone, and what is kept holds no phone number, handle or
// bracket.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "tf-story-check-"));
process.env.TOKEN_ENCRYPTION_KEY = Buffer.alloc(32, 5).toString("base64");
process.env.STORAGE_DIR = path.join(tmp, "storage");
// The agency's own key is there, as on the server: a brand with a saved key never uses it.
process.env.ANTHROPIC_API_KEY = "sk-agency";

const { encryptSecret, getPrisma } = await import("@toreroflow/db");
const { clearDmKnowledgeCache } = await import("@toreroflow/core");
const { probe } = await import("@toreroflow/media");
const { env } = await import("./env");
const { setHostLookup } = await import("./publicHost");
const { knownStories, lookAhead, lookAtStories, setStoryClaude, storyReplyOf } = await import("./storyLook");
setHostLookup(async () => [{ address: "93.184.216.34", family: 4 }]);

type Row = Record<string, any>;
const NOW = new Date("2026-12-21T15:00:00Z");
const logged: string[] = [];
console.error = (...parts: unknown[]) => void logged.push(parts.map(String).join(" "));

// ---- a clip and two pictures, made here ----
const make = (name: string, size: string, more: string[] = []): Buffer => {
  const file = path.join(tmp, name);
  const made = spawnSync(process.env.FFMPEG_PATH ?? "ffmpeg", ["-y", "-v", "error", "-f", "lavfi", "-i", `testsrc=size=${size}:rate=30:duration=3`, ...more, "-pix_fmt", "yuv420p", file]);
  assert.equal(made.status, 0, `ffmpeg made ${name}: ${made.stderr}`);
  return fs.readFileSync(file);
};
const VIDEO = make("clip.mp4", "720x1280");
const PHOTO = make("photo.jpg", "1500x2000", ["-frames:v", "1"]);
const SMALL_PHOTO = make("small.jpg", "360x640", ["-frames:v", "1"]);

// ---- the database, the CDN, the fleet and Claude, faked ----
const prisma = getPrisma() as unknown as Record<string, unknown>;
// Only what is faked here can be called.
const fake = (name: string, value: object) => Object.defineProperty(prisma, name, { value, configurable: true });
const settings = new Map<string, Row>();
fake("appSetting", {
  findUnique: async ({ where }: Row) => (settings.has(where.agencyId_key.key) ? { value: structuredClone(settings.get(where.agencyId_key.key)) } : null),
  upsert: async ({ where, update }: Row) => void settings.set(where.agencyId_key.key, structuredClone(update.value)),
});
let messages: Row[] = [];
fake("dmMessage", { findMany: async ({ where }: Row) => messages.filter((m) => m.threadId === where.threadId).sort((a, b) => b.sentAt - a.sentAt) });

const FLEET = "https://cars.example/api/bot/fleet";
let fleet: () => Response;
const cdn = new Map<string, () => Response | Promise<Response>>();
let calls: string[] = [];
globalThis.fetch = (async (input: string | URL) => {
  const url = String(input);
  if (url === FLEET) return fleet();
  calls.push(url);
  const answer = cdn.get(url);
  if (!answer) throw new Error(`unexpected fetch ${url}`);
  return answer();
}) as typeof fetch;
const file = (bytes: Buffer, type: string) => () => new Response(new Uint8Array(bytes), { headers: { "content-type": type } });
const to = (location: string) => () => new Response(null, { status: 302, headers: { location } });
const LINK = "https://lookaside.fbsbx.com/ig_messaging_cdn/?asset_id=";

let asked: Array<{ body: Row; key: string }> = [];
let says: unknown = {};
let refusedKeys: string[] = [];
const claude = async (body: unknown, key: string) => {
  asked.push({ body: body as Row, key });
  if (refusedKeys.includes(key)) throw Object.assign(new Error("401"), { status: 401, error: { type: "error", error: { type: "authentication_error", message: "invalid x-api-key" } } });
  if (says instanceof Error) throw says;
  return { content: [{ type: "text", text: typeof says === "string" ? says : JSON.stringify(says) }], stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 } } as never;
};
setStoryClaude(claude);
const CAR = { kind: "car", car: "Lamborghini Urus White", about: "available this weekend" };

const account = (over: Row = {}): Row => ({ transport: "native", clientId: "c1", client: { name: "Sample Rentals", agencyId: "A", dmAiBrand: { sources: [{ kind: "fleet", url: FLEET }], anthropicKeyEnc: encryptSecret("sk-brand") } }, ...over });
const thread = (id: string, over: Row = {}) => ({ id, source: "native", dmAccountId: "ig", dmAccount: account(), ...over }) as unknown as Parameters<typeof lookAtStories>[0];
const reply = (threadId: string, text: string | null, story: Row | null, min = 1, direction = "in"): Row => ({ threadId, direction, text, transcript: null, attachments: story ? [{ type: "story_reply", ...story }] : null, sentAt: new Date(+NOW - min * 60_000) });
const kept = async () => Object.fromEntries(await knownStories("A", "ig")) as Row;
/** Every temp file and folder of a look that is still there. */
const left = () => (fs.existsSync(path.join(tmp, "storage", "c1", "dm-story")) ? fs.readdirSync(path.join(tmp, "storage", "c1", "dm-story")) : []);
const reset = (): void => {
  clearDmKnowledgeCache();
  settings.clear();
  cdn.clear();
  [messages, calls, asked, refusedKeys] = [[], [], [], []];
  says = CAR;
  fleet = () => new Response(JSON.stringify({ cars: [{ slug: "urus-white", name: "Lamborghini Urus White", dailyRate: 899 }, { slug: "c8", name: "Corvette C8", dailyRate: 399 }], delivery: [] }), { headers: { "content-type": "application/json" } });
};

// ---- 1. one look per story, across two people ----
reset();
cdn.set(`${LINK}1`, to("https://scontent.cdn.fbcdn.net/v/story.mp4"));
cdn.set("https://scontent.cdn.fbcdn.net/v/story.mp4", file(VIDEO, "video/mp4"));
messages = [reply("t1", "how much", { id: "s1", url: `${LINK}1` }), reply("t2", "is this available", { id: "s1", url: `${LINK}another-link-to-it` })];
assert.equal(await lookAtStories(thread("t1"), NOW), true);
assert.equal(asked.length, 1);
const { body, key } = asked[0]!;
assert.equal(key, "sk-brand", "on the brand's own key");
assert.deepEqual([body.output_config.effort, body.output_config.format.type, body.model.startsWith("claude-")], ["low", "json_schema", true]);
assert.match(body.system, /^- Lamborghini Urus White\n- Corvette C8$/m, "the names of the live fleet");
const pictures = body.messages[0].content.filter((c: Row) => c.type === "image");
assert.equal(pictures.length, 3, "3 frames of a video");
assert.equal(new Set(pictures.map((p: Row) => p.source.data)).size, 3, "spread over it");
assert.ok(!JSON.stringify(body).includes("fbsbx") && !JSON.stringify(body).includes("fbcdn"), "the model gets the pictures and no link");
const size = async (p: Row): Promise<[number, number]> => {
  const f = path.join(tmp, "out.jpg");
  fs.writeFileSync(f, Buffer.from(p.source.data, "base64"));
  const { width, height } = await probe(f);
  return [width!, height!];
};
assert.deepEqual(await size(pictures[0]), [576, 1024], "the longest side is 1024");
const { at, ...story } = (await kept()).s1;
assert.deepEqual(story, CAR);
assert.ok(Date.parse(at) > 0);
assert.deepEqual([...settings.keys()], ["dm_ai_stories:ig"]);
assert.deepEqual(left(), [], "no temp file stays");
assert.equal(await lookAtStories(thread("t2"), NOW), false, "somebody else replies to it: it is known");
assert.deepEqual([asked.length, calls.length], [1, 2], "no second download and no second call");

// ---- 2. a picture is one picture, made small, and never made bigger ----
for (const [bytes, want] of [[PHOTO, [768, 1024]], [SMALL_PHOTO, [360, 640]]] as const) {
  reset();
  cdn.set(`${LINK}2`, file(bytes, "image/jpeg"));
  messages = [reply("t1", "how much", { id: "s2", url: `${LINK}2` })];
  assert.equal(await lookAtStories(thread("t1"), NOW), true);
  const images = asked[0]!.body.messages[0].content.filter((c: Row) => c.type === "image");
  assert.equal(images.length, 1);
  assert.deepEqual(await size(images[0]), want);
}

// A clip with no picture left at a later point is still looked at, with the pictures it has: one that is a frame
// or a few long, one a frame a second, and one whose sound runs on. A photo with music has its only picture at 0.
for (const [name, more, want] of [
  ["one-frame.mp4", ["-frames:v", "1"], 1],
  ["one-a-second.mp4", ["-r", "1"], 2],
  ["long-sound.mp4", ["-f", "lavfi", "-i", "sine=duration=3.75"], 2],
  ["photo-and-music.mp4", ["-f", "lavfi", "-i", "sine=duration=15", "-frames:v", "1"], 1],
] as Array<[string, string[], number]>) {
  reset();
  cdn.set(`${LINK}2`, file(make(name, "360x640", more), "video/mp4"));
  messages = [reply("t1", "how much", { id: "s2", url: `${LINK}2` })];
  assert.equal(await lookAtStories(thread("t1"), NOW), true, name);
  assert.deepEqual([asked[0]!.body.messages[0].content.filter((c: Row) => c.type === "image").length, left()], [want, []], name);
}

// ---- 3. no look at all ----
const url = `${LINK}3`;
for (const [why, rows, over] of [
  ["an emoji alone", [reply("t1", "\u{1F525}\u{1F525}", { id: "s3", url })], {}],
  ["no words", [reply("t1", null, { id: "s3", url })], {}],
  ["no link", [reply("t1", "how much", { id: "s3", url: null })], {}],
  ["no id", [reply("t1", "how much", { id: null, url })], {}],
  ["no story", [reply("t1", "how much", null)], {}],
  ["answered already", [reply("t1", "how much", { id: "s3", url }, 9), reply("t1", "899 a day", null, 5, "out"), reply("t1", "ok", null, 1)], {}],
  ["a chat that is not native", [reply("t1", "how much", { id: "s3", url })], { source: "zernio" }],
  ["an account that is not native", [reply("t1", "how much", { id: "s3", url })], { dmAccount: account({ transport: "zernio" }) }],
  ["a saved key that cannot be read", [reply("t1", "how much", { id: "s3", url })], { dmAccount: account({ client: { name: "S", agencyId: "A", dmAiBrand: { anthropicKeyEnc: "not-a-blob" } } }) }],
  ["no key anywhere", [reply("t1", "how much", { id: "s3", url })], { dmAccount: account({ client: { name: "S", agencyId: "A", dmAiBrand: null } }) }],
] as Array<[string, Row[], Row]>) {
  reset();
  cdn.set(url, file(PHOTO, "image/jpeg"));
  messages = rows;
  env.ANTHROPIC_API_KEY = why === "no key anywhere" ? "" : "sk-agency";
  assert.equal(await lookAtStories(thread("t1", over), NOW), false, why);
  assert.deepEqual([calls.length, asked.length, settings.size], [0, 0, 0], `${why}: nothing is asked and nothing is kept`);
}
env.ANTHROPIC_API_KEY = "sk-agency";
// The fleet is down: a car would be kept with no name, for good.
reset();
cdn.set(url, file(PHOTO, "image/jpeg"));
messages = [reply("t1", "how much", { id: "s3", url })];
fleet = () => new Response("down", { status: 401 });
assert.deepEqual([await lookAtStories(thread("t1"), NOW), calls.length, asked.length], [false, 0, 0]);

// ---- 4. what is not looked at: another host, another kind of file, too big ----
let chunks = 0;
const endless = () =>
  new Response(new ReadableStream({ pull: (c) => (chunks++, c.enqueue(new Uint8Array(4 * 1024 * 1024))) }), { headers: { "content-type": "video/mp4" } });
for (const [why, link, answers] of [
  ["a host that is not Meta's", "https://example.com/story.jpg", []],
  ["a host that only looks like it", "https://fbsbx.com.example.com/story.jpg", []],
  ["no https", "http://lookaside.fbsbx.com/story.jpg", []],
  ["a redirect to another host", url, [[url, to("https://example.com/story.jpg")]]],
  ["a redirect inside the network", url, [[url, to("http://10.0.0.7/story.jpg")]]],
  ["a web page", url, [[url, () => new Response("<html>", { headers: { "content-type": "text/html" } })]]],
  ["gone", url, [[url, () => new Response("", { status: 404 })]]],
  ["not a real picture", url, [[url, file(Buffer.from("junk"), "image/jpeg")]]],
  ["too big", url, [[url, endless]]],
] as Array<[string, string, Array<[string, () => Response]>]>) {
  reset();
  for (const [u, a] of answers) cdn.set(u, a);
  messages = [reply("t1", "how much", { id: "s4", url: link })];
  assert.equal(await lookAtStories(thread("t1"), NOW), false, why);
  assert.ok(calls.every((c) => c === url), `${why}: no other address is asked`);
  assert.deepEqual([asked.length, settings.size, left()], [0, 0, []], `${why}: Claude is not asked, nothing is kept, no temp file stays`);
}
assert.ok(chunks > 14 && chunks < 20, `60 MB is where it stops: ${chunks}`);

// ---- 5. a look that fails keeps nothing, and the next reply tries again ----
for (const bad of [new Error(`could not read ${url}`), "not json", "", { kind: "boat", car: "", about: "x" }, "null"]) {
  reset();
  cdn.set(url, file(PHOTO, "image/jpeg"));
  messages = [reply("t1", "how much", { id: "s5", url })];
  says = bad;
  assert.equal(await lookAtStories(thread("t1"), NOW), false);
  assert.deepEqual([asked.length, settings.size, left()], [1, 0, []], "asked once in a turn, nothing kept");
  says = CAR;
  assert.equal(await lookAtStories(thread("t1"), NOW), true, "and the next reply tries again");
  assert.equal((await kept()).s5.car, CAR.car);
}
// The first key is refused: the backup key looks.
reset();
settings.set("dm_ai_backup_key:c1", { enc: encryptSecret("sk-backup") });
refusedKeys = ["sk-brand"];
cdn.set(url, file(PHOTO, "image/jpeg"));
messages = [reply("t1", "how much", { id: "s5", url })];
assert.equal(await lookAtStories(thread("t1"), NOW), true);
assert.deepEqual(asked.map((a) => a.key), ["sk-brand", "sk-backup"]);
// Out of time: the reply does not wait, nothing is kept, and the files go once the work is over.
reset();
let finish!: () => void;
let started!: () => void;
const working = new Promise<void>((done) => (started = done));
const slow = new Promise<void>((done) => (finish = done));
setStoryClaude(async (b, k) => (started(), await slow, claude(b, k)), 3_000);
cdn.set(url, file(PHOTO, "image/jpeg"));
messages = [reply("t1", "how much", { id: "s5", url }), reply("t1", "and this", { id: "s6", url }, 2)];
const waiting = lookAtStories(thread("t1"), NOW);
await working;
assert.equal(left().length, 1);
assert.equal(await waiting, false);
finish();
for (let i = 0; i < 100 && left().length; i++) await new Promise((r) => setTimeout(r, 20));
assert.deepEqual([asked.length, settings.size, left()], [1, 0, []], "a late answer is not kept, and the second story had no time");
setStoryClaude(claude);

// ---- 6. two stories at most, the newest first, and the same one once ----
reset();
for (const i of [1, 2, 3]) cdn.set(`${LINK}${i}`, file(SMALL_PHOTO, "image/jpeg"));
messages = [3, 3, 2, 1].map((i, n) => reply("t1", "how much", { id: `s${i}`, url: `${LINK}${i}` }, n + 1));
assert.equal(await lookAtStories(thread("t1"), NOW), true);
assert.deepEqual([calls, Object.keys(await kept()).sort()], [[`${LINK}3`, `${LINK}2`], ["s2", "s3"]]);
// The newest 60 are kept, whatever order the database gives the keys back in.
reset();
settings.set("dm_ai_stories:ig", Object.fromEntries(Array.from({ length: 60 }, (_, i) => [`old${i}`, { ...CAR, at: new Date(Date.UTC(2026, 0, 1, 0, i)).toISOString() }])));
cdn.set(url, file(SMALL_PHOTO, "image/jpeg"));
messages = [reply("t1", "how much", { id: "s6", url })];
await lookAtStories(thread("t1"), NOW);
const all = Object.keys(await kept());
assert.deepEqual([all.length, all.includes("s6"), all.includes("old0"), all.includes("old1")], [60, true, false, true]);

// ---- 7. what is kept: clean, one line, and a car only when the fleet has it ----
const dash = String.fromCharCode(0x2014);
for (const [answer, want] of [
  [{ kind: "car", car: "Lamborghini Urus White", about: `Text (561) 555-0142 or @some.handle [now] "today"\nweekend ${dash} open, a@b.co` }, { kind: "car", car: "Lamborghini Urus White", about: "Text or now today weekend, open," }],
  // A phone number is seen as one once the quotes, the brackets and the long dashes in it are gone.
  ...[`call 561 "555" 0142`, `call 561 [ 555 ] 0142`, `call (561) ${dash} 555 ${dash} 0142`, `call 561${dash}555${dash}0142`, `call 561${String.fromCharCode(0x2013)}555 ${String.fromCharCode(0x2011)} 0142`].map((about) => [{ kind: "other", car: "", about }, { kind: "other", car: "", about: "call" }]),
  [{ kind: "car", car: "Ferrari 488", about: "a red coupe" }, { kind: "car", car: "", about: "a red coupe" }],
  [{ kind: "question_box", car: "Corvette C8", about: "what business would you start" }, { kind: "question_box", car: "", about: "what business would you start" }],
  [{ kind: "ebook", car: "", about: 7 }, { kind: "ebook", car: "", about: "" }],
  [{ kind: "other", car: "", about: `${"a".repeat(159)}\u{1F525}` }, { kind: "other", car: "", about: "a".repeat(159) }],
] as Array<[Row, Row]>) {
  reset();
  cdn.set(url, file(SMALL_PHOTO, "image/jpeg"));
  messages = [reply("t1", "how much", { id: "s7", url })];
  says = answer;
  assert.equal(await lookAtStories(thread("t1"), NOW), true);
  const { at: _at, ...is } = (await kept()).s7;
  assert.deepEqual(is, want);
}

// ---- 8. ahead of any reply: once per story, two at a time, and the reply finds it ----
reset();
for (const i of [1, 2, 3]) cdn.set(`${LINK}${i}`, file(SMALL_PHOTO, "image/jpeg"));
const ig = { dmAccountId: "ig", dmAccount: account() } as unknown as Parameters<typeof lookAhead>[0];
const up = [1, 2, 3].map((i) => ({ id: `up${i}`, url: `${LINK}${i}` }));
const upNow = [{ id: "nofile", url: null }, ...up];
assert.equal(await lookAhead(ig, upNow, NOW), true);
assert.deepEqual([asked.length, Object.keys(await kept()).sort()], [2, ["up1", "up2"]]);
assert.equal(await lookAhead(ig, upNow, NOW), true);
assert.equal(await lookAhead(ig, upNow, NOW), false, "all are known, and one with no file is no work");
messages = [reply("t1", "how much", up[2]!)];
assert.equal(await lookAtStories(thread("t1"), NOW), false, "the reply does not look again");
assert.equal(asked.length, 3);
// One that cannot be read is paid for 3 times at most, and the reply still tries.
says = "not json";
for (let i = 0; i < 5; i++) assert.equal(await lookAhead(ig, [{ id: "bad", url: `${LINK}1` }], NOW), false);
assert.equal(asked.length, 6);
says = CAR;
messages = [reply("t1", "how much", { id: "bad", url: `${LINK}1` })];
assert.equal(await lookAtStories(thread("t1"), NOW), true);
assert.equal(await lookAhead({ ...ig, dmAccount: account({ transport: "zernio" }) } as never, [{ id: "z", url: `${LINK}1` }], NOW), false);

// ---- 9. the parts of a message, and the log ----
assert.deepEqual(storyReplyOf([{ type: "image", url: "x", id: "1" }, { type: "story_reply", url: "u", id: "2" }]), { id: "2", url: "u" });
for (const none of [null, "x", {}, [], [null], [{ type: "story_mention", url: "u", id: "3" }]] as never[]) assert.equal(storyReplyOf(none), null);
assert.ok(logged.some((l) => l.includes("could not read (link)")), "a failure is logged");
assert.ok(!logged.some((l) => /https?:|fbsbx|fbcdn/.test(l)), "and never with a story's link");

fs.rmSync(tmp, { recursive: true, force: true });
console.log("storyLook.check ok");
