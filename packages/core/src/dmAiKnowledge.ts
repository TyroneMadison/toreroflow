import { z } from "zod";
import type { DmStage } from "./dm";
import {
  DM_AI_FACTS,
  DM_AI_TOPIC_INFO,
  DM_AI_UNREADABLE,
  dmAiGuard,
  dmAiHandoffMatch,
  dmAiNoAnswer,
  dmAiOptOut,
  dmAiPrompt,
  dmAiTranscript,
  readDmAiDecision,
  readDmAiQuote,
  type DmAiChannel,
  type DmAiDecision,
  type DmAiFacts,
  type DmAiHandoffCode,
  type DmAiLabel,
  type DmAiLine,
  type DmAiPrompt,
  type DmAiQuote,
  type DmAiQuoteAsk,
  type DmAiSettings,
} from "./dmAi";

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
  chauffeur: { label: "Chauffeur service", topic: /\b(chauffeurs?|drivers?|driven|sprinter|airports?|black car)\b/i },
  yachts: { label: "Yacht charters", topic: /\b(yachts?|boats?|charters?)\b/i },
  tolls: { label: "Tolls and deposits", topic: /\b(tolls?|sunpass|deposits?)\b/i },
  articles: { label: "Articles", topic: null },
  promos: {
    label: "Specials and promo codes",
    topic: /\b(promos?|codes?|deals?|specials?|discounts?|sale|offers?|coupons?|holiday|black friday|cyber monday|christmas|thanksgiving|new year)\b/i,
  },
  hotels: { label: "Hotels and concierge", topic: /\b(hotels?|concierge|resort|front desk)\b/i },
  page: { label: "Web page", topic: null },
  // Where the text to the owner goes when a chat is handed off. It is written to, never read as knowledge.
  alert: { label: "Owner text alerts", topic: null },
};

export interface DmAiSource {
  kind: DmAiSourceKind;
  url: string;
}

export interface DmAiBrandSettings {
  sources: DmAiSource[];
  sourceHeader: string;
  sourceKey: string | null;
  contactEmail: string | null;
  disclose: boolean;
  discloseText: string;
  anthropicKey: string | null;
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
  updatedAt: string | null;
}

const HEADER_RE = /^[A-Za-z0-9-]{1,60}$/;
const DASHES = /\s*[\u2013\u2014\u2015]\s*/g;
const noDashes = (s: string) => s.replace(DASHES, ", ").trim();
const isSource = (x: unknown): x is DmAiSource =>
  !!x && (DM_AI_SOURCE_KINDS as readonly unknown[]).includes((x as DmAiSource).kind) && typeof (x as DmAiSource).url === "string" && /^https:\/\//i.test((x as DmAiSource).url);

/** A DmAiBrand row (or none) as settings. A key that cannot be decrypted reads as no key. */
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
    sources: (Array.isArray(r.sources) ? r.sources.filter(isSource) : []).slice(0, 10).map((s) => ({ kind: s.kind, url: s.url })),
    sourceHeader: typeof r.sourceHeader === "string" && HEADER_RE.test(r.sourceHeader) ? r.sourceHeader : "Authorization",
    sourceKey: key(r.sourceKeyEnc),
    contactEmail: typeof r.contactEmail === "string" && r.contactEmail.trim() ? r.contactEmail.trim() : null,
    disclose: r.disclose !== false,
    discloseText: typeof r.discloseText === "string" ? r.discloseText : "",
    anthropicKey: key(r.anthropicKeyEnc),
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
    updatedAt: row?.updatedAt instanceof Date ? row.updatedAt.toISOString() : null,
  };
}

/** PUT /clients/:id/dm/ai/brand. Partial: only what changed. A key set to null is removed. */
export const dmAiBrandPatchSchema = z
  .object({
    sources: z
      .array(
        z
          .object({
            kind: z.enum(DM_AI_SOURCE_KINDS),
            url: z.string().trim().url().max(500).refine((u) => /^https:\/\//i.test(u), "sources must start with https://"),
          })
          .strict(),
      )
      .max(10)
      .optional(),
    sourceHeader: z.string().regex(HEADER_RE).optional(),
    sourceKey: z.string().trim().min(8).max(500).nullable().optional(),
    contactEmail: z.string().trim().email().max(200).nullable().optional(),
    disclose: z.boolean().optional(),
    discloseText: z.string().max(300).transform(noDashes).optional(),
    anthropicKey: z
      .string()
      .trim()
      .regex(/^sk-ant-[A-Za-z0-9_-]{20,300}$/, "a Claude API key starts with sk-ant-")
      .nullable()
      .optional(),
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
const MAX_BYTES = 1_000_000;
// ponytail: per process; a shared cache if the worker or the API ever runs as more than one.
const cache = new Map<string, DmKnowledgeResult>();
/** Checks start each case clean. */
export const clearDmKnowledgeCache = (): void => cache.clear();

async function readSource(s: DmAiSource, headers: Record<string, string>, fetchImpl: typeof fetch, timeoutMs: number, now: Date): Promise<DmKnowledgeResult> {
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
 * slow answer must not stand for a minute. fresh skips the cache. The alert
 * source is skipped: it is not knowledge.
 */
export async function fetchDmKnowledge(
  clientId: string,
  b: Pick<DmAiBrandSettings, "sources" | "sourceHeader" | "sourceKey">,
  opts: { now?: Date; fetchImpl?: typeof fetch; timeoutMs?: number; fresh?: boolean } = {},
): Promise<DmKnowledge> {
  const now = opts.now ?? new Date();
  const headers = sourceHeaders(b);
  const results = await Promise.all(
    b.sources.filter((s) => s.kind !== "alert").map(async (s) => {
      const key = `${clientId}|${s.kind}|${s.url}`;
      const hit = cache.get(key);
      if (!opts.fresh && hit && now.getTime() - hit.fetchedAt.getTime() < CACHE_MS) return hit;
      // A web page source never gets the key: it is for the brand's own JSON sources.
      const r = await readSource(s, s.kind === "page" ? {} : headers, opts.fetchImpl ?? fetch, opts.timeoutMs ?? 6000, now);
      if (r.ok) cache.set(key, r);
      else cache.delete(key);
      return r;
    }),
  );
  return { results };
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

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : {});

function fleetLines(d: Obj): string[] {
  const days = typeof d.days === "number" ? d.days : 30;
  return (d.cars as unknown[]).map((c) => {
    const car = obj(c);
    const st = obj(car.status);
    const label = String(st.label ?? st.state ?? "");
    const deposit = typeof car.deposit === "number" ? ` Deposit $${car.deposit} refundable.` : "";
    return `- ${car.name} (${car.slug}): $${car.dailyRate}/day.${deposit} ${label}${st.freeFrom ? `, free from ${st.freeFrom}` : ""}. Open in the next ${days} days: ${dateRanges(car.openDates)}. Book: ${car.bookingUrl}`;
  });
}

const BLOCK_CAP = 12000;

/** Guides as one line each (title, topic, link), so all 50 fit. */
function articleLines(d: Obj): string[] {
  return (d.articles as unknown[]).map((a) => {
    const x = obj(a);
    return `- ${x.title}${x.topic ? ` (${x.topic})` : ""}: ${x.url}`;
  });
}

/** The live sources as plain text: one line per car for the fleet, compact JSON for the rest. */
export function knowledgeBlock(results: DmKnowledgeResult[]): string {
  return results
    .map((r) => {
      if (!r.ok) return `LIVE SOURCE: ${r.label}: could not be read just now.`;
      const data = scrubKnowledge(r.data);
      const d = obj(data);
      const head = `LIVE SOURCE: ${r.label} (from ${typeof d.url === "string" ? d.url : r.url})`;
      if (Array.isArray(d.cars)) return `${head}\n${fleetLines(d).join("\n")}`;
      if (Array.isArray(d.articles)) return `${head}\n${articleLines(d).join("\n")}`;
      const json = JSON.stringify(data) ?? "null";
      return `${head}\n${json.length > BLOCK_CAP ? `${json.slice(0, BLOCK_CAP)} ...(cut)` : json}`;
    })
    .join("\n\n");
}

const norm = (u: string) => u.replace(/[.,!?]+$/, "").replace(/\/+$/, "").toLowerCase();

/** Every https link inside the read sources: the only links a reply may carry besides the account's own. Never the source API URLs. */
export function knowledgeLinks(results: DmKnowledgeResult[]): string[] {
  const api = new Set(results.map((r) => norm(r.url)));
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

/** One knowledge row, as plain data: the caller reads the rows, core never does. */
export interface DmAiDoc {
  /** correction and study are pinned; page, transcript, pdf, text and image are picked per chat. */
  kind: string;
  /** The line above its text: "dudrents.com/faq", a file name, a video title. */
  title: string;
  text: string;
  /** Rows marked review or failed are never used. */
  status?: string | null;
}

const PICKED_KINDS = ["page", "transcript", "pdf", "text", "image"];
const usable = (d: DmAiDoc): boolean => !!d.text.trim() && d.status !== "review" && d.status !== "failed";
const fit = (texts: string[], max: number): string[] => {
  let used = 0;
  return texts.filter((t) => (used += t.length + 2) <= max);
};

/**
 * The pinned text of the cached prompt: the team's corrections first (pass
 * them newest first, 4 000 characters), then the study documents (24 000
 * together). A correction is always in front of the model, so it wins. The
 * study documents are sorted, so the cached prompt is the same bytes however
 * the caller read the rows.
 */
export function pinKnowledge(docs: DmAiDoc[]): string {
  const of = (kind: string) => docs.filter((d) => d.kind === kind && usable(d));
  const corrections = fit(of("correction").map((d) => d.text.trim()), 4000).join("\n\n");
  const study = of("study")
    .map((d) => `[${d.title}]\n${d.text.trim()}`)
    .sort()
    .join("\n\n")
    .slice(0, 24000);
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

/**
 * The stored chunks that best match a chat, best first, until the budget is
 * used. Each returned row is one chunk under its document's title. Website
 * pages count a quarter more: the website is the authority.
 */
// ponytail: word overlap, no embeddings. Move to pgvector if thumbs-down shows misses.
export function pickKnowledge(query: string, docs: DmAiDoc[], budget = 6000): DmAiDoc[] {
  const chunks = docs
    .filter((d) => PICKED_KINDS.includes(d.kind) && usable(d))
    .flatMap((d) => chunksOf(d.text).map((text) => ({ kind: d.kind, title: d.title, text, words: new Set(wordsOf(text)) })));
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
/** Names no message may hold: the agency and its people, and the software and the model behind the replies. */
export const DM_AI_NAMES_RE = /\b(tyrone|torerone|toreroflow|claude|anthropic|sonnet|(?:chat ?)?gpt[\w-]*|open ?ai|zernio|manychat|system prompt)\b/i;
/** A message names the agency, its people or the software, the brand's own contact email aside. */
const namesAgency = (bubbles: string[], email: string | null): boolean => {
  const text = bubbles.join("\n");
  return DM_AI_NAMES_RE.test(email ? text.split(email).join(" ") : text);
};

/** What starts a turn: their message, or a follow-up to a question they did not answer. */
export type DmAiEvent = "message" | "follow1" | "follow2" | "follow3";
const FOLLOW_HINT: Record<Exclude<DmAiEvent, "message">, string> = {
  follow1: "follow-up 1 of 3. They have not answered your question for 5 minutes. Write one short nudge in the account's style, with no pressure.",
  follow2: "follow-up 2 of 3. They have not answered for 10 more minutes. Write one short nudge, worded differently, with no pressure.",
  follow3: "follow-up 3 of 3, the last one. They have not answered since yesterday. Write one short last check-in, with no pressure.",
};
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
  event?: DmAiEvent;
  /** The brand's knowledge rows, corrections newest first. */
  knowledge?: DmAiDoc[];
  /** One call of the model: pass dmAiRequest(model, prompt) to messages.create and return readDmAiResponse of the answer. */
  write: (prompt: DmAiPrompt, apiKey?: string) => Promise<W>;
  /** Whether the chat still needs the automated-assistant line. Asked only for a reply. */
  needsDisclosure: () => boolean | Promise<boolean>;
  fetchImpl?: typeof fetch;
}

export type DmAiTurn<W> =
  | { step: "optout"; reason: string; sources: DmKnowledgeResult[] }
  | { step: "model"; decision: DmAiDecision; written: W; sources: DmKnowledgeResult[] };

/**
 * One turn: an opt-out stops it before the model. Everything else goes
 * through the model, so it picks the label and writes any holding line in the
 * account's style and their language: a handoff rule, a photo, a voice note
 * that could not be read and a live source that is down only force the
 * handoff. Then the cleaner, the site's price, the code rules (dmAiGuard),
 * the name guard and the automated-assistant line. A model error is thrown to
 * the caller, with the forced handoff on it as `forced: { code, why }` when
 * there was one.
 */
export async function dmAiTurn<W extends { text: string; refused: boolean }>(i: DmAiTurnInput<W>): Promise<DmAiTurn<W>> {
  // A follow-up answers no new message: their old one is not matched against the rules again.
  const text = i.event && i.event !== "message" ? null : i.text;
  if (i.rules && dmAiOptOut(text)) return { step: "optout", reason: DM_AI_OPT_OUT_WHY, sources: [] };
  const read = async () => (await fetchDmKnowledge(i.clientId, i.brand, { now: i.now, fetchImpl: i.fetchImpl })).results;
  let sources = await read();
  let gap = knowledgeGap(text, sources);
  // A handed off chat stays with the team until a person lets the AI back in, so one slow answer is read once more first.
  if (gap) {
    sources = await read();
    gap = knowledgeGap(text, sources);
  }
  // With live sources, listed prices are answered from them: the price topic stays out, custom deals still hand off.
  const ruleSettings = sources.length ? { ...i.settings, handoffTopics: i.settings.handoffTopics.filter((t) => t !== "price") } : i.settings;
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
  const hint = force ? `${force.why}. A person takes over this chat: choose "handoff".` : i.event && i.event !== "message" ? FOLLOW_HINT[i.event] : "";
  const links = knowledgeLinks(sources);
  const docs = i.knowledge ?? [];
  const theirs = i.lines.filter((l) => l.direction === "in" && l.text).slice(-3).map((l) => l.text);
  const priced = i.label === "booking" || DM_AI_TOPIC_INFO.price.re.test(theirs.join(" "));
  // An age is two digits, which the picker drops ("Im 19 can I rent"): name the topic, so the website's age rule is picked.
  const aged = /\b(?:1[6-9]|2[0-4])\b|\b(?:age|old)\b/i.test(theirs.join(" "));
  const picked = pickKnowledge([...theirs, ...Object.values(i.facts ?? {}), priced ? "discount days deposit miles delivery fee" : "", aged ? "age underage" : ""].join(" "), docs);
  const pinned = pinKnowledge(docs);
  const block = knowledgeBlock(sources);
  const prompt = dmAiPrompt({
    brand: i.brandName,
    handle: i.handle,
    channel: i.channel,
    settings: i.settings,
    disclose: i.brand.disclose,
    k: { now: i.now, timeZone: i.timeZone, block, failed: sources.filter((r) => !r.ok).map((r) => r.label), contactEmail: i.brand.contactEmail, links },
    pinned,
    picked: picked.map((c) => `[${c.title}]\n${c.text}`).join("\n\n"),
    label: i.label,
    labelLocked: i.labelLocked,
    facts: i.facts,
    hint,
    transcript: dmAiTranscript(i.name, i.lines),
  });
  // A model that fails does not undo a handoff the code already decided: the error carries it to the caller.
  const written = await i.write(prompt, i.brand.anthropicKey ?? undefined).catch((e: unknown) => {
    throw force ? Object.assign(e instanceof Error ? e : new Error(String(e)), { forced: force }) : e;
  });
  let decision = written.refused ? dmAiNoAnswer("The AI declined to answer this chat", i.stage) : readDmAiDecision(written.text, i.settings, links);
  const year = i.now.getUTCFullYear();
  decision = dmAiGuard(decision, {
    force,
    locked: i.labelLocked ? i.label : null,
    quote: decision.quote.slug ? await fetchDmQuote(i.brand, decision.quote, { now: i.now, fetchImpl: i.fetchImpl }) : null,
    // Never their own lines, never a video transcript: a number they typed or the owner said on camera is not a price.
    allowed: [
      block,
      pinned,
      ...picked.filter((c) => c.kind !== "transcript").map((c) => c.text),
      ...links,
      i.settings.instructions,
      ...i.settings.lessons.map((l) => l.text),
      ...i.settings.links.map((l) => l.url),
      i.brand.contactEmail,
      `${year} ${year + 1}`,
      ...i.lines.filter((l) => l.direction === "out").map((l) => l.text),
    ],
  });
  if (decision.bubbles.length && namesAgency(decision.bubbles, i.brand.contactEmail)) {
    decision = { ...dmAiNoAnswer("The reply named the agency or the software behind it", decision.stage), label: decision.label, facts: decision.facts, note: decision.note };
  }
  // What earlier turns learned stays unless this one learned better. The note is kept for the team and can
  // become a correction in every later prompt, so no email, phone number or handle stays in it (C14).
  const note = String(scrubKnowledge(decision.note)).replace(/@[\w.]+/g, "").replace(/\s+/g, " ").trim();
  decision = { ...decision, note, facts: Object.fromEntries(DM_AI_FACTS.map((f) => [f, decision.facts[f] || i.facts?.[f] || ""])) as DmAiFacts };
  if (decision.action === "reply" && i.brand.disclose && (await i.needsDisclosure())) {
    decision = { ...decision, bubbles: [dmAiDisclosureText(i.brandName, i.brand.discloseText), ...decision.bubbles] };
  }
  return { step: "model", decision, written, sources };
}
