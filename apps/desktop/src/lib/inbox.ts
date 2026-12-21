import {
  DM_AI_DEFAULTS,
  DM_AI_FOLLOW_LAST_MS,
  DM_AI_FOLLOW_MS,
  DM_STAGE_LABEL,
  TIKTOK_DM,
  type DmAiLabel,
  type DmContactView,
  type DmMessageView,
  type DmPlatform,
  type DmStage,
  type DmThreadView,
} from "@toreroflow/core";

/*
 * The Inbox and Contacts (F3): the rules the screens share, kept out of the
 * components so inbox.check.ts can run them without a browser.
 */

/** The Inbox's channels (TT1 adds TikTok, through Zernio, reply only). */
export const DM_CHANNELS: readonly DmPlatform[] = ["instagram", "facebook", "tiktok"];
export const isDmChannel = (p: string): p is DmPlatform => (DM_CHANNELS as readonly string[]).includes(p);
/** "Instagram", "Messenger", "TikTok". */
export const channelName = (p: DmPlatform): string => (p === "facebook" ? "Messenger" : p === "tiktok" ? "TikTok" : "Instagram");
/** An account as chips and lists name it: Messenger by name, the others by handle. */
export const accountName = (a: { platform: string; handle: string }): string => (a.platform === "facebook" ? "Messenger" : `@${a.handle.replace(/^@/, "")}`);

/** The four states a conversation shows (mockups 02, 02d), from the API's status and pause. */
export const CONVO_STATES = ["active", "paused", "flagged", "done"] as const;
export type ConvoState = (typeof CONVO_STATES)[number];
export const CONVO_LABEL: Record<ConvoState, string> = { active: "Active", paused: "Paused", flagged: "Flagged", done: "Done" };

/** What one row or the details pane says the conversation is. Done and Flagged win over Paused. */
export function convoState(t: Pick<DmThreadView, "status" | "pausedAt">): ConvoState {
  if (t.status === "done") return "done";
  if (t.status === "waiting") return "flagged";
  return t.pausedAt ? "paused" : "active";
}

/** The status tabs over the list, as list query parameters. */
export const LIST_TABS = [{ id: "all", label: "All" }, ...CONVO_STATES.map((id) => ({ id, label: CONVO_LABEL[id] }))] as const;
export type ListTab = (typeof LIST_TABS)[number]["id"];

export interface InboxFilters {
  tab: ListTab;
  search: string;
  accountId: string | null;
  stage: DmStage | null;
  tag: string | null;
  unread: boolean;
  platform: DmPlatform | null;
  /** AI Responder: one label, picked on the chips row. */
  label: DmAiLabel | null;
}
export const NO_FILTERS: InboxFilters = { tab: "all", search: "", accountId: null, stage: null, tag: null, unread: false, platform: null, label: null };

/** GET /clients/:id/dm/threads query for these filters. */
export function threadQuery(f: InboxFilters, limit?: number): string {
  const q = new URLSearchParams();
  if (f.tab === "active") (q.set("status", "open"), q.set("paused", "0"));
  else if (f.tab === "paused") q.set("paused", "1");
  else if (f.tab === "flagged") q.set("status", "waiting");
  else if (f.tab === "done") q.set("status", "done");
  if (f.search.trim()) q.set("search", f.search.trim());
  if (f.accountId) q.set("accountId", f.accountId);
  if (f.platform) q.set("platform", f.platform);
  if (f.stage) q.set("stage", f.stage);
  if (f.tag) q.set("tag", f.tag);
  if (f.label) q.set("label", f.label);
  if (f.unread) q.set("unread", "1");
  if (limit) q.set("limit", String(limit));
  const s = q.toString();
  return s ? `?${s}` : "";
}

/**
 * Picking a conversation state is up to two calls: Active and Paused are the
 * pause switch on an open thread, Flagged and Done are the status.
 */
export function stateChange(from: Pick<DmThreadView, "status" | "pausedAt">, to: ConvoState): { status?: "open" | "waiting" | "done"; pause?: boolean } {
  const out: { status?: "open" | "waiting" | "done"; pause?: boolean } = {};
  const status = to === "flagged" ? "waiting" : to === "done" ? "done" : "open";
  if (status !== from.status) out.status = status;
  if (to === "paused" && !from.pausedAt) out.pause = true;
  if (to === "active" && from.pausedAt) out.pause = false;
  return out;
}

/** The person's name as rows show it. */
export const who = (c: Pick<DmContactView, "displayName" | "handle">): string => c.displayName?.trim() || c.handle?.trim() || "Instagram user";
/** "@handle", or null for Messenger people (no handle). */
export const atHandle = (c: Pick<DmContactView, "handle">): string | null => (c.handle ? `@${c.handle.replace(/^@/, "")}` : null);

/** One of the mockups' eight avatar tones (c1..c8), stable per person. */
export function tone(id: string): string {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0;
  return `c${(h % 8) + 1}`;
}

/** The row's second line: their words, or "You: ..." when the account wrote last. What the AI wrote carries the AI tag, not "You". */
export function previewLine(t: Pick<DmThreadView, "lastPreview" | "lastDirection" | "lastByAi">): string {
  const p = t.lastPreview?.trim() || "No messages yet";
  return t.lastDirection === "out" && t.lastPreview && !t.lastByAi ? `You: ${p}` : p;
}

/**
 * The list once a conversation (or, with no id, every one) is marked read
 * (F7), drawn before the server answers: its dot goes and its messages leave
 * the unread count. The next list read reconciles either way.
 */
export function markedRead<L extends { threads: Array<{ id: string; unread: number }>; counts: { unread: number } }>(list: L, threadId?: string): L {
  const hit = (t: { id: string }) => !threadId || t.id === threadId;
  const cleared = list.threads.reduce((n, t) => n + (hit(t) ? t.unread : 0), 0);
  return {
    ...list,
    threads: list.threads.map((t) => (hit(t) && t.unread ? { ...t, unread: 0 } : t)),
    counts: { ...list.counts, unread: threadId ? Math.max(0, list.counts.unread - cleared) : 0 },
  };
}

/** "now", "4m", "2h", "3d", then "Nov 12". */
export function ago(iso: string | null, now = Date.now()): string {
  if (!iso) return "";
  const then = new Date(iso).getTime();
  if (!Number.isFinite(then)) return "";
  const mins = Math.floor((now - then) / 60_000);
  if (mins < 1) return "now";
  if (mins < 60) return `${mins}m`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d`;
  return shortDate(iso);
}

export const shortDate = (iso: string): string => new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric" });
export const clock = (d: Date): string => d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });

/** "14h 12m", "38m", "under a minute". */
export function span(ms: number): string {
  const mins = Math.floor(ms / 60_000);
  if (mins < 1) return "under a minute";
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  if (h >= 48) return `${Math.floor(h / 24)} days`;
  return h ? `${h}h ${m}m` : `${m}m`;
}

/** "2 days ago", "3 hours ago", "just now", for the closed window line. */
export function agoWords(ms: number): string {
  const mins = Math.floor(ms / 60_000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins} ${mins === 1 ? "minute" : "minutes"} ago`;
  const h = Math.floor(mins / 60);
  if (h < 24) return `${h} ${h === 1 ? "hour" : "hours"} ago`;
  const d = Math.floor(h / 24);
  return `${d} ${d === 1 ? "day" : "days"} ago`;
}

/**
 * Whether a reply can go out, for the composer (mockups 02 and 10e).
 * Native threads know Meta's window; Zernio applies it on its side, so those
 * stay open and the send answers if it was too late.
 */
export type ReplyState =
  | { kind: "open"; left: string | null; replies?: number | null }
  | { kind: "closed"; closedAgo: string | null }
  | { kind: "cap" }
  | { kind: "reconnect" }
  | { kind: "viewer" };
export function replyState(
  t: Pick<DmThreadView, "source" | "canReply" | "windowEndsAt"> & Partial<Pick<DmThreadView, "platform" | "repliesLeft">>,
  viewer: boolean,
  now = Date.now(),
): ReplyState {
  if (viewer) return { kind: "viewer" };
  if (!t.canReply) return { kind: "reconnect" };
  // TikTok (TT1): 10 replies within 48 hours of their last message, known once the thread was read.
  if (t.platform === "tiktok") {
    if (!t.windowEndsAt) return { kind: "closed", closedAgo: null };
    const end = new Date(t.windowEndsAt).getTime();
    if (end <= now) return { kind: "closed", closedAgo: agoWords(now - end) };
    if (t.repliesLeft === 0) return { kind: "cap" };
    return { kind: "open", left: span(end - now), replies: t.repliesLeft ?? null };
  }
  if (t.source !== "native") return { kind: "open", left: null };
  if (!t.windowEndsAt) return { kind: "closed", closedAgo: null };
  const end = new Date(t.windowEndsAt).getTime();
  return end > now ? { kind: "open", left: span(end - now) } : { kind: "closed", closedAgo: agoWords(now - end) };
}

/**
 * TikTok sends text or one image, never both (TT1): what the composer allows
 * now and the short hint that says why. A JPG or PNG up to 3 MB.
 */
export function tiktokCompose(text: string, hasPhoto: boolean): { canAttach: boolean; canType: boolean; hint: string | null } {
  if (hasPhoto) return { canAttach: false, canType: false, hint: "TikTok sends text or one photo, not both. Remove the photo to type." };
  if (text.trim()) return { canAttach: false, canType: true, hint: "TikTok sends text or one photo, not both. Clear the text to attach a photo." };
  return { canAttach: true, canType: true, hint: null };
}
/** Why this file cannot go to TikTok, or null. */
export function tiktokPhotoProblem(f: { type: string; size: number }): string | null {
  if (!(TIKTOK_DM.imageTypes as readonly string[]).includes(f.type)) return "TikTok takes one JPG or PNG in a message.";
  if (f.size > TIKTOK_DM.imageMaxBytes) return "TikTok takes images up to 3 MB in a message.";
  return null;
}
/** The composer's line under the box on TikTok: "47h 12m left in the reply window · 7 of 10 replies left" (phone: "47h 12m left · ..."). */
export function tiktokFoot(s: ReplyState, phone = false): string {
  if (s.kind !== "open") return "";
  const parts = [s.left ? (phone ? `${s.left} left` : `${s.left} left in the reply window`) : "48 hour reply window", s.replies === null || s.replies === undefined ? null : `${s.replies} of ${TIKTOK_DM.maxReplies} replies left`];
  return parts.filter(Boolean).join(" \u00b7 ");
}

/** The green dot on the avatar: their reply window is open. */
export const windowOpen = (t: Pick<DmThreadView, "windowEndsAt">, now = Date.now()): boolean =>
  !!t.windowEndsAt && new Date(t.windowEndsAt).getTime() > now;

/** "Today, 9:14 AM", "Yesterday, 6:42 PM", "Monday, 4:10 PM", "Nov 12, 4:10 PM". */
export function dayLabel(iso: string, now = Date.now()): string {
  const d = new Date(iso);
  const day = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((day(new Date(now)) - day(d)) / 86_400_000);
  const head =
    diff === 0 ? "Today" : diff === 1 ? "Yesterday" : diff > 1 && diff < 7 ? d.toLocaleDateString("en-US", { weekday: "long" }) : shortDate(iso);
  return `${head}, ${clock(d)}`;
}

/** What the AI did in a chat, said in a line between the bubbles ("No reply for 5 minutes. Follow-up 1 of 3"). */
export interface ThreadNote {
  at: string;
  text: string;
}

/**
 * Bubbles in a run join (4px corners); a gap over an hour starts a new day
 * line. The AI's notes sit by time: each one above the first message that
 * came after it (a run breaks there), the rest under the newest message.
 * Notes older than the first message on screen belong to a page not loaded.
 */
export type Item =
  | { kind: "sep"; key: string; label: string }
  | { kind: "note"; key: string; label: string }
  | { kind: "msg"; key: string; m: DmMessageView; pos: "single" | "first" | "mid" | "last"; avatar: boolean };
const RUN_MS = 5 * 60_000;
const SEP_MS = 60 * 60_000;
export function threadItems(messages: DmMessageView[], now = Date.now(), notes?: readonly ThreadNote[] | null): Item[] {
  const out: Item[] = [];
  const at = (m: DmMessageView) => (m.sentAt ? new Date(m.sentAt).getTime() : 0);
  const first = messages[0] ? at(messages[0]) : 0;
  const left = (notes ?? [])
    .map((n, i) => ({ key: `note-${i}-${n.at}`, label: String(n.text ?? "").trim(), t: Date.parse(n.at) }))
    .filter((n) => n.label && Number.isFinite(n.t) && n.t >= first)
    .sort((a, b) => a.t - b.t);
  /** The notes right above message i: written after the message before it, at or before its own time. */
  const above = messages.map((m) => {
    const later = left.findIndex((n) => n.t > at(m));
    return left.splice(0, later < 0 ? left.length : later);
  });
  messages.forEach((m, i) => {
    const prev = messages[i - 1];
    const next = messages[i + 1];
    if (m.sentAt && (!prev || at(m) - at(prev) > SEP_MS || new Date(at(m)).toDateString() !== new Date(at(prev)).toDateString())) {
      out.push({ kind: "sep", key: `sep-${m.id}`, label: dayLabel(m.sentAt, now) });
    }
    for (const n of above[i]!) out.push({ kind: "note", key: n.key, label: n.label });
    const joinsPrev = !!prev && prev.direction === m.direction && at(m) - at(prev) <= RUN_MS && out[out.length - 1]?.kind === "msg";
    const joinsNext =
      !!next && next.direction === m.direction && at(next) - at(m) <= RUN_MS && !(at(next) - at(m) > SEP_MS) && !above[i + 1]!.length;
    const pos = joinsPrev && joinsNext ? "mid" : joinsPrev ? "last" : joinsNext ? "first" : "single";
    out.push({ kind: "msg", key: m.id, m, pos, avatar: m.direction === "in" && !joinsNext });
  });
  for (const n of left) out.push({ kind: "note", key: n.key, label: n.label });
  return out;
}

/**
 * The phone composer's line, and the details pane's note, while the AI answers in a chat.
 * ponytail: says the core default (12 hours). The thread answer does not carry the account's
 * own pause hours; read them from its `ai` block here if the route ever sends them.
 */
export const AI_STAYS_OUT = `Reply yourself and the AI stays out of this chat for ${DM_AI_DEFAULTS.resumeAfterHours} hours`;

/** "5 min", "10 min", "23 hours": the wait before follow-up 1, 2 and 3. */
const FOLLOW_STEPS = [...DM_AI_FOLLOW_MS.map((ms) => `${ms / 60_000} min`), `${DM_AI_FOLLOW_LAST_MS / 3_600_000} hours`];

/** "2:19 PM" today, "tomorrow 1:13 PM", "yesterday 9:02 AM", else "Nov 12, 4:10 PM". */
export function nearTime(iso: string, now = Date.now()): string {
  const d = new Date(iso);
  const day = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((day(d) - day(new Date(now))) / 86_400_000);
  return diff === 0 ? clock(d) : diff === 1 ? `tomorrow ${clock(d)}` : diff === -1 ? `yesterday ${clock(d)}` : `${shortDate(iso)}, ${clock(d)}`;
}

/** One row of the follow-up timeline in Lead details: "5 min", "Sent 2:19 PM". */
export interface FollowRow {
  step: number;
  name: string;
  text: string;
  sent: boolean;
}
/** The timeline as the server lists it (sent steps, and the ones still scheduled), in step order. */
export function followRows(steps: ReadonlyArray<{ step: number; at?: string | null; state?: string | null }> | null | undefined, now = Date.now()): FollowRow[] {
  return [...(steps ?? [])]
    .sort((a, b) => a.step - b.step)
    .map((f) => {
      const state = String(f.state || "scheduled");
      const when = f.at && Number.isFinite(Date.parse(f.at)) ? nearTime(f.at, now) : "";
      return { step: f.step, name: FOLLOW_STEPS[f.step - 1] ?? `Step ${f.step}`, text: `${state.charAt(0).toUpperCase()}${state.slice(1)}${when ? ` ${when}` : ""}`, sent: state === "sent" };
    });
}

const sentMs = (m: Pick<DmMessageView, "sentAt">): number => (m.sentAt ? Date.parse(m.sentAt) || 0 : 0);
const sameList = (a: DmMessageView[], b: DmMessageView[]) =>
  a.length === b.length && a.every((m, i) => m === b[i] || JSON.stringify(m) === JSON.stringify(b[i]));

/**
 * A fresh newest page (a poll, a send, the live stream) into the messages on
 * screen (G1). The page is the truth for its own time span, by message id
 * (edits, unsends and reactions land); anything older than the page stays,
 * which is what Load older messages brought in. Nothing new: the very same
 * array comes back, so a quiet poll redraws nothing.
 */
export function mergeMessages(shown: DmMessageView[], fresh: DmMessageView[]): DmMessageView[] {
  const ids = new Set(fresh.map((m) => m.id));
  const from = fresh.length ? sentMs(fresh[0]!) : Infinity;
  const merged = [...shown.filter((m) => !ids.has(m.id) && sentMs(m) < from), ...fresh];
  return sameList(merged, shown) ? shown : merged;
}

/** An older page above the messages on screen, without doubles. */
export function prependOlder(shown: DmMessageView[], older: DmMessageView[]): DmMessageView[] {
  const ids = new Set(shown.map((m) => m.id));
  return [...older.filter((m) => !ids.has(m.id)), ...shown];
}

/** The details pane's count: "1,204", or "500+" when the thread was too long to count to its start. */
export const messageCount = (a: { messages: number; messagesExact?: boolean }): string =>
  `${a.messages.toLocaleString("en-US")}${a.messagesExact === false ? "+" : ""}`;

/** Within this many pixels of the bottom the reader is following the conversation. */
export const PINNED_PX = 80;
export const isPinned = (el: { scrollHeight: number; scrollTop: number; clientHeight: number }): boolean =>
  el.scrollHeight - el.scrollTop - el.clientHeight < PINNED_PX;
/** Where scrollTop goes after older messages were added above, so the reader's line stays put. */
export const keptScrollTop = (before: { scrollHeight: number; scrollTop: number }, afterHeight: number): number =>
  afterHeight - before.scrollHeight + before.scrollTop;

/** What a part is called when there is nothing to draw (row previews, the actions sheet). */
export const PART_LABEL: Record<string, string> = {
  image: "Photo",
  gif: "GIF",
  sticker: "Sticker",
  video: "Video",
  audio: "Voice message",
  file: "File",
  post: "Shared post",
  reel: "Shared reel",
  share: "Shared link",
  story: "Shared story",
  story_reply: "Replied to your story",
  story_mention: "Mentioned you in their story",
  like: "Heart",
  card: "Card",
  unsupported: "A message Instagram does not show here",
};

/** The one-line summary of a message (Replying to bar, actions sheet). */
export function messageSummary(m: Pick<DmMessageView, "text" | "attachments" | "unsent"> & { transcript?: string | null }): string {
  if (m.unsent) return "Unsent message";
  if (m.text?.trim()) return m.text.trim();
  if (m.transcript?.trim()) return m.transcript.trim();
  const first = m.attachments[0];
  return first ? (PART_LABEL[first.type] ?? "Attachment") : "Message";
}

export const STAGE_OPTIONS = (Object.keys(DM_STAGE_LABEL) as DmStage[]).map((id) => ({ id, label: DM_STAGE_LABEL[id] }));

/** Contacts sort orders (phone filter sheet). */
export const CONTACT_SORTS = [
  { id: "last", label: "Last message" },
  { id: "first", label: "First seen" },
  { id: "name", label: "Name" },
] as const;
export type ContactSort = (typeof CONTACT_SORTS)[number]["id"];

export interface ContactFilters {
  search: string;
  tag: string | null;
  unread: boolean;
  stages: DmStage[];
  platform: DmPlatform | null;
  accountId: string | null;
  sort: ContactSort;
}
export const NO_CONTACT_FILTERS: ContactFilters = { search: "", tag: null, unread: false, stages: [], platform: null, accountId: null, sort: "last" };

export function contactQuery(f: ContactFilters, cursor?: string | null): string {
  const q = new URLSearchParams();
  if (f.search.trim()) q.set("search", f.search.trim());
  if (f.tag) q.set("tag", f.tag);
  if (f.unread) q.set("unread", "1");
  if (f.stages.length) q.set("stage", f.stages.join(","));
  if (f.platform) q.set("platform", f.platform);
  if (f.accountId) q.set("accountId", f.accountId);
  if (f.sort !== "last") q.set("sort", f.sort);
  if (cursor) q.set("cursor", cursor);
  const s = q.toString();
  return s ? `?${s}` : "";
}

/** One CSV field, quoted when it has to be, and never read as a formula by a spreadsheet. */
export function csvField(v: string | number | null | undefined): string {
  let s = v === null || v === undefined ? "" : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/*
 * Live updates (H1). The server's stream (GET /clients/:id/dm/stream) says
 * "this conversation changed", ids only; the Inbox rereads through the normal
 * routes. These are the rules, kept here so inbox.check.ts runs them.
 */

/** What one stream event is about: a conversation of the brand, or "*" for all of them. */
export interface DmLiveEvent {
  clientId: string;
  threadId: string;
  messageId: string | null;
  kind: "in" | "out" | "reaction" | "edit" | "unsend" | "read" | "thread";
  at: string;
}

export type LiveState = "connecting" | "live" | "reconnecting" | "off";

/** What an event makes the Inbox reread: the list always, the open thread when it is about that thread. */
export function liveRefresh(e: Pick<DmLiveEvent, "threadId" | "kind">, openId: string | null): { list: boolean; thread: boolean } {
  return { list: true, thread: !!openId && e.threadId === openId && e.kind !== "read" };
}

/**
 * How often the list and the open conversation poll. Live and nothing on
 * Zernio: once a minute as a safety net. Zernio has no push to us, so with a
 * Zernio account the poll is what pulls its new messages; and with the stream
 * down every 10 seconds is the fallback.
 */
export function pollEvery(live: LiveState, zernioAccounts: boolean): number {
  return live === "live" && !zernioAccounts ? 60_000 : 10_000;
}

/** The wait before stream reconnect attempt n: 1 s doubling to 30 s, spread so screens do not all come back at once. */
export function reconnectDelay(attempt: number, rand = Math.random()): number {
  return Math.round(Math.min(30_000, 1000 * 2 ** attempt) * (0.75 + rand * 0.5));
}
