import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { FORM_LINK_VAR, NO_LANDING_PAGE, VIDEO_TABS, type VideoEntryView, type VideoTab } from "@toreroflow/core";
import Pf from "../Pf";
import { CalendarEventCard, CalendarPhoneCardBody } from "../CalendarCard";
import { useToast } from "../Toasts";
import { api, type ClientSummary } from "../../lib/api";
import { openExternal } from "../../lib/external";
import { useIsPhone } from "../../lib/phone";
import { PF_ID } from "../../lib/platforms";
import { cardGroup, deliveryLines, entryDirty, hasFormLinkVar, insertToken, pickerList, previewMessage, type PickerVideo } from "../../lib/videoTriggers";
import { COPY_SOURCES, defaultCopySource, trackedFromBare } from "../../lib/landing";
import { useAppState } from "../../state/AppState";
import { I } from "./parts";
import "./videotriggers.css";

/**
 * Video keyword triggers (J1, Torerone only; the approved v2 mockup, adapted to
 * the app): Step 1 picks a calendar video from the calendar's own cards, Step 2
 * sets the trigger keyword, the platforms (labelled by what really goes out),
 * the video's form link with Copy and the editable message, Step 3 shows what a
 * commenter gets and tests a sample comment (nothing is sent).
 *
 * Extension point for K1 (landing pages): `extras` renders under the message,
 * where the mockup shows the per-video file row and a leads count.
 */

export interface VideoTriggerExtrasContext {
  postId: string;
  title: string;
  /** https://torerone.com/v/<slug>, or null while the video has no landing page. */
  formLink: string | null;
  /** Reload the entry, e.g. after a landing page was created. */
  reload(): void;
}

interface TestResult {
  platform: string;
  label: string;
  available: boolean;
  matched: boolean;
  keyword: string | null;
  reason: string | null;
  delivery: "dm" | "reply";
  wouldSend: { text: string; publicReply: string | null; fallback: string | null } | null;
  problems: string[];
}

export default function VideoTriggers({ client, selected, onSelect, extras }: { client: ClientSummary; selected: string | null; onSelect(postId: string | null): void; extras?: (ctx: VideoTriggerExtrasContext) => ReactNode }) {
  const isPhone = useIsPhone();
  const toast = useToast();
  const { user } = useAppState();
  const viewer = user?.role === "viewer";
  const [videos, setVideos] = useState<PickerVideo[] | null>(null);
  const [tab, setTab] = useState<VideoTab>("upcoming");
  const [search, setSearch] = useState("");
  const [entry, setEntry] = useState<VideoEntryView | null>(null);
  const [keyword, setKeyword] = useState("");
  const [message, setMessage] = useState("");
  const [append, setAppend] = useState(true);
  const [on, setOn] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const [problems, setProblems] = useState<string[]>([]);
  const [copied, setCopied] = useState(false);
  // L2: which source the copied link is tracked for (the first platform switched on, until changed).
  const [copyFor, setCopyFor] = useState<string | null>(null);
  const [tryText, setTryText] = useState("");
  const [results, setResults] = useState<TestResult[] | null>(null);
  const [pv, setPv] = useState<string | null>(null);
  const msgRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    let live = true;
    api
      .get<{ videos: PickerVideo[] }>(`/clients/${client.id}/triggers/videos`)
      .then((r) => {
        if (!live) return;
        setVideos(r.videos);
        // Open on the tab that holds the picked video, else the first tab with something on it.
        const pick = r.videos.find((v) => v.postId === selected);
        setTab(pick?.tab ?? (VIDEO_TABS.find((t) => r.videos.some((v) => v.tab === t.id))?.id ?? "upcoming"));
      })
      .catch(() => live && setVideos([]));
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client.id]);

  const loadEntry = useCallback(async () => {
    if (!selected) return setEntry(null);
    try {
      const e = await api.get<VideoEntryView>(`/clients/${client.id}/triggers/video/${selected}`);
      setEntry(e);
      setKeyword(e.keyword);
      setMessage(e.message || "Thanks for commenting! Fill out this quick form and I will send it to you: {form_link}");
      setAppend(e.appendFormLink);
      setOn(e.platforms.filter((p) => p.on).map((p) => p.platform));
      setProblems([]);
      setResults(null);
    } catch (err) {
      toast.fail("Could not load this video's keyword trigger", err);
    }
  }, [client.id, selected, toast]);
  useEffect(() => {
    void loadEntry();
  }, [loadEntry]);

  const video = videos?.find((v) => v.postId === selected) ?? null;
  const list = videos ? pickerList(videos, tab, search) : [];
  const counts = Object.fromEntries(VIDEO_TABS.map((t) => [t.id, videos?.filter((v) => v.tab === t.id).length ?? 0]));
  const formLink = entry?.formLinkBare ?? null;
  const copySource = copyFor ?? defaultCopySource(on);
  // The link follows the keyword as typed, so it matches what the DM will carry once saved.
  const copyLink = trackedFromBare(formLink, copySource, keyword);
  const dirty = !!entry && entryDirty(entry, { keyword, message, appendFormLink: append, platforms: on });
  const previewPlatform = pv && on.includes(pv) ? pv : (on[0] ?? entry?.platforms.find((p) => p.available)?.platform ?? "instagram");
  const previewRow = entry?.platforms.find((p) => p.platform === previewPlatform);

  const save = async () => {
    if (!selected) return;
    setSaving(true);
    try {
      const e = await api.put<VideoEntryView>(`/clients/${client.id}/triggers/video/${selected}`, { keyword: keyword.trim(), message: message.trim(), appendFormLink: append, platforms: on });
      setEntry(e);
      setOn(e.platforms.filter((p) => p.on).map((p) => p.platform));
      setProblems([]);
      toast.success(on.length ? `Saved. ${on.length === 1 ? "It is" : "They are"} on for ${e.title}.` : "Saved. Every platform is off for this video.");
    } catch (err) {
      const body = (err as { body?: { problems?: string[] } }).body;
      setProblems(body?.problems ?? []);
      toast.fail("Could not save the keyword trigger", err);
    } finally {
      setSaving(false);
    }
  };
  const copy = async () => {
    if (!copyLink) return;
    try {
      await navigator.clipboard.writeText(copyLink);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      toast.error("Could not copy. Select the link and copy it by hand.");
    }
  };
  const insert = (token: string) => {
    const el = msgRef.current;
    const r = insertToken(message, token, el?.selectionStart ?? message.length, el?.selectionEnd ?? message.length);
    setMessage(r.text);
    window.requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(r.caret, r.caret);
    });
  };
  const test = async () => {
    if (!selected) return;
    try {
      const r = await api.post<{ results: TestResult[] }>(`/clients/${client.id}/triggers/video/${selected}/test`, { text: tryText, keyword: keyword.trim() || undefined, message: message.trim() || undefined, appendFormLink: append, platforms: on });
      setResults(r.results);
    } catch (err) {
      toast.fail("Could not run the test", err);
    }
  };
  const connect = async (platform: string) => {
    try {
      const r = await api.post<{ authUrl?: string }>(`/clients/${client.id}/accounts/${platform}`, {});
      if (r.authUrl) await openExternal(r.authUrl);
      toast.success("Finish connecting in the browser, then sync accounts in Settings.");
    } catch (err) {
      toast.fail("Could not start connecting", err);
    }
  };

  // ---- Step 1: the calendar's own cards
  const card = (v: PickerVideo, compact = false) => {
    const g = cardGroup(v);
    if (!g) return null;
    const isSel = v.postId === selected;
    const pick = () => onSelect(isSel && !compact ? null : v.postId);
    const keys = (e: React.KeyboardEvent) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), pick());
    const title = `${v.title}\n${g.targets.map((t) => `${t.platform}: ${t.status}`).join(", ")}`;
    return isPhone ? (
      <div key={v.postId} className={`mb-post vt-pick${isSel ? " on" : ""}`} role="radio" aria-checked={isSel} aria-label={v.title} tabIndex={0} onClick={pick} onKeyDown={keys} data-testid={`videotriggers.card.${v.postId}`}>
        <div className="mb-postin">
          <CalendarPhoneCardBody group={g} held={false} />
        </div>
        {isSel && <span className="vt-sel">Selected</span>}
      </div>
    ) : (
      <div key={v.postId} className={`vt-pick${isSel ? " on" : ""}`} role="radio" aria-checked={isSel} aria-label={v.title} tabIndex={0} onKeyDown={keys} data-testid={`videotriggers.card.${v.postId}`}>
        <CalendarEventCard group={g} held={false} title={title} draggable={false} onClick={pick} />
        {isSel && <span className="vt-sel">Selected</span>}
      </div>
    );
  };
  const step1 = (
    <section className={isPhone ? "mb-card vt-step" : "au-card vt-step"} aria-label="Step 1: pick a calendar video" data-testid="videotriggers.step1">
      <div className="vt-k">Step 1</div>
      <h3 className="vt-h">Pick a calendar video</h3>
      <p className="au-help">Tap an upcoming, scheduled or published video from the calendar to tie this keyword trigger to it.</p>
      <div className="vt-tools">
        <div className={isPhone ? "ibx-seg ph" : "ibx-seg"} role="tablist" aria-label="Which videos">
          {VIDEO_TABS.map((t) => (
            <button key={t.id} type="button" role="tab" aria-selected={tab === t.id} className={tab === t.id ? "on" : undefined} onClick={() => setTab(t.id)} data-testid={`videotriggers.tab.${t.id}`}>
              {t.label} <span className="cnt">{counts[t.id]}</span>
            </button>
          ))}
        </div>
        <label className="ibx-input round vt-search">
          <I name="i-search" />
          <input type="search" placeholder="Search by title" aria-label="Search calendar videos by title" value={search} onChange={(e) => setSearch(e.target.value)} />
        </label>
      </div>
      {videos === null ? (
        <p className="au-help">Loading the calendar...</p>
      ) : !list.length ? (
        <p className="au-help">{search ? "No video on this tab matches." : tab === "previous" ? "No published videos in the last 90 days." : "Nothing on the calendar here yet."}</p>
      ) : (
        <div className={isPhone ? "vt-cards ph" : "vt-cards"} role="radiogroup" aria-label="Calendar videos">
          {list.map((v) => card(v))}
        </div>
      )}
    </section>
  );

  // ---- Step 2: the rule entry
  const step2 = entry && video && (
    <section className={isPhone ? "mb-card vt-step" : "au-card vt-step"} aria-label="Step 2: the keyword trigger" data-testid="videotriggers.step2">
      <div className="vt-k">Step 2</div>
      <h3 className="vt-h">Keyword trigger for this video</h3>
      <div className="vt-chosen">{card(video, true)}</div>
      <div className="au-field">
        <label htmlFor="vt-kw">Trigger keyword</label>
        <input id="vt-kw" className={isPhone ? "mb-input" : "au-input"} maxLength={60} placeholder="GUIDE" value={keyword} disabled={viewer} onChange={(e) => setKeyword(e.target.value)} data-testid="videotriggers.keyword" />
        <p className="au-help">Someone comments this word and gets the message. Capital letters do not matter.</p>
      </div>
      <div className="au-field">
        <span className="flab">Platforms</span>
        <div className="vt-chips" role="group" aria-label="Platforms">
          {entry.platforms.map((p) => {
            const isOn = on.includes(p.platform);
            return (
              <button
                key={p.platform}
                type="button"
                role="switch"
                aria-checked={isOn}
                className={`vt-chip${isOn ? " on" : ""}`}
                disabled={viewer || !p.available}
                title={p.reason ?? p.note}
                onClick={() => setOn((x) => (isOn ? x.filter((y) => y !== p.platform) : [...x, p.platform]))}
                data-testid={`videotriggers.platform.${p.platform}`}
              >
                <Pf p={PF_ID[p.platform]} size="xs" />
                {p.label}
              </button>
            );
          })}
        </div>
        <ul className="vt-notes">
          {deliveryLines(entry, on).map((l) => (
            <li key={l}>{l}</li>
          ))}
          {entry.platforms
            .filter((p) => p.on && p.waiting)
            .map((p) => (
              <li key={`w-${p.platform}`} className="warn">
                {p.label}: {p.waiting}.
              </li>
            ))}
        </ul>
        {!viewer && entry.platforms.some((p) => p.platform === "x" && !p.available) && (
          <button type="button" className={isPhone ? "mb-btn sm" : "ibx-btn"} onClick={() => void connect("x")}>
            Connect X
          </button>
        )}
      </div>
      <div className="au-field">
        <span className="flab">Video form link</span>
        <div className="vt-copyrow" data-testid="videotriggers.formlink">
          {formLink ? (
            <>
              <select className={isPhone ? "mb-input vt-copyfor" : "au-input vt-copyfor"} value={copySource} onChange={(e) => setCopyFor(e.target.value)} aria-label="Copy the link for" data-testid="videotriggers.copyfor">
                {COPY_SOURCES.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.label}
                  </option>
                ))}
              </select>
              <input className={isPhone ? "mb-input vt-url" : "au-input vt-url"} readOnly value={copyLink ?? ""} aria-label="This video's form link" onFocus={(e) => e.currentTarget.select()} data-testid="videotriggers.link" />
              <button type="button" className={isPhone ? "mb-btn pri vt-copy" : "au-hbtn pri vt-copy"} onClick={() => void copy()} aria-live="polite" data-testid="videotriggers.copy">
                {copied ? "Copied" : "Copy"}
              </button>
            </>
          ) : (
            <span className="vt-nolink">{entry.formLinkNote ?? NO_LANDING_PAGE}</span>
          )}
        </div>
      </div>
      <div className="au-field">
        <label htmlFor="vt-msg">{on.length && on.every((p) => p === "tiktok" || p === "youtube") ? "Reply message" : "DM or reply message"}</label>
        <textarea id="vt-msg" ref={msgRef} className={isPhone ? "mb-input au-text" : "au-text"} rows={isPhone ? 5 : 4} maxLength={1000} value={message} disabled={viewer} onChange={(e) => setMessage(e.target.value)} data-testid="videotriggers.message" />
        <div className="au-rowsb">
          <span className="au-help">Your own words. {FORM_LINK_VAR} becomes this video's form link.</span>
          <span className="au-count">{message.length} of 1000</span>
        </div>
        {!viewer && (
          <div className="au-vars">
            <button type="button" className="ibx-btn ghost" onClick={() => insert(FORM_LINK_VAR)} data-testid="videotriggers.insert-link">
              Insert form link
            </button>
            <button type="button" className="ibx-btn ghost" onClick={() => insert("{first_name}")}>
              + First name
            </button>
            <button type="button" className="ibx-btn ghost" onClick={() => insert("{video_title}")}>
              + Video title
            </button>
          </div>
        )}
        {!hasFormLinkVar(message) && (
          <button type="button" className="au-optrow" role="switch" aria-checked={append} disabled={viewer} onClick={() => setAppend((a) => !a)} data-testid="videotriggers.append">
            <span className="lt">
              <b>Append form link</b>
              <small>{formLink ? "Adds this video's form link at the end of the message" : "Adds the form link once the landing page exists"}</small>
            </span>
            <span className={`au-tog${append ? " on" : ""}`} aria-hidden="true" />
          </button>
        )}
      </div>
      {extras?.({ postId: entry.postId, title: entry.title, formLink, reload: () => void loadEntry() })}
      {problems.length > 0 && (
        <ul className="au-problems" aria-label="Before it can save">
          {problems.map((p) => (
            <li key={p}>{p}</li>
          ))}
        </ul>
      )}
      {!viewer && (
        <div className="vt-save">
          <span className="au-help">{dirty ? "Not saved yet." : on.length ? "Saved and on." : "Saved. Nothing is on."}</span>
          <button type="button" className={isPhone ? "mb-btn pri" : "au-hbtn pri"} disabled={saving || !dirty || !keyword.trim() || !message.trim()} onClick={() => void save()} data-testid="videotriggers.save">
            {saving ? "Saving..." : "Save"}
          </button>
        </div>
      )}
    </section>
  );

  // ---- Step 3: what a commenter gets, and a test
  const sample = previewMessage(message, { title: entry?.title ?? "", formLink, appendFormLink: append });
  const step3 = entry && (
    <section className={isPhone ? "mb-card vt-step" : "au-card vt-step"} aria-label="Step 3: what a commenter gets" data-testid="videotriggers.step3">
      <div className="vt-k">Step 3</div>
      <h3 className="vt-h">What a commenter gets</h3>
      {on.length > 1 && (
        <div className={isPhone ? "ibx-seg ph" : "ibx-seg"} role="tablist" aria-label="Preview platform">
          {on.map((p) => (
            <button key={p} type="button" role="tab" aria-selected={previewPlatform === p} className={previewPlatform === p ? "on" : undefined} onClick={() => setPv(p)}>
              {entry.platforms.find((x) => x.platform === p)?.label ?? p}
            </button>
          ))}
        </div>
      )}
      <div className="vt-phone">
        <div className="vt-ph-h">
          <span className="vt-av">{client.name.slice(0, 1).toUpperCase()}</span>
          <span>
            <b>@{previewRow?.handle ?? client.name.toLowerCase()}</b>
            <small>{previewRow?.label ?? "Automated keyword reply"}</small>
          </span>
        </div>
        <div className="vt-cmt">
          <small>Comment on the linked video</small>
          @jordan_r commented: <b>{keyword || "KEYWORD"}</b>
        </div>
        <div className="vt-bubble">{sample || <span className="muted">Your message shows here.</span>}</div>
        <p className="vt-cap">{previewRow?.delivery === "reply" ? "Posted as a public reply under the comment" : previewPlatform === "x" ? "Sent as a DM when you already have a chat with them, else as a public reply" : "Sent as a private reply to the comment"}</p>
      </div>
      {!viewer && (
        <>
          <div className="au-try">
            <input className={isPhone ? "mb-input" : "au-input"} aria-label="Try a comment" placeholder={`Try a comment, like "${(keyword || "guide").toLowerCase()} please"`} value={tryText} onChange={(e) => (setTryText(e.target.value), setResults(null))} onKeyDown={(e) => e.key === "Enter" && void test()} data-testid="videotriggers.try" />
            <button type="button" className={isPhone ? "mb-btn sm" : "ibx-btn"} onClick={() => void test()} disabled={!on.length} data-testid="videotriggers.test">
              Check
            </button>
          </div>
          {!on.length && <p className="au-help">Switch on a platform to test it.</p>}
          {results && (
            <ul className="vt-results" role="status" data-testid="videotriggers.results">
              {results.map((r) => (
                <li key={r.platform} className={r.matched ? "" : "no"}>
                  <b>{r.label}:</b> {r.matched ? `Matches ${r.keyword}. ${r.delivery === "reply" ? "It would reply" : "It would send"}: "${r.wouldSend?.text ?? ""}"` : `No match (${r.reason}).`}
                </li>
              ))}
              <li className="muted">Nothing was sent.</li>
            </ul>
          )}
        </>
      )}
    </section>
  );

  return (
    <div className={isPhone ? "vt ph" : "vt"} data-testid="videotriggers">
      <div className="vt-head">
        <h2>Video keyword triggers</h2>
        <span className="au-pill nodot">Torerone only</span>
      </div>
      <div className={selected ? "vt-grid" : "vt-grid one"}>
        {step1}
        {step2}
        {step3}
      </div>
    </div>
  );
}
