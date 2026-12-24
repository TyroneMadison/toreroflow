import { z } from "zod";
import type { DmStage } from "./dm";
import {
  DM_AI_FACTS,
  dmAiLinkKey,
  DM_AI_TOPIC_INFO,
  DM_AI_UNREADABLE,
  dmAiDeniesBot,
  dmAiGuard,
  dmAiHandoffMatch,
  dmAiNamesCar,
  dmAiNoAnswer,
  dmAiOptOut,
  dmAiOptOutIn,
  dmAiPrompt,
  dmAiTranscript,
  readDmAiDecision,
  readDmAiQuote,
  type DmAiCar,
  type DmAiChannel,
  type DmAiDecision,
  type DmAiFacts,
  type DmAiFee,
  type DmAiHandoffCode,
  type DmAiLabel,
  type DmAiLine,
  type DmAiPrompt,
  type DmAiQuote,
  type DmAiQuoteAsk,
  type DmAiSettings,
} from "./dmAi";
import { dmAiOnKeys, type DmAiErrorKind } from "./dmAiError";

/**
 * AI replies, per brand: live read-only JSON sources (the brand's fleet,
 * specials, articles and so on), the contact email, the automated-assistant
 * line and the brand's own Claude key. The worker and Try a test message both
 * go through dmAiTurn, so what the test shows is what a chat gets.
 *
 * Sources are fetched with the brand's source key, cached one minute per
 * client, and scrubbed of anything private before the model sees them. When a
 * source the question depends on cannot be read, the chat goes to the team
 * instead of the model guessing.
 */

export const DM_AI_SOURCE_KINDS = ["fleet", "chauffeur", "yachts", "tolls", "articles", "promos", "hotels", "page", "alert"] as const;
export type DmAiSourceKind = (typeof DM_AI_SOURCE_KINDS)[number];

/** topic: the questions that depend on the source, for the fail-safe (knowledgeGap). */
export const DM_AI_SOURCE_INFO: Record<DmAiSourceKind, { label: string; topic: RegExp | null }> = {
  fleet: {
    label: "Fleet and availability",
    topic:
      /\b(cars?|rent|rental|renting|available|availability|book|booking|reserve|today|tomorrow|tonight|weekend|this week|next week|dates?|how much|prices?|rates?|per day|a day|budget|lambo|lamborghini|urus|huracan|ferrari|rolls|royce|ghost|cullinan|g[ -]wagon|mercedes|benz|amg|maybach|bmw|porsche|corvette|escalade|cadillac|mclaren|bentley|range rover|suv)\b/i,
  },
  // Yachts, chauffeur and hotels are read into the prompt only on their own topic (ON_TOPIC), so their words are in English and Spanish.
  chauffeur: { label: "Chauffeur service", topic: /\b(chauffeurs?|drivers?|driven|sprinter|airports?|black car|ch[o\u00F3]fer(?:es)?|conductor(?:es)?|aeropuertos?|traslados?)\b/i },
  yachts: { label: "Yacht charters", topic: /\b(yachts?|boats?|charters?|yates?|barcos?|botes?|lanchas?|veleros?|embarcaci[o\u00F3]n(?:es)?)\b/i },
  tolls: { label: "Tolls and deposits", topic: /\b(tolls?|sunpass|deposits?)\b/i },
  articles: { label: "Articles", topic: null },
  promos: {
    label: "Specials and promo codes",
    topic: /\b(promos?|codes?|deals?|specials?|discounts?|sale|offers?|coupons?|holiday|black friday|cyber monday|christmas|thanksgiving|new year)\b/i,
  },
  hotels: { label: "Hotels and concierge", topic: /\b(hotels?|concierge|resort|front desk|hoteles|hospedaje|alojamiento|conserje(?:r[i\u00ED]a)?|recepci[o\u00F3]n)\b/i },
  page: { label: "Web page", topic: null },
  // Where the text to the owner goes when a chat is handed off. It is written to, never read as knowledge.
  alert: { label: "Owner text alerts", topic: null },
};

export interface DmAiSource {
  kind: DmAiSourceKind;
  url: string;
  /** alert only: the US number the text goes to, +1 and ten digits. Missing: the number the website holds. */
  to?: string;
}

/** A US phone number however it is typed, as +1 and ten digits. Null when it is not one. */
export function usPhone(typed: string): string | null {
  const digits = typed.replace(/[\s().+-]/g, "").replace(/^1(?=\d{10}$)/, "");
  return /^[2-9]\d{2}[2-9]\d{6}$/.test(digits) ? `+1${digits}` : null;
}

export interface DmAiBrandSettings {
  sources: DmAiSource[];
  sourceHeader: string;
  sourceKey: string | null;
  contactEmail: string | null;
  disclose: boolean;
  discloseText: string;
  anthropicKey: string | null;
  /** Takes over when the first key is refused, out of credit or at its limit (dmAiOnKeys). */
  backupKey: string | null;
}

/** What the API sends the app: never a key, only whether one is saved and its last 4. */
export interface DmAiBrandView {
  sources: DmAiSource[];
  sourceHeader: string;
  hasSourceKey: boolean;
  sourceKeyLast4: string | null;
  contactEmail: string | null;
  disclose: boolean;
  discloseText: string;
  hasAnthropicKey: boolean;
  anthropicKeyLast4: string | null;
  hasBackupKey: boolean;
  backupKeyLast4: string | null;
  updatedAt: string | null;
}

const HEADER_RE = /^[A-Za-z0-9-]{1,60}$/;
const DASHES = /\s*[\u2013\u2014\u2015]\s*/g;
const noDashes = (s: string) => s.replace(DASHES, ", ").trim();
const isSource = (x: unknown): x is DmAiSource =>
  !!x && (DM_AI_SOURCE_KINDS as readonly unknown[]).includes((x as DmAiSource).kind) && typeof (x as DmAiSource).url === "string" && /^https:\/\//i.test((x as DmAiSource).url);

/** A DmAiBrand row (or none) as settings, with the backup key when the row comes through db withBackupKey. A key that cannot be decrypted reads as no key. */
export function dmAiBrandOf(row: Record<string, unknown> | null | undefined, decrypt: (s: string) => string): DmAiBrandSettings {
  const r = row ?? {};
  const key = (v: unknown) => {
    if (typeof v !== "string" || !v) return null;
    try {
      return decrypt(v) || null;
    } catch {
      return null;
    }
  };
  return {
    sources: (Array.isArray(r.sources) ? r.sources.filter(isSource) : []).slice(0, 10).map((s) => {
      const to = s.kind === "alert" && typeof s.to === "string" ? usPhone(s.to) : null;
      return { kind: s.kind, url: s.url, ...(to ? { to } : {}) };
    }),
    sourceHeader: typeof r.sourceHeader === "string" && HEADER_RE.test(r.sourceHeader) ? r.sourceHeader : "Authorization",
    sourceKey: key(r.sourceKeyEnc),
    contactEmail: typeof r.contactEmail === "string" && r.contactEmail.trim() ? r.contactEmail.trim() : null,
    disclose: r.disclose !== false,
    discloseText: typeof r.discloseText === "string" ? r.discloseText : "",
    anthropicKey: key(r.anthropicKeyEnc),
    backupKey: key(r.backupKeyEnc),
  };
}

export function dmAiBrandViewOf(row: Record<string, unknown> | null | undefined, decrypt: (s: string) => string): DmAiBrandView {
  const b = dmAiBrandOf(row, decrypt);
  return {
    sources: b.sources,
    sourceHeader: b.sourceHeader,
    hasSourceKey: !!b.sourceKey,
    sourceKeyLast4: b.sourceKey?.slice(-4) ?? null,
    contactEmail: b.contactEmail,
    disclose: b.disclose,
    discloseText: b.discloseText,
    hasAnthropicKey: !!b.anthropicKey,
    anthropicKeyLast4: b.anthropicKey?.slice(-4) ?? null,
    hasBackupKey: !!b.backupKey,
    backupKeyLast4: b.backupKey?.slice(-4) ?? null,
    updatedAt: row?.updatedAt instanceof Date ? row.updatedAt.toISOString() : null,
  };
}

const claudeKey = z
  .string()
  .trim()
  .regex(/^sk-ant-[A-Za-z0-9_-]{20,300}$/, "a Claude API key starts with sk-ant-")
  .nullable()
  .optional();

/** PUT /clients/:id/dm/ai/brand. Partial: only what changed. A key set to null is removed. */
export const dmAiBrandPatchSchema = z
  .object({
    sources: z
      .array(
        z
          .object({
            kind: z.enum(DM_AI_SOURCE_KINDS),
            url: z.string().trim().url().max(500).refine((u) => /^https:\/\//i.test(u), "sources must start with https://"),
            to: z.string().max(40).refine((t) => usPhone(t) !== null, "the number for text alerts must be a US phone number with its area code").transform((t) => usPhone(t)!).optional(),
          })
          .strict()
          .refine((s) => s.kind === "alert" || s.to === undefined, "only the address for text alerts takes a phone number"),
      )
      .max(10)
      .optional(),
    sourceHeader: z.string().regex(HEADER_RE).optional(),
    sourceKey: z.string().trim().min(8).max(500).nullable().optional(),
    contactEmail: z.string().trim().email().max(200).nullable().optional(),
    disclose: z.boolean().optional(),
    discloseText: z.string().max(300).transform(noDashes).optional(),
    anthropicKey: claudeKey,
    backupKey: claudeKey,
  })
  .strict();
export type DmAiBrandPatch = z.infer<typeof dmAiBrandPatchSchema>;

/** The automated-assistant line, the brand's own or the default. */
export const dmAiDisclosureText = (brand: string, text: string): string =>
  noDashes(text) || `Hi, you are chatting with ${brand}'s automated assistant. Ask for a real person anytime.`;

/** The header the source key goes in. Authorization gets "Bearer " unless the key already has a scheme. */
export function sourceHeaders(b: Pick<DmAiBrandSettings, "sourceHeader" | "sourceKey">): Record<string, string> {
  if (!b.sourceKey) return {};
  const bearer = b.sourceHeader.toLowerCase() === "authorization" && !b.sourceKey.includes(" ");
  return { [b.sourceHeader]: bearer ? `Bearer ${b.sourceKey}` : b.sourceKey };
}

// ---------------------------------------------------------------------------
// Fetching
// ---------------------------------------------------------------------------

export interface DmKnowledgeResult {
  kind: DmAiSourceKind;
  url: string;
  label: string;
  ok: boolean;
  /** A short plain message ("HTTP 401", "timed out", "not JSON"), never the key. */
  error: string | null;
  data: unknown;
  fetchedAt: Date;
}
export interface DmKnowledge {
  results: DmKnowledgeResult[];
}

const CACHE_MS = 60_000;
/** A website that takes longer than this is not waited for while there is a copy no older than STALE_MS: the worker reads every source each 10 minutes (keepWarm). */
const WAIT_MS = 1_000;
const STALE_MS = 15 * 60_000;
const MAX_BYTES = 1_000_000;
// ponytail: per process; a shared cache if the worker or the API ever runs as more than one.
const cache = new Map<string, DmKnowledgeResult>();
/** The reads on their way: two turns at once share one. */
const reading = new Map<string, Promise<DmKnowledgeResult>>();
/** Checks start each case clean. */
export const clearDmKnowledgeCache = (): void => (cache.clear(), reading.clear());

/** A site that was only slow or away for a moment. Anything else (a refused key, a page that is no JSON) would answer the same again. */
const PASSING = /^(?:timed out|could not connect|HTTP 5\d\d)$/;
/** One read, and one more right away when the first one failed in passing: a read takes two timeouts at most. */
async function readSource(...a: Parameters<typeof readOnce>): Promise<DmKnowledgeResult> {
  const r = await readOnce(...a);
  return PASSING.test(r.error ?? "") ? readOnce(...a) : r;
}

async function readOnce(s: DmAiSource, headers: Record<string, string>, fetchImpl: typeof fetch, timeoutMs: number, now: Date): Promise<DmKnowledgeResult> {
  const base = { kind: s.kind, url: s.url, label: DM_AI_SOURCE_INFO[s.kind].label, fetchedAt: now };
  const fail = (error: string): DmKnowledgeResult => ({ ...base, ok: false, error, data: null });
  try {
    // Never follow a redirect: the key would go wherever it points, and so would the read.
    const res = await fetchImpl(s.url, { headers: { Accept: "application/json", ...headers }, redirect: "manual", signal: AbortSignal.timeout(timeoutMs) });
    if (res.status >= 300 && res.status < 400) return fail("redirected");
    if (!res.ok) return fail(`HTTP ${res.status}`);
    if (!/json/i.test(res.headers.get("content-type") ?? "")) return fail("not JSON");
    if (Number(res.headers.get("content-length") ?? 0) > MAX_BYTES) return fail("too large");
    const text = await res.text();
    if (text.length > MAX_BYTES) return fail("too large");
    try {
      return { ...base, ok: true, error: null, data: JSON.parse(text) };
    } catch {
      return fail("not JSON");
    }
  } catch (e) {
    const name = (e as { name?: string } | null)?.name;
    return fail(name === "TimeoutError" || name === "AbortError" ? "timed out" : "could not connect");
  }
}

/**
 * Every source of the brand, in parallel, each read cached for one minute per
 * client. A failed read is never cached, so the next call reads it again: one
 * slow answer must not stand for a minute. A website that is only slow answers
 * from its copy of the last minutes, and the slow read is there for the next
 * turn. fresh skips all of that. The alert source is skipped: it is not knowledge. A fleet that does not list the
 * delivery fees gets them from the site's quote of its first car, kept with it
 * for the same minute.
 */
export async function fetchDmKnowledge(
  clientId: string,
  b: Pick<DmAiBrandSettings, "sources" | "sourceHeader" | "sourceKey">,
  opts: { now?: Date; fetchImpl?: typeof fetch; timeoutMs?: number; fresh?: boolean; waitMs?: number } = {},
): Promise<DmKnowledge> {
  const now = opts.now ?? new Date();
  const headers = sourceHeaders(b);
  const timeoutMs = opts.timeoutMs ?? 6000;
  const results = await Promise.all(
    b.sources.filter((s) => s.kind !== "alert").map(async (s) => {
      const key = `${clientId}|${s.kind}|${s.url}`;
      const hit = opts.fresh ? undefined : cache.get(key);
      const age = hit ? now.getTime() - hit.fetchedAt.getTime() : Infinity;
      if (hit && age < CACHE_MS) return hit;
      let run = opts.fresh ? undefined : reading.get(key);
      if (!run) {
        run = read(s, key).finally(() => {
          if (reading.get(key) === run) reading.delete(key);
        });
        reading.set(key, run);
      }
      return hit && age < STALE_MS ? Promise.race([run, new Promise<DmKnowledgeResult>((r) => setTimeout(r, opts.waitMs ?? WAIT_MS, hit))]) : run;
    }),
  );
  return { results };

  async function read(s: DmAiSource, key: string): Promise<DmKnowledgeResult> {
    const from = Date.now();
    // A web page source never gets the key: it is for the brand's own JSON sources.
    const r = await readSource(s, s.kind === "page" ? {} : headers, opts.fetchImpl ?? fetch, timeoutMs, now);
    const d = obj(r.data);
    const slug = s.kind === "fleet" && Array.isArray(d.cars) && !Array.isArray(d.delivery) ? obj(d.cars[0]).slug : null;
    if (typeof slug === "string") {
      // In the time the fleet left of its two tries, so a reply never waits longer for it.
      const left = Math.max(0, Math.floor((2 * timeoutMs - (Date.now() - from)) / 2));
      const q = await fetchDmQuote({ ...b, sources: [s] }, { slug, days: 1, start: "", area: "" }, { now, fetchImpl: opts.fetchImpl, timeoutMs: left });
      if (q) r.data = { ...d, delivery: q.delivery };
    }
    if (r.ok) cache.set(key, r);
    else cache.delete(key);
    return r;
  }
}

// ---------------------------------------------------------------------------
// What the model reads
// ---------------------------------------------------------------------------

const PRIVATE_KEY =
  /(revenue|financ|payout|commission|profit|earning|ledger|invoice|payment|owed|partner|split|investor|owner|cost|vin|plate|licen[cs]e|mileage|(?<!per)customer|renter|guest_?name|driver_?name|phone|email|address|birth|dob|token|secret|password|api_?key|ssn)/i;
const EMAIL_RE = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
const PHONE_RE = /(?<![\w-])(?:\+?1[\s.-]?)?\(?\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}(?![\w-])/g;
const INTL_PHONE_RE = /\+\d{1,3}[\s().-]?(?:\d[\s().-]?){6,13}\d/g;

/** A copy without private keys, and with emails and phone numbers inside text removed. */
export function scrubKnowledge(value: unknown): unknown {
  if (typeof value === "string") return value.replace(EMAIL_RE, "[removed]").replace(INTL_PHONE_RE, "[removed]").replace(PHONE_RE, "[removed]");
  if (Array.isArray(value)) return value.map(scrubKnowledge);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).filter(([k]) => !PRIVATE_KEY.test(k)).map(([k, v]) => [k, scrubKnowledge(v)]));
  }
  return value;
}

const DAY_MS = 86_400_000;
/** ["2026-12-03", "2026-12-04", "2026-12-06"] as "2026-12-03 to 2026-12-04, 2026-12-06". */
function dateRanges(dates: unknown): string {
  const days = [...new Set((Array.isArray(dates) ? dates : []).filter((d): d is string => typeof d === "string" && /^\d{4}-\d{2}-\d{2}$/.test(d)))].sort();
  const out: string[] = [];
  let start = "";
  let prev = "";
  for (const d of [...days, ""]) {
    if (prev && d && Date.parse(d) - Date.parse(prev) === DAY_MS) {
      prev = d;
      continue;
    }
    if (start) out.push(start === prev ? start : `${start} to ${prev}`);
    start = prev = d;
  }
  return out.join(", ") || "none";
}

/** The dates between the open ones, as dateRanges writes them. Said outright: a model that only sees the open ranges can miss the gap. Empty when there is none. */
function bookedRanges(dates: unknown): string {
  const open = new Set(Array.isArray(dates) ? dates : []);
  const days = [...open].filter((d): d is string => typeof d === "string" && /^\d{4}-\d{2}-\d{2}$/.test(d)).sort();
  const gaps: string[] = [];
  // 400: a feed with one date years away never makes a long list.
  for (let t = Date.parse(days[0] ?? "") + DAY_MS; t < Date.parse(days.at(-1) ?? "") && gaps.length < 400; t += DAY_MS) {
    const d = new Date(t).toISOString().slice(0, 10);
    if (!open.has(d)) gaps.push(d);
  }
  return gaps.length ? dateRanges(gaps) : "";
}

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : {});

function fleetLines(d: Obj): string[] {
  const days = typeof d.days === "number" ? d.days : 30;
  return (d.cars as unknown[]).map((c) => {
    const car = obj(c);
    const st = obj(car.status);
    const label = String(st.label ?? st.state ?? "");
    const booked = bookedRanges(car.openDates);
    const deposit = typeof car.deposit === "number" ? ` Deposit $${car.deposit} refundable.` : "";
    return `- ${car.name} (${car.slug}): $${car.dailyRate}/day.${deposit} ${label}${st.freeFrom ? `, free from ${st.freeFrom}` : ""}. Open in the next ${days} days: ${dateRanges(car.openDates)}.${booked ? ` Not open: ${booked}.` : ""} Book: ${car.bookingUrl}`;
  });
}

const feesOf = (d: Obj): DmAiFee[] =>
  (Array.isArray(d.delivery) ? d.delivery : []).map(obj).filter((x) => typeof x.area === "string" && typeof x.fee === "number").map((x) => ({ area: x.area as string, fee: x.fee as number }));
/** The delivery fees as one line after the cars. Empty when the website did not give them. */
function deliveryLine(d: Obj): string {
  const fees = feesOf(d);
  return fees.length ? `\nDelivery fee: ${fees.map((x) => `${x.area} $${x.fee}`).join(", ")}. Pick up is free.` : "";
}

const BLOCK_CAP = 12000;

/** Guides as one line each (title, topic, link), so all 50 fit. */
function articleLines(d: Obj): string[] {
  return (d.articles as unknown[]).map((a) => {
    const x = obj(a);
    return `- ${x.title}${x.topic ? ` (${x.topic})` : ""}: ${x.url}`;
  });
}

/** The live sources as plain text: one line per car for the fleet and one for the delivery fees, compact JSON for the rest. */
export function knowledgeBlock(results: DmKnowledgeResult[]): string {
  return results
    .map((r) => {
      if (!r.ok) return `LIVE SOURCE: ${r.label}: could not be read just now.`;
      const data = scrubKnowledge(r.data);
      const d = obj(data);
      // The time of the read: it changes on every read, and this text is cached.
      delete d.generatedAt;
      const head = `LIVE SOURCE: ${r.label} (from ${typeof d.url === "string" ? d.url : r.url})`;
      if (Array.isArray(d.cars)) return `${head}\n${fleetLines(d).join("\n")}${deliveryLine(d)}`;
      if (Array.isArray(d.articles)) return `${head}\n${articleLines(d).join("\n")}`;
      const json = JSON.stringify(data) ?? "null";
      return `${head}\n${json.length > BLOCK_CAP ? `${json.slice(0, BLOCK_CAP)} ...(cut)` : json}`;
    })
    .join("\n\n");
}

/** The live fleet as the price check reads it: each car's own daily rate and deposit (dmAiGuard's cars). */
export const knowledgeCars = (results: DmKnowledgeResult[]): DmAiCar[] =>
  results
    .flatMap((r) => (r.ok && Array.isArray(obj(r.data).cars) ? (obj(r.data).cars as unknown[]) : []))
    .map(obj)
    .filter((c) => typeof c.name === "string" && typeof c.slug === "string" && typeof c.dailyRate === "number")
    .map((c) => ({ name: c.name as string, slug: c.slug as string, rate: c.dailyRate as number, deposit: typeof c.deposit === "number" ? c.deposit : null }));

/** The live delivery fees, as the price check reads them (dmAiGuard's fees). */
const knowledgeFees = (results: DmKnowledgeResult[]): DmAiFee[] => results.flatMap((r) => (r.ok && Array.isArray(obj(r.data).cars) ? feesOf(obj(r.data)) : []));

/** Every promo code the live sources hold: the values under a key named code. */
function promoCodes(results: DmKnowledgeResult[]): string[] {
  const found = new Set<string>();
  const walk = (v: unknown): void => {
    if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) typeof x === "string" && /^code$/i.test(k) && x.trim().length >= 4 ? found.add(x.trim()) : walk(x);
  };
  for (const r of results) if (r.ok && r.kind === "promos") walk(r.data);
  return [...found];
}

const norm = (u: string) => u.replace(/[.,!?]+$/, "").replace(/\/+$/, "").toLowerCase();

/** Every https link inside the read sources: the only links a reply may carry besides the account's own. Never a source API URL, of these or of the brand's other sources (all). */
export function knowledgeLinks(results: DmKnowledgeResult[], all = results): string[] {
  const api = new Set(all.map((r) => norm(r.url)));
  const found = new Map<string, string>();
  const walk = (v: unknown): void => {
    if (typeof v === "string") for (const u of v.match(/\bhttps:\/\/[^\s<>"')]+/gi) ?? []) found.set(norm(u), u.replace(/[.,!?]+$/, ""));
    else if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === "object") Object.values(v).forEach(walk);
  };
  for (const r of results) if (r.ok) walk(scrubKnowledge(r.data));
  return [...found].filter(([k]) => !api.has(k)).map(([, u]) => u);
}

/**
 * A website page the site reader must not store: a link the live sources give
 * (a car's booking page), or its direct parent (/fleet). What is on it is read
 * live at reply time, never kept.
 */
export function skipAsLive(url: string, liveLinks: string[]): boolean {
  const u = norm(url);
  return liveLinks.some((l) => {
    const k = norm(l);
    const parent = k.slice(0, k.lastIndexOf("/"));
    // The front page is never "the parent of a live page".
    return u === k || (u === parent && /^https:\/\/[^/]+\/./.test(parent));
  });
}

/** The first source that could not be read and that this message depends on. */
export function knowledgeGap(text: string | null | undefined, results: DmKnowledgeResult[]): { kind: DmAiSourceKind; why: string } | null {
  const t = text ?? "";
  const r = results.find((x) => !x.ok && DM_AI_SOURCE_INFO[x.kind].topic?.test(t));
  return r ? { kind: r.kind, why: `${r.label} could not be read just now` } : null;
}

// ---------------------------------------------------------------------------
// The knowledge base: what is pinned in every prompt, what is picked per chat
// ---------------------------------------------------------------------------

/** The largest file the knowledge base takes, in MB: the screen, the API and the worker's reader hold the same line. */
export const DM_AI_FILE_MAX_MB = 200;

/** One knowledge row, as plain data: the caller reads the rows, core never does. */
export interface DmAiDoc {
  /** correction and study are pinned; page, transcript, pdf, text and image are picked per chat; book only for the few answers a chat gets out of it. */
  kind: string;
  /** The line above its text: "dudrents.com/faq", a file name, a video title. */
  title: string;
  text: string;
  /** Rows marked review or failed are never used. */
  status?: string | null;
  /** A correction learned from the owner's DMs, not one a person typed. */
  learned?: boolean;
}

const PICKED_KINDS = ["page", "transcript", "pdf", "text", "image"];

/** A file the brand sells (KnowledgeFile.kind "book"): a chat gets this many answers out of it, then only its link. */
export const DM_AI_BOOK_FREE = 3;
/** The reason on the row of a reply that used one up. It stays on the row when it is sent: the count reads it. */
export const DM_AI_BOOK_WHY = "Answered from the ebook";
/** What the ebook teaches, in English and Spanish: only then does its text reach the prompt. */
const BOOK_TOPIC =
  /\be-?books?\b|\b(?:llc|invest\w*|passive income|entrepreneur\w*|mentor\w*|coaching|inver(?:tir|si[o\u00F3]n|siones)|emprend\w*)\b|\b(?:start\w*|build\w*|grow\w*|scal(?:e|ing)|run(?:ning)?|begin\w*|get(?:ting)? into|open(?:ing)?|empezar|empiezo|comenzar|iniciar|abrir)\b[^.?!\n]{0,40}\b(?:business(?:es)?|company|fleets?|renting out|negocios?|empresas?|flota|rentar (?:carros|autos|coches))\b|\b(?:buy|purchase|financ\w*) (?:\w+ ){0,6}rent(?:ing)? (?:it |them )?out\b/i;
/** The same, said in words someone who rents uses too: only when the message is not about renting a car. */
const BOOK_MAYBE =
  /\b(?:business(?:es)?(?! (?:trip|hours?|days?|meeting|card))|course|turo|negocios?)\b|\b(?:start\w*|build\w*|grow\w*|begin\w*|get(?:ting)? into|empezar|comenzar)\b[^.?!\n]{0,40}\b(?:rentals?|renting|renta)\b/i;
/** How the owner runs it, asked by someone who wants to do the same: his renters and clients, renting cars out, the first car, getting started. */
const BOOK_HOW =
  /\b(?:a renter|renters|(?:find|get\w*|attract\w*|vet\w*|screen\w*) (?:\w+ ){0,3}(?:renters?|clients?|customers?)|(?:first|next) (?:car|client|customer|renter)|rent(?:ing)? out (?:my|your|our|his|a|cars?)|rent(?:ing)? (?:my|your) (?:own )?cars? out|rent to (?:people|them|someone|others))\b|\b(?:how|where|tips?|advice|want to|wanna|help)\b[^.?!\n]{0,60}\b(?:get|got|getting) (?:started|into (?:this|it|the (?:game|industry|exotic\w*)))\b|\b(?:did|do|should|can) (?:you|u|i|ya'?ll) (?:first )?(?:start|scale|grow|expand)\b|\b(?:need|takes?|cost) to (?:get )?start(?:ed)?\b|\b(?:teach me|tips|advice|motivat\w*|mindset|background checks?|track (?:your|ur|the) cars|(?:your|ur) (?:renters?|clients?|customers?))\b|\bhow many cars (?:did|do) (?:you|u) (?:start|own|have now)\b|\bneed (?:a|an) (?:car )?(?:lot|office|warehouse|dealer\w*)\b/i;
/** Words of someone who rents: a car, its price or deposit, and when. */
const RENT_ASK =
  /\b(?:deposits?|availab\w*|weekends?|tonight|today|tomorrow|(?:mon|tues|wednes|thurs|fri|satur|sun)day|(?:a|per) day|how much (?:is|are|for|to)|cheaper|hours|golf|(?:what|which|any) (?:cars?|other cars?)|cars? (?:do|you|yall|y'all)|is (?:the|it) \S+ (?:open|free|available)|rent (?:a|an|the|it|one|your|from)|i rent|pick(?:ing)? ?up|deliver\w*|hoy|ma\u00F1ana|fin de semana|disponib\w*|dep[o\u00F3]sito|rentar|alquilar|cu[a\u00E1]nto|viaje)\b/i;
/** Whether a message asks what the ebook teaches. In a chat that is already about the ebook a message with no topic of its own counts too. */
// ponytail: words, and they only decide whether the book's text is in the prompt. The limit goes by what the model says the question is.
const asksBook = (text: string, label: DmAiLabel | null | undefined): boolean => BOOK_TOPIC.test(text) || (!RENT_ASK.test(text) && (label === "ebook" || BOOK_MAYBE.test(text) || BOOK_HOW.test(text)));
/** What people call a thing, and the words a book about it uses: the pick goes by words, so it gets both. */
const BOOK_WORDS: [RegExp, string][] = [
  [/\b(?:customers?|clients?|bookings?|market(?:ing)?|advertis\w*|promot\w*)\b/i, "client clients customer content instagram google ads leads"],
  [/\b(?:vet\w*|screen\w*|trust\w*|renters?|licen[sc]e|background|scam\w*)\b/i, "background check license insurance verification renter"],
  [/\b(?:crash\w*|wreck\w*|accidents?|damag\w*|total(?:ed|led))\b/i, "damage accident deposit insurance claim condition"],
  [/\b(?:financ\w*|loans?|credit|how much|money|capital|afford|save)\b/i, "financing credit down payment lender purchase"],
  [/\b(?:(?:first|what|which) cars?|buy\w*)\b/i, "purchase carfax cargurus mileage market vehicle"],
  [/\b(?:start\w*|begin\w*|get into|empez\w*|comenzar)\b/i, "llc foundation bank accounts insurance first"],
  [/\b(?:track\w*|gps|stolen|steal\w*)\b/i, "tracker tracking airtag gps"],
  [/\b(?:tolls?|tickets?|contracts?|agreements?|software)\b/i, "toll tolls agreement signed software"],
  [/\b(?:scal(?:e|ing)|grow\w*|expand\w*|more cars|hire|hiring)\b/i, "expanding scaling team hire fleet systems"],
  [/\b(?:lots?|office|warehouse|park(?:ing)?|store|storage)\b/i, "lot lots storage parking neighbor space"],
  [/\b(?:motivat\w*|mindset|give up|quit|disciplin\w*)\b/i, "mindset discipline goal success"],
  [/\b(?:invest\w*|partners?)\b/i, "investor investors pitch split agreement"],
];
/** A question with the book's own words next to it. */
const bookQuery = (text: string): string => [text, ...BOOK_WORDS.filter(([re]) => re.test(text)).map(([, words]) => words)].join(" ");

/** Someone who also asks about a car for a day: that answer is never replaced by the ebook line. */
const RENT_WHEN = /\b(?:(?:this|next) weekend|tonight|tomorrow|(?:this |next |on )(?:mon|tues|wednes|thurs|fri|satur|sun)day|ma\u00F1ana|(?:este|el) fin de semana)\b/i;
/** Someone who names investing, or a car of theirs for the fleet: a chat with no label yet. A renter who asks what is "in your fleet" is not one. */
const INVESTS =
  /\b(?:invest\w*|inver(?:tir|si[o\u00F3]n|siones))\b|\b(?:put|add|list|plac|bring)\w*\b[^.?!\n]{0,40}\b(?:on|in|to|into|with) (?:your|the|ur|y'?all'?s?) fleet\b|\bmanag\w* (?:mine\b|my (?!booking|reservation|rental|trip))|\byou (?:guys |all )?to manage\b/i;
/** Someone who bought the ebook, or paid for something, and does not have it: a person's job. */
const BUYER =
  /\b(?:bought|purchased|paid|payed|ordered|compr[e\u00E9]|pagu[e\u00E9])(?![\p{L}])[\s\S]{0,60}(?:\be-?book|\blibro|\blink|download|descarg)|(?:\be-?book|download|\blink|\blibro)[\s\S]{0,60}\b(?:never (?:came|got|worked|sent)|didn'?t (?:come|get|work|open)|not working|wont open|won'?t open|no me lleg|no lleg|no abre|refund|reembolso)/iu;
/**
 * Whether a dropped file reads like a book the brand sells: its name or its
 * text says so, or it is long and not named like a contract or a policy. The
 * team can switch it by hand. A file that only mentions the ebook is not one.
 */
export const dmAiLooksLikeBook = (name: string, text: string): boolean =>
  /(?<![a-z])e[-_ ]?book/i.test(name) ||
  /\bthis e-?book\b|\btable of contents\b|\bchapter (?:one|1)\b/i.test(text) ||
  (text.length >= 20_000 && !/agreement|contract|polic|terms|lease|faq|manual|insurance|rates|prices/i.test(name));
/** A figure in digits or in words. The book's own never go out. */
const FIGURE = /\d|\b(?:hundred|thousand|grand|million|percent|cien(?:to|tos)?|mil|mill[o\u00F3]n(?:es)?|por ciento)\b/i;
/** What a chat gets once its free answers are used: one line and the link, not the same line each time, in their language. */
const PITCH = {
  en: ["all of that is in my ebook", "thats all covered in the ebook", "the ebook goes step by step on that"],
  es: ["todo eso est\u00E1 en mi ebook", "eso lo explico todo en el ebook", "en el ebook va paso a paso"],
};
const inSpanish = (s: string): boolean => /[\u00F1\u00BF\u00A1]/i.test(s) || (s.match(/\b(?:como|c\u00F3mo|para|quiero|quisiera|negocio|empezar|cu\u00E1nto|cuanto|puedo|tengo|una|que|qu\u00E9|hola|gracias|los|las|del|con|donde|d\u00F3nde)\b/gi) ?? []).length >= 2;
const usable = (d: DmAiDoc): boolean => !!d.text.trim() && d.status !== "review" && d.status !== "failed";
const fit = (texts: string[], max: number): string[] => {
  let used = 0;
  return texts.filter((t) => (used += t.length + 2) <= max);
};

/**
 * The pinned text of the cached prompt: the team's corrections first (pass
 * them newest first, 12 000 characters), then the study documents (28 000
 * together). A correction is always in front of the model, so it wins. When
 * they do not all fit, the ones a person typed get the room before the
 * learned ones, which can go live on their own. The study documents are
 * sorted, so the cached prompt is the same bytes however the caller read the
 * rows.
 */
export function pinKnowledge(docs: DmAiDoc[]): string {
  const of = (kind: string) => docs.filter((d) => d.kind === kind && usable(d));
  const fixes = of("correction");
  const kept = new Set(fit([...fixes.filter((d) => !d.learned), ...fixes.filter((d) => d.learned)].map((d) => d.text.trim()), 12_000));
  const corrections = fixes.map((d) => d.text.trim()).filter((t) => kept.has(t)).join("\n\n");
  const study = of("study")
    .map((d) => `[${d.title}]\n${d.text.trim()}`)
    .sort()
    .join("\n\n")
    .slice(0, 28000);
  return [corrections && `Corrections from the team, newest first. If one covers the question, answer that way:\n${corrections}`, study && `Study documents:\n${study}`].filter(Boolean).join("\n\n");
}

const wordsOf = (s: string): string[] => s.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? [];
/** Question words too common to tell one chunk from another, in English and Spanish. */
const STOP = new Set(
  "the and for you your are with how much many what when where which who can could would does did have has that this from not any there their them they will was were been about into than then also una uno los las del por para que con como cuanto cuanta cuando donde este esta hay son".split(" "),
);
/** A text in chunks of about 1 200 characters, cut on paragraph breaks. */
function chunksOf(text: string, size = 1200): string[] {
  const out: string[] = [];
  let cur = "";
  for (const p of text.split(/\n\s*\n/).map((x) => x.trim()).filter(Boolean)) {
    if (cur && cur.length + p.length + 2 > size) {
      out.push(cur);
      cur = "";
    }
    cur = cur ? `${cur}\n\n${p}` : p;
    for (; cur.length > size; cur = cur.slice(size)) out.push(cur.slice(0, size));
  }
  return cur ? [...out, cur] : out;
}

/** A table of contents: it names every topic of a book and answers none, so it would win every pick. */
const isContents = (text: string): boolean => (text.match(/^\W*(?:chapter )?\d{1,2}\b[:.]?\s+\p{L}/gimu)?.length ?? 0) >= 4;

/**
 * The stored chunks that best match a chat, best first, until the budget is
 * used. Each returned row is one chunk under its document's title. Website
 * pages count a quarter more: the website is the authority. A book the brand
 * sells is left out unless the caller opens it (book).
 */
// ponytail: word overlap, no embeddings. Move to pgvector if thumbs-down shows misses.
export function pickKnowledge(query: string, docs: DmAiDoc[], budget = 6000, book = false): DmAiDoc[] {
  const chunks = docs
    .filter((d) => (PICKED_KINDS.includes(d.kind) || (book && d.kind === "book")) && usable(d))
    .flatMap((d) => chunksOf(d.text).filter((text) => d.kind !== "book" || !isContents(text)).map((text) => ({ kind: d.kind, title: d.title, text, words: new Set(wordsOf(text)) })));
  // Rare words weigh more: the inverse document frequency of each query word, summed over the words a chunk holds.
  const asked = [...new Set(wordsOf(query))].filter((w) => !STOP.has(w));
  const idf = new Map(asked.map((w) => [w, Math.log(1 + chunks.length / (1 + chunks.filter((c) => c.words.has(w)).length))]));
  const ranked = chunks
    .map((c) => ({ c, score: [...idf].reduce((n, [w, v]) => n + (c.words.has(w) ? v : 0), 0) * (c.kind === "page" ? 1.25 : 1) }))
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score);
  const out: DmAiDoc[] = [];
  let used = 0;
  for (const { c } of ranked) {
    used += c.title.length + c.text.length + 4;
    if (used > budget) break;
    out.push({ kind: c.kind, title: c.title, text: c.text });
  }
  return out;
}

/**
 * The site's own price for one car and a number of days: the same origin as
 * the brand's fleet source, path /api/bot/quote, with the brand's source key
 * and the same safe read as the live sources. Never cached. Null when there
 * is no fleet source or the price cannot be read.
 */
export async function fetchDmQuote(
  b: Pick<DmAiBrandSettings, "sources" | "sourceHeader" | "sourceKey">,
  ask: DmAiQuoteAsk,
  opts: { now?: Date; fetchImpl?: typeof fetch; timeoutMs?: number } = {},
): Promise<DmAiQuote | null> {
  const fleet = b.sources.find((s) => s.kind === "fleet");
  if (!fleet || !ask.slug || ask.days < 1) return null;
  let url: URL;
  try {
    url = new URL("/api/bot/quote", fleet.url);
  } catch {
    return null;
  }
  url.searchParams.set("slug", ask.slug);
  url.searchParams.set("days", String(ask.days));
  if (ask.start) url.searchParams.set("start", ask.start);
  const r = await readSource({ kind: "fleet", url: url.toString() }, sourceHeaders(b), opts.fetchImpl ?? fetch, opts.timeoutMs ?? 6000, opts.now ?? new Date());
  return r.ok ? readDmAiQuote(r.data) : null;
}

// ---------------------------------------------------------------------------
// One reply, the same in the worker and in Try a test message
// ---------------------------------------------------------------------------

export const DM_AI_OPT_OUT_WHY = "They asked not to be messaged";
/**
 * Names no message may hold: the agency and its people, and the software and
 * the model behind the replies. The agency's own names count joined to other
 * letters too (a handle, a possessive, an email), the surname only as a word.
 */
export const DM_AI_NAMES_RE =
  /(?<![a-z])(?:tyrone|torerone|toreroflow|anthropic|zernio|manychat)|(?<![a-z])madison(?![a-z])|\b(?:claude|sonnet|(?:chat ?)?gpt[\w-]*|open ?ai|system prompt)\b/i;
/**
 * A message names the agency, its people or the software, the brand's own
 * contact email aside. A customer whose own name holds the surname may be
 * greeted by it.
 */
const namesAgency = (bubbles: string[], email: string | null, name?: string | null): boolean => {
  let text = bubbles.join("\n");
  if (email) text = text.split(email).join(" ");
  if (/madison/i.test(name ?? "")) text = text.replace(/madison/gi, " ");
  return DM_AI_NAMES_RE.test(text);
};

/** Words that send a reader to the guides, in English and Spanish: the articles source goes into the prompt only when one of them was written. */
const ARTICLES_TOPIC =
  /\b(guides?|articles?|blog|tips?|recommend\w*|things to do|what to do|where (?:to|should|can)|itinerar\w+|restaurants?|beach(?:es)?|nightlife|events?|visit\w*|road ?trips?|routes?|scenic|gu[i\u00ED]as?|art[i\u00ED]culos?|consejos?|recom(?:iend|end)\w+|qu[e\u00E9] hacer|d[o\u00F3]nde (?:ir|comer|manejar|pasear)|restaurantes?|playas?|vida nocturna|eventos?|rutas?|lugares)\b/i;
/** The sources that are read into the prompt only on their own topic. Every other kind goes into every prompt, in its cached live part. */
const ON_TOPIC: Partial<Record<DmAiSourceKind, RegExp | null>> = {
  yachts: DM_AI_SOURCE_INFO.yachts.topic,
  chauffeur: DM_AI_SOURCE_INFO.chauffeur.topic,
  hotels: DM_AI_SOURCE_INFO.hotels.topic,
  articles: ARTICLES_TOPIC,
};
// "742 Evergreen Terrace", a licence or a policy number: what a person types about themselves and no stored line needs.
const STREET_RE = /\b\d{1,6}\s(?:[\p{L}.']+\s){1,3}(?:st|street|ave|avenue|rd|road|blvd|boulevard|dr|drive|ln|lane|ct|court|ter|terrace|cir|circle|hwy|highway|pkwy|parkway)\b\.?/giu;
const DOC_NUMBER_RE = /\b[A-Z]{0,2}\d[\d-]{6,}\d\b/gi;
/**
 * A line the model wrote about the person, as it is stored: no email, phone
 * number, handle, street address, document number or display name in it. The
 * note, the reason and the facts are kept for the team, and the facts go back
 * into the chat's later prompts (C14). money: a range of two round amounts
 * ("5000-10000") is their answer, not a document number.
 */
// ponytail: patterns, so a name the person typed inside a message can stay. The prompt rule on these fields is the other half.
export function tidyStored(s: string, name: string | null, money = false): string {
  let t = String(scrubKnowledge(s))
    .replace(/@[\w.]+/g, "")
    .replace(STREET_RE, (m) => (/^\d+\s\p{Lu}/u.test(m) ? "[removed]" : m))
    .replace(DOC_NUMBER_RE, (m) => (/^\d{4}-\d{2}-\d{2}$/.test(m) || (money && /^\d{2,5}0-\d{2,5}0$/.test(m)) ? m : "[removed]"));
  const who = name?.trim() ?? "";
  if (who.length >= 3) t = t.replace(new RegExp(`(?<![\\p{L}\\d])${who.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}\\d])`, "giu"), "");
  return t.replace(/\s+/g, " ").trim();
}

/**
 * The brand's business number: the first phone number in what the team itself
 * wrote for the model (the pinned knowledge: corrections, then the study
 * documents; then the account's notes and lessons). Never one from a website
 * page, a file or a video, and never the customer's own.
 */
// ponytail: the first number the team's text holds. A field on DmAiBrand when a brand has more than one line.
const brandPhone = (texts: ReadonlyArray<string>): string | null => texts.join("\n").match(PHONE_RE)?.[0] ?? null;

/** What starts a turn: their message, or a follow-up to a question they did not answer. */
export type DmAiEvent = "message" | "follow1" | "follow2";
const FOLLOW_HINT: Record<Exclude<DmAiEvent, "message">, string> = {
  follow1:
    "follow-up 1 of 2. They have not answered for 10 minutes. Write one short message in the account's style, with no pressure. Never ask your last question again, in the same words or in others. Give them something new that fits this chat: one or two live cars that are open for their dates, or the link that fits.",
  follow2:
    "follow-up 2 of 2, the last one. They have not answered for 10 more minutes. Write one short line that asks nothing and leaves it with them, worded differently from everything you already said.",
};
/** An investor who went quiet: the next question, no link. */
const FOLLOW_INVESTOR =
  "follow-up 1 of 2. This investor has not answered for 10 minutes. Write one short message in the account's style, with no pressure: the first of the investor questions in the Knowledge that the chat and the known facts do not answer yet. Never one you already asked, in the same words or in others, and no link. None left: one short line that asks nothing.";
/** Their last follow-up, when the link to book a call never went out: the questions are over, so it goes now. */
const FOLLOW_INVESTOR_LAST =
  "follow-up 2 of 2, the last one. This investor has not answered for 10 more minutes and does not have the 1 on 1 link yet. Write one short message that asks nothing and leaves it with them: they can book a 1 on 1 with you when they are ready, with the link to book it.";
/** The handoffs the owner always gets a text about. The rest are the AI having no answer: he gets a few of those a day. */
export const DM_AI_ALWAYS_TOLD = ["deal", "investor", "complaint", "wants_person"] as const;
const alwaysTold = (c: string | null | undefined): boolean => !!c && (DM_AI_ALWAYS_TOLD as readonly string[]).includes(c);
/** The handoff code of each handoff rule. An own word of the team reads as other. */
const RULE_CODE: Record<string, DmAiHandoffCode> = { price: "deal", custom: "deal", refund: "complaint", complaint: "complaint", person: "wants_person" };

export interface DmAiTurnInput<W extends { text: string; refused: boolean }> {
  clientId: string;
  brandName: string;
  handle: string;
  channel: DmAiChannel;
  settings: DmAiSettings;
  brand: DmAiBrandSettings;
  /** Their newest message. */
  text: string | null;
  /** Their name, and the chat oldest first. */
  name: string | null;
  lines: DmAiLine[];
  now: Date;
  timeZone: string;
  /** The worker's own replies and Try a test message: an opt-out and the handoff rules count. A person's request skips both. */
  rules: boolean;
  /** Kept when the model declines. */
  stage?: DmStage;
  /** The chat's label so far. Locked: a person set it, and the model's pick never replaces it. */
  label?: DmAiLabel | null;
  labelLocked?: boolean;
  /** What earlier turns learned. */
  facts?: Partial<DmAiFacts>;
  /** Replies this chat already got out of the ebook (DM_AI_BOOK_WHY rows that were sent). */
  bookAnswers?: number;
  event?: DmAiEvent;
  /** The brand's knowledge rows, corrections newest first. */
  knowledge?: DmAiDoc[];
  /** One call of the model: pass dmAiRequest(model, prompt) to messages.create and return readDmAiResponse of the answer. */
  write: (prompt: DmAiPrompt, apiKey?: string) => Promise<W>;
  /** The first Claude key failed, for this reason, and the backup key did the work. */
  onBackup?: (kind: DmAiErrorKind) => void | Promise<void>;
  /** Whether the chat still needs the automated-assistant line. Asked only for a reply. */
  needsDisclosure: () => boolean | Promise<boolean>;
  /** False for a chat that is not a native Instagram chat: a no-reply label silences native chats only. Not said: silence. */
  native?: boolean;
  fetchImpl?: typeof fetch;
}

export type DmAiTurn<W> =
  /** written: the model's call, when it was the model that read the request to stop (its usage is still spent). */
  | { step: "optout"; reason: string; sources: DmKnowledgeResult[]; written?: W }
  /** rule: one of the team's handoff rules decided the handoff, not the model. urgent: a handoff the owner is always told about. */
  | { step: "model"; decision: DmAiDecision; written: W; sources: DmKnowledgeResult[]; rule: boolean; urgent: boolean; picked: string[] };

/**
 * What the ebook allows in this turn, as the line the model reads. The book is
 * for sale: a chat gets a few short tips out of it, in our own words, and from
 * then on only the link (dmAiTurn holds the model to that).
 */
const bookHint = (left: number): string =>
  left > 0
    ? `if they ask about something the ebook teaches, this is free answer ${DM_AI_BOOK_FREE - left + 1} of ${DM_AI_BOOK_FREE} out of it. Answer that one question in one message of 25 words at most: one real tip from the ebook text in the picked knowledge, in your own words and the account's style${left === 2 ? "" : left === 1 ? ", then say the rest is in the ebook, with its link" : ", then the ebook link"}. No figures, no amounts, no list, and never a passage or a chapter. It is an ebook that is for sale: never say you are reading from it, never offer more of it.`
    : "they already got their free answers out of the ebook. If they ask about anything the ebook teaches, give no tip and no answer: one short line in the account's style that says it is all in the ebook, with its link. Never hand that off.";

/**
 * One turn: an opt-out stops it before the model, read in everything they
 * wrote since our last message, and the model's own "opt_out" code (a request
 * to stop in other words or another language) stops it the same way after
 * it. Everything else goes
 * through the model, so it picks the label and writes any holding line in the
 * account's style and their language: a handoff rule, a photo, a voice note
 * that could not be read and a live source that is down only force the
 * handoff. Then the cleaner, the site's price, the code rules (dmAiGuard),
 * the name guard and the automated-assistant line. A model error is thrown to
 * the caller, with the forced handoff on it as `forced: { code, why, urgent }` when
 * there was one.
 */
export async function dmAiTurn<W extends { text: string; refused: boolean }>(i: DmAiTurnInput<W>): Promise<DmAiTurn<W>> {
  // A follow-up answers no new message: their old one is not matched against the rules again.
  const follow = !!i.event && i.event !== "message";
  const text = follow ? null : i.text;
  // Not only their newest message: "STOP" followed by "seriously", a reason or a photo still stops.
  if (i.rules && (dmAiOptOut(text) || (!follow && dmAiOptOutIn(i.lines)))) return { step: "optout", reason: DM_AI_OPT_OUT_WHY, sources: [] };
  // One slow answer never hands a chat off: readSource already read it once more.
  const sources = (await fetchDmKnowledge(i.clientId, i.brand, { now: i.now, fetchImpl: i.fetchImpl })).results;
  const gap = knowledgeGap(text, sources);
  // The link to book a call, when the account has one: an investor who wants to talk books it, so that is no handoff.
  const callLink = i.settings.links.find((l) => /\bcall\b/i.test(l.label))?.url;
  const books = !!callLink && (i.label === "investor" || INVESTS.test(text ?? ""));
  const hasCallLink = !!callLink && i.lines.some((l) => l.direction === "out" && l.text?.toLowerCase().includes(dmAiLinkKey(callLink)));
  // With live sources, listed prices are answered from them: the price topic stays out, custom deals still hand off.
  const ruleSettings = { ...i.settings, handoffTopics: i.settings.handoffTopics.filter((t) => !(t === "price" && sources.length) && !(t === "person" && books)) };
  const rule = i.rules ? dmAiHandoffMatch(text, ruleSettings) : null;
  // Their messages since our last one. A photo, video or file is never read; a voice note counts only when the caller could not turn it into text.
  const fresh = i.lines.slice(i.lines.map((l) => l.direction).lastIndexOf("out") + 1);
  const force: { code: DmAiHandoffCode; why: string } | null = fresh.some((l) => l.kinds?.some((k) => DM_AI_UNREADABLE.includes(k)))
    ? { code: "photo", why: "Sent a photo, video or file" }
    : fresh.some((l) => !l.text?.trim() && l.kinds?.includes("audio"))
      ? { code: "voice_unreadable", why: "Their voice note could not be read" }
      : rule
        ? { code: RULE_CODE[rule.topic] ?? "other", why: rule.why }
        : gap
          ? { code: "site_down", why: `${gap.why}, so the team should answer` }
          : null;
  // Whether the owner is always told, by their words: any message since our last one that a handoff rule covers (also
  // next to a photo, which names the handoff), an investor's chat, someone who paid for the ebook and does not have it.
  const freshIn = fresh.filter((l) => l.direction === "in").map((l) => l.text ?? "");
  const buyer = BUYER.test(freshIn.join("\n"));
  const mustTell =
    i.label === "investor" || buyer || (i.rules && freshIn.some((l) => { const m = dmAiHandoffMatch(l, ruleSettings); return !!m && alwaysTold(RULE_CODE[m.topic]); }));
  const links = knowledgeLinks(sources);
  const docs = i.knowledge ?? [];
  // A book the brand sells. Its text reaches the prompt only for what it teaches, and only while the chat has free answers left.
  const bookLeft = Math.max(0, DM_AI_BOOK_FREE - (i.bookAnswers ?? 0));
  const hasBook = !force && !follow && docs.some((d) => d.kind === "book" && usable(d));
  const onBook = hasBook && i.label !== "investor" && asksBook([text, ...freshIn].join(" "), i.label);
  const hint = force ? `${force.why}. A person takes over this chat: choose "handoff".` : i.event === "follow1" && books ? FOLLOW_INVESTOR : i.event === "follow2" && books && !hasCallLink ? FOLLOW_INVESTOR_LAST : i.event && i.event !== "message" ? FOLLOW_HINT[i.event] : onBook ? bookHint(bookLeft) : "";
  const inbound = i.lines.filter((l) => l.direction === "in" && l.text).map((l) => l.text);
  const theirs = inbound.slice(-3);
  // The fleet, the promo codes, the tolls and the pages go into every prompt. Yachts, chauffeur, hotels and the
  // guides only when their topic is in what they wrote lately or in what the chat already knows: most chats
  // never touch them, and they are most of the uncached part of a call.
  // ponytail: the topic words are English and Spanish. A chat in a third language about a yacht gets no yacht source and hands off: add its words when one shows up.
  const lately = [...inbound.slice(-5), ...Object.values(i.facts ?? {})].join(" ");
  const shared = sources.filter((r) => !(r.kind in ON_TOPIC));
  const onTopic = sources.filter((r) => ON_TOPIC[r.kind]?.test(lately));
  const priced = i.label === "booking" || DM_AI_TOPIC_INFO.price.re.test(theirs.join(" "));
  // An age is two digits, which the picker drops ("Im 19 can I rent"): name the topic, so the website's age rule is picked.
  const aged = /\b(?:1[6-9]|2[0-4])\b|\b(?:age|old)\b/i.test(theirs.join(" "));
  const picked = pickKnowledge([...theirs, ...Object.values(i.facts ?? {}), priced ? "discount days deposit miles delivery fee" : "", aged ? "age underage" : ""].join(" "), docs);
  // The book has its own room, so it never takes the place of a page or a file, and is searched with their words only.
  if (onBook && bookLeft > 0) picked.push(...pickKnowledge(bookQuery(theirs.join(" ")), docs.filter((d) => d.kind === "book"), 6000, true));
  const pinned = pinKnowledge(docs);
  const block = knowledgeBlock(shared);
  const topicBlock = knowledgeBlock(onTopic);
  const prompt = dmAiPrompt({
    brand: i.brandName,
    handle: i.handle,
    channel: i.channel,
    settings: i.settings,
    disclose: i.brand.disclose,
    // The prompt lists the links of the sources it shows. The cleaner (below) still lets every source's link through.
    k: {
      now: i.now,
      timeZone: i.timeZone,
      block,
      links: knowledgeLinks(shared, sources),
      topicBlock,
      topicLinks: knowledgeLinks(onTopic, sources),
      failed: [...shared, ...onTopic].filter((r) => !r.ok).map((r) => r.label),
      contactEmail: i.brand.contactEmail,
    },
    pinned,
    // Every line under a chunk's title is indented: a page, a file or a video that writes "THIS CHAT" or
    // "About this turn:" on a line of its own cannot end its section and pass for the lines this code writes.
    // Those start at the margin, where a chunk only ever has its "[title".
    picked: picked.map((c) => `[${c.title}]\n${c.text}`.replace(/\r\n?|[\n\u2028\u2029]/g, "\n  ")).join("\n\n"),
    label: i.label,
    labelLocked: i.labelLocked,
    facts: i.facts,
    hint,
    transcript: dmAiTranscript(i.name, i.lines),
  });
  // A model that fails does not undo a handoff the code already decided: the error carries it to the caller.
  // Nothing is sent on that path, so "wants_person" (the owner is told the lead got the number) is carried as "other".
  const written = await dmAiOnKeys(i.brand, (apiKey) => i.write(prompt, apiKey), i.onBackup).catch((e: unknown) => {
    throw force ? Object.assign(e instanceof Error ? e : new Error(String(e)), { forced: { ...force, code: force.code === "wants_person" ? "other" : force.code, urgent: mustTell || alwaysTold(force.code) } }) : e;
  });
  let decision = written.refused ? dmAiNoAnswer("The AI declined to answer this chat", i.stage) : readDmAiDecision(written.text, i.settings, links);
  // The model read a request to stop messaging, in words or a language the pattern does not hold: the same stop
  // as a pattern match, so nothing is sent and nobody is alerted. A person's own request for a draft gets silence.
  if (decision.handoff === "opt_out") {
    if (i.rules) return { step: "optout", reason: DM_AI_OPT_OUT_WHY, sources, written };
    decision = { ...decision, reason: DM_AI_OPT_OUT_WHY };
  }
  const year = i.now.getUTCFullYear();
  const wrote = decision;
  const cars = knowledgeCars(sources);
  // A delivery fee passes as a delivery fee only (the guard's fees). In allowed it would pass as a discount, a rate or a
  // deposit too, so it is taken out of there: the line of the live block, and our own earlier lines about delivery.
  const fees = knowledgeFees(sources);
  const noFee = (t: string | null) => (/deliver|entreg/i.test(t ?? "") ? t!.replace(/\d[\d,]*(?:\.\d{1,2})?/g, (n) => (fees.some((f) => f.fee === Number(n.replace(/,/g, ""))) ? "" : n)) : t);
  // A message that asks about the business and about one of the cars: the car is the lead, and its price may be said.
  const alsoRents = RENT_WHEN.test(freshIn.join(" ")) || dmAiNamesCar(freshIn.join(" "), cars);
  if (alsoRents && decision.label === "ebook") decision = { ...decision, label: "booking" };
  decision = dmAiGuard(decision, {
    force,
    locked: i.labelLocked ? i.label : null,
    native: i.native,
    cars,
    fees,
    quote: decision.quote.slug ? await fetchDmQuote(i.brand, decision.quote, { now: i.now, fetchImpl: i.fetchImpl }) : null,
    // Never their own lines, never a video transcript or the ebook: a number they typed, the owner said on camera or a chapter gives is not a price.
    allowed: [
      block.replace(/^Delivery fee: .*$/gm, ""),
      topicBlock,
      pinned,
      ...picked.filter((c) => c.kind !== "transcript" && c.kind !== "book").map((c) => c.text),
      ...links,
      i.settings.instructions,
      ...i.settings.lessons.map((l) => l.text),
      ...i.settings.links.map((l) => l.url),
      i.brand.contactEmail,
      `${year} ${year + 1}`,
      ...i.lines.filter((l) => l.direction === "out").map((l) => noFee(l.text)),
    ],
  });
  // A car's own page goes out with its price, also when the model left it out: the page is where they book it.
  const page = links.find((l) => norm(l).endsWith(`/${decision.quote.slug}`));
  if (page && decision.action === "reply" && wrote.bubbles.some((b) => b.includes("{total}")) && !decision.bubbles.some((b) => norm(b).includes(norm(page).replace(/^https:\/\/(?:www\.)?/, "")))) {
    decision = { ...decision, bubbles: [...decision.bubbles, page] };
  }
  // The ebook is for sale. Out of free answers, with a figure of the book in it, or with an answer the rules above took
  // apart, a question it covers gets one line and the link, whatever the model wrote. It is never a reason to call a
  // person in. Someone who bought it and has a problem is, and an answer about a car is never replaced.
  if (hasBook && wrote.book && !alsoRents && decision.label !== "investor") {
    const link = i.settings.links.find((l) => /\be-?book\b/i.test(l.label))?.url.replace(/^https?:\/\/(?:www\.)?/i, "").replace(/\/$/, "") ?? "";
    const one = wrote.bubbles.join(" ");
    const lost = decision.action === "handoff" && (wrote.action === "reply" || (!buyer && ["no_answer", "not_on_site", "other"].includes(decision.handoff)));
    if (lost || (decision.action === "reply" && (bookLeft === 0 || FIGURE.test(link ? one.replaceAll(link, "") : one)))) {
      // The account's own capitals: a line with none in it is the personal account's style. The fixed holding line says nothing about that.
      const ours = i.lines.filter((l) => l.direction === "out").map((l) => l.text ?? "");
      const low = !/\p{Lu}/u.test((wrote.action === "reply" ? one : "") || ours.join(" ") || "x");
      const lines = PITCH[inSpanish(theirs.join(" ")) ? "es" : "en"];
      const line = lines[ours.filter((l) => link && l.includes(link)).length % lines.length]!;
      decision = { ...decision, action: "reply", handoff: "none", label: i.labelLocked ? decision.label : "ebook", bubbles: [`${low ? line : line[0]!.toUpperCase() + line.slice(1)} ${link}`.trim()], asked: false, book: false };
    }
  }
  // From here on it says whether this reply used up one of the free answers.
  const { book, ...rest } = decision;
  decision = book && hasBook && bookLeft > 0 && decision.action === "reply" ? { ...rest, book: true } : rest;
  // Whether the owner is always told: a deal, an investor, a complaint or someone who wants a person, by the model's own
  // read or by the code, also when another reason (a photo, a source that is down, a reply held back) names the handoff.
  const urgent = mustTell || [wrote.handoff, decision.handoff, force?.code].some(alwaysTold) || decision.label === "investor";
  // A link to book a call waits for them as a question does: the follow-ups start from it too.
  if (callLink && decision.action === "reply" && decision.stage !== "won" && decision.bubbles.some((b) => b.toLowerCase().includes(dmAiLinkKey(callLink)))) decision = { ...decision, asked: true };
  // Whatever the model was told, these never go out: the whole reply is held back and a person takes the chat.
  const stop = (why: string): void => {
    decision = { ...dmAiNoAnswer(why, decision.stage), label: decision.label, facts: decision.facts, note: decision.note };
  };
  // What the AI read about a car's days must be what the website shows, open or out. The model reads the dates and can still get one wrong.
  // ponytail: this holds the days the model lists. A car it calls open in words with an empty list is not seen here: read the words too if one ever gets out.
  const openOn = new Map(sources.flatMap((r) => (r.ok && r.kind === "fleet" && Array.isArray(obj(r.data).cars) ? (obj(r.data).cars as unknown[]).map(obj) : [])).map((c) => [String(c.slug), new Set(Array.isArray(c.openDates) ? c.openDates : [])]));
  if (decision.action === "reply" && decision.dates?.some((x) => openOn.has(x.slug) && x.days.length > 0 && (x.days.includes("") || x.open !== x.days.every((d) => openOn.get(x.slug)!.has(d))))) stop("The reply read a car's open dates differently from the website");
  // A promo code goes out only when they asked about deals, or when we gave it to them before: its message is dropped.
  const codes = promoCodes(sources).filter((c) => !i.lines.some((l) => l.direction === "out" && l.text?.includes(c)));
  const said = decision.bubbles;
  const unasked = DM_AI_SOURCE_INFO.promos.topic?.test(inbound.slice(-5).join(" ")) ? [] : said.filter((b) => codes.some((c) => b.includes(c)));
  if (unasked.length === said.length && said.length) stop("The reply offered a promo code they did not ask for");
  else if (unasked.length) decision = { ...decision, bubbles: said.filter((b) => !unasked.includes(b)), asked: decision.asked && !unasked.includes(said[said.length - 1]!) };
  const mine = (i.brand.contactEmail ?? "").toLowerCase();
  if (!decision.bubbles.length) {
    // Nothing goes out, so there is nothing to stop.
  } else if (namesAgency(decision.bubbles, i.brand.contactEmail, i.name)) stop("The reply named the agency or the software behind it");
  else if (decision.bubbles.some((b) => (b.match(EMAIL_RE) ?? []).some((e) => e.toLowerCase() !== mine))) stop("The reply held an email address that is not the brand's own");
  else if (dmAiDeniesBot(decision.bubbles, fresh.filter((l) => l.direction === "in").map((l) => l.text))) stop("The reply denied being automated");
  // Q19: the owner's text for "wants_person" says the lead got the business number, so code makes that true. A
  // handoff of that code that does not hold the brand's number gets it as its first message, before the holding
  // line. With no number to give, or with nothing going out, the code is "other".
  if (decision.action === "handoff" && decision.handoff === "wants_person") {
    const phone = decision.bubbles.length ? brandPhone([pinned, i.settings.instructions, ...i.settings.lessons.map((l) => l.text)]) : null;
    const digits = (s: string) => s.replace(/\D/g, "");
    if (!phone) decision = { ...decision, handoff: "other" };
    else if (!decision.bubbles.some((b) => digits(b).includes(digits(phone).slice(-10)))) decision = { ...decision, bubbles: [phone, decision.bubbles[decision.bubbles.length - 1]!] };
  }
  // What earlier turns learned stays unless this one learned better. The note, the reason and the facts are kept
  // for the team, the note can become a correction in every later prompt and the facts go back into this chat's
  // prompts, so no email, phone number, handle, street address or document number stays in any of them (C14).
  decision = {
    ...decision,
    note: tidyStored(decision.note, i.name),
    reason: tidyStored(decision.reason, i.name),
    facts: Object.fromEntries(DM_AI_FACTS.map((f) => [f, tidyStored(decision.facts[f], null, f === "profit" || f === "down") || i.facts?.[f] || ""])) as DmAiFacts,
  };
  if (decision.action === "reply" && i.brand.disclose && (await i.needsDisclosure())) {
    decision = { ...decision, bubbles: [dmAiDisclosureText(i.brandName, i.brand.discloseText), ...decision.bubbles] };
  }
  return { step: "model", decision, written, sources, rule: !!rule && force?.why === rule.why, urgent, picked: [...new Set(picked.map((c) => c.title))] };
}
