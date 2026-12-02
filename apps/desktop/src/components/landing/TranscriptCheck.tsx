import { useEffect, useMemo, useRef, useState } from "react";
import { normalizeKeyword, scanCta, transcriptFromFile, transcriptFromSegments, type CtaHit } from "@toreroflow/core";
import { api, type MediaAssetInfo } from "../../lib/api";
import { oneClickGate, snippetParts, type CtaChoice } from "../../lib/landing";
import { useToast } from "../Toasts";
import "./landing.css";

/**
 * The upload flow's "Transcript check" (K1, Torerone only): does the video
 * ask people to comment a keyword? Reads the video's stored transcript, or one
 * pasted or loaded from a .txt/.srt/.vtt file, or transcribes the video on the
 * spot (the local whisper container, no AI spend). Re-scans as the text
 * changes, and on Re-scan. Shows the keyword and the line it came from, lets
 * an alternative be picked or the keyword edited, and holds the one-click
 * "Create landing page & keyword rule" button, off with its reason beside it
 * when nothing was found.
 *
 * The button needs the video on the calendar. Pressed before that, it opens
 * Schedule, and the page and rule are made the moment the video is scheduled
 * (onCreate with the choice; UploadSchedule finishes it).
 */
export default function TranscriptCheck({
  asset,
  phone,
  onChoice,
  onCreate,
  busy,
}: {
  asset: MediaAssetInfo;
  phone: boolean;
  onChoice(choice: CtaChoice | null): void;
  onCreate(choice: CtaChoice): void;
  busy: boolean;
}) {
  const toast = useToast();
  const [text, setText] = useState("");
  const [source, setSource] = useState<"none" | "stored" | "pasted" | "file" | "transcribed">("none");
  const [fileName, setFileName] = useState<string | null>(null);
  const [loading, setLoading] = useState(asset.hasTranscript);
  const [transcribing, setTranscribing] = useState(false);
  const [scanned, setScanned] = useState(() => scanCta(""));
  const [keyword, setKeyword] = useState("");
  const [manual, setManual] = useState(false);
  const [open, setOpen] = useState(!asset.hasTranscript);
  const fileInput = useRef<HTMLInputElement>(null);
  const id = `tc-${asset.id}`;

  // The stored transcript, when the video has one.
  useEffect(() => {
    if (!asset.hasTranscript) return;
    let live = true;
    api
      .get<{ transcript: unknown }>(`/media/${asset.id}/transcript`)
      .then((r) => {
        if (!live) return;
        const t = transcriptFromSegments(r.transcript);
        if (t) {
          setText(t);
          setSource("stored");
        }
      })
      .catch(() => undefined)
      .finally(() => live && setLoading(false));
    return () => {
      live = false;
    };
  }, [asset.id, asset.hasTranscript]);

  // Re-scan automatically when the transcript changes (a short pause so typing stays smooth).
  useEffect(() => {
    const t = window.setTimeout(() => rescan(text), 250);
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [text]);

  function rescan(t: string) {
    const s = scanCta(t);
    setScanned(s);
    // A new best keyword replaces the pick, unless the keyword is being typed by hand.
    if (!manual) setKeyword(s.best?.keyword ?? "");
  }

  const gate = oneClickGate(scanned, { keyword, manual });
  const choice: CtaChoice | null = gate.enabled ? { keyword: normalizeKeyword(keyword), manual, transcript: text } : null;
  const choiceKey = choice ? `${choice.keyword}|${choice.manual}` : "";
  useEffect(() => {
    onChoice(choice);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [choiceKey, text]);

  const hits = useMemo<CtaHit[]>(() => (scanned.best ? [scanned.best, ...scanned.alternatives] : []), [scanned]);
  const shown = hits.find((h) => h.keyword === normalizeKeyword(keyword)) ?? scanned.best;

  const transcribe = async () => {
    setTranscribing(true);
    try {
      const r = await api.post<{ transcript: unknown }>(`/media/${asset.id}/transcribe`, {});
      const t = transcriptFromSegments(r.transcript);
      setText(t);
      setSource("transcribed");
      if (!t) toast.fail("No words came back", new Error("the transcription was empty"));
    } catch (err) {
      toast.fail("Could not transcribe the video", err);
    } finally {
      setTranscribing(false);
    }
  };

  const loadFile = async (f: File) => {
    if (f.size > 2 * 1024 * 1024) return toast.fail("That file is too big for a transcript", new Error("transcripts are text; 2 MB at most"));
    const t = transcriptFromFile(f.name, await f.text());
    setText(t);
    setSource("file");
    setFileName(f.name);
    setOpen(true);
  };

  const sourceLine =
    loading ? "Reading the video's transcript..."
    : source === "stored" ? "From the video's transcript."
    : source === "transcribed" ? "Transcribed from the video just now."
    : source === "file" ? `From ${fileName}.`
    : source === "pasted" ? "Pasted."
    : "No transcript yet. Transcribe the video, paste the words or load a .txt, .srt or .vtt file.";

  return (
    <section className={`lp-tc${phone ? " ph" : ""}`} aria-labelledby={`${id}-h`} data-testid={`landing.check.${asset.id}`}>
      <div className="lp-tch">
        <h4 id={`${id}-h`}>Transcript check</h4>
        {scanned.best ? (
          <span className="tag ok lp-found" data-testid="landing.check.found">
            Keyword found: {scanned.best.keyword}
          </span>
        ) : text.trim() ? (
          <span className="tag lp-none" data-testid="landing.check.none">No keyword</span>
        ) : null}
      </div>
      <p className="lp-src">{sourceLine}</p>

      <div className="lp-tools">
        {!text.trim() && !loading && (
          <button type="button" className="btn ghost" onClick={() => void transcribe()} disabled={transcribing || !!asset.sourceDeletedAt} data-testid="landing.check.transcribe">
            {transcribing ? "Transcribing..." : "Transcribe video"}
          </button>
        )}
        <button type="button" className="btn ghost" onClick={() => fileInput.current?.click()} data-testid="landing.check.file">
          Load .txt, .srt or .vtt
        </button>
        <button type="button" className="btn ghost" aria-expanded={open} aria-controls={`${id}-text`} onClick={() => setOpen((v) => !v)}>
          {open ? "Hide transcript" : text.trim() ? "Edit transcript" : "Paste transcript"}
        </button>
        <button type="button" className="btn ghost" onClick={() => rescan(text)} disabled={!text.trim()} data-testid="landing.check.rescan">
          Re-scan
        </button>
        <input
          ref={fileInput}
          type="file"
          accept=".txt,.srt,.vtt,text/plain,text/vtt,application/x-subrip"
          hidden
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) void loadFile(f);
            e.target.value = "";
          }}
        />
      </div>

      {open && (
        <div className="captionbox lp-text">
          <label className="vh" htmlFor={`${id}-text`}>
            Transcript
          </label>
          <textarea
            id={`${id}-text`}
            value={text}
            placeholder="Paste what is said in the video. A line like 'comment GUIDE below' is what the check looks for."
            onChange={(e) => {
              setText(e.target.value);
              setSource("pasted");
            }}
            data-testid="landing.check.text"
          />
        </div>
      )}

      {shown && !manual ? (
        <div className="lp-hit" data-testid="landing.check.hit">
          <p className="lp-snip">
            <span className="vh">Matched line: </span>
            {snippetParts(shown).map((p, i) => (p.mark ? <mark key={i}>{p.text}</mark> : <span key={i}>{p.text}</span>))}
          </p>
          {hits.length > 1 && (
            <div className="lp-alts" role="radiogroup" aria-label="Keywords the transcript asks for">
              {hits.map((h) => (
                <button key={h.keyword} type="button" role="radio" aria-checked={normalizeKeyword(keyword) === h.keyword} className={`lp-chip${normalizeKeyword(keyword) === h.keyword ? " on" : ""}`} onClick={() => setKeyword(h.keyword)}>
                  {h.keyword}
                </button>
              ))}
            </div>
          )}
          <label className="lp-kw">
            <span>Keyword</span>
            <input className="field-in" value={keyword} maxLength={40} onChange={(e) => setKeyword(e.target.value.toUpperCase())} aria-describedby={`${id}-why`} data-testid="landing.check.keyword" />
          </label>
        </div>
      ) : text.trim() && !scanned.best ? (
        <div className="lp-warn" role="status" data-testid="landing.check.warning">
          No comment keyword found in the transcript. Add a line like 'comment GUIDE below' or type the keyword.
        </div>
      ) : null}

      <label className="lp-manual">
        <input
          type="checkbox"
          checked={manual}
          onChange={(e) => {
            setManual(e.target.checked);
            if (!e.target.checked) setKeyword(scanned.best?.keyword ?? "");
            else setKeyword("");
          }}
          data-testid="landing.check.manual"
        />
        <span>Type my own keyword{scanned.best ? " instead" : ""} (the video does not have to say it)</span>
      </label>
      {manual && (
        <label className="lp-kw">
          <span>Keyword</span>
          <input className="field-in" value={keyword} maxLength={40} placeholder="GUIDE" onChange={(e) => setKeyword(e.target.value.toUpperCase())} aria-describedby={`${id}-why`} data-testid="landing.check.manual-keyword" />
        </label>
      )}

      <div className="lp-go">
        <button type="button" className="btn pri lp-oneclick" disabled={!gate.enabled || busy} onClick={() => choice && onCreate(choice)} aria-describedby={`${id}-why`} data-testid="landing.oneclick">
          {busy ? "Creating..." : "Create landing page & keyword rule"}
        </button>
        <span id={`${id}-why`} className={`lp-why${gate.enabled ? "" : " off"}`} data-testid="landing.oneclick.reason">
          {gate.enabled ? `Opens Schedule first. The torerone.com page and the ${normalizeKeyword(keyword)} rule are made as soon as the video is on the calendar.` : gate.reason}
        </span>
      </div>
    </section>
  );
}
