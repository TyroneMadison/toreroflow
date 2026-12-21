import { useCallback, useEffect, useState, type ReactNode } from "react";
import { DM_AI_FOLLOW_MS, DM_AI_REPLY_WAIT_MS, type DmAiSettingsPatch } from "@toreroflow/core";
import { startInstagramConnect } from "../DmConnect";
import { useToast } from "../Toasts";
import { api, ApiError, type ClientSummary } from "../../lib/api";
import { useIsPhone } from "../../lib/phone";
import { usePageHead } from "../../lib/pageHead";
import { usePhoneBar } from "../../lib/phoneBar";
import { AI_SETUP, currentRoute, navigate, setQuery, useRoute } from "../../lib/routes";
import { assistantLineNote, deployHint, deployRefusal, failedTests, FOLLOW_SHORT, FOLLOW_TEXT, missedLink, pickNote, noRoute, plural, REPLY_WAIT_TEXT, setupChecks, sourceProbe, type SetupCheck } from "../../lib/aiMetrics";
import { aiResponder, refusalOf, refusalText, type ResponderAccount, type ResponderOverview, type SourceCheck, type TestRun } from "../../lib/aiResponder";
import { useAppState } from "../../state/AppState";
import { CouldNotLoad, I, Skeleton } from "../automations/parts";
import AiKnowledge from "./AiKnowledge";
import { AccountSwitch, AnswersDialog, SourcesDialog } from "./AiReplies";
import "./areas.css";

/**
 * The AI Responder's setup, three steps at
 * /create/workflows/automations/ai-responder?step=1..3 (mockups Main,
 * PhoneKnowledge and PhoneSetup): what it knows, where it answers, then
 * Deploy. Nothing is switched on here until Deploy: the account switches only
 * pick, and the deploy route makes every check again on the server. The Deploy
 * button is grey until the list is green and the old-bot box is ticked, green
 * when it can go, and reads Deployed once it is live. Viewers read only.
 */

const RETRY_MS = 15_000;
const POLL_MS = 30_000;
/** Connected through the Instagram login: the only kind of account Deploy turns on. */
const isNative = (a: ResponderAccount) => a.native ?? a.canAutopilot;

export default function AiResponderSetup({ client }: { client: ClientSummary }) {
  const isPhone = useIsPhone();
  const toast = useToast();
  const { user } = useAppState();
  const viewer = user?.role === "viewer";
  const route = useRoute();
  const step = Math.min(3, Math.max(1, Math.round(Number(route.step)) || 1));
  const setStep = (n: number) => setQuery({ step: String(n) });
  const [data, setData] = useState<ResponderOverview | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [lastLoaded, setLastLoaded] = useState<Date | null>(null);
  /** The accounts switched on in step 2. null until the overview says which are already live. */
  const [picked, setPicked] = useState<string[] | null>(null);
  const [botOff, setBotOff] = useState(false);
  const [run, setRun] = useState<TestRun | null>(null);
  /** "deploy", "tests", or the account being switched off. */
  const [busy, setBusy] = useState<string | null>(null);
  const [refused, setRefused] = useState<string | null>(null);
  const [keys, setKeys] = useState(false);
  /** The account whose "How it answers" sheet is open ("" is the first one). null: closed. */
  const [answers, setAnswers] = useState<string | null>(null);
  /** What the server found just now: each live source read, and the address for text alerts tried. null: not checked yet. */
  const [probed, setProbed] = useState<SourceCheck[] | null>(null);
  const [probe, setProbe] = useState(0);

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
  // Sources finish reading and keys get saved while this page is open, so the list stays fresh.
  useEffect(() => {
    const t = window.setInterval(() => document.visibilityState === "visible" && void load(), data ? POLL_MS : RETRY_MS);
    return () => window.clearInterval(t);
  }, [load, data]);
  useEffect(() => {
    if (data) setPicked((p) => p ?? data.accounts.filter((a) => a.platform === "instagram" && a.settings.enabled).map((a) => a.accountId));
  }, [data]);
  // Deploy reads every live source again and tries the address for text alerts, and refuses when one does not
  // answer. The same check here, on step 3 and after the keys change, so the Website key and Text alerts rows
  // are red before the press and not after it.
  const brand = data?.brand ?? null;
  const canProbe = step === 3 && !viewer && !!brand && (brand.sources.some((x) => (x.kind as string) === "alert") || (brand.hasSourceKey && brand.sources.length > 0));
  const srcSig = brand ? JSON.stringify([brand.sourceKeyLast4, brand.sources]) : "";
  useEffect(() => {
    if (!canProbe) return;
    let on = true;
    aiResponder
      .checkSources(client.id)
      .then((r) => on && setProbed(Array.isArray(r?.results) ? r.results : null))
      .catch(() => on && setProbed(null));
    return () => {
      on = false;
    };
  }, [canProbe, srcSig, probe, client.id]);
  // The alert row is not a source that is down for reading: it drives the Text alerts row.
  const found = probed ? sourceProbe(probed) : null;
  // ?step belongs to this page: it goes when the page does.
  useEffect(
    () => () => {
      if (currentRoute().item !== AI_SETUP) setQuery({ step: null });
    },
    [],
  );

  const leave = () => navigate("workflows", "ai-replies");
  const all = data?.accounts ?? [];
  const ig = all.filter((a) => a.platform === "instagram");
  const chosen = picked ?? [];
  const liveIds = ig.filter((a) => a.settings.enabled).map((a) => a.accountId);
  const live = liveIds.length > 0 && chosen.length > 0 && chosen.every((id) => liveIds.includes(id));
  const kn = data?.responder?.knowledge ?? null;
  const tests = run ?? data?.responder?.tests ?? null;
  const checks = setupChecks({
    brand: data?.brand ?? null,
    accounts: ig.map((a) => ({ accountId: a.accountId, handle: a.handle, native: isNative(a) })),
    picked: chosen,
    knowledge: kn,
    tests,
    down: found?.down,
    alert: found?.alert,
  });
  const ready = !live && chosen.length > 0 && botOff && checks.every((c) => c.ok);
  const hint = deployHint(checks, chosen.length, botOff, live);
  const cap = ig[0]?.settings.dailyCap ?? 50;

  // On is only a pick until Deploy. Off for an account that is already live is off now: stopping never waits.
  const pick = async (a: ResponderAccount, on: boolean) => {
    setRefused(null);
    if (on) return setPicked([...chosen, a.accountId]);
    setPicked(chosen.filter((id) => id !== a.accountId));
    if (!a.settings.enabled) return;
    setBusy(a.accountId);
    try {
      await api.put(`/clients/${client.id}/dm/ai/${a.accountId}`, { enabled: false } satisfies DmAiSettingsPatch);
      toast.success(`AI Responder is off for @${a.handle}. Chats there wait for a person.`);
      await load();
    } catch (e) {
      setPicked((p) => [...(p ?? []), a.accountId]);
      toast.fail("Could not turn it off", e);
    } finally {
      setBusy(null);
    }
  };
  const deploy = async () => {
    setBusy("deploy");
    setRefused(null);
    try {
      await aiResponder.deploy(client.id, { accountIds: chosen, botOff });
      toast.success(`AI Responder is on for ${plural(chosen.length, "account")}. It answers new DMs now.`);
      await load();
    } catch (e) {
      const reason = refusalOf(e);
      if (e instanceof ApiError && e.status === 400 && reason) {
        // The server's own sentence: it names the source, the account or the tests that stopped it.
        setRefused(deployRefusal(reason, refusalText(e)));
        // A source or the address for text alerts stopped it: check again, so its row turns red with the reason.
        if (reason === "needs_source_key" || reason === "needs_alert") setProbe((n) => n + 1);
      } else if (noRoute(e)) setRefused("This server cannot deploy the AI Responder yet. Nothing was switched on.");
      else toast.fail("Could not deploy", e);
    } finally {
      setBusy(null);
    }
  };
  const runTests = async () => {
    setBusy("tests");
    try {
      setRun(await aiResponder.runTests(client.id));
      await load();
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) toast.info("The test messages are already running. Give them a minute.");
      else if (noRoute(e)) toast.error("This server cannot run the test messages yet.");
      else toast.fail("Could not run the test messages", e);
    } finally {
      setBusy(null);
    }
  };

  usePageHead(
    isPhone
      ? { title: "Set up the AI Responder", crumb: "AI Responder" }
      : { title: "Set up the AI Responder", crumb: "AI Responder", sub: "Three steps: what it knows, where it answers, then deploy. Nothing is sent until you deploy." },
  );
  usePhoneBar(isPhone ? { title: "AI Responder", back: () => (step > 1 ? setStep(step - 1) : leave()), action: <span className="small muted">Step {step} of 3</span> } : null);

  const wrap = isPhone ? "ibx-wrap ph au wa" : "ibx-wrap au wa";
  if (!data) {
    return (
      <div className={wrap} data-testid="ai-setup" data-state={err ? "error" : "loading"}>
        {err ? <CouldNotLoad phone={isPhone} lastLoaded={lastLoaded} onRetry={() => void load()} what="the AI Responder" /> : <Skeleton phone={isPhone} label="Loading the AI Responder" />}
      </div>
    );
  }

  const head = (title: ReactNode, text: string) => (
    <div className="wa-stt">
      <h3>{title}</h3>
      <p>{text}</p>
    </div>
  );
  const tiles = [
    { k: "Reply wait", pk: "Reply wait", v: REPLY_WAIT_TEXT, s: "Before every reply", pv: String(DM_AI_REPLY_WAIT_MS / 1000), ps: "seconds" },
    { k: "Follow-ups, then it stops", pk: "Follow-ups", v: FOLLOW_SHORT, s: "Only after it asked something", pv: String(DM_AI_FOLLOW_MS.length + 1), ps: FOLLOW_SHORT },
    { k: "Hours", pk: "Hours", v: "Any hour", s: "Replies and follow-ups", pv: "Any", ps: "day and night" },
  ];

  const stepKnowledge = (
    <>
      {/* Q22: one person keeps the knowledge base, and the step says so (a viewer cannot change it at all). */}
      {head("What should it know?", `Files, links and the website it reads. It answers from these, and from the live website for anything that changes.${viewer ? "" : " Only you can change the knowledge base."}`)}
      {/* The same adders and list as the knowledge base page. A change refreshes the checklist's count. */}
      <AiKnowledge key={client.id} client={client} viewer={viewer} embedded onChanged={() => void load()} />
      <div className={isPhone ? "au-slim info" : "au-notice info"}>
        <I name="i-info" />
        <span className="grow">Live from the website, never stored: availability, rates, deposits and promo codes.</span>
      </div>
    </>
  );

  const stepAccounts = (
    <>
      {head("Where should it answer?", isPhone ? "DMs and story replies. No comments yet." : "Slide an account on. It answers Instagram DMs and story replies there.")}
      <div className="wa-swlist">
        {ig.map((a) => {
          const on = chosen.includes(a.accountId);
          const native = isNative(a);
          return (
            <AccountSwitch
              key={a.accountId}
              account={a}
              on={on}
              note={pickNote({ native, enabled: a.settings.enabled }, on)}
              busy={busy === a.accountId}
              // Not connected through Instagram: it cannot be picked, because Deploy would refuse every account with it.
              disabled={viewer || busy === "deploy" || (!native && !on)}
              onChange={(v) => void pick(a, v)}
              testId="ai.setup.account"
            />
          );
        })}
        {/* Deploy is for Instagram. Messenger and TikTok show as they are, and are switched on the AI Responder page. */}
        {all
          .filter((a) => a.platform !== "instagram")
          .map((a) => (
            <AccountSwitch key={a.accountId} account={a} on={a.settings.enabled} note="Not part of Deploy. Switch it on the AI Responder page" disabled onChange={() => undefined} testId="ai.setup.account.later" />
          ))}
      </div>
      {ig
        .filter((a) => !isNative(a))
        .map((a) => (
          <div key={a.accountId} className={isPhone ? "au-slim warn" : "au-notice warn"} data-testid="ai.setup.connect">
            <I name="i-alert" />
            <span className="grow">@{a.handle} is not connected through Instagram yet, so it cannot answer on its own.</span>
            {!viewer && (
              <button type="button" className={isPhone ? "mb-btn sm" : "ibx-btn"} onClick={() => void startInstagramConnect(a.accountId, toast)}>
                Connect Instagram
              </button>
            )}
          </div>
        ))}
      {!ig.length && <p className="au-help warn">No Instagram account is connected yet. Connect one in Connected Accounts first.</p>}
      {isPhone ? (
        <div className="au-mstats wa-mst">
          {tiles.map((t) => (
            <div key={t.k}>
              <div className="k">{t.pk}</div>
              <div className="v">{t.pv}</div>
              <small>{t.ps}</small>
            </div>
          ))}
        </div>
      ) : (
        <div className="wa-wk">
          {tiles.map((t) => (
            <div key={t.k}>
              <div className="k">{t.k}</div>
              <div className="v">{t.v}</div>
              <div className="k">{t.s}</div>
            </div>
          ))}
        </div>
      )}
      <p className="au-help">DMs and story replies only. Up to {cap} automatic replies per account per day.</p>
    </>
  );

  // What a row that is not green offers. The tests can always be run again, and the Website key row
  // keeps its button when green: a saved key can still be the wrong one.
  const action = (c: SetupCheck) => {
    if (viewer || live) return null;
    const btn = isPhone ? "mb-btn sm" : "ibx-btn";
    if (c.id === "tests") {
      return (
        <button type="button" className={btn} disabled={busy === "tests"} onClick={() => void runTests()} data-testid="ai.setup.tests">
          {busy === "tests" ? "Running..." : tests ? "Run again" : "Run the tests"}
        </button>
      );
    }
    if (c.ok && c.id !== "source") return null;
    if (c.id === "accounts" || c.id === "knowledge") {
      return (
        <button type="button" className={btn} onClick={() => setStep(c.id === "accounts" ? 2 : 1)}>
          {c.id === "accounts" ? "Pick accounts" : "Add sources"}
        </button>
      );
    }
    return (
      <button type="button" className={btn} onClick={() => setKeys(true)} data-testid={`ai.setup.fix.${c.id}`}>
        {isPhone ? (c.ok ? "Edit" : "Add it") : "Keys and live sources"}
      </button>
    );
  };
  // A run that stopped says why once (below), so the rows that only repeat that sentence are not listed.
  const failed = failedTests(tests);

  const stepDeploy = (
    <>
      {head(
        live ? (
          <>
            AI Responder is on <span className="au-pill ok">LIVE</span>
          </>
        ) : (
          "Ready to deploy"
        ),
        live ? "It is answering new DMs now, and anyone still waiting from the last 24 hours." : "One last check, then it starts answering on its own.",
      )}
      <div className="wa-chk" role="list" aria-label="Before it goes live">
        {checks.map((c) => (
          <div key={c.id} role="listitem" className={`wa-chkrow${c.ok ? " ok" : ""}`} data-testid={`ai.setup.check.${c.id}`} data-ok={c.ok}>
            <span className="st">
              <I name={c.ok ? "i-check" : "i-alert"} />
            </span>
            <span className="lt">
              <b>{c.label}</b>
              <small>{c.note}</small>
              {/* The tests run with the brand's saved assistant line, so its state is said beside them. Deploy does not refuse for it. */}
              {c.id === "tests" && data.brand && <small data-testid="ai.setup.line">{assistantLineNote(data.brand.disclose)}</small>}
            </span>
            {action(c)}
          </div>
        ))}
      </div>
      {tests?.stopped && (
        <p className="wa-okline bad" role="alert" data-testid="ai.setup.stopped">
          <I name="i-alert" />
          <span>{tests.stopped}</span>
        </p>
      )}
      {/* The test's name, then the server's own sentence as it comes. */}
      {failed.slice(0, 5).map((r) => (
        <p key={r.id} className="wa-okline bad" data-testid="ai.setup.failed">
          <I name="i-alert" />
          <span>
            <b>{r.name}</b>
            <br />
            {r.why ?? "It did not pass."}
          </span>
        </p>
      ))}
      {failed.length > 5 && <p className="au-help">And {plural(failed.length - 5, "more test")} did not pass.</p>}
      {failed.some((r) => missedLink(r)) && (
        <div className={isPhone ? "au-slim info" : "au-notice info wa-note"} data-testid="ai.setup.linkhint">
          <I name="i-info" />
          <span className="grow">A reply keeps only the links saved for its account and the ones in the live sources. Save the missing link on each account, then run the tests again.</span>
          {!viewer && (
            <button type="button" className={isPhone ? "mb-btn sm" : "ibx-btn"} onClick={() => setAnswers("")} data-testid="ai.setup.links">
              Allowed links
            </button>
          )}
        </div>
      )}
      <button type="button" role="checkbox" aria-checked={botOff || live} className="au-check wa-tick" disabled={viewer || live} onClick={() => setBotOff((v) => !v)} data-testid="ai.setup.botoff">
        <span className="box">{(botOff || live) && <I name="i-check" />}</span>
        <span className="lt">
          <b>The old keyword bot is switched off</b>
          <small>{isPhone ? "Or two bots answer the same person" : "Otherwise two bots answer the same person"}</small>
        </span>
      </button>
      {refused && (
        <p className="wa-okline bad" role="alert" data-testid="ai.setup.refused">
          <I name="i-alert" />
          Not deployed. {refused}
        </p>
      )}
      <p className="wa-sum">
        {live
          ? `Live on ${plural(liveIds.length, "account")}. Every reply shows up in Sent by AI, where a thumbs-down teaches it the right answer.`
          : `It will reply after ${REPLY_WAIT_TEXT}, follow up at ${FOLLOW_TEXT}, then stop. Deals, investors and photos go to Needs you, and the owner gets a text.`}
      </p>
    </>
  );

  const steps: Array<{ id: number; title: string; summary: string; done: boolean; body: ReactNode }> = [
    { id: 1, title: "Knowledge base", summary: kn ? plural(kn.total, "source") : "What it should know", done: (kn?.ready ?? 0) > 0, body: stepKnowledge },
    { id: 2, title: "Accounts", summary: `${chosen.length} of ${ig.length} on`, done: chosen.length > 0, body: stepAccounts },
    { id: 3, title: "Deploy", summary: live ? "Live" : "Not live yet", done: live, body: stepDeploy },
  ];

  // Grey until it can go, green when ready, and "Deployed" once it is live. Never coral.
  const deployBtn = live ? (
    <span className="wa-deploy done" data-testid="ai.setup.deploy" data-state="deployed">
      <I name="i-check" />
      Deployed
    </span>
  ) : (
    <button type="button" className={`wa-deploy${ready ? " ready" : ""}`} disabled={!ready || viewer || busy === "deploy"} onClick={() => void deploy()} data-testid="ai.setup.deploy" data-state={ready ? "ready" : "waiting"}>
      {busy === "deploy" ? "Deploying..." : "Deploy"}
    </button>
  );
  const footHint = step === 3 ? hint : step === 2 && !chosen.length ? "Switch an account on to deploy" : "";
  const answersAcct = answers === null ? null : (ig.find((a) => a.accountId === answers) ?? ig[0] ?? null);
  const dialogs = (
    <>
      {keys && data.brand && (
        <SourcesDialog
          phone={isPhone}
          clientId={client.id}
          brandName={client.name}
          brand={data.brand}
          viewer={viewer}
          checked={probed}
          onSaved={(brand) => {
            setData((d) => d && { ...d, brand });
            void load();
          }}
          onClose={() => {
            setKeys(false);
            // Read the sources again: the key or a link may have just been fixed.
            setProbe((n) => n + 1);
          }}
        />
      )}
      {answersAcct && (
        <AnswersDialog phone={isPhone} clientId={client.id} account={answersAcct} accounts={ig} brand={data.brand ?? null} viewer={viewer} onPick={setAnswers} onSaved={() => void load()} onClose={() => setAnswers(null)} />
      )}
    </>
  );
  const viewerNote = viewer && (
    <div className={isPhone ? "au-slim info" : "au-notice info"}>
      <I name="i-eye" />
      <span className="grow">Read only. You are signed in as a viewer, so deploying is for the team.</span>
    </div>
  );

  if (isPhone) {
    return (
      <div className={wrap} data-testid="ai-setup" data-state="ready" data-step={step}>
        {viewerNote}
        {steps.map((s) => {
          const isOpen = step === s.id;
          return (
            <section key={s.id} className={`au-pstep${isOpen ? " open" : ""}${s.done ? " done" : ""}`}>
              <button type="button" className="au-pstep-h" aria-expanded={isOpen} onClick={() => setStep(s.id)} data-testid={`ai.setup.step.${s.id}`}>
                <span className="au-pstep-n">{s.done ? <I name="i-check" /> : s.id}</span>
                <span className="t">
                  <b>{s.title}</b>
                  <small>{s.summary}</small>
                </span>
                <I name="i-chev" className="chv" />
              </button>
              {isOpen && <div className="au-pstep-b">{s.body}</div>}
            </section>
          );
        })}
        <div className="au-actionbar wa-abar">
          {footHint && (
            <p className="wa-ahint" role="status">
              {footHint}
            </p>
          )}
          {step < 3 ? (
            <button type="button" className="mb-btn pri" onClick={() => setStep(step + 1)} data-testid="ai.setup.next">
              Next
            </button>
          ) : (
            deployBtn
          )}
          {live && step === 3 && (
            <button type="button" className="mb-btn" onClick={leave}>
              Open the AI Responder
            </button>
          )}
        </div>
        {dialogs}
      </div>
    );
  }

  return (
    <div className={wrap} data-testid="ai-setup" data-state="ready" data-step={step}>
      {viewerNote}
      <div className="au-steps wa-wiz">
        {steps.map((s) => {
          const isOpen = step === s.id;
          return (
            <section key={s.id} className={`au-step${isOpen ? " open" : ""}${s.done ? " done" : ""}`}>
              <button type="button" className="au-step-h" aria-expanded={isOpen} onClick={() => setStep(s.id)} data-testid={`ai.setup.step.${s.id}`}>
                <span className="au-step-n">{s.done ? <I name="i-check" /> : s.id}</span>
                <span className="lt">
                  <b>{s.title}</b>
                  <small>{s.summary}</small>
                </span>
                <I name="i-chev" className="chv" />
              </button>
              {isOpen && <div className="au-step-b">{s.body}</div>}
            </section>
          );
        })}
        <div className="wa-wfoot">
          <span className="grow" role="status">
            Step {step} of 3{footHint ? `. ${footHint}` : ""}
          </span>
          <button type="button" className="au-hbtn" onClick={() => (live && step === 3 ? leave() : step > 1 ? setStep(step - 1) : leave())}>
            {live && step === 3 ? "Open the AI Responder" : step > 1 ? "Back" : "Cancel"}
          </button>
          {step < 3 ? (
            <button type="button" className="au-hbtn pri" onClick={() => setStep(step + 1)} data-testid="ai.setup.next">
              Next
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <use href="#i-arrow-r" />
              </svg>
            </button>
          ) : (
            deployBtn
          )}
        </div>
      </div>
      {dialogs}
    </div>
  );
}
