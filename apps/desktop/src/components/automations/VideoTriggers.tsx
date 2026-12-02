import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import {
  DELAY_MAX_SEC,
  entryFields,
  FORM_LINK_VAR,
  HOURLY_CAP_MAX,
  MAX_VARIANTS,
  NO_LANDING_PAGE,
  VARIANT_HINT,
  VARIANT_HINT_AT,
  VIDEO_TABS,
  YOUTUBE_STUDIO_COMMENTS,
  type EntrySafety,
  type TriggerQuotaView,
  type VideoEntryView,
  type VideoIssue,
  type VideoTab,
} from "@toreroflow/core";
import Pf from "../Pf";
import { CalendarEventCard, CalendarPhoneCardBody } from "../CalendarCard";
import { useToast } from "../Toasts";
import { api, type ClientSummary } from "../../lib/api";
import { openExternal } from "../../lib/external";
import { useIsPhone } from "../../lib/phone";
import { PF_ID } from "../../lib/platforms";
import {
  badgeItems,
  cardGroup,
  deliveryLines,
  entryDirty,
  hasFormLinkVar,
  insertToken,
  moveItem,
  parseWords,
  pickerList,
  pipelineLines,
  previewMessage,
  quotaPct,
  safetySummary,
  type PickerVideo,
  type PipelineView,
} from "../../lib/videoTriggers";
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
 * Reply safety (L1): the YouTube quota meter in the header; each card shows
 * replies, clicks, leads and conversion, and the reply problem with its fix;
 * Step 2 keeps the DM box only for platforms that really DM (Instagram, X),
 * a list of public reply variants for YouTube and TikTok, extra and exclude
 * keywords, the random delay, each channel's hourly cap and the auto-pause,
 * with a Paused banner and Resume; Step 3 previews a chosen variant with the
 * merge fields and "Send me a test reply" runs the whole pipeline dry.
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
  variant: { index: number; of: number } | null;
  wouldSend: { text: string; publicReply: string | null; fallback: string | null } | null;
  problems: string[];
  pipeline?: PipelineView;
}

const DEFAULT_TEXT = "Thanks for commenting! Fill out this quick form and I will send it to you: {form_link}";
type Focus = { kind: "dm" } | { kind: "var"; i: number };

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
  // L1: reply variants, safety settings, each channel's cap, the preview's variant, the quota meter.
  const [replies, setReplies] = useState<string[]>([]);
  const [extra, setExtra] = useState("");
  const [exclude, setExclude] = useState("");
  const [safety, setSafety] = useState<EntrySafety>({ extraKeywords: [], excludeWords: [], delayMinSec: 20, delayMaxSec: 90, autoPauseAfter: 5 });
  const [caps, setCaps] = useState<Record<string, number>>({});
  const [pvVar, setPvVar] = useState(0);
  const [quota, setQuota] = useState<TriggerQuotaView | null>(null);
  const [testing, setTesting] = useState(false);
  const msgRef = useRef<HTMLTextAreaElement>(null);
  const varRefs = useRef<Array<HTMLTextAreaElement | null>>([]);
  const focus = useRef<Focus>({ kind: "dm" });

  const loadVideos = useCallback(
    (keepTab = false) =>
      api
        .get<{ videos: PickerVideo[] }>(`/clients/${client.id}/triggers/videos`)
        .then((r) => {
          setVideos(r.videos);
          if (keepTab) return;
          // Open on the tab that holds the picked video, else the first tab with something on it.
          const pick = r.videos.find((v) => v.postId === selected);
          setTab(pick?.tab ?? (VIDEO_TABS.find((t) => r.videos.some((v) => v.tab === t.id))?.id ?? "upcoming"));
        })
        .catch(() => setVideos((v) => v ?? [])),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [client.id],
  );
  useEffect(() => {
    void loadVideos();
  }, [loadVideos]);
  const loadQuota = useCallback(() => {
    api
      .get<TriggerQuotaView>(`/clients/${client.id}/triggers/quota`)
      .then(setQuota)
      .catch(() => setQuota(null));
  }, [client.id]);
  useEffect(() => {
    loadQuota();
    const t = window.setInterval(loadQuota, 60_000);
    return () => window.clearInterval(t);
  }, [loadQuota]);

  const applyEntry = (e: VideoEntryView, fresh: boolean) => {
    setEntry(e);
    setKeyword(e.keyword);
    setMessage(e.message || (fresh ? DEFAULT_TEXT : ""));
    setReplies(e.replies?.length ? e.replies : fresh ? [DEFAULT_TEXT] : []);
    setAppend(e.appendFormLink);
    setOn(e.platforms.filter((p) => p.on).map((p) => p.platform));
    const s = e.safety ?? { extraKeywords: [], excludeWords: [], delayMinSec: 20, delayMaxSec: 90, autoPauseAfter: 5 };
    setSafety(s);
    setExtra(s.extraKeywords.join(", "));
    setExclude(s.excludeWords.join(", "));
    setCaps(Object.fromEntries(e.platforms.filter((p) => p.accountId && p.hourlyCap != null).map((p) => [p.accountId!, p.hourlyCap!])));
    setPvVar(0);
  };
  const loadEntry = useCallback(async () => {
    if (!selected) return setEntry(null);
    try {
      const e = await api.get<VideoEntryView>(`/clients/${client.id}/triggers/video/${selected}`);
      applyEntry(e, e.platforms.every((p) => !p.ruleId));
      setProblems([]);
      setResults(null);
    } catch (err) {
      toast.fail("Could not load this video's keyword trigger", err);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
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
  const fields = entryFields(on);
  const draftSafety: EntrySafety = { ...safety, extraKeywords: parseWords(extra, 10), excludeWords: parseWords(exclude) };
  const cleanReplies = replies.map((r) => r.trim()).filter(Boolean);
  const dirty = !!entry && entryDirty(entry, { keyword, message, appendFormLink: append, platforms: on, replies, safety: draftSafety, caps });
  const previewPlatform = pv && on.includes(pv) ? pv : (on[0] ?? entry?.platforms.find((p) => p.available)?.platform ?? "instagram");
  const previewRow = entry?.platforms.find((p) => p.platform === previewPlatform);
  const capRows = entry?.platforms.filter((p) => p.hourlyCap != null && p.accountId && p.platform !== "instagram" && (on.includes(p.platform) || p.ruleId)) ?? [];
  const paused = entry?.platforms.filter((p) => p.autoPaused) ?? [];
  const usesLink = hasFormLinkVar(message) || replies.some(hasFormLinkVar);

  const save = async () => {
    if (!selected || !entry) return;
    setSaving(true);
    try {
      // Each channel's cap first, so the entry that comes back shows it.
      for (const p of entry.platforms) {
        if (p.accountId && p.hourlyCap != null && caps[p.accountId] !== undefined && caps[p.accountId] !== p.hourlyCap) {
          await api.put(`/clients/${client.id}/triggers/accounts/${p.accountId}`, { hourlyCap: caps[p.accountId] });
        }
      }
      const e = await api.put<VideoEntryView>(`/clients/${client.id}/triggers/video/${selected}`, {
        keyword: keyword.trim(),
        message: fields.dm ? message.trim() : "",
        appendFormLink: append,
        platforms: on,
        replies: fields.replies ? cleanReplies : [],
        extraKeywords: draftSafety.extraKeywords,
        excludeWords: draftSafety.excludeWords,
        delayMinSec: draftSafety.delayMinSec,
        delayMaxSec: draftSafety.delayMaxSec,
        autoPauseAfter: draftSafety.autoPauseAfter,
      });
      applyEntry(e, false);
      if (!fields.dm) setMessage(message);
      setProblems([]);
      void loadVideos(true);
      toast.success(on.length ? `Saved. ${on.length === 1 ? "It is" : "They are"} on for ${e.title}.` : "Saved. Every platform is off for this video.");
    } catch (err) {
      const body = (err as { body?: { problems?: string[] } }).body;
      setProblems(body?.problems ?? []);
      toast.fail("Could not save the keyword trigger", err);
    } finally {
      setSaving(false);
    }
  };
  const resume = async () => {
    if (!selected) return;
    try {
      const e = await api.post<VideoEntryView>(`/clients/${client.id}/triggers/video/${selected}/resume`, {});
      applyEntry(e, false);
      void loadVideos(true);
      toast.success("Resumed. Replies go out again.");
    } catch (err) {
      toast.fail("Could not resume it", err);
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
    const f = focus.current;
    const el = f.kind === "var" ? varRefs.current[f.i] : msgRef.current;
    if (f.kind === "var" && fields.replies) {
      const list = replies.length ? replies : [""];
      const text = list[f.i] ?? "";
      const r = insertToken(text, token, el?.selectionStart ?? text.length, el?.selectionEnd ?? text.length);
      setReplies(list.map((x, j) => (j === f.i ? r.text : x)));
      window.requestAnimationFrame(() => {
        el?.focus();
        el?.setSelectionRange(r.caret, r.caret);
      });
      return;
    }
    const r = insertToken(message, token, el?.selectionStart ?? message.length, el?.selectionEnd ?? message.length);
    setMessage(r.text);
    window.requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(r.caret, r.caret);
    });
  };
  const runTest = async (text: string) => {
    if (!selected) return;
    setTesting(true);
    try {
      const r = await api.post<{ results: TestResult[] }>(`/clients/${client.id}/triggers/video/${selected}/test`, {
        text,
        keyword: keyword.trim() || undefined,
        message: message.trim(),
        replies: cleanReplies,
        extraKeywords: draftSafety.extraKeywords,
        excludeWords: draftSafety.excludeWords,
        delayMinSec: draftSafety.delayMinSec,
        delayMaxSec: draftSafety.delayMaxSec,
        appendFormLink: append,
        platforms: on,
      });
      setResults(r.results);
    } catch (err) {
      toast.fail("Could not run the test", err);
    } finally {
      setTesting(false);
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
  /** The Fix action for a reply problem: reconnect, open YouTube Studio, or resume. */
  const fix = (issue: VideoIssue, postId: string) => {
    if (issue.fix === "reconnect") void connect(issue.platform ?? "youtube");
    else if (issue.fix === "studio") void openExternal(YOUTUBE_STUDIO_COMMENTS);
    else if (issue.fix === "resume") {
      if (postId !== selected) onSelect(postId);
      else void resume();
    }
  };
  const fixLabel = (issue: VideoIssue) => (issue.fix === "reconnect" ? `Reconnect ${issue.platform === "x" ? "X" : issue.platform === "tiktok" ? "TikTok" : "YouTube"}` : issue.fix === "studio" ? "Open YouTube Studio" : issue.fix === "resume" ? "Resume" : null);

  // ---- Step 1: the calendar's own cards, with the L1 badges and problem under each
  const issueRow = (issue: VideoIssue, postId: string, inEntry = false) => {
    const label = viewer ? null : fixLabel(issue);
    return (
      <div className={`vt-issue${issue.kind === "paused" ? " paused" : ""}`} data-testid={inEntry ? "videotriggers.issue" : `videotriggers.issue.${postId}`}>
        <span className="au-pill warn nodot">{issue.label}</span>
        <span className="vt-issue-why">{issue.reason}</span>
        {label && (
          <button type="button" className={isPhone ? "mb-btn sm" : "ibx-btn"} onClick={() => fix(issue, postId)} data-testid={inEntry ? "videotriggers.fix" : `videotriggers.fix.${postId}`}>
            {label}
          </button>
        )}
      </div>
    );
  };
  const badges = (v: PickerVideo) => {
    const items = badgeItems(v.stats);
    if (!items.length) return null;
    return (
      <ul className="vt-badges" aria-label={`${v.title}: results`} data-testid={`videotriggers.badges.${v.postId}`}>
        {items.map((b) => (
          <li key={b.id} title={b.title} className={b.id === "rate" ? "rate" : undefined}>
            {b.text}
          </li>
        ))}
        {!!v.health?.queued && <li className="q" title={v.health.queuedReason ?? undefined}>{v.health.queued} queued</li>}
      </ul>
    );
  };
  const card = (v: PickerVideo, compact = false) => {
    const g = cardGroup(v);
    if (!g) return null;
    const isSel = v.postId === selected;
    const pick = () => onSelect(isSel && !compact ? null : v.postId);
    const keys = (e: React.KeyboardEvent) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), pick());
    const title = `${v.title}\n${g.targets.map((t) => `${t.platform}: ${t.status}`).join(", ")}`;
    const body = isPhone ? (
      <div className={`mb-post vt-pick${isSel ? " on" : ""}`} role="radio" aria-checked={isSel} aria-label={v.title} tabIndex={0} onClick={pick} onKeyDown={keys} data-testid={`videotriggers.card.${v.postId}`}>
        <div className="mb-postin">
          <CalendarPhoneCardBody group={g} held={false} />
        </div>
        {isSel && <span className="vt-sel">Selected</span>}
      </div>
    ) : (
      <div className={`vt-pick${isSel ? " on" : ""}`} role="radio" aria-checked={isSel} aria-label={v.title} tabIndex={0} onKeyDown={keys} data-testid={`videotriggers.card.${v.postId}`}>
        <CalendarEventCard group={g} held={false} title={title} draggable={false} onClick={pick} />
        {isSel && <span className="vt-sel">Selected</span>}
      </div>
    );
    if (compact) return body;
    return (
      <div key={v.postId} className="vt-cardwrap">
        {body}
        {badges(v)}
        {v.health?.issue && issueRow(v.health.issue, v.postId)}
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
  const varList = replies.length ? replies : [""];
  const setVar = (i: number, text: string) => setReplies(varList.map((x, j) => (j === i ? text : x)));
  const health = entry?.health;
  const issue = health?.issue && health.issue.kind !== "paused" ? health.issue : null;
  const num = (v: string, min: number, max: number) => Math.min(max, Math.max(min, Math.round(Number(v) || 0)));
  const step2 = entry && video && (
    <section className={isPhone ? "mb-card vt-step" : "au-card vt-step"} aria-label="Step 2: the keyword trigger" data-testid="videotriggers.step2">
      <div className="vt-k">Step 2</div>
      <h3 className="vt-h">Keyword trigger for this video</h3>
      <div className="vt-chosen">{card(video, true)}</div>
      {paused.length > 0 && (
        <div className="vt-banner" role="alert" data-testid="videotriggers.paused">
          <span className="vt-banner-t">
            <b>Paused</b>
            <span>
              {paused.map((p) => `${p.label}: ${p.autoPaused!.reason}`).join(" ")}
            </span>
          </span>
          {!viewer && (
            <button type="button" className={isPhone ? "mb-btn pri" : "au-hbtn pri"} onClick={() => void resume()} data-testid="videotriggers.resume">
              Resume
            </button>
          )}
        </div>
      )}
      {issue && issueRow(issue, entry.postId, true)}
      {!!health?.queued && (
        <p className="au-help" data-testid="videotriggers.queued">
          {health.queued} {health.queued === 1 ? "reply is" : "replies are"} queued. {health.queuedReason}
        </p>
      )}
      <div className="au-field">
        <label htmlFor="vt-kw">Trigger keyword</label>
        <input id="vt-kw" className={isPhone ? "mb-input" : "au-input"} maxLength={60} placeholder="GUIDE" value={keyword} disabled={viewer} onChange={(e) => setKeyword(e.target.value)} data-testid="videotriggers.keyword" />
        <p className="au-help">Someone comments this word and gets the message. Capital letters, punctuation and emoji do not matter: link, LINK and "Link." all match.</p>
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
      {fields.dm && (
        <div className="au-field" data-testid="videotriggers.dmfield">
          <label htmlFor="vt-msg">DM message</label>
          <textarea id="vt-msg" ref={msgRef} className={isPhone ? "mb-input au-text" : "au-text"} rows={isPhone ? 5 : 4} maxLength={1000} value={message} disabled={viewer} onFocus={() => (focus.current = { kind: "dm" })} onChange={(e) => setMessage(e.target.value)} data-testid="videotriggers.message" />
          <div className="au-rowsb">
            <span className="au-help">What Instagram and X send privately. {FORM_LINK_VAR} becomes this video's form link.</span>
            <span className="au-count">{message.length} of 1000</span>
          </div>
        </div>
      )}
      {fields.replies && (
        <div className="au-field" data-testid="videotriggers.replies">
          <span className="flab">{fields.replies === "required" ? "Public reply variants" : "Public reply when the X DM cannot go (optional)"}</span>
          <p className="au-help">{fields.replies === "required" ? "YouTube and TikTok post one of these under the comment, picked at random and never the same one twice in a row on a video." : "Variants X posts in public when it cannot DM the person. Empty: it posts the DM message."}</p>
          <ol className="vt-varlist">
            {varList.map((r, i) => (
              <li key={i} className="vt-var" data-testid={`videotriggers.variant.${i}`}>
                <span className="vt-varn" aria-hidden="true">
                  {i + 1}
                </span>
                <textarea
                  ref={(el) => {
                    varRefs.current[i] = el;
                  }}
                  className={isPhone ? "mb-input au-text" : "au-text"}
                  aria-label={`Reply variant ${i + 1}`}
                  rows={2}
                  maxLength={1000}
                  value={r}
                  disabled={viewer}
                  placeholder={i === 0 ? "Here you go {first_name}: {form_link}" : "Another way to say it"}
                  onFocus={() => (focus.current = { kind: "var", i })}
                  onChange={(e) => setVar(i, e.target.value)}
                />
                {!viewer && (
                  <div className="vt-varbtns">
                    <button type="button" className="ibx-btn icon ghost" aria-label={`Move variant ${i + 1} up`} disabled={i === 0} onClick={() => setReplies(moveItem(varList, i, -1))}>
                      <I name="i-chev-u" />
                    </button>
                    <button type="button" className="ibx-btn icon ghost" aria-label={`Move variant ${i + 1} down`} disabled={i === varList.length - 1} onClick={() => setReplies(moveItem(varList, i, 1))}>
                      <I name="i-chev" />
                    </button>
                    <button type="button" className="ibx-btn icon ghost" aria-label={`Remove variant ${i + 1}`} disabled={varList.length === 1 && fields.replies === "required"} onClick={() => setReplies(varList.filter((_, j) => j !== i))} data-testid={`videotriggers.variant.${i}.remove`}>
                      <I name="i-trash" />
                    </button>
                  </div>
                )}
              </li>
            ))}
          </ol>
          {!viewer && (
            <button type="button" className={isPhone ? "mb-btn" : "ibx-btn"} disabled={varList.length >= MAX_VARIANTS} onClick={() => setReplies([...varList, ""])} data-testid="videotriggers.addvariant">
              <I name="i-plus" />
              Add a variant
            </button>
          )}
          {fields.replies === "required" && cleanReplies.length < VARIANT_HINT_AT && (
            <p className="au-help vt-hint" data-testid="videotriggers.varhint">
              {VARIANT_HINT}. {cleanReplies.length} of {VARIANT_HINT_AT} so far.
            </p>
          )}
        </div>
      )}
      {!viewer && (
        <div className="au-vars">
          <button type="button" className="ibx-btn ghost" onClick={() => insert(FORM_LINK_VAR)} data-testid="videotriggers.insert-link">
            Insert form link
          </button>
          <button type="button" className="ibx-btn ghost" onClick={() => insert("{commenter_name}")}>
            + Name
          </button>
          <button type="button" className="ibx-btn ghost" onClick={() => insert("{first_name}")}>
            + First name
          </button>
          <button type="button" className="ibx-btn ghost" onClick={() => insert("{keyword}")}>
            + Keyword
          </button>
          <button type="button" className="ibx-btn ghost" onClick={() => insert("{video_title}")}>
            + Video title
          </button>
        </div>
      )}
      {!usesLink && (
        <button type="button" className="au-optrow" role="switch" aria-checked={append} disabled={viewer} onClick={() => setAppend((a) => !a)} data-testid="videotriggers.append">
          <span className="lt">
            <b>Append form link</b>
            <small>{formLink ? "Adds this video's form link at the end of the message" : "Adds the form link once the landing page exists"}</small>
          </span>
          <span className={`au-tog${append ? " on" : ""}`} aria-hidden="true" />
        </button>
      )}
      <details className="vt-safety" data-testid="videotriggers.safety">
        <summary>
          <span className="lt">
            <b>Reply safety</b>
            <small>{safetySummary(draftSafety, capRows[0] ? (caps[capRows[0].accountId!] ?? capRows[0].hourlyCap) : null)}</small>
          </span>
          <I name="i-chev" />
        </summary>
        <div className="vt-safety-in">
          <label className="au-field">
            <span className="flab">Also triggers on</span>
            <input className={isPhone ? "mb-input" : "au-input"} value={extra} disabled={viewer} placeholder="guide, free guide" onChange={(e) => setExtra(e.target.value)} data-testid="videotriggers.extra" />
            <span className="au-help">Other words that count as the keyword, separated by commas.</span>
          </label>
          <label className="au-field">
            <span className="flab">Never reply when the comment has</span>
            <input className={isPhone ? "mb-input" : "au-input"} value={exclude} disabled={viewer} placeholder="spam, unsubscribe" onChange={(e) => setExclude(e.target.value)} data-testid="videotriggers.exclude" />
          </label>
          <div className="au-field">
            <span className="flab">Wait before each reply</span>
            <div className="vt-range">
              <input type="number" inputMode="numeric" className={isPhone ? "mb-input" : "au-input"} min={0} max={DELAY_MAX_SEC} value={safety.delayMinSec} disabled={viewer} aria-label="Shortest wait in seconds" onChange={(e) => setSafety((s) => ({ ...s, delayMinSec: num(e.target.value, 0, DELAY_MAX_SEC) }))} data-testid="videotriggers.delaymin" />
              <span>to</span>
              <input type="number" inputMode="numeric" className={isPhone ? "mb-input" : "au-input"} min={0} max={DELAY_MAX_SEC} value={safety.delayMaxSec} disabled={viewer} aria-label="Longest wait in seconds" onChange={(e) => setSafety((s) => ({ ...s, delayMaxSec: num(e.target.value, 0, DELAY_MAX_SEC) }))} data-testid="videotriggers.delaymax" />
              <span>seconds, at random</span>
            </div>
          </div>
          {capRows.map((p) => (
            <div className="au-field" key={p.accountId}>
              <span className="flab">
                Replies per hour on @{p.handle} ({p.label.split(" ")[0]})
              </span>
              <div className="vt-range">
                <input type="number" inputMode="numeric" className={isPhone ? "mb-input" : "au-input"} min={1} max={HOURLY_CAP_MAX} value={caps[p.accountId!] ?? p.hourlyCap!} disabled={viewer} aria-label={`Replies per hour on @${p.handle}`} onChange={(e) => setCaps((c) => ({ ...c, [p.accountId!]: num(e.target.value, 1, HOURLY_CAP_MAX) }))} data-testid={`videotriggers.cap.${p.platform}`} />
                <span>the rest wait in the queue</span>
              </div>
            </div>
          ))}
          <div className="au-field">
            <span className="flab">Pause after failed replies in a row</span>
            <div className="vt-range">
              <input type="number" inputMode="numeric" className={isPhone ? "mb-input" : "au-input"} min={0} max={50} value={safety.autoPauseAfter} disabled={viewer} aria-label="Failed replies in a row before it pauses" onChange={(e) => setSafety((s) => ({ ...s, autoPauseAfter: num(e.target.value, 0, 50) }))} data-testid="videotriggers.autopause" />
              <span>0 never pauses</span>
            </div>
          </div>
        </div>
      </details>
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
          <button type="button" className={isPhone ? "mb-btn pri" : "au-hbtn pri"} disabled={saving || !dirty || !keyword.trim() || (fields.dm && !!on.length && !message.trim()) || (fields.replies === "required" && !cleanReplies.length)} onClick={() => void save()} data-testid="videotriggers.save">
            {saving ? "Saving..." : "Save"}
          </button>
        </div>
      )}
    </section>
  );

  // ---- Step 3: what a commenter gets, and a test
  const isReplyPreview = previewRow?.delivery === "reply";
  const pvIdx = Math.min(pvVar, Math.max(0, cleanReplies.length - 1));
  const previewText = isReplyPreview ? (cleanReplies[pvIdx] ?? "") : message;
  const sample = previewMessage(previewText, { title: entry?.title ?? "", formLink, appendFormLink: append, keyword: keyword.trim(), slug: entry?.slug ?? null });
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
      {isReplyPreview && cleanReplies.length > 1 && (
        <div className="vt-varnav" data-testid="videotriggers.previewvariant">
          <button type="button" className="ibx-btn icon ghost" aria-label="Previous variant" onClick={() => setPvVar((pvIdx - 1 + cleanReplies.length) % cleanReplies.length)}>
            <I name="i-chev-l" />
          </button>
          <span aria-live="polite">
            Variant {pvIdx + 1} of {cleanReplies.length}
          </span>
          <button type="button" className="ibx-btn icon ghost" aria-label="Next variant" onClick={() => setPvVar((pvIdx + 1) % cleanReplies.length)}>
            <I name="i-chev-r" />
          </button>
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
        <div className="vt-bubble" data-testid="videotriggers.preview">
          {sample || <span className="muted">Your message shows here.</span>}
        </div>
        <p className="vt-cap">{isReplyPreview ? "Posted as a public reply under the comment" : previewPlatform === "x" ? "Sent as a DM when you already have a chat with them, else as a public reply" : "Sent as a private reply to the comment"}</p>
      </div>
      <p className="au-help">Sample values: {"{commenter_name}"} is Jordan Reyes, {"{keyword}"} is what they typed, {"{slug}"} is this video's landing page.</p>
      {!viewer && (
        <>
          <button type="button" className={isPhone ? "mb-btn pri vt-testreply" : "au-hbtn pri vt-testreply"} disabled={!on.length || testing || !keyword.trim()} onClick={() => void runTest(`${keyword.trim()} please`)} data-testid="videotriggers.testreply">
            {testing ? "Checking..." : "Send me a test reply"}
          </button>
          <div className="au-try">
            <input className={isPhone ? "mb-input" : "au-input"} aria-label="Try a comment" placeholder={`Try a comment, like "${(keyword || "guide").toLowerCase()} please"`} value={tryText} onChange={(e) => (setTryText(e.target.value), setResults(null))} onKeyDown={(e) => e.key === "Enter" && void runTest(tryText)} data-testid="videotriggers.try" />
            <button type="button" className={isPhone ? "mb-btn sm" : "ibx-btn"} onClick={() => void runTest(tryText)} disabled={!on.length} data-testid="videotriggers.test">
              Check
            </button>
          </div>
          {!on.length && <p className="au-help">Switch on a platform to test it.</p>}
          {results && (
            <ul className="vt-results" role="status" data-testid="videotriggers.results">
              {results.map((r) => (
                <li key={r.platform} className={r.matched ? "" : "no"}>
                  <b>{r.label}:</b> {r.matched ? `Matches ${r.keyword}. ${r.delivery === "reply" ? "It would post" : "It would send"}: "${r.wouldSend?.text ?? ""}"` : `No match (${r.reason}).`}
                  {r.matched && pipelineLines(r).length > 0 && (
                    <ul className="vt-pipe">
                      {pipelineLines(r).map((l) => (
                        <li key={l}>{l}</li>
                      ))}
                    </ul>
                  )}
                </li>
              ))}
              <li className="muted">Dry run: nothing was posted on any platform.</li>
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
        {quota?.hasYouTube && (
          <div className={`vt-quota${quota.repliesLeft < 20 ? " low" : ""}`} data-testid="videotriggers.quota">
            <div className="vt-qbar" role="meter" aria-label="YouTube quota used today" aria-valuemin={0} aria-valuemax={quota.budget} aria-valuenow={quota.units} aria-valuetext={quota.line}>
              <span style={{ width: `${quotaPct(quota)}%` }} />
            </div>
            <small>
              {quota.line}
              {quota.queued > 0 ? `. ${quota.queued} queued` : ""}
            </small>
          </div>
        )}
      </div>
      <div className={selected ? "vt-grid" : "vt-grid one"}>
        {step1}
        {step2}
        {step3}
      </div>
    </div>
  );
}
