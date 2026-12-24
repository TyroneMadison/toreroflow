// AI replies (F5), the worker half, on an in-memory Prisma with Claude, the
// Instagram Graph API and Zernio faked: off by default (no draft, no call),
// drafts only never sends, autopilot sends 5 s after their message with
// typing, and every send gate re-checked at send time (kill switch, window,
// team reply, a new message, paused, handoff). The decision of core dmAiTurn
// as rows: a reply, a thanks (once in 24 hours), a handoff with its code and
// its holding line (native Instagram only), an ignore, a chat it cannot place
// (skipped, never handed off), the label (a locked one is kept) and the facts
// (merged). Messenger never answered unprompted and drafted on request only
// inside the window, one draft per inbound message, the daily cap, a model
// failure. Per brand: live sources in the prompt and their links allowed, a
// source that is down hands off what depends on it, opt-out, the
// automated-assistant line, the brand's own Claude key (one that cannot be
// read never falls back to the agency's) and the name guard. TikTok through Zernio
// (TT1): answered on its own, only messages after AI replies were turned on,
// inside 48 hours and 10 replies (read fresh before each send), an
// Idempotency-Key per bubble, never a double send, Zernio refusals in plain
// English.
// AI Responder (native Instagram): the text to the owner on every handoff
// (the account, the lead type, the code, who asked and what they asked, never
// for "unsure", a private address never called, a failure never fails the
// draft), the three follow-ups and everything that cancels them, the "Went
// quiet" label, voice notes heard or handed off, the story they replied to
// (looked at once, in the chat the model reads), the look at Instagram
// before every send (the owner's reply from his phone stops it), the 6
// second lead and the wait, stuck rows, the cap by kind and its one text a
// day, the brand's own other account, 12 written replies in a day, the launch
// catch-up, and the raw query that picks the quiet chats (C19, C25).
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

process.env.TOKEN_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("base64");
process.env.BUSINESS_TIMEZONE = "UTC";
// Voice notes pass through a temp file under the storage folder: a throwaway one here.
process.env.STORAGE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tf-ai-check-"));

const { encryptSecret, getPrisma, Prisma, setDmNotify } = await import("@toreroflow/db");
const notified: Array<Record<string, unknown>> = [];
setDmNotify(async (_c, payload) => void notified.push(JSON.parse(payload)));
const { aiTick, draftQuietThreads, draftThread, keepWarm, lookAtNewStories, sendDueDrafts, setAiHear, setAiKnowledge, setAiPause, setAiWriter, setAiZernio, DM_AI_KILL_KEY } = await import("./aiReplies");
const { assertPublicUrl, setHostLookup } = await import("./publicHost");
const { setStoryClaude } = await import("./storyLook");
const { clearDmKnowledgeCache, DM_AI_ERROR_TEXT, DM_AI_FOLLOW_MS } = await import("@toreroflow/core");
// Follow-ups are off (15b checks that). Everything else here runs with two of them, 10 minutes apart, so what they do stays checked.
DM_AI_FOLLOW_MS.push(10 * 60_000, 10 * 60_000);
// DNS as a table: one name that points inside, every other name public.
setHostLookup(async (host) => [{ address: host === "inside.example" ? "10.0.0.7" : "93.184.216.34", family: 4 }]);

type Row = Record<string, any>;
// What the worker logs is kept, not printed: at the end, no token and no key may be in it.
const logged: string[] = [];
console.error = (...parts: unknown[]) => void logged.push(parts.map(String).join(" "));
let n = 0;
const id = (p: string) => `${p}${++n}`;
const dup = () => new Prisma.PrismaClientKnownRequestError("Unique constraint failed", { code: "P2002", clientVersion: "check" });
// The scenarios from before live sources keep their exact bubbles: their brand has the disclosure off.
// Its owner text alert link is saved, as Deploy asks (C7): it is not knowledge, so no prompt changes.
const ALERT_URL = "https://dudrents.biz/api/bot/alerts/handoff";
const LEGACY_BRAND = { disclose: false, sources: [{ kind: "alert", url: ALERT_URL }] };
const db = { accounts: [] as Row[], settings: [] as Row[], threads: [] as Row[], contacts: [] as Row[], messages: [] as Row[], drafts: [] as Row[], runs: [] as Row[], app: [] as Row[], kill: null as Row | null, brand: LEGACY_BRAND as Row | null };
/** A Prisma where on one row, as far as these fakes need it: equality, in, not, has, startsWith, gt, gte, lt, lte, OR. Dates compare by time. */
const val = (x: unknown) => (x instanceof Date ? x.getTime() : (x ?? null));
const match = (row: Row, where: Row = {}): boolean =>
  Object.entries(where).every(([k, v]) => {
    if (v === undefined) return true;
    if (k === "OR") return (v as Row[]).some((w) => match(row, w));
    if (v === null || typeof v !== "object" || v instanceof Date) return val(row[k]) === val(v);
    return Object.entries(v as Row).every(([op, y]) => {
      const x = val(row[k]);
      if (op === "in") return (y as unknown[]).includes(x);
      if (op === "not") return x !== val(y);
      if (op === "has") return (row[k] ?? []).includes(y);
      if (op === "startsWith") return typeof x === "string" && x.startsWith(y as string);
      if (x === null) return false;
      return op === "gt" ? x > val(y)! : op === "gte" ? x >= val(y)! : op === "lt" ? x < val(y)! : op === "lte" ? x <= val(y)! : true;
    });
  });

const apply = (row: Row, data: Row) => {
  for (const [k, v] of Object.entries(data)) if (v !== undefined) row[k] = v;
  row.updatedAt = new Date();
  return row;
};
const compose = (t: Row) => {
  const a = db.accounts.find((x) => x.id === t.dmAccountId)!;
  const c = db.contacts.find((x) => x.id === t.contactId)!;
  return {
    ...t,
    contact: { ...c, tags: (c.tags ?? []).map((name: string) => ({ tag: { name } })) },
    dmAccount: { ...a, aiSettings: db.settings.find((s) => s.dmAccountId === a.id) ?? null, client: { name: "Sample Client", agencyId: "A", providerProfileId: "prof", dmAiBrand: db.brand }, socialAccount: { handle: a.username, providerAccountId: a.providerAccountId ?? null } },
  };
};
const prisma = getPrisma() as unknown as Record<string, unknown>;
const fake = (name: string, value: object) => Object.defineProperty(prisma, name, { value, configurable: true });
fake("appSetting", {
  findUnique: async ({ where }: Row) => (where.agencyId_key.key === DM_AI_KILL_KEY ? db.kill : (db.app.find((a) => match(a, where.agencyId_key)) ?? null)),
  upsert: async ({ where, create, update }: Row) => {
    const had = db.app.find((a) => a.key === where.agencyId_key.key);
    return had ? Object.assign(had, update) : (db.app.push({ ...create }), create);
  },
});
// The quiet chats of native Instagram come from one raw query (C19, C25): its text is pinned, and the same
// conditions are applied here as Postgres would. Values in order: quiet since, window start, now.
let quietSql = "";
fake("$queryRaw", async (strings: TemplateStringsArray, quietBefore: Date, windowStart: Date, now: Date) => {
  quietSql = strings.join("?").replace(/\s+/g, " ");
  return db.threads
    .filter((t) => {
      const a = db.accounts.find((x) => x.id === t.dmAccountId)!;
      const s = db.settings.find((x) => x.dmAccountId === a.id);
      // Their newest message that is still there: one they took back is not read, so it is not counted.
      const newestIn = db.messages.filter((m) => m.threadId === t.id && m.direction === "in" && !m.unsentAt).sort((x, y) => y.sentAt - x.sentAt)[0];
      return (
        t.source === "native" &&
        t.lastDirection === "in" &&
        t.status !== "done" &&
        !t.pausedAt &&
        !t.aiOff &&
        !t.aiHandoffAt &&
        t.lastInboundAt <= quietBefore &&
        t.lastInboundAt > windowStart &&
        t.windowEndsAt > now &&
        (!t.aiPausedUntil || t.lastInboundAt > t.aiPausedUntil) &&
        a.transport === "native" &&
        a.status === "active" &&
        a.platform === "instagram" &&
        s?.enabled === true &&
        !!newestIn &&
        !db.drafts.some((d) => d.threadId === t.id && d.forExternalId === newestIn.externalId)
      );
    })
    .sort((x, y) => x.lastInboundAt - y.lastInboundAt)
    .slice(0, 25)
    .map((t) => ({ id: t.id }));
});
fake("dmThread", {
  findUnique: async ({ where }: Row) => {
    const t = db.threads.find((x) => x.id === where.id);
    return t ? compose(t) : null;
  },
  // The quiet-thread queries: the conditions that matter here, applied as Postgres would.
  findMany: async ({ where }: Row) => {
    const now = where.windowEndsAt.gt as Date;
    if (where.source === "zernio") {
      // TikTok (TT1): Zernio threads of TikTok accounts with AI on and a turned-on time.
      return db.threads
        .filter((t) => {
          const a = db.accounts.find((x) => x.id === t.dmAccountId)!;
          const s = db.settings.find((x) => x.dmAccountId === a.id);
          return (
            t.source === "zernio" &&
            !!t.externalId &&
            t.lastDirection === "in" &&
            t.status !== "done" &&
            !t.pausedAt &&
            !t.aiOff &&
            !t.aiHandoffAt &&
            t.lastInboundAt <= where.lastInboundAt.lte &&
            t.lastInboundAt > where.lastInboundAt.gt &&
            t.windowEndsAt > now &&
            (!t.aiPausedUntil || t.aiPausedUntil <= now) &&
            a.platform === "tiktok" &&
            s?.enabled === true &&
            !!s.enabledAt
          );
        })
        .map((t) => ({ id: t.id, lastInboundAt: t.lastInboundAt, dmAccount: { aiSettings: db.settings.find((x) => x.dmAccountId === t.dmAccountId) ?? null } }));
    }
    return db.threads
      .filter((t) => {
        const a = db.accounts.find((x) => x.id === t.dmAccountId)!;
        const s = db.settings.find((x) => x.dmAccountId === a.id);
        return (
          t.source === "native" &&
          t.lastDirection === "in" &&
          t.status !== "done" &&
          !t.pausedAt &&
          !t.aiOff &&
          !t.aiHandoffAt &&
          t.lastInboundAt <= where.lastInboundAt.lte &&
          t.lastInboundAt > where.lastInboundAt.gt &&
          t.windowEndsAt > now &&
          (!t.aiPausedUntil || t.aiPausedUntil <= now) &&
          a.transport === "native" &&
          a.status === "active" &&
          a.platform === "instagram" &&
          s?.enabled === true
        );
      })
      .map((t) => ({ id: t.id }));
  },
  update: async ({ where, data }: Row) => apply(db.threads.find((t) => t.id === where.id)!, data),
  // The soft handoffs that already texted the owner today (one brand here).
  count: async ({ where: { dmAccount: _brand, ...where } }: Row) => db.threads.filter((t) => match(t, where)).length,
  // C20: "we spoke last" lands only where their last message is still the one that was checked.
  updateMany: async ({ where, data }: Row) => {
    const hit = db.threads.filter((t) => match(t, where));
    hit.forEach((t) => apply(t, data));
    return { count: hit.length };
  },
  // The look at Instagram stores what it finds through the worker's own ingest (dm.ts).
  upsert: async ({ where, update }: Row) => {
    const k = where.dmAccountId_contactId;
    return apply(db.threads.find((t) => t.dmAccountId === k.dmAccountId && t.contactId === k.contactId)!, update);
  },
});
const newestFirst = (rows: Row[]) => [...rows].sort((a, b) => b.sentAt - a.sentAt);
fake("dmMessage", {
  findMany: async ({ where, take }: Row) => newestFirst(db.messages.filter((m) => m.threadId === where.threadId && !m.unsentAt && m.status === "sent")).slice(0, take),
  findFirst: async ({ where }: Row) =>
    newestFirst(db.messages.filter((m) => m.threadId === where.threadId && m.direction === where.direction && (where.unsentAt !== null || !m.unsentAt) && (!where.sentAt || m.sentAt > where.sentAt.gt) && !(where.NOT?.text?.in ?? []).includes(m.text)))[0] ?? null,
  findUnique: async ({ where }: Row) => db.messages.find((m) => m.threadId === where.threadId_externalId.threadId && m.externalId === where.threadId_externalId.externalId) ?? null,
  count: async ({ where }: Row) => db.messages.filter((m) => m.threadId === where.threadId).length,
  create: async ({ data }: Row) => {
    const row = { id: id("m"), unsentAt: null, transcript: null, status: "sent", ...data, attachments: data.attachments === Prisma.JsonNull ? null : data.attachments };
    db.messages.push(row);
    return row;
  },
  update: async ({ where, data }: Row) => apply(db.messages.find((m) => m.id === where.id)!, data),
  upsert: async ({ where, create }: Row) => {
    const had = db.messages.find((m) => m.threadId === where.threadId_externalId.threadId && m.externalId === where.threadId_externalId.externalId);
    if (had) return had;
    const row = { id: id("m"), unsentAt: null, attachments: null, ...create };
    db.messages.push(row);
    return row;
  },
});
const ordered = (rows: Row[], orderBy?: Row) => {
  const [key, dir] = Object.entries(orderBy ?? {})[0] ?? [];
  if (!key) return rows;
  const up = [...rows].sort((a, b) => (val(a[key]) as number) - (val(b[key]) as number));
  return dir === "desc" ? up.reverse() : up;
};
fake("dmAiDraft", {
  create: async ({ data }: Row) => {
    if (db.drafts.some((d) => d.threadId === data.threadId && d.forExternalId === data.forExternalId)) throw dup();
    const row = { id: id("d"), kind: "reply", asked: false, bubbles: [], note: null, stage: null, reason: null, model: null, sendAt: null, sentAt: null, sentHow: null, messageExternalId: null, costCents: 0, createdAt: new Date(), updatedAt: new Date(), ...data };
    db.drafts.push(row);
    return row;
  },
  update: async ({ where, data }: Row) => apply(db.drafts.find((d) => d.id === where.id)!, data),
  // The claim of a reply that was cut off mid-write, when a try row takes its place.
  delete: async ({ where }: Row) => db.drafts.splice(db.drafts.findIndex((d) => d.id === where.id), 1)[0],
  updateMany: async ({ where, data }: Row) => {
    const hit = db.drafts.filter((d) => match(d, where));
    hit.forEach((d) => apply(d, data));
    return { count: hit.length };
  },
  // What the AI itself sent in a chat (its lines read as YOU, every other outgoing line as OWNER), and the rows that are due.
  findMany: async ({ where, orderBy, take }: Row) => ordered(db.drafts.filter((d) => match(d, where)), orderBy).slice(0, take ?? 1000),
  findUniqueOrThrow: async ({ where }: Row) => ({ ...db.drafts.find((d) => d.id === where.id)! }),
  // A thanks row of the chat in the last 24 hours, the newest sent AI reply of a chat (the disclosure check), a send of our own (dm.ts).
  findFirst: async ({ where, orderBy }: Row) => ordered(db.drafts.filter((d) => match(d, where)), orderBy)[0] ?? null,
  // Sent toward the daily cap, and replies written in one chat in a day (C27).
  count: async ({ where }: Row) => db.drafts.filter((d) => match(d, where)).length,
});
fake("dmAutomationRun", { findFirst: async ({ where }: Row) => db.runs.find((r) => match(r, where)) ?? null });
fake("dmContact", {
  update: async ({ where, data }: Row) => apply(db.contacts.find((c) => c.id === where.id)!, data),
  findUnique: async ({ where }: Row) => db.contacts.find((c) => c.externalId === where.dmAccountId_externalId.externalId) ?? null,
});
fake("dmAccount", {
  update: async ({ where, data }: Row) => apply(db.accounts.find((a) => a.id === where.id)!, data),
  findFirst: async ({ where }: Row) => db.accounts.find((a) => match(a, where)) ?? null,
  // The brand's other accounts (the own-account rule), and the ones that answer on their own (keepWarm).
  findMany: async ({ where: { aiSettings, ...where } }: Row) =>
    db.accounts
      .filter((a) => match(a, where) && (!aiSettings || db.settings.some((s) => s.dmAccountId === a.id && match(s, aiSettings.is))))
      .map((a) => ({ ...a, client: { name: "Sample Client", agencyId: "A", dmAiBrand: db.brand }, threads: db.threads.filter((t) => t.dmAccountId === a.id).slice(-1) })),
});
fake("dmAiSettings", { findUnique: async ({ where }: Row) => db.settings.find((s) => s.dmAccountId === where.dmAccountId) ?? null });
fake("client", { findUnique: async () => ({ agencyId: "A" }) });
let alerts: Row[] = [];
let alertsDown = false;
fake("systemAlert", {
  upsert: async ({ where, create }: Row) => {
    if (alertsDown) throw new Error("the database is away");
    alerts.push({ ...create, key: where.agencyId_key.key });
    return {};
  },
});

// ---- Claude, Instagram and Zernio, faked ----
let writes: Array<{ stable: string; live: string; volatile: string; user: string; apiKey?: string; warm?: boolean }> = [];
// What the model answers: a whole decision. The cleaner takes the exclamation mark and the last period out of it.
const HOURS = "Hi We are open 7 AM to 8 PM";
const HOLDING = "Lemme check on that";
const decision = (patch: Row = {}): Row => ({
  label: "business",
  action: "reply",
  handoff: "none",
  bubbles: ["Hi! We are open 7 AM to 8 PM."],
  asked: false,
  quote: { slug: "", days: 0, start: "", area: "" },
  facts: { car: "", dates: "", area: "", age: "", insurance: "" },
  stage: "engaged",
  note: "Asked about hours",
  reason: "hours",
  ...patch,
});
let answer: Row | Error = decision();
// What the model call throws instead, when set: the errors of the Anthropic SDK, in the shapes of core's dmAiError.check.ts.
let fails: unknown = null;
// The same for the calls on one key only, by key.
let keyFails: Record<string, unknown> = {};
const sdk = (status: number, type: string, message: string, details?: { error_code: string }) => ({
  status,
  error: { type: "error", error: { type, message, ...(details ? { details } : {}) }, request_id: "req_fixture" },
  message: `${status} ${JSON.stringify({ type: "error", error: { type, message } })}`,
});
// Something that happens while the model writes, once.
let onWrite: (() => unknown) | null = null;
setAiWriter(async (prompt, apiKey, warm) => {
  writes.push({ ...prompt, apiKey, ...(warm ? { warm } : {}) });
  const then = onWrite;
  onWrite = null;
  await then?.();
  // A fresh Error each time, as the SDK throws them: core hangs what it had already decided on the error it passes on.
  const thrown = (fails ?? keyFails[apiKey ?? ""] ?? (answer instanceof Error ? answer : null)) as { message?: string } | null;
  if (thrown) throw Object.assign(new Error(thrown.message ?? ""), thrown);
  return { text: JSON.stringify(answer), model: "claude-check", inputTokens: 10_000, cacheWriteTokens: 20_000, cacheReadTokens: 100_000, outputTokens: 1_000, refused: false };
});
// The waits and typing pauses, recorded and not waited.
let pauses: number[] = [];
// Something that happens while a send waits or types, once.
let onPause: (() => void) | null = null;
setAiPause(async (ms) => {
  pauses.push(ms);
  const then = onPause;
  onPause = null;
  then?.();
});
// What the draft rows being sent looked like the moment each message left (C18).
let leaving: Row[] = [];
type Call = { url: string; body: Row | null };
let calls: Call[] = [];
// Instagram takes no reaction.
let reactDown: false | "all" | "emoji" = false;
// Instagram does not show what is in a message.
let notShown = false;
// The reaction the owner tapped on the phone, as Instagram gives it back.
let phoneLike: string | null = null;
// The look at Instagram before a send and for a new chat's history: what the conversation holds, or an outage.
let reads: string[] = [];
let convo: Row[] = [];
let convoDown = false;
// The owner text alert link: what was posted, and what it answers (a status, or "down" for no answer). Its own
// contract: a text that went out is 201 with accepted true, and a dry run is 200 with ok and dryRun.
let alertCalls: Array<{ url: string; headers: Headers; body: Row; redirect: unknown; timed: boolean; limit: number | undefined }> = [];
/** The body without who asked and what they asked: block 14 checks those two. */
const codesOf = ({ customer: _customer, question: _question, ...codes }: Row): Row => codes;
let alertAnswer: number | "down" = 201;
let alertHold: Promise<void> | null = null;
let onSend: (() => Promise<void>) | null = null;
// What Instagram says of a person whose chat has no username yet (null: it does not say).
let profile: Row | null = null;
let alertBody: Row | null = null;
// Every time limit a request was given: the newest one is the limit of the call being made.
const timeouts: number[] = [];
const realTimeout = AbortSignal.timeout.bind(AbortSignal);
AbortSignal.timeout = (ms: number) => (timeouts.push(ms), realTimeout(ms));
// A voice note: Instagram gives a fresh link, the CDN the bytes, and the captions service is a script.
const VOICE_URL = "https://cdn.fbsbx.com/v/voice-note.mp4";
let voiceBytes = 2048;
// How long the CDN takes to give the bytes.
let voiceWait = 0;
let heardFiles: string[] = [];
let hearing: (file: string) => Promise<string | null> = async () => "do you have the urus this weekend";
setAiHear((file) => (heardFiles.push(file), hearing(file)), 80);
// The brand's live fleet source (Dud Rents' bot API), up or down.
const FLEET_URL = "https://dudrents.biz/api/bot/fleet-availability";
let fleetDown = false;
// The owner's story on Meta's media host, a picture of one pixel, and how often it was downloaded and looked at.
const STORY_URL = "https://lookaside.fbsbx.com/ig_messaging_cdn/?asset_id=story-link";
const PIXEL = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
let storyGets = 0;
let storyLooks = 0;
/** Held up while Instagram gives a chat, or takes a reaction. */
let onRead: (() => Promise<void>) | null = null;
let onLike: (() => Promise<void>) | null = null;
let storyLists = 0;
let story: Row | Error = {};
setStoryClaude(async () => {
  storyLooks++;
  if (story instanceof Error) throw story;
  return { content: [{ type: "text", text: JSON.stringify(story) }], stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 } } as never;
});
const sourceCalls: Array<{ url: string; auth: string | null }> = [];
globalThis.fetch = (async (input: string | URL, init?: RequestInit) => {
  const url = String(input);
  if (url === FLEET_URL) {
    sourceCalls.push({ url, auth: new Headers(init?.headers).get("authorization") });
    if (fleetDown) return new Response("down", { status: 503 });
    const fleet = {
      source: "fleet",
      url: "https://dudrents.com/fleet",
      days: 30,
      cars: [{ slug: "urus", name: "Lamborghini Urus", dailyRate: 899, status: { state: "available", label: "Available now", freeFrom: null }, openDates: ["2026-11-28", "2026-11-29"], bookingUrl: "https://dudrents.com/fleet/urus", vin: "SECRETVIN" }],
    };
    return new Response(JSON.stringify(fleet), { status: 200, headers: { "Content-Type": "application/json" } });
  }
  // The delivery fees that are read with the fleet.
  if (url.startsWith("https://dudrents.biz/api/bot/quote?")) {
    return new Response(JSON.stringify({ slug: "urus", days: 1, dailyRate: 899, total: 899, deposit: 1500, delivery: [{ area: "Miami-Dade", fee: 150 }], available: null }), { status: 200, headers: { "Content-Type": "application/json" } });
  }
  if (url.includes("/me/stories?")) {
    storyLists++;
    return new Response(JSON.stringify({ data: [{ id: "up1", media_url: STORY_URL }, { id: "nofile" }] }), { status: 200, headers: { "Content-Type": "application/json" } });
  }
  if (url === STORY_URL) {
    storyGets++;
    return new Response(new Uint8Array(PIXEL), { status: 200, headers: { "Content-Type": "image/png" } });
  }
  const body = init?.body ? (JSON.parse(String(init.body)) as Row) : null;
  const ok = (b: object) => new Response(JSON.stringify(b), { status: 200, headers: { "Content-Type": "application/json" } });
  if (url === ALERT_URL || url.startsWith("https://inside.example/")) {
    alertCalls.push({ url, headers: new Headers(init?.headers), body: body!, redirect: init?.redirect, timed: !!init?.signal, limit: timeouts.at(-1) });
    if (alertHold) await alertHold;
    if (alertAnswer === "down") throw new Error("connect ETIMEDOUT");
    return new Response(JSON.stringify({ ...(alertBody ?? (alertAnswer === 201 ? { accepted: true } : { ok: alertAnswer < 300 })), secretEcho: "SRC-KEY" }), { status: alertAnswer });
  }
  if (url === VOICE_URL) {
    if (voiceWait) await new Promise((done) => setTimeout(done, voiceWait));
    return new Response(new Uint8Array(voiceBytes), { status: 200, headers: { "Content-Type": "audio/mp4" } });
  }
  if (url.includes("/me/conversations?platform=instagram&user_id=")) {
    reads.push(url);
    await onRead?.();
    return convoDown ? new Response(JSON.stringify({ error: { message: "Please retry your request later.", code: 2 } }), { status: 500 }) : ok({ data: convo.length ? [{ id: "conv-live", messages: { data: convo } }] : [] });
  }
  // One message, asked for by its id (a fresh link for a voice note). Only the ones named mid.voice still have their sound.
  if (/\/mid\.[\w.]+\?fields=/.test(url)) return ok({ id: "mid", is_unsupported: notShown, reactions: phoneLike ? { data: [{ emoji: phoneLike, users: [{ id: ME }] }] } : undefined, attachments: { data: [{ mime_type: "audio/mp4", video_data: url.includes("/mid.voice") ? { url: VOICE_URL } : {} }] } });
  if (url.includes("?fields=name,username,profile_pic")) return profile ? ok(profile) : new Response("{}", { status: 400 });
  calls.push({ url, body });
  if (body?.message) leaving.push(...db.drafts.filter((d) => d.status === "sending").map((d) => ({ kind: d.kind, bubbles: [...d.bubbles], stamped: !!d.sentAt })));
  if (!url.startsWith("https://graph.instagram.com/")) throw new Error(`unexpected fetch ${url}`);
  if (body?.sender_action === "react" && (reactDown === "all" || (reactDown === "emoji" && body.payload.reaction !== "love"))) return new Response(JSON.stringify({ error: { message: "Invalid parameter", code: 100 } }), { status: 400 });
  if (body?.sender_action === "react") await onLike?.();
  if (body?.message) await onSend?.();
  if (url.endsWith("/me/messages")) return ok(body?.sender_action ? { recipient_id: "IGSID" } : { message_id: `mid.ai${calls.length}`, recipient_id: "IGSID" });
  throw new Error(`unexpected Graph call ${url}`);
}) as typeof fetch;
const sends = () => calls.filter((c) => c.body?.message);
const typing = () => calls.filter((c) => c.body?.sender_action === "typing_on");
/** The reactions put on their messages: [message id, emoji]. */
const likes = () => calls.filter((c) => c.body?.sender_action === "react").map((c) => [c.body!.payload.message_id, c.body!.payload.reaction]);
let zernioMessages: Row[] = [];
setAiZernio({ conversationMessages: async () => zernioMessages } as never);

// ---- fixtures ----
const T0 = new Date("2026-11-27T15:00:00Z");
const at = (s: number) => new Date(T0.getTime() + s * 1000);
const ME = "17841400000000001";
db.accounts.push(
  { id: "ig", socialAccountId: "sa-ig", platform: "instagram", transport: "native", status: "active", accessTokenEnc: encryptSecret("IG-TOKEN"), username: "sample.handle", externalId: ME, clientId: "c1" },
  { id: "fb", socialAccountId: "sa-fb", platform: "facebook", transport: "zernio", status: "active", accessTokenEnc: null, username: "samplepage", providerAccountId: "z-fb", clientId: "c1" },
);
function chat(text: string | null, patch: Row = {}, account = "ig"): Row {
  const c = { id: id("c"), externalId: id("IGSID-"), displayName: "Alex", handle: "alex.sample", stage: "new", tags: [] as string[] };
  db.contacts.push(c);
  const inboundAt = at(-120);
  const t = {
    id: id("t"),
    dmAccountId: account,
    contactId: c.id,
    source: account === "ig" ? "native" : "zernio",
    externalId: account === "ig" ? null : "conv-1",
    status: "open",
    pausedAt: null,
    aiOff: false,
    aiHandoffAt: null,
    aiHandoffReason: null,
    aiPausedUntil: null,
    aiLabel: null,
    aiLabelLocked: false,
    aiFacts: null,
    lastDirection: "in",
    lastInboundAt: inboundAt,
    windowEndsAt: new Date(inboundAt.getTime() + 24 * 3600_000),
    ...patch,
  };
  db.threads.push(t);
  if (account === "ig") db.messages.push({ id: id("m"), threadId: t.id, externalId: id("mid.in"), direction: "in", text, transcript: null, status: "sent", sentAt: t.lastInboundAt, unsentAt: null, attachments: null });
  return t;
}
const settings = (patch: Row) => {
  db.settings = db.settings.filter((s) => s.dmAccountId !== (patch.dmAccountId ?? "ig"));
  db.settings.push({ dmAccountId: "ig", ...patch });
};
const reset = () => {
  for (const k of ["threads", "contacts", "messages", "drafts", "runs", "settings", "app"] as const) db[k] = [];
  db.kill = null;
  db.brand = LEGACY_BRAND;
  fleetDown = false;
  clearDmKnowledgeCache();
  calls = [];
  writes = [];
  alerts = [];
  pauses = [];
  onPause = null;
  onWrite = null;
  leaving = [];
  reads = [];
  convo = [];
  convoDown = false;
  alertCalls = [];
  alertAnswer = 201;
  alertBody = null;
  heardFiles = [];
  answer = decision();
  fails = null;
  keyFails = {};
};
/** Their next message in a chat, s seconds after T0. */
const says = (t: Row, text: string | null, s: number, more: Row = {}) => {
  db.messages.push({ id: id("m"), threadId: t.id, externalId: id("mid.in"), direction: "in", text, transcript: null, status: "sent", sentAt: at(s), unsentAt: null, attachments: null, ...more });
  Object.assign(t, { lastDirection: "in", lastInboundAt: at(s), windowEndsAt: new Date(at(s).getTime() + 24 * 3600_000) });
};

// 1. OFF by default: no settings row, nothing is written or called.
reset();
chat("Are you open on Sundays?");
await aiTick(T0);
assert.equal(db.drafts.length, 0, "no draft without a person turning it on");
assert.equal(writes.length + calls.length, 0, "no model or Instagram call");
// A row that is there but off: the same.
settings({ enabled: false, mode: "autopilot" });
await aiTick(T0);
assert.equal(db.drafts.length, 0);
// Off is for what the AI does on its own. A person can still ask for a draft there (DESIGN 4.6): it waits for
// that person, and no tick ever sends it.
const offDraft = await draftThread(db.threads[0]!.id, "request", T0, "u1");
assert.deepEqual([offDraft?.status, offDraft?.bubbles, offDraft?.sendAt], ["draft", [HOURS], null], "a draft on request with AI replies off");
await aiTick(at(3600));
assert.deepEqual([db.drafts.length, sends().length, db.settings[0]!.enabled], [1, 0, false], "nothing more is written, nothing is sent, and the account stays off");

// 2. Drafts only: written, left for a person, never sent.
reset();
settings({ enabled: true });
const t2 = chat("Are you open on Sundays?");
await aiTick(T0);
assert.equal(db.drafts.length, 1);
assert.equal(db.drafts[0]!.status, "draft");
assert.deepEqual([db.drafts[0]!.kind, db.drafts[0]!.asked, db.drafts[0]!.bubbles], ["reply", false, [HOURS]]);
// The spend is metered at each kind's own price: 10 000 tokens in, 20 000 written to the cache, 100 000 read from it, 1 000 out.
assert.deepEqual([db.drafts[0]!.model, db.drafts[0]!.inputTokens, db.drafts[0]!.outputTokens, db.drafts[0]!.costCents], ["claude-check", 130_000, 1_000, 12]);
assert.match(writes[0]!.stable, /^You write Instagram messages as the owner of Sample Client/);
assert.match(writes[0]!.user, /^Person: Alex\n\nConversation so far \(oldest first\):\nTHEM: Are you open on Sundays\?\n/);
assert.match(writes[0]!.volatile, /^Label so far: none yet\nKnown facts: none yet$/m);
assert.equal(t2.aiLabel, "business", "the label the AI picked is on the chat");
assert.equal(t2.aiHandoffAt, null);
assert.ok(notified.some((e) => e.threadId === t2.id && e.kind === "thread"), "and the open Inboxes are told");
await aiTick(at(3600));
assert.equal(sends().length, 0, "drafts only never sends");
// Idempotent: the same message is never written for twice.
await draftQuietThreads(at(10));
assert.equal(db.drafts.filter((d) => d.threadId === t2.id).length, 1);
assert.equal(writes.length, 1);

// 3. Autopilot: queued until 5 s after their message, sent with typing, the chat updated.
reset();
settings({ enabled: true, mode: "autopilot", replyDelayMinSec: 300, replyDelayMaxSec: 300 });
const t3 = chat("What time do you open?", { lastInboundAt: at(-2), windowEndsAt: at(24 * 3600) });
await aiTick(T0);
assert.equal(db.drafts[0]!.status, "queued");
assert.equal(+db.drafts[0]!.sendAt, +at(3), "5 s after their message, whatever delay the account's row holds");
await sendDueDrafts(at(-4));
assert.equal(sends().length, 0, "not taken more than 6 seconds before its time");
assert.equal(pauses.length, 0);
// Taken 2.5 s early: it waits those out, less the typing time, so the first bubble leaves on its second.
reads = [];
await sendDueDrafts(at(0.5));
assert.equal(sends().length, 1);
assert.equal(typing().length, 1, "the typing dots first");
assert.ok(Math.abs(pauses[0]! - (2500 - 1500)) < 500, `waited the rest of its 5 s, less the typing (${pauses[0]} ms)`);
assert.ok(pauses[1]! >= 1000 && pauses[1]! <= 1500, `then the dots until its second (${pauses[1]} ms)`);
// C20: the chat is read from Instagram after the wait and before anything goes out.
assert.equal(reads.length, 1, "one look at Instagram before the send");
assert.match(reads[0]!, new RegExp(`user_id=${db.contacts.find((c) => c.id === t3.contactId)!.externalId}&`));
// C18: the words and the moment the send started are on the row, and the send is the AI's own to the echo hook.
assert.ok(db.drafts[0]!.sentAt, "the send is stamped");
assert.equal(db.drafts[0]!.status, "sent");
assert.equal(db.drafts[0]!.sentHow, "auto");
assert.equal(t3.lastDirection, "out");
assert.ok(notified.some((e) => e.threadId === t3.id && e.kind === "out"), "an AI send tells the open Inboxes");
assert.equal(db.contacts.find((c) => c.id === t3.contactId)!.stage, "engaged", "the stage it chose");
const own3 = db.messages.find((m) => m.threadId === t3.id && m.direction === "out" && m.text === HOURS)!;
assert.ok(own3, "the cleaned line is what went out");
await sendDueDrafts(at(120));
assert.equal(sends().length, 1, "sent once");
// The next turn reads its own line as YOU, and a line typed on the phone as OWNER.
own3.sentAt = at(18);
db.messages.push({ id: id("m"), threadId: t3.id, externalId: id("mid.phone"), direction: "out", text: "Come by at 9", transcript: null, status: "sent", sentAt: at(40), unsentAt: null, attachments: null });
says(t3, "ok and Sundays?", 50);
await draftThread(t3.id, "auto", at(90));
assert.match(writes.at(-1)!.user, /\nTHEM: What time do you open\?\nYOU: Hi We are open 7 AM to 8 PM\nOWNER: Come by at 9\nTHEM: ok and Sundays\?\n/);
// A chat that waited longer than 5 s is answered at once.
assert.equal(+db.drafts.at(-1)!.sendAt, +at(90));
const t3old = chat("Still open?");
await draftThread(t3old.id, "auto", at(90));
assert.equal(+db.drafts.at(-1)!.sendAt, +at(90), "never before now");

// 4. Gates at send time.
const queued = (patch: Row = {}, text = "What time do you open?") => {
  const t = chat(text, patch);
  return t;
};
// the kill switch: kept as a draft for a person
reset();
settings({ enabled: true, mode: "autopilot", replyDelayMinSec: 0, replyDelayMaxSec: 0 });
queued();
await draftQuietThreads(T0);
db.kill = { value: { at: T0.toISOString(), by: "u1" } };
await sendDueDrafts(at(1));
assert.equal(sends().length, 0, "the kill switch stops it");
assert.equal(db.drafts[0]!.status, "draft");
assert.equal(alertCalls.length, 0, "the cap text is for the cap only, not for a send another gate stopped");
// the window closed while it waited
reset();
settings({ enabled: true, mode: "autopilot", replyDelayMinSec: 0, replyDelayMaxSec: 0 });
const tw = queued();
await draftQuietThreads(T0);
tw.windowEndsAt = at(60);
await sendDueDrafts(at(1));
assert.equal(sends().length, 0, "never when the window is closing");
assert.equal(db.drafts[0]!.status, "skipped");
// the team replied in the meantime
reset();
settings({ enabled: true, mode: "autopilot", replyDelayMinSec: 0, replyDelayMaxSec: 0 });
const tt = queued();
await draftQuietThreads(T0);
tt.lastDirection = "out";
await sendDueDrafts(at(1));
assert.equal(sends().length, 0);
assert.equal(db.drafts[0]!.status, "skipped");
// they wrote again: stale, discarded
reset();
settings({ enabled: true, mode: "autopilot", replyDelayMinSec: 0, replyDelayMaxSec: 0 });
const tn = queued();
await draftQuietThreads(T0);
db.messages.push({ id: id("m"), threadId: tn.id, externalId: "mid.newer", direction: "in", text: "also, parking?", status: "sent", sentAt: at(0), unsentAt: null, attachments: null });
await sendDueDrafts(at(1));
assert.equal(sends().length, 0);
assert.equal(db.drafts[0]!.status, "discarded");
// paused while it waited
reset();
settings({ enabled: true, mode: "autopilot", replyDelayMinSec: 0, replyDelayMaxSec: 0 });
const tp = queued();
await draftQuietThreads(T0);
tp.pausedAt = T0;
await sendDueDrafts(at(1));
assert.equal(sends().length, 0);
// the daily cap: kept as a draft
reset();
settings({ enabled: true, mode: "autopilot", replyDelayMinSec: 0, replyDelayMaxSec: 0, dailyCap: 1 });
db.drafts.push({ id: "old", dmAccountId: "ig", threadId: "x", forExternalId: "x", status: "sent", sentHow: "auto", kind: "reply", sentAt: at(-60) });
queued();
await draftQuietThreads(T0);
await sendDueDrafts(at(1));
assert.equal(sends().length, 0);
assert.equal(db.drafts.find((d) => d.id !== "old")!.status, "draft");
// The owner is told the cap was hit: one text, with the code. Not a handoff, so the chat is not marked texted.
assert.deepEqual(alertCalls.map((c) => codesOf(c.body)), [{ account: "sample.handle", leadType: "business", reason: "daily_cap" }]);
assert.equal(db.threads[0]!.aiAlertAt ?? null, null);
// The next reply the cap stops that day sends no second text.
queued({}, "And on Sundays?");
await draftQuietThreads(T0);
await sendDueDrafts(at(1));
assert.equal(alertCalls.length, 1, "one daily cap text a day");
// A follow-up sent today does not count toward the cap (A6): only replies, thanks lines and holding lines do.
reset();
settings({ enabled: true, mode: "autopilot", dailyCap: 1 });
db.drafts.push({ id: "old", dmAccountId: "ig", threadId: "x", forExternalId: "x#follow1", status: "sent", sentHow: "auto", kind: "follow1", sentAt: at(-60) });
queued();
await draftQuietThreads(T0);
await sendDueDrafts(at(1));
assert.equal(sends().length, 1, "a sent follow-up leaves the cap alone");

// 5. Never written for at all.
reset();
settings({ enabled: true, mode: "autopilot" });
chat("hi", { pausedAt: T0 });
chat("hi", { aiOff: true });
chat("hi", { aiHandoffAt: T0 });
chat("hi", { aiPausedUntil: at(3600) });
chat("hi", { lastDirection: "out" });
chat("hi", { windowEndsAt: at(-1) });
chat("hi", { lastInboundAt: at(-0.5), windowEndsAt: at(3600) });
const friend = chat("hi");
db.contacts.find((c) => c.id === friend.contactId)!.tags = ["Friend"];
const auto = chat("GUIDE");
db.runs.push({ dmAccountId: "ig", eventKey: `message:${db.messages.find((m) => m.threadId === auto.id)!.externalId}`, status: "sent" });
// R11: the brand's other Instagram account writes in. The two never answer each other.
db.accounts.push({ id: "ig2", socialAccountId: "sa-ig2", platform: "instagram", transport: "native", status: "active", accessTokenEnc: null, username: "Sample.Second", clientId: "c1" });
const sibling = chat("yo");
db.contacts.find((c) => c.id === sibling.contactId)!.handle = "@sample.second";
await aiTick(T0);
db.accounts.pop();
assert.equal(writes.length, 0, "paused, off, handed off, team pause, they spoke last, window, still typing, friend, automation answered, own account");
// C25: a friend, an automation's answer and the own account get a skipped row, so they are not picked on every tick. The rest get none.
assert.deepEqual(
  db.drafts.map((d) => [d.threadId, d.status, d.reason]),
  [
    [friend.id, "skipped", "Tagged friend: the AI never replies to friends"],
    [auto.id, "skipped", "An automation answered this message"],
    [sibling.id, "skipped", "One of the brand's own accounts: the two never answer each other"],
  ],
);
// C19: with a row for their newest message, none of them is picked again.
assert.equal(await draftQuietThreads(T0), 0);
assert.equal(db.drafts.length, 3);
// The raw query that picks them, pinned (C24): the pause compared with their message (C25), and no row for their newest message (C19).
assert.match(quietSql, /\(t\."aiPausedUntil" IS NULL OR t\."lastInboundAt" > t\."aiPausedUntil"\)/);
assert.match(quietSql, /NOT EXISTS \( SELECT 1 FROM "DmAiDraft" d WHERE d\."threadId" = t\."id" AND d\."forExternalId" = \( SELECT m\."externalId" FROM "DmMessage" m WHERE m\."threadId" = t\."id" AND m\."direction" = 'in' AND m\."unsentAt" IS NULL ORDER BY m\."sentAt" DESC, m\."id" DESC LIMIT 1 \) \)/);
// Their newest message is the newest one still there: a chat that holds only messages they took back is not picked.
assert.match(quietSql, /AND EXISTS \( SELECT 1 FROM "DmMessage" m WHERE m\."threadId" = t\."id" AND m\."direction" = 'in' AND m\."unsentAt" IS NULL \)/);
assert.match(quietSql, /t\."source" = 'native' AND t\."lastDirection" = 'in' AND t\."status" <> 'done' AND t\."pausedAt" IS NULL AND t\."aiOff" = false AND t\."aiHandoffAt" IS NULL AND t\."lastInboundAt" <= \? AND t\."lastInboundAt" > \? AND t\."windowEndsAt" > \?/);
assert.match(quietSql, /a\."transport" = 'native' AND a\."status" = 'active' AND a\."platform" = 'instagram' AND s\."enabled" = true/);
// C25: a message that came while a person had the chat is not answered when the pause runs out, only one written after it.
reset();
settings({ enabled: true, mode: "autopilot" });
const during = chat("you there?", { aiPausedUntil: at(-60) });
const after = chat("hello again", { aiPausedUntil: at(-600) });
await draftQuietThreads(T0);
assert.deepEqual(db.drafts.map((d) => d.threadId), [after.id], "their message from before the pause ended is left to the person");
assert.equal(during.lastDirection, "in");

// 6. The decision as rows. A handoff rule forces the handoff, and the model still picks the label and writes the holding line.
reset();
settings({ enabled: true, mode: "autopilot" });
answer = decision({ label: "booking", action: "handoff", handoff: "other", bubbles: ["One sec, checking on that"], reason: "price" });
const th = chat("How much is a class for a group of 6?");
await aiTick(T0);
assert.equal(writes.length, 1, "a rule match goes through the model too");
assert.match(writes[0]!.volatile, /^About this turn: Asked about price\. A person takes over this chat: choose "handoff"\.$/m);
const dh = db.drafts[0]!;
assert.deepEqual([dh.status, dh.kind, dh.asked, dh.bubbles, dh.reason], ["queued", "handoff", false, ["One sec, checking on that"], "Asked about price"], "the holding line waits in the queue like a reply");
assert.equal(th.aiHandoffReason, "deal: Asked about price", "a handoff stores its code");
assert.equal(+th.aiHandoffAt, +T0);
assert.equal(th.aiLabel, "booking");
// C2: the owner is texted the moment the handoff is stored, before the holding line goes out: the account, the lead type, the code.
assert.equal(sends().length, 0);
assert.deepEqual(alertCalls.map((c) => [c.url, codesOf(c.body)]), [[ALERT_URL, { account: "sample.handle", leadType: "booking", reason: "deal" }]]);
assert.equal(+th.aiAlertAt, +T0, "the chat shows the owner was texted");
// The holding line goes out although the chat is handed off, and although they wrote again while it waited (C2).
says(th, "hello?", 0);
await aiTick(at(60));
assert.deepEqual(sends().map((c) => c.body!.message.text), ["One sec, checking on that"]);
assert.equal(dh.status, "sent");
assert.equal(db.drafts.filter((d) => d.threadId === th.id).length, 1, "and nothing more is written for a chat the team has");
assert.equal(alertCalls.length, 1, "one text for one handoff, and a holding line arms no follow-up");
// A number typed in the app goes with the alert, so the text goes there. The cases above have none: the website texts its own.
reset();
db.brand = { ...LEGACY_BRAND, sources: [{ kind: "alert", url: ALERT_URL, to: "+15615550100" }] };
settings({ enabled: true, mode: "autopilot" });
answer = decision({ label: "booking", action: "handoff", handoff: "other", bubbles: ["One sec, checking on that"], reason: "price" });
chat("How much is a class for a group of 6?");
await aiTick(T0);
assert.deepEqual(alertCalls.map((c) => codesOf(c.body)), [{ account: "sample.handle", leadType: "booking", reason: "deal", to: "+15615550100" }]);
// Every other gate still holds for a holding line: the kill switch keeps it as a draft.
reset();
settings({ enabled: true, mode: "autopilot" });
answer = decision({ label: "booking", action: "handoff", handoff: "deal", bubbles: [] });
const thk = chat("Can you do a better deal?");
await draftQuietThreads(T0);
assert.deepEqual([db.drafts[0]!.status, db.drafts[0]!.bubbles], ["queued", [HOLDING]], "a handoff with nothing to say gets the fixed holding line");
db.kill = { value: { at: T0.toISOString(), by: "u1" } };
await sendDueDrafts(at(1));
assert.equal(sends().length, 0, "the kill switch stops a holding line too");
assert.equal(db.drafts[0]!.status, "draft");
assert.ok(thk.aiHandoffAt, "the chat stays with the team");
// A STOP they write after the handoff, while the holding line waits: no fresh turn would read it, so the send does. Nothing goes out.
reset();
settings({ enabled: true, mode: "autopilot" });
answer = decision({ label: "booking", action: "handoff", handoff: "deal", bubbles: [] });
const tho = chat("Can you do a better deal?");
await aiTick(T0);
says(tho, "STOP", 10);
await aiTick(at(60));
assert.deepEqual([sends().length, tho.aiOff, +tho.pausedAt, db.drafts.map((d) => [d.status, d.reason])], [0, true, +at(60), [["discarded", "They asked not to be messaged"]]], "a STOP after the handoff stops the holding line");
// And a STOP that is not their newest message: it is read among everything they wrote since our last one.
reset();
settings({ enabled: true, mode: "autopilot" });
answer = decision({ label: "booking", action: "handoff", handoff: "deal", bubbles: [] });
const tho2 = chat("Can you do a better deal?");
await aiTick(T0);
says(tho2, "STOP", 10);
says(tho2, "seriously", 12);
await aiTick(at(60));
assert.deepEqual([sends().length, tho2.aiOff, db.drafts.map((d) => [d.status, d.reason])], [0, true, [["discarded", "They asked not to be messaged"]]], "a STOP and one more message after the handoff stop the holding line");
// The model's own handoff, with its code.
reset();
settings({ enabled: true, mode: "autopilot" });
answer = decision({ action: "handoff", handoff: "not_on_site", bubbles: [], reason: "Not sure about mats" });
const tm = chat("Can I bring my own mat?");
await aiTick(T0);
assert.deepEqual([db.drafts[0]!.status, db.drafts[0]!.kind], ["queued", "handoff"]);
assert.equal(tm.aiHandoffReason, "not_on_site: Not sure about mats");
// Three texts a day for "the AI had no answer". The fourth chat goes to Needs you with no text. A deal always texts.
reset();
settings({ enabled: true, mode: "autopilot" });
answer = decision({ action: "handoff", handoff: "not_on_site", bubbles: [], reason: "Not sure about mats" });
const soft = ["Can I bring my own mat?", "Do you have mats?", "Are mats allowed?", "What about mats?"].map((q) => chat(q));
await aiTick(T0);
assert.deepEqual([alertCalls.length, soft.filter((t) => t.aiHandoffAt).length, soft.filter((t) => t.aiAlertAt).length], [3, 4, 3], "three texts, four chats in Needs you");
answer = decision({ label: "booking", action: "handoff", handoff: "deal", bubbles: [] });
chat("Can you do a better deal?");
await aiTick(at(30));
assert.equal(alertCalls.length, 4, "a deal is always a text");
// So is an investor whose photo names the handoff.
answer = decision({ label: "investor", action: "handoff", handoff: "investor", bubbles: [] });
chat("I got this car, want to put it in your fleet");
db.messages.at(-1)!.attachments = [{ type: "image" }];
await aiTick(at(40));
assert.deepEqual([alertCalls.length, alertCalls.at(-1)!.body.reason], [5, "photo"]);
// And one Claude never answered, with the three texts of the day used up. Anyone else then only shows in Needs you.
answer = new Error("overloaded");
const down = [chat("Is there a mat in the back?"), chat("ok I have it ready, whats next", { aiLabel: "investor" })];
await aiTick(at(50));
await aiTick(at(50 + 11 * 60));
assert.deepEqual([down.map((t) => !!t.aiHandoffAt), alertCalls.length, alertCalls.at(-1)!.body.leadType], [[true, true], 6, "investor"]);
// A reply that used up a free answer from the ebook keeps saying so once it is sent: the next turn counts it.
reset();
settings({ enabled: true, mode: "autopilot" });
setAiKnowledge(async () => [{ kind: "book", title: "Ebook.pdf", text: "Start your rental business with one car people already ask for." }]);
answer = decision({ label: "ebook", bubbles: ["Start with one car people already ask for"], book: true });
const teb = chat("How do I start a rental business?");
await aiTick(T0);
await sendDueDrafts(at(60));
assert.deepEqual(db.drafts.map((d) => [d.status, d.reason]), [["sent", "Answered from the ebook"]]);
says(teb, "And how do I grow the business?", 120);
await aiTick(at(180));
assert.match(writes.at(-1)!.volatile, /free answer 2 of 3/);
// Held back as a draft it still says so, and it counts once a person sends it.
convoDown = true;
await sendDueDrafts(at(240));
convoDown = false;
const heldBook = db.drafts.at(-1)!;
assert.deepEqual([heldBook.status, heldBook.reason], ["draft", "Answered from the ebook. Could not read the chat on Instagram before sending: left as a draft"]);
Object.assign(heldBook, { status: "sent", sentHow: "as_is", sentAt: at(250) });
says(teb, "And where do I get customers for the business?", 300);
await aiTick(at(360));
assert.match(writes.at(-1)!.volatile, /free answer 3 of 3/);
setAiKnowledge(async () => []);
// An answer that cannot be read: a quiet handoff, no line to the customer, no label.
answer = { nonsense: true };
const tq = chat("What do you offer?");
await aiTick(T0);
const dq = db.drafts.find((d) => d.threadId === tq.id)!;
assert.deepEqual([dq.status, dq.kind, dq.bubbles, dq.sendAt], ["handoff", "handoff", [], null]);
assert.equal(tq.aiHandoffReason, "no_answer: The AI's answer could not be read");
assert.equal(tq.aiLabel, null);
// Ignore: a skipped row, nothing sent, no handoff.
reset();
settings({ enabled: true, mode: "autopilot" });
answer = decision({ action: "ignore", bubbles: [], stage: "won", note: "", reason: "they said thanks" });
const ts = chat("thanks!");
await aiTick(T0);
const dsk = db.drafts.find((d) => d.threadId === ts.id)!;
assert.deepEqual([dsk.status, dsk.reason, dsk.bubbles], ["skipped", "No reply needed: they said thanks", []]);
assert.equal(ts.aiHandoffAt, null);
// A chat it cannot place (C1): a skipped row, no handoff and no label, and their next message gets a fresh turn.
answer = decision({ label: "personal", action: "handoff", handoff: "unsure", bubbles: ["Hey"], reason: "A bare greeting" });
const tu = chat("Yo");
await aiTick(T0);
const du = db.drafts.find((d) => d.threadId === tu.id)!;
assert.deepEqual([du.status, du.reason, du.bubbles, du.sendAt], ["skipped", "A bare greeting", [], null], "unsure writes a skipped row");
assert.deepEqual([tu.aiHandoffAt, tu.aiHandoffReason, tu.aiLabel], [null, null, null], "and sets no handoff and no label");
assert.equal(alertCalls.length, 0, "an ignore and an unsure never text the owner (C1)");
await sendDueDrafts(at(3600));
assert.equal(sends().length, 0, "an ignored chat and a chat it cannot place get no message");
answer = decision({ label: "booking" });
says(tu, "Do you have the Urus this weekend?", 3600);
await aiTick(at(3660));
assert.deepEqual(db.drafts.filter((d) => d.threadId === tu.id).map((d) => d.status), ["skipped", "queued"], "the next message is read again");
assert.equal(tu.aiLabel, "booking");
// A label a person set is kept, whatever the model picks.
const tl = chat("Are you open on Sundays?", { aiLabel: "investor", aiLabelLocked: true });
await aiTick(at(3660));
assert.equal(tl.aiLabel, "investor", "a locked label is kept");
assert.match(writes.at(-1)!.volatile, /^Label so far: investor \(.+\), set by a person: keep it$/m);
assert.equal(db.drafts.find((d) => d.threadId === tl.id)!.status, "queued");
// So is a label a person cleared and locked: the model's pick is never written over it.
const tl0 = chat("Are you open on Sundays?", { aiLabel: null, aiLabelLocked: true });
await aiTick(at(3660));
assert.equal(db.drafts.find((d) => d.threadId === tl0.id)!.status, "queued");
assert.equal(tl0.aiLabel, null, "a locked chat with no label stays that way");
// A person sets a label while the model is writing: the lock is read by the statement that writes the label, so
// the model's pick never lands on theirs.
const tgap = chat("Are you open on Sundays?");
onWrite = () => void Object.assign(tgap, { aiLabel: "investor", aiLabelLocked: true });
await aiTick(at(3660));
assert.deepEqual([tgap.aiLabel, db.drafts.find((d) => d.threadId === tgap.id)!.status], ["investor", "queued"], "a label locked mid-turn is kept");
// A no-reply label a person locked (C1): the model is not asked for a new message, and a STOP there is still read.
const tsp = chat("How much is the Urus?", { aiLabel: "spam", aiLabelLocked: true });
const askedSoFar = writes.length;
const dsp = await draftThread(tsp.id, "auto", at(3660));
assert.deepEqual([writes.length - askedSoFar, dsp!.status, dsp!.reason], [0, "skipped", "Labeled as a chat the AI does not answer"], "a locked no-reply label costs no model call");
says(tsp, "STOP", 3670);
says(tsp, "seriously", 3675);
await draftThread(tsp.id, "auto", at(3735));
assert.equal(tsp.aiOff, true, "a STOP in a labeled chat still turns the AI off, with one more message after it too");
// What the chat learned is merged: a new fact is added, a better one replaces, a known one is never emptied,
// and a fact stored under a name this turn does not carry stays.
answer = decision({ label: "booking", facts: { car: "", dates: "3 days", area: "Broward", age: "", insurance: "" } });
const tfa = chat("Make it 3 days, delivered to Broward", { aiLabel: "booking", aiFacts: { car: "Urus", dates: "2 days", seats: "4" } });
await aiTick(at(3660));
assert.match(writes.at(-1)!.volatile, /^Known facts: car: Urus; dates: 2 days$/m);
assert.deepEqual(tfa.aiFacts, { car: "Urus", dates: "3 days", area: "Broward", seats: "4" }, "facts merge");
answer = decision({ label: "booking" });
says(tfa, "ok", 3700);
await aiTick(at(3760));
assert.equal(db.drafts.filter((d) => d.threadId === tfa.id).length, 2);
assert.deepEqual(tfa.aiFacts, { car: "Urus", dates: "3 days", area: "Broward", seats: "4" }, "a turn that learned nothing erases nothing");
// A thanks is a reply of kind thanks, and a chat gets one in 24 hours at most (C12).
reset();
settings({ enabled: true, mode: "autopilot" });
answer = decision({ action: "thanks", bubbles: ["Appreciate you!"], reason: "story mention" });
const tth = chat(null);
db.messages.at(-1)!.attachments = [{ type: "story_mention" }];
await aiTick(T0);
assert.deepEqual([db.drafts[0]!.status, db.drafts[0]!.kind, db.drafts[0]!.bubbles], ["queued", "thanks", ["Appreciate you"]]);
await sendDueDrafts(at(1));
assert.deepEqual(sends().map((c) => c.body!.message.text), ["Appreciate you"]);
db.drafts[0]!.createdAt = T0;
says(tth, null, 100, { attachments: [{ type: "story_mention" }] });
await aiTick(at(200));
assert.deepEqual([db.drafts[1]!.status, db.drafts[1]!.reason, db.drafts[1]!.bubbles], ["skipped", "Already thanked them in the last 24 hours", []]);
db.drafts[0]!.createdAt = at(-25 * 3600);
says(tth, null, 300, { attachments: [{ type: "story_mention" }] });
await aiTick(at(400));
assert.deepEqual([db.drafts[2]!.status, db.drafts[2]!.kind], ["queued", "thanks"], "and again a day later");
// A thanks that cannot go out is discarded, never left as a draft for a person (C21): the kill switch, and drafts only.
reset();
settings({ enabled: true, mode: "autopilot" });
answer = decision({ action: "thanks", bubbles: ["Appreciate you!"], reason: "story mention" });
const tkt = chat(null);
db.messages.at(-1)!.attachments = [{ type: "story_mention" }];
await aiTick(T0);
db.kill = { value: { at: T0.toISOString(), by: "u1" } };
await sendDueDrafts(at(1));
assert.deepEqual([db.drafts[0]!.status, db.drafts[0]!.kind, sends().length], ["discarded", "thanks", 0], "the kill switch discards a thanks");
db.kill = null;
settings({ enabled: true });
chat(null);
db.messages.at(-1)!.attachments = [{ type: "story_mention" }];
await aiTick(T0);
assert.deepEqual([db.drafts[1]!.status, db.drafts[1]!.kind], ["discarded", "thanks"], "drafts only: a thanks is not left as a draft");
// A person who asks for a draft there is told there is nothing to answer.
const dreq = await draftThread(tkt.id, "request", at(2), "u1");
assert.deepEqual([dreq!.status, dreq!.reason, dreq!.bubbles], ["skipped", "No reply needed", []]);
// An emoji on a story: a like, no words, no call to the model, and the chat does not wait for an answer.
reset();
settings({ enabled: true, mode: "autopilot", dailyCap: 1 });
const FIRE = "\u{1F525}";
const HEART = "\u2764\uFE0F";
const swipe = { attachments: [{ type: "story_reply", id: "st1", url: null }] };
const tlk = chat(FIRE);
Object.assign(db.messages.at(-1)!, swipe);
const fireMid = db.messages.at(-1)!.externalId;
// The daily cap is for messages: it is used up here, and the like still goes out.
db.drafts.push({ id: "capped", dmAccountId: "ig", threadId: "x", forExternalId: "x", status: "sent", sentHow: "auto", kind: "reply", bubbles: ["Yea"], sentAt: at(-60), createdAt: at(-60) });
await draftThread(tlk.id, "auto", T0);
assert.deepEqual(db.drafts.filter((d) => d.threadId === tlk.id).map((d) => [d.forExternalId, d.kind, d.status, d.bubbles]), [[fireMid, "reply", "skipped", []], [`${fireMid}#react`, "like", "queued", [HEART]]]);
await sendDueDrafts(at(1));
assert.deepEqual([likes(), sends().length, typing().length, writes.length], [[[fireMid, HEART]], 0, 0, 0], "a heart on their message and nothing else");
assert.deepEqual([db.messages.find((m) => m.externalId === fireMid)!.reactions, tlk.lastDirection, tlk.aiLabel], [{ you: HEART }, "in", null], "a like is no answer: the chat stays where it was");
// The next story too, whatever the one a day says: that one is for the likes the model picks.
says(tlk, null, 100, swipe);
await aiTick(at(200));
await sendDueDrafts(at(201));
assert.deepEqual([likes().length, sends().length, writes.length], [2, 0, 0], "a story reaction with no text at all");
// Then they write: the model answers, the first line still says it is automated, and its own like waits for another day.
settings({ enabled: true, mode: "autopilot" });
answer = decision({ react: "fire" });
db.brand = null;
says(tlk, "yall open sunday", 300);
await aiTick(at(400));
await sendDueDrafts(at(401));
assert.deepEqual([likes().length, sends().length > 0, writes.length], [2, true, 1], "one like a day in a chat");
assert.match(sends()[0]!.body!.message.text, /automated/i, "a like is not a first message");
assert.doesNotMatch(writes[0]!.user, /OWNER/);
// With a reply: the like goes beside it, and the words never wait for a like that Instagram is slow to take. A handoff gets none, and drafts only sends nothing on its own.
reset();
settings({ enabled: true, mode: "autopilot" });
answer = decision({ react: "laugh" });
const tlr = chat("lol yall wild. open sunday");
await aiTick(T0);
let wordsFirst = false;
onLike = async () => {
  for (let n = 0; n < 100 && !wordsFirst; n++) await new Promise((r) => setTimeout(r, 10)).then(() => (wordsFirst = sends().length > 0));
};
await sendDueDrafts(at(1));
onLike = null;
assert.deepEqual([likes(), tlr.lastDirection], [[[db.messages[0]!.externalId, "\u{1F602}"]], "out"]);
assert.ok(wordsFirst, "the reply left while the like was still on its way");
answer = decision({ action: "handoff", handoff: "complaint", react: "heart", bubbles: [HOLDING] });
chat("the car was dirty");
await aiTick(T0);
// A thanks that needs no words still gets its like.
answer = decision({ action: "ignore", react: "heart", bubbles: [], reason: "said thanks" });
const tly = chat("appreciate it bro");
await aiTick(T0);
await sendDueDrafts(at(1));
assert.deepEqual([likes().length, likes()[1]![1], tly.lastDirection], [2, HEART, "in"], "none for the complaint");
settings({ enabled: true });
chat(FIRE);
Object.assign(db.messages.at(-1)!, swipe);
await aiTick(T0);
assert.equal(db.drafts.filter((d) => d.kind === "like" && d.status === "queued").length, 0, "drafts only: no like");
// What stops a message stops a like: a person who took the chat, the kill switch, a message they took back, a chat they wrote in again.
settings({ enabled: true, mode: "autopilot" });
for (const [why, stop] of [
  ["paused", (t: Row) => (t.pausedAt = T0)],
  ["killed", () => (db.kill = { value: { at: T0.toISOString(), by: "u1" } })],
  ["taken back", (t: Row) => (db.messages.find((m) => m.threadId === t.id)!.unsentAt = T0)],
  ["wrote again", (t: Row) => says(t, "how much", 1)],
] as Array<[string, (t: Row) => unknown]>) {
  const n = likes().length;
  const t = chat(FIRE);
  Object.assign(db.messages.at(-1)!, swipe);
  await draftThread(t.id, "auto", T0);
  stop(t);
  await sendDueDrafts(at(1));
  const row = db.drafts.find((d) => d.threadId === t.id && d.kind === "like")!;
  assert.deepEqual([likes().length - n, row.status], [0, "discarded"], why);
  db.kill = null;
}
// Instagram refuses it: the row says so, and the chat still waits.
reset();
settings({ enabled: true, mode: "autopilot" });
const tlf = chat(FIRE);
Object.assign(db.messages.at(-1)!, swipe);
await draftThread(tlf.id, "auto", T0);
reactDown = "all";
await sendDueDrafts(at(1));
reactDown = false;
assert.deepEqual([db.drafts.at(-1)!.status, tlf.lastDirection, likes().map(([, x]) => x)], ["failed", "in", [HEART, "love"]], "a refused emoji is tried once as the plain heart");
/** An emoji on a story in a chat of its own: written for, then `between`, then its time comes. */
const swiped = async (text: string | null, between: (t: Row, m: Row) => unknown = () => undefined, patch: Row = {}) => {
  reset();
  settings({ enabled: true, mode: "autopilot" });
  const t = chat(text, patch);
  const m = Object.assign(db.messages.at(-1)!, swipe);
  await draftThread(t.id, "auto", T0);
  between(t, m);
  await sendDueDrafts(at(1));
  return { t, m, row: db.drafts.find((d) => d.kind === "like") };
};
// Only the laugh is refused: the row, the message and the chat's line say the heart that is there.
reactDown = "emoji";
let sw = await swiped("\u{1F602}");
reactDown = false;
assert.deepEqual([sw.row!.bubbles, sw.m.reactions.you], [[HEART], HEART]);
// The owner tapped one from the phone first: it stays.
phoneLike = "\u{1F525}";
sw = await swiped(FIRE);
phoneLike = null;
assert.deepEqual([likes().length, sw.row!.status, sw.row!.reason], [0, "discarded", "A person reacted to it already"]);
// A chat the AI does not answer gets no like either, and no call to the model.
sw = await swiped(FIRE, undefined, { aiLabel: "spam" });
assert.deepEqual([sw.row, likes().length, writes.length], [undefined, 0, 0]);
// No text, and Instagram does not show what it is: it can be a voice note with a question. No like, no words, a person looks.
notShown = true;
sw = await swiped(null);
notShown = false;
assert.deepEqual([sw.row!.status, likes().length, sends().length, writes.length, sw.t.lastDirection], ["discarded", 0, 0, 0, "in"]);
assert.match(sw.row!.reason, /a person has to look/);
// The same when the model picked the reaction: what Instagram does not show gets none.
reset();
settings({ enabled: true, mode: "autopilot" });
answer = decision({ action: "ignore", react: "heart", bubbles: [], reason: "an emoji" });
const tlu = chat(null);
db.messages.at(-1)!.attachments = [{ type: "story_reply", id: "st1", url: null }, { type: "unsupported" }];
notShown = true;
await draftThread(tlu.id, "auto", T0);
await sendDueDrafts(at(1));
notShown = false;
assert.deepEqual([writes.length, likes().length, tlu.lastDirection], [1, 0, "in"]);
answer = decision();
// A voice note: read as its words once they are stored; one nobody could read goes to a person.
reset();
settings({ enabled: true, mode: "autopilot" });
const tv = chat(null);
Object.assign(db.messages.at(-1)!, { transcript: "need it friday", attachments: [{ type: "audio" }] });
await aiTick(T0);
assert.match(writes[0]!.user, /^THEM: \[voice note\] "need it friday" \[audio\]$/m);
assert.deepEqual([db.drafts[0]!.status, db.drafts[0]!.kind, tv.aiHandoffAt], ["queued", "reply", null]);
const tv2 = chat(null);
db.messages.at(-1)!.attachments = [{ type: "audio" }];
await aiTick(T0);
assert.deepEqual([db.drafts[1]!.kind, db.drafts[1]!.bubbles], ["handoff", [HOLDING]]);
assert.equal(tv2.aiHandoffReason, "voice_unreadable: Their voice note could not be read");
// A Claude that is too busy is a failed try, never a send and no key alert. Their message is not burned: the row
// gives up its name, so the chat is tried again (13b has every kind of failure).
answer = new Error("overloaded");
const tf = chat("Where are you?");
await aiTick(T0);
assert.deepEqual(
  db.drafts.filter((d) => d.threadId === tf.id).map((d) => [d.status, d.reason, /^mid\.in\d+#try:\d+$/.test(d.forExternalId)]),
  [["failed", DM_AI_ERROR_TEXT.busy, true]],
);
assert.equal(alerts.length, 0);
// A handoff the code decided before the model is kept when the model fails: the chat goes to the team, with no line to the customer.
const sentSoFar = sends().length;
const tfr = chat("How much is a class for a group of 6?");
await aiTick(T0);
await aiTick(at(60));
const dfr = db.drafts.find((d) => d.threadId === tfr.id)!;
assert.deepEqual([dfr.status, dfr.kind, dfr.bubbles, tfr.aiHandoffReason, +tfr.aiHandoffAt, sends().length - sentSoFar], ["handoff", "handoff", [], "deal: Asked about price", +T0, 0], "a rule match is not lost with the model");
// Both handoffs of this run texted the owner with their code: the voice note, and the one stored after the model failed.
assert.deepEqual(alertCalls.map((c) => c.body.reason), ["voice_unreadable", "deal"]);
assert.equal(+tfr.aiAlertAt, +T0);
// Not a chat the AI placed as one it does not answer: a friend's photo stays silent, as it does when the model works.
const tfp = chat("look", { aiLabel: "personal" });
db.messages.at(-1)!.attachments = [{ type: "image" }];
await aiTick(at(60));
assert.deepEqual([db.drafts.find((d) => d.threadId === tfp.id)!.status, tfp.aiHandoffAt], ["failed", null]);

// 7. Messenger: never unprompted, a draft on request inside the window only.
reset();
settings({ enabled: true, mode: "autopilot", dmAccountId: "fb" });
const tfb = chat("Hi! Are you open on Sundays?", {}, "fb");
await aiTick(T0);
assert.equal(db.drafts.length, 0, "Messenger is never written for on its own");
zernioMessages = [{ id: "zm1", message: "Hi! Are you open on Sundays?", direction: "incoming", createdAt: at(-300).toISOString(), attachments: [] }];
const r = await draftThread(tfb.id, "request", T0, "u1");
assert.equal(r?.status, "draft", "a person asked: a draft, never queued");
await sendDueDrafts(at(3600));
assert.equal(sends().length, 0);
// A holding line and a thanks line are for native Instagram chats only: here a handoff stays quiet and a thanks is nothing.
answer = decision({ label: "booking", action: "handoff", handoff: "deal", bubbles: ["One sec, checking on that"], reason: "wants a deal" });
const quiet = await draftThread(tfb.id, "request", at(1), "u1");
assert.deepEqual([quiet!.status, quiet!.bubbles, quiet!.sendAt], ["handoff", [], null]);
assert.equal(tfb.aiHandoffAt, null, "a person's request never hands the chat off");
answer = decision({ action: "thanks", bubbles: ["Appreciate you"] });
const nothanks = await draftThread(tfb.id, "request", at(2), "u1");
assert.deepEqual([nothanks!.status, nothanks!.kind, nothanks!.bubbles], ["skipped", "reply", []]);
answer = decision();
zernioMessages = [{ id: "zm2", message: "old", direction: "incoming", createdAt: at(-25 * 3600).toISOString(), attachments: [] }];
const closed = await draftThread(tfb.id, "request", at(5), "u1");
assert.equal(closed?.status, "failed");
assert.match(closed!.reason ?? "", /window closed/);
// C9: a no-reply label silences native Instagram chats only. On Messenger a person who asks for a draft gets one,
// whatever the AI labeled the chat. The same answer in a native Instagram chat is silence.
answer = decision({ label: "personal" });
zernioMessages = [{ id: "zm3", message: "Hi! Are you open on Sundays?", direction: "incoming", createdAt: at(-300).toISOString(), attachments: [] }];
const elsewhere = await draftThread(tfb.id, "request", at(6), "u1");
assert.deepEqual([elsewhere!.status, elsewhere!.bubbles], ["draft", [HOURS]], "not silenced outside native Instagram");
const silenced = await draftThread(chat("Hi! Are you open on Sundays?").id, "request", at(6), "u1");
assert.deepEqual([silenced!.status, silenced!.bubbles], ["skipped", []], "silenced in a native Instagram chat");
answer = decision();
// and with AI replies off there, the worker still writes nothing on its own
db.settings = [];
assert.equal(await draftThread(tfb.id, "auto", at(9)), null);

// 8. Live sources: in the prompt, their links allowed, the private keys gone.
reset();
settings({ enabled: true });
db.brand = { sources: [{ kind: "fleet", url: FLEET_URL }], sourceKeyEnc: encryptSecret("bot-key-1234"), contactEmail: "team@sample.test", disclose: false };
answer = decision({ label: "booking", bubbles: ["The Urus is open tomorrow: https://dudrents.com/fleet/urus", "More at https://random.example/deal"], note: "", reason: "availability" });
const tk = chat("Is the Urus free tomorrow?");
await aiTick(T0);
assert.equal(writes.length, 1);
assert.match(writes[0]!.live, /LIVE SOURCE: Fleet and availability \(from https:\/\/dudrents\.com\/fleet\)/, "the live fleet is in the prompt");
assert.match(writes[0]!.live, /- Lamborghini Urus \(urus\): \$899\/day\. Available now\. Open in the next 30 days: 2026-11-28 to 2026-11-29\. Book: https:\/\/dudrents\.com\/fleet\/urus/);
assert.match(writes[0]!.stable, /give exactly team@sample\.test\.$/m);
assert.match(writes[0]!.live, /Today is Friday, November 27, 2026/);
assert.doesNotMatch(writes[0]!.stable, /LIVE SOURCE|Today is/, "nothing of one day or one chat is in the part that never changes");
assert.doesNotMatch(JSON.stringify(writes[0]), /SECRETVIN|bot-key-1234/, "private keys never reach the model");
assert.equal(sourceCalls.at(-1)!.auth, "Bearer bot-key-1234", "the source key goes in the header");
const dk = db.drafts.find((d) => d.threadId === tk.id)!;
assert.equal(dk.status, "draft");
assert.ok(dk.bubbles[0].includes("https://dudrents.com/fleet/urus"), "the fleet booking link stays");
assert.ok(!dk.bubbles.join(" ").includes("random.example"), "a random link is stripped");
assert.equal(writes[0]!.apiKey, undefined, "no brand key: the agency key");

// 9. A source that is down: what depends on it goes to the team, the rest is answered.
reset();
settings({ enabled: true, mode: "autopilot" });
db.brand = { sources: [{ kind: "fleet", url: FLEET_URL }], disclose: false };
fleetDown = true;
answer = decision({ label: "booking", bubbles: ["Yes the Urus is open tomorrow"] });
const readsBefore = sourceCalls.length;
const tdown = chat("is the Urus free tomorrow?");
await aiTick(T0);
assert.equal(sourceCalls.length - readsBefore, 4, "a failed read is not cached: a new lead's website is read ahead and once more in the turn, twice each, before a person takes over");
assert.equal(writes.length, 1);
assert.match(writes[0]!.volatile, /^About this turn: Fleet and availability could not be read just now, so the team should answer\. A person takes over this chat: choose "handoff"\.$/m);
const ddown = db.drafts.find((d) => d.threadId === tdown.id)!;
assert.deepEqual([ddown.status, ddown.kind, ddown.bubbles], ["queued", "handoff", [HOLDING]], "what the model guessed is dropped: only the holding line goes out");
assert.equal(tdown.aiHandoffReason, "site_down: Fleet and availability could not be read just now, so the team should answer");
assert.ok(tdown.aiHandoffAt);
answer = decision();
const thours = chat("what are your hours?");
await draftQuietThreads(T0);
assert.equal(writes.length, 2, "a question that does not need the fleet is answered");
assert.match(writes[1]!.volatile, /These live sources could not be read just now: Fleet and availability\./);
assert.match(writes[1]!.live, /LIVE SOURCE: Fleet and availability: could not be read just now\./);
assert.deepEqual([db.drafts.find((d) => d.threadId === thours.id)!.status, thours.aiHandoffAt], ["queued", null]);

// 10. Opt-out: the AI and the DM automations stop in that chat, queued replies dropped, nothing sent.
reset();
settings({ enabled: true, mode: "autopilot", replyDelayMinSec: 0, replyDelayMaxSec: 0 });
const tstop = chat("STOP");
db.drafts.push({ id: "q-old", dmAccountId: "ig", threadId: tstop.id, forExternalId: "mid.older", status: "queued", sendAt: at(-1), bubbles: ["Earlier reply"] });
db.drafts.push({ id: "q-other", dmAccountId: "ig", threadId: "another", forExternalId: "mid.x", status: "queued", sendAt: at(600), bubbles: ["x"] });
await draftQuietThreads(T0);
assert.equal(writes.length, 0, "no model call");
assert.equal(tstop.aiOff, true, "AI off in this chat");
assert.equal(+tstop.pausedAt, +T0, "auto replies paused in this chat");
assert.equal(db.drafts.find((d) => d.id === "q-old")!.status, "discarded");
assert.equal(db.drafts.find((d) => d.id === "q-old")!.reason, "They asked not to be messaged");
assert.equal(db.drafts.find((d) => d.id === "q-other")!.status, "queued", "other chats untouched");
const skipped = db.drafts.find((d) => d.threadId === tstop.id && d.id !== "q-old")!;
assert.equal(skipped.status, "skipped");
assert.equal(skipped.reason, "Asked not to be messaged: AI and auto replies are off in this chat");
await sendDueDrafts(at(5));
assert.equal(sends().length, 0, "nothing sent");
// A stop in words the pattern does not hold is read by the model: the same stop, and its call is on the row, so
// the spend meter counts it.
answer = decision({ action: "ignore", handoff: "opt_out", bubbles: [] });
const tstopModel = chat("Kindly leave me off whatever list this is");
await draftQuietThreads(T0);
const paid = db.drafts.find((d) => d.threadId === tstopModel.id)!;
assert.deepEqual([writes.length, tstopModel.aiOff, paid.status, paid.reason], [1, true, "skipped", "Asked not to be messaged: AI and auto replies are off in this chat"]);
assert.deepEqual([paid.model, paid.inputTokens, paid.outputTokens, paid.costCents > 0], ["claude-check", 130_000, 1_000, true], "the call it cost is counted");
writes = [];
answer = decision();
// A STOP and then one more message before it was read are one turn: the STOP is read, wherever it stands
// among what they wrote since our last message.
reset();
settings({ enabled: true, mode: "autopilot", replyDelayMinSec: 0, replyDelayMaxSec: 0 });
const tstop2 = chat("STOP", { lastInboundAt: at(-125) });
says(tstop2, "seriously", -120);
await aiTick(T0);
assert.deepEqual([writes.length, tstop2.aiOff, +tstop2.pausedAt, sends().length, db.drafts.map((d) => d.status)], [0, true, +T0, 0, ["skipped"]], "a STOP that is not their newest message still stops the AI");
// One they wrote before our last message was dealt with then: it is not read again.
reset();
settings({ enabled: true, mode: "autopilot", replyDelayMinSec: 0, replyDelayMaxSec: 0 });
const tstop3 = chat("STOP", { lastInboundAt: at(-900) });
db.messages.push({ id: id("m"), threadId: tstop3.id, externalId: id("mid.team"), direction: "out", text: "No problem, here if you need us", transcript: null, status: "sent", sentAt: at(-600), unsentAt: null, attachments: null });
says(tstop3, "Actually are you open on Sundays?", -120);
await aiTick(T0);
assert.deepEqual([writes.length, tstop3.aiOff], [1, false], "a STOP from before our last message is not this turn's");

// 11. The automated-assistant line: on the first AI reply, not the second, again after the team wrote.
reset();
settings({ enabled: true });
db.brand = null;
const tdisc = chat("Are you open on Sundays?");
await aiTick(T0);
const DISCLOSURE = "Hi, you are chatting with Sample Client's automated assistant. Ask for a real person anytime.";
const first = db.drafts.find((d) => d.threadId === tdisc.id)!;
assert.deepEqual(first.bubbles, [`${DISCLOSURE}\n${HOURS}`], "no brand row: the disclosure is on by default, in the same message as the answer: never two in a row");
assert.match(writes[0]!.stable, /^You answer Instagram direct messages for Sample Client\. You are an AI assistant for Sample Client\.$/m);
const said = (text: string, s: number) => says(tdisc, text, s);
const sent = (d: Row, s: number) => {
  Object.assign(d, { status: "sent", sentHow: "as_is", sentAt: at(s) });
  db.messages.push({ id: id("m"), threadId: tdisc.id, externalId: id("mid.out"), direction: "out", text: d.bubbles.join(" "), status: "sent", sentAt: at(s + 2), unsentAt: null, attachments: null });
};
sent(first, 0);
said("And Saturdays?", 100);
// A busy tick stored one of its own bubbles 90 s after the draft's sentAt: still the AI, not a person.
db.messages.push({ id: id("m"), threadId: tdisc.id, externalId: id("mid.late"), direction: "out", text: first.bubbles[0], status: "sent", sentAt: at(90), unsentAt: null, attachments: null });
const second = await draftThread(tdisc.id, "auto", at(200));
assert.deepEqual(second!.bubbles, [HOURS], "not on the second reply, even with a late own bubble");
sent(second!, 200);
db.messages.push({ id: id("m"), threadId: tdisc.id, externalId: id("mid.team"), direction: "out", text: "Hey, it's Dud", status: "sent", sentAt: at(400), unsentAt: null, attachments: null });
said("Thanks Dud, one more thing", 500);
const third = await draftThread(tdisc.id, "auto", at(600));
assert.equal(third!.bubbles[0], `${DISCLOSURE}\n${HOURS}`, "again after a person took over");
db.brand = { disclose: true, discloseText: "Automated assistant for Sample Client here." };
said("ok", 700);
db.drafts = db.drafts.filter((d) => d.threadId !== tdisc.id);
const own = await draftThread(tdisc.id, "auto", at(800));
assert.equal(own!.bubbles[0], `Automated assistant for Sample Client here.\n${HOURS}`, "the brand's own wording");

// 12. The brand's own Claude key reaches the writer; an agency name in a reply hands off.
reset();
settings({ enabled: true });
db.brand = { anthropicKeyEnc: encryptSecret("sk-ant-brand-key-abcdefghijklmnopqrst"), disclose: false };
chat("Are you open on Sundays?");
await aiTick(T0);
assert.equal(writes[0]!.apiKey, "sk-ant-brand-key-abcdefghijklmnopqrst", "the brand's key, decrypted for the writer");
answer = decision({ bubbles: ["Sure! Torerone set this up for us."], note: "", reason: "" });
const tag = chat("Who runs this page?");
await aiTick(T0);
const dag = db.drafts.find((d) => d.threadId === tag.id)!;
assert.equal(dag.status, "handoff");
assert.equal(dag.reason, "The reply named the agency or the software behind it");
assert.deepEqual(dag.bubbles, []);
assert.equal(tag.aiHandoffReason, "no_answer: The reply named the agency or the software behind it");
// This brand saved no owner text alert link: nothing is posted, the chat is not marked texted, and the operator is told once. The handoff stands.
assert.equal(alertCalls.length, 0);
assert.equal(tag.aiAlertAt ?? null, null);
assert.deepEqual(alerts.map((a) => [a.key, a.kind, a.clientId, a.detail]), [["dm_ai_alert:c1", "dm_ai_alert", "c1", "No owner text alert link is saved for this brand"]]);
// The owner's surname is caught the same way, by core's name guard: the worker keeps no list of its own.
answer = decision({ bubbles: ["Ask for Mr. Madison at the desk"], note: "", reason: "" });
const tsur = chat("Who do I ask for?");
await aiTick(T0);
assert.deepEqual([db.drafts.find((d) => d.threadId === tsur.id)!.status, db.drafts.find((d) => d.threadId === tsur.id)!.bubbles, tsur.aiHandoffReason], ["handoff", [], "no_answer: The reply named the agency or the software behind it"]);
assert.equal(sends().length, 0);
assert.doesNotMatch(fs.readFileSync(new URL("./aiReplies.ts", import.meta.url), "utf8"), /SURNAME_RE|noSurname|madison/i, "the worker has no name list of its own");
// A customer whose own name holds that word is greeted by it: the decision is used as core gives it.
answer = decision({ bubbles: ["Hi Jordan Madison! We are open 7 AM to 8 PM."], note: "", reason: "" });
const tmad = chat("Are you open on Sundays?");
db.contacts.at(-1)!.displayName = "Jordan Madison";
await aiTick(T0);
const dmad = db.drafts.find((d) => d.threadId === tmad.id)!;
assert.deepEqual([dmad.status, dmad.kind, tmad.aiHandoffAt], ["draft", "reply", null], "a customer named Madison is answered");
assert.match(dmad.bubbles[0], /^Hi Jordan Madison\b/);

// 13. A saved Claude key that cannot be read (C33): no reply is written, the agency's key is never used in its place, and the operator is told.
reset();
settings({ enabled: true, mode: "autopilot" });
db.brand = { anthropicKeyEnc: "not-a-key-blob", disclose: false, sources: [{ kind: "alert", url: ALERT_URL }] };
const tlost = chat("Are you open on Sundays?");
await aiTick(T0);
assert.equal(writes.length, 0, "the writer is never called: no fallback to the agency's key");
const dlost = db.drafts.find((d) => d.threadId === tlost.id)!;
assert.deepEqual([dlost.status, dlost.kind, dlost.bubbles, dlost.sendAt], ["handoff", "handoff", [], null]);
assert.match(dlost.reason, /^The brand's saved Claude key could not be read/);
assert.deepEqual(alerts.map((a) => [a.key, a.kind, a.agencyId, a.clientId, a.severity]), [["dm_ai_key:c1", "dm_ai_key", "A", "c1", "error"]], "one alert for the brand");
assert.doesNotMatch(JSON.stringify(alerts), /not-a-key-blob/, "never the key");
// The AI is stopped, so the chat goes to Needs you with the reason in plain words, and nothing is sent to the customer.
assert.deepEqual([+tlost.aiHandoffAt, tlost.aiHandoffReason], [+T0, "ai_stopped: The brand's saved Claude key could not be read. Save it again in AI Replies."]);
assert.equal(sends().length, 0);
// The AI stopped answering on its own: the owner gets one text for it, for the brand and not for this chat, so the chat is not marked texted.
assert.deepEqual(alertCalls.map((c) => codesOf(c.body)), [{ account: "sample.handle", leadType: "business", reason: "ai_stopped" }]);
assert.equal(tlost.aiAlertAt ?? null, null);
// They can still opt out while the key is broken.
const tlostStop = chat("STOP");
await aiTick(T0);
assert.equal(tlostStop.aiOff, true);
// And a handoff rule still hands the chat to the team.
const tlostRule = chat("How much is a class for a group of 6?");
await aiTick(T0);
assert.deepEqual([db.drafts.find((d) => d.threadId === tlostRule.id)!.status, tlostRule.aiHandoffReason, writes.length], ["handoff", "deal: Asked about price", 0]);
// The second place a handoff is stored (the model call failed, the code had decided): the owner is texted there too,
// and the key that is still broken sends no second "stopped" text that day.
assert.deepEqual(alertCalls.map((c) => c.body.reason), ["ai_stopped", "deal"]);
assert.equal(+tlostRule.aiAlertAt, +T0, "the text for the handoff is on the chat");
// A person who asks for a draft there reads why there is none: no Needs you and no text for a request.
const dlostAsk = (await draftThread(chat("Do you deliver?").id, "request", T0, "u1"))!;
assert.deepEqual([dlostAsk.status, dlostAsk.reason, db.threads.at(-1)!.aiHandoffAt, alertCalls.length], ["failed", "The brand's saved Claude key could not be read. Save it again in AI Replies.", null, 2]);

// 13b. A Claude call that fails, by its kind (core dmAiError), with the errors as the Anthropic SDK throws them.
// A key that is refused, at its spend limit (a limit set in the Console answers 400, not 429) or unpaid stops the
// AI: the key alert, one "stopped" text to the owner for the day, and the chat in Needs you. The brand that never
// saved a key still writes on the agency's (8).
const NO_SDK_WORDS = /req_fixture|authentication_error|invalid_request_error|rate_limit_error|overloaded_error|billing_error|x-api-key|\{\\?"type/;
for (const [e, text] of [
  [sdk(401, "authentication_error", "invalid x-api-key"), DM_AI_ERROR_TEXT.key],
  [sdk(400, "invalid_request_error", "You have reached your specified API usage limits. You will regain access on 2027-01-01 at 00:00 UTC."), DM_AI_ERROR_TEXT.limit],
  [sdk(429, "rate_limit_error", "You have reached your API usage limits: your organization has crossed its monthly API usage threshold", { error_code: "enforced_spend_limit_reached" }), DM_AI_ERROR_TEXT.limit],
  [sdk(402, "billing_error", "There's an issue with your billing"), DM_AI_ERROR_TEXT.billing],
  [sdk(400, "invalid_request_error", "Your credit balance is too low to access the API"), DM_AI_ERROR_TEXT.billing],
] as const) {
  reset();
  settings({ enabled: true, mode: "autopilot" });
  fails = e;
  const t = chat("Are you open on Sundays?");
  await aiTick(T0);
  const t2 = chat("And on Mondays?");
  await aiTick(T0);
  await aiTick(at(120));
  const rows = db.drafts.filter((d) => d.threadId === t.id);
  assert.deepEqual(rows.map((d) => [d.status, d.kind, d.reason, d.bubbles]), [["handoff", "handoff", text, []]], text);
  assert.deepEqual([+t.aiHandoffAt, t.aiHandoffReason, t.aiAlertAt ?? null], [+T0, `ai_stopped: ${text}`.slice(0, 120), null], "Needs you, in plain words");
  assert.deepEqual(alerts.map((a) => [a.key, a.detail]), [["dm_ai_key:c1", text], ["dm_ai_key:c1", text]], "the key alert, with the same plain words");
  assert.deepEqual([+t2.aiHandoffAt, alertCalls.map((c) => c.body.reason)], [+T0, ["ai_stopped"]], "the next chat goes to Needs you too, and the owner is texted once that day");
  assert.deepEqual([writes.length, sends().length], [2, 0], "one call a chat, never a second one, and nothing to the customer");
  assert.doesNotMatch(JSON.stringify([db.drafts, alerts, db.threads]), NO_SDK_WORDS, "never what the SDK answered");
}
// Too busy (a rate limit, an overload, a server error, a timeout, no connection): their message is not burned. It
// is tried again a minute later, 3 tries in all, and then a person takes over under the normal text for no_answer.
for (const e of [sdk(529, "overloaded_error", "Overloaded"), sdk(429, "rate_limit_error", "This request would exceed your rate limit"), sdk(500, "api_error", "Internal server error"), new Error("Request timed out."), new Error("Connection error.")]) {
  reset();
  settings({ enabled: true, mode: "autopilot" });
  fails = e;
  const t = chat("Are you open on Sundays?");
  await aiTick(T0);
  const rows = () => db.drafts.filter((d) => d.threadId === t.id);
  assert.deepEqual(rows().map((d) => [d.status, d.reason, d.bubbles]), [["failed", DM_AI_ERROR_TEXT.busy, []]]);
  assert.deepEqual([t.aiHandoffAt, alerts.length, alertCalls.length], [null, 0, 0], "no key alert, no text, not with a person yet");
  const readsThen: number = reads.length;
  await aiTick(at(5));
  await aiTick(at(55));
  assert.deepEqual([writes.length, reads.length, rows().length], [1, readsThen, 1], "inside the minute nothing is tried, read or written");
  await aiTick(at(60));
  assert.deepEqual([writes.length, rows().map((d) => d.status)], [2, ["failed", "failed"]], "the second try, a minute later");
  await aiTick(at(90));
  await aiTick(at(120));
  assert.equal(writes.length, 3, "the third try is the last");
  assert.deepEqual(rows().map((d) => [d.status, d.reason, d.bubbles]), [["failed", DM_AI_ERROR_TEXT.busy, []], ["failed", DM_AI_ERROR_TEXT.busy, []], ["handoff", DM_AI_ERROR_TEXT.busy, []]]);
  assert.deepEqual([+t.aiHandoffAt, t.aiHandoffReason, +t.aiAlertAt], [+at(120), `no_answer: ${DM_AI_ERROR_TEXT.busy}`, +at(120)]);
  assert.deepEqual(alertCalls.map((c) => codesOf(c.body)), [{ account: "sample.handle", leadType: "business", reason: "no_answer" }], "the normal text for that code");
  assert.equal(alerts.length, 0);
  await aiTick(at(180));
  await aiTick(at(600));
  assert.deepEqual([writes.length, sends().length], [3, 0], "never a fourth try, and no line to the customer: no holding line for a try, let alone two");
  assert.doesNotMatch(JSON.stringify([db.drafts, db.threads]), NO_SDK_WORDS, "never what the SDK answered");
}
// A try that works answers the message the first one could not.
reset();
settings({ enabled: true, mode: "autopilot" });
fails = sdk(529, "overloaded_error", "Overloaded");
const tagain = chat("Are you open on Sundays?");
await aiTick(T0);
fails = null;
await aiTick(at(60));
await aiTick(at(120));
assert.deepEqual(db.drafts.filter((d) => d.threadId === tagain.id).map((d) => d.status), ["failed", "sent"]);
assert.deepEqual([sends().map((c) => c.body!.message.text), tagain.aiHandoffAt], [[HOURS], null], "their message was not burned");
// Never later than 10 minutes after their message: a next try that would come past that is not waited for.
reset();
settings({ enabled: true, mode: "autopilot" });
fails = sdk(529, "overloaded_error", "Overloaded");
const tpast = chat("Are you open on Sundays?", { lastInboundAt: at(-570), windowEndsAt: at(86400) });
await aiTick(T0);
assert.deepEqual([db.drafts.map((d) => d.status), tpast.aiHandoffReason, alertCalls.map((c) => c.body.reason)], [["handoff"], `no_answer: ${DM_AI_ERROR_TEXT.busy}`, ["no_answer"]]);
// A try row that is still there when the 10 minutes are over (the worker was down) costs no call: a person takes over.
reset();
settings({ enabled: true, mode: "autopilot" });
const twaited = chat("Are you open on Sundays?");
db.drafts.push({ id: id("d"), dmAccountId: "ig", threadId: twaited.id, forExternalId: `${db.messages.at(-1)!.externalId}#try:${+at(-60)}`, status: "failed", origin: "auto", kind: "reply", bubbles: [], reason: DM_AI_ERROR_TEXT.busy, createdAt: at(-90), updatedAt: at(-60) });
await aiTick(at(500));
assert.deepEqual([writes.length, db.drafts.map((d) => d.status), twaited.aiHandoffReason], [0, ["failed", "handoff"], `no_answer: ${DM_AI_ERROR_TEXT.busy}`]);
// Any other failure is one no later try would change: a person takes over at once.
reset();
settings({ enabled: true, mode: "autopilot" });
fails = sdk(400, "invalid_request_error", "max_tokens: field required");
const tother = chat("Are you open on Sundays?");
await aiTick(T0);
await aiTick(at(120));
assert.deepEqual(db.drafts.map((d) => [d.status, d.kind, d.reason, d.bubbles]), [["handoff", "handoff", DM_AI_ERROR_TEXT.other, []]]);
assert.deepEqual([+tother.aiHandoffAt, tother.aiHandoffReason, alertCalls.map((c) => c.body.reason), alerts.length, writes.length, sends().length], [+T0, `no_answer: ${DM_AI_ERROR_TEXT.other}`, ["no_answer"], 0, 1, 0]);
assert.doesNotMatch(JSON.stringify([db.drafts, db.threads]), NO_SDK_WORDS);
// A draft a person asked for is never tried again and never handed off: the row says why, in the same plain words.
reset();
settings({ enabled: true, mode: "autopilot" });
fails = sdk(529, "overloaded_error", "Overloaded");
const task = chat("Are you open on Sundays?", { lastDirection: "out" });
const dask = (await draftThread(task.id, "request", T0, "u1"))!;
assert.deepEqual([dask.status, dask.reason, /#request:/.test(dask.forExternalId), task.aiHandoffAt, alertCalls.length], ["failed", DM_AI_ERROR_TEXT.busy, true, null, 0]);

// 13c. The backup Claude key (an AppSetting row, db withBackupKey) takes over when the first one is refused, at its
// limit or out of credit: the reply goes out, nobody is texted, the chat stays with the AI, and one alert says so.
const FIRST = "sk-ant-first-key-abcdefghijklmnopqrst";
const SECOND = "sk-ant-second-key-abcdefghijklmnopqrs";
const NO_CREDIT = sdk(400, "invalid_request_error", "Your credit balance is too low to access the API");
const LIMIT = sdk(400, "invalid_request_error", "You have reached your specified API usage limits. You will regain access on 2027-01-01 at 00:00 UTC.");
const BUSY = sdk(529, "overloaded_error", "Overloaded");
const twoKeys = (errors: Record<string, unknown>, firstEnc: string | null = encryptSecret(FIRST)) => {
  reset();
  settings({ enabled: true, mode: "autopilot" });
  db.brand = { ...LEGACY_BRAND, anthropicKeyEnc: firstEnc };
  db.app.push({ agencyId: "A", key: "dm_ai_backup_key:c1", value: { enc: encryptSecret(SECOND) } });
  keyFails = errors;
};
const askedKeys = () => writes.map((w) => w.apiKey);
for (const [e, text] of [[NO_CREDIT, DM_AI_ERROR_TEXT.billing], [LIMIT, DM_AI_ERROR_TEXT.limit], [sdk(401, "authentication_error", "invalid x-api-key"), DM_AI_ERROR_TEXT.key]] as const) {
  twoKeys({ [FIRST]: e });
  const t = chat("Are you open on Sundays?");
  await aiTick(T0);
  await aiTick(at(120));
  assert.deepEqual([askedKeys(), sends().map((c) => c.body!.message.text), db.drafts.map((d) => d.status)], [[FIRST, SECOND], [HOURS], ["sent"]], text);
  assert.deepEqual([t.aiHandoffAt, alertCalls.length], [null, 0], "not in Needs you, and no text to the owner");
  assert.deepEqual(alerts.map((a) => [a.key, a.kind, a.severity, a.detail]), [["dm_ai_backup:c1", "dm_ai_key", "warning", text]]);
  assert.match(alerts[0]!.message, /first Claude key .* stopped working\. Replies run on the backup key until it works again\./);
  assert.doesNotMatch(JSON.stringify([alerts, db.drafts, db.threads]), /sk-ant-|req_fixture/);
}
// The first key is tried first for every reply, the alert is raised once a day, and a topped up key takes over again by itself.
chat("And on Mondays?");
await aiTick(at(180));
assert.deepEqual([askedKeys(), alerts.length], [[FIRST, SECOND, FIRST, SECOND], 1]);
keyFails = {};
chat("And on Tuesdays?");
await aiTick(at(240));
assert.deepEqual([askedKeys().slice(4), alerts.length], [[FIRST], 1]);
// Another reason the same day is news: it is said too, and the alert reads the reason of now.
keyFails = { [FIRST]: NO_CREDIT };
chat("And on Wednesdays?");
await aiTick(at(300));
assert.deepEqual([askedKeys().slice(5), alerts.slice(1).map((a) => [a.key, a.detail])], [[FIRST, SECOND], [["dm_ai_backup:c1", DM_AI_ERROR_TEXT.billing]]]);
// Too busy is not the key: the other one is not asked, and the message is tried again as before.
twoKeys({ [FIRST]: BUSY });
chat("Are you open on Sundays?");
await aiTick(T0);
assert.deepEqual([askedKeys(), db.drafts.map((d) => [d.status, d.reason]), alerts.length], [[FIRST], [["failed", DM_AI_ERROR_TEXT.busy]], 0]);
// Both keys out: as with one key, with the reason of the backup. One alert that nothing is written, one text to the owner.
twoKeys({ [FIRST]: NO_CREDIT, [SECOND]: LIMIT });
const tbothOut = chat("Are you open on Sundays?");
await aiTick(T0);
chat("And on Mondays?");
await aiTick(T0);
assert.deepEqual([askedKeys(), db.drafts.map((d) => [d.status, d.reason])], [[FIRST, SECOND, FIRST, SECOND], [["handoff", DM_AI_ERROR_TEXT.limit], ["handoff", DM_AI_ERROR_TEXT.limit]]]);
assert.deepEqual([+tbothOut.aiHandoffAt, alertCalls.map((c) => c.body.reason), alerts.map((a) => [a.key, a.severity])], [+T0, ["ai_stopped"], [["dm_ai_key:c1", "error"], ["dm_ai_key:c1", "error"]]]);
// A backup that fails for no reason we know does not hide it: the same alert and the one text, with the first key's reason.
twoKeys({ [FIRST]: NO_CREDIT, [SECOND]: sdk(404, "not_found_error", "model: claude-fixture") });
chat("Are you open on Sundays?");
await aiTick(T0);
assert.deepEqual([db.drafts.map((d) => [d.status, d.reason]), alertCalls.map((c) => c.body.reason), alerts.map((a) => [a.key, a.detail])], [[["handoff", DM_AI_ERROR_TEXT.billing]], ["ai_stopped"], [["dm_ai_key:c1", DM_AI_ERROR_TEXT.billing]]]);
// A backup that is only busy is tried again a minute later, not read as stopped.
twoKeys({ [FIRST]: NO_CREDIT, [SECOND]: BUSY });
const tbackupBusy = chat("Are you open on Sundays?");
await aiTick(T0);
assert.deepEqual([db.drafts.map((d) => [d.status, d.reason]), tbackupBusy.aiHandoffAt, alerts.length, alertCalls.length], [[["failed", DM_AI_ERROR_TEXT.busy]], null, 0, 0]);
keyFails = { [FIRST]: NO_CREDIT };
await aiTick(at(60));
await aiTick(at(120));
assert.deepEqual(sends().map((c) => c.body!.message.text), [HOURS]);
// An alert that cannot be saved never loses the reply, and the next reply raises it.
twoKeys({ [FIRST]: NO_CREDIT });
alertsDown = true;
const tnoAlert = chat("Are you open on Sundays?");
await aiTick(T0);
await aiTick(at(120));
alertsDown = false;
assert.deepEqual([sends().map((c) => c.body!.message.text), tnoAlert.aiHandoffAt, alerts.length], [[HOURS], null, 0]);
chat("And on Mondays?");
await aiTick(at(180));
assert.deepEqual(alerts.map((a) => a.key), ["dm_ai_backup:c1"]);
// A saved first key that cannot be read is still never replaced in silence, not even by the backup.
twoKeys({}, "not-a-key-blob");
const tfirstLost = chat("Are you open on Sundays?");
await aiTick(T0);
assert.deepEqual([writes.length, alerts.map((a) => a.key), /^ai_stopped: /.test(tfirstLost.aiHandoffReason)], [0, ["dm_ai_key:c1"], true]);
// No first key: the agency's key writes as before, and the backup counts after it.
twoKeys({ "": NO_CREDIT }, null);
chat("Are you open on Sundays?");
await aiTick(T0);
assert.deepEqual([askedKeys(), alerts.map((a) => a.key)], [[undefined, SECOND], ["dm_ai_backup:c1"]]);

// ---------------------------------------------------------------------------
// AI Responder, native Instagram.
// ---------------------------------------------------------------------------
const KEYED_BRAND = { disclose: false, sourceHeader: "X-Bot-Key", sourceKeyEnc: encryptSecret("SRC-KEY"), sources: [{ kind: "alert", url: ALERT_URL }, { kind: "alert", url: "https://inside.example/second" }] };

// 14. The text to the owner (DESIGN 8.2): the brand's alert link and bot key, the codes, who asked and what they asked.
reset();
settings({ enabled: true, mode: "autopilot" });
db.brand = KEYED_BRAND;
answer = decision({ label: "investor", action: "handoff", handoff: "investor", bubbles: [], note: "Wants to put a car in the fleet", reason: "Asked about investing" });
const ta = chat("I want to put my car in your fleet, who do I talk to?");
await draftQuietThreads(T0);
assert.equal(alertCalls.length, 1, "one text, to the brand's one alert link (the first saved)");
assert.equal(alertCalls[0]!.url, ALERT_URL);
assert.deepEqual(
  alertCalls[0]!.body,
  { account: "sample.handle", leadType: "investor", reason: "investor", customer: "@alex.sample", question: "I want to put my car in your fleet, who do I talk to?" },
  "account, leadType and reason, who asked and what they asked",
);
assert.equal(alertCalls[0]!.headers.get("x-bot-key"), "SRC-KEY", "the brand's own bot key, in the brand's header");
assert.deepEqual([alertCalls[0]!.redirect, alertCalls[0]!.timed], ["manual", true], "no redirect is followed, and the call has its time limit");
assert.equal(alertCalls[0]!.limit, 12_000, "12 seconds: the link itself waits up to 10 for the texting provider");
assert.doesNotMatch(JSON.stringify(alertCalls[0]!.body), /IGSID|Wants to put/, "no Instagram id, and not the note the AI wrote for the team");
assert.equal(+ta.aiAlertAt, +T0, "stored when the link said yes");
assert.ok(notified.some((e) => e.threadId === ta.id && e.kind === "thread"), "the open Inboxes are told");
// Speed to lead: he hears of an investor with the AI's first reply, once, and the AI stays in the chat.
reset();
settings({ enabled: true, mode: "autopilot" });
db.brand = KEYED_BRAND;
answer = decision({ label: "investor", bubbles: ["you can book a 1 on 1 with me"] });
const tlead = chat("Invest");
await draftQuietThreads(T0);
assert.deepEqual([alertCalls.map((c) => [c.body.leadType, c.body.reason, c.body.question]), tlead.aiHandoffAt, +tlead.aiAlertAt, db.drafts.at(-1)!.status], [[["investor", "investor", "Invest"]], null, +T0, "queued"]);
db.drafts.length = 0;
says(tlead, "ok whats next", -40);
await draftQuietThreads(T0);
assert.deepEqual([writes.length, alertCalls.length], [2, 1], "the next reply in that chat texts nobody");
// Nor does it when another label came in between, and an old keyword bot's line right after theirs is no answer: the AI
// still writes, and does not read that line as the owner's.
tlead.aiLabel = "business";
db.drafts.length = 0;
says(tlead, "Invest", -36);
db.messages.push({ id: id("m"), threadId: tlead.id, externalId: id("mid.out"), direction: "out", text: "Hey, wussup! What are you looking to do?", transcript: null, status: "sent", sentAt: at(-33), unsentAt: null, attachments: null });
await draftQuietThreads(T0);
assert.deepEqual([writes.length, alertCalls.length, tlead.aiLabel, tlead.lastDirection], [3, 1, "investor", "in"]);
assert.doesNotMatch(writes.at(-1)!.user, /wussup/);
// Who asked and what: a chat with no username yet asks Instagram for it and keeps it, everything they wrote since our
// last line is the question, a photo has none, and a name stands in when Instagram does not say.
for (const [handle, says2, name, want] of [
  [null, { username: "Real.Handle", name: "Alex" }, "Alex", "@real.handle"],
  [null, null, "Alex", "Alex"],
  [null, null, null, undefined],
  ["alex.sample", { username: "never.asked" }, "Alex", "@alex.sample"],
] as Array<[string | null, Row | null, string | null, string | undefined]>) {
  reset();
  settings({ enabled: true, mode: "autopilot" });
  db.brand = KEYED_BRAND;
  profile = says2;
  answer = decision({ label: "booking", action: "handoff", handoff: "deal", bubbles: [], reason: "Wants a better price" });
  const tw = chat("What about the weekend");
  Object.assign(db.contacts.at(-1)!, { handle, displayName: name });
  db.messages.push({ id: id("m"), threadId: tw.id, externalId: id("mid.out"), direction: "out", text: "It's 975 for 3 days", transcript: null, status: "sent", sentAt: at(-100), unsentAt: null, attachments: null });
  says(tw, "yo", -60);
  says(tw, "can you do 700?", -50);
  await draftQuietThreads(T0);
  assert.deepEqual([alertCalls[0]!.body.customer, alertCalls[0]!.body.question], [want, "yo / can you do 700?"], String(want));
  assert.equal(db.contacts.at(-1)!.handle, says2 && !handle ? "real.handle" : handle, "the username is kept on the chat");
}
profile = null;
// A photo with no words: the text goes out with no question.
reset();
settings({ enabled: true, mode: "autopilot" });
db.brand = KEYED_BRAND;
answer = decision({ label: "booking", action: "handoff", handoff: "photo", bubbles: [], reason: "Sent a photo" });
chat(null);
db.messages.at(-1)!.attachments = [{ type: "image" }];
await draftQuietThreads(T0);
assert.deepEqual(alertCalls.map((c) => [c.body.reason, "question" in c.body]), [["photo", false]]);

// Q19: "wants_person" tells the owner the customer got the business number, so that code goes out only when a line
// that leaves in this turn holds the number. Core puts the number in when the model left it out and the knowledge
// holds one, and calls the handoff "other" when there is none to give. A draft that waits for a person has not
// reached the customer, so its text says "other" too.
const NUMBER = [{ kind: "study", title: "Answers", text: "Our business number is (561) 555-0100. Text it to reach the team." }];
for (const [mode, known, wrote, sent, reason, stored] of [
  ["autopilot", NUMBER, ["Text the team at (561) 555-0100", HOLDING], ["Text the team at (561) 555-0100", HOLDING], "wants_person", "wants_person"],
  ["autopilot", NUMBER, [HOLDING], ["(561) 555-0100", HOLDING], "wants_person", "wants_person"],
  ["autopilot", [], [HOLDING], [HOLDING], "other", "other"],
  ["drafts", NUMBER, ["Text the team at (561) 555-0100", HOLDING], ["Text the team at (561) 555-0100", HOLDING], "other", "wants_person"],
] as const) {
  reset();
  setAiKnowledge(async () => [...known]);
  settings({ enabled: true, mode, handoffTopics: [] });
  db.brand = KEYED_BRAND;
  answer = decision({ label: "booking", action: "handoff", handoff: "wants_person", bubbles: [...wrote], reason: "Asked for the number" });
  const t = chat("What is the best way to reach the team?");
  await draftQuietThreads(T0);
  assert.deepEqual(
    [alertCalls.map((c) => c.body.reason), t.aiHandoffReason, db.drafts[0]!.status, db.drafts[0]!.bubbles],
    [[reason], `${stored}: Asked for the number`, mode === "autopilot" ? "queued" : "draft", [sent.join("\n")]],
    `${mode}, ${known.length ? "a number known" : "no number known"}, ${wrote.length} written: ${reason}`,
  );
}
setAiKnowledge(async () => []);
// A handoff with no line to the customer at all (the model failed, a rule had asked for a person) is never
// "they got the number" either.
reset();
settings({ enabled: true, mode: "autopilot" });
db.brand = KEYED_BRAND;
fails = sdk(400, "invalid_request_error", "max_tokens: field required");
chat("Can I talk to a real person?");
await draftQuietThreads(T0);
assert.deepEqual([db.drafts[0]!.status, db.drafts[0]!.bubbles, alertCalls.map((c) => c.body.reason)], ["handoff", [], ["other"]]);
// The link refuses, redirects or does not answer: the handoff and its holding line stand, the chat is not shown
// as texted (an older text does not count), and the operator is told. Never the key, never what the link answered.
for (const down of [503, 302, "down"] as const) {
  reset();
  settings({ enabled: true, mode: "autopilot" });
  db.brand = KEYED_BRAND;
  alertAnswer = down;
  answer = decision({ label: "booking", action: "handoff", handoff: "deal", bubbles: [] });
  const t = chat("Can you do a better deal?", { aiAlertAt: at(-86400) });
  await draftQuietThreads(T0);
  assert.deepEqual([db.drafts[0]!.status, db.drafts[0]!.kind, +t.aiHandoffAt, t.aiAlertAt], ["queued", "handoff", +T0, null], `a text that failed (${down}) never fails the handoff`);
  assert.equal(alertCalls.length, 1, "one try");
  assert.deepEqual(alerts.map((a) => [a.key, a.kind, a.severity, a.clientId]), [["dm_ai_alert:c1", "dm_ai_alert", "error", "c1"]]);
  assert.equal(alerts[0]!.detail, down === "down" ? "The owner text alert link did not answer in 12 seconds" : `The owner text alert link answered ${down}`);
  assert.doesNotMatch(JSON.stringify(alerts), /SRC-KEY|secretEcho|Alex|deal\?/, "never the key, the answer or the customer");
  await sendDueDrafts(at(60));
  assert.deepEqual(sends().map((c) => c.body!.message.text), [HOLDING], "and the holding line still goes out");
}
// Only 201 with accepted true is a text that went out. A 200 is the link's dry run, and a 201 that does not say
// accepted (or says it as a word, or says nothing that can be read) took no text: the chat is not shown as texted.
for (const [status, body, detail] of [
  [200, { ok: true, dryRun: true }, "The owner text alert link answered 200 and sent no text"],
  [201, { ok: true }, "The owner text alert link answered 201 and sent no text"],
  [201, { accepted: "true" }, "The owner text alert link answered 201 and sent no text"],
  [202, { accepted: true }, "The owner text alert link answered 202"],
] as const) {
  reset();
  settings({ enabled: true, mode: "autopilot" });
  db.brand = KEYED_BRAND;
  alertAnswer = status;
  alertBody = body;
  answer = decision({ label: "booking", action: "handoff", handoff: "deal", bubbles: [] });
  const t = chat("Can you do a better deal?");
  await draftQuietThreads(T0);
  assert.deepEqual([alertCalls.length, t.aiAlertAt ?? null, !!t.aiHandoffAt, alerts.map((a) => a.detail)], [1, null, true, [detail]], `${status} ${JSON.stringify(body)} is not a sent text`);
}
// A link a person typed is untrusted: one that points inside the network is never called (checked after DNS).
reset();
settings({ enabled: true, mode: "autopilot" });
db.brand = { disclose: false, sources: [{ kind: "alert", url: "https://inside.example/hook" }] };
answer = decision({ label: "booking", action: "handoff", handoff: "deal", bubbles: [] });
const tpriv = chat("Can you do a better deal?");
await draftQuietThreads(T0);
assert.equal(alertCalls.length, 0, "a private address is never called");
assert.deepEqual([alerts[0]!.kind, alerts[0]!.detail, tpriv.aiAlertAt, !!tpriv.aiHandoffAt], ["dm_ai_alert", "The owner text alert link is not a public web address", null, true]);
for (const bad of ["https://127.0.0.1/x", "https://[::1]/x", "https://169.254.169.254/latest/meta-data", "https://192.168.1.10:8443/x", "https://[::ffff:10.0.0.1]/x", "ftp://dudrents.biz/x", "file:///etc/passwd"]) {
  await assert.rejects(assertPublicUrl(bad), /private address|Only http and https/, bad);
}
await assertPublicUrl("https://dudrents.biz/api/bot/alerts/handoff");
// A saved live source is a typed link too: one whose name points inside the network is never called, and reads
// as a source that could not be read.
reset();
settings({ enabled: true });
db.brand = { sources: [{ kind: "fleet", url: "https://inside.example/api/fleet" }], sourceKeyEnc: encryptSecret("bot-key-1234"), disclose: false };
chat("Are you open on Sundays?");
await draftQuietThreads(T0);
assert.deepEqual([alertCalls.length, writes.length], [0, 1], "nothing is fetched inside the network");
assert.match(writes[0]!.volatile, /^These live sources could not be read just now: Fleet and availability\./m);
// One list of private ranges, core's isPublicIp (publicIp.check.ts): this side keeps none of its own to drift.
assert.doesNotMatch(fs.readFileSync(new URL("./publicHost.ts", import.meta.url), "utf8"), /BlockList/);

// 15. Follow-ups: a reply that asked something is followed 10 minutes later and once more 10 minutes after that.
// Then the chat went quiet and the AI waits for them.
const ASKS = "Which dates are you thinking?";
/** A chat where the AI asked something, the question is sent, and follow-up 1 waits. */
const asked = async (patch: Row = {}) => {
  reset();
  settings({ enabled: true, mode: "autopilot" });
  answer = decision({ label: "booking", bubbles: [ASKS], asked: true });
  const t = chat("Do you have the Urus?", { lastInboundAt: at(-60), windowEndsAt: at(24 * 3600 - 60), ...patch });
  await draftQuietThreads(T0);
  await sendDueDrafts(T0);
  answer = decision({ label: "booking", bubbles: ["Still want the Urus?"], stage: "won", facts: { car: "Huracan", dates: "", area: "", age: "", insurance: "" } });
  return { t, mid: db.messages.find((m) => m.threadId === t.id && m.direction === "in")!.externalId as string, ask: db.drafts[0]!, f1: db.drafts[1] as Row | undefined };
};
const chain = await asked();
assert.deepEqual([chain.ask.status, chain.ask.kind, chain.ask.asked, sends().length], ["sent", "reply", true, 1]);
assert.deepEqual([chain.f1!.kind, chain.f1!.status, chain.f1!.bubbles, chain.f1!.forExternalId, chain.f1!.origin], ["follow1", "queued", [], `${chain.mid}#follow1`, "auto"], "armed with no words yet");
assert.equal(+chain.f1!.sendAt, +chain.ask.sentAt + 10 * 60_000, "10 minutes after the question went out");
await sendDueDrafts(at(200));
assert.equal(sends().length, 1, "not before its time");
leaving = [];
await sendDueDrafts(at(601));
assert.deepEqual(sends().map((c) => c.body!.message.text), [ASKS, "Still want the Urus?"], "written when it is due, then sent");
assert.match(writes.at(-1)!.volatile, /^About this turn: follow-up 1 of 2\. .*Never ask your last question again/m);
assert.match(writes.at(-1)!.user, /\nTHEM: Do you have the Urus\?\nYOU: Which dates are you thinking\?\n/);
assert.deepEqual([chain.f1!.status, chain.f1!.sentHow, chain.f1!.bubbles, chain.f1!.model, chain.f1!.costCents], ["sent", "auto", ["Still want the Urus?"], "claude-check", 12], "its words and its cost are on its row");
// C18: when it left, its row already held the words and the stamp the echo hook reads.
assert.deepEqual(leaving, [{ kind: "follow1", bubbles: ["Still want the Urus?"], stamped: true }]);
// A nudge learns nothing: the label, the facts and the stage are as the reply left them.
assert.deepEqual([chain.t.aiLabel, chain.t.aiFacts, db.contacts.find((c) => c.id === chain.t.contactId)!.stage], ["booking", null, "engaged"]);
const f2 = db.drafts[2]!;
assert.deepEqual([f2.kind, f2.status, f2.forExternalId, +f2.sendAt], ["follow2", "queued", `${chain.mid}#follow2`, +chain.f1!.sentAt + 10 * 60_000], "10 minutes after follow-up 1");
assert.equal(chain.t.aiLabel, "booking", "not quiet while one is still to come");
await sendDueDrafts(at(601 + 601));
assert.match(writes.at(-1)!.volatile, /^About this turn: follow-up 2 of 2, the last one\./m);
assert.deepEqual([sends().length, f2.status, db.drafts.length], [3, "sent", 3], "two follow-ups, and no third row");
assert.equal(chain.t.aiLabel, "quiet", "then the chat is labeled Went quiet");
await sendDueDrafts(at(23 * 3600));
assert.equal(sends().length, 3, "and nothing more is sent");
assert.equal(alertCalls.length, 0, "going quiet is not a handoff: no text");
// They come back and the AI asks something new: the count starts over, so this silence gets its own two and then stops too.
says(chain.t, "Yes", 1300);
answer = decision({ label: "booking", bubbles: ["How many days?"], asked: true });
await draftQuietThreads(at(1340));
await sendDueDrafts(at(1350));
assert.deepEqual([sends().length, sends().at(-1)!.body!.message.text, db.drafts.at(-1)!.kind, db.drafts.at(-1)!.status, chain.t.aiLabel], [4, "How many days?", "follow1", "queued", "booking"], "answered, with follow-ups of its own");
answer = decision({ label: "booking", bubbles: ["Got the C8 open too"] });
await sendDueDrafts(at(1960));
answer = decision({ label: "booking", bubbles: ["Just lmk"] });
await sendDueDrafts(at(2570));
await sendDueDrafts(at(9000));
assert.deepEqual([sends().slice(4).map((c) => c.body!.message.text), chain.t.aiLabel], [["Got the C8 open too", "Just lmk"], "quiet"], "two more for the new silence, never a third");
// A third one that waits for the same silence is dropped, not sent.
db.drafts.push({ id: "old3", dmAccountId: "ig", threadId: chain.t.id, forExternalId: `${db.messages.filter((m) => m.threadId === chain.t.id && m.direction === "in").at(-1)!.externalId}#follow3`, status: "queued", kind: "follow3", bubbles: [], sendAt: at(9100), createdAt: at(9000), updatedAt: at(9000) });
await sendDueDrafts(at(9101));
assert.deepEqual([sends().length, db.drafts.at(-1)!.status, db.drafts.at(-1)!.reason], [6, "discarded", "Two follow-ups went out since they last wrote"]);
// The chat's row says they wrote last, and the newest line is a person's (a mirrored chat's row starts with a
// guess): the AI says nothing, and the row is put right.
reset();
settings({ enabled: true, mode: "autopilot" });
const handled = chat("Do you have the Urus?", { lastInboundAt: at(-600) });
db.messages.push({ id: id("m"), threadId: handled.id, externalId: id("mid.person"), direction: "out", text: "Call me at the shop", transcript: null, status: "sent", sentAt: at(-300), unsentAt: null, attachments: null });
await draftQuietThreads(T0);
assert.deepEqual([writes.length, db.drafts.length, handled.lastDirection], [0, 0, "out"], "a person already answered");
// A reply that asked nothing arms nothing.
reset();
settings({ enabled: true, mode: "autopilot" });
chat("Are you open on Sundays?");
await draftQuietThreads(T0);
await sendDueDrafts(at(60));
assert.deepEqual([sends().length, db.drafts.length], [1, 1], "no question, no follow-up");
// A follow-up waits for the model, so a reply due in the same beat goes out first, even when its time is later.
const both = await asked();
answer = decision();
chat("Are you open on Sundays?", { lastInboundAt: at(598), windowEndsAt: at(24 * 3600) });
await draftQuietThreads(at(600));
assert.ok(db.drafts[2]!.sendAt > both.f1!.sendAt, "the reply is due after the follow-up");
answer = decision({ label: "booking", bubbles: ["Still want the Urus?"] });
await sendDueDrafts(at(606));
assert.deepEqual(sends().map((c) => c.body!.message.text), [ASKS, HOURS, "Still want the Urus?"]);
// One row per step, also after a retry: a step that has its row is never armed a second time, and the send stands.
reset();
settings({ enabled: true, mode: "autopilot" });
answer = decision({ label: "booking", bubbles: [ASKS], asked: true });
const tdup = chat("Do you have the Urus?", { lastInboundAt: at(-60), windowEndsAt: at(24 * 3600 - 60) });
await draftQuietThreads(T0);
db.drafts.push({ id: "armed", dmAccountId: "ig", threadId: tdup.id, forExternalId: `${db.messages[0]!.externalId}#follow1`, status: "discarded", kind: "follow1", bubbles: [], sendAt: null, createdAt: T0, updatedAt: T0 });
await sendDueDrafts(T0);
assert.deepEqual([db.drafts[0]!.status, db.drafts.filter((d) => d.kind === "follow1").length], ["sent", 1], "never two rows for one step");
// A row is sent by one tick only: two at once, one send.
const once = await asked();
await Promise.all([sendDueDrafts(at(601)), sendDueDrafts(at(601))]);
assert.deepEqual([sends().length, once.f1!.status], [2, "sent"], "the question and one follow-up, not two");
// No time left before the window closes for the next one: the chain ends there, and a label a person set is kept.
const short = await asked({ windowEndsAt: at(12 * 60) });
assert.deepEqual([short.ask.status, short.f1, short.t.aiLabel], ["sent", undefined, "quiet"], "no room for a follow-up: the chat went quiet");
const lockedChat = await asked({ windowEndsAt: at(12 * 60), aiLabel: "investor", aiLabelLocked: true });
assert.deepEqual([lockedChat.ask.status, lockedChat.f1, lockedChat.t.aiLabel], ["sent", undefined, "investor"], "a label a person set is not replaced by Went quiet");

// 15b. Off, as it ships: a question nobody answers is never followed by a second text, and one that was
// already waiting when this went live is dropped, not sent. The chat keeps its label.
DM_AI_FOLLOW_MS.length = 0;
{
  const one = await asked();
  assert.deepEqual([one.ask.status, one.ask.asked, sends().length, db.drafts.length], ["sent", true, 1, 1], "one reply, and nothing armed after it");
  db.drafts.push({ id: "left", dmAccountId: "ig", threadId: one.t.id, forExternalId: `${one.mid}#follow1`, status: "queued", origin: "auto", kind: "follow1", bubbles: [], sendAt: at(600), createdAt: at(1) });
  for (const s of [601, 1202, 9000, 20 * 3600]) await sendDueDrafts(at(s));
  assert.deepEqual([sends().length, db.drafts.length, db.drafts[1]!.status, db.drafts[1]!.reason], [1, 2, "discarded", "Follow-ups are off: the AI never texts twice in a row"]);
  assert.equal(one.t.aiLabel, "booking", "the lead keeps its label");
  // They write back: answered as before, once.
  says(one.t, "Next friday", 21 * 3600);
  answer = decision({ label: "booking", bubbles: ["How many days?"], asked: true });
  await draftQuietThreads(at(21 * 3600 + 10));
  await sendDueDrafts(at(21 * 3600 + 20));
  await sendDueDrafts(at(22 * 3600 + 1800));
  assert.deepEqual([sends().map((c) => c.body!.message.text), db.drafts.length], [[ASKS, "How many days?"], 3], "one reply for each time they write");
}
DM_AI_FOLLOW_MS.push(10 * 60_000, 10 * 60_000);

// 16. What cancels the follow-ups that are left. Each time: nothing is sent, the row is dropped with its reason
// (never kept as a draft, C21), and no later step is armed.
const phone = (mid: string, s: number, text: string) => ({ id: mid, created_time: at(s).toISOString(), from: { id: ME }, message: text });
const cancels: Array<[string, (t: Row) => void, string]> = [
  ["the chat was handed to a person", (t) => void (t.aiHandoffAt = at(100)), "Handed to the team"],
  ["the 12 hour pause after a person's reply", (t) => void (t.aiPausedUntil = at(4000)), "The team replied"],
  ["auto replies paused in the chat", (t) => void (t.pausedAt = at(100)), "Auto replies are paused in this chat"],
  ["AI off in the chat (an opt-out sets it)", (t) => void (t.aiOff = true), "AI replies are off in this chat"],
  ["AI off for the account", () => settings({ enabled: false, mode: "autopilot" }), "AI replies were turned off"],
  ["the kill switch", () => void (db.kill = { value: { at: T0.toISOString(), by: "u1" } }), "AI sending is stopped for every account"],
  ["a no-reply label", (t) => void (t.aiLabel = "spam"), "Labeled as a chat the AI does not answer"],
  ["they wrote back", (t) => says(t, "Friday to Sunday", 100), "They wrote back"],
  ["a person replied from the Inbox", (t) => void db.messages.push({ id: id("m"), threadId: t.id, externalId: id("mid.team"), direction: "out", text: "Call me at the shop", transcript: null, status: "sent", sentAt: at(100), unsentAt: null, attachments: null }), "A person replied"],
  ["the owner replied on his phone, seen only on Instagram", () => void (convo = [phone("mid.phone1", 100, "Call me at the shop")]), "A person replied"],
  ["Instagram could not be read", () => void (convoDown = true), "Could not read the chat on Instagram before sending"],
];
for (const [name, change, why] of cancels) {
  const { t, f1 } = await asked();
  change(t);
  await sendDueDrafts(at(601));
  assert.deepEqual([sends().length, f1!.status, f1!.reason], [1, "discarded", why], name);
  assert.equal(db.drafts.filter((d) => d.kind === "follow2").length, 0, `${name}: the chain is over`);
  assert.equal(t.aiLabel === "quiet", false, `${name}: not labeled quiet, the chat did not go quiet`);
}
// An opt-out that the turn reads first drops the row with the rest of the queue.
const stopped = await asked();
says(stopped.t, "STOP", 100);
await draftQuietThreads(at(200));
assert.deepEqual([stopped.f1!.status, stopped.f1!.reason, stopped.t.aiOff], ["discarded", "They asked not to be messaged", true]);
await sendDueDrafts(at(601));
assert.equal(sends().length, 1);
// The model writes no nudge: dropped, and their silence stands (Went quiet). The model fails: a failed row, no label.
const declined = await asked();
answer = decision({ label: "booking", action: "ignore", bubbles: [] });
await sendDueDrafts(at(601));
assert.deepEqual([sends().length, declined.f1!.status, declined.f1!.reason, declined.t.aiLabel, db.drafts.length], [1, "discarded", "The AI wrote no follow-up", "quiet", 2]);
// An investor who goes quiet stays an investor: the investor steps go by that label when they come back.
const gone = await asked();
gone.t.aiLabel = "investor";
answer = decision({ label: "investor", action: "ignore", bubbles: [] });
await sendDueDrafts(at(601));
assert.deepEqual([gone.f1!.status, gone.t.aiLabel], ["discarded", "investor"]);
const broke = await asked();
answer = new Error("overloaded");
await sendDueDrafts(at(601));
assert.deepEqual([sends().length, broke.f1!.status, broke.t.aiLabel, db.drafts.length], [1, "failed", "booking", 2]);
// A nudge is not tried again, and its row says why in plain words, never what the SDK answered.
assert.equal(broke.f1!.reason, `The follow-up could not be written: ${DM_AI_ERROR_TEXT.busy}`);
// A follow-up that names the owner is never sent either.
const named = await asked();
answer = decision({ label: "booking", bubbles: ["Madison can hold it for you, still interested?"] });
await sendDueDrafts(at(601));
assert.deepEqual([sends().length, named.f1!.status], [1, "discarded"]);
// The model takes its time, and nothing is read while it writes. What came in meanwhile (their answer, a STOP,
// the owner's own reply, a switch someone flipped) is on the rows by then, so they are read once more before
// the follow-up leaves: it is dropped with its reason, and its cost stays on its row.
const teamLine = (t: Row) => void db.messages.push({ id: id("m"), threadId: t.id, externalId: id("mid.team"), direction: "out", text: "Call me at the shop", transcript: null, status: "sent", sentAt: at(302), unsentAt: null, attachments: null });
const meanwhile: Array<[string, (t: Row) => void, string]> = [
  ["they answered", (t) => says(t, "Friday to Sunday", 302), "They wrote back"],
  ["they wrote STOP", (t) => says(t, "STOP", 302), "They wrote back"],
  ["the owner replied on his phone (the echo stored his line and the pause)", (t) => (teamLine(t), void (t.aiPausedUntil = at(4000))), "The team replied"],
  ["a person replied, with no pause set", teamLine, "A person replied"],
  ["the kill switch", () => void (db.kill = { value: { at: T0.toISOString(), by: "u1" } }), "AI sending is stopped for every account"],
  ["AI off for the account", () => settings({ enabled: false, mode: "autopilot" }), "AI replies were turned off"],
];
for (const [name, change, why] of meanwhile) {
  const { t, f1 } = await asked();
  onWrite = () => change(t);
  await sendDueDrafts(at(601));
  assert.deepEqual([sends().length, f1!.status, f1!.reason, f1!.model, f1!.sendAt], [1, "discarded", why, "claude-check", null], `while the follow-up was written: ${name}`);
  assert.equal(db.drafts.filter((d) => d.kind === "follow2").length, 0, `while the follow-up was written: ${name}: the chain is over`);
}
// The STOP that came in then is read by the next beat, as any message of theirs.
const stopLate = await asked();
onWrite = () => says(stopLate.t, "STOP", 302);
await sendDueDrafts(at(601));
await draftQuietThreads(at(400));
assert.deepEqual([sends().length, stopLate.t.aiOff], [1, true], "a STOP during the write: nothing sent, and the next beat turns the AI off there");

// 17. The look at Instagram before a send (C20), for a reply.
// The owner answered on his phone and no echo came: his message is stored, and nothing is sent over it.
reset();
settings({ enabled: true, mode: "autopilot" });
const tph = chat("What time do you open?");
await draftQuietThreads(T0);
convo = [phone("mid.phone2", 5, "We open at 9, come by")];
await sendDueDrafts(at(60));
assert.equal(sends().length, 0, "never a message into a chat a person took over");
assert.deepEqual([db.drafts[0]!.status, db.drafts[0]!.reason], ["skipped", "Someone already replied"]);
assert.ok(db.messages.some((m) => m.threadId === tph.id && m.externalId === "mid.phone2" && m.direction === "out" && m.text === "We open at 9, come by"), "his reply is in the chat");
// Their newer message that the webhook has not brought yet makes the answer stale, and the next beat answers it.
reset();
settings({ enabled: true, mode: "autopilot" });
const tlate = chat("What time do you open?");
await draftQuietThreads(T0);
convo = [{ id: "mid.late1", created_time: at(20).toISOString(), from: { id: db.contacts[0]!.externalId }, message: "and is parking free?" }];
await sendDueDrafts(at(60));
assert.deepEqual([sends().length, db.drafts[0]!.status, db.drafts[0]!.reason], [0, "discarded", "They wrote again before it went out"]);
await draftQuietThreads(at(60));
assert.deepEqual([db.drafts[1]!.forExternalId, db.drafts[1]!.status, +tlate.lastInboundAt], ["mid.late1", "queued", +at(20)]);
// Instagram cannot be read: not knowing is not a yes. A reply waits for a person, a thanks is dropped.
reset();
settings({ enabled: true, mode: "autopilot" });
chat("What time do you open?");
await draftQuietThreads(T0);
answer = decision({ action: "thanks", bubbles: ["Appreciate you!"], reason: "story mention" });
chat(null);
db.messages.at(-1)!.attachments = [{ type: "story_mention" }];
await draftQuietThreads(T0);
convoDown = true;
await sendDueDrafts(at(60));
assert.equal(sends().length, 0);
assert.deepEqual(db.drafts.map((d) => [d.kind, d.status, d.reason, d.sendAt]), [
  ["reply", "draft", "Could not read the chat on Instagram before sending: left as a draft", null],
  ["thanks", "discarded", "Could not read the chat on Instagram before sending", null],
]);
// They write while the reply is being typed: one answer to both, not two in a row.
reset();
settings({ enabled: true, mode: "autopilot" });
const trace = chat("What time do you open?", { lastInboundAt: at(-2), windowEndsAt: at(24 * 3600) });
await draftQuietThreads(T0);
onPause = () => says(trace, "and on Sundays?", 2.5);
// A second before its time: nothing to wait out but the dots.
await sendDueDrafts(at(2));
onPause = null;
assert.equal(typing().length, 1);
assert.deepEqual([sends().length, db.drafts[0]!.status, db.drafts[0]!.reason, db.drafts[0]!.sentAt, trace.lastDirection], [0, "discarded", "They wrote again before it went out", null, "in"]);
await draftQuietThreads(at(120));
assert.equal(db.drafts.length, 2, "and the next beat writes for both");
// They write while it leaves: no turn starts before the reply is stored (it would say the same again), "we spoke last"
// is not written over their message, and the next turn reads it after our reply, even when they wrote it a second before.
reset();
settings({ enabled: true, mode: "autopilot" });
const cross = chat("What time do you open?");
await draftQuietThreads(T0);
onSend = async () => {
  says(cross, "and on Sundays?", 58);
  await draftQuietThreads(at(60));
  assert.deepEqual([writes.length, db.drafts.length], [1, 1], "nothing is written while a reply leaves");
};
await sendDueDrafts(at(60));
onSend = null;
assert.deepEqual([sends().length, db.drafts[0]!.status, cross.lastDirection], [1, "sent", "in"], "their newer message keeps the chat on their side");
await draftQuietThreads(at(62));
assert.equal(db.drafts.length, 2, "and it gets its own answer");
const crossed = JSON.stringify(writes.at(-1));
assert.ok(crossed.lastIndexOf("and on Sundays?") > crossed.lastIndexOf(String(sends()[0]!.body!.message.text)), "read after the reply that never saw it");
says(cross, "for this weekend", 64);
await draftQuietThreads(at(66));
const onceMore = JSON.stringify(writes.at(-1));
assert.ok(onceMore.lastIndexOf("for this weekend") > onceMore.lastIndexOf("and on Sundays?") && onceMore.lastIndexOf("and on Sundays?") > onceMore.lastIndexOf(String(sends()[0]!.body!.message.text)), "also once they wrote one more");
// Chats that need nothing in this pass do not take the places of a new lead.
reset();
settings({ enabled: true, mode: "autopilot" });
for (let k = 0; k < 12; k++) {
  const old = chat("still there?", { lastInboundAt: at(-900 + k) });
  db.drafts.push({ id: id("d"), threadId: old.id, dmAccountId: "ig", forExternalId: `mid.before${k}`, kind: "reply", status: "sending", origin: "auto", bubbles: ["x"], createdAt: T0, updatedAt: T0 });
}
const fresh = chat("Invest", { lastInboundAt: at(-2) });
await draftQuietThreads(T0);
assert.deepEqual([writes.length, db.drafts.at(-1)!.threadId], [1, fresh.id], "twelve older chats wait, the lead is answered");
// An automation that is still sending: nothing is decided yet. It fails, and the AI answers.
reset();
settings({ enabled: true, mode: "autopilot" });
chat("HOURS");
const running = { id: id("run"), dmAccountId: "ig", eventKey: `message:${db.messages[0]!.externalId}`, status: "queued", updatedAt: at(-1) };
db.runs.push(running);
await draftQuietThreads(T0);
assert.equal(db.drafts.length, 0, "no row, so the next beat looks again");
running.status = "failed";
await draftQuietThreads(at(1));
assert.equal(db.drafts[0]!.status, "queued");
Object.assign(running, { status: "queued", updatedAt: at(59) });
await sendDueDrafts(at(60));
assert.deepEqual([sends().length, db.drafts[0]!.status], [0, "queued"], "at the send too");
running.status = "sent";
await sendDueDrafts(at(62));
assert.deepEqual([sends().length, db.drafts[0]!.status, db.drafts[0]!.reason], [0, "skipped", "An automation answered this message"]);
// They took their message back while the reply waited: nothing is said to a message that is gone.
reset();
settings({ enabled: true, mode: "autopilot" });
chat("What time do you open?");
await draftQuietThreads(T0);
db.messages[0]!.unsentAt = at(20);
await sendDueDrafts(at(60));
assert.deepEqual([sends().length, db.drafts[0]!.status, db.drafts[0]!.reason, db.drafts[0]!.sendAt], [0, "discarded", "They took the message back", null]);
// A newer one they took back does not make the answer to the one that is still there stale, and the chat is
// not picked again for it.
reset();
settings({ enabled: true, mode: "autopilot" });
const tback = chat("What time do you open?");
await draftQuietThreads(T0);
says(tback, "nvm", 20, { unsentAt: at(25) });
await sendDueDrafts(at(60));
assert.deepEqual([sends().length, db.drafts[0]!.status], [1, "sent"], "the message that is still there gets its answer");
tback.lastDirection = "in";
assert.equal(await draftQuietThreads(at(120)), 0, "and nothing is claimed for the one they took back");
// A chat that holds only a message they took back is never picked: no read from Instagram on every tick, no row.
reset();
settings({ enabled: true, mode: "autopilot" });
chat("hi");
db.messages[0]!.unsentAt = at(-100);
for (const s of [0, 5, 10]) await aiTick(at(s));
assert.deepEqual([reads.length, writes.length, db.drafts.length], [0, 0, 0], "a chat with nothing left to answer costs nothing");
// A new lead waits for the website and for Instagram at once, not for one after the other: the website is asked while Instagram still reads.
reset();
settings({ enabled: true, mode: "autopilot" });
db.brand = { sources: [{ kind: "fleet", url: FLEET_URL }], disclose: false };
chat("is the urus open");
const askedBefore = sourceCalls.length;
let together = false;
onRead = async () => {
  for (let n = 0; n < 100 && !together; n++) await new Promise((r) => setTimeout(r, 10)).then(() => (together = sourceCalls.length > askedBefore));
};
await draftQuietThreads(T0);
onRead = null;
assert.deepEqual([together, sourceCalls.length - askedBefore, writes.length], [true, 1, 1], "both at once, and the website only once");
// C22: a chat the webhook brought one message of is read from Instagram first, so the turn sees what came before.
reset();
settings({ enabled: true });
const t22 = chat("And for the weekend?", { lastMessageAt: at(-120) });
const them22 = db.contacts[0]!.externalId;
convo = [
  { id: db.messages[0]!.externalId, created_time: at(-120).toISOString(), from: { id: them22 }, message: "And for the weekend?" },
  phone("mid.h2", -4000, "Weekdays are cheaper"),
  { id: "mid.h1", created_time: at(-5000).toISOString(), from: { id: them22 }, message: "Is it cheaper on weekdays?" },
];
await draftQuietThreads(T0);
assert.equal(reads.length, 1);
assert.match(writes[0]!.user, /\nTHEM: Is it cheaper on weekdays\?\nOWNER: Weekdays are cheaper\nTHEM: And for the weekend\?\n/, "the history, with the owner's own line marked");
assert.deepEqual([db.drafts[0]!.status, t22.lastDirection, t22.aiPausedUntil], ["draft", "in", null], "an owner line from long ago pauses nothing (C17)");
says(t22, "ok thanks", 100);
await draftQuietThreads(at(200));
assert.equal(reads.length, 1, "a chat with 3 or more stored messages is not read again for a draft");

// 18. Voice notes: heard before the turn, through a temp file that is always deleted.
const voiceChat = () => {
  reset();
  settings({ enabled: true, mode: "autopilot" });
  const t = chat(null);
  Object.assign(db.messages.at(-1)!, { externalId: "mid.voice1", attachments: [{ type: "audio", url: "https://cdn.fbsbx.com/a-link-that-expired" }] });
  return t;
};
const tvn = voiceChat();
hearing = async (file) => {
  assert.equal(fs.statSync(file).size, 2048, "the whole note is in the temp file while it is heard");
  return "  do you have the urus this weekend ";
};
await draftQuietThreads(T0);
assert.equal(db.messages[0]!.transcript, "do you have the urus this weekend", "the words are on the message, where the Inbox reads them");
assert.match(writes[0]!.user, /^THEM: \[voice note\] "do you have the urus this weekend" \[audio\]$/m);
assert.deepEqual([db.drafts[0]!.status, db.drafts[0]!.kind, tvn.aiHandoffAt], ["queued", "reply", null], "answered like a typed message");
assert.equal(heardFiles.length, 1);
assert.ok(heardFiles[0]!.startsWith(path.join(process.env.STORAGE_DIR!, "c1", "dm-voice")), "under the storage folder, where the captions service reads");
assert.doesNotMatch(path.basename(heardFiles[0]!), /IGSID|voice1|alex/i, "nothing of the person in the file name");
assert.equal(fs.existsSync(heardFiles[0]!), false, "the temp file is deleted");
// Nothing heard, no answer in time (the captions service is busy), or too big to be a voice note: a person takes over.
const unheard: Array<[string, () => void, number]> = [
  ["nothing could be heard", () => void (hearing = async () => null), 1],
  ["the captions service threw", () => void (hearing = async () => Promise.reject(new Error("the transcription service did not answer"))), 1],
  ["no answer in time", () => void (hearing = () => new Promise((done) => setTimeout(() => done("too late"), 300))), 1],
  ["over 10 MB", () => void (voiceBytes = 10 * 1024 * 1024 + 1), 0],
];
for (const [name, arrange, heard] of unheard) {
  const t = voiceChat();
  arrange();
  await draftQuietThreads(T0);
  voiceBytes = 2048;
  assert.equal(t.aiHandoffReason, "voice_unreadable: Their voice note could not be read", name);
  assert.deepEqual([db.drafts[0]!.kind, db.drafts[0]!.bubbles, db.messages[0]!.transcript, heardFiles.length], ["handoff", [HOLDING], null, heard], name);
  assert.deepEqual(alertCalls.map((c) => c.body.reason), ["voice_unreadable"], `${name}: the owner is texted`);
  assert.ok(heardFiles.every((f) => !fs.existsSync(f)), `${name}: the temp file is deleted`);
}
// Words that come after the wait was over are dropped, not stored late.
await new Promise((done) => setTimeout(done, 350));
assert.equal(db.messages.every((m) => m.transcript !== "too late"), true);
hearing = async () => "do you have the urus this weekend";
// The note's bytes come after the wait was over: the file that is written then is deleted too, not left on the disk.
const tslow = voiceChat();
voiceWait = 200;
await draftQuietThreads(T0);
voiceWait = 0;
assert.equal(tslow.aiHandoffReason, "voice_unreadable: Their voice note could not be read");
await new Promise((done) => setTimeout(done, 400));
const voiceDir = path.join(process.env.STORAGE_DIR!, "c1", "dm-voice");
assert.deepEqual(fs.existsSync(voiceDir) ? fs.readdirSync(voiceDir) : [], [], "no voice note is left on the disk");

// 18b. The story they replied to: looked at once, whoever replies, and written into the chat in front of their words.
const storyReset = () => {
  reset();
  settings({ enabled: true, mode: "autopilot" });
  db.brand = { disclose: false, sources: [{ kind: "alert", url: ALERT_URL }, { kind: "fleet", url: FLEET_URL }], anthropicKeyEnc: encryptSecret("sk-ant-story") };
  [storyGets, storyLooks, story] = [0, 0, { kind: "car", car: "Lamborghini Urus", about: "$275 available this weekend" }];
  answer = decision({ label: "booking", bubbles: ["How many days?"], asked: true });
};
const onStory = (text: string, storyId = "st1") => {
  const t = chat(text);
  db.messages.at(-1)!.attachments = [{ type: "story_reply", url: STORY_URL, id: storyId }];
  return t;
};
storyReset();
const ts1 = onStory("how much");
await draftQuietThreads(T0);
assert.match(writes[0]!.user, /^THEM: \[replied to your story, which shows Lamborghini Urus: "\$275 available this weekend"\] how much$/m);
assert.match(writes[0]!.live, /^Delivery fee: Miami-Dade \$150\. Pick up is free\.$/m, "the delivery fees come with the fleet");
assert.deepEqual([db.drafts[0]!.status, db.drafts[0]!.bubbles], ["queued", ["How many days?"]]);
onStory("is this available");
await draftQuietThreads(T0);
assert.match(writes[1]!.user, /^THEM: \[replied to your story, which shows Lamborghini Urus: .*\] is this available$/m, "somebody else replies to it");
assert.deepEqual([storyGets, storyLooks, writes.length], [1, 1, 2], "one download and one look");
assert.equal(writes[0]!.stable + writes[0]!.live, writes[1]!.stable + writes[1]!.live, "the shared parts are the same bytes for both chats");
// Their next message and the follow-ups read the same story, with no new look.
await sendDueDrafts(at(17.5));
await sendDueDrafts(at(17.5 + 11 * 60));
assert.ok(writes.length > 2 && writes.slice(2).every((w) => w.user.includes("[replied to your story, which shows Lamborghini Urus:")), "a follow-up knows the story too");
assert.deepEqual([storyGets, storyLooks], [1, 1]);
assert.equal(db.drafts.some((d) => d.threadId === ts1.id && d.kind === "follow1" && d.status === "sent"), true);
// A price that only the story shows is held back like any number the website does not give.
storyReset();
onStory("how much");
answer = decision({ label: "booking", bubbles: ["Its 275 a day"] });
await draftQuietThreads(T0);
assert.deepEqual([db.drafts[0]!.kind, db.drafts[0]!.bubbles], ["handoff", [HOLDING]]);
// A look that fails costs the reply nothing: the chat reads as before, nothing is kept, and the next reply looks again.
storyReset();
story = new Error(`could not read ${STORY_URL}`);
onStory("how much");
await draftQuietThreads(T0);
assert.match(writes[0]!.user, /^THEM: how much \[story reply\]$/m);
assert.deepEqual([db.drafts[0]!.status, storyLooks, db.app.some((a) => a.key.startsWith("dm_ai_stories:"))], ["queued", 1, false], "tried once in the turn");
story = { kind: "question_box", car: "", about: "what business would you start" };
answer = decision({ action: "ignore", bubbles: [] });
onStory("I do custom apparel");
await draftQuietThreads(T0);
assert.match(writes[1]!.user, /^THEM: \[answered the question box on your story: "what business would you start"\] I do custom apparel$/m);
assert.deepEqual([storyLooks, db.drafts[1]!.status, db.drafts[1]!.bubbles], [2, "skipped", []]);
// An emoji alone (its like is the third row), and a request to stop: nothing is looked at.
storyReset();
onStory("\u{1F525}");
onStory("STOP");
await draftQuietThreads(T0);
assert.deepEqual([storyGets, storyLooks, writes.length, db.drafts.length], [0, 0, 0, 3]);
const storyDir = path.join(process.env.STORAGE_DIR!, "c1", "dm-story");
assert.deepEqual(fs.readdirSync(storyDir), [], "no story is left on the disk");
assert.ok(db.drafts.every((d) => !JSON.stringify(d).includes("fbsbx")), "and no row of ours holds its link");

// Beats overlap and chats go side by side: every chat is written for once and answered once, and a text to the
// owner that hangs does not hold up the reply of the investor it is about.
reset();
settings({ enabled: true, mode: "autopilot" });
db.brand = KEYED_BRAND;
answer = decision({ label: "investor", bubbles: ["which car you want to put on the fleet?"], asked: true });
const rush = ["Invest", "invest", "INVEST"].map((q) => chat(q, { lastInboundAt: at(-2), windowEndsAt: at(24 * 3600) }));
let letGo = () => {};
alertHold = new Promise<void>((done) => (letGo = done));
const beats = [draftQuietThreads(T0), draftQuietThreads(T0)];
while (db.drafts.filter((d) => d.status === "queued").length < 3) await new Promise((done) => setTimeout(done, 5));
await Promise.all([sendDueDrafts(at(60)), sendDueDrafts(at(60)), sendDueDrafts(at(60))]);
assert.deepEqual([writes.length, sends().length, rush.map((t) => [t.lastDirection, t.aiAlertAt ?? null])], [3, 3, rush.map(() => ["out", null])], "three chats, three answers, while the texts still wait");
letGo();
alertHold = null;
await Promise.all(beats);
assert.deepEqual(rush.map((t) => +t.aiAlertAt), rush.map(() => +T0), "and the texts went out");

// 19. 20 replies written in one chat in a day is a loop (C27): a person takes over, no model call, one text.
reset();
settings({ enabled: true, mode: "autopilot" });
const tloop = chat("and again");
for (let k = 0; k < 20; k++) db.drafts.push({ id: id("d"), dmAccountId: "ig", threadId: tloop.id, forExternalId: `old-${k}`, status: "sent", kind: "reply", model: "claude-check", bubbles: [], createdAt: at(-3600), updatedAt: at(-3600) });
await draftQuietThreads(T0);
assert.equal(writes.length, 0, "the model is not asked a 21st time");
assert.deepEqual([db.drafts.at(-1)!.status, db.drafts.at(-1)!.kind, db.drafts.at(-1)!.bubbles, tloop.aiHandoffReason], ["handoff", "handoff", [], "other: 20 replies were written in this chat in 24 hours"]);
assert.deepEqual(alertCalls.map((c) => codesOf(c.body)), [{ account: "sample.handle", leadType: "business", reason: "other" }]);
// An investor is asked the questions of the booking page one by one: that chat gets 30.
reset();
settings({ enabled: true, mode: "autopilot" });
const tinv = chat("and again", { aiLabel: "investor" });
for (let k = 0; k < 29; k++) db.drafts.push({ id: id("d"), dmAccountId: "ig", threadId: tinv.id, forExternalId: `old-${k}`, status: "sent", kind: "reply", model: "claude-check", bubbles: [], createdAt: at(-3600), updatedAt: at(-3600) });
await draftQuietThreads(T0);
assert.deepEqual([writes.length, tinv.aiHandoffAt], [1, null]);
// Under 20, or 20 that are older than a day: written as usual. And a STOP in a looping chat is still read.
reset();
settings({ enabled: true, mode: "autopilot" });
const tbusy = chat("one more question");
for (let k = 0; k < 20; k++) db.drafts.push({ id: id("d"), dmAccountId: "ig", threadId: tbusy.id, forExternalId: `old-${k}`, status: "sent", kind: "reply", model: k ? "claude-check" : null, bubbles: [], createdAt: at(-3600), updatedAt: at(-3600) });
await draftQuietThreads(T0);
assert.deepEqual([writes.length, tbusy.aiHandoffAt], [1, null], "19 written replies and one row that cost nothing: still answered");
says(tbusy, "STOP", 10);
await draftQuietThreads(at(70));
assert.equal(tbusy.aiOff, true);

// Rows a crash or a restart left mid-write or mid-send: failed after 2 minutes, never sent, and a fresh one is left alone.
reset();
settings({ enabled: true, mode: "autopilot" });
const tstuck = chat("What time do you open?");
db.drafts.push(
  { id: "stuckW", dmAccountId: "ig", threadId: tstuck.id, forExternalId: "w", status: "writing", kind: "reply", bubbles: [], sendAt: null, createdAt: at(-200), updatedAt: at(-200) },
  { id: "stuckS", dmAccountId: "ig", threadId: tstuck.id, forExternalId: "s", status: "sending", kind: "reply", bubbles: ["Hi"], sendAt: at(-250), createdAt: at(-300), updatedAt: at(-200) },
  { id: "busy", dmAccountId: "ig", threadId: tstuck.id, forExternalId: "b", status: "sending", kind: "reply", bubbles: ["Hi"], sendAt: at(-20), createdAt: at(-30), updatedAt: at(-10) },
);
await sendDueDrafts(T0);
assert.deepEqual(db.drafts.map((d) => [d.id, d.status, d.reason ?? null]), [
  ["stuckW", "failed", "Stopped halfway and was not picked up again"],
  ["stuckS", "failed", "Stopped halfway and was not picked up again"],
  ["busy", "sending", null],
]);
assert.equal(sends().length, 0);
// A reply the worker was still writing when it stopped does not burn their message: a try row takes the place of
// its claim (so a writer that is somehow still alive has no row to finish into a second reply), and the chat is
// tried again a minute later, like one Claude was too busy for. Never a draft a person asked for.
reset();
settings({ enabled: true, mode: "autopilot" });
const tcut = chat("What time do you open?");
const cutMid = db.messages.at(-1)!.externalId;
db.drafts.push(
  { id: "cutW", dmAccountId: "ig", threadId: tcut.id, forExternalId: cutMid, status: "writing", origin: "auto", kind: "reply", bubbles: [], sendAt: null, createdAt: at(-200), updatedAt: at(-200) },
  { id: "cutR", dmAccountId: "ig", threadId: tcut.id, forExternalId: `${cutMid}#request:1`, status: "writing", origin: "request", kind: "reply", bubbles: [], sendAt: null, createdAt: at(-200), updatedAt: at(-200) },
);
await aiTick(T0);
assert.deepEqual(db.drafts.map((d) => [d.forExternalId, d.status, d.reason]), [
  [`${cutMid}#request:1`, "failed", "Stopped halfway and was not picked up again"],
  [`${cutMid}#try:${+T0}`, "failed", "Stopped halfway and was not picked up again"],
]);
assert.equal(writes.length, 0, "not in the same minute");
await aiTick(at(60));
await aiTick(at(70));
assert.deepEqual([writes.length, sends().map((c) => c.body!.message.text), db.drafts.at(-1)!.forExternalId, db.drafts.at(-1)!.status], [1, [HOURS], cutMid, "sent"], "their message is answered by the next try");

// Launch catch-up (DESIGN 4.5): turning an account on answers the chats whose last message is theirs and under
// 24 hours old, at once. Where the owner or the old bot spoke last, or the window is over, nothing is written.
reset();
settings({ enabled: true, mode: "autopilot" });
const waiting = chat("Do you deliver?", { lastInboundAt: at(-3 * 3600), windowEndsAt: at(21 * 3600) });
chat("ok cool", { lastDirection: "out", lastInboundAt: at(-3 * 3600), windowEndsAt: at(21 * 3600) });
chat("hello?", { lastInboundAt: at(-25 * 3600), windowEndsAt: at(-3600) });
await aiTick(T0);
assert.deepEqual(db.drafts.map((d) => [d.threadId, d.status, +d.sendAt]), [[waiting.id, "queued", +T0]], "due now, not 5 s later");
await sendDueDrafts(at(5));
assert.equal(sends().length, 1);

// The seam for the knowledge base: what the loader gives is in the prompt, and a loader that fails costs the reply nothing.
reset();
settings({ enabled: true });
const asksFor: string[] = [];
setAiKnowledge(async (clientId) => (asksFor.push(clientId), [{ kind: "correction", title: "Correction", text: "Drivers must be 21 or older." }]));
chat("Can I rent at 19?");
await draftQuietThreads(T0);
assert.deepEqual(asksFor, ["c1"], "asked for this brand's rows");
assert.match(writes[0]!.stable + writes[0]!.volatile, /Drivers must be 21 or older\./);
setAiKnowledge(async () => Promise.reject(new Error("knowledge is down")));
chat("And at 25?");
await draftQuietThreads(T0);
assert.deepEqual([writes.length, db.drafts[1]!.status], [2, "draft"]);
setAiKnowledge(async () => []);

// ---------------------------------------------------------------------------
// 20. TikTok through Zernio (TT1). Nothing here reaches a real Zernio: the
// provider is a fake that records every send.
// ---------------------------------------------------------------------------
type TtSend = { conversationId: string; input: Row; key: string | undefined };
const ttSends: TtSend[] = [];
let ttMessages: Row[] = [];
let ttFail: Error | null = null;
const { ZernioError } = await import("@toreroflow/publishers");
setAiZernio({
  conversationMessages: async () => ttMessages,
  sendMessage: async (conversationId: string, input: Row, opts: Row = {}) => {
    if (ttFail) throw ttFail;
    // Zernio replays a key it has seen (Idempotency-Key): the check counts distinct keys as sends.
    if (!ttSends.some((x) => x.key === opts.idempotencyKey)) ttSends.push({ conversationId, input, key: opts.idempotencyKey });
    return { messageId: `tt-out-${ttSends.length}` };
  },
} as never);
db.accounts.push({ id: "tt", socialAccountId: "sa-tt", platform: "tiktok", transport: "zernio", status: "active", accessTokenEnc: null, username: "sample.tiktok", providerAccountId: "z-tt", clientId: "c1" });
const ttChat = (inboundAt: Date, patch: Row = {}) =>
  chat("Is the Urus free this weekend?", { lastInboundAt: inboundAt, windowEndsAt: new Date(inboundAt.getTime() + 48 * 3600_000), ...patch }, "tt");
const ttIn = (idv: string, when: Date, text = "Is the Urus free this weekend?") => ({ id: idv, message: text, direction: "incoming", createdAt: when.toISOString(), attachments: [] });
const ttOut = (idv: string, when: Date) => ({ id: idv, message: "ok", direction: "outgoing", createdAt: when.toISOString(), attachments: [] });
const ttSettings = (patch: Row) => {
  db.settings = db.settings.filter((x) => x.dmAccountId !== "tt");
  db.settings.push({ dmAccountId: "tt", enabled: true, mode: "autopilot", replyDelayMinSec: 0, replyDelayMaxSec: 0, typing: false, dailyCap: 50, ...patch });
};
const ttReset = () => {
  reset();
  ttSends.length = 0;
  ttMessages = [];
  ttFail = null;
};

// 20a. History from the first sync is never answered: the message came before AI replies were turned on.
ttReset();
ttSettings({ enabledAt: at(-60) });
ttChat(at(-120));
ttMessages = [ttIn("tm-old", at(-120))];
await aiTick(T0);
await aiTick(at(600));
assert.equal(db.drafts.length, 0, "a TikTok message from before the toggle gets no draft");
assert.equal(writes.length + ttSends.length, 0, "no model call and no TikTok send for history");
// Off: nothing, even for a fresh message.
ttReset();
ttSettings({ enabled: false, enabledAt: at(-3600) });
ttChat(at(-120));
ttMessages = [ttIn("tm-1", at(-120))];
await aiTick(T0);
assert.equal(db.drafts.length + writes.length + ttSends.length, 0, "TikTok AI is off until a person turns it on");

// 20b. A message after the toggle, past 24 hours but inside TikTok's 48: drafted, sent once with its key, the chat updated.
ttReset();
ttSettings({ enabledAt: at(-40 * 3600) });
const tt1 = ttChat(at(-30 * 3600));
ttMessages = [ttIn("tm-1", at(-30 * 3600))];
await aiTick(T0);
assert.equal(db.drafts.length, 1);
assert.equal(db.drafts[0]!.status, "queued", "autopilot queues a TikTok reply");
assert.equal(db.drafts[0]!.forExternalId, "tm-1");
assert.match(writes[0]!.stable, /^You write TikTok messages as the owner of Sample Client/);
await aiTick(at(5));
assert.equal(ttSends.length, 1, "one TikTok send");
assert.equal(ttSends[0]!.conversationId, "conv-1");
assert.deepEqual(ttSends[0]!.input, { accountId: "z-tt", message: HOURS });
assert.equal(ttSends[0]!.key, `tf-ai-${db.drafts[0]!.id}-0`, "an Idempotency-Key per draft and bubble");
assert.equal(db.drafts[0]!.status, "sent");
assert.equal(db.drafts[0]!.sentHow, "auto");
assert.equal(tt1.lastDirection, "out");
// Never twice: more ticks, and a second pass over the same draft, send nothing more.
ttMessages = [ttIn("tm-1", at(-30 * 3600)), ttOut("tt-out-1", at(5))];
await aiTick(at(60));
await sendDueDrafts(at(120));
assert.equal(ttSends.length, 1, "no double send");
assert.equal(db.drafts.length, 1, "no second draft for the same message");

// 20c. A draft left mid-send ("sending", a crash) is never picked up again; a re-run of a queued one replays its keys.
ttReset();
ttSettings({ enabledAt: at(-3600) });
const tt2 = ttChat(at(-600));
ttMessages = [ttIn("tm-2", at(-600))];
db.drafts.push({ id: "dcrash", dmAccountId: "tt", threadId: tt2.id, forExternalId: "tm-2", status: "sending", origin: "auto", bubbles: ["Hi"], sendAt: at(-5), createdAt: at(-10), updatedAt: at(-10), costCents: 0 });
await sendDueDrafts(T0);
assert.equal(ttSends.length, 0, "a draft caught mid-send is not sent again");

// 20d. 10 replies used since their last message: no draft at all, and a queued one is not sent.
ttReset();
ttSettings({ enabledAt: at(-3600) });
ttChat(at(-600));
ttMessages = [ttIn("tm-3", at(-600)), ...Array.from({ length: 10 }, (_, i) => ttOut(`o${i}`, at(-500 + i)))];
await aiTick(T0);
assert.equal(db.drafts.length + writes.length, 0, "at 10 of 10 the AI does not write");
ttReset();
ttSettings({ enabledAt: at(-3600) });
const tt4 = ttChat(at(-600));
ttMessages = [ttIn("tm-4", at(-600))];
answer = decision({ bubbles: ["First part.", "Second part."], note: "", reason: "fleet" });
await aiTick(T0);
assert.equal(db.drafts[0]!.status, "queued");
// Nine replies went out from the TikTok app meanwhile (read fresh from Zernio): someone answered, nothing is sent.
ttMessages = [ttIn("tm-4", at(-600)), ...Array.from({ length: 9 }, (_, i) => ttOut(`p${i}`, at(-500 + i)))];
await aiTick(at(5));
assert.equal(ttSends.length, 0, "never sends past TikTok's 10, nor over a reply made in the app");
assert.equal(db.drafts[0]!.status, "skipped");
assert.match(db.drafts[0]!.reason, /Someone already replied/);
assert.equal(tt4.lastDirection, "in");

// 20e. The 48 hour window closing before the send: skipped, nothing sent.
ttReset();
ttSettings({ enabledAt: at(-50 * 3600) });
ttChat(at(-47.9 * 3600));
ttMessages = [ttIn("tm-5", at(-47.9 * 3600))];
await aiTick(T0);
assert.equal(db.drafts[0]!.status, "queued");
await aiTick(at(3600));
assert.equal(ttSends.length, 0, "no send once the 48 hour window closed");
assert.equal(db.drafts[0]!.status, "skipped");
assert.match(db.drafts[0]!.reason, /48 hour TikTok reply window/);

// 20f. They wrote again while it waited: stale, discarded; the next tick writes for the new message.
ttReset();
ttSettings({ enabledAt: at(-3600) });
ttChat(at(-600));
ttMessages = [ttIn("tm-6", at(-600))];
await aiTick(T0);
ttMessages = [ttIn("tm-6", at(-600)), ttIn("tm-7", at(2), "Also what about Sunday?")];
await sendDueDrafts(at(5));
assert.equal(ttSends.length, 0);
assert.equal(db.drafts[0]!.status, "discarded");

// 20g. Zernio refuses (PLATFORM_LIMITATION): failed, a plain English reason, never Zernio's raw words.
ttReset();
ttSettings({ enabledAt: at(-3600) });
ttChat(at(-600));
ttMessages = [ttIn("tm-8", at(-600))];
await aiTick(T0);
ttFail = new ZernioError(400, "RAW platform text: developer app scope missing", "PLATFORM_LIMITATION");
await aiTick(at(5));
assert.equal(db.drafts[0]!.status, "failed");
assert.match(db.drafts[0]!.reason, /TikTok Business Account/);
assert.doesNotMatch(db.drafts[0]!.reason, /RAW platform text/);

// 20h. Drafts mode on TikTok: written, never sent; a person's request is answered inside the window only.
ttReset();
ttSettings({ enabledAt: at(-3600), mode: "drafts" });
const tt9 = ttChat(at(-600));
ttMessages = [ttIn("tm-9", at(-600))];
await aiTick(T0);
await aiTick(at(3600));
assert.equal(db.drafts[0]!.status, "draft");
assert.equal(ttSends.length, 0, "drafts mode never sends on TikTok");
ttMessages = [ttIn("tm-10", at(-49 * 3600))];
const late = await draftThread(tt9.id, "request", T0, "u1");
assert.equal(late!.status, "failed");
assert.match(late!.reason!, /48 hour TikTok reply window closed/);

// 20i. No holding line and no thanks line on TikTok: a handoff stays quiet, a thanks sends nothing.
ttReset();
ttSettings({ enabledAt: at(-3600) });
const tt10 = ttChat(at(-600));
ttMessages = [ttIn("tm-11", at(-600))];
answer = decision({ label: "booking", action: "handoff", handoff: "deal", bubbles: ["One sec, checking on that"], reason: "wants a deal" });
await aiTick(T0);
assert.deepEqual([db.drafts[0]!.status, db.drafts[0]!.bubbles, db.drafts[0]!.sendAt], ["handoff", [], null]);
assert.equal(tt10.aiHandoffReason, "deal: wants a deal");
const tt11 = ttChat(at(-600));
tt11.externalId = "conv-2";
answer = decision({ action: "thanks", bubbles: ["Appreciate you"] });
await aiTick(T0);
assert.deepEqual([db.drafts[1]!.status, db.drafts[1]!.reason], ["skipped", "No reply needed"]);
await aiTick(at(3600));
assert.equal(ttSends.length, 0, "nothing goes out for either");

// 20j. No follow-up on TikTok (C9): a reply that asked something arms nothing there.
ttReset();
ttSettings({ enabledAt: at(-3600) });
answer = decision({ label: "booking", bubbles: ["Which dates are you thinking?"], asked: true });
ttChat(at(-600));
ttMessages = [ttIn("tm-9", at(-600))];
await aiTick(T0);
await aiTick(at(5));
assert.deepEqual([ttSends.length, db.drafts.map((d) => [d.kind, d.asked, d.status])], [1, [["reply", true, "sent"]]], "follow-ups are for native Instagram only");
assert.equal(reads.length, 0, "and TikTok is never read through Instagram");

// 21. A late reply shows no dots, and it still reads Instagram itself, after it was written: what the owner typed on the
// phone while the model wrote stops it, also when no echo has brought it yet.
const slow = async (onPhone: Row[]): Promise<void> => {
  reset();
  settings({ enabled: true, mode: "autopilot" });
  const t = chat("Are you open on Sundays?", { lastInboundAt: at(-10), windowEndsAt: at(24 * 3600) });
  // Enough of a history, so the turn does not read Instagram for that.
  for (const s of [-900, -800]) db.messages.push({ id: id("m"), threadId: t.id, externalId: id("mid.old"), direction: "in", text: "hey", transcript: null, status: "sent", sentAt: at(s), unsentAt: null, attachments: null });
  await draftQuietThreads(T0);
  assert.deepEqual([db.drafts[0]!.status, reads.length], ["queued", 0]);
  convo = onPhone;
  await sendDueDrafts(at(1));
};
await slow([]);
assert.deepEqual([sends().length, reads.length, typing().length], [1, 1, 0], "one look, no dots");
await slow([phone("mid.phone21", 0, "Yea we open at 7")]);
assert.deepEqual([sends().length, db.drafts[0]!.status], [0, "skipped"], "the owner answered on the phone: nothing goes over it");

// 22. The long part of the prompt is kept ready: once, again when it changed, never for an account that is off or on drafts.
reset();
settings({ enabled: true, mode: "autopilot" });
chat("Are you open on Sundays?");
answer = decision();
// Whatever the blocks above left there: another day is another prompt.
assert.equal(await keepWarm(at(40 * 86_400)), 1);
assert.deepEqual([writes.length, writes[0]!.warm], [1, true]);
assert.doesNotMatch(writes[0]!.stable + writes[0]!.live, /Sundays|Alex/, "nothing of a chat is in the part that is kept");
assert.equal(await keepWarm(at(40 * 86_400 + 600)), 0, "it is still there");
assert.equal(await keepWarm(at(41 * 86_400)), 1, "a new day is a new prompt");
db.brand = { ...LEGACY_BRAND, anthropicKeyEnc: encryptSecret("sk-ant-other-account") };
assert.deepEqual([await keepWarm(at(41 * 86_400)), writes.at(-1)!.apiKey], [1, "sk-ant-other-account"], "another Claude key has nothing ready yet");
assert.deepEqual([db.drafts.length, calls.length, alerts.length], [0, 0, 0], "no row, no message, no alert");
fails = sdk(401, "authentication_error", "invalid x-api-key");
assert.equal(await keepWarm(at(42 * 86_400)), 0, "a refused key is not told here");
assert.deepEqual([alerts.length, alertCalls.length], [0, 0]);
fails = null;
for (const off of [{ enabled: false, mode: "autopilot" }, { enabled: true, mode: "drafts" }]) {
  settings(off);
  assert.equal(await keepWarm(at(43 * 86_400)), 0);
}
settings({ enabled: true, mode: "autopilot" });
db.kill = { value: { at: T0.toISOString() } };
assert.equal(await keepWarm(at(43 * 86_400)), 0, "nor while everything is stopped");

// 23. A story is looked at when it goes up, so a reply to it finds it: only where the AI answers on its own.
storyReset();
for (const off of [{ enabled: false, mode: "autopilot" }, { enabled: true, mode: "drafts" }]) {
  settings(off);
  await lookAtNewStories(T0);
}
settings({ enabled: true, mode: "autopilot" });
db.kill = { value: { at: T0.toISOString() } };
await lookAtNewStories(T0);
assert.deepEqual([storyLists, storyLooks], [0, 0], "off, on drafts or stopped: Instagram is not asked");
db.kill = null;
await lookAtNewStories(T0);
await lookAtNewStories(at(60));
assert.deepEqual([storyLists, storyGets, storyLooks, db.drafts.length, calls.length], [2, 1, 1, 0, 0], "looked at once, nothing written or sent");
onStory("How much is this one?", "up1");
await draftQuietThreads(T0);
assert.deepEqual([storyGets, storyLooks, writes.length], [1, 1, 1], "the reply goes straight to the writing");
assert.match(writes[0]!.user, /Lamborghini Urus/, "and knows the car");

// Security: whatever went wrong on the way, no token and no key was ever logged.
assert.ok(logged.length > 0, "the failures above were logged");
assert.doesNotMatch(logged.join("\n"), /IG-TOKEN|SRC-KEY|sk-ant-|not-a-key-blob|secretEcho|story-link/);

console.log("aiReplies.check: ok");
