import type { DmAiAccountView, DmAiFacts, DmAiLabel, DmAiOverview, DmAiQueueRow, DmThreadView } from "@toreroflow/core";
import { api, ApiError } from "./api";

/*
 * AI Responder: the one typed client for its API (apps/api/src/routes/dmAi.ts
 * and the two thread routes in routes/dm.ts). The Home, the setup wizard, the
 * knowledge base and Sent by AI all call the server through here.
 *
 * Every field the Responder adds is optional in these types, so a server that
 * does not have a route or a field yet gives an empty state and never a crash.
 * An Instagram account is turned on through deploy() only. Messenger and
 * TikTok are switched by a plain settings save, as before the Responder
 * (switchPath in aiMetrics.ts picks the way).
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
/**
 * The last run of the test messages. null: never run. POST tests/run answers
 * all of it. The overview sends the three numbers only, so after a reload the
 * list of failed tests is gone until the next run (and shows again by itself
 * should the overview ever send `results`).
 */
export interface ResponderTests {
  at: string;
  passed: number;
  total: number;
  /** Why the run stopped before the end (the key, its limit, its billing), in words. null or missing: it ran through. */
  stopped?: string | null;
  /** why: a plain sentence from the server, printed as it comes. */
  results?: Array<{ id: string; name: string; ok: boolean; why: string | null; bubbles: string[] }>;
}
export interface KnowledgeCounts {
  total: number;
  ready: number;
  reading: number;
  review: number;
}
export interface ResponderInfo {
  today: ResponderToday;
  /** The month's budget in cents (5000). The overview's monthCostCents beside it counts replies and drafts, not the test messages. */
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
  /** How many of the answers so far came out of the ebook. Left out at 0: an older server knows no such field. */
  bookAnswers?: number;
}
export interface TestResult {
  action: string;
  bubbles: string[];
  /** The emoji it would put on their message. */
  react?: string;
  reason: string;
  /** The AI's own note about the chat, for the team. */
  note?: string | null;
  rule?: boolean;
  optOut?: boolean;
  /** It used up one of the chat's free answers from the ebook. */
  book?: boolean;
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

/** What POST tests/run answers: the run with every test in it. */
export type TestRun = ResponderTests & { results: NonNullable<ResponderTests["results"]> };

/** Why the server refused to deploy (400 `reason`). needs_alert also comes when the address for text alerts was tried and did not answer well. */
export type DeployReason = "needs_key" | "needs_source_key" | "needs_alert" | "autopilot_needs_native" | "no_knowledge" | "tests_not_passed" | "bot_still_on";
/**
 * Every other `reason` the Responder's routes send beside their `error`
 * sentence. The screens print the sentence (refusalText): a code is matched
 * only to pick what to offer next.
 *   PUT /dm/ai/:accountId    use_deploy, autopilot_needs_native
 *   PUT /dm/ai/brand         one_alert, private_source, private_path, key_in_use, alert_in_use, same_key
 *   POST /dm/ai/test         ai_key_unreadable, ai_not_configured
 *   POST /dm/ai/tests/run    ai_key_unreadable, needs_key, no_account, tests_running
 *   POST /drafts/:id/rate    names_agency
 *   the knowledge base       bad_link, already_read, not_removable
 */
export type RefusalReason =
  | DeployReason
  | "use_deploy"
  | "one_alert"
  | "private_source"
  | "private_path"
  | "key_in_use"
  | "alert_in_use"
  | "same_key"
  | "ai_key_unreadable"
  | "ai_not_configured"
  | "no_account"
  | "tests_running"
  | "names_agency"
  | "bad_link"
  | "already_read"
  | "not_removable";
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

/**
 * One live source read just now (POST /dm/ai/brand/check): whether it
 * answered, never its data or a key. A brand with an address for text alerts
 * gets one more row, kind "alert": the address was tried (no text is sent),
 * and `error` says why when it is not good. It is not a source the AI reads
 * (sourceProbe in aiMetrics.ts keeps the two apart). Asked with keys, each
 * saved Claude key gets a row too, kind "key" or "backup_key".
 */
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
export interface RateAnswer {
  rating: Rating;
  taught: string | null;
  /** After a thumbs-down: the corrections saved for the brand, and how many of them the AI reads now (the newest ones). */
  corrections?: { saved: number; used: number };
}

// -----------------------------------------------------------------------------
// The knowledge base (new)
// -----------------------------------------------------------------------------

export const KNOWLEDGE_GROUPS = ["Corrections", "Files", "Website", "DM study", "Videos"] as const;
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
  /** false: the server keeps this row (a video's transcript, the DM study), and DELETE answers 400 not_removable. Missing on an older server: removable. */
  removable?: boolean;
  /** With removable false: why, in the server's words. */
  removableWhy?: string;
}
export interface KnowledgeList {
  sources: KnowledgeSource[];
  counts: KnowledgeCounts;
  /** Answers learned from the DMs are used with no "Use it". Missing on an older server. */
  autoLearn?: boolean;
}
/** One call of POST /knowledge/files, answered per file: what was stored, and each file the AI cannot read with the reason. */
export interface FilesAnswer {
  files: KnowledgeSource[];
  refused?: Array<{ name: string; error: string }>;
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
  /** Reads every live source now, the same read Deploy makes before it turns anything on. keys: tries the saved Claude keys too, a paid call each, so only when a person asks. */
  checkSources: (clientId: string, keys = false) => api.post<{ results: SourceCheck[] }>(`/clients/${clientId}/dm/ai/brand/check`, keys ? { keys } : undefined),
  /** The only way an Instagram account is switched on. Refused with a DeployReason (see refusalOf). It also tries the address for text alerts, so it can take some seconds. */
  deploy: (clientId: string, body: DeployBody) => api.post<{ ok: true; accounts: ResponderAccount[] }>(`/clients/${clientId}/dm/ai/deploy`, body),
  sent: (clientId: string, q: SentQuery = {}) => api.get<SentPage>(`/clients/${clientId}/dm/ai/sent${queryOf(q)}`),
  rate: (clientId: string, draftId: string, body: RateBody) => api.post<RateAnswer>(`/clients/${clientId}/dm/ai/drafts/${draftId}/rate`, body),
  knowledge: (clientId: string) => api.get<KnowledgeList>(`/clients/${clientId}/dm/ai/knowledge`),
  /**
   * 1 to 10 files, DM_AI_FILE_MAX_MB each, in the multipart field "files". 201 when at
   * least one was stored. 400 with the same body (files empty) when none was:
   * the ApiError's body holds `refused`. 413 refuses the whole call.
   */
  addFiles: (clientId: string, files: File[]) => {
    const form = new FormData();
    for (const f of files) form.append("files", f, f.name);
    return api.postForm<FilesAnswer>(`/clients/${clientId}/dm/ai/knowledge/files`, form);
  },
  /** whole: read the whole site, not only this page. */
  addLink: (clientId: string, url: string, whole: boolean) => api.post<{ source: KnowledgeSource }>(`/clients/${clientId}/dm/ai/knowledge/links`, { url, whole }),
  readNow: (clientId: string, fileId: string) => api.post<{ source: KnowledgeSource }>(`/clients/${clientId}/dm/ai/knowledge/${fileId}/read`),
  /** "Use it": a source that needed a look becomes ready. */
  accept: (clientId: string, fileId: string) => api.post<{ source: KnowledgeSource }>(`/clients/${clientId}/dm/ai/knowledge/${fileId}/accept`),
  /** Use learned answers automatically. used: how many waiting ones are in use now. */
  setAutoLearn: (clientId: string, on: boolean) => api.put<{ autoLearn: boolean; used: number }>(`/clients/${clientId}/dm/ai/knowledge/auto-learn`, { on }),
  /** A book the brand sells, or an ordinary file. */
  setBook: (clientId: string, fileId: string, book: boolean) => api.post<{ source: KnowledgeSource }>(`/clients/${clientId}/dm/ai/knowledge/${fileId}/book`, { book }),
  removeSource: (clientId: string, fileId: string) => api.del<{ ok: true }>(`/clients/${clientId}/dm/ai/knowledge/${fileId}`),
  /** A person's own label: the server locks it, so the AI does not change it back. */
  setLabel: (clientId: string, threadId: string, aiLabel: DmAiLabel) => api.patch<{ thread: LabelledThread }>(`/clients/${clientId}/dm/threads/${threadId}`, { aiLabel }),
};
