import {
  DM_AI_DELAYS,
  DM_AI_FOLLOW_LAST_MS,
  DM_AI_FOLLOW_MS,
  DM_AI_HISTORY,
  DM_AI_REPLY_WAIT_MS,
  DM_AI_TOPIC_INFO,
  DM_METRIC_KEYS,
  DM_METRIC_LABEL,
  type DmAiAccountView,
  type DmAiBrandView,
  type DmAiLabel,
  type DmAiLink,
  type DmAiOverview,
  type DmAiQueueRow,
  type DmAiSettings,
  type DmMetricKey,
  type DmMetricsView,
} from "@toreroflow/core";
import type { DeployReason, KnowledgeCounts, ResponderTests } from "./aiResponder";

/**
 * Workflows > AI replies, Metrics and Auto-post (F5): the copy and the small
 * sums the three screens draw, kept here so aiMetrics.check.ts can hold them
 * to the mockups (round 2 03, 05 and 06) without a browser.
 */

// ---------------------------------------------------------------------------
// AI replies
// ---------------------------------------------------------------------------

/** "Waits 20 to 90 seconds and shows typing" (mockup 03, How it answers). */
export function delaySummary(s: Pick<DmAiSettings, "replyDelayMinSec" | "replyDelayMaxSec" | "typing">, phone = false): string {
  const { replyDelayMinSec: a, replyDelayMaxSec: b } = s;
  const wait =
    b === 0
      ? "Replies at once"
      : b >= 120 && a % 60 === 0 && b % 60 === 0
        ? `Waits ${a / 60} to ${b / 60} minutes`
        : a === b
          ? `Waits ${b} seconds`
          : `Waits ${a} to ${b} seconds`;
  return phone || !s.typing ? wait : `${wait} and shows typing`;
}

export const delayPreset = (s: Pick<DmAiSettings, "replyDelayMinSec" | "replyDelayMaxSec">): string | null =>
  DM_AI_DELAYS.find((d) => d.min === s.replyDelayMinSec && d.max === s.replyDelayMaxSec)?.id ?? null;

export const delayChip = (s: Pick<DmAiSettings, "replyDelayMinSec" | "replyDelayMaxSec">): string =>
  s.replyDelayMaxSec === 0 ? "At once" : s.replyDelayMaxSec < 120 ? `${s.replyDelayMinSec} to ${s.replyDelayMaxSec} s` : `${Math.round(s.replyDelayMinSec / 60)} to ${Math.round(s.replyDelayMaxSec / 60)} min`;

/** "After 12 hours with no reply from you", or "Not on its own". */
export const resumeLabel = (h: number): string => (h === 0 ? "Not on its own: you turn it back on" : `After ${h} ${h === 1 ? "hour" : "hours"} with no reply from you`);

export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** "Instructions, 3 links, 3 lessons from handoffs". */
export function knowsSummary(s: Pick<DmAiSettings, "instructions" | "links" | "lessons">, phone = false): string {
  const parts = [
    ...(s.instructions.trim() ? ["Instructions"] : []),
    ...(s.links.length ? [plural(s.links.length, "link")] : []),
    ...(s.lessons.length ? [phone ? plural(s.lessons.length, "lesson") : `${plural(s.lessons.length, "lesson")} from handoffs`] : []),
  ];
  return parts.length ? parts.join(", ") : "Nothing yet: add what it should know";
}

/** "3 people and 6 more tagged friend". */
export function neverSummary(never: DmAiOverview["never"], phone = false): string {
  const people = never.off;
  const friends = never.friends;
  if (!people && !friends) return "Nobody yet. Anyone tagged friend is skipped";
  if (!people) return `${plural(friends, "person", "people")} tagged friend`;
  if (!friends) return plural(people, "person", "people");
  return `${plural(people, "person", "people")} and ${friends} ${phone ? "" : "more "}tagged friend`.replace("  ", " ");
}

/** "Prices and discounts, refunds, complaints and asking for a person". */
export function handoffSummary(s: Pick<DmAiSettings, "handoffTopics" | "handoffWords">): string {
  const names = s.handoffTopics.map((t) => DM_AI_TOPIC_INFO[t].label.toLowerCase());
  if (s.handoffWords.length) names.push(plural(s.handoffWords.length, "word") + " of your own");
  if (!names.length) return "Only when it is not sure";
  const list = names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}` : names[0]!;
  return list.charAt(0).toUpperCase() + list.slice(1);
}

/** "7 sources, key saved, email tyrone@torerone.com" (the Live sources row). */
export function sourcesSummary(b: Pick<DmAiBrandView, "sources" | "hasSourceKey" | "contactEmail">): string {
  if (!b.sources.length) return b.contactEmail ? `No sources, email ${b.contactEmail}` : "None: answers from the notes only";
  return [plural(b.sources.length, "source"), ...(b.hasSourceKey ? ["key saved"] : []), ...(b.contactEmail ? [`email ${b.contactEmail}`] : [])].join(", ");
}

export interface AiBand {
  state: "on" | "drafts" | "off" | "stopped";
  title: string;
  pill: { cls: string; label: string };
  line: string;
}

/** The status band: on (some account sends on its own), drafts only, off, or stopped by the kill switch. */
export function aiBand(accounts: DmAiAccountView[], killedAt: string | null, brand: string): AiBand {
  const on = accounts.filter((a) => a.settings.enabled);
  const auto = on.filter((a) => a.settings.mode === "autopilot");
  const of = `${on.length} of ${accounts.length} ${accounts.length === 1 ? "account" : "accounts"}`;
  const honest = `If someone asks, it says it is an assistant for ${brand}. It never pretends to be a person.`;
  if (!on.length) return { state: "off", title: "AI replies are off", pill: { cls: "", label: "Off" }, line: `Off for every account until you turn it on. ${honest}` };
  if (killedAt) return { state: "stopped", title: "AI sending is stopped", pill: { cls: "bad", label: "Stopped" }, line: `Nothing goes out on its own until you start it again. Drafts still come for ${of}.` };
  if (!auto.length) return { state: "drafts", title: "AI replies write drafts", pill: { cls: "info", label: "Drafts only" }, line: `On for ${of}. A person sends each reply. ${honest}` };
  return { state: "on", title: "AI replies are on", pill: { cls: "ok", label: "Answering" }, line: `On for ${of}. ${honest}` };
}

/** "No answer for 41 min" (desktop) or "41 min" (phone). */
export function waitText(since: string | null, now = Date.now(), phone = false): string {
  if (!since) return phone ? "" : "Waiting";
  const m = Math.max(1, Math.floor((now - Date.parse(since)) / 60_000));
  const t = m < 60 ? `${m} min` : m < 48 * 60 ? `${Math.floor(m / 60)} h` : `${Math.floor(m / 1440)} days`;
  return phone ? t : `No answer for ${t}`;
}

/** The second line of a Needs you row: what they said, and why the AI is not on it. */
export function queueNote(r: DmAiQueueRow, accounts: DmAiAccountView[]): string {
  const said = r.preview ? `"${r.preview}"` : "";
  if (r.why === "handoff") return said || r.reason;
  const acct = accounts.find((a) => a.accountId === r.accountId);
  const why =
    r.platform === "facebook" && !acct?.settings.enabled
      ? "AI is off on Messenger"
      : r.aiOff
        ? "AI is off in this chat"
        : r.paused
          ? "Auto replies paused"
          : !acct?.settings.enabled
            ? "AI is off on this account"
            : "Not sure of the answer";
  return said ? `${said} ${why}` : why;
}

// ---------------------------------------------------------------------------
// AI Responder: the Home band, the setup checklist and a refused deploy, in
// plain words (mockups Home, PhoneHome, Main and PhoneSetup)
// ---------------------------------------------------------------------------

/** "47.5 seconds": the wait before every reply. */
export const REPLY_WAIT_TEXT = `${DM_AI_REPLY_WAIT_MS / 1000} seconds`;
/** "5 min, 10 min, 23 hours": the follow-ups after it asked something. */
export const FOLLOW_TEXT = `${DM_AI_FOLLOW_MS.map((ms) => `${ms / 60_000} min`).join(", ")}, ${DM_AI_FOLLOW_LAST_MS / 3_600_000} hours`;
/** "5m, 10m, 23h" for a tile. */
export const FOLLOW_SHORT = `${DM_AI_FOLLOW_MS.map((ms) => `${ms / 60_000}m`).join(", ")}, ${DM_AI_FOLLOW_LAST_MS / 3_600_000}h`;
/** The pill colour of each AI label, on the existing au-pill tones (the rest stay grey). */
export const LABEL_TONE: Record<DmAiLabel, "" | "ok" | "info" | "warn" | "bad"> = { booking: "ok", investor: "info", ebook: "warn", business: "", pitch: "", personal: "", spam: "bad", quiet: "warn" };

/** Why the server would not turn an account on, said so a person can fix it. */
export const DEPLOY_REFUSAL: Record<DeployReason, string> = {
  needs_key: "Save the Claude key first. It is in Keys and live sources.",
  needs_source_key: "Save the website key first, and check that every live source can be read.",
  needs_alert: "Add the text alert address to the live sources first, so a handoff can send a text.",
  autopilot_needs_native: "Connect this account through Instagram first. Until then it cannot send on its own.",
  no_knowledge: "The knowledge base has nothing ready yet. Add a source and let it finish reading.",
  tests_not_passed: "The test messages have to pass first. Run them in setup.",
  bot_still_on: "Switch the old keyword bot off first, then tick the box in setup.",
};
/** Reasons the setup wizard fixes, so the Home offers to open it. */
export const NEEDS_SETUP: readonly string[] = ["no_knowledge", "tests_not_passed", "bot_still_on"];
/** A refused deploy in plain words: the server's own sentence when it sent one (it names the source or the account), else ours for the code. */
export const deployRefusal = (reason: string | null, said?: string | null): string =>
  said?.trim() || (reason && (DEPLOY_REFUSAL as Record<string, string>)[reason]) || "The server did not turn it on. Try again in a minute.";

type BandAccount = { platform: string; handle: string; settings: { enabled: boolean } };
const acctName = (a: BandAccount) => (a.platform === "facebook" ? "Messenger" : `@${a.handle}`);

export interface ResponderBand {
  state: "on" | "off" | "stopped";
  pill: { cls: "ok" | "bad"; label: string };
  line: string;
  /** The phone's shorter line. */
  short: string;
}

/** The Home band: On in green or Off in red, with the words written out. Off until someone deploys. */
export function responderBand(accounts: BandAccount[], killedAt: string | null): ResponderBand {
  const on = accounts.filter((a) => a.settings.enabled);
  const n = accounts.length;
  if (!on.length) {
    const where = n === 2 ? "both accounts" : n === 1 ? acctName(accounts[0]!) : "every account";
    return { state: "off", pill: { cls: "bad", label: "Off" }, line: `Off on ${where}. No replies or follow-ups go out.`, short: n === 2 ? "Off on both. Chats wait for a person" : "Off. Chats wait for a person" };
  }
  if (killedAt) return { state: "stopped", pill: { cls: "bad", label: "Stopped" }, line: "All AI sending is stopped. Nothing goes out until you start it again.", short: "Stopped. Nothing goes out" };
  const where =
    on.length === n ? (n === 1 ? `on ${acctName(on[0]!)}` : n === 2 ? "on both accounts" : `on all ${n} accounts`) : on.length === 1 ? `on ${acctName(on[0]!)} only` : `on ${on.length} of ${n} accounts`;
  return { state: "on", pill: { cls: "ok", label: "On" }, line: `Answering DMs and story replies ${where}.`, short: on.length === n ? "Answers DMs and story replies" : `Answering on ${on.length} of ${n} accounts` };
}

export interface SetupCheck {
  id: "key" | "source" | "alert" | "accounts" | "knowledge" | "tests";
  label: string;
  note: string;
  ok: boolean;
}
const DAY_MS = 24 * 3_600_000;

/** The "Before it goes live" rows. Each one mirrors a check the deploy route makes, so a green list deploys. */
export function setupChecks(i: {
  brand: Pick<DmAiBrandView, "hasAnthropicKey" | "anthropicKeyLast4" | "hasSourceKey" | "sources"> | null;
  /** The Instagram accounts and whether each is connected through Instagram. */
  accounts: Array<{ accountId: string; handle: string; native: boolean }>;
  picked: string[];
  knowledge: KnowledgeCounts | null;
  tests: ResponderTests | null;
  /** The live sources the server could not read just now, by name (POST brand/check). Missing or null: not checked yet. */
  down?: string[] | null;
  now?: number;
}): SetupCheck[] {
  const b = i.brand;
  // "alert" is the text endpoint, not a source the AI reads.
  const live = (b?.sources ?? []).filter((s) => (s.kind as string) !== "alert").length;
  const alert = (b?.sources ?? []).some((s) => (s.kind as string) === "alert");
  const picked = i.accounts.filter((a) => i.picked.includes(a.accountId));
  const notNative = picked.find((a) => !a.native);
  const t = i.tests;
  const fresh = !!t && (i.now ?? Date.now()) - Date.parse(t.at) < DAY_MS;
  const ready = i.knowledge?.ready ?? 0;
  const down = i.down ?? [];
  return [
    { id: "key", label: "Claude key", ok: !!b?.hasAnthropicKey, note: b?.hasAnthropicKey ? `Saved, ends in ${b.anthropicKeyLast4 ?? "...."}` : "Not saved yet" },
    {
      id: "source",
      label: "Website key",
      // Deploy reads every live source again and refuses when one does not answer, so a saved key alone is not green.
      ok: !!b?.hasSourceKey && live > 0 && !down.length,
      note: !b?.hasSourceKey ? "Not saved yet" : !live ? "Saved, but there is no live source yet" : down.length ? `Could not read ${down.join(", ")}. Check the key and the links` : `Saved. ${plural(live, "live source")}`,
    },
    { id: "alert", label: "Text alerts", ok: alert, note: alert ? "Set. A handoff sends a text" : "No alert address in the live sources yet" },
    {
      id: "accounts",
      label: "Accounts connected through Instagram",
      ok: picked.length > 0 && !notNative,
      note: notNative ? `@${notNative.handle} is not connected through Instagram yet` : `${picked.length} of ${i.accounts.length} switched on`,
    },
    { id: "knowledge", label: "Knowledge base", ok: ready > 0, note: ready ? `${plural(ready, "source")} ready` : "Nothing ready yet" },
    {
      id: "tests",
      label: "Test messages",
      ok: !!t && fresh && t.total > 0 && t.passed === t.total,
      note: !t ? "Not run yet" : !fresh ? "Last run is over a day old. Run them again" : `${t.passed} of ${t.total} passed`,
    },
  ];
}

/** The second line of a step 2 switch. An account not connected through Instagram cannot be picked: the deploy route refuses the whole deploy for it. */
export const pickNote = (a: { native: boolean; enabled: boolean }, on: boolean): string =>
  !a.native && !on ? "Connect Instagram first" : on ? (a.enabled ? "Live now" : "Starts when you deploy") : "Stays quiet on this account";

/** A failed test that wanted a link the reply did not hold. The cleaner removes every link that is not saved for the account or in a live source, so the fix is saving it. */
export const missedLink = (why: string | null): boolean => !!why && /do not hold \/.*\\\.[a-z]+\\\//i.test(why);

/**
 * The Edit sheet's link rows as the settings route takes them: untouched rows
 * are dropped and a bare host gets https. null when a row has no name or is
 * not a link, so nothing half-typed is saved.
 */
export function linkRows(rows: DmAiLink[]): DmAiLink[] | null {
  const out: DmAiLink[] = [];
  for (const r of rows) {
    const label = r.label.trim();
    const typed = r.url.trim();
    if (!label && (!typed || typed === "https://")) continue;
    const url = knowledgeLink(typed);
    if (!label || !url) return null;
    out.push({ label, url });
  }
  return out;
}

/** The line beside the Deploy button: what is still missing, in the order a person fixes it. */
export function deployHint(checks: SetupCheck[], picked: number, botOff: boolean, live: boolean): string {
  if (live) return "AI Responder is on";
  if (!picked) return botOff ? "Turn on at least one account" : "Turn on an account and tick the box";
  const miss = checks.find((c) => !c.ok);
  if (miss) return `Still needed: ${miss.label}`;
  return botOff ? "Ready. Also answers DMs from the last 24 hours" : "Tick the box once the old bot is off";
}

// ---------------------------------------------------------------------------
// The knowledge base (mockups Knowledge and PhoneKnowledge)
// ---------------------------------------------------------------------------

/** A source's status pill: Ready, Reading, Needs a look. Anything not finished yet reads as Reading. */
export function sourcePill(status: string): { cls: "ok" | "info" | "warn" | "bad"; label: string } {
  if (status === "ready") return { cls: "ok", label: "Ready" };
  if (status === "review") return { cls: "warn", label: "Needs a look" };
  if (status === "failed") return { cls: "bad", label: "Could not read" };
  return { cls: "info", label: "Reading" };
}

const KIND_TAG: Record<string, string> = { site: "Site", page: "Page", study: "Study", transcript: "Video", correction: "Fix", pdf: "PDF", image: "IMG", text: "TXT" };
/** The small tag before a source: what it is, or a file's own extension ("PDF", "CSV", "PNG"). */
export function kindTag(kind: string, name: string): string {
  const ext = /\.([a-z0-9]{1,4})$/i.exec(name.trim())?.[1];
  const file = kind === "pdf" || kind === "text" || kind === "image" || kind === "other";
  return (file && ext ? ext.toUpperCase() : KIND_TAG[kind]) ?? "File";
}

/** The sources in the given group order, empty groups left out. A group the order does not know shows under Files. */
export function groupSources<T extends { group: string }>(sources: T[], order: readonly string[]): Array<{ group: string; rows: T[] }> {
  const groupOf = (s: T) => (order.includes(s.group) ? s.group : "Files");
  return order.map((group) => ({ group, rows: sources.filter((s) => groupOf(s) === group) })).filter((g) => g.rows.length);
}

/** The link the "Add link" row sends, or null when the text is not one: https only (http is upgraded), a real host, no login in it. */
export function knowledgeLink(text: string): string | null {
  const t = text.trim().replace(/^http:\/\//i, "https://");
  if (!t || /\s/.test(t)) return null;
  try {
    const u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(t) ? t : `https://${t}`);
    return u.protocol === "https:" && u.hostname.includes(".") && !u.username && !u.password ? u.href : null;
  } catch {
    return null;
  }
}

/** The Ask panel's chat so far as the test route's `lines`: oldest first, the newest DM_AI_HISTORY kept, each cut to the route's 1000 characters. */
export function askLines(turns: Array<{ q: string; bubbles: string[] }>): Array<{ direction: "in" | "out"; text: string }> {
  return turns
    .flatMap((t) => [{ direction: "in" as const, text: t.q }, ...t.bubbles.map((text) => ({ direction: "out" as const, text }))])
    .map((l) => ({ ...l, text: l.text.trim().slice(0, 1000) }))
    .filter((l) => l.text)
    .slice(-DM_AI_HISTORY);
}

// ---------------------------------------------------------------------------
// Metrics
// ---------------------------------------------------------------------------

export const fmtNum = (n: number | null): string => (n === null ? "n/a" : n.toLocaleString("en-US"));
export const fmtPct = (f: number | null): string => (f === null ? "n/a" : `${(f * 100).toFixed(1).replace(/\.0$/, "")}%`);
export const kpiText = (k: DmMetricKey, v: number | null): string => (k === "replyRate" || k === "ctr" ? fmtPct(v) : fmtNum(v));

/** "23 min", "1.5 h", "under a minute". */
export function durText(sec: number | null): string {
  if (sec === null) return "n/a";
  if (sec < 60) return "under a minute";
  if (sec < 3600) return `${Math.round(sec / 60)} min`;
  const h = sec / 3600;
  return `${h < 10 ? h.toFixed(1).replace(/\.0$/, "") : Math.round(h)} h`;
}

export interface ChartGeo {
  w: number;
  h: number;
  max: number;
  grid: Array<{ y: number; label: string }>;
  a: string;
  area: string;
  b: string | null;
  shadeX: number;
  x: (i: number) => number;
  y: (v: number) => number;
}

/** "Nice" ceiling for the axis: 1, 2, 2.5 or 5 times a power of ten. */
export function niceMax(v: number): number {
  if (v <= 0) return 4;
  const p = 10 ** Math.floor(Math.log10(v));
  for (const m of [1, 2, 2.5, 5, 10]) if (m * p >= v) return m * p;
  return 10 * p;
}

/** The chart's lines (mockup 05: a filled line for the chosen number, a dashed one for sent). */
export function chartGeo(a: Array<number | null>, b: number[] | undefined, w: number, h: number, shadeFrom: number, rate: boolean, compact = false): ChartGeo {
  const top = compact ? 8 : 10;
  const bot = compact ? 20 : 26;
  const left = compact ? 2 : 34;
  const vals = [...a.filter((v): v is number => v !== null), ...(b ?? [])];
  const max = rate ? 1 : niceMax(Math.max(0, ...vals));
  const n = Math.max(1, a.length - 1);
  const x = (i: number) => left + (i * (w - left - (compact ? 2 : 8))) / n;
  const y = (v: number) => top + (1 - v / max) * (h - top - bot);
  const line = (arr: Array<number | null>) => {
    let d = "";
    let pen = false;
    arr.forEach((v, i) => {
      if (v === null) return void (pen = false);
      d += `${pen ? "L" : "M"}${x(i).toFixed(1)} ${y(v).toFixed(1)} `;
      pen = true;
    });
    return d.trim();
  };
  const aLine = line(a);
  const firstI = a.findIndex((v) => v !== null);
  const lastI = a.length - 1 - [...a].reverse().findIndex((v) => v !== null);
  const area = aLine && firstI >= 0 ? `${aLine} L${x(lastI).toFixed(1)} ${y(0).toFixed(1)} L${x(firstI).toFixed(1)} ${y(0).toFixed(1)} Z` : "";
  const steps = [0, 0.25, 0.5, 0.75, 1];
  return {
    w,
    h,
    max,
    grid: steps.map((s) => ({ y: y(max * s), label: rate ? `${Math.round(s * 100)}%` : fmtNum(Math.round(max * s)) })),
    a: aLine,
    area,
    b: b ? line(b) : null,
    shadeX: x(shadeFrom),
    x,
    y,
  };
}

/** Export CSV (phone actions sheet): the six numbers, then the day by day series. */
export function metricsCsv(m: DmMetricsView, brand: string): string {
  const q = (s: string) => (/[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
  const rows: string[][] = [[`Metrics for ${brand}`, `${m.from.slice(0, 10)} to ${m.to.slice(0, 10)}`], [], ["Number", "This period", "Period before"]];
  for (const k of DM_METRIC_KEYS) rows.push([DM_METRIC_LABEL[k].long, kpiText(k, m.kpis[k].value), kpiText(k, m.kpis[k].prev)]);
  rows.push([], ["Day", "Received", "Sent", "People", "New contacts", "Reach"]);
  const from = Date.parse(m.chart.from);
  for (let i = 0; i < m.chart.days; i++) {
    rows.push([
      new Date(from + i * 86400000).toISOString().slice(0, 10),
      String(m.chart.series.received.a[i] ?? 0),
      String(m.chart.series.received.b?.[i] ?? 0),
      String(m.chart.series.people.a[i] ?? 0),
      String(m.chart.series.contacts.a[i] ?? 0),
      String(m.chart.series.reach.a[i] ?? 0),
    ]);
  }
  return rows.map((r) => r.map(q).join(",")).join("\n") + "\n";
}

export const RANGE_LABEL: Record<string, { long: string; short: string; sub: string }> = {
  "7": { long: "7 days", short: "7 days", sub: "Last 7 days, compared with the 7 days before." },
  "30": { long: "30 days", short: "30", sub: "Last 30 days, compared with the 30 days before." },
  "90": { long: "90 days", short: "90", sub: "Last 90 days, compared with the 90 days before." },
  all: { long: "All time", short: "All", sub: "The last year." },
};

// ---------------------------------------------------------------------------
// Auto-post
// ---------------------------------------------------------------------------

/** A Drive video's pill, in the mockup's tones (06): scheduled info, caption drive, held paused, failed bad. */
export const VIDEO_PILL: Record<string, { cls: string; label: string; short?: string }> = {
  claimed: { cls: "drive", label: "Downloading" },
  downloaded: { cls: "drive", label: "Writing caption", short: "Caption" },
  dryrun: { cls: "", label: "Test only" },
  scheduled: { cls: "info", label: "Scheduled" },
  held: { cls: "paused", label: "Held" },
  skipped: { cls: "", label: "Skipped" },
  failed: { cls: "bad", label: "Failed" },
};
/** "Needs a look": the ones a person has to do something about. */
export const needsLook = (status: string): boolean => status === "held" || status === "failed";

/** The band's title, pill and line from the Drive run state (core driveRunState). */
export function driveBand(run: { tone: "ok" | "bad" | "off"; text: string } | null): { title: string; pill: { cls: string; label: string } | null; line: string } {
  if (!run) return { title: "Drive auto-post", pill: null, line: "Loading..." };
  const [label, ...rest] = run.text.split(". ");
  const line = rest.join(". ");
  if (run.tone === "off") return { title: "Drive auto-post is off", pill: { cls: "", label: "Off" }, line: "Paste a Drive folder link in Settings, tick an account, then Save." };
  if (run.tone === "bad") return { title: "Drive auto-post needs a look", pill: { cls: "bad", label: "Not working" }, line };
  if (label === "Starting") return { title: "Drive auto-post is starting", pill: { cls: "warn", label: "Starting" }, line };
  return { title: "Drive auto-post is running", pill: { cls: "ok", label: "Running" }, line };
}

/** A 404 because this server has no such route yet (the framework's own answer), not because a row is gone. */
export const noRoute = (e: unknown): boolean => {
  const x = e as { status?: unknown; body?: { message?: unknown } | null } | null;
  return typeof x === "object" && x !== null && x.status === 404 && /^Route /.test(String(x.body?.message ?? ""));
};
