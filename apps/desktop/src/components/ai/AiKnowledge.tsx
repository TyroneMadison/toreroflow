import { useCallback, useEffect, useRef, useState } from "react";
import { DM_AI_BOOK_FREE, DM_AI_FILE_MAX_MB } from "@toreroflow/core";
import Pf from "../Pf";
import { useToast } from "../Toasts";
import { ApiError, type ClientSummary } from "../../lib/api";
import { useIsPhone } from "../../lib/phone";
import { usePageHead } from "../../lib/pageHead";
import { PF_ID } from "../../lib/platforms";
import { askLines, groupSources, keptWhy, kindTag, knowledgeLink, noRoute, plural, saidBy, sourcePill, uploadDone, uploadTally, type UploadTally } from "../../lib/aiMetrics";
import { aiResponder, KNOWLEDGE_GROUPS, type KnowledgeSource, type ResponderAccount, type TestResult } from "../../lib/aiResponder";
import { CouldNotLoad, Dialog, I, Skeleton, Switch } from "../automations/parts";
import { LabelPill } from "./AiSent";
import "./areas.css";

/**
 * Workflows > AI Responder > Knowledge base (?view=knowledge; mockups
 * Knowledge and PhoneKnowledge), and the same adders and list inside setup
 * step 1 (`embedded`). What the AI answers from: files dropped or picked,
 * links (one page or the whole site), the DM study, video transcripts and the
 * corrections a thumbs-down or the owner's own DMs taught it. A source that
 * needs a look waits for "Use it", and a switch over the corrections lets the
 * learned ones skip that. The Ask panel sends a question through the test
 * route, so nothing goes to a real person, and shows the answer, whether it
 * was read live or from the stored sources, and the label. Viewers read only.
 */

const MAX_FILES = 10;
const MAX_BYTES = DM_AI_FILE_MAX_MB * 1024 * 1024;
const POLL_MS = 5000;
/** Questions anyone might ask, so the panel works for every brand. */
const PRESETS = ["Is anything free this weekend?", "How much is it?", "Do I need a deposit?", "How do I book?"];
const acctName = (a: { platform: string; handle: string }): string => (a.platform === "facebook" ? "Messenger" : `@${a.handle}`);

export default function AiKnowledge({
  client,
  accounts = [],
  viewer,
  embedded = false,
  onChanged,
}: {
  client: ClientSummary;
  /** The accounts it answers on: the Ask panel answers in one account's voice. null while they load. */
  accounts?: ResponderAccount[] | null;
  viewer: boolean;
  /** Inside setup step 1: the adders and the list only, no page head, no Ask panel. */
  embedded?: boolean;
  /** A source was added, read again, accepted or removed. */
  onChanged?(): void;
}) {
  const isPhone = useIsPhone();
  const toast = useToast();
  const [list, setList] = useState<KnowledgeSource[] | null>(null);
  const [err, setErr] = useState(false);
  /** Learned answers go live on their own. null: this server cannot say, so there is no switch. */
  const [autoLearn, setAutoLearn] = useState<boolean | null>(null);
  /** Goes up when the switch is pressed and again when its save is done: odd while it saves. */
  const flips = useRef(0);
  /** "files", "link", "auto", or the id of the source being changed. */
  const [busy, setBusy] = useState<string | null>(null);
  const [over, setOver] = useState(false);
  const [link, setLink] = useState("");
  const [whole, setWhole] = useState(true);
  const [confirm, setConfirm] = useState<KnowledgeSource | null>(null);
  /** The groups a person opened or folded. Until then only the corrections are open: a site and its videos are hundreds of rows. */
  const [folds, setFolds] = useState<Record<string, boolean>>({});
  /** The files of the last drop that were not added, each with the reason. */
  const [refused, setRefused] = useState<UploadTally["refused"]>([]);
  const fileInput = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    const at = flips.current;
    try {
      const r = await aiResponder.knowledge(client.id);
      setList(Array.isArray(r?.sources) ? r.sources : []);
      // A list asked for before the save was done can still hold the switch's old side.
      if (at === flips.current && at % 2 === 0) setAutoLearn(r?.autoLearn ?? null);
      setErr(false);
    } catch (e) {
      // A server without this route yet answers 404: an empty knowledge base, not an error.
      if (noRoute(e)) setList((l) => l ?? []);
      else setErr(true);
    }
  }, [client.id]);
  useEffect(() => {
    void load();
  }, [load]);
  const reading = (list ?? []).some((s) => sourcePill(s.status).cls === "info");
  // ponytail: asks again every 5 s while a source is reading, with no cap. Back off if a stuck row ever matters.
  useEffect(() => {
    if (!reading) return;
    const t = window.setInterval(() => document.visibilityState === "visible" && void load(), POLL_MS);
    return () => window.clearInterval(t);
  }, [reading, load]);

  usePageHead(
    embedded
      ? null
      : isPhone
        ? { title: "Knowledge base", crumb: "AI Responder" }
        : { title: "Knowledge base", crumb: "AI Responder", sub: viewer ? "What the AI answers from." : "What the AI answers from. Only you can change it." },
  );

  const changed = async () => {
    await load();
    onChanged?.();
  };
  // The server answers per file: what it stored, and each file it cannot read with the reason. One refused file
  // never hides the ones added, and nothing is called added that was not.
  const addFiles = async (picked: FileList) => {
    const all = [...picked];
    const ok = all.filter((f) => f.size <= MAX_BYTES);
    // One file over the cap refuses its whole call on the server, so it stays out of the call and is listed with the rest.
    let tally: UploadTally = { added: 0, refused: all.filter((f) => f.size > MAX_BYTES).map((f) => ({ name: f.name, error: `Each file can be up to ${DM_AI_FILE_MAX_MB} MB.` })) };
    setBusy("files");
    try {
      // The route takes 10 files a call.
      for (let i = 0; i < ok.length; i += MAX_FILES) {
        let body: unknown;
        try {
          body = await aiResponder.addFiles(client.id, ok.slice(i, i + MAX_FILES));
        } catch (e) {
          // 400 with the per-file list: none of this call was stored, and each file has its reason. Anything else failed as a whole.
          if (!(e instanceof ApiError) || e.status !== 400 || !uploadTally(tally, e.body)) throw e;
          body = e.body;
        }
        tally = uploadTally(tally, body) ?? tally;
      }
    } catch (e) {
      if (e instanceof ApiError && e.status === 413) toast.error(`That upload is too big. Add up to ${MAX_FILES} files at a time, ${DM_AI_FILE_MAX_MB} MB each.`);
      else if (noRoute(e)) toast.error("This server cannot add files to the knowledge base yet.");
      else toast.fail("Could not add the files", e);
    } finally {
      setBusy(null);
    }
    setRefused(tally.refused);
    const done = uploadDone(tally);
    if (done) toast.success(done);
    else if (tally.refused.length) toast.error(tally.refused.length === 1 ? `${tally.refused[0]!.name} was not added. ${tally.refused[0]!.error}` : `None of these ${tally.refused.length} files could be added. Each one says why below.`);
    void changed();
  };
  const addLink = async () => {
    const url = knowledgeLink(link);
    if (!url) return toast.error("That is not a link the AI can read. Paste one like https://example.com");
    setBusy("link");
    try {
      await aiResponder.addLink(client.id, url, whole);
      setLink("");
      toast.success(whole ? "Reading the whole site now. Its pages show here as they finish." : "Reading that page now.");
      void changed();
    } catch (e) {
      if (noRoute(e)) toast.error("This server cannot add links to the knowledge base yet.");
      else toast.fail("Could not add the link", e);
    } finally {
      setBusy(null);
    }
  };
  const setAuto = async (on: boolean) => {
    setBusy("auto");
    flips.current += 1;
    setAutoLearn(on);
    try {
      const r = await aiResponder.setAutoLearn(client.id, on).finally(() => (flips.current += 1));
      setAutoLearn(r.autoLearn);
      if (on) toast.success(r.used ? `${plural(r.used, "waiting answer")} now in use.` : "On. New answers go live on their own from now.");
      void changed();
    } catch (e) {
      setAutoLearn(!on);
      if (noRoute(e)) toast.error("This server cannot change the knowledge base yet.");
      else toast.fail("Could not change it", e);
      // The save can have gone through with its answer lost: show what the server has now.
      void load();
    } finally {
      setBusy(null);
    }
  };
  const act = async (s: KnowledgeSource, what: "read" | "accept" | "remove" | "sell" | "free") => {
    setBusy(s.id);
    try {
      if (what === "remove") {
        await aiResponder.removeSource(client.id, s.id);
        setList((l) => l && l.filter((x) => x.id !== s.id));
      } else {
        const r = what === "sell" || what === "free" ? await aiResponder.setBook(client.id, s.id, what === "sell") : await (what === "read" ? aiResponder.readNow : aiResponder.accept)(client.id, s.id);
        if (r?.source) setList((l) => l && l.map((x) => (x.id === s.id ? r.source : x)));
      }
      if (what === "sell") toast.success(`${s.name} is for sale: ${DM_AI_BOOK_FREE} short answers a chat, then only the link.`);
      else toast.success(what === "remove" ? (s.kind === "correction" ? "Removed. The AI forgot that fix." : "Removed. The AI no longer answers from it.") : what === "read" || what === "free" ? `Reading ${s.name} again.` : `The AI answers from ${s.name} now.`);
      void changed();
    } catch (e) {
      if (noRoute(e)) toast.error("This server cannot change the knowledge base yet.");
      else toast.fail("Could not change it", e);
      // A row someone else already removed answers 404 too: show the list as it is now.
      void load();
    } finally {
      setBusy(null);
      setConfirm(null);
    }
  };

  if (!list) return err ? <CouldNotLoad phone={isPhone} lastLoaded={null} onRetry={() => void load()} what="the knowledge base" /> : <Skeleton phone={isPhone} label="Loading the knowledge base" />;

  const count = (cls: string) => list.filter((s) => sourcePill(s.status).cls === cls).length;
  const tally = list.length > 0 && (
    <span className="wa-tally" data-testid="ai.knowledge.tally">
      <span className="au-pill ok">{count("ok")} ready</span>
      <span className="au-pill info">{count("info")} reading</span>
      <span className="au-pill warn">{count("warn")} needs a look</span>
    </span>
  );

  const adders = !viewer && (
    <>
      <input
        ref={fileInput}
        type="file"
        multiple
        hidden
        onChange={(e) => {
          if (e.target.files?.length) void addFiles(e.target.files);
          e.target.value = "";
        }}
        data-testid="ai.knowledge.files"
      />
      {isPhone ? (
        <div className="wa-kadd">
          <button type="button" className="mb-btn block" disabled={busy === "files"} onClick={() => fileInput.current?.click()} data-testid="ai.knowledge.add">
            <I name="i-upload" />
            {busy === "files" ? "Adding..." : "Add files"}
          </button>
          <p className="wa-sum">PDF and text files up to {DM_AI_FILE_MAX_MB} MB each, PNG and JPG up to 3.5 MB</p>
        </div>
      ) : (
        <div
          className={`wa-drop${over ? " over" : ""}`}
          onDragOver={(e) => {
            e.preventDefault();
            setOver(true);
          }}
          onDragLeave={() => setOver(false)}
          onDrop={(e) => {
            e.preventDefault();
            setOver(false);
            if (e.dataTransfer.files.length) void addFiles(e.dataTransfer.files);
          }}
          data-testid="ai.knowledge.drop"
        >
          <span className="ic">
            <I name="i-upload" />
          </span>
          <span className="lt">
            <b>Drop files here</b>
            <small>PDF and text files up to {DM_AI_FILE_MAX_MB} MB each. PNG and JPG up to 3.5 MB.</small>
          </span>
          <button type="button" className="ibx-btn" disabled={busy === "files"} onClick={() => fileInput.current?.click()} data-testid="ai.knowledge.add">
            {busy === "files" ? "Adding..." : "Choose files"}
          </button>
        </div>
      )}
      {refused.length > 0 && (
        <div className="wa-check" role="status" aria-label="Files that were not added" data-testid="ai.knowledge.refused">
          {refused.map((r, i) => (
            <p key={i} className="wa-okline bad">
              <I name="i-alert" />
              <span>
                {r.name}: {r.error}
              </span>
            </p>
          ))}
          <button type="button" className={isPhone ? "mb-btn sm" : "au-lnk"} onClick={() => setRefused([])}>
            Hide
          </button>
        </div>
      )}
      <form
        className={isPhone && !embedded ? "mb-card wa-klink" : "wa-klink"}
        onSubmit={(e) => {
          e.preventDefault();
          void addLink();
        }}
        data-testid="ai.knowledge.link"
      >
        {isPhone ? (
          <>
            <div className="mb-inrow">
              <input className="mb-input" type="text" inputMode="url" autoCapitalize="off" autoCorrect="off" spellCheck={false} value={link} onChange={(e) => setLink(e.target.value)} placeholder="Paste a website link" aria-label="Website or page link" />
              <button type="submit" className="mb-btn" disabled={!link.trim() || busy === "link"}>
                {busy === "link" ? "Adding..." : "Add"}
              </button>
            </div>
            <div className="au-optrow">
              <span className="lt">
                <b>Read the whole site</b>
                <small>{whole ? "Every page, FAQ and article" : "Only the page you paste"}</small>
              </span>
              <Switch on={whole} label="Read the whole site" onChange={setWhole} />
            </div>
          </>
        ) : (
          <>
            <label className="ibx-input round">
              <I name="i-link" />
              <input type="text" inputMode="url" autoCapitalize="off" autoCorrect="off" spellCheck={false} value={link} onChange={(e) => setLink(e.target.value)} placeholder="Paste a website or page link" aria-label="Website or page link" />
            </label>
            <button type="button" role="checkbox" aria-checked={whole} className="au-check" onClick={() => setWhole((v) => !v)}>
              <span className="box">{whole && <I name="i-check" />}</span>
              Read the whole site
            </button>
            <button type="submit" className="ibx-btn on" disabled={!link.trim() || busy === "link"}>
              {busy === "link" ? "Adding..." : "Add link"}
            </button>
          </>
        )}
      </form>
    </>
  );

  const row = (s: KnowledgeSource) => {
    const pill = sourcePill(s.status);
    const isReading = pill.cls === "info";
    const sold = s.kind === "book";
    const meta = s.meta || (s.pages != null ? plural(s.pages, "page") : sold ? `You sell this: ${DM_AI_BOOK_FREE} short answers a chat, then only the link` : "");
    // Only a PDF or a text file can be a book.
    const canSell = !viewer && (sold || s.kind === "pdf" || s.kind === "text") && (pill.cls === "ok" || pill.cls === "warn");
    // The note says why it needs a look or could not be read, so it is amber on those rows.
    const note = s.note && s.note !== meta ? s.note : "";
    const flagged = pill.cls === "warn" || pill.cls === "bad";
    const btn = isPhone ? "mb-btn sm" : "ibx-btn";
    const canUse = !viewer && s.status === "review";
    const canRead = !viewer && (s.kind === "site" || s.kind === "pdf" || sold || pill.cls === "bad");
    // The server keeps this row (a video's transcript, the DM study): no Remove, and its group says why.
    const canRemove = !viewer && s.removable !== false;
    return (
      <div key={s.id} className="wa-krow" data-testid="ai.knowledge.row" data-status={s.status} data-kept={s.removable === false || undefined}>
        <span className="au-kw">{kindTag(s.kind, s.name)}</span>
        <span className="lt">
          <b>{s.name}</b>
          {meta && <small>{meta}</small>}
          {note && <small className={flagged ? "why" : undefined}>{note}</small>}
        </span>
        <span className={canUse || canRead || canRemove || canSell ? "acts" : "acts ro"}>
          {canSell && (
            <button type="button" className={btn} disabled={busy === s.id} onClick={() => void act(s, sold ? "free" : "sell")} data-testid="ai.knowledge.book">
              {sold ? "Use as normal file" : "We sell this"}
            </button>
          )}
          {canUse && (
            <button type="button" className={btn} disabled={busy === s.id} onClick={() => void act(s, "accept")} data-testid="ai.knowledge.use">
              Use it
            </button>
          )}
          {canRead && (
            <button type="button" className={btn} disabled={busy === s.id || isReading} onClick={() => void act(s, "read")} data-testid="ai.knowledge.read">
              {isReading ? "Reading" : "Read now"}
            </button>
          )}
          <span className={`au-pill ${pill.cls}`}>{pill.label}</span>
          {canRemove &&
            (isPhone ? (
              <button type="button" className="mb-ib ghost" aria-label={`Remove ${s.name}`} disabled={busy === s.id} onClick={() => setConfirm(s)} data-testid="ai.knowledge.remove">
                <I name="i-trash" />
              </button>
            ) : (
              <button type="button" className="au-lnk" aria-label={`Remove ${s.name}`} disabled={busy === s.id} onClick={() => setConfirm(s)} data-testid="ai.knowledge.remove">
                Remove
              </button>
            ))}
        </span>
      </div>
    );
  };
  const groups = groupSources(list, KNOWLEDGE_GROUPS);
  const autoRow = !viewer && !embedded && autoLearn !== null && (
    <div className="au-optrow" data-testid="ai.knowledge.auto">
      <span className="lt">
        <b>Use learned answers automatically</b>
        <small>{autoLearn ? "New answers learned from your DMs go live on their own. Remove any you do not like and it will not come back." : "New answers learned from your DMs wait for Use it."}</small>
      </span>
      <Switch on={autoLearn} label="Use learned answers automatically" disabled={busy === "auto"} onChange={(v) => void setAuto(v)} />
    </div>
  );
  // The switch shows before there is a correction. Corrections are the first group, so an empty one goes on top.
  if (autoRow && !groups.some((g) => g.group === "Corrections")) groups.unshift({ group: "Corrections", rows: [] });
  const sources = (
    <>
      {isPhone && !embedded && (
        <div className="au-sech">
          <h2>{plural(list.length, "source")}</h2>
          {!viewer && <span className="small muted">Only you can change these</span>}
        </div>
      )}
      {isPhone && tally}
      <section className={`wa-klist${embedded ? " in" : isPhone ? " au-rlist" : " au-card p0"}`} aria-label="In the knowledge base" data-testid="ai.knowledge.list">
        {!isPhone && (
          <div className="wa-qhead">
            <div className="sect-t">
              <h3>In the knowledge base</h3>
              <small>{plural(list.length, "source")}</small>
            </div>
            {tally}
          </div>
        )}
        {!list.length && <p className="wa-qempty">{viewer ? "Nothing in the knowledge base yet." : "Nothing here yet. Add a file or a link, and the AI starts reading it."}</p>}
        {groups.map((g) => (
          <details key={g.group} className="wa-kfold" open={folds[g.group] ?? g.group === "Corrections"} data-testid="ai.knowledge.group">
            {/* The click is taken over, so what is open is only ever what the state says. */}
            <summary
              className="wa-kgh"
              onClick={(e) => {
                e.preventDefault();
                setFolds((f) => ({ ...f, [g.group]: !(f[g.group] ?? g.group === "Corrections") }));
              }}
            >
              <b>{g.group}</b>
              <span>{g.rows.length}</span>
              {/* What a folded group would hide. */}
              {(["info", "warn", "bad"] as const).map((cls) => {
                const some = g.rows.filter((s) => sourcePill(s.status).cls === cls);
                return some.length > 0 && <span key={cls} className={`au-pill ${cls}`}>{`${some.length} ${sourcePill(some[0]!.status).label.toLowerCase()}`}</span>;
              })}
              <I name="i-chev" className="chev" />
            </summary>
            {/* Rows the server keeps have no Remove: its own reason, once for the group and not on every row. */}
            {!viewer &&
              keptWhy(g.rows).map((why) => (
                <p key={why} className="wa-kwhy" data-testid="ai.knowledge.kept">
                  {why}
                </p>
              ))}
            {g.group === "Corrections" && autoRow}
            {g.rows.map(row)}
          </details>
        ))}
      </section>
    </>
  );
  const dialog = confirm && (
    <Dialog
      phone={isPhone}
      title={confirm.kind === "correction" ? "Remove this correction?" : "Remove this source?"}
      sub={confirm.kind === "correction" ? "The AI forgets this fix and answers the way it did before." : "The AI stops answering from it. You can add it again later."}
      onClose={() => setConfirm(null)}
      foot={
        <>
          <button type="button" className={isPhone ? "mb-btn" : "au-hbtn"} onClick={() => setConfirm(null)}>
            Cancel
          </button>
          <button type="button" className={isPhone ? "mb-btn danger" : "au-hbtn pri"} disabled={busy === confirm.id} onClick={() => void act(confirm, "remove")} data-testid="ai.knowledge.remove.yes">
            {busy === confirm.id ? "Removing..." : "Remove"}
          </button>
        </>
      }
      testId="ai.knowledge.confirm"
    >
      <p className="au-help">{confirm.name}</p>
    </Dialog>
  );

  if (embedded) {
    return (
      <>
        {adders}
        {sources}
        {dialog}
      </>
    );
  }
  const notes = (
    <>
      <div className={isPhone ? "au-slim info" : "au-notice info wa-note"}>
        <I name="i-info" />
        <span className="grow">
          <b>Live from the website, never stored:</b> availability, rates, deposits and promo codes.
        </span>
      </div>
      <div className={isPhone ? "au-slim" : "au-notice wa-note"}>
        <I name="i-shield" />
        <span className="grow">
          <b>Never read:</b> anything behind a login, except what the live sources share.
        </span>
      </div>
    </>
  );
  const ask = <Ask phone={isPhone} clientId={client.id} accounts={accounts} viewer={viewer} />;
  if (isPhone) {
    return (
      <>
        {adders}
        {sources}
        {ask}
        {notes}
        {dialog}
      </>
    );
  }
  return (
    <div className="wa-aigrid">
      <div className="wa-col">
        {adders}
        {sources}
        {notes}
      </div>
      <aside className="wa-side">{ask}</aside>
      {dialog}
    </div>
  );
}

// -----------------------------------------------------------------------------
// Ask the knowledge base: the test route, one chat at a time
// -----------------------------------------------------------------------------

interface Turn {
  q: string;
  out: TestResult;
}

function Ask({ phone, clientId, accounts: loaded, viewer }: { phone: boolean; clientId: string; accounts: ResponderAccount[] | null; viewer: boolean }) {
  const toast = useToast();
  const accounts = loaded ?? [];
  const [acctId, setAcctId] = useState<string | null>(null);
  const [turns, setTurns] = useState<Turn[]>([]);
  const [text, setText] = useState("");
  /** The question on its way. */
  const [asking, setAsking] = useState<string | null>(null);
  const acct = accounts.find((a) => a.accountId === acctId) ?? accounts.find((a) => a.settings.enabled) ?? accounts[0] ?? null;

  const ask = async (q: string) => {
    const question = q.trim();
    if (!question || !acct || asking) return;
    setAsking(question);
    try {
      // The chat so far goes along, so "When is it free?" is about what was asked before (C15).
      const lines = askLines(turns.map((t) => ({ q: t.q, bubbles: t.out.bubbles ?? [] })));
      const books = turns.filter((t) => t.out.book).length;
      const out = await aiResponder.test(clientId, { accountId: acct.accountId, text: question, ...(lines.length ? { lines } : {}), ...(books ? { bookAnswers: books } : {}) });
      setTurns((t) => [...t, { q: question, out }]);
      setText("");
    } catch (e) {
      // The server's sentence says what went wrong with the key or the model: it stands alone.
      const said = saidBy(e);
      if (noRoute(e)) toast.error("This server cannot answer test questions yet.");
      else if (said) toast.error(said);
      else toast.fail("Could not ask the AI", e);
    } finally {
      setAsking(null);
    }
  };

  return (
    <section className={phone ? "mb-card wa-ask" : "au-card wa-ask"} data-testid="ai.knowledge.ask">
      <div className="sect-t">
        <h3>Ask the knowledge base</h3>
        <small>Pick a question</small>
      </div>
      {viewer ? (
        <p className="au-help">Read only. The team can ask it questions here.</p>
      ) : !acct ? (
        <p className="au-help">{loaded ? "Connect an Instagram account first. It answers in that account's voice." : "Loading the accounts..."}</p>
      ) : (
        <>
          {accounts.length > 1 && (
            <label className="au-select">
              <Pf p={PF_ID[acct.platform]} size="xs" />
              <select
                value={acct.accountId}
                onChange={(e) => {
                  setAcctId(e.target.value);
                  setTurns([]);
                }}
                aria-label="Account"
              >
                {accounts.map((a) => (
                  <option key={a.accountId} value={a.accountId}>
                    {acctName(a)}
                  </option>
                ))}
              </select>
              <I name="i-chev" className="chev" />
            </label>
          )}
          <div className="ibx-chips" aria-label="Pick a question">
            {PRESETS.map((p) => (
              <button key={p} type="button" className="ibx-chip" disabled={!!asking} onClick={() => void ask(p)} data-testid="ai.knowledge.preset">
                {p}
              </button>
            ))}
          </div>
          <p className="wa-askctx">
            <span>
              {turns.length ? "Same chat" : "New chat"} on {acctName(acct)}. Nothing is sent.
            </span>
            {turns.length > 0 && (
              <button type="button" className="au-lnk" onClick={() => setTurns([])}>
                New chat
              </button>
            )}
          </p>
          {turns.map((t, i) => (
            <AskTurn key={i} turn={t} book={t.out.book ? turns.slice(0, i + 1).filter((x) => x.out.book).length : 0} />
          ))}
          {asking && (
            <>
              <div className="au-dmcard q">
                <p>{asking}</p>
              </div>
              <p className="au-help" role="status">
                Writing...
              </p>
            </>
          )}
          <form
            className="wa-askf"
            onSubmit={(e) => {
              e.preventDefault();
              void ask(text);
            }}
          >
            <input className={phone ? "mb-input" : "au-input"} type="text" maxLength={1000} value={text} onChange={(e) => setText(e.target.value)} placeholder="Or type your own question" aria-label="Your question" />
            <button type="submit" className={phone ? "mb-btn" : "ibx-btn on"} disabled={!text.trim() || !!asking} data-testid="ai.knowledge.ask.go">
              Ask
            </button>
          </form>
        </>
      )}
    </section>
  );
}

/** One question and what the AI would answer: the bubbles, Live or Stored with the source, and the label. */
function AskTurn({ turn, book }: { turn: Turn; book: number }) {
  const out = turn.out;
  const used = out.used ?? [];
  const quiet = out.action !== "reply" && out.action !== "thanks";
  return (
    <div className="wa-turn" data-testid="ai.knowledge.answer">
      <div className="au-dmcard q">
        <p>{turn.q}</p>
      </div>
      {(out.bubbles ?? []).map((b, i) => (
        <div key={i} className="au-dmcard">
          <p>{b}</p>
        </div>
      ))}
      {quiet && <p className="au-help warn">{out.optOut ? "Opted out: the AI stays quiet in this chat" : out.action === "handoff" ? `It would hand this to your team: ${out.reason}` : out.reason || "No reply needed"}</p>}
      <div className="wa-tres">
        <div className="wa-kvr">
          <span className="k">Source</span>
          <span className="v">
            {used.length
              ? used.map((u, i) => (
                  <span key={i} className="wa-asrc">
                    <span className={`au-pill nodot${u.kind === "live" ? " ok" : ""}`}>{u.kind === "live" ? "Live" : "Stored"}</span>
                    {u.name}
                  </span>
                ))
              : out.source || (out.sources ? `Live sources: ${out.sources.filter((x) => x.ok).length} of ${out.sources.length} read` : "Nothing")}
          </span>
        </div>
        {book > 0 && (
          <div className="wa-kvr">
            <span className="k">Ebook</span>
            <span className="v">
              Free answer {book} of {DM_AI_BOOK_FREE}
            </span>
          </div>
        )}
        <div className="wa-kvr">
          <span className="k">Label</span>
          <span className="v">{out.label ? <LabelPill label={out.label} /> : "No label"}</span>
        </div>
      </div>
    </div>
  );
}
