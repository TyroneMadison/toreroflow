import { z } from "zod";
import type { DmStage } from "./dm";
import { dmAiHandoffMatch, dmAiOptOut, dmAiSystemPrompt, readDmAiDecision, type DmAiChannel, type DmAiDecision, type DmAiPromptKnowledge, type DmAiSettings } from "./dmAi";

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

export const DM_AI_SOURCE_KINDS = ["fleet", "chauffeur", "yachts", "tolls", "articles", "promos", "hotels", "page"] as const;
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

/** Every source of the brand, in parallel, each cached (read or failed) for one minute per client. fresh skips the cache. */
export async function fetchDmKnowledge(
  clientId: string,
  b: Pick<DmAiBrandSettings, "sources" | "sourceHeader" | "sourceKey">,
  opts: { now?: Date; fetchImpl?: typeof fetch; timeoutMs?: number; fresh?: boolean } = {},
): Promise<DmKnowledge> {
  const now = opts.now ?? new Date();
  const headers = sourceHeaders(b);
  const results = await Promise.all(
    b.sources.map(async (s) => {
      const key = `${clientId}|${s.kind}|${s.url}`;
      const hit = cache.get(key);
      if (!opts.fresh && hit && now.getTime() - hit.fetchedAt.getTime() < CACHE_MS) return hit;
      // A web page source never gets the key: it is for the brand's own JSON sources.
      const r = await readSource(s, s.kind === "page" ? {} : headers, opts.fetchImpl ?? fetch, opts.timeoutMs ?? 6000, now);
      cache.set(key, r);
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
    return `- ${car.name} (${car.slug}): $${car.dailyRate}/day. ${label}${st.freeFrom ? `, free from ${st.freeFrom}` : ""}. Open in the next ${days} days: ${dateRanges(car.openDates)}. Book: ${car.bookingUrl}`;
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

/** The first source that could not be read and that this message depends on. */
export function knowledgeGap(text: string | null | undefined, results: DmKnowledgeResult[]): { kind: DmAiSourceKind; why: string } | null {
  const t = text ?? "";
  const r = results.find((x) => !x.ok && DM_AI_SOURCE_INFO[x.kind].topic?.test(t));
  return r ? { kind: r.kind, why: `${r.label} could not be read just now` } : null;
}

// ---------------------------------------------------------------------------
// One reply, the same in the worker and in Try a test message
// ---------------------------------------------------------------------------

export const DM_AI_OPT_OUT_WHY = "They asked not to be messaged";
const AGENCY_RE = /\b(tyrone|torerone|toreroflow)\b/i;
/** The reply names the agency or its people, the brand's own contact email aside. */
const namesAgency = (bubbles: string[], email: string | null): boolean => {
  const text = bubbles.join("\n");
  return AGENCY_RE.test(email ? text.split(email).join(" ") : text);
};

export interface DmAiTurnInput<W extends { text: string; refused: boolean }> {
  clientId: string;
  brandName: string;
  handle: string;
  channel: DmAiChannel;
  settings: DmAiSettings;
  brand: DmAiBrandSettings;
  /** Their newest message. */
  text: string | null;
  /** dmAiTranscript of the chat. */
  transcript: string;
  now: Date;
  timeZone: string;
  /** The worker's own replies and Try a test message: an opt-out and the handoff rules stop it first. A person's request skips both. */
  rules: boolean;
  /** Kept when the model declines. */
  stage?: DmStage;
  write: (system: string, user: string, apiKey?: string) => Promise<W>;
  /** Whether the chat still needs the automated-assistant line. Asked only for a reply. */
  needsDisclosure: () => boolean | Promise<boolean>;
  fetchImpl?: typeof fetch;
}

export type DmAiTurn<W> =
  | { step: "optout" | "rule" | "gap"; reason: string; sources: DmKnowledgeResult[] }
  | { step: "model"; decision: DmAiDecision; written: W; sources: DmKnowledgeResult[] };

/**
 * Opt-out, handoff rules, the live sources (a source it depends on that cannot
 * be read hands off), the model on the brand's key, the agency-name guard and
 * the automated-assistant line. A model error is thrown to the caller.
 */
export async function dmAiTurn<W extends { text: string; refused: boolean }>(i: DmAiTurnInput<W>): Promise<DmAiTurn<W>> {
  if (i.rules && dmAiOptOut(i.text)) return { step: "optout", reason: DM_AI_OPT_OUT_WHY, sources: [] };
  // With live sources, listed prices are answered from them: the price topic stays out, custom deals still hand off.
  const ruleSettings = i.brand.sources.length ? { ...i.settings, handoffTopics: i.settings.handoffTopics.filter((t) => t !== "price") } : i.settings;
  const rule = i.rules ? dmAiHandoffMatch(i.text, ruleSettings) : null;
  if (rule) return { step: "rule", reason: rule.why, sources: [] };
  const sources = i.brand.sources.length ? (await fetchDmKnowledge(i.clientId, i.brand, { now: i.now, fetchImpl: i.fetchImpl })).results : [];
  const gap = knowledgeGap(i.text, sources);
  if (gap) return { step: "gap", reason: `${gap.why}, so the team should answer`, sources };
  const links = knowledgeLinks(sources);
  // A contact email alone still brings the email, privacy and agency rules.
  const k: DmAiPromptKnowledge | undefined = sources.length || i.brand.contactEmail
    ? { now: i.now, timeZone: i.timeZone, block: knowledgeBlock(sources), failed: sources.filter((r) => !r.ok).map((r) => r.label), contactEmail: i.brand.contactEmail, links }
    : undefined;
  const written = await i.write(dmAiSystemPrompt(i.brandName, i.handle, i.settings, i.channel, k), i.transcript, i.brand.anthropicKey ?? undefined);
  let decision: DmAiDecision = written.refused
    ? { action: "handoff", bubbles: [], stage: i.stage ?? "engaged", note: "", reason: "The AI declined to answer this chat" }
    : readDmAiDecision(written.text, i.settings, links);
  if (decision.action === "reply" && namesAgency(decision.bubbles, i.brand.contactEmail)) decision = { ...decision, action: "handoff", bubbles: [], reason: "The reply named the agency" };
  if (decision.action === "reply" && i.brand.disclose && (await i.needsDisclosure())) {
    decision = { ...decision, bubbles: [dmAiDisclosureText(i.brandName, i.brand.discloseText), ...decision.bubbles] };
  }
  return { step: "model", decision, written, sources };
}
