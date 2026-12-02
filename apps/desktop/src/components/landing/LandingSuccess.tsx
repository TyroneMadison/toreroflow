import { useState, type ReactNode } from "react";
import { navigatePath } from "../../lib/routes";
import { COPY_SOURCES, copyLinkFor, defaultCopySource, entryPath, leadsPath, type CtaChoice, type OneClickResult } from "../../lib/landing";
import { useToast } from "../Toasts";
import "./landing.css";

export type SuccessState = { status: "offer" | "busy" | "done" | "error"; choice: CtaChoice; title: string; result?: OneClickResult; error?: string };

/**
 * After a video is scheduled (K1, Torerone only): the one-click result, or
 * the button itself when the transcript asked for a keyword but it was not
 * pressed yet. Shows the calendar's own card for the video, the torerone.com
 * form link with Copy, and each keyword rule with where it stands.
 */
export default function LandingSuccess({ state, card, phone, onCreate, onDismiss }: { state: SuccessState; card: ReactNode; phone: boolean; onCreate(): void; onDismiss(): void }) {
  const toast = useToast();
  const r = state.result;
  // L2: the copied link is tracked for one source (the first platform with a rule, until changed).
  const [src, setSrc] = useState<string | null>(null);
  const source = src ?? defaultCopySource(r?.rules.map((x) => x.platform) ?? []);
  const link = r ? copyLinkFor(r.page.trackedLinks, source, r.page.formLink) : null;
  const copy = async (link: string) => {
    try {
      await navigator.clipboard.writeText(link);
      toast.success("Form link copied.");
    } catch (err) {
      toast.fail("Could not copy the link", err);
    }
  };
  return (
    <section className={`lp-done card glass${phone ? " ph" : ""}`} aria-live="polite" data-testid="landing.success" data-state={state.status}>
      <div className="lp-tch">
        <h4>{state.status === "done" ? "Landing page and keyword rule ready" : state.status === "error" ? "The landing page was not made" : "Scheduled. Make its landing page?"}</h4>
        <button type="button" className="btn ghost lp-x" onClick={onDismiss} aria-label="Close">
          Close
        </button>
      </div>
      <div className="lp-card">{card}</div>

      {state.status === "done" && r ? (
        <>
          <div className="lp-linkrow">
            <label className="vh" htmlFor="lp-success-src">
              Copy the link for
            </label>
            <select id="lp-success-src" className="lp-copyfor" value={source} onChange={(e) => setSrc(e.target.value)} data-testid="landing.success.copyfor">
              {COPY_SOURCES.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.label}
                </option>
              ))}
            </select>
            <label className="vh" htmlFor="lp-success-link">
              Form link
            </label>
            <input id="lp-success-link" className="field-in" readOnly value={link ?? ""} onFocus={(e) => e.currentTarget.select()} data-testid="landing.success.link" />
            <button type="button" className="btn pri lp-copy" onClick={() => link && void copy(link)} data-testid="landing.success.copy">
              Copy
            </button>
          </div>
          <p className="lp-src">
            Keyword <b>{r.keyword}</b>
            {r.detected ? " from the transcript" : ", typed by hand"}. {r.created.page ? "New landing page" : "Its landing page already existed"}
            {r.page.file ? `, file ${r.page.file.name} attached.` : ". Attach the file people get in Workflows."}
          </p>
          {r.rules.length ? (
            <ul className="lp-rules" data-testid="landing.success.rules">
              {r.rules.map((rule) => (
                <li key={rule.id}>
                  <span>
                    <b>{rule.label}</b>
                    {rule.handle ? ` @${rule.handle.replace(/^@/, "")}` : ""}: {rule.status === "live" ? "on" : rule.status}
                    {rule.waiting ? `. ${rule.waiting}` : ""}
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="lp-src">{r.ruleProblems[0] ?? "No keyword rule was made."}</p>
          )}          <div className="lp-tools">
            <a className="btn ghost" href={entryPath(r.page.calendarPostId)} onClick={(e) => (e.preventDefault(), navigatePath(entryPath(r.page.calendarPostId)))} data-testid="landing.success.entry">
              Open in Workflows
            </a>
            <a className="btn ghost" href={leadsPath(r.page.id)} onClick={(e) => (e.preventDefault(), navigatePath(leadsPath(r.page.id)))}>
              Leads
            </a>
          </div>
        </>
      ) : (
        <>
          {state.status === "error" && (
            <p className="lp-warn" role="alert">
              {state.error}
            </p>
          )}
          <p className="lp-src">
            Keyword <b>{state.choice.keyword}</b>
            {state.choice.manual ? ", typed by hand." : " from the transcript."}
          </p>
          <div className="lp-go">
            <button type="button" className="btn pri lp-oneclick" disabled={state.status === "busy"} onClick={onCreate} data-testid="landing.oneclick">
              {state.status === "busy" ? "Creating..." : state.status === "error" ? "Try again" : "Create landing page & keyword rule"}
            </button>
          </div>
        </>
      )}
    </section>
  );
}
