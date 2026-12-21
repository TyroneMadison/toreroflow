/*
 * Runnable check: `pnpm --filter @toreroflow/desktop test`.
 * Workflows > AI replies, Metrics and Auto-post (F5): the copy the screens
 * show against the round 2 mockups (03, 05, 06), the status band never saying
 * "on" for an account nobody turned on, the chart geometry, the CSV, the
 * wiring (no "coming soon" left, the old Drive card gone), and the phone rules
 * (360px, 16px inputs, coral only for the one primary button).
 */
declare const process: { cwd(): string };
// @ts-expect-error node's fs is not in this package's browser tsconfig on purpose (see motion.check.ts).
import { existsSync, readFileSync } from "node:fs";
import { dmAiSettingsOf, dmAiSettingsPatchSchema, readDmAiDecision, type DmAiAccountView, type DmAiLink, type DmAiOverview, type DmAiQueueRow, type DmMetricsView } from "@toreroflow/core";
import {
  aiBand,
  askLines,
  chartGeo,
  delayChip,
  delayPreset,
  delaySummary,
  deployHint,
  deployRefusal,
  driveBand,
  durText,
  FOLLOW_TEXT,
  fmtPct,
  groupSources,
  handoffSummary,
  kindTag,
  knowledgeLink,
  kpiText,
  knowsSummary,
  linkRows,
  metricsCsv,
  missedLink,
  needsLook,
  neverSummary,
  niceMax,
  pickNote,
  queueNote,
  REPLY_WAIT_TEXT,
  responderBand,
  resumeLabel,
  setupChecks,
  sourcePill,
  sourcesSummary,
  VIDEO_PILL,
  waitText,
} from "./aiMetrics";

const eq = (a: unknown, b: unknown, what: string) => {
  if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${what}: got ${JSON.stringify(a)}, want ${JSON.stringify(b)}`);
};

// ---- AI replies copy (mockup 03) ----
const s = dmAiSettingsOf(null);
eq(delaySummary(s), "Waits 20 to 90 seconds and shows typing", "the default timing row");
eq(delaySummary(s, true), "Waits 20 to 90 seconds", "phone row");
eq(delaySummary({ ...s, replyDelayMinSec: 120, replyDelayMaxSec: 300 }), "Waits 2 to 5 minutes and shows typing", "the long wait");
eq(delaySummary({ ...s, replyDelayMinSec: 0, replyDelayMaxSec: 0, typing: false }), "Replies at once", "at once");
eq(delayPreset(s), "short", "20 to 90 s is the middle choice");
eq(delayChip({ replyDelayMinSec: 120, replyDelayMaxSec: 300 }), "2 to 5 min", "chip");
eq(resumeLabel(12), "After 12 hours with no reply from you", "resume");
eq(resumeLabel(0), "Not on its own: you turn it back on", "never resumes on its own");
const knows = { ...s, instructions: "Open 7 to 8", links: [1, 2, 3].map((i) => ({ label: `L${i}`, url: `https://x.test/${i}` })), lessons: [1, 2, 3].map((i) => ({ id: `l${i}`, text: "t", from: "team", at: "" })) };
eq(knowsSummary(knows), "Instructions, 3 links, 3 lessons from handoffs", "What the AI knows");
eq(knowsSummary(knows, true), "Instructions, 3 links, 3 lessons", "phone");
eq(knowsSummary(s), "Nothing yet: add what it should know", "empty");
const never = (off: number, friends: number): DmAiOverview["never"] => ({ off, friends, list: [] });
eq(neverSummary(never(3, 6)), "3 people and 6 more tagged friend", "Never auto-reply to");
eq(neverSummary(never(0, 0)), "Nobody yet. Anyone tagged friend is skipped", "nobody");
eq(handoffSummary(s), "Prices and discounts, refunds and money back, complaints, asking for a person and custom quotes and negotiation", "handoff rules");
const src = (n: number) => Array.from({ length: n }, () => ({ kind: "page" as const, url: "https://x.test/a" }));
eq(sourcesSummary({ sources: src(7), hasSourceKey: true, contactEmail: "team@sample.test" }), "7 sources, key saved, email team@sample.test", "Live sources row");
eq(sourcesSummary({ sources: src(1), hasSourceKey: false, contactEmail: null }), "1 source", "one source, nothing else");
eq(sourcesSummary({ sources: [], hasSourceKey: true, contactEmail: "team@sample.test" }), "No sources, email team@sample.test", "no sources: the saved email still shows");
eq(sourcesSummary({ sources: [], hasSourceKey: false, contactEmail: null }), "None: answers from the notes only", "no sources: notes only");

const acct = (patch: Partial<DmAiAccountView>, set: Record<string, unknown> = {}): DmAiAccountView => ({
  accountId: "a",
  platform: "instagram",
  handle: "sample.handle",
  transport: "native",
  canAutopilot: true,
  settings: dmAiSettingsOf(set),
  updatedAt: null,
  sentToday: 0,
  ...patch,
});
// The band never says on for accounts nobody turned on.
eq(aiBand([acct({}), acct({ accountId: "b" })], null, "Sample Client").state, "off", "nothing on: off");
eq(aiBand([acct({}, { enabled: true })], null, "Sample Client").pill.label, "Drafts only", "on, drafts only");
const on = aiBand([acct({}, { enabled: true, mode: "autopilot" }), acct({ accountId: "b" }), acct({ accountId: "c", platform: "facebook" })], null, "Sample Client");
eq([on.title, on.pill.label], ["AI replies are on", "Answering"], "mockup band");
if (!on.line.startsWith("On for 1 of 3 accounts.") || !on.line.includes("It never pretends to be a person")) throw new Error(`band line: ${on.line}`);
eq(aiBand([acct({}, { enabled: true, mode: "autopilot" })], "2026-11-27T10:00:00Z", "X").state, "stopped", "kill switch");

const now = Date.parse("2026-11-27T15:00:00Z");
eq(waitText("2026-11-27T14:19:00Z", now), "No answer for 41 min", "desktop wait");
eq(waitText("2026-11-27T14:19:00Z", now, true), "41 min", "phone wait");
const row = (p: Partial<DmAiQueueRow>): DmAiQueueRow => ({
  threadId: "t",
  accountId: "fb",
  platform: "facebook",
  contact: { id: "c", displayName: "Priya S.", handle: null, avatarUrl: null, stage: "new", tags: [], notes: null, optIn: false, lastSeenAt: null },
  why: "waiting",
  reason: "No answer yet",
  since: null,
  preview: "Hi! Are you open on Sundays?",
  paused: false,
  aiOff: false,
  ...p,
});
eq(queueNote(row({}), [acct({ accountId: "fb", platform: "facebook" })]), '"Hi! Are you open on Sundays?" AI is off on Messenger', "mockup Needs you line");
eq(queueNote(row({ why: "handoff", preview: null, reason: "Asked about price" }), []), "Asked about price", "handoff line");

// ---- AI Responder: the Home band, the setup checklist, a refused deploy (mockups Home, Main, PhoneSetup) ----
eq([REPLY_WAIT_TEXT, FOLLOW_TEXT], ["47.5 seconds", "5 min, 10 min, 23 hours"], "the wait and the follow-ups the screens name");
// Off by default, in red, for accounts nobody deployed. On is green with the word written out.
const two = [acct({ handle: "one" }), acct({ accountId: "b", handle: "two" })];
eq(responderBand(two, null), { state: "off", pill: { cls: "bad", label: "Off" }, line: "Off on both accounts. No replies or follow-ups go out.", short: "Off on both. Chats wait for a person" }, "nothing deployed: Off");
const oneOn = responderBand([acct({ handle: "one" }, { enabled: true, mode: "autopilot" }), two[1]!], null);
eq([oneOn.state, oneOn.pill, oneOn.line, oneOn.short], ["on", { cls: "ok", label: "On" }, "Answering DMs and story replies on @one only.", "Answering on 1 of 2 accounts"], "one of two on");
eq(responderBand(two.map((a) => ({ ...a, settings: { ...a.settings, enabled: true } })), null).line, "Answering DMs and story replies on both accounts.", "both on");
eq(responderBand([acct({}, { enabled: true })], "2026-12-20T10:00:00Z").state, "stopped", "the kill switch wins over on");
// Every reason the deploy route can refuse with has its own plain words, needs_alert included.
for (const r of ["needs_key", "needs_source_key", "needs_alert", "autopilot_needs_native", "no_knowledge", "tests_not_passed", "bot_still_on"]) {
  if (deployRefusal(r) === deployRefusal(null) || /[_]/.test(deployRefusal(r))) throw new Error(`a refused deploy (${r}) has no plain words`);
}
if (!/text/.test(deployRefusal("needs_alert"))) throw new Error("needs_alert must name the text alert");
eq(deployRefusal("something_new"), deployRefusal(null), "an unknown reason reads as a plain failure");
// The server's own sentence wins: it names the source that did not answer, where ours can only say "save the key".
const said = "These live sources could not be read just now: Fleet. Check the website key and the links, then deploy.";
eq([deployRefusal("needs_source_key", said), deployRefusal("needs_source_key", "  ")], [said, deployRefusal("needs_source_key")], "a refused deploy shows the server's sentence when it sent one");
// The checklist mirrors the server's checks: nothing saved is all red, and the alert row is its own row (C7).
const srcOf = (kind: string) => ({ kind, url: "https://example.com/x" }) as unknown as DmAiOverview["brand"]["sources"][number];
const none = setupChecks({ brand: null, accounts: [], picked: [], knowledge: null, tests: null });
eq(none.map((c) => [c.id, c.ok]), [["key", false], ["source", false], ["alert", false], ["accounts", false], ["knowledge", false], ["tests", false]], "nothing saved: nothing green");
const at = Date.parse("2026-12-20T12:00:00Z");
const full = {
  brand: { hasAnthropicKey: true, anthropicKeyLast4: "9f2c", hasSourceKey: true, sources: [srcOf("fleet"), srcOf("promos"), srcOf("alert")] },
  accounts: [
    { accountId: "a", handle: "one", native: true },
    { accountId: "b", handle: "two", native: false },
  ],
  picked: ["a"],
  knowledge: { total: 4, ready: 4, reading: 0, review: 0 },
  tests: { at: "2026-12-20T09:00:00Z", passed: 24, total: 24 },
  now: at,
};
eq(setupChecks(full).map((c) => c.note), ["Saved, ends in 9f2c", "Saved. 2 live sources", "Set. A handoff sends a text", "1 of 2 switched on", "4 sources ready", "24 of 24 passed"], "a ready checklist (mockup Main)");
if (!setupChecks(full).every((c) => c.ok)) throw new Error("a ready checklist must be all green");
const okOf = (patch: object, id: string) => setupChecks({ ...full, ...patch }).find((c) => c.id === id)!.ok;
eq(okOf({ brand: { ...full.brand, sources: [srcOf("fleet")] } }, "alert"), false, "no alert source: the text alert row is red");
eq(okOf({ picked: ["a", "b"] }, "accounts"), false, "an account not connected through Instagram cannot deploy");
eq(okOf({ tests: { ...full.tests, passed: 23 } }, "tests"), false, "one failed test blocks");
eq(okOf({ tests: { ...full.tests, at: "2026-12-19T09:00:00Z" } }, "tests"), false, "a test run over a day old blocks");
eq(okOf({ knowledge: { total: 2, ready: 0, reading: 2, review: 0 } }, "knowledge"), false, "sources still reading are not ready");
// A saved website key is green only while every live source answers: Deploy reads them again and refuses on one that does not.
const downRow = setupChecks({ ...full, down: ["Fleet", "Promo codes"] }).find((c) => c.id === "source")!;
eq([downRow.ok, downRow.note], [false, "Could not read Fleet, Promo codes. Check the key and the links"], "a source that does not read turns the Website key row red and names it");
eq([okOf({ down: [] }, "source"), okOf({ down: null }, "source")], [true, true], "every source read, or not checked yet: the saved key stays green");
// Step 2: an account not connected through Instagram cannot be picked, and says why (DESIGN 4.6).
eq(
  [pickNote({ native: false, enabled: false }, false), pickNote({ native: true, enabled: false }, false), pickNote({ native: true, enabled: false }, true), pickNote({ native: true, enabled: true }, true)],
  ["Connect Instagram first", "Stays quiet on this account", "Starts when you deploy", "Live now"],
  "the step 2 switch notes",
);

// ---- How it answers: the links a reply may send (Q5). The sheet saves them per account, and the cleaner keeps only those. ----
const typedLinks: DmAiLink[] = [
  { label: " Investor page ", url: "example.com/invest" },
  { label: "", url: "https://" },
  { label: "Ebook", url: "http://shop.example.store/guide" },
];
const savedLinks = linkRows(typedLinks)!;
eq(savedLinks, [{ label: "Investor page", url: "https://example.com/invest" }, { label: "Ebook", url: "https://shop.example.store/guide" }], "link rows as the settings route takes them: an untouched row dropped, https added");
if (!dmAiSettingsPatchSchema.safeParse({ links: savedLinks }).success) throw new Error("the settings route would refuse the links the sheet saves");
eq([linkRows([{ label: "", url: "example.com/x" }]), linkRows([{ label: "Shop", url: "not a link" }])], [null, null], "a link with no name, or a name with no link, is not saved");
const ebookReply = JSON.stringify({ label: "ebook", action: "reply", handoff: "none", bubbles: ["its right here shop.example.store/guide"], asked: false, note: "", reason: "" });
eq(
  [readDmAiDecision(ebookReply, { links: [] }).bubbles, readDmAiDecision(ebookReply, { links: savedLinks }).bubbles],
  [["its right here"], ["its right here shop.example.store/guide"]],
  "a link is sent only once it is saved for the account",
);
eq([missedLink("the messages do not hold /example\\.com\\/invest/i"), missedLink("the messages do not hold /\\?/"), missedLink("label is none, expected ebook"), missedLink(null)], [true, false, false, false], "a failed test that wanted a link");
// The line beside Deploy (mockup PhoneSetup).
const green = setupChecks(full);
eq(deployHint(green, 0, false, false), "Turn on an account and tick the box", "nothing picked, box empty");
eq(deployHint(green, 0, true, false), "Turn on at least one account", "nothing picked");
eq(deployHint(green, 1, false, false), "Tick the box once the old bot is off", "box empty");
eq(deployHint(green, 1, true, false), "Ready. Also answers DMs from the last 24 hours", "ready");
eq(deployHint(setupChecks({ ...full, tests: null }), 1, true, false), "Still needed: Test messages", "a red row is named");
eq(deployHint(green, 1, true, true), "AI Responder is on", "live");

// ---- The knowledge base (mockups Knowledge and PhoneKnowledge) ----
eq(["ready", "reading", "processing", "review", "failed"].map((st) => sourcePill(st).label), ["Ready", "Reading", "Reading", "Needs a look", "Could not read"], "status pills");
eq([sourcePill("ready").cls, sourcePill("reading").cls, sourcePill("review").cls], ["ok", "info", "warn"], "pill tones: green, blue, amber");
eq([kindTag("pdf", "Policies.pdf"), kindTag("text", "Areas.csv"), kindTag("image", "Checklist.PNG"), kindTag("other", "notes"), kindTag("site", "example.com"), kindTag("transcript", "A video"), kindTag("correction", "x")], ["PDF", "CSV", "PNG", "File", "Site", "Video", "Fix"], "kind tags");
const srcs = [{ group: "Files" }, { group: "Corrections" }, { group: "Website" }, { group: "Somewhere new" }];
eq(groupSources(srcs, ["Website", "DM study", "Videos", "Files", "Corrections"]).map((x) => [x.group, x.rows.length]), [["Website", 1], ["Files", 2], ["Corrections", 1]], "groups keep the mockup's order, empty ones are left out, an unknown one lands in Files");
eq(knowledgeLink(" example.com/faq "), "https://example.com/faq", "a bare host gets https");
eq(knowledgeLink("http://example.com"), "https://example.com/", "http is upgraded");
eq(["", "not a link", "ftp://example.com", "javascript:alert(1)", "https://localhost", "https://user:pw@example.com"].map(knowledgeLink), [null, null, null, null, null, null], "only a public https link goes to the server");
eq(askLines([{ q: " How much is it? ", bubbles: ["It depends on the days", ""] }]), [{ direction: "in", text: "How much is it?" }, { direction: "out", text: "It depends on the days" }], "the chat so far, as the test route's lines");
const longChat = askLines(Array.from({ length: 40 }, (_, i) => ({ q: `q${i}`, bubbles: ["x".repeat(1200)] })));
eq([longChat.length, longChat[longChat.length - 1]!.text.length, longChat[longChat.length - 2]!.text], [30, 1000, "q39"], "30 lines of 1000 characters at most, the newest kept");

// ---- Metrics ----
eq(fmtPct(0.386), "38.6%", "CTR");
eq(fmtPct(0.64), "64%", "reply rate");
eq(kpiText("received", 1942), "1,942", "count");
eq(kpiText("ctr", null), "n/a", "no sends");
eq(durText(1380), "23 min", "minutes");
eq(durText(5400), "1.5 h", "hours");
eq(durText(null), "n/a", "none");
eq([niceMax(312), niceMax(0), niceMax(7)], [500, 4, 10], "axis ceilings");
const g = chartGeo([1, 2, null, 4], [0, 1, 1, 2], 400, 226, 2, false);
if (!g.a.startsWith("M") || g.a.split("M").length !== 3) throw new Error(`a gap in the series breaks the line: ${g.a}`);
if (!g.b || !g.area.endsWith("Z")) throw new Error("sent line and area");
if (g.grid.length !== 5 || g.max !== 5) throw new Error(`grid ${g.max}`);
const rate = chartGeo([0.5, null, 0.2], undefined, 300, 150, 0, true, true);
eq(rate.max, 1, "rates run to 100%");
eq(rate.grid[4]!.label, "100%", "rate axis");
const view = {
  from: "2026-11-21T00:00:00.000Z",
  to: "2026-11-27T15:00:00.000Z",
  kpis: Object.fromEntries(["received", "people", "contacts", "reach", "replyRate", "ctr"].map((k) => [k, { value: k === "ctr" ? 0.5 : 3, prev: null, delta: null }])),
  chart: { from: "2026-10-29T00:00:00.000Z", days: 2, shadeFrom: 0, series: { received: { a: [1, 2], b: [0, 1] }, people: { a: [1, 1] }, contacts: { a: [0, 1] }, reach: { a: [0, 0] }, replyRate: { a: [null, null] }, ctr: { a: [null, null] } } },
} as unknown as DmMetricsView;
const csv = metricsCsv(view, 'Sample, "Client"');
if (!csv.startsWith('"Metrics for Sample, ""Client"""') || !csv.includes("CTR,50%,n/a") || !csv.includes("2026-10-30,2,1,1,1,0")) throw new Error(`csv:\n${csv}`);

// ---- Auto-post ----
eq([VIDEO_PILL.scheduled!.cls, VIDEO_PILL.held!.cls, VIDEO_PILL.failed!.cls, VIDEO_PILL.downloaded!.label], ["info", "paused", "bad", "Writing caption"], "video pills (mockup 06)");
eq([needsLook("held"), needsLook("failed"), needsLook("scheduled")], [true, true, false], "needs a look");
eq(driveBand({ tone: "ok", text: "Running. Last checked 2 min ago, next check in about 3 min." }), { title: "Drive auto-post is running", pill: { cls: "ok", label: "Running" }, line: "Last checked 2 min ago, next check in about 3 min." }, "band");
eq(driveBand({ tone: "off", text: "Not running." }).pill, { cls: "", label: "Off" }, "off");

// ---- wiring ----
const root = process.cwd();
const read = (f: string) => readFileSync(`${root}/${f}`, "utf8") as string;
if (existsSync(`${root}/src/components/DriveAutoPost.tsx`)) throw new Error("the old Drive card is still there; Auto-post replaced it");
const wf = read("src/screens/WorkflowsScreen.tsx");
for (const c of ["<AiReplies ", "<Metrics ", "<AutoPost ", "<Inbox ", "<Contacts ", "<Automations "]) if (!wf.includes(c)) throw new Error(`WorkflowsScreen does not mount ${c.trim()}`);
if (/SOON|coming soon/i.test(wf)) throw new Error("a coming soon placeholder is left in WorkflowsScreen");
if (!wf.includes("/dm/summary")) throw new Error("the rail counts are not real data");
const ap = read("src/components/ai/AutoPost.tsx");
for (const t of ["Saved, not running yet", "drive-auto-post", "workflow-create", "workflow-delete-", "workflow-dest-", "Stop Drive auto-post", "Copy connect link", "Sync accounts", "Connect another Instagram account", "Check folder"]) {
  if (!ap.includes(t)) throw new Error(`Auto-post lost "${t}" from the old Drive card and rules`);
}
// Recent videos draw the real frame (F8): both rows go through VideoThumb, which keeps the gradient only under a loading or failed image.
if ((ap.match(/<VideoThumb url=\{v\.thumbUrl\}/g) ?? []).length !== 2) throw new Error("both Recent videos rows (desktop and phone) must draw v.thumbUrl through VideoThumb");
if (/<span className=\{`wa-thumb g\$\{\(i % 6\) \+ 1\}`\} \/>/.test(ap)) throw new Error("a bare gradient tile is left in Recent videos");
if (!/onError=\{\(\) => setBad\(url\)\}/.test(ap) || !/fileUrl\(url\)/.test(ap)) throw new Error("VideoThumb must sign through fileUrl and fall back to the gradient on error");
const ai = read("src/components/ai/AiReplies.tsx");
for (const t of ["Says so if someone asks whether it is a bot", "Needs you", "Reply wait", "Never auto-reply to", "What the AI knows", "Try a test message", "Let the AI answer again", "Tag as friend", "Stop all AI sending", "ai.power", "AI Responder", '? "On" : "Off"', "Live sources", "ai.sources", "ai.sources.check", "Opted out: the AI stays quiet in this chat"]) {
  if (!ai.includes(t)) throw new Error(`AI Responder lost "${t}"`);
}
// The Edit sheet saves each account's allowed links and its daily cap (Q5, Q2): without them two launch tests can never pass.
for (const t of ["Links it can send", "links: clean", "Most replies a day", "dailyCap: most", "export function AnswersDialog("]) if (!ai.includes(t)) throw new Error(`How it answers lost "${t}"`);
// The page never turns anything on by itself: on goes through the deploy route, which checks everything again.
if (/enabled:\s*true/.test(ai)) throw new Error("AiReplies sends enabled: true: turning on goes through the deploy route only");
if (!ai.includes("aiResponder.deploy(")) throw new Error("the account switch must turn on through the deploy route");
const setup = read("src/components/ai/AiResponderSetup.tsx");
if (/enabled:\s*true/.test(setup)) throw new Error("the setup sends enabled: true: turning on goes through the deploy route only");
for (const t of ["aiResponder.deploy(", "The old keyword bot is switched off", "Deployed", "ai.setup.deploy", "What should it know?", "Where should it answer?", "Ready to deploy"]) {
  if (!setup.includes(t)) throw new Error(`the AI Responder setup lost "${t}"`);
}
// The wizard reads the live sources the way Deploy does, shows the server's own refusal, keeps the keys button on a green
// Website key row, sends a non-native account to Connect Instagram, and opens the allowed links when a link test fails.
for (const t of [".checkSources(client.id)", "refusalText(e)", 'c.ok && c.id !== "source"', "pickNote(", "startInstagramConnect(a.accountId", "missedLink(r.why)", "<AnswersDialog "]) {
  if (!setup.includes(t)) throw new Error(`the AI Responder setup lost "${t}"`);
}
// The knowledge base and Sent by AI are real screens: Home mounts both, and setup step 1 mounts the knowledge base.
for (const t of ["<AiKnowledge ", "<AiSent "]) if (!ai.includes(t)) throw new Error(`AiReplies does not mount ${t.trim()}`);
if (!setup.includes("<AiKnowledge ") || !setup.includes("embedded")) throw new Error("setup step 1 does not mount the knowledge base");
const kb = read("src/components/ai/AiKnowledge.tsx");
for (const t of ["Drop files here", "Choose files", "Add files", "Read the whole site", "Add link", "Read now", "Use it", "Remove this source?", "Ask the knowledge base", "Live from the website, never stored:", "Never read:", "aiResponder.addFiles(", "aiResponder.addLink(", "aiResponder.readNow", "aiResponder.accept", "aiResponder.removeSource(", "aiResponder.test(", "onDrop=", 'type="file"']) {
  if (!kb.includes(t)) throw new Error(`the knowledge base lost "${t}"`);
}
const sent = read("src/components/ai/AiSent.tsx");
for (const t of ["When", "They asked", "It replied", "Right?", "What should it have said?", "Teach it", "Taught. Now it says", "No replies match these filters", "Show all replies", "Needs you: ", "get no reply", "onOpenThread(r.threadId", "contactName", "aiResponder.sent(", "aiResponder.rate(", "maxLength={500}"]) {
  if (!sent.includes(t)) throw new Error(`Sent by AI lost "${t}"`);
}
// Neither screen can switch the AI on, and neither names a person or a brand.
for (const [f, src] of [["AiKnowledge", kb], ["AiSent", sent]] as const) {
  if (/enabled:\s*true/.test(src) || src.includes(".deploy(")) throw new Error(`${f} must not turn the AI on`);
  if (/Tyrone|Madison|Dudley|dudrents/i.test(src)) throw new Error(`${f} names a person or a brand in its copy`);
}
// One client module holds every AI Responder route.
const client = read("src/lib/aiResponder.ts");
for (const t of ["/dm/ai/tests/run", "/dm/ai/deploy", "/dm/ai/sent", "/rate", "/dm/ai/knowledge", "/knowledge/files", "/knowledge/links", "/read", "/accept", "/dm/ai/brand/check", "needs_alert", "aiLabel"]) {
  if (!client.includes(t)) throw new Error(`the AI Responder client lost ${t}`);
}
const inbox = read("src/components/inbox/Inbox.tsx");
for (const t of ["dm-ai-draft", "dm-ai-send", "dm-ai-ask", "dm-ai-toggle", "draftId"]) if (!inbox.includes(t)) throw new Error(`the Inbox lost the AI draft piece ${t}`);
const met = read("src/components/ai/Metrics.tsx");
for (const t of ["Where people drop off", "What started", "Top automations", "not delivered", "Export CSV", "Compare with the period before"]) if (!met.includes(t)) throw new Error(`Metrics lost "${t}"`);
// No em dashes in anything these screens say.
for (const f of ["src/components/ai/AiReplies.tsx", "src/components/ai/AiResponderSetup.tsx", "src/components/ai/AiKnowledge.tsx", "src/components/ai/AiSent.tsx", "src/components/ai/Metrics.tsx", "src/components/ai/AutoPost.tsx", "src/lib/aiMetrics.ts", "src/lib/aiResponder.ts", "src/screens/WorkflowsScreen.tsx"]) {
  if (read(f).includes("\u2014")) throw new Error(`${f} has an em dash`);
}
// The AI Responder's files hold no en dash either.
for (const f of ["src/components/ai/AiReplies.tsx", "src/components/ai/AiResponderSetup.tsx", "src/components/ai/AiKnowledge.tsx", "src/components/ai/AiSent.tsx", "src/lib/aiResponder.ts"]) if (read(f).includes("\u2013")) throw new Error(`${f} has an en dash`);
// Phone: sized to the screen, 16px inputs, and coral only for the one primary button.
const phoneCss = read("src/styles/mobile/areas.css").replace(/\/\*[\s\S]*?\*\//g, "");
for (const [, px] of phoneCss.matchAll(/(?:^|[;{])\s*(?:min-)?width:(\d+)px/g)) if (Number(px) > 360) throw new Error(`a phone rule is ${px}px wide`);
const inputRule = phoneCss.match(/\.au-sheet \.ibx-input\.round input\{([^}]*)\}/);
if (!inputRule || !/font-size:16px/.test(inputRule[1]!)) throw new Error("the phone search input must be 16px so iOS does not zoom");
const css = read("src/components/ai/areas.css");
if (/#FA614B|var\(--accent\)/.test(css + phoneCss)) throw new Error("coral is only for the one primary button (round 2)");
if (!/prefers-reduced-motion:reduce/.test(css)) throw new Error("areas.css lacks the reduced motion fallback");
// A class means one thing: the Ask panel's source chip is not the Metrics list's .wa-src, and Show more does not restyle Auto-post's More button.
if ((css.match(/(?:^|\})\s*\.wa-src\{/g) ?? []).length !== 1) throw new Error("areas.css must style .wa-src once, for the Metrics list (the Ask chip is .wa-asrc)");
if (/(?:^|\})\s*\.wa-more\{/.test(css)) throw new Error("a bare .wa-more rule in areas.css also restyles Auto-post's More button");
// A typed correction is not lost: a saved Teach it closes its own row's form only, and what was typed is kept per row.
for (const t of ["f?.id === row.id ? null : f", "typed.current[r.id] ?? r.taught"]) if (!sent.includes(t)) throw new Error(`Sent by AI can lose a typed correction: "${t}" is gone`);

console.log("aiMetrics: all checks passed");

// A 404 for a row that is gone is not "this server has no such route yet": only the framework's own route miss counts.
{
  const { noRoute } = await import("./aiMetrics");
  class ApiError extends Error {
    constructor(public status: number, public body: unknown) {
      super("x");
    }
  }
  if (!noRoute(new ApiError(404, { message: "Route POST:/clients/x/dm/ai/knowledge not found", error: "Not Found", statusCode: 404 }))) throw new Error("a missing route is not seen");
  if (noRoute(new ApiError(404, { error: "source not found" }))) throw new Error("a row that is gone reads as a missing route");
  if (noRoute(new ApiError(500, { message: "Route x not found" })) || noRoute(new Error("x"))) throw new Error("noRoute is too wide");
}
