import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import {
  centsText,
  DM_AI_LABEL_NAME,
  DM_AI_SOURCE_INFO,
  DM_AI_SOURCE_KINDS,
  dmAiDisclosureText,
  type DmPlatform,
  dmAiBrandPatchSchema,
  type DmAiBrandPatch,
  type DmAiBrandView,
  type DmAiLink,
  type DmAiOverview,
  type DmAiQueueRow,
  type DmAiSettingsPatch,
  type DmAiSource,
  usPhone,
} from "@toreroflow/core";
import { startInstagramConnect } from "../DmConnect";
import Pf from "../Pf";
import { useToast } from "../Toasts";
import { api, ApiError, type ClientSummary } from "../../lib/api";
import { useIsPhone } from "../../lib/phone";
import { usePageHead } from "../../lib/pageHead";
import { usePhoneBar } from "../../lib/phoneBar";
import { PF_ID } from "../../lib/platforms";
import { aiSetupPath, linkProps, navigatePath, pathLinkProps, setQuery, useRoute } from "../../lib/routes";
import { channelName, tone, who } from "../../lib/inbox";
import {
  deployRefusal,
  FOLLOW_SHORT,
  FOLLOW_TEXT,
  linkRows,
  NEEDS_SETUP,
  neverSummary,
  noRoute,
  plural,
  queueNote,
  REPLY_METER,
  REPLY_WAIT_TEXT,
  responderBand,
  saidBy,
  sourcesSummary,
  switchNote,
  switchPath,
  waitText,
} from "../../lib/aiMetrics";
import { aiResponder, refusalOf, refusalText, type ResponderAccount, type ResponderOverview, type ResponderQueueRow, type SourceCheck, type TestResult } from "../../lib/aiResponder";
import { useAppState } from "../../state/AppState";
import { CouldNotLoad, Dialog, I, Skeleton, Switch } from "../automations/parts";
import { Avatar } from "../inbox/parts";
import AiKnowledge from "./AiKnowledge";
import AiSent, { LabelPill as Label } from "./AiSent";
import "./areas.css";

/**
 * Workflows > AI Responder, the Home (mockups Home and PhoneHome). One band
 * with a pill switch per account (On in green, Off in red, the word written
 * out), today's four numbers and what the replies cost this month, How it
 * answers, the knowledge base, Needs you (chats it handed off or nobody
 * answered) and Sent by AI. OFF until someone deploys: switching an Instagram
 * account on goes through the deploy route, which checks the keys, the
 * sources and the connection again and says why when it refuses. Messenger
 * and TikTok are switched by a plain save, as before the Responder, and so
 * is every switch off. Viewers read only.
 */

const RETRY_MS = 15_000;
const POLL_MS = 30_000;
type Editor = "answers" | "sources" | "never" | "test" | null;
/** Pages inside the area (?view=). needs and answers are the phone's own; AiKnowledge and AiSent mount at the other two. */
const VIEW_TITLE: Record<string, string> = { needs: "Needs you", answers: "How it answers", knowledge: "Knowledge base", sent: "Sent by AI" };
const EMPTY_QUEUE = "Nobody is waiting on you. Chats show up here when the AI hands one over, or after 30 minutes with no answer.";
/** An account by name: TikTok says so in a select, where no icon can show. */
const selectLabel = (a: { platform: string; handle: string }): string =>
  a.platform === "facebook" ? "Messenger" : a.platform === "tiktok" ? `@${a.handle} (TikTok)` : `@${a.handle}`;
const acctLabel = (a: { platform: string; handle: string }): string => (a.platform === "facebook" ? "Messenger" : `@${a.handle}`);

/** One account's pill switch: the handle, On or Off written out, and a green or red track (never coral). */
export function AccountSwitch({
  account,
  on,
  note,
  warn,
  busy,
  disabled,
  onChange,
  testId = "ai.power",
}: {
  account: { platform: DmPlatform; handle: string };
  on: boolean;
  /** A second line on the phone, the tooltip on desktop. */
  note?: string;
  /** The note says what the account needs first, so the desktop band shows it too. */
  warn?: boolean;
  busy?: boolean;
  disabled?: boolean;
  onChange(on: boolean): void;
  testId?: string;
}) {
  const name = acctLabel(account);
  return (
    <button type="button" role="switch" aria-checked={on} aria-busy={busy || undefined} aria-label={`AI Responder on ${name}`} title={note} className={`wa-atog wa-sw ${on ? "on" : "off"}${warn ? " warn" : ""}`} disabled={disabled || busy} onClick={() => onChange(!on)} data-testid={testId}>
      <Pf p={PF_ID[account.platform]} size="sm" />
      <span className="h">
        {name}
        {note && <small>{note}</small>}
      </span>
      <b className="w">{on ? "On" : "Off"}</b>
      <span className={`au-tog${on ? " on" : ""}`} aria-hidden="true" />
    </button>
  );
}

export default function AiReplies({ client, onOpenThread }: { client: ClientSummary; onOpenThread(threadId: string): void }) {
  const isPhone = useIsPhone();
  const toast = useToast();
  const { user } = useAppState();
  const viewer = user?.role === "viewer";
  const route = useRoute();
  const view = route.view && route.view in VIEW_TITLE ? route.view : null;
  // Desktop shows Needs you and How it answers on the Home itself.
  const page = isPhone || view === "knowledge" || view === "sent" ? view : null;
  const [data, setData] = useState<ResponderOverview | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [lastLoaded, setLastLoaded] = useState<Date | null>(null);
  const [filter, setFilter] = useState<"all" | "waiting" | "handoff">("all");
  const [editing, setEditing] = useState<Editor>(null);
  const [acctId, setAcctId] = useState<string | null>(null);
  const [menuFor, setMenuFor] = useState<ResponderQueueRow | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setData(await aiResponder.overview(client.id));
      setErr(null);
      setLastLoaded(new Date());
    } catch (e) {
      setErr(e instanceof Error ? e.message : "could not load the AI Responder");
    }
  }, [client.id]);
  useEffect(() => {
    void load();
  }, [load]);
  useEffect(() => {
    const t = window.setInterval(() => document.visibilityState === "visible" && void load(), data ? POLL_MS : RETRY_MS);
    return () => window.clearInterval(t);
  }, [load, data]);

  // Every inbox account has a switch: Instagram is deployed, Messenger and TikTok are switched as before the Responder.
  const accounts = data?.accounts ?? [];
  // Sent by AI lists what went out on its own: Instagram, and any other account while it is on.
  const sending = accounts.filter((a) => a.platform === "instagram" || a.settings.enabled);
  // The account the Edit sheet and the test use: the one picked, else the first that is on, else an Instagram one.
  const acct = accounts.find((a) => a.accountId === acctId) ?? accounts.find((a) => a.settings.enabled) ?? accounts.find((a) => a.platform === "instagram") ?? accounts[0] ?? null;
  const band = responderBand(accounts, data?.killedAt ?? null);
  const anyOn = accounts.some((a) => a.settings.enabled);

  // switchPath picks the way. Instagram on goes through the deploy route and nowhere else (it keeps the key, source,
  // alert and connection checks). Messenger and TikTok on, and every off, are a plain save.
  const toggle = async (a: ResponderAccount, on: boolean) => {
    const name = acctLabel(a);
    const path = switchPath(a, on);
    if (path === "connect") {
      // Deploy would refuse it: say what is missing here, with the way to fix it.
      return toast.error(`${name} is not connected through Instagram yet, so the AI cannot answer there.`, { label: "Connect Instagram", run: () => void startInstagramConnect(a.accountId, toast) });
    }
    setBusyId(a.accountId);
    try {
      if (path === "deploy") {
        await aiResponder.deploy(client.id, { accountIds: [a.accountId], botOff: false });
        toast.success(`AI Responder is on for ${name}. It answers new DMs and story replies on its own.`);
      } else {
        const r = await api.put<{ account?: ResponderAccount }>(`/clients/${client.id}/dm/ai/${a.accountId}`, { enabled: on } satisfies DmAiSettingsPatch);
        const auto = (r?.account ?? a).settings.mode === "autopilot";
        toast.success(on ? `AI Responder is on for ${name}: ${auto ? "it answers on its own" : "it writes drafts, a person sends them"}.` : `AI Responder is off for ${name}. Chats there wait for a person.`);
      }
      await load();
    } catch (e) {
      const reason = refusalOf(e);
      if (on && e instanceof ApiError && e.status === 400 && reason) {
        toast.error(`${name} stays off. ${deployRefusal(reason, refusalText(e))}`, NEEDS_SETUP.includes(reason) ? { label: "Open setup", run: () => navigatePath(aiSetupPath()) } : undefined);
      } else if (on && noRoute(e)) toast.error(`${name} stays off. This server cannot turn the AI Responder on yet.`);
      else toast.fail("Could not change it", e);
    } finally {
      setBusyId(null);
    }
  };
  const kill = async (stopped: boolean) => {
    try {
      const r = await api.post<{ killedAt: string | null }>(`/clients/${client.id}/dm/ai/kill`, { stopped });
      setData((d) => d && { ...d, killedAt: r.killedAt });
      toast.success(stopped ? "AI sending is stopped for every account." : "AI sending is back on for the accounts that are switched on.");
    } catch (e) {
      toast.fail("Could not change it", e);
    }
  };
  const threadAction = async (r: DmAiQueueRow, what: "done" | "resume" | "friend") => {
    try {
      if (what === "done") await api.patch(`/clients/${client.id}/dm/threads/${r.threadId}`, { status: "done" });
      else if (what === "resume") await api.post(`/clients/${client.id}/dm/threads/${r.threadId}/ai`, { resume: true });
      else await api.patch(`/clients/${client.id}/dm/contacts/${r.contact.id}`, { tags: [...new Set([...r.contact.tags, "friend"])] });
      toast.success(what === "done" ? "Marked as done." : what === "resume" ? "The AI can answer in this chat again." : "Tagged friend. The AI never replies to friends.");
      await load();
    } catch (e) {
      toast.fail("Could not change it", e);
    }
  };

  usePageHead(
    !isPhone && !page
      ? {
          controls: (
            <>
              {!viewer && data && (anyOn || data.killedAt) && (
                <button type="button" className="au-lnk" onClick={() => void kill(!data.killedAt)} data-testid="ai.kill">
                  {data.killedAt ? "Start AI sending again" : "Stop all AI sending"}
                </button>
              )}
              {!viewer && (
                <button type="button" className="au-hbtn" onClick={() => setEditing("test")} disabled={!accounts.length} data-testid="ai.test">
                  <svg viewBox="0 0 24 24" aria-hidden="true">
                    <use href="#i-beaker" />
                  </svg>
                  Try a test message
                </button>
              )}
            </>
          ),
        }
      : null,
  );
  usePhoneBar(isPhone && page ? { title: VIEW_TITLE[page]!, back: () => setQuery({ view: null }) } : null);
  // A page of the area opens at its top, and going back returns to where the Home was left. main.main scrolls the
  // page on every layout, and it kept its position when only ?view changed, so a page opened part of the way down.
  const homeTop = useRef(0);
  useLayoutEffect(() => {
    const main = document.querySelector<HTMLElement>("main.main");
    if (!main) return;
    if (page) return void (main.scrollTop = 0);
    main.scrollTop = homeTop.current;
    const keep = () => (homeTop.current = main.scrollTop);
    main.addEventListener("scroll", keep, { passive: true });
    return () => main.removeEventListener("scroll", keep);
  }, [page]);

  const wrap = isPhone ? "ibx-wrap ph au wa" : "ibx-wrap au wa";
  // The knowledge base and Sent by AI are their own pages: AiKnowledge and AiSent mount in these two slots.
  if (page === "knowledge" || page === "sent") {
    return (
      <div className={wrap} data-testid="ai-replies" data-state="ready" data-view={page}>
        {!isPhone && (
          <button type="button" className="au-lnk wa-back" onClick={() => setQuery({ view: null })}>
            <I name="i-arrow-l" />
            AI Responder
          </button>
        )}
        {page === "knowledge" ? (
          <AiKnowledge key={client.id} client={client} accounts={data ? accounts : null} viewer={viewer} onChanged={() => void load()} />
        ) : (
          <AiSent key={client.id} client={client} accounts={sending} needs={data?.counts.all} viewer={viewer} onOpenThread={onOpenThread} />
        )}
      </div>
    );
  }
  if (!data) {
    return (
      <div className={wrap} data-testid="ai-replies" data-state={err ? "error" : "loading"}>
        {err ? <CouldNotLoad phone={isPhone} lastLoaded={lastLoaded} onRetry={() => void load()} what="the AI Responder" /> : <Skeleton phone={isPhone} label="Loading the AI Responder" />}
      </div>
    );
  }
  if (!accounts.length) {
    return (
      <div className={wrap} data-testid="ai-replies" data-state="empty">
        <section className={isPhone ? "mb-card ibx-empty" : "au-card ibx-empty"}>
          <span className="ei">
            <I name="i-spark" />
          </span>
          <h3>Connect Instagram first</h3>
          <p>The AI Responder answers {client.name}'s Instagram DMs and story replies. Connect an account in Connected Accounts to start.</p>
        </section>
      </div>
    );
  }

  const now = Date.now();
  const queue = data.queue.filter((r) => filter === "all" || r.why === filter);
  // Missing on a server that is not updated yet: the tiles fall back to what the overview always had.
  const today = data.responder?.today;
  const tiles = [
    { k: "Chats answered", p: "Answered", v: today?.answered ?? data.stats.answered },
    { k: "Booking links sent", p: "Links sent", v: today?.links ?? 0 },
    { k: "Handed to your team", p: "Handed off", v: today?.handed ?? data.stats.handedOff },
    { k: "Follow-ups sent", p: "Follow-ups", v: today?.followUps ?? 0 },
  ];
  const budget = data.responder?.budgetCents ?? 0;
  const spent = data.monthCostCents;
  const kn = data.responder?.knowledge ?? null;
  const sentToday = today?.sent ?? accounts.reduce((n, a) => n + a.sentToday, 0);
  const sentLine = `${sentToday} ${sentToday === 1 ? "reply" : "replies"} today`;
  const cap = acct?.settings.dailyCap ?? 50;

  const answerRows: Array<{ icon: string; k: string; v: string; pill?: string; s: string }> = [
    { icon: "i-mic", k: "Voice", v: "Each account in its own style", s: `${data.brand?.disclose ? "Opens with the assistant line" : "No assistant line"}. Says so if someone asks whether it is a bot` },
    { icon: "i-clock", k: "Reply wait", v: REPLY_WAIT_TEXT, s: `Before every reply. Up to ${cap} replies per account per day` },
    { icon: "i-repeat", k: "Follow-ups", v: `${FOLLOW_TEXT}, then`, pill: DM_AI_LABEL_NAME.quiet, s: "Only after it asked something. It writes each one for that chat" },
    { icon: "i-moon", k: "Hours", v: "Any hour", s: "Replies and follow-ups go out day and night" },
    { icon: "i-users", k: "Who gets a reply", v: "Business chats only", s: "Friends, pitches, job requests and spam get a label, no reply" },
    { icon: "i-dollar", k: "Prices", v: "Website only, deals go to your team", s: "The live rate and the site's own multi-day discount" },
    { icon: "i-tag", k: "Promo codes", v: "Only when asked", s: "A deal question gets the live holiday code and its terms" },
  ];
  const setRows: Array<{ id: "sources" | "never"; icon: string; b: string; s: string }> = [
    // Missing on older servers: the row waits for the update.
    ...(data.brand ? [{ id: "sources" as const, icon: "i-key", b: "Keys and live sources", s: sourcesSummary(data.brand) }] : []),
    { id: "never", icon: "i-shield", b: "Never auto-reply to", s: neverSummary(data.never, isPhone) },
  ];

  const switches = accounts.map((a) => (
    <AccountSwitch
      key={a.accountId}
      account={a}
      on={a.settings.enabled}
      note={switchNote(a)}
      // An Instagram account that is off and not connected through Instagram: the band says so, not only the tooltip.
      warn={!a.settings.enabled && switchPath(a, true) === "connect"}
      busy={busyId === a.accountId}
      disabled={viewer || (busyId !== null && busyId !== a.accountId)}
      onChange={(v) => void toggle(a, v)}
    />
  ));
  // What the replies and drafts cost this month. Test messages run on the same key and are not in it.
  const keyMeter = (
    <>
      <div className="k">{REPLY_METER.label}</div>
      <div className="v">
        {centsText(spent)} {budget > 0 && <small>of {centsText(budget).replace(/\.00$/, "")}</small>}
      </div>
      {budget > 0 && (
        <div className="au-prog" role="meter" aria-label={REPLY_METER.aria} aria-valuemin={0} aria-valuemax={budget / 100} aria-valuenow={Math.min(spent, budget) / 100} aria-valuetext={`${centsText(spent)} of ${centsText(budget)}`}>
          <i style={{ width: `${Math.min(100, (spent / budget) * 100)}%` }} />
        </div>
      )}
      <div className="k">{REPLY_METER.note}</div>
    </>
  );
  // The line under a Needs you row: which account, and what already went out.
  const meta = (r: ResponderQueueRow) => {
    const a = data.accounts.find((x) => x.accountId === r.accountId);
    return (
      <small className="wa-qmeta">
        <span>{a ? acctLabel(a) : channelName(r.platform)}</span>
        {!!r.holdingSent && (
          <span className="ok">
            <I name="i-check" />
            Holding line sent
          </span>
        )}
        {!!r.texted && (
          <span>
            <I name="i-phone" />
            Owner was texted
          </span>
        )}
      </small>
    );
  };

  const notices = (
    <>
      {!data.configured && (
        <div className={isPhone ? "au-slim warn" : "au-notice warn"}>
          <I name="i-alert" />
          <span className="grow">No Claude key is saved, so the AI cannot write replies yet. Add it in Keys and live sources.</span>
        </div>
      )}
      {viewer && (
        <div className={isPhone ? "au-slim info" : "au-notice info"}>
          <I name="i-eye" />
          <span className="grow">Read only. You are signed in as a viewer, so the switches and settings are for the team.</span>
        </div>
      )}
    </>
  );

  const dialog =
    editing === "sources" ? (
      data.brand && (
        <SourcesDialog
          phone={isPhone}
          clientId={client.id}
          brandName={client.name}
          brand={data.brand}
          viewer={viewer}
          onSaved={(brand) => {
            setData((d) => d && { ...d, brand });
            // "configured" can change with the brand's own Claude key.
            void load();
          }}
          onClose={() => setEditing(null)}
        />
      )
    ) : editing === "never" ? (
      <NeverDialog phone={isPhone} clientId={client.id} overview={data} viewer={viewer} onClose={() => setEditing(null)} onChanged={() => void load()} />
    ) : editing === "answers" && acct ? (
      <AnswersDialog phone={isPhone} clientId={client.id} account={acct} accounts={accounts} brand={data.brand ?? null} viewer={viewer} onPick={setAcctId} onSaved={() => void load()} onClose={() => setEditing(null)} />
    ) : editing === "test" && acct ? (
      <TestDialog phone={isPhone} clientId={client.id} account={acct} accounts={accounts} onPick={setAcctId} onClose={() => setEditing(null)} toast={toast} />
    ) : null;

  const menu = menuFor && (
    <QueueMenu
      row={menuFor}
      phone={isPhone}
      viewer={viewer}
      onClose={() => setMenuFor(null)}
      onOpen={() => (setMenuFor(null), onOpenThread(menuFor.threadId))}
      onAction={(w) => (setMenuFor(null), void threadAction(menuFor, w))}
    />
  );

  // ---------------------------------------------------------------------------
  // Phone (mockup PhoneHome): stacked cards, and rows that open the pages
  // ---------------------------------------------------------------------------
  if (isPhone) {
    if (page === "needs") {
      return (
        <div className={wrap} data-testid="ai-replies" data-state="ready" data-view="needs">
          <section className="au-rlist" aria-label="Needs you">
            {!queue.length && <p className="ibx-nomatch">{EMPTY_QUEUE}</p>}
            {queue.map((r) => (
              <div key={`${r.why}:${r.threadId}`} className="au-ar wa-ar" data-testid="ai.queue.row">
                <Avatar contact={r.contact} size={36} />
                <button type="button" className="t" onClick={() => onOpenThread(r.threadId)}>
                  <b>
                    <span className="grow">{who(r.contact)}</span>
                    {r.label && <Label label={r.label} />}
                  </b>
                  <small>
                    <span className={`wa-why${r.why === "waiting" ? " wait" : ""}`}>
                      <I name={r.why === "waiting" ? "i-clock" : "i-hand"} />
                      {r.why === "waiting" ? waitText(r.since, now, true) : "Handed off"}
                    </span>
                    <span className="grow">{r.why === "waiting" ? (r.preview ? `"${r.preview}"` : "") : r.reason}</span>
                  </small>
                  {meta(r)}
                </button>
                <button type="button" className="mb-ib ghost" aria-label={`More for ${who(r.contact)}`} onClick={() => setMenuFor(r)}>
                  <I name="i-dots-h" />
                </button>
              </div>
            ))}
          </section>
          {menu}
        </div>
      );
    }
    if (page === "answers") {
      return (
        <div className={wrap} data-testid="ai-replies" data-state="ready" data-view="answers">
          <section className="mb-card list">
            {answerRows.map((r) => (
              <div key={r.k} className="mb-lrow au-basicrow wa-prow">
                <span className="au-lic">
                  <I name={r.icon} />
                </span>
                <span className="mb-lt">
                  <b>{r.k}</b>
                  <small>
                    {r.v}
                    {r.pill ? ` ${r.pill}` : ""}. {r.s}
                  </small>
                </span>
              </div>
            ))}
          </section>
          <button type="button" className="mb-btn block" onClick={() => setEditing("answers")} data-testid="ai.edit.answers">
            {viewer ? "View the voice" : "Edit the voice"}
          </button>
          {dialog}
        </div>
      );
    }
    const navRows: Array<{ id: string; icon: string; b: string; s: string; badge?: number; run(): void }> = [
      { id: "knowledge", icon: "i-bulb", b: "Knowledge base", s: `${kn ? `${plural(kn.total, "source")}. ` : ""}Website read again daily`, run: () => setQuery({ view: "knowledge" }) },
      { id: "answers", icon: "i-spark", b: "How it answers", s: `${REPLY_WAIT_TEXT}, follow-ups ${FOLLOW_SHORT}`, run: () => setQuery({ view: "answers" }) },
      { id: "needs", icon: "i-hand", b: "Needs you", s: data.counts.all ? `${plural(data.counts.all, "chat")} waiting on a person` : "Nobody is waiting", badge: data.counts.all, run: () => setQuery({ view: "needs" }) },
      { id: "sent", icon: "i-send", b: "Sent by AI", s: `${sentToday} today. Thumbs-down teaches it`, run: () => setQuery({ view: "sent" }) },
      ...setRows.map((r) => ({ id: r.id, icon: r.icon, b: r.b, s: r.s, run: () => setEditing(r.id) })),
    ];
    return (
      <div className={wrap} data-testid="ai-replies" data-state="ready" data-ai={band.state}>
        {notices}
        <section className="wa-status">
          <div className="top">
            <span className={`bi ${band.state === "on" ? "ok" : band.state === "stopped" ? "bad" : ""}`}>
              <I name="i-spark" />
            </span>
            <span className="bt">
              <b>
                AI Responder <span className={`au-pill ${band.pill.cls}`}>{band.pill.label}</span>
              </b>
              <small>{band.short}</small>
            </span>
          </div>
          <div className="wa-swlist">{switches}</div>
          {!anyOn && !viewer && (
            <button type="button" className="mb-btn block" onClick={() => navigatePath(aiSetupPath())} data-testid="ai.setup">
              Open setup
            </button>
          )}
        </section>

        <div className="wa-st4" aria-label="Today">
          {tiles.map((t) => (
            <div key={t.k} className="stat">
              <div className="k">{t.p}</div>
              <div className="v">
                {t.v} <small>today</small>
              </div>
            </div>
          ))}
        </div>

        <section className="mb-card list">
          {navRows.map((r) => (
            <button key={r.id} type="button" className="mb-lrow au-basicrow" onClick={r.run} data-testid={`ai.row.${r.id}`}>
              <span className="au-lic">
                <I name={r.icon} />
              </span>
              <span className="mb-lt">
                <b>{r.b}</b>
                <small>{r.s}</small>
              </span>
              {!!r.badge && <span className="au-pill warn nodot">{r.badge}</span>}
              <I name="i-chev-r" />
            </button>
          ))}
        </section>

        <div className="wa-st4 wa-st1">
          <div className="stat">{keyMeter}</div>
        </div>
        {!viewer && (
          <button type="button" className="mb-btn block" onClick={() => setEditing("test")} data-testid="ai.test">
            <I name="i-beaker" />
            Try a test message
          </button>
        )}
        {!viewer && (anyOn || data.killedAt) && (
          <button type="button" className="fl-stop" onClick={() => void kill(!data.killedAt)} data-testid="ai.kill">
            <I name={data.killedAt ? "i-refresh" : "i-pause"} />
            {data.killedAt ? "Start AI sending again" : "Stop all AI sending"}
          </button>
        )}
        {dialog}
      </div>
    );
  }

  // ---------------------------------------------------------------------------
  // Desktop and web (mockup Home)
  // ---------------------------------------------------------------------------
  return (
    <div className={wrap} data-testid="ai-replies" data-state="ready" data-ai={band.state}>
      {notices}
      <section className="wa-band">
        <span className={`bi ${band.state === "on" ? "ok" : band.state === "stopped" ? "bad" : ""}`}>
          <I name="i-spark" />
        </span>
        <div className="bt">
          <b>
            AI Responder <span className={`au-pill ${band.pill.cls}`}>{band.pill.label}</span>
          </b>
          <small>{band.line}</small>
          {data.killedAt ? (
            <span className="wa-kill">Stopped {new Date(data.killedAt).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}</span>
          ) : (
            !anyOn &&
            !viewer && (
              <span className="wa-kill">
                <a className="au-lnk" {...pathLinkProps(aiSetupPath())} data-testid="ai.setup">
                  Open setup
                </a>
                Three steps, then it answers on its own
              </span>
            )
          )}
        </div>
        <div className="wa-accts">{switches}</div>
      </section>

      <section className="wa-band wa-rfacts" aria-label="Today">
        <div className="facts">
          {tiles.map((t) => (
            <div key={t.k} className="fact">
              <div className="k">{t.k}</div>
              <div className="v">
                {t.v} <small>today</small>
              </div>
            </div>
          ))}
          <div className="fact">{keyMeter}</div>
        </div>
      </section>

      <div className="wa-aigrid">
        <div className="wa-col">
          <section className="au-card p0" aria-label="Needs you">
            <div className="wa-qhead">
              <div className="sect-t">
                <h3>Needs you</h3>
                {data.counts.all > 0 && <span className="au-pill warn nodot">{data.counts.all}</span>}
                <a className="au-lnk" {...linkProps("workflows", "inbox")}>
                  Open inbox
                </a>
              </div>
              <div className="ibx-seg" role="tablist" aria-label="Show">
                {(
                  [
                    ["all", "All", data.counts.all],
                    ["waiting", "Waiting", data.counts.waiting],
                    ["handoff", "Handed off", data.counts.handoff],
                  ] as const
                ).map(([id, l, c]) => (
                  <button key={id} type="button" role="tab" aria-selected={filter === id} className={filter === id ? "on" : undefined} onClick={() => setFilter(id)}>
                    {l} {c}
                  </button>
                ))}
              </div>
            </div>
            {!queue.length && <p className="wa-qempty">{EMPTY_QUEUE}</p>}
            {queue.map((r) => (
              <div key={`${r.why}:${r.threadId}`} className="wa-qrow" data-testid="ai.queue.row">
                <Avatar contact={r.contact} size={32} />
                <span className="who">
                  <b>
                    <span>{who(r.contact)}</span>
                    {r.label && <Label label={r.label} />}
                    {r.paused && <span className="ibx-sc paused">Paused</span>}
                  </b>
                  <small>{queueNote(r, data.accounts)}</small>
                  {meta(r)}
                </span>
                <span className={`wa-why${r.why === "waiting" ? " wait" : ""}`} title={r.why === "waiting" ? undefined : (r.reason ?? undefined)}>
                  <I name={r.why === "waiting" ? "i-clock" : "i-hand"} />
                  <span>{r.why === "waiting" ? waitText(r.since, now) : r.reason}</span>
                </span>
                <span className="row">
                  <button type="button" className="ibx-btn" onClick={() => onOpenThread(r.threadId)}>
                    Open
                  </button>
                </span>
              </div>
            ))}
            <p className="wa-qfoot">Handed off: the AI passed it to you and stays out of that chat until you let it answer again. Waiting: nobody has answered for 30 minutes or more.</p>
          </section>

          <section className="au-card p0" aria-label="How it answers">
            <div className="wa-qhead">
              <div className="sect-t">
                <h3>How it answers</h3>
                <small>The same rules on every account</small>
              </div>
              <button type="button" className="ibx-btn" onClick={() => setEditing("answers")} data-testid="ai.edit.answers">
                {viewer ? "View" : "Edit"}
              </button>
            </div>
            {answerRows.map((r) => (
              <div key={r.k} className="wa-disc">
                <span className="ic">
                  <I name={r.icon} />
                </span>
                <span className="lt">
                  <b>{r.k}</b>
                  <small title={r.s}>{r.s}</small>
                </span>
                <span className="wa-dv">
                  {r.v}
                  {r.pill && <span className="au-pill warn nodot">{r.pill}</span>}
                </span>
              </div>
            ))}
          </section>
        </div>

        <aside className="wa-side">
          <section className="au-card" aria-label="Knowledge base">
            <div className="au-rowsb">
              <div className="sect-t">
                <h3>Knowledge base</h3>
                <small>What the AI knows</small>
              </div>
              <button type="button" className="ibx-btn" onClick={() => setQuery({ view: "knowledge" })} data-testid="ai.knowledge">
                Manage
              </button>
            </div>
            <p className="wa-cardp">
              {kn && <b>{plural(kn.total, "source")}</b>}
              Website read again daily.
            </p>
            {kn && kn.reading + kn.review > 0 && (
              <p className="wa-cardp">
                {kn.reading > 0 && <span className="au-pill info">{kn.reading} reading</span>}
                {kn.review > 0 && <span className="au-pill warn">{plural(kn.review, "needs a look", "need a look")}</span>}
              </p>
            )}
          </section>
          <section className="au-card" aria-label="Sent by AI">
            <div className="au-rowsb">
              <div className="sect-t">
                <h3>Sent by AI</h3>
                <small>{sentLine}</small>
              </div>
              <button type="button" className="ibx-btn" onClick={() => setQuery({ view: "sent" })} data-testid="ai.sent">
                Open
              </button>
            </div>
            <p className="wa-cardp">A thumbs-down teaches it the right answer.</p>
          </section>
          <section className="au-card p0" aria-label="Keys and the never reply list">
            {setRows.map((r) => (
              <div key={r.id} className="wa-disc">
                <span className="ic">
                  <I name={r.icon} />
                </span>
                <span className="lt">
                  <b>{r.b}</b>
                  <small title={r.s}>{r.s}</small>
                </span>
                <button type="button" className="ibx-btn ghost" onClick={() => setEditing(r.id)} data-testid={`ai.edit.${r.id}`}>
                  {viewer ? "View" : "Edit"}
                </button>
              </div>
            ))}
          </section>
        </aside>
      </div>
      {menu}
      {dialog}
    </div>
  );
}

// -----------------------------------------------------------------------------
// A Needs you row's actions (phone actions sheet; desktop uses Open)
// -----------------------------------------------------------------------------

function QueueMenu({ row, phone, viewer, onClose, onOpen, onAction }: { row: DmAiQueueRow; phone: boolean; viewer: boolean; onClose(): void; onOpen(): void; onAction(w: "done" | "resume" | "friend"): void }) {
  const name = who(row.contact);
  return (
    <Dialog
      phone={phone}
      title={name}
      sub={row.why === "waiting" ? `${waitText(row.since)} on ${channelName(row.platform)}` : `Handed off: ${row.reason}`}
      onClose={onClose}
      foot={<button type="button" className="mb-btn block" onClick={onClose}>Cancel</button>}
      testId="ai.queue.menu"
    >
      <div className="au-am">
        <button type="button" onClick={onOpen}>
          <I name="i-comment" />
          <span className="grow">Open the chat</span>
        </button>
        {!viewer && (
          <>
            <button type="button" onClick={() => onAction("done")}>
              <I name="i-check-circle" />
              <span className="grow">Mark as done</span>
            </button>
            {(row.why === "handoff" || row.aiOff) && (
              <button type="button" onClick={() => onAction("resume")}>
                <I name="i-spark" />
                <span className="grow">
                  Let the AI answer again<small>In this chat only</small>
                </span>
              </button>
            )}
            {!row.contact.tags.some((t) => t.toLowerCase() === "friend") && (
              <button type="button" onClick={() => onAction("friend")}>
                <I name="i-shield" />
                <span className="grow">
                  Tag as friend<small>The AI never replies to friends</small>
                </span>
              </button>
            )}
          </>
        )}
      </div>
    </Dialog>
  );
}

// -----------------------------------------------------------------------------
// How it answers: the Edit sheet (each account's voice, the links it may send,
// its daily cap, and the assistant line)
// -----------------------------------------------------------------------------

const fieldOf = (phone: boolean) => (labelText: string, body: ReactNode, help?: string) => (
  <div className={phone ? "mb-field" : "au-field"}>
    <span className={phone ? "mb-flab" : "flab"}>{labelText}</span>
    {body}
    {help && <span className="au-help">{help}</span>}
  </div>
);

export function AnswersDialog({
  phone,
  clientId,
  account,
  accounts,
  brand,
  viewer,
  onPick,
  onSaved,
  onClose,
}: {
  phone: boolean;
  clientId: string;
  account: ResponderAccount;
  accounts: ResponderAccount[];
  brand: DmAiBrandView | null;
  viewer: boolean;
  onPick(id: string): void;
  onSaved(): void;
  onClose(): void;
}) {
  const toast = useToast();
  const [voice, setVoice] = useState(account.settings.instructions);
  const [links, setLinks] = useState<DmAiLink[]>(account.settings.links);
  // Text while it is typed, so the field can be emptied on the way to a new number.
  const [cap, setCap] = useState(String(account.settings.dailyCap));
  // Messenger and TikTok only: drafts for a person to send, or sent on its own where the account can. Instagram gets this from Deploy.
  const wasAuto = account.settings.mode === "autopilot";
  const [auto, setAuto] = useState(wasAuto);
  // Another account picked: its own voice, links and cap. Not on every refresh, which would wipe what is being typed.
  useEffect(() => {
    setVoice(account.settings.instructions);
    setLinks(account.settings.links);
    setCap(String(account.settings.dailyCap));
    setAuto(wasAuto);
  }, [account.accountId]); // eslint-disable-line react-hooks/exhaustive-deps
  const setLink = (i: number, patch: Partial<DmAiLink>) => setLinks(links.map((x, k) => (k === i ? { ...x, ...patch } : x)));
  const [disclose, setDisclose] = useState(brand?.disclose ?? false);
  const [busy, setBusy] = useState(false);
  const field = fieldOf(phone);
  const name = acctLabel(account);
  const commit = async () => {
    const clean = linkRows(links);
    if (!clean) return toast.error("Each link needs a name and an https address.");
    const most = Number(cap);
    if (!Number.isInteger(most) || most < 1 || most > 500) return toast.error("Most replies a day is a whole number from 1 to 500.");
    // Only what changed goes up.
    const patch: DmAiSettingsPatch = {
      ...(voice !== account.settings.instructions ? { instructions: voice } : {}),
      ...(JSON.stringify(clean) !== JSON.stringify(account.settings.links.map((l) => ({ label: l.label, url: l.url }))) ? { links: clean } : {}),
      ...(most !== account.settings.dailyCap ? { dailyCap: most } : {}),
      ...(account.platform !== "instagram" && auto !== wasAuto ? { mode: auto ? "autopilot" : "drafts" } : {}),
    };
    setBusy(true);
    try {
      if (Object.keys(patch).length) await api.put(`/clients/${clientId}/dm/ai/${account.accountId}`, patch);
      if (brand && disclose !== brand.disclose) await api.put(`/clients/${clientId}/dm/ai/brand`, { disclose } satisfies DmAiBrandPatch);
      toast.success("Saved. The next reply uses it.");
      onSaved();
      onClose();
    } catch (e) {
      toast.fail("Could not save", e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      phone={phone}
      title="How it answers"
      sub="The voice of each account, the links it may send, and how a chat opens. The rest is the same everywhere."
      onClose={onClose}
      foot={
        viewer ? (
          <button type="button" className={phone ? "mb-btn block" : "au-hbtn"} onClick={onClose}>
            Close
          </button>
        ) : (
          <>
            <button type="button" className={phone ? "mb-btn ghost" : "au-hbtn"} onClick={onClose}>
              Cancel
            </button>
            <button type="button" className={phone ? "mb-btn pri" : "au-hbtn pri"} disabled={busy} onClick={() => void commit()} data-testid="ai.save">
              {busy ? "Saving..." : "Save"}
            </button>
          </>
        )
      }
      testId="ai.answers"
    >
      <div className="au-sheetform">
        {accounts.length > 1 &&
          field(
            "Account",
            <label className="au-select">
              <Pf p={PF_ID[account.platform]} size="xs" />
              <select value={account.accountId} onChange={(e) => onPick(e.target.value)} aria-label="Account">
                {accounts.map((a) => (
                  <option key={a.accountId} value={a.accountId}>
                    {selectLabel(a)}
                  </option>
                ))}
              </select>
              <I name="i-chev" className="chev" />
            </label>,
          )}
        {field(
          `How ${name} talks`,
          <textarea className={phone ? "mb-input au-text" : "au-text"} rows={phone ? 6 : 7} maxLength={4000} value={voice} disabled={viewer} onChange={(e) => setVoice(e.target.value)} placeholder="Short and friendly, the way this account writes. Facts come from the knowledge base and the website." aria-label={`How ${name} talks`} />,
          `${voice.length} / 4000. Each account keeps its own style.`,
        )}
        {field(
          "Links it can send",
          <div className="au-optlist">
            {!links.length && <p className="au-help">None yet. {name} sends only the links in the live sources.</p>}
            {links.map((l, i) => (
              <div key={i} className="wa-lnkrow">
                <input className={phone ? "mb-input" : "au-input"} value={l.label} maxLength={40} placeholder="Booking page" disabled={viewer} aria-label="Link name" onChange={(e) => setLink(i, { label: e.target.value })} />
                <input className={phone ? "mb-input mono" : "au-input mono"} value={l.url} maxLength={500} placeholder="https://" inputMode="url" disabled={viewer} aria-label="Link address" onChange={(e) => setLink(i, { url: e.target.value })} data-testid="ai.answers.link" />
                {!viewer && (
                  <button type="button" className="ibx-btn icon ghost" aria-label="Remove link" onClick={() => setLinks(links.filter((_, k) => k !== i))}>
                    <I name="i-x" />
                  </button>
                )}
              </div>
            ))}
            {!viewer && links.length < 5 && (
              <button type="button" className="au-lnk" onClick={() => setLinks([...links, { label: "", url: "https://" }])} data-testid="ai.answers.addlink">
                <I name="i-plus" />
                Add a link
              </button>
            )}
          </div>,
          "A reply keeps only these and the links in the live sources. Any other link is removed before it is sent.",
        )}
        {field(
          "Most replies a day",
          <input className={phone ? "mb-input" : "au-input"} type="number" inputMode="numeric" min={1} max={500} value={cap} disabled={viewer} onChange={(e) => setCap(e.target.value)} aria-label="Most replies a day" data-testid="ai.answers.cap" />,
          `Past this many on ${name} in a day, replies stay drafts for a person to send. ${account.sentToday} sent in the last 24 hours.`,
        )}
        <div className={phone ? "mb-card list au-optlist" : "au-optlist"}>
          {account.platform !== "instagram" && (
            <div className="au-optrow">
              <span className="lt">
                <b>Send replies on its own</b>
                <small>{account.canAutopilot ? "Off: it writes drafts, and a person sends each one" : `${name} cannot send on its own. It writes drafts, and a person sends each one`}</small>
              </span>
              <Switch on={auto && account.canAutopilot} label="Send replies on its own" disabled={viewer || !account.canAutopilot} onChange={setAuto} />
            </div>
          )}
          <div className="au-optrow">
            <span className="lt">
              <b>Open a chat with the assistant line</b>
              <small>Either way, it says so if someone asks whether it is a bot</small>
            </span>
            <Switch on={disclose} label="Open a chat with the assistant line" disabled={viewer || !brand} onChange={setDisclose} />
          </div>
        </div>
      </div>
    </Dialog>
  );
}

function NeverDialog({ phone, clientId, overview, viewer, onClose, onChanged }: { phone: boolean; clientId: string; overview: DmAiOverview; viewer: boolean; onClose(): void; onChanged(): void }) {
  const toast = useToast();
  const [q, setQ] = useState("");
  const [found, setFound] = useState<Array<{ id: string; displayName: string | null; handle: string | null; tags: string[]; platform: DmPlatform }>>([]);
  useEffect(() => {
    if (!q.trim()) return setFound([]);
    let live = true;
    const t = window.setTimeout(() => {
      api
        .get<{ contacts: typeof found }>(`/clients/${clientId}/dm/contacts?search=${encodeURIComponent(q.trim())}`)
        .then((r) => live && setFound(r.contacts.slice(0, 6)))
        .catch(() => live && setFound([]));
    }, 250);
    return () => {
      live = false;
      window.clearTimeout(t);
    };
  }, [q, clientId]);
  const run = async (p: Promise<unknown>, done: string) => {
    try {
      await p;
      toast.success(done);
      onChanged();
    } catch (e) {
      toast.fail("Could not change it", e);
    }
  };
  return (
    <Dialog phone={phone} title="Never auto-reply to" sub="Friends, family and partners. The AI stays quiet in these chats. Anyone tagged friend is skipped too." onClose={onClose} foot={<button type="button" className={phone ? "mb-btn block" : "au-hbtn"} onClick={onClose}>Done</button>} testId="ai.never">
      <div className="au-sheetform">
        <div className="au-optlist">
          {!overview.never.list.length && <p className="au-help">Nobody yet.</p>}
          {overview.never.list.map((p) => (
            <div key={`${p.via}:${p.contactId}`} className="wa-ff">
              <span className={`ibx-av s32 ${tone(p.contactId)}`}>{p.name.slice(0, 1).toUpperCase()}</span>
              <span className="grow">
                <b>{p.name}</b>
                <small>{[p.platform === "facebook" ? "Messenger" : p.handle ? `@${p.handle}` : channelName(p.platform), p.note].filter(Boolean).join(", ")}</small>
              </span>
              <span className="wa-tag">{p.via === "friend" ? "friend" : "AI off"}</span>
              {!viewer && (
                <button
                  type="button"
                  className="ibx-btn icon ghost"
                  aria-label={`Let the AI answer ${p.name} again`}
                  onClick={() =>
                    void run(
                      p.via === "off" && p.threadId
                        ? api.post(`/clients/${clientId}/dm/threads/${p.threadId}/ai`, { off: false })
                        : api.patch(`/clients/${clientId}/dm/contacts/${p.contactId}`, { tags: p.tags.filter((t) => t.toLowerCase() !== "friend") }),
                      `The AI can answer ${p.name} again.`,
                    )
                  }
                >
                  <I name="i-x" />
                </button>
              )}
            </div>
          ))}
        </div>
        {!viewer && (
          <div className={phone ? "mb-field" : "au-field"}>
            <span className={phone ? "mb-flab" : "flab"}>Add person</span>
            <label className="ibx-input round">
              <I name="i-search" />
              <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search contacts" aria-label="Search contacts" />
            </label>
            {found.map((c) => (
              <button
                key={c.id}
                type="button"
                className="au-opt"
                onClick={() => void run(api.patch(`/clients/${clientId}/dm/contacts/${c.id}`, { tags: [...new Set([...c.tags, "friend"])] }).then(() => setQ("")), `${who(c)} is tagged friend. The AI never replies to them.`)}
              >
                <Pf p={PF_ID[c.platform]} size="xs" />
                <span className="lt">
                  <b>{who(c)}</b>
                  <small>{c.handle ? `@${c.handle}` : channelName(c.platform)}</small>
                </span>
              </button>
            ))}
          </div>
        )}
      </div>
    </Dialog>
  );
}

// -----------------------------------------------------------------------------
// Live sources: the brand's read-only data, the contact email, the
// automated-assistant line and its own Claude key (keys are write-only)
// -----------------------------------------------------------------------------

/** A saved key is never shown, only its last 4. v: undefined keeps it, null removes it, text replaces it. */
function KeyField({ phone, saved, last4, v, set, viewer, label, placeholder }: { phone: boolean; saved: boolean; last4: string | null; v: string | null | undefined; set(v: string | null | undefined): void; viewer: boolean; label: string; placeholder: string }) {
  if (saved && v === undefined) {
    return (
      <div className="wa-keyrow">
        <span className="grow">Saved, ends in {last4}</span>
        {!viewer && (
          <>
            <button type="button" className="au-lnk" onClick={() => set("")}>
              Replace
            </button>
            <button type="button" className="au-lnk" onClick={() => set(null)}>
              Remove
            </button>
          </>
        )}
      </div>
    );
  }
  if (v === null) {
    return (
      <div className="wa-keyrow">
        <span className="grow">Removed when you save</span>
        <button type="button" className="au-lnk" onClick={() => set(undefined)}>
          Undo
        </button>
      </div>
    );
  }
  return (
    <div className="wa-keyrow">
      <input className={phone ? "mb-input mono grow" : "au-input mono grow"} type="password" autoComplete="new-password" spellCheck={false} value={v ?? ""} maxLength={500} placeholder={placeholder} disabled={viewer} aria-label={label} onChange={(e) => set(e.target.value)} />
      {saved && (
        <button type="button" className="au-lnk" onClick={() => set(undefined)}>
          Cancel
        </button>
      )}
    </div>
  );
}

/** The Live sources fields by their API names, for a message that says which one is wrong. */
const FIELD_NAMES: Record<string, string> = {
  sources: "Source address",
  sourceHeader: "Header name",
  sourceKey: "Source key",
  contactEmail: "Contact email",
  discloseText: "Assistant line",
  anthropicKey: "Claude API key",
  backupKey: "Backup Claude API key",
};

export function SourcesDialog({
  phone,
  clientId,
  brandName,
  brand,
  viewer,
  checked,
  onSaved,
  onClose,
}: {
  phone: boolean;
  clientId: string;
  brandName: string;
  brand: DmAiBrandView;
  viewer: boolean;
  /** What a check just found (the setup's own read), so the sheet opens on why a row is red. */
  checked?: SourceCheck[] | null;
  onSaved(b: DmAiBrandView): void;
  onClose(): void;
}) {
  const toast = useToast();
  const [sources, setSources] = useState<DmAiSource[]>(brand.sources);
  const [header, setHeader] = useState(brand.sourceHeader);
  const [sourceKey, setSourceKey] = useState<string | null | undefined>(undefined);
  const [email, setEmail] = useState(brand.contactEmail ?? "");
  const [disclose, setDisclose] = useState(brand.disclose);
  const [discloseText, setDiscloseText] = useState(brand.discloseText);
  const [claudeKey, setClaudeKey] = useState<string | null | undefined>(undefined);
  const [backupKey, setBackupKey] = useState<string | null | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [checking, setChecking] = useState(false);
  const [checks, setChecks] = useState<SourceCheck[] | null>(checked ?? null);
  const field = fieldOf(phone);
  const alertAt = sources.findIndex((x) => x.kind === "alert");
  const setSource = (i: number, patch: Partial<DmAiSource>) => setSources(sources.map((x, k) => (k === i ? { ...x, ...patch } : x)));
  const keyPatch = (v: string | null | undefined) => (v === null ? null : v?.trim() || undefined);

  // Only what changed goes up; a key goes up only when typed or removed.
  const commit = async () => {
    const next: DmAiBrandPatch = {
      sources: sources.map((x) => ({ kind: x.kind, url: x.url.trim(), ...(x.kind === "alert" && x.to?.trim() ? { to: usPhone(x.to) ?? x.to } : {}) })).filter((x) => x.url && x.url !== "https://"),
      sourceHeader: header.trim() || "Authorization",
      sourceKey: keyPatch(sourceKey),
      contactEmail: email.trim() || null,
      disclose,
      discloseText: discloseText.trim(),
      anthropicKey: keyPatch(claudeKey),
      backupKey: keyPatch(backupKey),
    };
    const was: Record<string, unknown> = { sources: brand.sources, sourceHeader: brand.sourceHeader, contactEmail: brand.contactEmail, disclose: brand.disclose, discloseText: brand.discloseText };
    const patch = Object.fromEntries(Object.entries(next).filter(([k, v]) => v !== undefined && JSON.stringify(v) !== JSON.stringify(was[k])));
    if (!Object.keys(patch).length) return onClose();
    // The server's own rules, checked here so the message names the field.
    const valid = dmAiBrandPatchSchema.safeParse(patch);
    if (!valid.success) {
      const issue = valid.error.issues[0]!;
      return toast.fail("Could not save", new Error(`${FIELD_NAMES[String(issue.path[0])] ?? "A field"}: ${issue.message}`));
    }
    setBusy(true);
    try {
      const r = await api.put<{ brand: DmAiBrandView }>(`/clients/${clientId}/dm/ai/brand`, patch);
      onSaved(r.brand);
      if (brand.hasSourceKey && !r.brand.hasSourceKey && patch.sourceKey === undefined) {
        toast.success("Live sources saved. A source is on a new site, so the source key was removed: paste it again to send it there.");
      } else toast.success("Live sources saved. The next reply uses them.");
      setBusy(false);
      onClose();
    } catch (e) {
      toast.fail("Could not save", e);
      setBusy(false);
    }
  };
  const check = async () => {
    setChecking(true);
    try {
      setChecks((await aiResponder.checkSources(clientId, true)).results);
    } catch (e) {
      toast.fail("Could not check the sources and keys", e);
    } finally {
      setChecking(false);
    }
  };

  return (
    <Dialog
      phone={phone}
      title="Live sources"
      sub={`${brandName}, every account. Read-only data the AI checks before it answers.`}
      onClose={onClose}
      foot={
        viewer ? (
          <button type="button" className={phone ? "mb-btn block" : "au-hbtn"} onClick={onClose}>
            Close
          </button>
        ) : (
          <>
            <button type="button" className={phone ? "mb-btn ghost" : "au-hbtn"} onClick={onClose}>
              Cancel
            </button>
            <button type="button" className={phone ? "mb-btn pri" : "au-hbtn pri"} disabled={busy} onClick={() => void commit()} data-testid="ai.save">
              {busy ? "Saving..." : "Save"}
            </button>
          </>
        )
      }
      testId="ai.sources"
    >
      <div className="au-sheetform wa-srcform">
        {field(
          "Sources",
          <div className="au-optlist">
            {!sources.length && <p className="au-help">None yet. The AI answers from the notes only.</p>}
            {sources.map((x, i) => (
              <div key={i} className="wa-lnkrow src">
                <label className="au-select">
                  <select value={x.kind} disabled={viewer} aria-label="What it holds" onChange={(e) => setSource(i, { kind: e.target.value as DmAiSource["kind"] })}>
                    {DM_AI_SOURCE_KINDS.map((k) => (
                      <option key={k} value={k}>
                        {DM_AI_SOURCE_INFO[k].label}
                      </option>
                    ))}
                  </select>
                  <I name="i-chev" className="chev" />
                </label>
                <input className={phone ? "mb-input mono" : "au-input mono"} value={x.url} maxLength={500} placeholder="https://" inputMode="url" disabled={viewer} aria-label="Source address" onChange={(e) => setSource(i, { url: e.target.value })} />
                {!viewer && (
                  <button type="button" className="ibx-btn icon ghost" aria-label="Remove source" onClick={() => setSources(sources.filter((_, k) => k !== i))}>
                    <I name="i-x" />
                  </button>
                )}
              </div>
            ))}
            {!viewer && sources.length < 10 && (
              <button type="button" className="au-lnk" onClick={() => setSources([...sources, { kind: DM_AI_SOURCE_KINDS.find((k) => !sources.some((y) => y.kind === k)) ?? "page", url: "https://" }])}>
                <I name="i-plus" />
                Add source
              </button>
            )}
          </div>,
          "Read once a minute at most. Links inside them are the only extra links a reply may send.",
        )}
        {alertAt >= 0 &&
          field(
            "Text alerts go to",
            <input className={phone ? "mb-input" : "au-input"} type="tel" inputMode="tel" autoComplete="off" value={sources[alertAt]!.to ?? ""} maxLength={40} placeholder="(561) 555-0100" disabled={viewer} aria-label="Text alerts go to" onChange={(e) => setSource(alertAt, { to: e.target.value })} data-testid="ai.alert-to" />,
            "A US number. It gets a text when a chat needs a person. Empty uses the number saved on the website.",
          )}
        {field(
          "Source key",
          <>
            <input className={phone ? "mb-input mono" : "au-input mono"} value={header} maxLength={60} placeholder="Authorization" disabled={viewer} aria-label="Header name" onChange={(e) => setHeader(e.target.value)} />
            <KeyField phone={phone} saved={brand.hasSourceKey} last4={brand.sourceKeyLast4} v={sourceKey} set={setSourceKey} viewer={viewer} label="Source key" placeholder="Paste the key" />
          </>,
          "Sent in this header with every read. Authorization sends it as Bearer.",
        )}
        {field(
          "Contact email",
          <input className={phone ? "mb-input" : "au-input"} type="email" inputMode="email" value={email} maxLength={200} placeholder="name@example.com" disabled={viewer} aria-label="Contact email" onChange={(e) => setEmail(e.target.value)} />,
          "Shared when someone asks how to email.",
        )}
        <div className={phone ? "mb-card list au-optlist" : "au-optlist"}>
          <div className="au-optrow">
            <span className="lt">
              <b>Say it is an automated assistant at the start of a chat</b>
              <small>And again after a person took over</small>
            </span>
            <Switch on={disclose} label="Say it is an automated assistant at the start of a chat" disabled={viewer} onChange={setDisclose} />
          </div>
        </div>
        {field(
          "What it says",
          <input className={phone ? "mb-input" : "au-input"} value={discloseText} maxLength={300} placeholder={dmAiDisclosureText(brandName, "")} disabled={viewer || !disclose} aria-label="What it says" onChange={(e) => setDiscloseText(e.target.value)} />,
          "Required in California and Germany, recommended everywhere.",
        )}
        {field(
          "Claude API key for this brand",
          <KeyField phone={phone} saved={brand.hasAnthropicKey} last4={brand.anthropicKeyLast4} v={claudeKey} set={setClaudeKey} viewer={viewer} label="Claude API key for this brand" placeholder="sk-ant-..." />,
          "Replies for this brand are written on this key. Empty uses the agency key.",
        )}
        {field(
          "Backup Claude API key",
          <KeyField phone={phone} saved={brand.hasBackupKey} last4={brand.backupKeyLast4} v={backupKey} set={setBackupKey} viewer={viewer} label="Backup Claude API key" placeholder="sk-ant-..." />,
          "Takes over by itself when the first key runs out of credit, and hands back once that one works again. Use a key from another Claude Console account: keys of one account share its credit.",
        )}
        {!viewer && (
          <div className="wa-check">
            <button type="button" className={phone ? "mb-btn" : "au-hbtn"} disabled={checking || !(brand.sources.length || brand.hasAnthropicKey || brand.hasBackupKey)} onClick={() => void check()} data-testid="ai.sources.check">
              <I name="i-refresh" />
              {checking ? "Checking..." : "Check sources and keys"}
            </button>
            <span className="au-help">Reads the saved sources now, tries the address for text alerts and asks Claude for one word on each saved key. No text is sent. Save first to check new ones.</span>
            {checks?.map((r, i) => (
              <p key={i} className={`wa-okline ${r.ok ? "ok" : "bad"}`}>
                <I name={r.ok ? "i-check-circle" : "i-alert"} />
                {/* Not good: the server's own reason, for a source and for the address for text alerts alike. */}
                <span>
                  {r.label}: {r.ok ? (r.kind === "alert" ? "Tested. A handoff sends a text" : r.count === null ? "OK" : `OK, ${r.count} ${r.count === 1 ? "item" : "items"}`) : r.error || "It did not answer"}
                </span>
              </p>
            ))}
          </div>
        )}
      </div>
    </Dialog>
  );
}

/** What the AI would do with a message, in words. */
const ACTION_TEXT: Record<string, string> = { reply: "Reply", handoff: "Hand off to your team", thanks: "A short thanks", ignore: "No reply", stop: "No reply needed" };

function TestDialog({ phone, clientId, account, accounts, onPick, onClose, toast }: { phone: boolean; clientId: string; account: ResponderAccount; accounts: ResponderAccount[]; onPick(id: string): void; onClose(): void; toast: ReturnType<typeof useToast> }) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [out, setOut] = useState<TestResult | null>(null);
  const ask = async () => {
    if (!text.trim()) return;
    setBusy(true);
    setOut(null);
    try {
      setOut(await aiResponder.test(clientId, { accountId: account.accountId, text: text.trim() }));
    } catch (e) {
      // The server's sentence says what went wrong with the key or the model: it stands alone.
      const said = saidBy(e);
      if (said) toast.error(said);
      else toast.fail("Could not ask the AI", e);
    } finally {
      setBusy(false);
    }
  };
  const bubbles = out?.bubbles ?? [];
  return (
    <Dialog
      phone={phone}
      title="Try a test message"
      sub="What the AI would answer on this account, its label, and what it read. Nothing is sent."
      onClose={onClose}
      foot={
        <>
          <button type="button" className={phone ? "mb-btn ghost" : "au-hbtn"} onClick={onClose}>
            Close
          </button>
          <button type="button" className={phone ? "mb-btn pri" : "au-hbtn pri"} disabled={busy || !text.trim()} onClick={() => void ask()} data-testid="ai.test.ask">
            {busy ? "Writing..." : "Ask the AI"}
          </button>
        </>
      }
      testId="ai.test-dialog"
    >
      <div className="au-sheetform wa-test">
        {accounts.length > 1 && (
          <label className="au-select">
            <Pf p={PF_ID[account.platform]} size="xs" />
            <select value={account.accountId} onChange={(e) => onPick(e.target.value)} aria-label="Account">
              {accounts.map((a) => (
                <option key={a.accountId} value={a.accountId}>
                  {selectLabel(a)}
                </option>
              ))}
            </select>
            <I name="i-chev" className="chev" />
          </label>
        )}
        <textarea className={phone ? "mb-input au-text" : "au-text"} rows={3} maxLength={1000} value={text} onChange={(e) => setText(e.target.value)} placeholder="Hi! Is anything free this weekend?" aria-label="Their message" />
        {out && (
          <>
            {bubbles.map((b, i) => (
              <div key={i} className="au-dmcard">
                <p>{b}</p>
              </div>
            ))}
            {out.action !== "reply" && out.action !== "thanks" && (
              <p className="au-help warn">
                {out.optOut ? "Opted out: the AI stays quiet in this chat" : out.action === "handoff" ? (out.rule ? `A handoff rule matched: ${out.reason}` : `It would hand this to your team: ${out.reason}`) : out.reason || "No reply needed"}
              </p>
            )}
            <div className="wa-tres" data-testid="ai.test.result">
              <div className="wa-kvr">
                <span className="k">Label</span>
                <span className="v">{out.label ? <Label label={out.label} /> : "No label"}</span>
              </div>
              <div className="wa-kvr">
                <span className="k">Action</span>
                <span className="v">
                  {out.optOut ? "Stays quiet" : (ACTION_TEXT[out.action] ?? out.action)}
                  {out.react ? `, and reacts ${out.react} to their message` : ""}
                  {out.asked ? ". It asked something, so follow-ups would go out" : ""}
                </span>
              </div>
              <div className="wa-kvr">
                <span className="k">What it read</span>
                <span className="v">
                  {out.used?.length
                    ? out.used.map((u, i) => (
                        <span key={i} className="wa-tag">
                          {u.kind === "live" ? "Live" : "Stored"}: {u.name}
                        </span>
                      ))
                    : out.sources
                      ? `Live sources: ${out.sources.filter((x) => x.ok).length} of ${out.sources.length} read`
                      : "Nothing"}
                </span>
              </div>
            </div>
          </>
        )}
      </div>
    </Dialog>
  );
}
