import { Fragment, useCallback, useEffect, useRef, useState } from "react";
import { DM_AI_LABEL_NAME, DM_AI_LABELS, DM_AI_NO_REPLY, type DmAiLabel } from "@toreroflow/core";
import { useToast } from "../Toasts";
import type { ClientSummary } from "../../lib/api";
import { useIsPhone } from "../../lib/phone";
import { usePageHead } from "../../lib/pageHead";
import { setQuery } from "../../lib/routes";
import { dayLabel } from "../../lib/inbox";
import { aiResponder, type RateBody, type ResponderAccount, type SentPage, type SentRow } from "../../lib/aiResponder";
import { correctionsNote, noRoute } from "../../lib/aiMetrics";
import { CouldNotLoad, I, Skeleton } from "../automations/parts";
import { LabelPill } from "../inbox/parts";
import "./areas.css";

/**
 * Workflows > AI Responder > Sent by AI (?view=sent; mockups Sent and
 * PhoneSent). Every reply the AI sent on its own, newest first, by account and
 * by label. A thumbs-up keeps the answer. A thumbs-down asks what it should
 * have said and teaches it: the server keeps that as a correction, which shows
 * under Corrections in the knowledge base, where Remove takes it back. A row
 * opens its chat. A table on desktop, cards on the phone. Viewers read only.
 */

/** The AI's label as a pill: the Inbox's own, so a label looks the same on every screen. */
export { LabelPill };

/** The labels it answers, so the only ones a sent reply can carry. */
const CHIPS = DM_AI_LABELS.filter((l) => !DM_AI_NO_REPLY.includes(l));
const QUIET = DM_AI_NO_REPLY.map((l) => DM_AI_LABEL_NAME[l]);
/** "Pitch or job, Personal and Spam get no reply." */
const NO_REPLY_TEXT = `${QUIET.slice(0, -1).join(", ")} and ${QUIET[QUIET.length - 1]} get no reply.`;
const EMPTY: SentPage = { rows: [], next: null, sentToday: 0 };
/** A page as the screen keeps it: a missing field is an empty one, never a crash. */
const pageOf = (p: Partial<SentPage> | null | undefined): SentPage => ({ rows: Array.isArray(p?.rows) ? p.rows : [], next: p?.next ?? null, sentToday: p?.sentToday ?? 0 });

export default function AiSent({
  client,
  accounts,
  needs,
  viewer,
  onOpenThread,
}: {
  client: ClientSummary;
  /** The accounts it answers on, for the segment. Empty until the overview loads. */
  accounts: ResponderAccount[];
  /** How many chats wait on a person: the phone's footer link. */
  needs?: number;
  viewer: boolean;
  onOpenThread(threadId: string): void;
}) {
  const isPhone = useIsPhone();
  const toast = useToast();
  const [acct, setAcct] = useState<string | null>(null);
  const [label, setLabel] = useState<DmAiLabel | null>(null);
  const [page, setPage] = useState<SentPage | null>(null);
  const [err, setErr] = useState(false);
  const [tick, setTick] = useState(0);
  const [more, setMore] = useState(false);
  /** The row whose "What should it have said?" form is open, and its text. */
  const [fix, setFix] = useState<{ id: string; text: string } | null>(null);
  /** What was typed in a row's form and not taught yet. Closing the form, opening another row's or changing a filter keeps it: only Cancel and a saved Teach it drop it. */
  const typed = useRef<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);

  const fetchPage = useCallback((cursor?: string) => aiResponder.sent(client.id, { accountId: acct ?? undefined, label: label ?? undefined, cursor }), [client.id, acct, label]);
  // The newest filter wins: an answer for an older one is dropped.
  const latest = useRef(fetchPage);
  latest.current = fetchPage;
  useEffect(() => {
    let off = false;
    setPage(null);
    setErr(false);
    setFix(null);
    fetchPage().then(
      (p) => !off && setPage(pageOf(p)),
      // A server without this route yet answers 404: an empty list, not an error.
      (e) => !off && (noRoute(e) ? setPage(EMPTY) : setErr(true)),
    );
    return () => {
      off = true;
    };
  }, [fetchPage, tick]);

  const showMore = async () => {
    if (!page?.next) return;
    setMore(true);
    try {
      const p = pageOf(await fetchPage(page.next));
      if (latest.current === fetchPage) setPage((old) => old && { ...old, rows: [...old.rows, ...p.rows], next: p.next });
    } catch (e) {
      toast.fail("Could not load more replies", e);
    } finally {
      setMore(false);
    }
  };
  const rate = async (row: SentRow, body: RateBody) => {
    setBusy(row.id);
    try {
      const r = await aiResponder.rate(client.id, row.id, body);
      const taught = r?.taught ?? (body.rating === "down" ? (body.correction ?? null) : null);
      setPage((p) => p && { ...p, rows: p.rows.map((x) => (x.id === row.id ? { ...x, rating: r?.rating ?? body.rating, taught } : x)) });
      if (body.rating === "down") {
        delete typed.current[row.id];
        // Only this row's form closes: another row's may have been opened, and typed in, while this one saved.
        setFix((f) => (f?.id === row.id ? null : f));
        // Once more corrections are saved than fit in front of the AI, the note says how many it reads.
        toast.success(["Taught. It uses this answer the next time someone asks.", correctionsNote(r?.corrections)].filter(Boolean).join(" "));
      }
    } catch (e) {
      if (noRoute(e)) toast.error("This server cannot save a rating yet.");
      else toast.fail("Could not save it", e);
    } finally {
      setBusy(null);
    }
  };

  const allText = accounts.length === 2 ? "Both" : "All";
  const segs: Array<[string | null, string]> = [[null, allText], ...accounts.map((a): [string, string] => [a.accountId, a.platform === "facebook" ? "Messenger" : `@${a.handle}`])];
  const seg = accounts.length > 1 && (
    <div className={isPhone ? "ibx-seg ph wa-sseg" : "wa-hseg"} role="tablist" aria-label="Account" data-testid="ai.sent.accounts">
      {segs.map(([id, text]) => (
        <button key={id ?? "all"} type="button" role="tab" aria-selected={acct === id} className={acct === id ? "on" : undefined} onClick={() => setAcct(id)}>
          <span>{text}</span>
        </button>
      ))}
    </div>
  );
  usePageHead(
    isPhone
      ? { title: "Sent by AI", crumb: "AI Responder" }
      : { title: "Sent by AI", crumb: "AI Responder", sub: "Every reply it sent on its own. A thumbs-down teaches it the right answer.", controls: seg || undefined },
  );

  const rows = page?.rows ?? [];
  const filtered = acct !== null || label !== null;
  const chips = (
    <div className={isPhone ? "ibx-chips accs" : "ibx-chips"} role="tablist" aria-label="Label" data-testid="ai.sent.labels">
      {([null, ...CHIPS] as Array<DmAiLabel | null>).map((l) => (
        <button key={l ?? "all"} type="button" role="tab" aria-selected={label === l} className={`ibx-chip${label === l ? " on" : ""}`} onClick={() => setLabel(l)}>
          {l ? DM_AI_LABEL_NAME[l] : "All"}
        </button>
      ))}
    </div>
  );
  const tally = page ? `${page.sentToday} sent today. ${NO_REPLY_TEXT}` : NO_REPLY_TEXT;

  const labelOf = (r: SentRow) => (
    <span className="wa-lbl">
      {r.label ? <LabelPill label={r.label} /> : <span className="au-pill nodot">No label</span>}
      {r.handed && (
        <span className="wa-why">
          <I name="i-hand" />
          Handed off
        </span>
      )}
    </span>
  );
  // C15: a row carries its chat and the person's name, so it opens the chat.
  const person = (r: SentRow) => {
    const name = r.contactName?.trim();
    if (!r.threadId) return name ? <b>{name}</b> : null;
    return (
      <button type="button" className="au-lnk" onClick={() => onOpenThread(r.threadId!)} title="Open the chat" data-testid="ai.sent.open">
        {name || "Open the chat"}
      </button>
    );
  };
  const replied = (r: SentRow) => (
    <>
      {(r.bubbles ?? []).map((b, i) => (
        <div key={i} className="au-dmcard">
          <p>{b}</p>
        </div>
      ))}
      {r.taught && (
        <p className="wa-taught">
          <I name="i-check" />
          <span>
            <b>Taught. Now it says:</b> {r.taught}
          </span>
        </p>
      )}
    </>
  );
  const thumbs = (r: SentRow) => (
    <span className="wa-thumbs">
      <button
        type="button"
        className={`wa-th up${r.rating === "up" ? " on" : ""}`}
        aria-pressed={r.rating === "up"}
        aria-label="Right answer"
        title="Right answer"
        disabled={viewer || busy === r.id}
        onClick={() => void rate(r, { rating: r.rating === "up" ? null : "up" })}
        data-testid="ai.sent.up"
      >
        <I name="i-thumb-up" />
      </button>
      <button
        type="button"
        className={`wa-th down${r.rating === "down" ? " on" : ""}`}
        aria-pressed={r.rating === "down"}
        aria-expanded={fix?.id === r.id}
        aria-label="Wrong answer, teach it the right one"
        title="Wrong answer"
        disabled={viewer || busy === r.id}
        onClick={() => setFix(fix?.id === r.id ? null : { id: r.id, text: typed.current[r.id] ?? r.taught ?? "" })}
        data-testid="ai.sent.down"
      >
        <I name="i-thumb-down" />
      </button>
    </span>
  );
  const fixForm = (r: SentRow) =>
    fix?.id === r.id && (
      <form
        className="wa-fix"
        onSubmit={(e) => {
          e.preventDefault();
          if (fix.text.trim()) void rate(r, { rating: "down", correction: fix.text.trim() });
        }}
        data-testid="ai.sent.fix"
      >
        <label htmlFor={`wa-fix-${r.id}`}>What should it have said?</label>
        <textarea id={`wa-fix-${r.id}`} className={isPhone ? "mb-input au-text" : "au-text"} rows={3} maxLength={500} readOnly={busy === r.id} value={fix.text} onChange={(e) => setFix({ id: r.id, text: (typed.current[r.id] = e.target.value) })} placeholder="Type the reply you would send" autoFocus />
        <div className="acts">
          <span className="au-help">It uses this answer the next time someone asks.</span>
          <button type="button" className={isPhone ? "mb-btn ghost" : "ibx-btn"} onClick={() => (delete typed.current[r.id], setFix(null))}>
            Cancel
          </button>
          <button type="submit" className={isPhone ? "mb-btn go" : "ibx-btn on"} disabled={!fix.text.trim() || busy === r.id} data-testid="ai.sent.teach">
            {busy === r.id ? "Teaching..." : "Teach it"}
          </button>
        </div>
      </form>
    );

  const empty = (
    <section className={isPhone ? "mb-card ibx-empty" : "au-card ibx-empty"} data-testid="ai.sent.empty">
      <span className="ei">
        <I name="i-send" />
      </span>
      <h3>{filtered ? "No replies match these filters" : "Nothing sent yet"}</h3>
      <p>{filtered ? "Try another account or label." : "Every reply the AI sends on its own shows here, with a thumbs-up and a thumbs-down."}</p>
      {filtered && (
        <div className="acts">
          <button type="button" className={isPhone ? "mb-btn block" : "ibx-btn"} onClick={() => (setAcct(null), setLabel(null))}>
            Show all replies
          </button>
        </div>
      )}
    </section>
  );
  const body = !page ? (
    err ? (
      <CouldNotLoad phone={isPhone} lastLoaded={null} onRetry={() => setTick((n) => n + 1)} what="the replies it sent" />
    ) : (
      <Skeleton phone={isPhone} label="Loading the replies it sent" />
    )
  ) : !rows.length ? (
    empty
  ) : isPhone ? (
    rows.map((r) => (
      <article key={r.id} className="mb-card wa-scard" data-testid="ai.sent.row">
        <div className="hd">
          <span className="grow">
            <small>
              {dayLabel(r.at)}, @{r.handle}
            </small>
            {labelOf(r)}
          </span>
          {thumbs(r)}
        </div>
        <div className="q">
          {person(r)}
          <span>{r.asked || "No note about what they asked"}</span>
        </div>
        {replied(r)}
        {fixForm(r)}
      </article>
    ))
  ) : (
    <section className="au-card p0">
      <div className="cts-scroll">
        <table className="cts-table wa-sent">
          <colgroup>
            <col style={{ width: 124 }} />
            <col style={{ width: 150 }} />
            <col style={{ width: "24%" }} />
            <col />
            <col style={{ width: 92 }} />
          </colgroup>
          <thead>
            <tr>
              <th>When</th>
              <th>Label</th>
              <th>They asked</th>
              <th>It replied</th>
              <th>Right?</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <Fragment key={r.id}>
                <tr data-testid="ai.sent.row">
                  <td>
                    <span className="wa-when">
                      <b>{dayLabel(r.at)}</b>
                      <small>@{r.handle}</small>
                    </span>
                  </td>
                  <td>{labelOf(r)}</td>
                  <td>
                    <div className="q">
                      {person(r)}
                      <span>{r.asked || "No note"}</span>
                    </div>
                  </td>
                  <td>
                    <div className="a">{replied(r)}</div>
                  </td>
                  <td>{thumbs(r)}</td>
                </tr>
                {fix?.id === r.id && (
                  <tr className="fx">
                    <td colSpan={5}>{fixForm(r)}</td>
                  </tr>
                )}
              </Fragment>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );

  return (
    <>
      {isPhone && <p className="wa-sum">Every reply it sent. Thumbs-down teaches it.</p>}
      {isPhone && seg}
      {isPhone ? (
        <>
          {chips}
          <p className="wa-sum">{tally}</p>
        </>
      ) : (
        <div className="au-rowsb wa-sfilt">
          {chips}
          <span className="small muted">{tally}</span>
        </div>
      )}
      {body}
      {page?.next && (
        <button type="button" className={isPhone ? "mb-btn block" : "ibx-btn wa-more"} disabled={more} onClick={() => void showMore()} data-testid="ai.sent.more">
          {more ? "Loading..." : "Show more"}
        </button>
      )}
      {isPhone && (
        <div className="au-actionbar wa-abar">
          <button type="button" className="mb-btn block wa-needs" onClick={() => setQuery({ view: "needs" })} data-testid="ai.sent.needs">
            <I name="i-hand" />
            <span className="grow">{needs == null ? "Needs you" : `Needs you: ${needs}`}</span>
            <I name="i-chev-r" />
          </button>
        </div>
      )}
    </>
  );
}
