import type { DmAiAccountView, DmAiFacts, DmAiLabel, DmAiOverview, DmAiQueueRow, DmThreadView } from "@toreroflow/core";
import { api, ApiError } from "./api";

/*
 * AI Responder: the one typed client for its API (apps/api/src/routes/dmAi.ts
 * and the two thread routes in routes/dm.ts). The Home, the setup wizard, the
 * knowledge base and Sent by AI all call the server through here.
 *
 * Every field the Responder adds is optional in these types, so a server that
 * does not have a route or a field yet gives an empty state and never a crash.
 * Turning an account on goes through deploy() only: nothing in the desktop
 * switches the AI on with a plain settings save.
 */

// -----------------------------------------------------------------------------
// GET /clients/:id/dm/ai (changed)
// -----------------------------------------------------------------------------

export interface ResponderToday {
  answered: number;
  links: number;
  handed: number;
  followUps: number;
  sent: number;
}
/** The last run of the test messages. null: never run. */
export interface ResponderTests {
  at: string;
  passed: number;
  total: number;
}
export interface KnowledgeCounts {
  total: number;
  ready: number;
  reading: number;
  review: number;
}
export interface ResponderInfo {
  today: ResponderToday;
  /** The month's Claude budget in cents (5000). */
  budgetCents: number;
  tests: ResponderTests | null;
  knowledge: KnowledgeCounts;
}
/** native: connected through the Instagram login, so it can send on its own. */
export type ResponderAccount = DmAiAccountView & { native?: boolean };
/** label: the AI's label. texted: the owner got a text. holdingSent: the person got the holding line. */
export type ResponderQueueRow = DmAiQueueRow & { label?: DmAiLabel | null; texted?: boolean | string | null; holdingSent?: boolean | string | null };
export type ResponderOverview = Omit<DmAiOverview, "accounts" | "queue"> & {
  accounts: ResponderAccount[];
  queue: ResponderQueueRow[];
  responder?: ResponderInfo;
};

// -----------------------------------------------------------------------------
// POST /clients/:id/dm/ai/test (changed)
// -----------------------------------------------------------------------------

export interface TestBody {
  accountId: string;
  text: string;
  /** The chat before `text`, oldest first (30 at most): "in" is the person, "out" is the account. */
  lines?: Array<{ direction: "in" | "out"; text: string }>;
}
export interface TestResult {
  action: string;
  bubbles: string[];
  reason: string;
  rule?: boolean;
  optOut?: boolean;
  sources?: Array<{ kind: string; label: string; ok: boolean }>;
  label?: DmAiLabel | null;
  asked?: boolean;
  handoff?: string | null;
  source?: string | null;
  /** What it read: live from the website, or stored in the knowledge base. */
  used?: Array<{ kind: "live" | "stored"; name: string }>;
}

// -----------------------------------------------------------------------------
// POST /clients/:id/dm/ai/tests/run and /deploy (new)
// -----------------------------------------------------------------------------

export interface TestRun extends ResponderTests {
  results: Array<{ id: string; name: string; ok: boolean; why: string | null; bubbles: string[] }>;
}

/** Why the server refused to deploy (400 `reason`). */
export type DeployReason = "needs_key" | "needs_source_key" | "needs_alert" | "autopilot_needs_native" | "no_knowledge" | "tests_not_passed" | "bot_still_on";
export interface DeployBody {
  accountIds: string[];
  /** The person ticked "The old keyword bot is switched off". */
  botOff: boolean;
}

/** The `reason` (or `error`) code of a refused call, or null when it failed some other way. */
export function refusalOf(e: unknown): string | null {
  if (!(e instanceof ApiError) || typeof e.body !== "object" || e.body === null) return null;
  const b = e.body as { reason?: unknown; error?: unknown };
  return typeof b.reason === "string" ? b.reason : typeof b.error === "string" ? b.error : null;
}
/** The server's own sentence beside a `reason` code (its `error`), or null. It names what is wrong: which source, which account, how many tests. */
export function refusalText(e: unknown): string | null {
  if (!(e instanceof ApiError) || typeof e.body !== "object" || e.body === null) return null;
  const b = e.body as { reason?: unknown; error?: unknown };
  return typeof b.reason === "string" && typeof b.error === "string" && b.error.trim() ? b.error.trim() : null;
}

/** One live source read just now (POST /dm/ai/brand/check): whether it answered, never its data or a key. */
export interface SourceCheck {
  kind: string;
  label: string;
  url: string;
  ok: boolean;
  error: string | null;
  count: number | null;
}

// -----------------------------------------------------------------------------
// GET /clients/:id/dm/ai/sent and POST /drafts/:draftId/rate (new)
// -----------------------------------------------------------------------------

export type Rating = "up" | "down" | null;
export interface SentRow {
  id: string;
  at: string;
  accountId: string;
  handle: string;
  label: DmAiLabel | null;
  kind: string;
  /** What the person asked (the draft's note). */
  asked: string | null;
  bubbles: string[];
  handed: boolean;
  rating: Rating;
  /** The correction a thumbs-down taught it. */
  taught: string | null;
  threadId?: string;
  contactName?: string | null;
}
export interface SentPage {
  rows: SentRow[];
  next: string | null;
  sentToday: number;
}
export interface SentQuery {
  accountId?: string;
  label?: DmAiLabel;
  cursor?: string;
  limit?: number;
}
export interface RateBody {
  rating: Rating;
  /** Needed with "down": what it should have said, 1 to 500 characters. */
  correction?: string;
}

// -----------------------------------------------------------------------------
// The knowledge base (new)
// -----------------------------------------------------------------------------

export const KNOWLEDGE_GROUPS = ["Website", "DM study", "Videos", "Files", "Corrections"] as const;
export type KnowledgeGroup = (typeof KNOWLEDGE_GROUPS)[number];
export interface KnowledgeSource {
  id: string;
  group: KnowledgeGroup;
  kind: string;
  name: string;
  meta: string | null;
  /** ready, reading, or review ("Needs a look"). */
  status: string;
  note: string | null;
  fetchedAt: string | null;
  pages?: number;
}
export interface KnowledgeList {
  sources: KnowledgeSource[];
  counts: KnowledgeCounts;
}

// -----------------------------------------------------------------------------
// The Inbox: GET /clients/:id/dm/threads, GET and PATCH /dm/threads/:threadId (changed)
// -----------------------------------------------------------------------------

export type LabelledThread = DmThreadView & { aiLabel?: DmAiLabel | null; lastByAi?: boolean };
/**
 * `labelCounts` of the list's first page: the chats under each label. The
 * Inbox asks for one label with ?label= (threadQuery in lib/inbox.ts).
 */
export type LabelCounts = Partial<Record<DmAiLabel, number>>;

/** One follow-up after the AI asked something: sent, or still scheduled (the server works out the time). */
export interface FollowUp {
  step: number;
  at: string | null;
  state: string;
}
/**
 * What GET /dm/threads/:threadId adds to the thread's `ai` for Lead details
 * and the lines between the bubbles. Every field is optional: an older server
 * sends none of them, and the Inbox then shows the chat as it always did.
 */
export interface ThreadAiInfo {
  label?: DmAiLabel | null;
  /** A person picked the label, so the AI leaves it alone. */
  locked?: boolean;
  /** What the AI learned so far: car, dates, area, age, insurance ("" when unknown). */
  facts?: Partial<DmAiFacts> | null;
  followUps?: FollowUp[];
  handoff?: string | null;
  /** The owner got a text about this chat. */
  texted?: boolean | string | null;
  /** What the AI did here, oldest first. */
  events?: Array<{ at: string; text: string }>;
}
/** Those fields of a thread answer, from the thread's `ai` and, should the server put them there, the answer's own `ai`. */
export const threadAiInfo = (d: { thread: { ai?: object | null }; ai?: object | null } | null | undefined): ThreadAiInfo => ({
  ...(d?.ai as ThreadAiInfo | undefined),
  ...(d?.thread.ai as ThreadAiInfo | undefined),
});

/** "?a=1&b=2" from the set fields of `q`, "" when none is set. */
export function queryOf(q: object): string {
  const s = new URLSearchParams(Object.entries(q).flatMap(([k, v]) => (v == null || v === "" ? [] : [[k, String(v)]]))).toString();
  return s ? `?${s}` : "";
}

export const aiResponder = {
  overview: (clientId: string, range: "today" | "7" | "30" = "today") => api.get<ResponderOverview>(`/clients/${clientId}/dm/ai?range=${range}`),
  /** Nothing is sent: what the AI would answer, its label, and what it read. */
  test: (clientId: string, body: TestBody) => api.post<TestResult>(`/clients/${clientId}/dm/ai/test`, body),
  /** Runs the whole test set on the brand's key. 409 while a run is going. */
  runTests: (clientId: string) => api.post<TestRun>(`/clients/${clientId}/dm/ai/tests/run`, {}),
  /** Reads every live source now, the same read Deploy makes before it turns anything on. */
  checkSources: (clientId: string) => api.post<{ results: SourceCheck[] }>(`/clients/${clientId}/dm/ai/brand/check`),
  /** The only way an account is switched on. Refused with a DeployReason (see refusalOf). */
  deploy: (clientId: string, body: DeployBody) => api.post<{ ok: true; accounts: ResponderAccount[] }>(`/clients/${clientId}/dm/ai/deploy`, body),
  sent: (clientId: string, q: SentQuery = {}) => api.get<SentPage>(`/clients/${clientId}/dm/ai/sent${queryOf(q)}`),
  rate: (clientId: string, draftId: string, body: RateBody) => api.post<{ rating: Rating; taught: string | null }>(`/clients/${clientId}/dm/ai/drafts/${draftId}/rate`, body),
  knowledge: (clientId: string) => api.get<KnowledgeList>(`/clients/${clientId}/dm/ai/knowledge`),
  /** 1 to 10 files, 25 MB each, in the multipart field "files". */
  addFiles: (clientId: string, files: File[]) => {
    const form = new FormData();
    for (const f of files) form.append("files", f, f.name);
    return api.postForm<{ files: KnowledgeSource[] }>(`/clients/${clientId}/dm/ai/knowledge/files`, form);
  },
  /** whole: read the whole site, not only this page. */
  addLink: (clientId: string, url: string, whole: boolean) => api.post<{ source: KnowledgeSource }>(`/clients/${clientId}/dm/ai/knowledge/links`, { url, whole }),
  readNow: (clientId: string, fileId: string) => api.post<{ source: KnowledgeSource }>(`/clients/${clientId}/dm/ai/knowledge/${fileId}/read`),
  /** "Use it": a source that needed a look becomes ready. */
  accept: (clientId: string, fileId: string) => api.post<{ source: KnowledgeSource }>(`/clients/${clientId}/dm/ai/knowledge/${fileId}/accept`),
  removeSource: (clientId: string, fileId: string) => api.del<{ ok: true }>(`/clients/${clientId}/dm/ai/knowledge/${fileId}`),
  /** A person's own label: the server locks it, so the AI does not change it back. */
  setLabel: (clientId: string, threadId: string, aiLabel: DmAiLabel) => api.patch<{ thread: LabelledThread }>(`/clients/${clientId}/dm/threads/${threadId}`, { aiLabel }),
};
