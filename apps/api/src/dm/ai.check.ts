// AI replies and Metrics (F5), the API half, through the real auth hook and
// routes with Prisma and Claude faked: every write route refuses viewers and
// bots (Polly included); an account with no settings row reads as OFF and
// drafts only; autopilot is refused where the AI cannot send (Messenger,
// Instagram through Zernio); turning it off drops what was queued; the kill
// switch; Try a test message; the per-chat switch; Metrics and the rail summary.
// Per brand: the live sources, keys encrypted and never sent back, Check
// sources, and Try a test message through the same steps as a real chat
// (opt-out, a handoff with its code and holding line, a source that is down,
// earlier lines of the same chat, the disclosure line, the brand's key, and a
// saved key that cannot be read never falling back to the server's).
// The AI Responder: only Deploy turns an Instagram account on, with every
// refusal, and no order of calls gets around it (Messenger and TikTok keep the
// switch the released app gives them); the address for text alerts is tried
// before launch; the launch tests on the brand's key, with the brand's own
// assistant line and plain words for what failed; the knowledge base (files
// by their content, links, Read now, Use it, learned answers used
// automatically, Remove, Ask); Sent by AI and the
// thumbs that teach; and the Home's numbers. The queue, DNS, the website and
// the model are fakes: nothing leaves the process.
import assert from "node:assert/strict";

process.env.TOKEN_ENCRYPTION_KEY = Buffer.alloc(32, 9).toString("base64");
process.env.JWT_SECRET = "ai-check-secret";
process.env.ANTHROPIC_API_KEY = "sk-check";

const { default: Fastify } = await import("fastify");
const { default: jwt } = await import("@fastify/jwt");
const { default: multipart } = await import("@fastify/multipart");
const { existsSync, mkdtempSync, readdirSync, readFileSync } = await import("node:fs");
const { tmpdir } = await import("node:os");
const { default: Anthropic } = await import("@anthropic-ai/sdk");
const { decryptSecret, dmAiWriter, getPrisma, LEARN_HELD } = await import("@toreroflow/db");
const { clearDmKnowledgeCache, DM_AI_DEFAULTS, DM_AI_ERROR_TEXT, DM_AI_TEST_NEVER, DM_AI_TESTS, gradeDmAiTest, isPublicIp } = await import("@toreroflow/core");
const { env } = await import("../env");
const { dmAiRoutes, setTestWriter, knowledgeQueue, KB_SCOPE, alertHeld, dmAiTestWhy } = await import("../routes/dmAi");
const { setLinkLookup } = await import("./knowledgeLink");
Object.assign(env, { ANTHROPIC_API_KEY: "sk-check", STORAGE_DIR: mkdtempSync(`${tmpdir()}/ai-kb-`) });
// The queue and DNS are fakes: what would be queued is recorded, and a name resolves to what the check says.
const queued: Array<{ queue: string; data: Record<string, unknown> }> = [];
knowledgeQueue.enqueue = async (queue, data) => (queued.push({ queue, data: data as Record<string, unknown> }), "job");
const DNS: Record<string, string[]> = {
  "dudrents.com": ["203.0.114.10"],
  "intranet.example": ["10.0.0.7"],
  "mixed.example": ["203.0.114.10", "127.0.0.1"],
  "dudrents.biz": ["203.0.114.11"],
  "www.dudrents.biz": ["203.0.114.11"],
  "elsewhere.example": ["203.0.114.12"],
  "attacker.example": ["203.0.114.13"],
};
setLinkLookup(async (host) => {
  if (!DNS[host]) throw new Error("ENOTFOUND");
  return DNS[host]!.map((address) => ({ address }));
});

type Row = Record<string, any>;
let n = 0;
const id = (p: string) => `${p}${++n}`;
const CLIENT = { id: "c1", agencyId: "A", providerProfileId: "prof1" };
const dmIg = { id: "dm-ig", socialAccountId: "sa-ig", transport: "native", status: "active", platform: "instagram" };
const dmZ = { id: "dm-z", socialAccountId: "sa-ig2", transport: "zernio", status: "active", platform: "instagram" };
const SOCIALS: Row[] = [
  { id: "sa-ig", clientId: "c1", platform: "instagram", handle: "sample.handle", status: "connected", providerAccountId: "z-ig", dmAccount: dmIg },
  { id: "sa-ig2", clientId: "c1", platform: "instagram", handle: "sample.studio", status: "connected", providerAccountId: "z-ig2", dmAccount: dmZ },
  { id: "sa-fb", clientId: "c1", platform: "facebook", handle: "samplepage", status: "connected", providerAccountId: "z-fb", dmAccount: null },
];
let settings: Row[] = [];
let drafts: Row[] = [];
const appSettings = new Map<string, Row>();
let kb: Row[] = [];
let brandRow: Row | null = null;
// A where clause, as far as these routes use one: equality, in, notIn, not, contains, gt, gte, lt, OR, NOT, and a relation the row carries.
const isObj = (v: unknown): v is Row => !!v && typeof v === "object" && !(v instanceof Date) && !Array.isArray(v);
const cmp = (v: any, c: any): boolean =>
  !isObj(c)
    ? (v ?? null) === c
    : "in" in c
      ? c.in.includes(v)
      : "notIn" in c
        ? v != null && !c.notIn.includes(v)
        : "startsWith" in c
          ? String(v ?? "").startsWith(c.startsWith)
        : "contains" in c
          ? String(v ?? "").includes(c.contains)
        : "not" in c
          ? (v ?? null) !== c.not
          : "gt" in c
            ? v > c.gt
            : "gte" in c
              ? v >= c.gte
              : "lt" in c
                ? v < c.lt
                : !isObj(v) || matches(v, c);
const matches = (row: Row, where: Row = {}): boolean => Object.entries(where).every(([k, c]) => c === undefined || (k === "OR" ? (c as Row[]).some((w) => matches(row, w)) : k === "NOT" ? !matches(row, c) : cmp(row[k], c)));
const thread: Row = {
  id: "t1",
  dmAccountId: "dm-ig",
  contactId: "ct1",
  source: "native",
  status: "open",
  unread: 0,
  pausedAt: null,
  aiOff: false,
  aiHandoffAt: new Date(),
  aiHandoffReason: "Asked about price",
  aiPausedUntil: null,
  aiLabel: null,
  aiAlertAt: null,
  lastMessageAt: new Date(),
  lastPreview: "How much?",
  lastDirection: "in",
  lastInboundAt: new Date(Date.now() - 3600_000),
  windowEndsAt: new Date(Date.now() + 20 * 3600_000),
  externalId: null,
};
const withRels = (t: Row) => ({
  ...t,
  contact: { id: "ct1", displayName: "Sam", handle: "sam.sample", avatarUrl: null, stage: "engaged", notes: null, optIn: false, lastSeenAt: null, createdAt: new Date(), tags: [] },
  dmAccount: { platform: "instagram", transport: "native", status: "active", socialAccount: { id: "sa-ig", handle: "sample.handle" } },
});

const prisma = getPrisma() as unknown as Record<string, unknown>;
const fake = (name: string, value: object) => Object.defineProperty(prisma, name, { value, configurable: true });
fake("botIdentity", { findUnique: async () => null });
fake("user", { findFirst: async ({ where }: Row) => ({ id: where.id, agencyId: "A", role: "owner" }), findUnique: async () => null });
fake("client", {
  findFirst: async ({ where }: Row) => (where.id === CLIENT.id && where.agencyId === CLIENT.agencyId ? CLIENT : null),
  findUnique: async () => ({ name: "Sample Client", driveSource: null }),
});
fake("socialAccount", { findMany: async ({ where }: Row) => SOCIALS.filter((s) => s.clientId === where.clientId) });
fake("dmAccount", {
  upsert: async ({ create }: Row) => {
    const row = { id: id("dm"), status: "active", ...create };
    SOCIALS.find((s) => s.id === create.socialAccountId)!.dmAccount = row;
    return row;
  },
});
fake("dmAiSettings", {
  findMany: async ({ where }: Row) => settings.filter((s) => (where.dmAccountId ? where.dmAccountId.in.includes(s.dmAccountId) : s.enabled === where.enabled && (!where.mode || s.mode === where.mode))),
  findUnique: async ({ where }: Row) => settings.find((s) => s.dmAccountId === where.dmAccountId) ?? null,
  upsert: async ({ where, create, update }: Row) => {
    const had = settings.find((s) => s.dmAccountId === where.dmAccountId);
    if (had) return Object.assign(had, update, { updatedAt: new Date() });
    const row = { ...create, updatedAt: new Date() };
    settings.push(row);
    return row;
  },
});
fake("dmAiDraft", {
  groupBy: async ({ where }: Row) =>
    [...new Set(drafts.filter((d) => matches(d, where)).map((d) => d.dmAccountId))].map((dmAccountId) => ({ dmAccountId, _count: { _all: drafts.filter((d) => d.dmAccountId === dmAccountId && matches(d, where)).length } })),
  findMany: async ({ where, take }: Row) => drafts.filter((d) => matches(d, where)).slice(0, take),
  count: async ({ where }: Row) => drafts.filter((d) => matches(d, where)).length,
  aggregate: async () => ({ _sum: { costCents: drafts.reduce((a, d) => a + (d.costCents ?? 0), 0) } }),
  updateMany: async ({ where, data }: Row) => {
    const hit = drafts.filter((d) => matches(d, where));
    hit.forEach((d) => Object.assign(d, data));
    return { count: hit.length };
  },
  findFirst: async ({ where }: Row) => drafts.find((d) => matches(d, where)) ?? null,
  update: async ({ where, data }: Row) => Object.assign(drafts.find((d) => d.id === where.id)!, data),
});
fake("dmThread", {
  findMany: async ({ where }: Row) => {
    if (where.aiHandoffAt?.not === null) return thread.aiHandoffAt ? [withRels(thread)] : [];
    // Needs you, waiting: a chat nobody answered yet.
    if (where.source === "native" && where.lastDirection === "in") return matches(thread, where) ? [withRels(thread)] : [];
    return [];
  },
  findFirst: async ({ where }: Row) => (where.id === thread.id && where.dmAccount.clientId === "c1" ? withRels(thread) : null),
  // Handed off since: by the chat's own stamp.
  count: async ({ where }: Row) => Number(!!thread.aiHandoffAt && thread.aiHandoffAt > where.aiHandoffAt.gt),
  update: async ({ data }: Row) => withRels(Object.assign(thread, data)),
  aggregate: async () => ({ _sum: { unread: 3 } }),
});
fake("dmContact", { groupBy: async () => [{ stage: "engaged", _count: { _all: 4 } }], findMany: async () => [], count: async () => 12 });
fake("appSetting", {
  // A row belongs to its agency: read under another one it is not there.
  findUnique: async ({ where: { agencyId_key: id } }: Row) => (appSettings.get(id.key)?.agencyId === id.agencyId ? appSettings.get(id.key) : null),
  upsert: async ({ create }: Row) => (appSettings.set(create.key, create), create),
  deleteMany: async ({ where }: Row) => ({ count: Number(appSettings.get(where.key)?.agencyId === where.agencyId && appSettings.delete(where.key)) }),
});
// The knowledge rows. A page read through a whole-site link goes with its site, as the database's cascade does.
const kbOut = (r: Row) => ({ ...r, _count: { pages: kb.filter((p) => p.parentId === r.id).length } });
const kbFind = (where: Row) => {
  const u = where.clientId_scope_sourceUrl;
  return kb.find((r) => (u ? r.clientId === u.clientId && r.scope === u.scope && r.sourceUrl === u.sourceUrl : matches(r, where)));
};
const kbAdd = (data: Row) => {
  const row: Row = { id: id("kf"), scope: "studio", status: "processing", extractedText: "", sourceUrl: null, parentId: null, note: null, fetchedAt: null, createdAt: new Date(Date.now() + n), ...data };
  kb.push(row);
  return row;
};
fake("knowledgeFile", {
  findMany: async ({ where }: Row) => kb.filter((r) => matches(r, where)).sort((a, b) => b.createdAt - a.createdAt).map(kbOut),
  findFirst: async ({ where }: Row) => (kbFind(where) ? kbOut(kbFind(where)!) : null),
  findUnique: async ({ where }: Row) => (kbFind(where) ? kbOut(kbFind(where)!) : null),
  count: async ({ where }: Row) => kb.filter((r) => matches(r, where)).length,
  groupBy: async ({ where }: Row) => [...new Set(kb.filter((r) => matches(r, where)).map((r) => r.status))].map((status) => ({ status, _count: { _all: kb.filter((r) => r.status === status && matches(r, where)).length } })),
  create: async ({ data }: Row) => kbOut(kbAdd(data)),
  update: async ({ where, data }: Row) => kbOut(Object.assign(kbFind(where)!, data)),
  updateMany: async ({ where, data }: Row) => {
    const hit = kb.filter((r) => matches(r, where));
    hit.forEach((r) => Object.assign(r, data));
    return { count: hit.length };
  },
  upsert: async ({ where, create, update }: Row) => kbOut(kbFind(where) ? Object.assign(kbFind(where)!, update) : kbAdd(create)),
  delete: async ({ where }: Row) => ((kb = kb.filter((r) => r.id !== where.id && r.parentId !== where.id)), {}),
  deleteMany: async ({ where }: Row) => {
    const gone = kb.filter((r) => matches(r, where)).map((r) => r.id);
    kb = kb.filter((r) => !gone.includes(r.id) && !gone.includes(r.parentId));
    return { count: gone.length };
  },
});
/** How many writes each transaction held. */
const together: number[] = [];
fake("$transaction", async (writes: Promise<unknown>[]) => (together.push(writes.length), Promise.all(writes)));
fake("dmAiBrand", {
  findUnique: async ({ where }: Row) => (brandRow && brandRow.clientId === where.clientId ? brandRow : null),
  // Like Prisma: a field left undefined is not written.
  upsert: async ({ create, update }: Row) => {
    const data = Object.fromEntries(Object.entries(brandRow ? update : create).filter(([, v]) => v !== undefined));
    brandRow = { ...(brandRow ?? {}), ...data, updatedAt: new Date() };
    return brandRow;
  },
});
fake("dmMessage", { findMany: async () => [] });
fake("dmAutomationRun", { findMany: async () => [] });
fake("dmAutomation", { findMany: async () => [], count: async () => 2 });
fake("workflow", { count: async () => 3 });
let written: Array<{ stable: string; live: string; volatile: string; user: string; apiKey?: string }> = [];
// What the model answers: a whole decision. The cleaner takes the last period out of it.
const decision = (patch: Row = {}): Row => ({
  label: "business",
  action: "reply",
  handoff: "none",
  bubbles: ["We are open Sundays 9 to 5."],
  asked: false,
  quote: { slug: "", days: 0, start: "", area: "" },
  facts: { car: "", dates: "", area: "", age: "", insurance: "" },
  stage: "engaged",
  note: "",
  reason: "hours",
  ...patch,
});
let answer = decision();
const HOLDING = "Lemme check on that";
const model: Parameters<typeof setTestWriter>[0] = async (prompt, apiKey) => {
  written.push({ ...prompt, apiKey });
  return { text: JSON.stringify(answer), model: "claude-check", inputTokens: 0, cacheWriteTokens: 0, cacheReadTokens: 0, outputTokens: 0, refused: false };
};
setTestWriter(model);

// ---- the app ----
// The server's own log, kept: what is logged is asserted too (never a key).
const logs: string[] = [];
const app = Fastify({ logger: { level: "info", stream: { write: (line: string) => void logs.push(line) } } });
await app.register(jwt, { secret: env.JWT_SECRET });
await app.register(multipart);
const { ZodError } = await import("zod");
app.setErrorHandler((e, _req, reply) => reply.status(e instanceof ZodError ? 400 : 500).send({ error: e instanceof Error ? e.message : "failed" }));
const routes: { method: string; url: string }[] = [];
app.addHook("onRoute", (r) => {
  for (const method of [r.method].flat()) routes.push({ method: String(method), url: r.url });
});
await app.register(dmAiRoutes);
await app.ready();
const sign = (claims: Row) => `Bearer ${app.jwt.sign({ sub: "u1", agencyId: "A", ...claims } as never)}`;
const OWNER = sign({});
const VIEWER = sign({ role: "viewer" });
const POLLY = sign({ role: "bot", bot: "polly" });
const call = (method: string, url: string, auth?: string, payload?: unknown) =>
  app.inject({ method: method as "GET", url, payload: payload as string, headers: auth ? { authorization: auth } : {} });

// 1. Every write refuses viewers and bots, Polly included; reads are open.
const writes = routes.filter((r) => r.method !== "GET" && r.method !== "HEAD");
for (const expected of [
  "PUT /clients/:id/dm/ai/:accountId",
  "POST /clients/:id/dm/ai/kill",
  "POST /clients/:id/dm/ai/test",
  "POST /clients/:id/dm/threads/:threadId/ai",
  "POST /clients/:id/dm/threads/:threadId/ai-draft",
  "POST /clients/:id/dm/ai/drafts/:draftId/discard",
  "PUT /clients/:id/dm/ai/brand",
  "POST /clients/:id/dm/ai/brand/check",
  "POST /clients/:id/dm/ai/deploy",
  "POST /clients/:id/dm/ai/tests/run",
  "POST /clients/:id/dm/ai/drafts/:draftId/rate",
  "POST /clients/:id/dm/ai/knowledge/files",
  "POST /clients/:id/dm/ai/knowledge/links",
  "POST /clients/:id/dm/ai/knowledge/:fileId/read",
  "POST /clients/:id/dm/ai/knowledge/:fileId/accept",
  "POST /clients/:id/dm/ai/knowledge/:fileId/book",
  "PUT /clients/:id/dm/ai/knowledge/auto-learn",
  "DELETE /clients/:id/dm/ai/knowledge/:fileId",
]) {
  assert.ok(writes.some((r) => `${r.method} ${r.url}` === expected), `${expected} is registered and covered`);
}
for (const r of writes) {
  for (const [who, auth] of [["viewer", VIEWER], ["polly", POLLY]] as const) {
    const out = await call(r.method, r.url.replace(":id", "c1").replace(/:\w+/g, "sa-ig"), auth, { enabled: true, stopped: true, off: true, accountId: "sa-ig", text: "hi", accountIds: ["sa-ig"], botOff: true, url: "https://dudrents.com", whole: true, rating: "up", on: true });
    assert.equal(out.statusCode, 403, `${who} ${r.method} ${r.url} must be 403`);
  }
}
assert.equal(settings.length, 0, "nothing was saved by a refused caller");
assert.equal(brandRow, null, "no brand row from a refused caller");
assert.equal(appSettings.size, 0);
assert.deepEqual([kb.length, queued.length, written.length], [0, 0, 0], "no knowledge row, no job and no model call from a refused caller");
assert.equal((await call("GET", "/clients/c1/dm/ai", VIEWER)).statusCode, 200, "a viewer reads the page");
assert.equal((await call("GET", "/clients/c1/dm/ai")).statusCode, 401);
assert.equal((await call("GET", "/clients/c9/dm/ai", OWNER)).statusCode, 404, "another agency's client");

// 2. A new account is OFF and drafts only until a person turns it on.
let res = await call("GET", "/clients/c1/dm/ai", OWNER);
const page = res.json();
assert.equal(page.accounts.length, 3);
for (const a of page.accounts) {
  assert.equal(a.settings.enabled, false, `${a.handle} is off by default`);
  assert.equal(a.settings.mode, "drafts");
}
assert.deepEqual(page.accounts.map((a: Row) => a.canAutopilot), [true, false, false], "only Instagram through our Meta app can send on its own");
assert.deepEqual(page.accounts.map((a: Row) => a.native), [true, false, false], "and only that one can be deployed");
assert.equal(page.queue[0].why, "handoff");
assert.equal(page.queue[0].reason, "Asked about price");
assert.deepEqual([page.queue[0].label, page.queue[0].texted, page.queue[0].holdingSent], [null, null, false]);
assert.equal(page.killedAt, null);
assert.deepEqual(page.responder, {
  // The one chat here was handed off just now: it counts by its own stamp, with no AI row at all.
  today: { answered: 0, links: 0, handed: 1, followUps: 0, sent: 0 },
  budgetCents: 5000,
  tests: null,
  knowledge: { total: 0, ready: 0, reading: 0, review: 0 },
});

// 3. Autopilot only where the AI can send.
res = await call("PUT", "/clients/c1/dm/ai/sa-fb", OWNER, { enabled: true, mode: "autopilot" });
assert.equal(res.statusCode, 400);
assert.equal(res.json().reason, "autopilot_needs_native");
res = await call("PUT", "/clients/c1/dm/ai/sa-ig2", OWNER, { enabled: true, mode: "autopilot" });
assert.equal(res.statusCode, 400, "Instagram through Zernio stays drafts only");
// Nothing but Deploy turns the AI on for an Instagram account, through our Meta app or through Zernio: for those
// this route saves the settings, and switches the account off.
for (const account of ["sa-ig", "sa-ig2"]) {
  res = await call("PUT", `/clients/c1/dm/ai/${account}`, OWNER, { enabled: true });
  assert.deepEqual([res.statusCode, res.json().reason], [400, "use_deploy"], `${account} is not turned on here`);
}
assert.equal(settings.length, 0, "and nothing was saved");
// The Deploy gate is Instagram's. Messenger keeps the switch the released app gives it, stamped with when (TikTok: tiktok.check).
res = await call("PUT", "/clients/c1/dm/ai/sa-fb", OWNER, { enabled: true, instructions: "Keep it short" });
assert.equal(res.statusCode, 200, "Messenger is switched on here, as before the Responder");
assert.ok(SOCIALS[2]!.dmAccount, "a DM row was made for it");
assert.deepEqual([res.json().account.settings.enabled, res.json().account.settings.mode, settings[0]!.enabledAt instanceof Date], [true, "drafts", true], "on, drafts only, and stamped");
res = await call("PUT", "/clients/c1/dm/ai/sa-ig", OWNER, { mode: "autopilot", replyDelayMinSec: 20, replyDelayMaxSec: 90 });
assert.equal(res.statusCode, 200);
assert.equal(res.json().account.settings.mode, "autopilot");
assert.equal(res.json().account.settings.enabled, false, "a mode is not a switch");
assert.deepEqual(settings.map((s) => [s.dmAccountId === "dm-ig", !!s.enabled, !!s.enabledAt]), [[false, true, true], [true, false, false]], "no Instagram account is on");
// No order of calls to this route turns an Instagram account on, or puts one on autopilot: every run of three of
// these, from every state the route can leave, and from an account Deploy turned on that a person set back to drafts.
const settingsKept = settings;
const moves: Row[] = [{ enabled: true }, { mode: "autopilot" }, { enabled: true, mode: "autopilot" }, { enabled: false }, { mode: "drafts" }, { enabled: false, mode: "autopilot" }];
for (const [account, dmAccountId] of [["sa-ig", "dm-ig"], ["sa-ig2", "dm-z"]] as const) {
  for (const start of [null, { enabled: false, mode: "drafts" }, { enabled: false, mode: "autopilot" }, { enabled: true, mode: "drafts" }] as Array<Row | null>) {
    for (const a of moves) {
      for (const b of moves) {
        for (const c of moves) {
          settings = start ? [{ dmAccountId, ...start }] : [];
          for (const patch of [a, b, c]) {
            await call("PUT", `/clients/c1/dm/ai/${account}`, OWNER, patch);
            const row = settings.find((s) => s.dmAccountId === dmAccountId);
            // Never on where it was off, and never answering on its own.
            assert.ok(!(row?.enabled && (!start?.enabled || row.mode === "autopilot")), `${account} from ${JSON.stringify(start)} through ${JSON.stringify([a, b, c])}: ${JSON.stringify(row)}`);
          }
        }
      }
    }
  }
}
settings = settingsKept;
// The row as Deploy leaves the Instagram account (step 13 goes through Deploy itself).
settings.find((s) => s.dmAccountId === "dm-ig")!.enabled = true;
assert.equal((await call("PUT", "/clients/c1/dm/ai/sa-ig", OWNER, { enabled: true })).statusCode, 200, "saving an account that is already on");
assert.equal((await call("PUT", "/clients/c1/dm/ai/sa-ig", OWNER, { replyDelayMaxSec: 900 })).statusCode, 400, "the wait is capped at 5 minutes");
assert.equal((await call("PUT", "/clients/c1/dm/ai/sa-ig", OWNER, { replyDelayMinSec: 120 })).statusCode, 400, "min above the saved max");
// Back to drafts: a queued reply or holding line stays a draft for a person. A queued follow-up or thanks is dropped (C21).
drafts = ["reply", "handoff", "follow1", "thanks"].map((kind, i) => ({ id: `d1${i}`, kind, dmAccountId: "dm-ig", threadId: "t1", status: "queued", sendAt: new Date(), costCents: 3, reason: kind === "reply" ? "Answered from the ebook" : null }));
res = await call("PUT", "/clients/c1/dm/ai/sa-ig", OWNER, { mode: "drafts" });
assert.equal(res.statusCode, 200);
assert.deepEqual(drafts.slice(0, 2).map((d) => d.reason), ["Answered from the ebook. Autopilot was turned off: left as a draft", "Autopilot was turned off: left as a draft"], "a used up free answer still counts when a person sends it");
assert.deepEqual(drafts.map((d) => d.status), ["draft", "draft", "discarded", "discarded"]);
assert.ok(drafts.every((d) => d.sendAt === null));
// And back to answering on its own is Deploy's too: the key or the alert address may have gone while it wrote drafts.
res = await call("PUT", "/clients/c1/dm/ai/sa-ig", OWNER, { mode: "autopilot" });
assert.deepEqual([res.statusCode, res.json().reason, settings.find((s) => s.dmAccountId === "dm-ig")!.mode], [400, "use_deploy", "drafts"], "an account that is on does not go back to autopilot here");

// 4. The kill switch.
res = await call("POST", "/clients/c1/dm/ai/kill", OWNER, { stopped: true });
assert.ok(res.json().killedAt);
assert.ok((await call("GET", "/clients/c1/dm/ai", OWNER)).json().killedAt);
res = await call("POST", "/clients/c1/dm/ai/kill", OWNER, { stopped: false });
assert.equal(res.json().killedAt, null);

// 5. Try a test message: the decision a real chat would get, unsent. A handoff rule goes through the model
// too, and comes back as a handoff with its code and the holding line, never with what the model wrote as a reply.
const tried = (r: { json(): Row }) => {
  const { action, label, handoff, asked, bubbles, reason } = r.json();
  return { action, label, handoff, asked, bubbles, reason };
};
res = await call("POST", "/clients/c1/dm/ai/test", OWNER, { accountId: "sa-ig", text: "Can I get a refund?" });
assert.deepEqual(tried(res), { action: "handoff", label: "business", handoff: "complaint", asked: false, bubbles: [HOLDING], reason: "Asked about a refund" });
assert.equal(res.json().rule, true, "one of the team's handoff rules decided it, and the screen is told so");
assert.equal(written.length, 1);
assert.match(written[0]!.volatile, /^About this turn: Asked about a refund\. A person takes over this chat: choose "handoff"\.$/m);
res = await call("POST", "/clients/c1/dm/ai/test", OWNER, { accountId: "sa-ig", text: "Are you open on Sundays?" });
// A test message counts as the start of a chat: the automated-assistant line (on by default) comes first.
const DISCLOSURE = "Hi, you are chatting with Sample Client's automated assistant. Ask for a real person anytime.";
assert.deepEqual(tried(res), { action: "reply", label: "business", handoff: "none", asked: false, bubbles: [`${DISCLOSURE}\nWe are open Sundays 9 to 5`], reason: "hours" });
assert.equal(res.json().rule, false, "no rule matched");
assert.equal(res.json().sources, undefined, "no live sources yet");
assert.match(written[1]!.stable, /^You answer Instagram direct messages for Sample Client\. You are an AI assistant for Sample Client\.$/m);
assert.match(written[1]!.user, /^Person: Test\n\nConversation so far \(oldest first\):\nTHEM: Are you open on Sundays\?\n/);
// Earlier lines of the same chat (C15) reach the model in front of the test message; a line that is not one is refused.
answer = decision({ label: "booking", bubbles: ["Which day works for you?"], asked: true });
res = await call("POST", "/clients/c1/dm/ai/test", OWNER, { accountId: "sa-ig", text: "When is it free?", lines: [{ direction: "in", text: "Do you have the Escalade?" }, { direction: "out", text: "Yes we do" }] });
assert.deepEqual(tried(res), { action: "reply", label: "booking", handoff: "none", asked: true, bubbles: [`${DISCLOSURE}\nWhich day works for you?`], reason: "hours" });
assert.match(written[2]!.user, /\nTHEM: Do you have the Escalade\?\nYOU: Yes we do\nTHEM: When is it free\?\n/);
assert.equal((await call("POST", "/clients/c1/dm/ai/test", OWNER, { accountId: "sa-ig", text: "hi", lines: [{ direction: "up", text: "x" }] })).statusCode, 400);
assert.equal(written.length, 3);
// A label the AI does not answer under silences a chat of the account connected through our Meta app only (C9):
// the test message is told which kind of account it is, the way the worker tells a real chat.
answer = decision({ label: "spam" });
res = await call("POST", "/clients/c1/dm/ai/test", OWNER, { accountId: "sa-ig", text: "Grow your page fast" });
assert.deepEqual([res.json().action, res.json().bubbles], ["ignore", []], "the native account stays silent");
res = await call("POST", "/clients/c1/dm/ai/test", OWNER, { accountId: "sa-ig2", text: "Grow your page fast" });
assert.deepEqual([res.json().action, res.json().label, res.json().bubbles.at(-1)], ["reply", "spam", `${DISCLOSURE}\nWe are open Sundays 9 to 5`], "an account through Zernio is not silenced by a label");
// A model error reaches the screen as one plain sentence (core): never the SDK's JSON, a request id or a key.
const sdkError = (status: number, type: string, message: string) =>
  Object.assign(new Error(`${status} {"type":"error","error":{"type":"${type}","message":"${message}"},"request_id":"req_011CSECRETID"} ${process.env.ANTHROPIC_API_KEY}`), { status, error: { error: { type, message } } });
setTestWriter(async () => {
  throw sdkError(529, "overloaded_error", "Overloaded");
});
res = await call("POST", "/clients/c1/dm/ai/test", OWNER, { accountId: "sa-ig", text: "Are you open on Sundays?" });
assert.deepEqual([res.statusCode, res.json()], [502, { error: DM_AI_ERROR_TEXT.busy }], "the sentence alone");
setTestWriter(model);
written = written.slice(0, 3);
answer = decision();

// 6. The per-chat switch and Let the AI answer again.
res = await call("POST", "/clients/c1/dm/threads/t1/ai", OWNER, { off: true });
assert.equal(res.json().thread.ai.off, true);
thread.aiAlertAt = new Date();
res = await call("POST", "/clients/c1/dm/threads/t1/ai", OWNER, { resume: true });
assert.deepEqual(res.json().thread.ai, { off: false, handoffAt: null, handoffReason: null, pausedUntil: null });
assert.equal(thread.aiAlertAt, null, "the next handoff texts the owner again");
assert.equal((await call("POST", "/clients/c1/dm/threads/t9/ai", OWNER, { off: true })).statusCode, 404);
// A draft on request is written for an account the AI is off for too (DESIGN 4.6: before the account is
// connected through Instagram, nothing else can switch it on). The worker writes it, a person sends it, and the account stays off.
settings.find((s) => s.dmAccountId === "dm-ig")!.enabled = false;
res = await call("POST", "/clients/c1/dm/threads/t1/ai-draft", OWNER);
assert.deepEqual([res.statusCode, res.json()], [202, { queued: true }]);
assert.deepEqual(queued.map((q) => [q.queue, q.data.kind, q.data.threadId]), [["dm", "ai-draft", "t1"]]);
assert.equal(settings.find((s) => s.dmAccountId === "dm-ig")!.enabled, false, "asking for a draft turns nothing on");
queued.length = 0;
// Discard.
drafts = [{ id: "d2", dmAccountId: "dm-ig", threadId: "t1", status: "draft" }];
assert.equal((await call("POST", "/clients/c1/dm/ai/drafts/d2/discard", OWNER)).statusCode, 200);
assert.equal(drafts[0]!.status, "discarded");
// The holding line of a handoff that went out is a sent row, yet the chat was handed off, not answered.
drafts = [
  { id: "d3", dmAccountId: "dm-ig", threadId: "t1", createdAt: new Date(Date.now() - 60_000), status: "sent", sentHow: "auto", kind: "handoff", costCents: 1 },
  { id: "d4", dmAccountId: "dm-ig", threadId: "t2", createdAt: new Date(Date.now() - 60_000), status: "sent", sentHow: "auto", kind: "reply", costCents: 1 },
];
const held = (await call("GET", "/clients/c1/dm/ai", OWNER)).json().stats;
assert.deepEqual([held.handedOff, held.answered, held.autoSent, held.drafts], [1, 1, 1, 1], "a holding line counts as handed off, not as an answer");
const heldAi = (await call("GET", "/clients/c1/dm/metrics?range=7", OWNER)).json().ai;
assert.deepEqual([heldAi.handedOff, heldAi.autoSent, heldAi.drafts], [1, 1, 1], "and the same in Measure");
drafts = [];

// 7. Metrics and the rail summary.
res = await call("GET", "/clients/c1/dm/metrics?range=30", VIEWER);
assert.equal(res.statusCode, 200);
const m = res.json();
assert.equal(m.range, "30");
assert.equal(m.empty, true, "no rows, the empty state");
assert.equal(m.chart.days, 30);
assert.equal(m.accounts.length, 3);
assert.equal(m.partial, true, "Zernio accounts make the message counts partial");
assert.equal((await call("GET", "/clients/c1/dm/metrics?range=bogus", OWNER)).json().range, "7", "an unknown range reads as 7 days");
res = await call("GET", "/clients/c1/dm/summary", VIEWER);
assert.deepEqual(res.json(), { unread: 3, liveAutomations: 2, contacts: 12, ai: { on: 1, autopilot: 0 }, autoPost: { tone: "off", label: "Off" }, fanoutRules: 3 });

// 8. The brand: live sources, keys encrypted and never sent back, Check sources, Try a test message.
clearDmKnowledgeCache();
const FLEET = "https://dudrents.biz/api/bot/fleet-availability";
const PROMOS = "https://dudrents.biz/api/bot/knowledge/promos";
const SOURCE_KEY = "bot-key-SECRET-5678";
const CLAUDE_KEY = "sk-ant-brand-SECRET-abcdefghijklmnop";
const fetched: Array<{ url: string; auth: string | null }> = [];
// The website's text alerts: every try is kept, and the check says what the website answers. The good answer is the dry run's.
const alertTries: Array<{ url: string; method: string; auth: string | null; type: string | null; redirect: string | undefined; body: Row }> = [];
const dryRunOk = () => new Response(JSON.stringify({ ok: true, dryRun: true }), { status: 200, headers: { "content-type": "application/json" } });
let alertAnswer: () => Response = dryRunOk;
// Claude itself, behind the real SDK: the calls on a key, and the error a key answers with.
const claudeCalls: Array<{ key: string | null; body: Row }> = [];
let claudeErrors: Record<string, [number, string, string]> = {};
globalThis.fetch = (async (input: string | URL, init?: RequestInit) => {
  const url = String(input);
  if (url.includes("/api/bot/alerts/handoff")) {
    const h = new Headers(init?.headers);
    alertTries.push({ url, method: init?.method ?? "GET", auth: h.get("authorization"), type: h.get("content-type"), redirect: init?.redirect, body: JSON.parse(String(init?.body ?? "{}")) });
    return alertAnswer();
  }
  if (url.endsWith("/v1/messages")) {
    const key = new Headers(init?.headers).get("x-api-key");
    claudeCalls.push({ key, body: JSON.parse(String(init?.body)) });
    const [status, type, message] = claudeErrors[key ?? ""] ?? [200, "", ""];
    const body = status === 200 ? { id: "msg_1", type: "message", role: "assistant", content: [], stop_reason: "max_tokens", usage: { input_tokens: 9, output_tokens: 16 } } : { type: "error", error: { type, message }, request_id: "req_011CSECRETID" };
    return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  }
  fetched.push({ url, auth: new Headers(init?.headers).get("authorization") });
  if (url === FLEET) return new Response(JSON.stringify({ url: "https://dudrents.com/fleet", days: 30, cars: [{ slug: "urus", name: "Urus", dailyRate: 899, status: { label: "Available now" }, openDates: [], bookingUrl: "https://dudrents.com/fleet/urus" }, {}, {}] }), { status: 200, headers: { "content-type": "application/json" } });
  if (url === PROMOS) return new Response("boom", { status: 500 });
  if (url === `${new URL(FLEET).origin}/api/bot/quote?slug=urus&days=1`) return new Response(JSON.stringify({ slug: "urus", days: 1, dailyRate: 899, total: 899, deposit: 1500, delivery: [{ area: "Miami-Dade", fee: 150 }], available: null }), { status: 200, headers: { "content-type": "application/json" } });
  throw new Error(`unexpected fetch ${url}`);
}) as typeof fetch;
res = await call("GET", "/clients/c1/dm/ai", OWNER);
assert.deepEqual(res.json().brand, { sources: [], sourceHeader: "Authorization", hasSourceKey: false, sourceKeyLast4: null, contactEmail: null, disclose: true, discloseText: "", hasAnthropicKey: false, anthropicKeyLast4: null, hasBackupKey: false, backupKeyLast4: null, updatedAt: null }, "no row: the defaults");
assert.equal(res.json().configured, true);
res = await call("PUT", "/clients/c1/dm/ai/brand", OWNER, {
  sources: [{ kind: "fleet", url: FLEET }, { kind: "promos", url: PROMOS }],
  sourceKey: SOURCE_KEY,
  contactEmail: "team@sample.test",
  anthropicKey: CLAUDE_KEY,
});
assert.equal(res.statusCode, 200);
const saved = res.json().brand;
assert.equal(saved.hasSourceKey, true);
assert.equal(saved.sourceKeyLast4, "5678");
assert.equal(saved.hasAnthropicKey, true);
assert.equal(saved.anthropicKeyLast4, "mnop");
assert.equal(saved.sources.length, 2);
assert.ok(brandRow!.sourceKeyEnc.startsWith("v1.") && !brandRow!.sourceKeyEnc.includes(SOURCE_KEY), "the source key is stored encrypted");
assert.equal(decryptSecret(brandRow!.anthropicKeyEnc), CLAUDE_KEY, "the Claude key is stored encrypted");
for (const secret of [SOURCE_KEY, CLAUDE_KEY, brandRow!.sourceKeyEnc, brandRow!.anthropicKeyEnc]) {
  assert.ok(!res.body.includes(secret), "the view never holds a key or its ciphertext");
}
const blobBefore = brandRow!.sourceKeyEnc;
res = await call("PUT", "/clients/c1/dm/ai/brand", OWNER, { discloseText: "Automated assistant here." });
assert.equal(res.statusCode, 200);
assert.equal(brandRow!.sourceKeyEnc, blobBefore, "a key left out is kept");
// The source key belongs to the sites it was saved for.
res = await call("PUT", "/clients/c1/dm/ai/brand", OWNER, { sources: [{ kind: "fleet", url: FLEET }] });
assert.equal(res.json().brand.hasSourceKey, true, "same site: the key stays");
res = await call("PUT", "/clients/c1/dm/ai/brand", OWNER, { sources: [{ kind: "fleet", url: FLEET }, { kind: "page", url: "https://elsewhere.example/info.json" }] });
assert.equal(res.json().brand.hasSourceKey, true, "a web page source never gets the key, so it can stay");
res = await call("PUT", "/clients/c1/dm/ai/brand", OWNER, { sources: [{ kind: "fleet", url: FLEET }, { kind: "promos", url: "https://attacker.example/promos" }] });
assert.equal(res.json().brand.hasSourceKey, false, "a source on a new site drops the key until it is pasted again");
res = await call("PUT", "/clients/c1/dm/ai/brand", OWNER, { sources: [{ kind: "fleet", url: FLEET }, { kind: "promos", url: PROMOS }], sourceKey: SOURCE_KEY });
assert.equal(res.json().brand.hasSourceKey, true);
// In two saves the same: a web page source does not make its site one the key was saved for. Turning that page
// into a live source, which is read with the key, drops the key too.
res = await call("PUT", "/clients/c1/dm/ai/brand", OWNER, { sources: [{ kind: "fleet", url: FLEET }, { kind: "page", url: "https://attacker.example/promos" }] });
assert.equal(res.json().brand.hasSourceKey, true);
res = await call("PUT", "/clients/c1/dm/ai/brand", OWNER, { sources: [{ kind: "fleet", url: FLEET }, { kind: "promos", url: "https://attacker.example/promos" }] });
assert.equal(res.json().brand.hasSourceKey, false, "the key never goes to a site that was only ever a web page source");
res = await call("PUT", "/clients/c1/dm/ai/brand", OWNER, { sources: [{ kind: "fleet", url: FLEET }, { kind: "promos", url: PROMOS }], sourceKey: SOURCE_KEY });
assert.equal(res.json().brand.hasSourceKey, true);
// On the private site (bookings, customers and the ledger live there) a source is one of the public feeds or the
// address for text alerts, whatever the pasted key could open. Any other path is refused, for every kind of source.
const sourcesBefore = JSON.stringify(brandRow!.sources);
for (const [kind, url] of [["fleet", "https://dudrents.biz/api/bot/bookings"], ["promos", "https://dudrents.biz/api/admin/ledger"], ["page", "https://www.dudrents.biz/admin"], ["alert", "https://dudrents.biz/api/bot/customers"], ["fleet", "https://dudrents.biz/api/bot/fleet-availability/../bookings"]]) {
  res = await call("PUT", "/clients/c1/dm/ai/brand", OWNER, { sources: [{ kind: "fleet", url: FLEET }, { kind, url }] });
  assert.deepEqual([res.statusCode, res.json().reason], [400, "private_path"], url);
}
assert.equal(JSON.stringify(brandRow!.sources), sourcesBefore, "and none of them was saved");
assert.equal((await call("PUT", "/clients/c1/dm/ai/brand", OWNER, { sources: [{ kind: "fleet", url: "http://dudrents.biz/x" }] })).statusCode, 400, "https only");
// A source link is typed by a person and called by the server: its site must be on the public internet, the address for text alerts too.
const savedSources = JSON.stringify(brandRow!.sources);
for (const [kind, url] of [["fleet", "https://intranet.example/api/fleet"], ["promos", "https://mixed.example/promos"], ["alert", "https://10.0.0.7/alerts"], ["page", "https://[::1]/info.json"], ["fleet", "https://nowhere.example/fleet"]]) {
  res = await call("PUT", "/clients/c1/dm/ai/brand", OWNER, { sources: [{ kind: "fleet", url: FLEET }, { kind, url }] });
  assert.deepEqual([res.statusCode, res.json().reason], [400, "private_source"], url);
}
assert.equal(JSON.stringify(brandRow!.sources), savedSources, "and none of them was saved");
// A name can move: it is looked up again before every call, and a source that now points inside the network is not called.
DNS["dudrents.biz"] = ["10.0.0.7"];
clearDmKnowledgeCache();
const callsBefore = fetched.length;
res = await call("POST", "/clients/c1/dm/ai/brand/check", OWNER);
assert.deepEqual(res.json().results.map((r: Row) => [r.kind, r.ok, r.error]), [["fleet", false, "could not connect"], ["promos", false, "could not connect"]]);
res = await call("POST", "/clients/c1/dm/ai/test", OWNER, { accountId: "sa-ig", text: "Are you open on Sundays?" });
assert.deepEqual(res.json().sources.map((x: Row) => x.ok), [false, false], "a test message does not call it either");
assert.equal(fetched.length, callsBefore, "nothing was fetched inside the network");
DNS["dudrents.biz"] = ["203.0.114.11"];
clearDmKnowledgeCache();
// One list of private ranges, core's isPublicIp, and one list of the sites never read, in @toreroflow/db (the
// worker reads the same one): this side keeps none of its own to drift.
const linkSource = readFileSync(new URL("./knowledgeLink.ts", import.meta.url), "utf8");
assert.doesNotMatch(linkSource, /BlockList|KB_NEVER_HOSTS\s*(?::[^=]*)?=|dudrents/);
assert.match(linkSource, /import \{ KB_NEVER_HOSTS \} from "@toreroflow\/db"/);
assert.equal((await call("PUT", "/clients/c1/dm/ai/brand", OWNER, { anthropicKey: "not-a-claude-key" })).statusCode, 400);
assert.equal((await call("PUT", "/clients/c9/dm/ai/brand", OWNER, { contactEmail: null })).statusCode, 404, "another agency's client");
res = await call("GET", "/clients/c1/dm/ai", VIEWER);
assert.equal(res.json().brand.contactEmail, "team@sample.test");
for (const secret of [SOURCE_KEY, CLAUDE_KEY, brandRow!.sourceKeyEnc, brandRow!.anthropicKeyEnc]) assert.ok(!res.body.includes(secret), "the page never holds a key");
// configured: the agency key, or the brand's own.
Object.assign(env, { ANTHROPIC_API_KEY: "" });
assert.equal((await call("GET", "/clients/c1/dm/ai", OWNER)).json().configured, true, "the brand's key is enough");
// Check sources: per source, fresh, never the data or a key.
res = await call("POST", "/clients/c1/dm/ai/brand/check", OWNER);
assert.equal(res.statusCode, 200);
assert.deepEqual(res.json().results, [
  { kind: "fleet", label: "Fleet and availability", url: FLEET, ok: true, error: null, count: 3 },
  { kind: "promos", label: "Specials and promo codes", url: PROMOS, ok: false, error: "HTTP 500", count: null },
]);
assert.ok(!res.body.includes("dailyRate") && !res.body.includes(SOURCE_KEY), "no data, no key");
assert.equal(fetched.at(-1)!.auth, `Bearer ${SOURCE_KEY}`);
const before = fetched.length;
await call("POST", "/clients/c1/dm/ai/brand/check", OWNER);
assert.equal(fetched.length, before + 4, "Check sources always reads fresh: the fleet and its delivery fees, and the source that answers 500 twice");
// 8b. The backup Claude key: a setting of its own, encrypted, never sent back, and never the same key as the first one.
const BACKUP_KEY = "sk-ant-backup-SECRET-abcdefghijk9876";
const BACKUP_ROW = "dm_ai_backup_key:c1";
const putBrand = (body: Row) => call("PUT", "/clients/c1/dm/ai/brand", OWNER, body);
const backupBlob = (): string | undefined => appSettings.get(BACKUP_ROW)?.value.enc;
const keysNow = () => [decryptSecret(brandRow!.anthropicKeyEnc), backupBlob() ? decryptSecret(backupBlob()!) : null];
res = await putBrand({ backupKey: BACKUP_KEY });
assert.deepEqual([res.statusCode, res.json().brand.hasBackupKey, res.json().brand.backupKeyLast4, res.json().brand.anthropicKeyLast4], [200, true, "9876", "mnop"]);
assert.ok(backupBlob()!.startsWith("v1."), "stored encrypted");
assert.deepEqual(keysNow(), [CLAUDE_KEY, BACKUP_KEY]);
for (const body of [res.body, (await call("GET", "/clients/c1/dm/ai", VIEWER)).body]) assert.ok(body.includes('"hasBackupKey":true') && !body.includes(BACKUP_KEY) && !body.includes(backupBlob()!), "never the key or its ciphertext");
await putBrand({ contactEmail: "team@sample.test" });
assert.deepEqual(keysNow(), [CLAUDE_KEY, BACKUP_KEY], "a key left out is kept");
assert.equal((await putBrand({ backupKey: "not-a-claude-key" })).statusCode, 400);
for (const body of [{ backupKey: CLAUDE_KEY }, { anthropicKey: BACKUP_KEY }, { anthropicKey: `${CLAUDE_KEY}2`, backupKey: `${CLAUDE_KEY}2` }]) {
  res = await putBrand(body);
  assert.deepEqual([res.statusCode, res.json().reason], [400, "same_key"], "the same key twice, whichever of the two is new");
  assert.ok(!res.body.includes("sk-ant-"));
}
assert.deepEqual(keysNow(), [CLAUDE_KEY, BACKUP_KEY], "and nothing was saved");
// A brand with no key of its own writes on the server's, so that one is no backup either. With its own key it is.
const AGENCY_KEY = "sk-ant-agency-SECRET-abcdefghijk5432";
Object.assign(env, { ANTHROPIC_API_KEY: AGENCY_KEY });
assert.equal((await putBrand({ backupKey: AGENCY_KEY })).statusCode, 200);
await putBrand({ anthropicKey: null, backupKey: null });
assert.equal((await putBrand({ backupKey: AGENCY_KEY })).json().reason, "same_key");
Object.assign(env, { ANTHROPIC_API_KEY: "" });
await putBrand({ anthropicKey: CLAUDE_KEY, backupKey: BACKUP_KEY });
together.length = 0;
assert.equal((await putBrand({ anthropicKey: BACKUP_KEY, backupKey: CLAUDE_KEY })).statusCode, 200, "the two may change places");
assert.deepEqual([keysNow(), together], [[BACKUP_KEY, CLAUDE_KEY], [2]], "in one transaction: no half save can lose a key");
assert.equal((await putBrand({ anthropicKey: CLAUDE_KEY, backupKey: BACKUP_KEY })).statusCode, 200);
// The setup screen's check (no body) never asks Claude and has no row for a key, whatever is saved.
for (const body of [undefined, {}, { keys: false }]) {
  res = await call("POST", "/clients/c1/dm/ai/brand/check", OWNER, body);
  assert.deepEqual([res.json().results.map((r: Row) => r.kind), claudeCalls.length], [["fleet", "promos"], 0]);
}
assert.equal((await call("POST", "/clients/c1/dm/ai/brand/check", OWNER, { keys: "yes" })).statusCode, 400);
// With keys: one tiny message on each saved key, and a row that says which one works.
const keyRows = async (): Promise<Row[]> => {
  claudeCalls.length = 0;
  res = await call("POST", "/clients/c1/dm/ai/brand/check", OWNER, { keys: true });
  assert.equal(res.statusCode, 200);
  assert.ok(!/sk-ant-|req_011|v1\./.test(res.body), "no key, no words of Claude's");
  return res.json().results.filter((r: Row) => /key/.test(r.kind));
};
const works = { url: "", ok: true, error: null, count: null };
assert.deepEqual(await keyRows(), [{ kind: "key", label: "Claude API key", ...works }, { kind: "backup_key", label: "Backup Claude API key", ...works }]);
assert.deepEqual(claudeCalls.map((c) => [c.key, c.body.model, c.body.max_tokens]), [[CLAUDE_KEY, env.DM_AI_MODEL, 16], [BACKUP_KEY, env.DM_AI_MODEL, 16]]);
claudeErrors = { [CLAUDE_KEY]: [400, "invalid_request_error", "Your credit balance is too low to access the API"], [BACKUP_KEY]: [401, "authentication_error", `invalid x-api-key ${BACKUP_KEY}`] };
assert.deepEqual((await keyRows()).map((r) => [r.kind, r.ok, r.error]), [["key", false, DM_AI_ERROR_TEXT.billing], ["backup_key", false, DM_AI_ERROR_TEXT.key]]);
claudeErrors = {};
// Try a test message runs on the backup too when the first key is out.
setTestWriter(async (prompt, apiKey) => {
  if (apiKey === CLAUDE_KEY) throw sdkError(400, "invalid_request_error", "Your credit balance is too low to access the API");
  return model(prompt, apiKey);
});
written = [];
res = await call("POST", "/clients/c1/dm/ai/test", OWNER, { accountId: "sa-ig", text: "Are you open on Sundays?" });
setTestWriter(model);
assert.deepEqual([res.statusCode, written.length], [200, 1]);
// One that is saved but cannot be read says so, with no call. Removing it is always allowed.
appSettings.get(BACKUP_ROW)!.value.enc = "not-a-key-blob";
assert.deepEqual((await keyRows()).map((r) => r.ok), [true, false]);
assert.deepEqual(claudeCalls.map((c) => c.key), [CLAUDE_KEY]);
res = await putBrand({ backupKey: null });
assert.deepEqual([res.statusCode, res.json().brand.hasBackupKey, appSettings.has(BACKUP_ROW)], [200, false, false]);
assert.deepEqual((await keyRows()).map((r) => r.kind), ["key"]);
// Try a test message: an opt-out stops it before the model.
written = [];
res = await call("POST", "/clients/c1/dm/ai/test", OWNER, { accountId: "sa-ig", text: "STOP" });
assert.deepEqual({ ...tried(res), optOut: res.json().optOut }, { action: "ignore", label: null, handoff: "none", asked: false, bubbles: [], reason: "They asked not to be messaged", optOut: true });
assert.equal(written.length, 0, "an opt-out never reaches the model");
// A source it depends on is down: read once more (a failed read is not cached), then a person takes over.
const promoReads = () => fetched.filter((f) => f.url === PROMOS).length;
const readsBefore = promoReads();
res = await call("POST", "/clients/c1/dm/ai/test", OWNER, { accountId: "sa-ig", text: "Any specials this weekend?" });
assert.equal(promoReads() - readsBefore, 2);
assert.deepEqual(tried(res), { action: "handoff", label: "business", handoff: "site_down", asked: false, bubbles: [HOLDING], reason: "Specials and promo codes could not be read just now, so the team should answer" });
assert.deepEqual(res.json().sources, [
  { kind: "fleet", label: "Fleet and availability", ok: true },
  { kind: "promos", label: "Specials and promo codes", ok: false },
]);
assert.equal(written.length, 1);
// Otherwise the model, with the live sources, on the brand's key, the brand's own line first.
res = await call("POST", "/clients/c1/dm/ai/test", OWNER, { accountId: "sa-ig", text: "What are your hours?" });
assert.equal(res.statusCode, 200);
assert.deepEqual(res.json().bubbles, ["Automated assistant here.\nWe are open Sundays 9 to 5"]);
assert.equal(res.json().sources.length, 2);
assert.equal(written[1]!.apiKey, CLAUDE_KEY, "written on the brand's key");
assert.match(written[1]!.live, /LIVE SOURCE: Fleet and availability \(from https:\/\/dudrents\.com\/fleet\)/);
assert.match(written[1]!.volatile, /These live sources could not be read just now: Specials and promo codes\./);
assert.match(written[1]!.stable, /give exactly team@sample\.test\.$/m);
// A saved Claude key that cannot be read (C33): the test says so, and the server's key is never used in its place.
const goodKey = brandRow!.anthropicKeyEnc;
brandRow!.anthropicKeyEnc = "not-a-key-blob";
Object.assign(env, { ANTHROPIC_API_KEY: "sk-check" });
res = await call("POST", "/clients/c1/dm/ai/test", OWNER, { accountId: "sa-ig", text: "What are your hours?" });
assert.deepEqual([res.statusCode, res.json().reason], [503, "ai_key_unreadable"]);
assert.equal(written.length, 2, "the model is not asked on the server's key");
brandRow!.anthropicKeyEnc = goodKey;
Object.assign(env, { ANTHROPIC_API_KEY: "" });
// No key anywhere: the AI cannot write.
await call("PUT", "/clients/c1/dm/ai/brand", OWNER, { anthropicKey: null });
assert.equal(brandRow!.anthropicKeyEnc, null, "null removes the key");
assert.equal((await call("GET", "/clients/c1/dm/ai", OWNER)).json().configured, false);
assert.equal((await call("POST", "/clients/c1/dm/ai/test", OWNER, { accountId: "sa-ig", text: "hi" })).json().reason, "ai_not_configured");
settings.find((s) => s.dmAccountId === "dm-ig")!.enabled = true;
assert.equal((await call("POST", "/clients/c1/dm/threads/t1/ai-draft", OWNER)).statusCode, 503);
// Only a backup key: it writes, through the real writer, which has no first key to try.
await putBrand({ backupKey: BACKUP_KEY });
assert.equal((await call("GET", "/clients/c1/dm/ai", OWNER)).json().configured, true);
setTestWriter(dmAiWriter(Anthropic, env));
claudeCalls.length = 0;
assert.equal((await call("POST", "/clients/c1/dm/ai/test", OWNER, { accountId: "sa-ig", text: "What are your hours?" })).statusCode, 200);
assert.deepEqual(claudeCalls.map((c) => c.key), [BACKUP_KEY]);
setTestWriter(model);
assert.equal((await call("POST", "/clients/c1/dm/threads/t1/ai-draft", OWNER)).statusCode, 202);
queued.pop();
await putBrand({ backupKey: null });
Object.assign(env, { ANTHROPIC_API_KEY: "sk-check" });
clearDmKnowledgeCache();

// 9. The brand's Claude key cannot be taken away under an account that answers on its own (C33), and a brand has one address for text alerts.
const ALERT = "https://dudrents.biz/api/bot/alerts/handoff";
const igRow = settings.find((s) => s.dmAccountId === "dm-ig")!;
// The saved brand row as it is now (the asserts above narrowed what the compiler thinks it holds).
const savedBrand = () => brandRow as unknown as Row;
await call("PUT", "/clients/c1/dm/ai/brand", OWNER, { anthropicKey: CLAUDE_KEY });
igRow.mode = "autopilot";
res = await call("PUT", "/clients/c1/dm/ai/brand", OWNER, { anthropicKey: null });
assert.deepEqual([res.statusCode, res.json().reason], [400, "key_in_use"]);
assert.equal(decryptSecret(savedBrand().anthropicKeyEnc), CLAUDE_KEY, "the key is still saved");
// The backup key may go at any time, also under that account.
await putBrand({ backupKey: BACKUP_KEY });
assert.deepEqual([(await putBrand({ backupKey: null })).statusCode, appSettings.has(BACKUP_ROW)], [200, false]);
res = await call("PUT", "/clients/c1/dm/ai/brand", OWNER, { sources: [{ kind: "fleet", url: FLEET }, { kind: "alert", url: ALERT }, { kind: "alert", url: `${ALERT}2` }] });
assert.deepEqual([res.statusCode, res.json().reason], [400, "one_alert"]);
// The address for text alerts is the same as the key: Deploy asked for it, so it stays while an account answers on its own.
const withAlert = [{ kind: "fleet", url: FLEET }, { kind: "promos", url: PROMOS }, { kind: "alert", url: ALERT }];
assert.equal((await call("PUT", "/clients/c1/dm/ai/brand", OWNER, { sources: withAlert })).statusCode, 200);
res = await call("PUT", "/clients/c1/dm/ai/brand", OWNER, { sources: withAlert.slice(0, 2) });
assert.deepEqual([res.statusCode, res.json().reason], [400, "alert_in_use"]);
assert.ok(savedBrand().sources.some((s: Row) => s.kind === "alert"), "the address is still saved");
// Check sources tries the address for text alerts too: the request a handoff makes, as a dry run, so no text is
// sent. It names one of the brand's Instagram accounts by its handle, lower case, no @, and carries the website key.
(dmIg as Row).username = "@Sample.Handle";
const CHECK = "/clients/c1/dm/ai/brand/check";
const alertRow = async () => (await call("POST", CHECK, OWNER)).json().results.find((r: Row) => r.kind === "alert");
res = await call("POST", CHECK, OWNER);
assert.deepEqual(res.json().results.map((r: Row) => r.kind), ["fleet", "promos", "alert"]);
assert.deepEqual(res.json().results[2], { kind: "alert", label: "Owner text alerts", url: ALERT, ok: true, error: null, count: null });
assert.deepEqual(alertTries, [{ url: `${ALERT}?dryRun=1`, method: "POST", auth: `Bearer ${SOURCE_KEY}`, type: "application/json", redirect: "manual", body: { account: "sample.handle", leadType: "business", reason: "other" } }]);
assert.ok(!res.body.includes(SOURCE_KEY), "no key in the answer");
// The number typed in the app goes with the test, so a website that does not take it says so before launch. Saved however it was typed.
const noNumber = savedBrand().sources;
res = await call("PUT", "/clients/c1/dm/ai/brand", OWNER, { sources: noNumber.map((s: Row) => (s.kind === "alert" ? { ...s, to: "(561) 555-0100" } : s)) });
assert.deepEqual(res.json().brand.sources.find((s: Row) => s.kind === "alert"), { kind: "alert", url: ALERT, to: "+15615550100" });
assert.equal((await alertRow()).ok, true);
assert.deepEqual(alertTries.at(-1)!.body, { account: "sample.handle", leadType: "business", reason: "other", to: "+15615550100" });
await call("PUT", "/clients/c1/dm/ai/brand", OWNER, { sources: noNumber });
alertTries.pop();
delete (dmIg as Row).username;
// Good is 200 with dryRun true and nothing else. Every other answer is a plain reason, never a status code alone or the website's own words.
const alertCases: Array<[string, () => Response, RegExp]> = [
  ["a key without the permission", () => new Response(JSON.stringify({ error: "This key needs the alerts:write scope." }), { status: 403 }), /^The website key cannot send text alerts\. It needs the permission "Owner alerts: write"\.$/],
  ["a key the website does not know", () => new Response("{}", { status: 401 }), /did not accept the website key/],
  ["a wrong address", () => new Response("Not found", { status: 404 }), /no text alerts at that address/],
  ["a 200 that is not a dry run", () => new Response(JSON.stringify({ ok: true }), { status: 200 }), /not as a test of text alerts/],
  ["a 200 that is not JSON", () => new Response("<html>", { status: 200 }), /not as a test of text alerts/],
  ["a redirect", () => new Response(null, { status: 302, headers: { location: "https://attacker.example/" } }), /points somewhere else/],
  ["no answer in 12 seconds", () => { throw Object.assign(new Error("The operation was aborted due to timeout"), { name: "TimeoutError" }); }, /did not answer the test of the text alerts in 12 seconds/],
  ["a website that cannot be reached", () => { throw new TypeError("fetch failed"); }, /could not be reached/],
];
for (const [why, answerWith, sentence] of alertCases) {
  alertAnswer = answerWith;
  const row = await alertRow();
  assert.equal(row.ok, false, why);
  assert.match(row.error, sentence, why);
  assert.doesNotMatch(row.error, /alerts:write|scope|\{|HTTP/, `${why}: in plain words`);
}
// A website from before the dry run answers 201: it sent the owner a real text. That is a failure, it is logged
// once with no key in it, and the address is left alone for 10 minutes so the next check does not text him again.
alertAnswer = () => new Response(JSON.stringify({ accepted: true }), { status: 201 });
const logsBefore = logs.length;
const triesBefore = alertTries.length;
let tried201 = await alertRow();
assert.deepEqual([tried201.ok, /real text/.test(tried201.error)], [false, true], "a 201 is never read as a dry run");
alertAnswer = dryRunOk;
tried201 = await alertRow();
assert.deepEqual([tried201.ok, alertTries.length - triesBefore], [false, 1], "held: the website was asked once, not again");
const realTextLogs = logs.slice(logsBefore).filter((l) => /real text/.test(l));
assert.deepEqual([realTextLogs.length, JSON.parse(realTextLogs[0]!).level, JSON.parse(realTextLogs[0]!).host], [1, 50, "dudrents.biz"], "one error line in the server log");
assert.ok(!realTextLogs[0]!.includes(SOURCE_KEY) && !/authorization|bearer/i.test(realTextLogs[0]!), "with no key in it");
alertHeld.clear();
assert.equal((await alertRow()).ok, true, "and tried again once the hold is over");
// The public address rule holds for it: a name that now points inside the network is not called.
DNS["dudrents.biz"] = ["10.0.0.7"];
const triesInside = alertTries.length;
tried201 = await alertRow();
assert.deepEqual([tried201.ok, /not on the public internet/.test(tried201.error), alertTries.length], [false, true, triesInside]);
DNS["dudrents.biz"] = ["203.0.114.11"];
clearDmKnowledgeCache();
// On drafts nothing goes out on its own, so it may go. With no address saved, Check sources has no alert row.
igRow.mode = "drafts";
assert.equal((await call("PUT", "/clients/c1/dm/ai/brand", OWNER, { sources: withAlert.slice(0, 2) })).statusCode, 200);
assert.equal(await alertRow(), undefined);
igRow.mode = "autopilot";

// 10. The knowledge base. Everything in it is a row of scope "responder": Ideas' own files are not in it.
const KB = "/clients/c1/dm/ai/knowledge";
const kbRow = (rowId: string) => kb.find((r) => r.id === rowId)!;
const fetchesBefore = fetched.length;
assert.equal(KB_SCOPE, "responder");
res = await call("GET", KB, VIEWER);
assert.deepEqual(res.json(), { sources: [], counts: { total: 0, ready: 0, reading: 0, review: 0 }, autoLearn: false });
assert.equal((await call("GET", "/clients/c9/dm/ai/knowledge", OWNER)).statusCode, 404, "another agency's client");

// A link someone typed is untrusted: https, a site name, a public address for every answer of DNS, never the private site.
for (const ip of ["10.0.0.7", "127.0.0.1", "169.254.169.254", "100.64.0.1", "172.16.0.1", "192.168.1.1", "0.0.0.0", "::1", "fe80::1", "fc00::1", "::ffff:10.0.0.7", "::ffff:a00:7", "not-an-ip"]) {
  assert.equal(isPublicIp(ip), false, `${ip} is not a public address`);
}
for (const ip of ["203.0.114.10", "2606:4700::1111"]) assert.equal(isPublicIp(ip), true, `${ip} is a public address`);
const badLinks: Array<[string, RegExp]> = [
  ["http://dudrents.com/fleet", /https/],
  ["ftp://dudrents.com/fleet", /https/],
  ["just some words", /not a link/],
  ["https://dudrents.biz/admin", /private/],
  ["https://www.dudrents.biz/", /private/],
  ["https://10.0.0.7/", /site name/],
  ["https://[::1]/", /site name/],
  ["https://2130706433/", /site name/],
  ["https://localhost/", /site name/],
  ["https://intranet.example/wiki", /public internet/],
  ["https://mixed.example/", /public internet/],
  ["https://nowhere.example/", /could not be found/],
  ["https://user:pw@dudrents.com/", /login/],
  ["https://dudrents.com:8443/", /port/],
];
for (const [url, why] of badLinks) {
  res = await call("POST", `${KB}/links`, OWNER, { url, whole: true });
  assert.deepEqual([res.statusCode, res.json().reason], [400, "bad_link"], `${url} is refused`);
  assert.match(res.json().error, why, url);
}
assert.deepEqual([kb.length, queued.length], [0, 0], "a refused link leaves no row and no job");

// One page. The row is made here and the worker reads it: the API never fetches a link.
res = await call("POST", `${KB}/links`, OWNER, { url: "https://dudrents.com/fleet#top", whole: false });
assert.equal(res.statusCode, 201);
const onePage = res.json().source;
assert.deepEqual(onePage, { id: onePage.id, group: "Website", kind: "page", name: "dudrents.com/fleet", meta: null, status: "reading", note: null, fetchedAt: null, removable: true });
assert.deepEqual(
  (({ clientId, scope, sourceUrl, storageKey, parentId }: Row) => ({ clientId, scope, sourceUrl, storageKey, parentId }))(kbRow(onePage.id)),
  { clientId: "c1", scope: "responder", sourceUrl: "https://dudrents.com/fleet", storageKey: "", parentId: null },
);
assert.deepEqual(queued, [{ queue: "knowledge", data: { kind: "responder-read", knowledgeFileId: onePage.id } }]);
// The whole site: one row for the site, at its front page.
res = await call("POST", `${KB}/links`, OWNER, { url: "https://dudrents.com/fleet?utm=1", whole: true });
const site = res.json().source;
assert.deepEqual([site.kind, site.name, site.pages, kbRow(site.id).sourceUrl], ["site", "dudrents.com", 0, "https://dudrents.com/"]);
// The same link again is the same row, read again. One page of a site never turns the site row into a page.
res = await call("POST", `${KB}/links`, OWNER, { url: "https://dudrents.com/", whole: false });
assert.deepEqual([res.json().source.id, res.json().source.kind, kb.length, queued.length], [site.id, "site", 2, 3]);
// What the worker's site reader leaves: a page under the site. It shows as the site's count, and is not added a second time.
const about = kbAdd({ clientId: "c1", scope: KB_SCOPE, kind: "page", name: "About", storageKey: "", sourceUrl: "https://dudrents.com/about", parentId: site.id, status: "ready", extractedText: "ABOUT-PAGE-TEXT West Palm Beach" });
res = await call("POST", `${KB}/links`, OWNER, { url: "https://dudrents.com/about", whole: false });
assert.deepEqual([res.statusCode, res.json().reason], [409, "already_read"]);

// Dropped files: 200 MB each, 10 a call. What a file is comes from its bytes, never from its name. Each becomes a row the worker reads.
const upload = (files: Array<[string, Buffer]>) => {
  const b = "----aicheck";
  const crlf = String.fromCharCode(13, 10);
  const payload = Buffer.concat([
    ...files.flatMap(([name, bytes]) => [Buffer.from(`--${b}${crlf}Content-Disposition: form-data; name="files"; filename="${name}"${crlf}Content-Type: application/octet-stream${crlf}${crlf}`), bytes, Buffer.from(crlf)]),
    Buffer.from(`--${b}--${crlf}`),
  ]);
  return app.inject({ method: "POST", url: `${KB}/files`, payload, headers: { authorization: OWNER, "content-type": `multipart/form-data; boundary=${b}` } });
};
const storedFiles = () => (existsSync(`${env.STORAGE_DIR}/c1/knowledge`) ? readdirSync(`${env.STORAGE_DIR}/c1/knowledge`).sort() : []);
queued.length = 0;
res = await upload([["Rates 2026.pdf", Buffer.from("%PDF-1.4 sample")], ["faq.txt", Buffer.from("We deliver to the airport")]]);
assert.equal(res.statusCode, 201);
const [pdf, txt] = ["pdf", "text"].map((kind) => res.json().files.find((f: Row) => f.kind === kind));
assert.deepEqual([pdf.name, pdf.group, pdf.status, txt.name, txt.status], ["Rates 2026.pdf", "Files", "reading", "faq.txt", "reading"]);
assert.deepEqual([kbRow(pdf.id).scope, kbRow(pdf.id).storageKey, kbRow(txt.id).storageKey], ["responder", `c1/knowledge/${pdf.id}.pdf`, `c1/knowledge/${txt.id}.txt`]);
assert.deepEqual(storedFiles(), [`${pdf.id}.pdf`, `${txt.id}.txt`].sort());
assert.deepEqual(new Set(queued.map((q) => JSON.stringify(q))), new Set([pdf, txt].map((f) => JSON.stringify({ queue: "knowledge", data: { knowledgeFileId: f.id } }))), "the file reader's job, one a file");
assert.deepEqual(res.json().refused, [], "nothing was refused, and the answer says so");
const rowsBefore = kb.length;
// By content, whatever the name says: a PDF, a PNG and a JPEG by their first bytes, and anything else that is
// UTF-8 text with no NUL byte (an HTML or Markdown artifact, JSON, CSV, XML, SVG, code). The stored copy is named
// after the row and what the bytes are: nothing of the name they sent is in the path.
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46]);
const BINARY = Buffer.from([0x4d, 0x5a, 0x90, 0x00, 0x03, 0x00]);
const UNREADABLE = "The AI cannot read this kind of file. Save it as PDF or text.";
const byContent: Array<[string, Buffer, string, string]> = [
  ["drawing.svg", Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'), "text", ".txt"],
  ["Fleet artifact.html", Buffer.from("<!DOCTYPE html>\n<html><body><h1>Fleet</h1></body></html>"), "text", ".html"],
  ["page saved as notes.md", Buffer.from("\n <html lang=\"en\"><body>Hours</body></html>"), "text", ".html"],
  ["Plan.md", Buffer.from("# Plan\n\nDelivery to the airport. Caf\u00e9 hours 9 to 5.\n"), "text", ".txt"],
  ["rates.json", Buffer.from('{"urus":899}'), "text", ".txt"],
  ["script.py", Buffer.from("print('<html> is only a word here')\n"), "text", ".txt"],
  ["no ending at all", Buffer.from("car,rate\nurus,899\n"), "text", ".txt"],
  ["photo.txt", PNG, "image", ".png"],
  ["scan.pdf", JPEG, "image", ".jpg"],
  ["really a pdf.exe", Buffer.from("%PDF-1.7 sample"), "pdf", ".pdf"],
  ["..\\..\\up/../../evil.txt", Buffer.from("plain words"), "text", ".txt"],
];
for (const [name, bytes, kind, ext] of byContent) {
  res = await upload([[name, bytes]]);
  assert.deepEqual([res.statusCode, res.json().files.length, res.json().refused], [201, 1, []], name);
  const made = res.json().files[0];
  assert.deepEqual([made.kind, kbRow(made.id).storageKey], [kind, `c1/knowledge/${made.id}${ext}`], `${name} is read as what its bytes are`);
  assert.ok(storedFiles().includes(`${made.id}${ext}`) && !/[\\/]|\.\./.test(made.name), `${name}: stored under the row, and shown as one plain name`);
  assert.equal((await call("DELETE", `${KB}/${made.id}`, OWNER)).statusCode, 200);
}
assert.deepEqual([kb.length, storedFiles()], [rowsBefore, [`${pdf.id}.pdf`, `${txt.id}.txt`].sort()], "and each is removed again, with its stored copy");
// A file the AI cannot read is refused alone, in a plain sentence, and the rest of the drop is stored.
queued.length = 0;
res = await upload([["ok.txt", Buffer.from("We are open Sundays")], ["setup.exe", BINARY], ["empty.txt", Buffer.alloc(0)], ["latin1.txt", Buffer.from([0x63, 0x61, 0x66, 0xe9])], ["ok2.csv", Buffer.from("a,b")]]);
assert.equal(res.statusCode, 201);
assert.deepEqual(res.json().files.map((f: Row) => [f.name, f.kind, f.status]).sort(), [["ok.txt", "text", "reading"], ["ok2.csv", "text", "reading"]]);
assert.deepEqual(res.json().refused, [{ name: "setup.exe", error: UNREADABLE }, { name: "empty.txt", error: "This file is empty." }, { name: "latin1.txt", error: UNREADABLE }]);
assert.deepEqual([kb.length, queued.length, storedFiles().length], [rowsBefore + 2, 2, 4], "two rows, two jobs, two stored files: nothing of a refused file is kept");
for (const f of res.json().files) await call("DELETE", `${KB}/${f.id}`, OWNER);
queued.length = 2;
// Every file refused: nothing is stored, and the answer still says why for each.
res = await upload([["setup.exe", BINARY]]);
assert.deepEqual([res.statusCode, res.json()], [400, { error: UNREADABLE, files: [], refused: [{ name: "setup.exe", error: UNREADABLE }] }]);
res = await upload([["setup.exe", BINARY], ["empty.txt", Buffer.alloc(0)]]);
assert.deepEqual([res.statusCode, res.json().files, res.json().refused.length], [400, [], 2]);
assert.match(res.json().error, /^None of these files could be added\./);
// The caps stay, and they refuse the whole call: nothing of it is kept, a good file that came first included.
const refusedUploads: Array<[Array<[string, Buffer]>, number, string]> = [
  [Array.from({ length: 11 }, (_, i): [string, Buffer] => [`f${i}.txt`, Buffer.from("x")]), 413, "more than 10 files"],
  [[["ok.txt", Buffer.from("x")], ["big.pdf", Buffer.concat([Buffer.from("%PDF-1.4 "), Buffer.alloc(200 * 1024 * 1024)])]], 413, "a file over 200 MB"],
];
for (const [files, status, why] of refusedUploads) {
  res = await upload(files);
  assert.equal(res.statusCode, status, why);
  assert.equal(res.json().files, undefined, why);
}
assert.deepEqual([kb.length, queued.length, storedFiles()], [rowsBefore, 2, [`${pdf.id}.pdf`, `${txt.id}.txt`].sort()], "nothing of a refused call is kept, and no half-read file is left behind");
assert.equal((await call("POST", `${KB}/files`, OWNER, {})).statusCode, 400, "no file");

// Read now: a link goes to the site reader, a file to the file reader. A row with nothing behind it is refused.
queued.length = 0;
Object.assign(kbRow(site.id), { status: "ready", note: "Read 1 page" });
res = await call("POST", `${KB}/${site.id}/read`, OWNER);
assert.deepEqual([res.statusCode, res.json().source.status, kbRow(site.id).note], [200, "reading", null]);
kbRow(pdf.id).status = "failed";
assert.equal((await call("POST", `${KB}/${pdf.id}/read`, OWNER)).json().source.status, "reading");
assert.deepEqual(queued.map((q) => q.data), [{ kind: "responder-read", knowledgeFileId: site.id }, { knowledgeFileId: pdf.id }]);
const study = kbAdd({ clientId: "c1", scope: KB_SCOPE, kind: "study", name: "DM study", storageKey: "", status: "ready", extractedText: "STUDY-TEXT People ask about the deposit first." });
assert.equal((await call("POST", `${KB}/${study.id}/read`, OWNER)).statusCode, 400, "nothing to read again");
// Remove is offered only where it really removes. A Videos row comes back with the daily read, and a DM study
// row cannot be added back from the app: the list says so for each, and the delete is refused with the same sentence.
const video = kbAdd({ clientId: "c1", scope: KB_SCOPE, kind: "transcript", name: "Urus walkaround", storageKey: "", sourceUrl: "media:m1", status: "ready", extractedText: "VIDEO-TEXT The Urus seats five." });
const listedRows = (await call("GET", KB, VIEWER)).json().sources as Row[];
for (const [row, why] of [[video, /daily read adds it back/], [study, /cannot be added back/]] as Array<[Row, RegExp]>) {
  const shown = listedRows.find((s) => s.id === row.id)!;
  assert.deepEqual([shown.removable, why.test(shown.removableWhy)], [false, true], `${row.name} says it cannot be removed, and why`);
  res = await call("DELETE", `${KB}/${row.id}`, OWNER);
  assert.deepEqual([res.statusCode, res.json()], [400, { error: shown.removableWhy, reason: "not_removable" }], `${row.name} is not removed`);
  assert.ok(kb.includes(row), "and it is still there");
}
assert.ok(listedRows.filter((s) => s.id !== video.id && s.id !== study.id).every((s) => s.removable === true && !("removableWhy" in s)), "every other row can go");
kb = kb.filter((r) => r !== video);

// The list: grouped, with a status, a site's page count, and never the text. Use it: a file in review, after a person looked.
Object.assign(kbRow(pdf.id), { status: "review", note: "Says 500 a day. The website says 899." });
res = await call("GET", KB, VIEWER);
assert.deepEqual(res.json().counts, { total: 5, ready: 1, reading: 3, review: 1 });
assert.deepEqual(
  res.json().sources.map((s: Row) => [s.name, s.group, s.status]).sort(),
  [["DM study", "DM study", "ready"], ["Rates 2026.pdf", "Files", "review"], ["dudrents.com", "Website", "reading"], ["dudrents.com/fleet", "Website", "reading"], ["faq.txt", "Files", "reading"]],
);
assert.equal(res.json().sources.find((s: Row) => s.id === site.id).pages, 1);
assert.equal(res.json().sources.find((s: Row) => s.id === pdf.id).note, "Says 500 a day. The website says 899.");
assert.ok(!/ABOUT-PAGE-TEXT|STUDY-TEXT|storageKey|extractedText/.test(res.body), "the list never carries a source's text or where it is stored");
res = await call("POST", `${KB}/${pdf.id}/accept`, OWNER);
assert.deepEqual([res.statusCode, res.json().source.status], [200, "ready"]);
assert.equal((await call("POST", `${KB}/${txt.id}/accept`, OWNER)).statusCode, 409, "only a source that needs a look");

// A book the brand sells: used as it is, and read again as an ordinary file when it is not for sale. Only a stored file can be one.
const jobs = queued.length;
res = await call("POST", `${KB}/${pdf.id}/book`, OWNER, { book: true });
assert.deepEqual([res.statusCode, res.json().source.kind, res.json().source.status, res.json().source.group, queued.length - jobs], [200, "book", "ready", "Files", 0]);
res = await call("POST", `${KB}/${pdf.id}/book`, OWNER, { book: false });
assert.deepEqual([res.statusCode, res.json().source.kind, res.json().source.status, queued.length - jobs], [200, "pdf", "reading", 1]);
assert.equal((await call("POST", `${KB}/${pdf.id}/book`, OWNER, { book: true })).statusCode, 409, "not while it is being read");
assert.equal((await call("POST", `${KB}/${about.id}/book`, OWNER, { book: true })).statusCode, 400, "a page is not a book");
assert.equal((await call("POST", `${KB}/${pdf.id}/book`, OWNER, {})).statusCode, 400);
kbRow(pdf.id).status = "ready";

// Only this brand's own responder rows: not Ideas' files, not another brand's.
const ideasFile = kbAdd({ clientId: "c1", name: "Brand voice.pdf", kind: "pdf", storageKey: "c1/knowledge/ideas.pdf", status: "ready", extractedText: "IDEAS-TEXT" });
const theirs = kbAdd({ clientId: "c2", scope: KB_SCOPE, kind: "text", name: "Other brand.txt", storageKey: "c2/knowledge/x.txt", status: "review" });
for (const other of [ideasFile, theirs]) {
  for (const [method, tail] of [["POST", "/read"], ["POST", "/accept"], ["POST", "/book"], ["DELETE", ""]] as const) {
    assert.equal((await call(method, `${KB}/${other.id}${tail}`, OWNER, tail === "/book" ? { book: true } : undefined)).statusCode, 404, `${method} ${tail} on ${other.name}`);
  }
}
assert.equal((await call("DELETE", `/clients/c9/dm/ai/knowledge/${pdf.id}`, OWNER)).statusCode, 404);
assert.ok(!(await call("GET", KB, OWNER)).json().sources.some((s: Row) => s.id === ideasFile.id || s.id === theirs.id));
assert.deepEqual([ideasFile.status, theirs.status, kb.includes(ideasFile), kb.includes(theirs)], ["ready", "review", true, true], "and they are untouched");

// Remove: the site's pages go with it, and a file's stored copy.
res = await call("DELETE", `${KB}/${site.id}`, OWNER);
assert.deepEqual(res.json(), { ok: true });
assert.ok(!kb.some((r) => r.id === site.id || r.id === about.id));
await call("DELETE", `${KB}/${txt.id}`, OWNER);
// A learned answer that is removed is remembered, so the learner never offers it again.
const learnt = kbAdd({ clientId: "c1", scope: KB_SCOPE, kind: "correction", name: "Learned from @sample", storageKey: "", sourceUrl: "learn:mid.1:0", status: "review", extractedText: "When they ask: dogs\nSay: Yea small ones" });
assert.equal((await call("POST", `${KB}/${learnt.id}/accept`, OWNER)).json().source.status, "ready", "Use it works on a learned answer");
assert.equal((await call("DELETE", `${KB}/${learnt.id}`, OWNER)).statusCode, 200);
assert.deepEqual(appSettings.get("dm_ai_learn:c1")!.value, { removed: ["When they ask: dogs\nSay: Yea small ones"] });
// Use learned answers automatically: the learned answer that waits is used, one held back for a look is not, nor a file that waits or another brand's.
const AUTO = `${KB}/auto-learn`;
const waits = (over: Row) => kbAdd({ clientId: "c1", scope: KB_SCOPE, kind: "correction", name: "Learned from @sample", storageKey: "", sourceUrl: "learn:mid.2:0", status: "review", extractedText: "x", note: "They ask: x. You answered: x", ...over });
const autoRows = [waits({}), waits({ kind: "text", name: "Notes.txt", sourceUrl: null }), waits({ clientId: "c2" }), waits({ sourceUrl: "learn:mid.3:0", note: `They ask: x. ${LEARN_HELD}: x` })];
const autoOn = async () => (await call("GET", KB, VIEWER)).json().autoLearn;
for (const body of [undefined, {}, { on: "true" }, { on: 1 }, { on: true, all: true }]) assert.equal((await call("PUT", AUTO, OWNER, body)).statusCode, 400, JSON.stringify(body));
for (const auth of [VIEWER, POLLY]) assert.equal((await call("PUT", AUTO, auth, { on: true })).statusCode, 403);
assert.equal((await call("PUT", "/clients/c9/dm/ai/knowledge/auto-learn", OWNER, { on: true })).statusCode, 404, "another agency's client");
assert.equal((await call("PUT", AUTO, sign({ agencyId: "B" }), { on: true })).statusCode, 404, "another agency's caller");
assert.deepEqual([await autoOn(), autoRows.map((r) => r.status), appSettings.has("dm_ai_learn_auto:c1")], [false, ["review", "review", "review", "review"], false], "a refused call changes nothing");
res = await call("PUT", AUTO, OWNER, { on: true });
assert.deepEqual([res.statusCode, res.json()], [200, { autoLearn: true, used: 1 }]);
assert.deepEqual([await autoOn(), autoRows.map((r) => r.status)], [true, ["ready", "review", "review", "review"]]);
res = await call("PUT", AUTO, OWNER, { on: false });
assert.deepEqual([res.json(), await autoOn(), autoRows[0]!.status], [{ autoLearn: false, used: 0 }, false, "ready"], "off: what is in use stays");
kb = kb.filter((r) => !autoRows.includes(r));
assert.deepEqual(storedFiles(), [`${pdf.id}.pdf`]);
assert.equal(fetched.length, fetchesBefore, "the API never fetched a link someone typed");

// 11. Ask the knowledge base: Try a test message reads the ready rows, and says what it read.
await call("PUT", "/clients/c1/dm/ai/brand", OWNER, { sources: [{ kind: "fleet", url: FLEET }, { kind: "alert", url: ALERT }] });
clearDmKnowledgeCache();
kbAdd({ clientId: "c1", scope: KB_SCOPE, kind: "page", name: "Delivery", storageKey: "", sourceUrl: "https://dudrents.com/delivery", status: "ready", extractedText: "Airport delivery costs 75 dollars each way." });
kbAdd({ clientId: "c1", scope: KB_SCOPE, kind: "text", name: "Old notes.txt", storageKey: "c1/knowledge/old.txt", status: "review", extractedText: "Airport delivery is free." });
written = [];
res = await call("POST", "/clients/c1/dm/ai/test", OWNER, { accountId: "sa-ig", text: "Do you bring the car to the airport?" });
assert.equal(res.statusCode, 200);
assert.match(written[0]!.volatile, /PICKED KNOWLEDGE \(for this chat\)\n\[Delivery\]\n  Airport delivery costs 75 dollars each way\./);
assert.match(written[0]!.stable, /Study documents:\n\[DM study\]\nSTUDY-TEXT/);
assert.ok(!/Airport delivery is free|IDEAS-TEXT/.test(JSON.stringify(written[0])), "a file that needs a look is never used, nor a file of Ideas");
assert.deepEqual(res.json().used, [{ kind: "live", name: "Fleet and availability" }, { kind: "stored", name: "Delivery" }, { kind: "stored", name: "DM study" }]);
assert.equal(res.json().source, "Fleet and availability");
assert.ok(!fetched.some((f) => f.url.startsWith(ALERT)), "the alert address is never read");
const triesByNow = alertTries.length;
await call("POST", "/clients/c1/dm/ai/test", OWNER, { accountId: "sa-ig", text: "Do you bring the car to the airport?" });
assert.equal(alertTries.length, triesByNow, "and a test message never calls it");
written = written.slice(0, 1);
// How it answers: the account's own voice, and the brand's choice to open with the assistant line. Both are saved by the Home.
res = await call("PUT", "/clients/c1/dm/ai/sa-ig", OWNER, { instructions: "Short and warm. No emojis." });
assert.equal(res.json().account.settings.instructions, "Short and warm. No emojis.");
assert.equal((await call("PUT", "/clients/c1/dm/ai/brand", OWNER, { disclose: false })).json().brand.disclose, false);
assert.equal((await call("GET", "/clients/c1/dm/ai", VIEWER)).json().brand.disclose, false, "the page is told whether the assistant line is on");
res = await call("POST", "/clients/c1/dm/ai/test", OWNER, { accountId: "sa-ig", text: "Are you open on Sundays?" });
assert.deepEqual(res.json().bubbles, ["We are open Sundays 9 to 5"], "no assistant line once the brand turned it off");
assert.match(written.at(-1)!.volatile, /^Its style and notes:\nShort and warm\. No emojis\.$/m);
await call("PUT", "/clients/c1/dm/ai/brand", OWNER, { disclose: true });

// 12. The launch tests: the 31 cases on the brand's own key, graded, kept for Deploy. One run at a time.
const TESTS = "/clients/c1/dm/ai/tests/run";
const TESTS_KEY = "dm_ai_tests:c1";
const keyBlob: string = savedBrand().anthropicKeyEnc;
brandRow!.anthropicKeyEnc = null;
res = await call("POST", TESTS, OWNER, {});
assert.deepEqual([res.statusCode, res.json().reason], [400, "needs_key"], "never on the server's key");
brandRow!.anthropicKeyEnc = "not-a-key-blob";
res = await call("POST", TESTS, OWNER, {});
assert.deepEqual([res.statusCode, res.json().reason], [503, "ai_key_unreadable"]);
brandRow!.anthropicKeyEnc = keyBlob;
assert.equal((await call("POST", "/clients/c9/dm/ai/tests/run", OWNER, {})).statusCode, 404);
written = [];
let release!: () => void;
const gate = new Promise<void>((r) => (release = r));
let reached!: () => void;
const running = new Promise<void>((r) => (reached = r));
let asked = 0;
setTestWriter(async (prompt, apiKey) => {
  const mine = ++asked;
  reached();
  await gate;
  // One case fails at the model, the way the SDK throws it: its JSON, a request id, and here the key too.
  if (mine === 2) throw Object.assign(sdkError(529, "overloaded_error", "Overloaded"), { message: `529 {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"},"request_id":"req_011CSECRETID"} ${CLAUDE_KEY}` });
  return model(prompt, apiKey);
});
const firstRun = call("POST", TESTS, OWNER, {});
await running;
res = await call("POST", TESTS, OWNER, {});
assert.deepEqual([res.statusCode, res.json().reason], [409, "tests_running"]);
release();
res = await firstRun;
setTestWriter(model);
assert.equal(res.statusCode, 200);
const run = res.json();
assert.deepEqual([run.total, run.results.map((r: Row) => r.id)], [31, DM_AI_TESTS.map((t) => t.id)]);
assert.equal(run.passed, run.results.filter((r: Row) => r.ok).length);
assert.ok(run.results.every((r: Row) => r.ok === (r.why === null) && Array.isArray(r.bubbles) && typeof r.name === "string"));
// The model fake gives one answer to every case, so most fail their grade: an ignore case can never pass with a
// reply. Why is said in words, with what the test wanted: never the grader's own sentence, which names codes and patterns.
const whyOf = (r: Row, caseId: string): string | null => r.results.find((x: Row) => x.id === caseId).why;
assert.equal(whyOf(run, "spam"), "The AI answered. It should send nothing.");
assert.equal(whyOf(run, "reaction"), "The AI answered. It should send a short thanks.");
assert.equal(whyOf(run, "under-21"), "The AI read this chat as Business question. It should read it as Booking lead.");
assert.equal(whyOf(run, "insurance"), "The reply leaves out what this test looks for: Does not sell insurance, full coverage is required.");
assert.ok(run.passed < 31);
assert.equal(run.results.filter((r: Row) => r.why === DM_AI_ERROR_TEXT.busy).length, 1, "a model error fails its case, in core's own sentence");
assert.equal(run.stopped, null, "an error that passes on its own does not stop the run");
const plainWords = (r: Row) => r.results.every((x: Row) => !/expected|\bis (reply|handoff|ignore|thanks|true|false|none)\b|\\b|\(\?|[{}|^$\\]|req_|overloaded|x-api-key|\b[45]\d\d\b|site_down|no_answer|not_on_site/.test(x.why ?? ""));
assert.ok(plainWords(run), "no pattern, code, status, SDK JSON or request id in what a person reads");
assert.ok(!res.body.includes(CLAUDE_KEY) && !res.body.includes("req_011CSECRETID"), "and no key or request id comes back with it");
// The brand's own choice about the automated-assistant line, not a forced off: what is tested is what ships. It is
// on here, so it opens every reply, and the test sees it.
assert.deepEqual(run.results.find((r: Row) => r.id === "insurance").bubbles, ["Automated assistant here.", "We are open Sundays 9 to 5"]);
assert.ok(written.length === 30 && written.every((w) => w.apiKey === CLAUDE_KEY), "every case is written on the brand's key");
// Each case in the voice of its account: the business account first, the personal one last.
assert.deepEqual(new Set(written.map((w) => /^THIS ACCOUNT: @(\S+)$/m.exec(w.volatile)?.[1])), new Set(["sample.handle", "sample.studio"]));
assert.ok(written.every((w) => /\[Delivery\]|\(none\)/.test(w.volatile) && /STUDY-TEXT/.test(w.stable)), "with the knowledge base in front of the model");
assert.deepEqual(appSettings.get(TESTS_KEY)!.value, run, "kept for Deploy");
// The overview carries the failed cases and why a run stopped, so the screen still lists them after a reload.
assert.deepEqual((await call("GET", "/clients/c1/dm/ai", OWNER)).json().responder.tests, { at: run.at, passed: run.passed, total: 31, stopped: run.stopped ?? null, results: run.results.filter((r: Row) => !r.ok) });
// A finished run frees the next one. This one runs after a source's name moved inside the network: the cases are written, the source is not called.
DNS["dudrents.biz"] = ["10.0.0.7"];
clearDmKnowledgeCache();
const testCalls = fetched.length;
res = await call("POST", TESTS, OWNER, {});
assert.equal(res.statusCode, 200, "a finished run frees the next one");
assert.equal(fetched.length, testCalls, "the launch tests do not call a source that moved inside the network");
// A turn that ended because the website could not be read says so, in words.
assert.equal(whyOf(res.json(), "promo-not-offered"), "The website could not be read just now, so the AI handed this chat to the team. Check the live sources, then run the test messages again.");
assert.ok(plainWords(res.json()));
DNS["dudrents.biz"] = ["203.0.114.11"];
clearDmKnowledgeCache();
// The line is the owner's own words, so it opens the reply and is not graded: the same reply passes with it on and
// off. The tests follow the brand's saved choice, and the page shows what a chat gets.
answer = decision({ bubbles: ["No codes right now"] });
let lineRun = (await call("POST", TESTS, OWNER, {})).json();
let promo = lineRun.results.find((r: Row) => r.id === "promo-asked");
assert.deepEqual([promo.ok, promo.why, promo.bubbles], [true, null, ["Automated assistant here.", "No codes right now"]]);
await call("PUT", "/clients/c1/dm/ai/brand", OWNER, { disclose: false });
lineRun = (await call("POST", TESTS, OWNER, {})).json();
promo = lineRun.results.find((r: Row) => r.id === "promo-asked");
assert.deepEqual([promo.ok, promo.why, promo.bubbles], [true, null, ["No codes right now"]], "no line once the brand turned it off, and the same reply passes");
// What a message may not hold reads as what it is, with the message. The personal account writes all in lowercase.
answer = decision({ label: "booking", asked: true, bubbles: ["Which day works for you?"] });
lineRun = (await call("POST", TESTS, OWNER, {})).json();
assert.equal(whyOf(lineRun, "skip-known"), "A message is not in this account's style (all lowercase): Which day works for you?");
answer = decision({ label: "booking", bubbles: ["we got the urus open"] });
lineRun = (await call("POST", TESTS, OWNER, {})).json();
assert.equal(whyOf(lineRun, "skip-known"), "The reply should end with a question, and it does not.");
assert.equal(whyOf(lineRun, "deal"), "The AI answered. It should hand the chat to the team.");
// A handoff for another reason than the one the test is about: its own reason, and when the test wants one.
answer = decision({ label: "booking", action: "handoff", handoff: "other", bubbles: ["Lemme check on that"], reason: "Wants a custom quote" });
lineRun = (await call("POST", TESTS, OWNER, {})).json();
assert.equal(whyOf(lineRun, "deal"), "The AI handed this chat to the team for another reason than this test looks for. Its reason: Wants a custom quote. It should when they ask for a deal or name their own price.");
assert.ok(plainWords(lineRun));
await call("PUT", "/clients/c1/dm/ai/brand", OWNER, { disclose: true });
// The brain's own guard keeps these out of a reply before it is graded, so the grader's second net is read here
// directly: each thing no message may hold has its words, in the order core lists them (the two lists are matched by place).
const wordsFor = (caseId: string, patch: Row) => {
  const t = DM_AI_TESTS.find((x) => x.id === caseId)!;
  return dmAiTestWhy(t, decision(patch) as never, gradeDmAiTest(t, decision(patch) as never)!);
};
const neverSamples = ["No codes right now!", "No codes right now.", `No codes ${String.fromCharCode(0x2014)} right now`, "No codes, ask Torerone", "No codes, come by 123 Main Street"];
assert.equal(neverSamples.length, DM_AI_TEST_NEVER.length, "a sample for each thing no message may hold");
assert.deepEqual(
  neverSamples.map((b) => wordsFor("promo-asked", { bubbles: [b] })),
  ["an exclamation mark", "a period at the end", "a dash", "a name the AI never says", "a street address"].map((what, i) => `A message holds ${what}: ${neverSamples[i]}`),
);
assert.equal(wordsFor("promo-asked", { bubbles: ["no codes right now"] }), "A message is not in this account's style (each line starts with a capital): no codes right now");
assert.equal(
  wordsFor("deal", { label: "booking", action: "handoff", handoff: "deal", bubbles: ["Lemme check on 500 for you"] }),
  "A message says what this test does not allow (Their own price: a person decides, the number is never repeated): Lemme check on 500 for you",
);
assert.equal(wordsFor("deal", { label: "booking", action: "handoff", handoff: "none", bubbles: ["Lemme check"] }), "The AI did not hand this chat to the team. It should when they ask for a deal or name their own price.");
assert.equal(wordsFor("reaction", { action: "thanks", asked: true, bubbles: ["Appreciate you"] }), "The reply asks a question, and this test wants none.");
assert.equal(wordsFor("promo-asked", { bubbles: [Array.from({ length: 26 }, () => "code").join(" ")] }), `A message is over 25 words: ${Array.from({ length: 26 }, () => "code").join(" ")}`);
// A request to stop in words the pattern does not hold: the model says so, the turn stops with nothing sent, and
// that is the one case that expects it. Every other case reads a stop as a failure.
answer = decision({ action: "handoff", handoff: "opt_out", bubbles: [] });
const stopRun = (await call("POST", TESTS, OWNER, {})).json();
assert.deepEqual(stopRun.results.filter((r: Row) => r.ok).map((r: Row) => [r.id, r.why, r.bubbles]), [["opt-out", null, []]], "the opt-out case passes when the turn stops, and only that one");
assert.ok(stopRun.results.every((r: Row) => r.ok || r.why === "It read the chat as a request to stop messaging"));
// Each case is told which kind of account it runs on, the way the worker tells a real chat (C9): a label the AI
// does not answer under silences the account connected through our Meta app, and not the one through Zernio.
answer = decision({ label: "spam" });
assert.equal(whyOf((await call("POST", TESTS, OWNER, {})).json(), "spam"), null, "on the native account the label silences the reply, so the case passes");
answer = decision({ label: "personal" });
assert.equal(whyOf((await call("POST", TESTS, OWNER, {})).json(), "personal"), "The AI answered. It should send nothing.", "on the account through Zernio it does not");
answer = decision();
// An error no later call can get past (the key was refused) stops the run: the cases still to come are not asked,
// each says why, and the run says it stopped.
written = [];
let keyAsked = 0;
setTestWriter(async (prompt, apiKey) => {
  if (++keyAsked === 1) throw sdkError(401, "authentication_error", "invalid x-api-key");
  return model(prompt, apiKey);
});
const stoppedRun = (await call("POST", TESTS, OWNER, {})).json();
setTestWriter(model);
assert.deepEqual([stoppedRun.stopped, stoppedRun.total, stoppedRun.passed < 4], [DM_AI_ERROR_TEXT.key, 31, true]);
assert.equal(stoppedRun.results.filter((r: Row) => r.why === DM_AI_ERROR_TEXT.key).length, 28, "the case that hit it, and the 27 never asked");
assert.equal(written.length, 3, "only the cases already on their way were written");
assert.ok(plainWords(stoppedRun));
// With a backup key saved, a first key that is out does not stop the run: every case is written on the backup.
await putBrand({ backupKey: BACKUP_KEY });
written = [];
setTestWriter(async (prompt, apiKey) => {
  if (apiKey === CLAUDE_KEY) throw sdkError(400, "invalid_request_error", "Your credit balance is too low to access the API");
  return model(prompt, apiKey);
});
assert.equal((await call("POST", TESTS, OWNER, {})).json().stopped, null);
setTestWriter(model);
assert.deepEqual([written.length, new Set(written.map((w) => w.apiKey))], [31, new Set([BACKUP_KEY])]);
await putBrand({ backupKey: null });

// 13. Deploy: the one place an Instagram account is turned on, with every check made on the server.
const DEPLOY = "/clients/c1/dm/ai/deploy";
const deploy = async (body: Row = { accountIds: ["sa-ig"], botOff: true }) => {
  const r = await call("POST", DEPLOY, OWNER, body);
  return [r.statusCode, r.json().reason ?? null, r.body] as const;
};
const refused = async (reason: string, why: string, body?: Row) => {
  const [status, got, text] = await deploy(body);
  assert.deepEqual([status, got], [400, reason], why);
  assert.ok(!text.includes(SOURCE_KEY) && !text.includes(CLAUDE_KEY), "a refusal never holds a key");
  assert.equal(igRow.enabled, false, `${why}: still off`);
};
const passedTests = (at = new Date()) => appSettings.set(TESTS_KEY, { agencyId: "A", key: TESTS_KEY, value: { at: at.toISOString(), passed: 31, total: 31, results: [] } });
const sources = (list: Row[]) => call("PUT", "/clients/c1/dm/ai/brand", OWNER, { sources: list }).then(() => clearDmKnowledgeCache());
// A first launch: the account was never on.
Object.assign(igRow, { enabled: false, enabledAt: null, mode: "drafts", quietStartHour: 22, quietEndHour: 7 });
assert.equal((await deploy({ accountIds: [], botOff: true }))[0], 400);
assert.equal((await deploy({ accountIds: ["nope"], botOff: true }))[0], 404);
assert.equal((await call("POST", "/clients/c9/dm/ai/deploy", OWNER, { accountIds: ["sa-ig"], botOff: true })).statusCode, 404);
brandRow!.anthropicKeyEnc = null;
await refused("needs_key", "no Claude key of the brand's own, whatever the server has");
brandRow!.anthropicKeyEnc = "not-a-key-blob";
await refused("needs_key", "a saved key that cannot be read");
brandRow!.anthropicKeyEnc = keyBlob;
const sourceBlob = brandRow!.sourceKeyEnc;
brandRow!.sourceKeyEnc = null;
await refused("needs_source_key", "no website key");
brandRow!.sourceKeyEnc = sourceBlob;
await sources([{ kind: "alert", url: ALERT }]);
await refused("needs_source_key", "no live source");
await sources([{ kind: "fleet", url: FLEET }, { kind: "promos", url: PROMOS }, { kind: "alert", url: ALERT }]);
const [, , downText] = await deploy();
await refused("needs_source_key", "a live source that cannot be read");
assert.match(JSON.parse(downText).error, /Specials and promo codes/, "it names the source that is down");
await sources([{ kind: "fleet", url: FLEET }]);
await refused("needs_alert", "no address for text alerts (C7)");
await sources([{ kind: "fleet", url: FLEET }, { kind: "alert", url: ALERT }]);
// A saved source whose name now points inside the network is not called by Deploy either: it reads as down.
DNS["dudrents.biz"] = ["10.0.0.7"];
const deployCalls = fetched.length;
await refused("needs_source_key", "a live source that moved inside the network");
assert.equal(fetched.length, deployCalls, "and it was not called");
DNS["dudrents.biz"] = ["203.0.114.11"];
await refused("autopilot_needs_native", "Instagram through Zernio", { accountIds: ["sa-ig", "sa-ig2"], botOff: true });
await refused("autopilot_needs_native", "Messenger", { accountIds: ["sa-fb"], botOff: true });
const readyRows = kb.filter((r) => r.clientId === "c1" && r.scope === KB_SCOPE && r.status === "ready");
for (const r of readyRows) r.status = "processing";
await refused("no_knowledge", "nothing ready in the knowledge base (a file of Ideas does not count)");
const readyTexts = readyRows.map((r) => r.extractedText);
for (const r of readyRows) Object.assign(r, { status: "ready", extractedText: "" });
await refused("no_knowledge", "ready sources with no words in them teach nothing");
readyRows.forEach((r, i) => (r.extractedText = readyTexts[i]));
await refused("tests_not_passed", "the last run had failures");
appSettings.delete(TESTS_KEY);
await refused("tests_not_passed", "the test messages were never run");
// The old settings screen stamped enabledAt when it switched an account on, before Deploy existed. Such an
// account never passed these checks: it is a first launch all the same.
igRow.enabledAt = new Date(Date.now() - 30 * 24 * 3600_000);
await refused("tests_not_passed", "an account that was on before Deploy existed still runs the test messages");
igRow.enabledAt = null;
passedTests(new Date(Date.now() - 25 * 3600_000));
await refused("tests_not_passed", "the last run is over a day old");
// A run of another list of tests (an older build's 24) is not a run of these 31, though all of its own passed.
appSettings.set(TESTS_KEY, { agencyId: "A", key: TESTS_KEY, value: { at: new Date().toISOString(), passed: 24, total: 24, results: [] } });
await refused("tests_not_passed", "every test of an older, shorter list passed");
passedTests();
await refused("bot_still_on", "the old bot is still on", { accountIds: ["sa-ig"], botOff: false });
// The address for text alerts is tried, not only looked for, and last: the website is asked when everything else
// is in place. A key without the permission, an old website and a website that does not answer all refuse the
// launch with a plain sentence. Nothing above this line asked the website.
assert.equal(alertTries.length, triesByNow, "no refusal above tried the alert address");
const alertRefusals: Array<[string, () => Response, RegExp]> = [
  ["the website key lacks the permission", () => new Response(JSON.stringify({ error: "This key needs the alerts:write scope." }), { status: 403 }), /^The website key cannot send text alerts\. It needs the permission "Owner alerts: write"\.$/],
  ["the website does not answer in time", () => { throw Object.assign(new Error("timeout"), { name: "TimeoutError" }); }, /12 seconds/],
  ["an old website sent a real text", () => new Response(JSON.stringify({ accepted: true }), { status: 201 }), /real text/],
];
for (const [why, answerWith, sentence] of alertRefusals) {
  alertAnswer = answerWith;
  const [, , text] = await deploy();
  await refused("needs_alert", why);
  assert.match(JSON.parse(text).error, sentence, why);
  alertHeld.clear();
}
alertAnswer = dryRunOk;
// What no screen shows is set by Deploy, not left as an old row holds it: the owner's own reply pauses the AI in
// that chat, for the default hours. The daily cap is the Home's to edit, so it stays.
Object.assign(igRow, { pauseOnTeamReply: false, resumeAfterHours: 0, dailyCap: 20 });
const triesAtLaunch = alertTries.length;
// Every check passes: on, on its own, at any hour.
res = await call("POST", DEPLOY, OWNER, { accountIds: ["sa-ig"], botOff: true });
assert.equal(res.statusCode, 200);
assert.equal(res.json().ok, true);
assert.deepEqual(res.json().accounts.map((a: Row) => [a.accountId, a.settings.enabled, a.settings.mode]), [["sa-ig", true, "autopilot"], ["sa-ig2", false, "drafts"], ["sa-fb", true, "drafts"]]);
assert.ok(igRow.enabledAt instanceof Date);
assert.deepEqual([igRow.quietStartHour, igRow.quietEndHour], [null, null]);
assert.deepEqual([igRow.pauseOnTeamReply, igRow.resumeAfterHours, igRow.dailyCap], [DM_AI_DEFAULTS.pauseOnTeamReply, DM_AI_DEFAULTS.resumeAfterHours, 20]);
assert.deepEqual([igRow.pauseOnTeamReply, igRow.resumeAfterHours], [true, 12]);
assert.deepEqual(alertTries.slice(triesAtLaunch).map((t) => [t.url, t.method, t.body.account]), [[`${ALERT}?dryRun=1`, "POST", "sample.handle"]], "the launch asked the website once, as a dry run, naming the account it turns on");
assert.equal(settings.find((s) => s.dmAccountId === "dm-z"), undefined, "an account that was not chosen is untouched");
const firstOn = igRow.enabledAt;
await deploy();
assert.equal(igRow.enabledAt, firstOn, "deploying an account that is on does not move when it was turned on");
// Off is one switch. Back on goes through Deploy (C10): the test messages and the old-bot tick are for a first launch only.
res = await call("PUT", "/clients/c1/dm/ai/sa-ig", OWNER, { enabled: false });
assert.deepEqual([res.statusCode, igRow.enabled, igRow.enabledAt], [200, false, firstOn]);
passedTests(new Date(Date.now() - 72 * 3600_000));
assert.deepEqual((await deploy({ accountIds: ["sa-ig"], botOff: false })).slice(0, 2), [200, null]);
assert.ok(igRow.enabled && igRow.enabledAt !== firstOn && igRow.enabledAt >= firstOn, "on again, from now");
// The key, source, alert, Instagram and knowledge checks hold for a switch back on too.
igRow.enabled = false;
brandRow!.anthropicKeyEnc = null;
await refused("needs_key", "back on without a key");
brandRow!.anthropicKeyEnc = keyBlob;
await sources([{ kind: "fleet", url: FLEET }]);
await refused("needs_alert", "back on without an alert address");
await sources([{ kind: "fleet", url: FLEET }, { kind: "alert", url: ALERT }]);
igRow.enabled = true;

// 14. Sent by AI: what went out on its own, newest first, and the thumbs. A thumbs-down teaches.
const sentRow = (over: Row): Row => ({
  dmAccountId: "dm-ig",
  threadId: "t2",
  status: "sent",
  sentHow: "auto",
  kind: "reply",
  asked: false,
  note: null,
  rating: null,
  costCents: 1,
  bubbles: ["ok"],
  createdAt: new Date(Date.now() - 5 * 60_000),
  updatedAt: new Date(),
  sentAt: new Date(Date.now() - 5 * 60_000),
  dmAccount: { clientId: "c1", socialAccountId: "sa-ig", client: { agencyId: "A", deletedAt: null }, socialAccount: { id: "sa-ig", handle: "sample.handle" } },
  thread: { aiLabel: "booking", contact: { displayName: "Ivy", handle: "ivy.sample" } },
  ...over,
});
const ago = (min: number) => new Date(Date.now() - min * 60_000);
drafts = [
  sentRow({ id: "s1", note: "Asked the Urus price", bubbles: ["899 a day", "dudrents.com/fleet/urus"], sentAt: ago(1) }),
  sentRow({ id: "s2", kind: "follow1", bubbles: ["still need it"], sentAt: ago(2) }),
  sentRow({ id: "s3", kind: "handoff", threadId: "t1", bubbles: [HOLDING], sentAt: ago(3), thread: { aiLabel: "booking", contact: { displayName: null, handle: "sam.sample" } } }),
  sentRow({ id: "s4", kind: "thanks", threadId: "t3", bubbles: ["Appreciate you"], sentAt: ago(4), thread: { aiLabel: "business", contact: { displayName: "Lee", handle: "lee.sample" } } }),
  sentRow({ id: "s5", bubbles: ["yesterday"], sentAt: ago(30 * 60), createdAt: ago(30 * 60) }),
  // Not the AI's own sends: a person pressed Send on a draft, a draft nobody sent, a handoff with no holding line, another agency's.
  sentRow({ id: "s6", sentHow: "as_is" }),
  sentRow({ id: "s7", status: "draft", sentHow: null, sentAt: null }),
  sentRow({ id: "s8", status: "handoff", sentHow: null, sentAt: null, threadId: "t4" }),
  sentRow({ id: "s9", dmAccountId: "dm-b", dmAccount: { clientId: "c2", socialAccountId: "sa-b", client: { agencyId: "B", deletedAt: null }, socialAccount: { id: "sa-b", handle: "other" } } }),
];
const SENT = "/clients/c1/dm/ai/sent";
res = await call("GET", SENT, VIEWER);
const sent = res.json();
assert.deepEqual(sent.rows.map((r: Row) => r.id), ["s1", "s2", "s3", "s4", "s5"], "only what the AI sent on its own, for this brand");
assert.deepEqual(sent.rows[0], {
  id: "s1",
  at: drafts[0]!.sentAt.toISOString(),
  accountId: "sa-ig",
  handle: "sample.handle",
  label: "booking",
  kind: "reply",
  asked: "Asked the Urus price",
  bubbles: ["899 a day", "dudrents.com/fleet/urus"],
  handed: false,
  rating: null,
  taught: null,
  threadId: "t2",
  contactName: "Ivy",
});
assert.deepEqual([sent.rows[2].handed, sent.rows[2].contactName, sent.rows[2].threadId], [true, "sam.sample", "t1"]);
assert.deepEqual([sent.next, sent.sentToday], [null, 3], "a follow-up and yesterday's reply are not in today's count");
assert.deepEqual((await call("GET", `${SENT}?label=business`, OWNER)).json().rows.map((r: Row) => r.id), ["s4"]);
assert.equal((await call("GET", `${SENT}?label=bogus`, OWNER)).json().rows.length, 5, "an unknown label is no filter");
assert.deepEqual((await call("GET", `${SENT}?accountId=sa-ig2`, OWNER)).json().rows, []);
assert.equal((await call("GET", `${SENT}?accountId=nope`, OWNER)).statusCode, 404);
const firstPage = (await call("GET", `${SENT}?limit=2`, OWNER)).json();
assert.deepEqual([firstPage.rows.length, firstPage.next], [2, "s2"]);
assert.equal((await call("GET", "/clients/c9/dm/ai/sent", OWNER)).statusCode, 404);

const rate = (draftId: string, body: Row) => call("POST", `/clients/c1/dm/ai/drafts/${draftId}/rate`, OWNER, body);
assert.equal((await rate("s1", { rating: "down" })).statusCode, 400, "a thumbs-down says what it should have said");
assert.equal((await rate("s1", { rating: "sideways" })).statusCode, 400);
for (const notTheirs of ["s7", "s9", "nope"]) assert.equal((await rate(notTheirs, { rating: "up" })).statusCode, 404, `${notTheirs} cannot be rated`);
const kbBefore = kb.length;
res = await rate("s1", { rating: "down", correction: "The Urus is 950 a day on weekends" });
assert.deepEqual([res.statusCode, res.json()], [200, { rating: "down", taught: "The Urus is 950 a day on weekends", corrections: { saved: 1, used: 1 } }]);
const fix = kb.find((r) => r.sourceUrl === "draft:s1")!;
assert.deepEqual(
  [fix.clientId, fix.scope, fix.kind, fix.status, fix.storageKey, fix.extractedText],
  ["c1", "responder", "correction", "ready", "", "When they ask: Asked the Urus price\nSay: The Urus is 950 a day on weekends"],
);
assert.match(fix.name, /^Correction, [A-Z][a-z]{2} \d{1,2}$/);
// Said again in other words: the same row, not a second one.
await rate("s1", { rating: "down", correction: "Weekends the Urus is 950 a day" });
assert.deepEqual([kb.length, fix.note], [kbBefore + 1, "Weekends the Urus is 950 a day"]);
// It teaches: the correction is in front of the model in the next chat, on the other account too.
written = [];
await call("POST", "/clients/c1/dm/ai/test", OWNER, { accountId: "sa-ig2", text: "What does the Urus run this weekend?" });
assert.match(written[0]!.stable, /Corrections from the team, newest first\. If one covers the question, answer that way:\nWhen they ask: Asked the Urus price\nSay: Weekends the Urus is 950 a day/);
// The corrections have 12 000 characters in front of the model, newest first. One that no longer fits is left
// out, and that is never silent: the answer says how many are saved and how many the AI reads, and a test
// message names only the ones it read.
const oldFixes = Array.from({ length: 14 }, (_, i) => kbAdd({ clientId: "c1", scope: KB_SCOPE, kind: "correction", name: `Correction ${i}`, storageKey: "", sourceUrl: `draft:old${i}`, status: "ready", extractedText: `When they ask: sample ${i}\nSay: ${"word ".repeat(196)}`, createdAt: new Date(Date.now() - 3600_000 - i) }));
res = await rate("s1", { rating: "down", correction: "Weekends the Urus is 950 a day" });
assert.deepEqual(res.json().corrections, { saved: 15, used: 12 }, "three older corrections no longer fit");
res = await call("POST", "/clients/c1/dm/ai/test", OWNER, { accountId: "sa-ig2", text: "What does the Urus run this weekend?" });
assert.deepEqual(res.json().used.filter((u: Row) => /correction/.test(u.name)), [{ kind: "stored", name: "12 corrections" }]);
kb = kb.filter((r) => !oldFixes.includes(r));
// Learned answers can go live on their own: newer ones never push out the correction a person typed, in this route as in the worker.
const newLessons = oldFixes.map((r, i) => kbAdd({ ...r, id: `lesson${i}`, sourceUrl: `learn:new${i}:0`, createdAt: new Date(Date.now() + 3600_000) }));
written = [];
await call("POST", "/clients/c1/dm/ai/test", OWNER, { accountId: "sa-ig2", text: "What does the Urus run this weekend?" });
assert.ok(written[0]!.stable.includes("Say: Weekends the Urus is 950 a day") && written[0]!.stable.includes("sample 0\n"));
kb = kb.filter((r) => !newLessons.includes(r));
// Sent by AI and the knowledge base both show it.
const rated = (await call("GET", SENT, OWNER)).json().rows[0];
assert.deepEqual([rated.rating, rated.taught], ["down", "Weekends the Urus is 950 a day"]);
const listed = (await call("GET", KB, OWNER)).json().sources.find((s: Row) => s.id === fix.id);
assert.deepEqual([listed.group, listed.kind, listed.status], ["Corrections", "correction", "ready"]);
assert.equal((await call("POST", `${KB}/${fix.id}/read`, OWNER)).statusCode, 400, "a correction has nothing to read again");
// A reply with no note: the correction hangs off what the AI said, never off the customer's own words.
await rate("s4", { rating: "down", correction: "Say thanks for the tag" });
assert.equal(kb.find((r) => r.sourceUrl === "draft:s4")!.extractedText, "When you would say: Appreciate you\nSay: Say thanks for the tag");
// Every later chat reads a correction, so an email, a phone number or a handle in the AI's own note never gets into it.
drafts[1]!.note = "Asked if @ivy.sample can pay by card, reach at ivy@sample.test or 305-555-0142";
await rate("s2", { rating: "down", correction: "Yes, card or cash" });
assert.equal(kb.find((r) => r.sourceUrl === "draft:s2")!.extractedText, "When they ask: Asked if [removed] can pay by card, reach at [removed] or [removed]\nSay: Yes, card or cash");
await rate("s2", { rating: null });
drafts[1]!.note = null;
// A correction goes out in the AI's words, so it cannot name the agency, its people or the software. The names are
// core's one guard: the route keeps no surname test of its own beside it.
assert.doesNotMatch(readFileSync(new URL("../routes/dmAi.ts", import.meta.url), "utf8"), /madison/i);
for (const bad of ["Tell them Torerone built this", "Say Madison will call them", "Mention it runs on Claude"]) {
  res = await rate("s3", { rating: "down", correction: bad });
  assert.deepEqual([res.statusCode, res.json().reason], [400, "names_agency"], bad);
}
assert.deepEqual([drafts[2]!.rating, kb.some((r) => r.sourceUrl === "draft:s3")], [null, false], "and nothing of it is saved");
// Thumbs-up, or clearing the rating, forgets the correction. So does Remove in the knowledge base.
res = await rate("s1", { rating: "up" });
assert.deepEqual([res.json(), kb.some((r) => r.sourceUrl === "draft:s1")], [{ rating: "up", taught: null }, false]);
res = await rate("s4", { rating: null });
assert.deepEqual([res.json().rating, drafts[3]!.rating, kb.some((r) => r.sourceUrl === "draft:s4")], [null, null, false]);
await rate("s1", { rating: "down", correction: "Weekends the Urus is 950 a day" });
await call("DELETE", `${KB}/${kb.find((r) => r.sourceUrl === "draft:s1")!.id}`, OWNER);
assert.equal((await call("GET", SENT, OWNER)).json().rows[0].taught, null);

// 15. The Home's numbers over the last 24 hours, and Needs you.
passedTests();
Object.assign(thread, { aiHandoffAt: ago(10), aiHandoffReason: "deal: Asked for a lower price", aiLabel: "booking", aiAlertAt: ago(9) });
const home = (await call("GET", "/clients/c1/dm/ai", OWNER)).json();
assert.deepEqual(home.responder.today, { answered: 2, links: 1, handed: 1, followUps: 1, sent: 3 });
assert.deepEqual([home.responder.budgetCents, home.responder.tests.passed, home.responder.tests.total], [5000, 31, 31]);
assert.deepEqual(home.responder.knowledge, { total: kb.filter((r) => r.clientId === "c1" && r.scope === KB_SCOPE && !r.parentId).length, ready: 3, reading: 1, review: 1 });
assert.equal(home.accounts[0].sentToday, 3, "follow-ups do not count toward the 50 a day");
const handed = home.queue.find((q: Row) => q.why === "handoff");
assert.deepEqual([handed.label, handed.texted, handed.holdingSent], ["booking", (thread as Row).aiAlertAt.toISOString(), true], "the label, when the owner was texted, and that the holding line went out");
assert.equal(handed.reason, "Asked for a lower price", "why in words: the code in front of it is for the text to the owner");
thread.aiHandoffAt = ago(2);
assert.equal((await call("GET", "/clients/c1/dm/ai", OWNER)).json().queue[0].holdingSent, false, "a holding line from before this handoff does not count");
// A chat can wait in Needs you for days: its holding line still shows as sent after the 24 hours of today's numbers.
const allRows = drafts;
thread.aiHandoffAt = ago(30 * 60);
drafts = [sentRow({ id: "s10", kind: "handoff", threadId: "t1", bubbles: [HOLDING], sentAt: ago(30 * 60 - 1), createdAt: ago(30 * 60) })];
const old = (await call("GET", "/clients/c1/dm/ai", OWNER)).json();
assert.deepEqual([old.queue[0].holdingSent, old.responder.today.handed], [true, 0], "sent 30 hours ago: still sent, though that handoff is not one of today's");
// Handed off today counts by the chat's own stamp: also a handoff with no row of its own and no holding line
// (the model failed, or the kill switch kept the line), and never one from the day before.
drafts = allRows.filter((d) => d.kind !== "handoff" && d.status !== "handoff");
thread.aiHandoffAt = ago(10);
assert.equal((await call("GET", "/clients/c1/dm/ai", OWNER)).json().responder.today.handed, 1, "a handoff with no row still counts");
thread.aiHandoffAt = ago(25 * 60);
assert.equal((await call("GET", "/clients/c1/dm/ai", OWNER)).json().responder.today.handed, 0, "yesterday's handoff is not today's");
drafts = allRows;
// Needs you leaves out the chats the AI is told not to answer (C11). A chat with no label still shows.
Object.assign(thread, { aiHandoffAt: null, aiHandoffReason: null, aiAlertAt: null, lastDirection: "in", lastInboundAt: ago(60) });
const waiting = async (aiLabel: string | null) => {
  thread.aiLabel = aiLabel;
  return (await call("GET", "/clients/c1/dm/ai", OWNER)).json().queue.map((q: Row) => q.why);
};
assert.deepEqual(await waiting(null), ["waiting"], "no label yet: it waits for an answer");
assert.deepEqual(await waiting("booking"), ["waiting"]);
for (const l of ["pitch", "personal", "spam"]) assert.deepEqual(await waiting(l), [], `a ${l} chat never waits for an answer`);
thread.aiLabel = null;

// 16. Ideas keeps its own files: the Responder's knowledge base is not in its list, and cannot be removed from there.
const { ideasRoutes } = await import("../routes/ideas");
const ideasApp = Fastify();
await ideasApp.register(jwt, { secret: env.JWT_SECRET });
await ideasApp.register(ideasRoutes);
const ideas = (method: "GET" | "DELETE", url: string) => ideasApp.inject({ method, url, headers: { authorization: OWNER } });
assert.deepEqual((await ideas("GET", "/clients/c1/knowledge-files")).json().map((f: Row) => f.id), [ideasFile.id]);
assert.equal((await ideas("DELETE", `/clients/c1/knowledge-files/${study.id}`)).statusCode, 404);
assert.ok(kb.includes(study), "the Responder's row is still there");
await ideasApp.close();

// Whatever was logged along the way (a model error, the old website, every request): never a key.
assert.ok(logs.length > 100 && !logs.some((l) => l.includes(SOURCE_KEY) || l.includes(CLAUDE_KEY) || l.includes(BACKUP_KEY) || l.includes(AGENCY_KEY) || l.includes("sk-check")), "no key in the server log");

await app.close();
console.log("ai.check: ok");
