import { useEffect, useState } from "react";
import { bestSlot } from "../components/BestTimes";
import { mmss } from "../components/mobile/ThumbPlayer";
import Modal from "./Modal";
import SopPanel, { sopRequired } from "../components/SopPanel";
import GlassDateTime from "../components/GlassDateTime";
import Pf from "../components/Pf";
import Select from "../components/Select";
import { useToast } from "../components/Toasts";
import {
  api,
  fileUrl,
  videoLabel,
  type AudioCatalog,
  type ClientPost,
  type AudioTrack,
  type MediaAssetInfo,
  type YouTubePlaylistInfo,
} from "../lib/api";
import { PF_ID, SURFACE_LABEL, type Platform } from "../lib/platforms";
import { tickedByDefault, uploadAccounts } from "../lib/linkedin";
import { useAppState } from "../state/AppState";
import {
  captionFor,
  composeCaption,
  instagramVideoError,
  linkedinCaptionPrefill,
  linkedinCounter,
  linkedinPostedWords,
  scheduleTimeError,
  youtubeTitleFor,
} from "@toreroflow/core";
import LinkedInCaption, { type LinkedInUploadCheck } from "../components/LinkedInCaption";
import { schedulePlatformBlock } from "../lib/shortsSchedule";
import { useIsPhone } from "../lib/phone";
import PhoneFold from "../components/mobile/PhoneFold";
import DateTimeSheet from "../components/mobile/DateTimeSheet";
import { YT_CATEGORIES } from "../lib/youtube";
import {
  AudioNameField,
  CaptionField,
  HandleChips,
  LocationField,
  SwitchRow,
  TikTokFields,
  TrialChoice,
} from "../components/PostDetails";
import {
  captionProblems,
  igPhotoBody,
  TIKTOK_DEFAULTS,
  TIKTOK_PRIVACY,
  tiktokBody,
  tkTouched,
  type TikTokChoice,
} from "../lib/postDetails";

interface ScheduleModalProps {
  asset: MediaAssetInfo;
  onClose: () => void;
  onScheduled: () => void;
  /** Rendered inside a routed page rather than over the screen. */
  inline?: boolean;
  /**
   * Set by a host page that shows the SOP itself. Undefined means this modal
   * shows the SOP and its own acknowledgement checkbox.
   */
  sopAcknowledged?: boolean;
}

/** Local-time value for <input type="datetime-local">, minutes precision. */
function localInputValue(d: Date): string {
  const pad = (n: number) => n.toString().padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}


export default function ScheduleModal({
  asset,
  onClose,
  onScheduled,
  inline = false,
  sopAcknowledged,
}: ScheduleModalProps) {
  const { selectedClient } = useAppState();
  const hostOwnsSop = sopAcknowledged !== undefined;
  const [ownAck, setOwnAck] = useState(false);
  // Per-post switch for the client's caption block; the server composes.
  const [useBlock, setUseBlock] = useState(true);
  const hasBlock = Boolean(selectedClient?.captionBlock?.trim() || selectedClient?.captionKeywords?.length);
  const draft = asset.draftCopy ?? {};
  const originalCaption = captionFor("instagram", draft);
  // The caption every platform gets, editable here; the live checker counts
  // what actually posts (the client's block and the hashtags included).
  const [caption, setCaption] = useState(originalCaption);
  const captionEdited = caption !== originalCaption;
  const finalCaption = selectedClient
    ? composeCaption({ caption, title: draft.name, useBlock }, selectedClient)
    : caption;
  const hashtagLine = (draft.hashtags ?? []).map((h) => `#${h.replace(/^#/, "")}`).join(" ");
  const postedWords = [finalCaption, hashtagLine].filter(Boolean).join("\n\n");
  const sopAck = hostOwnsSop ? sopAcknowledged : ownAck;
  // A gentle reminder only; never disables scheduling.
  const sopReminder = sopRequired(selectedClient?.sop) && !sopAck;
  const toast = useToast();
  const isCarousel = asset.kind === "carousel";
  // A carousel or image post can only go where images go: Instagram takes up
  // to 10 as a media list, TikTok takes them as a photo post. The rest are
  // shown switched off with the reason, never silently missing.
  // Never X; LinkedIn on Torerone only (J2).
  const allConnected = uploadAccounts(selectedClient);
  const blockedWhy = (platform: Platform): string | null => schedulePlatformBlock(platform, asset);
  const shortsMessage = !isCarousel ? blockedWhy("youtube") : null;
  const connected = allConnected.filter((a) => !blockedWhy(a.platform));
  // The exact accounts ticked. Platform alone stopped being an address the
  // day a client got a second page on the same platform.
  const [accountIds, setAccountIds] = useState<string[]>(connected.filter(tickedByDefault).map((a) => a.id));
  const platforms = [
    ...new Set(
      connected.filter((a) => accountIds.includes(a.id)).map((a) => a.platform),
    ),
  ] as Platform[];
  const isPhone = useIsPhone();
  const [pickingWhen, setPickingWhen] = useState(false);
  const [when, setWhen] = useState(() =>
    localInputValue(new Date(Date.now() + 10 * 60_000)),
  );
  const [busy, setBusy] = useState<"schedule" | "now" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirmNow, setConfirmNow] = useState(false);

  // Instagram-only options, applied to this scheduling action.
  const [igTrial, setIgTrial] = useState(false);
  const [igGraduate, setIgGraduate] = useState<"MANUAL" | "SS_PERFORMANCE">("MANUAL");
  const [igCollaborators, setIgCollaborators] = useState<string[]>([]);
  const [igUserTags, setIgUserTags] = useState<string[]>([]);
  const [igLocation, setIgLocation] = useState("");
  const [igAudioName, setIgAudioName] = useState("");
  /** A catalog track, its two volumes, and the picker's own state. */
  const [igTrack, setIgTrack] = useState<AudioTrack | null>(null);
  const [igAudioVolume, setIgAudioVolume] = useState(100);
  const [igVideoVolume, setIgVideoVolume] = useState(100);
  const [igAudioOpen, setIgAudioOpen] = useState(false);
  const [igAudioType, setIgAudioType] = useState<"music" | "original_sound">("music");
  const [igAudioSearch, setIgAudioSearch] = useState("");
  const [igCatalog, setIgCatalog] = useState<AudioCatalog | null>(null);
  const [igAudioBusy, setIgAudioBusy] = useState(false);
  const [igShareToFeed, setIgShareToFeed] = useState(true);
  const [igFirstComment, setIgFirstComment] = useState("");
  const [igAiLabel, setIgAiLabel] = useState(false);
  /** A story is a second post, not a setting on the reel. */
  const [igAlsoStory, setIgAlsoStory] = useState(false);

  // YouTube-only options, applied to this scheduling action.
  const [ytVisibility, setYtVisibility] = useState("");
  const [ytKids, setYtKids] = useState(false);
  const [ytAiLabel, setYtAiLabel] = useState(false);
  const [ytFirstComment, setYtFirstComment] = useState("");
  const [ytCategoryId, setYtCategoryId] = useState("");
  const [ytPlaylistId, setYtPlaylistId] = useState("");
  const [ytPlaylists, setYtPlaylists] = useState<YouTubePlaylistInfo[] | null>(null);

  // The phone's best-time chip reads the same history the best-times widget
  // uses, once, quietly; scheduling never waits for it.
  const [historyPosts, setHistoryPosts] = useState<ClientPost[]>([]);
  useEffect(() => {
    if (!isPhone || !selectedClient) return;
    api
      .get<{ posts: ClientPost[] }>(`/clients/${selectedClient.id}/analytics/posts`)
      .then((r) => setHistoryPosts(r.posts))
      .catch(() => setHistoryPosts([]));
  }, [isPhone, selectedClient]);
  const best = isPhone ? bestSlot(historyPosts) : null;

  // The reel options make no sense on a set of images: a carousel or image
  // gets only collaborators, people tags and a location, and no YouTube.
  const igSelected = platforms.includes("instagram") && !isCarousel;
  const igPhoto = platforms.includes("instagram") && isCarousel;
  const ytSelected = platforms.includes("youtube") && !isCarousel;
  const tkSelected = platforms.includes("tiktok");
  const [tk, setTk] = useState<TikTokChoice>(TIKTOK_DEFAULTS);
  /*
   * Instagram takes a single video as a reel, up to 15 minutes and 300MB, and
   * has no feed-video road for anything longer. A video past that is blocked
   * here in the same words the API refuses with. Size is not known to this
   * screen; the API checks it and its message lands in the error line.
   */
  const igVideoProblem = igSelected ? instagramVideoError(asset.durationSec) : null;
  /** The catalog is per account; the first Instagram target owns the lookup. */
  const igAccountId =
    connected.find((a) => a.platform === "instagram" && accountIds.includes(a.id))?.id ?? null;
  const tkCarousel = isCarousel && platforms.includes("tiktok");
  const [tkAutoMusic, setTkAutoMusic] = useState(false);

  /*
   * LinkedIn's own caption box (L3, items 25 and 26, Torerone only; LinkedIn
   * is only offered on Torerone). Filled once, when LinkedIn is first ticked,
   * with the caption and the video's landing page link (utm_source=linkedin,
   * utm_medium=post); the preflight on the file comes back with it. What is in
   * the box is what posts, then the hashtags, as the counter shows.
   */
  const liSelected = platforms.includes("linkedin") && !isCarousel;
  const [liCheck, setLiCheck] = useState<LinkedInUploadCheck | null>(null);
  const [liCaption, setLiCaption] = useState<string | null>(null);
  useEffect(() => {
    if (!liSelected || !selectedClient || liCheck) return;
    let live = true;
    api
      .get<LinkedInUploadCheck>(`/clients/${selectedClient.id}/linkedin/upload-check?assetId=${encodeURIComponent(asset.id)}`)
      .catch((): LinkedInUploadCheck => ({ slug: "", link: null, existing: false, problems: [], unchecked: true }))
      .then((r) => {
        if (!live) return;
        setLiCheck(r);
        setLiCaption((c) => c ?? linkedinCaptionPrefill(finalCaption, r.link));
      });
    return () => {
      live = false;
    };
    // finalCaption is read once, when the box is filled; later edits to the shared caption leave the box alone.
  }, [liSelected, selectedClient, asset.id, liCheck]);
  const liWords = linkedinPostedWords(liCaption ?? "", draft.hashtags ?? []);
  const liCount = linkedinCounter(liWords);
  const sharedPlatforms = liSelected ? platforms.filter((p) => p !== "linkedin") : platforms;

  // One-line summaries for the phone's folded option rows.
  const tkOn = [tk.allowComment && "comments", ...(isCarousel ? [] : [tk.allowDuet && "duet", tk.allowStitch && "stitch"])].filter(Boolean) as string[];
  const tkSummary = `${TIKTOK_PRIVACY.find((p) => p.value === tk.privacyLevel)?.label ?? "Everyone"} · ${
    tkOn.length ? `${tkOn.length > 1 ? `${tkOn.slice(0, -1).join(", ")} and ${tkOn[tkOn.length - 1]}` : tkOn[0]} on` : isCarousel ? "comments off" : "comments, duet and stitch off"
  }`;
  const igSummary = `Main feed ${igShareToFeed ? "on" : "off"} · ${igTrial ? "trial reel" : "not a trial"} · ${
    igCollaborators.length ? `${igCollaborators.length} collaborator${igCollaborators.length > 1 ? "s" : ""}` : "no collaborators"
  }`;
  const ytSummary = `${ytVisibility ? ytVisibility[0].toUpperCase() + ytVisibility.slice(1) : "Public"} · ${
    YT_CATEGORIES.find(([id]) => id === ytCategoryId)?.[1] ?? "default category"
  } · ${ytPlaylists?.find((p) => p.id === ytPlaylistId)?.title ?? "no playlist"}`;

  // Playlists load once, the first time the YouTube section shows. A quiet
  // failure: the operator can always schedule without one.
  useEffect(() => {
    if (!ytSelected || !selectedClient || ytPlaylists !== null) return;
    api
      .get<{ playlists: YouTubePlaylistInfo[] }>(
        `/clients/${selectedClient.id}/external/youtube/playlists`,
      )
      .then((r) => setYtPlaylists(r.playlists))
      .catch(() => setYtPlaylists([]));
  }, [ytSelected, selectedClient, ytPlaylists]);

  /*
   * The catalog loads when the picker opens and again as the operator types.
   *
   * Debounced because every keystroke is a call that reaches Meta, and
   * cancelled on unmount so a slow search cannot land on a closed modal. The
   * unavailable answer is kept rather than discarded: it is what tells the UI
   * to draw the reconnect path instead of an empty list.
   */
  useEffect(() => {
    if (!igAudioOpen || !igAccountId) return;
    let cancelled = false;
    setIgAudioBusy(true);
    const timer = setTimeout(() => {
      const q = igAudioSearch.trim();
      api
        .get<AudioCatalog>(
          `/accounts/${igAccountId}/instagram/audio?audioType=${igAudioType}` +
            (q ? `&q=${encodeURIComponent(q)}` : ""),
        )
        .then((r) => {
          if (!cancelled) setIgCatalog(r);
        })
        .catch(() => {
          if (!cancelled) setIgCatalog({ available: true, tracks: [] });
        })
        .finally(() => {
          if (!cancelled) setIgAudioBusy(false);
        });
    }, igAudioSearch.trim() ? 350 : 0);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [igAudioOpen, igAccountId, igAudioSearch, igAudioType]);

  /*
   * Hands back a Facebook-login connect link for the client to click.
   *
   * Copied rather than opened, the same call as the YouTube direct-access link:
   * authorizing here would bind whichever Instagram this machine is signed into
   * rather than the client's.
   */
  const copyFacebookReconnect = async () => {
    if (!igAccountId) return;
    try {
      const { authUrl } = await api.post<{ authUrl: string }>(
        `/accounts/${igAccountId}/facebook-reconnect`,
        {},
      );
      await navigator.clipboard.writeText(authUrl);
      toast.success("Reconnect link copied. Send it to the account owner.");
    } catch (error) {
      toast.fail("Could not build the reconnect link", error);
    }
  };

  /** Only what was actually chosen; untouched controls send nothing. */
  const instagramBody = () => {
    if (igPhoto) return igPhotoBody({ collaborators: igCollaborators, userTags: igUserTags, locationId: igLocation });
    if (!igSelected) return undefined;
    const collaborators = igCollaborators.slice(0, 3);
    const body: Record<string, unknown> = {};
    if (igTrial) {
      body.trial = true;
      body.graduationStrategy = igGraduate;
    }
    if (igUserTags.length) body.userTags = igUserTags;
    if (igLocation.trim()) body.locationId = igLocation.trim();
    if (collaborators.length) body.collaborators = collaborators;
    if (igAudioName.trim()) body.audioName = igAudioName.trim();
    if (igTrack) {
      body.audioId = igTrack.audioId;
      if (igAudioVolume !== 100) body.audioVolume = igAudioVolume;
      if (igVideoVolume !== 100) body.videoVolume = igVideoVolume;
    }
    if (!igShareToFeed) body.shareToFeed = false;
    if (igFirstComment.trim()) body.firstComment = igFirstComment.trim();
    if (igAiLabel) body.aiLabel = true;
    if (igAlsoStory) body.alsoStory = true;
    return Object.keys(body).length ? body : undefined;
  };

  /** Only what was actually chosen; untouched controls send nothing. */
  const youtubeBody = () => {
    if (!ytSelected) return undefined;
    const body: Record<string, unknown> = {};
    if (ytVisibility) body.visibility = ytVisibility;
    if (ytKids) body.madeForKids = true;
    if (ytFirstComment.trim() && !ytKids) body.firstComment = ytFirstComment.trim();
    if (ytCategoryId) body.categoryId = ytCategoryId;
    if (ytPlaylistId) body.playlistId = ytPlaylistId;
    if (ytAiLabel) body.aiLabel = true;
    return Object.keys(body).length ? body : undefined;
  };

  const toggle = (id: string) =>
    setAccountIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id],
    );

  /**
   * Publishing immediately is the same call with the time set to now; the
   * API turns a non-future time into a zero delay on the publish job.
   */
  /*
   * Whether the chosen time is still in the future, judged on every render.
   *
   * A modal can sit open long enough for its own default to go stale: the
   * picker opens at ten minutes out, the operator gets distracted, and the
   * button now schedules a moment that has gone. "Post now" is unaffected,
   * because it sends the present rather than this field.
   */
  const whenError = scheduleTimeError(new Date(when));
  // Over a caption limit, or a location that is not a place id: nothing posts.
  const problems = [
    ...captionProblems(sharedPlatforms, postedWords, isCarousel),
    ...(liSelected && liCount.over ? [`The LinkedIn caption is ${liCount.label} characters. LinkedIn takes 3,000.`] : []),
    ...(liSelected ? (liCheck?.problems ?? []) : []),
    ...(igVideoProblem ? [igVideoProblem] : []),
    ...((igSelected || igPhoto) && igLocation.trim() && !/^\d+$/.test(igLocation.trim())
      ? ["Location must be the number of a Facebook place page."]
      : []),
  ];
  const blocked = problems.length > 0;

  const submit = async (mode: "schedule" | "now") => {
    setBusy(mode);
    setError(null);
    try {
      await api.post(`/media/${asset.id}/schedule`, {
        platforms,
        accountIds,
        scheduledAt: (mode === "now" ? new Date() : new Date(when)).toISOString(),
        ...(sopAck ? { sopAcknowledged: true } : {}),
        ...(hasBlock && !useBlock ? { captionBlock: false } : {}),
        ...(captionEdited ? { caption } : {}),
        instagram: instagramBody(),
        youtube: youtubeBody(),
        // Untouched TikTok settings send nothing, exactly as before; Zernio's defaults stand.
        ...(tkSelected && (tkTouched(tk) || (tkCarousel && tkAutoMusic))
          ? { tiktok: tiktokBody(tk, isCarousel, tkCarousel && tkAutoMusic ? { autoAddMusic: true } : {}) }
          : {}),
        // LinkedIn's own box, as typed (L3); untouched LinkedIn-less schedules send nothing new.
        ...(liSelected && liCaption !== null ? { linkedin: { caption: liCaption, ...(liCheck?.slug ? { slug: liCheck.slug } : {}) } } : {}),
      });
      onScheduled();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "scheduling failed");
      // The inline note carries a bare "Failed to fetch" on a dead API, which
      // reads as nothing at all next to an irreversible publish.
      toast.fail(
        mode === "now" ? "Could not publish the post" : "Could not schedule the post",
        err,
      );
      setConfirmNow(false);
    } finally {
      setBusy(null);
    }
  };

  return (
    <Modal maxWidth={520} onClose={onClose} inline={inline} label={`Schedule ${videoLabel(asset)}`} testId="schedule-form">
      {/* .modal-head is sticky with background:inherit, which on a .glass modal
          is a 5% white fill; scrolled body content showed through the title.
          Its blur(30px) cannot help either: the parent .glass already carries a
          backdrop-filter, so the child's samples behind the modal, not inside
          it. An opaque surface, rounded to the modal's own top corners. */}
      <div
        className="modal-head"
        style={{
          background: "var(--bg-1)",
          backdropFilter: "none",
          WebkitBackdropFilter: "none",
          borderRadius: "var(--radius) var(--radius) 0 0",
        }}
      >
        {isPhone && asset.thumbUrl && <img className="mb-schthumb" src={fileUrl(asset.thumbUrl) ?? undefined} alt="" />}
        <div>
          <h3>Schedule post</h3>
          <p>
            {videoLabel(asset)}
            {isPhone && asset.durationSec ? ` · ${mmss(asset.durationSec)}` : ""}
          </p>
        </div>
        <button type="button" className="modal-x" aria-label="Close" data-testid="schedule-close" onClick={onClose}>
          <svg>
            <use href="#i-x" />
          </svg>
        </button>
      </div>
      <div className="modal-body">
        {!hostOwnsSop && selectedClient && (
          <SopPanel clientId={selectedClient.id} acknowledged={ownAck} onAcknowledge={setOwnAck} compact />
        )}
        {hasBlock && !isPhone && (
          <div data-testid="caption-block-preview" style={{ marginBottom: 16 }}>
            <label className="flabel">Final caption (all platforms)</label>
            <button type="button" className="btn ghost" onClick={() => setUseBlock(!useBlock)} data-testid="caption-block-toggle" style={{ marginBottom: 8 }}>
              <span className={`switch${useBlock ? " on" : ""}`} style={{ marginRight: 8 }} />
              Add {selectedClient?.name}'s caption block to this post
            </button>
            <div
              className="glass"
              style={{ whiteSpace: "pre-wrap", fontSize: 12, lineHeight: 1.45, padding: 10, borderRadius: 10, maxHeight: 220, overflow: "auto" }}
            >
              {finalCaption || <span style={{ color: "var(--txt-3)" }}>No caption yet</span>}
            </div>
            <p style={{ fontSize: 11.5, color: "var(--txt-3)", marginTop: 6 }}>
              {finalCaption.length} chars · YouTube title stays: {youtubeTitleFor(draft) || "(none)"}
            </p>
          </div>
        )}
        <CaptionField
          id="sched-caption"
          value={caption}
          onChange={setCaption}
          counted={postedWords}
          platforms={sharedPlatforms}
          photo={isCarousel}
          label={
            isPhone ? (
              "Caption, all platforms"
            ) : (
              <>
                Caption<span className="hint">counts include the caption block and hashtags</span>
              </>
            )
          }
        />
        {hasBlock && isPhone && (
          <>
            <button
              type="button"
              className="mb-blk"
              role="switch"
              aria-checked={useBlock}
              data-testid="caption-block-toggle"
              onClick={() => setUseBlock(!useBlock)}
            >
              <span className={`mb-tog${useBlock ? " on" : ""}`} aria-hidden="true" />
              Add {selectedClient?.name}'s caption block
            </button>
            <PhoneFold title="Final caption" summary={`${finalCaption.length} characters · YouTube title stays: ${youtubeTitleFor(draft) || "(none)"}`}>
              <div className="mb-finalcap" data-testid="caption-block-preview">
                {finalCaption || "No caption yet"}
              </div>
            </PhoneFold>
          </>
        )}
        <label className="flabel" style={{ marginTop: 14 }}>
          Post at
        </label>
        {isPhone ? (
          <div className="mb-dtrow">
            <button type="button" className="mb-dtp" onClick={() => setPickingWhen(true)} data-testid="schedule-date">
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <use href="#i-cal" />
              </svg>
              {new Date(when).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" })}
            </button>
            <button type="button" className="mb-dtp" onClick={() => setPickingWhen(true)} data-testid="schedule-time">
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <use href="#i-clock" />
              </svg>
              {new Date(when).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" })}
            </button>
          </div>
        ) : (
          <GlassDateTime value={when} onChange={setWhen} minDate={new Date()} />
        )}
        {whenError && <div className="autherr">{whenError}</div>}
        {pickingWhen && (
          <DateTimeSheet title="Post at" sub="Every picked account posts at this time" value={when} onSet={setWhen} onClose={() => setPickingWhen(false)} />
        )}
        {isPhone ? (
          <div className="mb-bestrow">
            {best && (
              <button type="button" className="mb-bestchip" data-testid="schedule-best-time" onClick={() => setWhen(localInputValue(best))}>
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  <use href="#i-spark" />
                </svg>
                Best time: {best.toLocaleString("en-US", { weekday: "short", hour: "numeric", minute: "2-digit" })}
              </button>
            )}
            <span>Each platform retries on its own.</span>
          </div>
        ) : (
          <p style={{ fontSize: 11.5, color: "var(--txt-3)", marginTop: 8 }}>
            Posts with the title saved on this video. Each platform publishes
            independently with automatic retries.
          </p>
        )}

        {isPhone ? (
          <div className="mb-rowsb">
            <label className="flabel">Posts to</label>
            <span>
              {accountIds.length} of {allConnected.length} accounts
            </span>
          </div>
        ) : (
          <label className="flabel" style={{ marginTop: 18 }}>
            Platforms
          </label>
        )}
        {connected.length === 0 && allConnected.length === 0 && (
          <p style={{ fontSize: 12.5, color: "var(--txt-3)" }}>
            No connected platforms. Connect them in Settings first.
          </p>
        )}
        <div className="toggles" style={{ marginTop: 6 }}>
          {connected.map((account) => {
            const on = accountIds.includes(account.id);
            return (
              <div
                key={account.id}
                className={`pt${on ? " on" : ""}`}
                onClick={() => toggle(account.id)}
              >
                <Pf p={PF_ID[account.platform]} />
                <div className="info">
                  <b>
                    {SURFACE_LABEL[account.platform]}
                    {account.reminder && (
                      <span
                        style={{
                          marginLeft: 6,
                          fontSize: 9,
                          fontWeight: 700,
                          letterSpacing: ".8px",
                          textTransform: "uppercase",
                          color: "var(--amber)",
                        }}
                        title="This account cannot auto-post. At post time the client gets the video and caption by email and posts it themselves."
                      >
                        reminder
                      </span>
                    )}
                  </b>
                  <span>@{account.handle}</span>
                </div>
                <div className="switch" />
              </div>
            );
          })}
          {allConnected
            .filter((a) => blockedWhy(a.platform))
            .map((account) => (
              <div
                key={account.id}
                className="pt off"
                aria-disabled="true"
                data-testid={`schedule-blocked-${account.platform}`}
              >
                <Pf p={PF_ID[account.platform]} />
                <div className="info">
                  <b>{SURFACE_LABEL[account.platform]}</b>
                  <span>{blockedWhy(account.platform)}</span>
                </div>
              </div>
            ))}
        </div>
        {shortsMessage && (
          <div className="autherr" role="alert" data-testid="shorts-limit-message">
            {shortsMessage}
          </div>
        )}

        {isPhone && (tkSelected || igPhoto || igSelected || ytSelected || liSelected) && <div className="mb-lab mb-optlab">Platform options</div>}
        {liSelected && <LinkedInCaption value={liCaption} onChange={setLiCaption} words={liWords} check={liCheck} />}
        {tkSelected && (
          <PhoneFold title="TikTok" summary={tkSummary} pf="tt">
<div className="igopts">
            <label className="flabel" style={{ marginTop: 18 }}>
              TikTok {isCarousel ? "photo post" : "video"}
            </label>
            <TikTokFields value={tk} onChange={setTk} photo={isCarousel} />
            {!isCarousel && (
              <p className="lnote">
                Cover: the one set with Edit cover on the video card (an uploaded image, or the picked frame).
              </p>
            )}
          </div>
</PhoneFold>
        )}

        {igPhoto && (
          <PhoneFold
            title="Instagram"
            summary={`${igCollaborators.length ? `${igCollaborators.length} collaborator${igCollaborators.length > 1 ? "s" : ""}` : "No collaborators"} · ${igUserTags.length} tagged · ${igLocation || "no location"}`}
            pf="ig"
          >
<div className="igopts">
            <label className="flabel" style={{ marginTop: 18 }}>
              Instagram post details
            </label>
            <HandleChips
              id="sched-ig-collabs"
              label="Collaborators"
              max={3}
              value={igCollaborators}
              onChange={setIgCollaborators}
              note="Collaborators get an invite. The post shows on their profile once they accept."
            />
            <HandleChips
              id="sched-ig-tags"
              label="Tag people"
              hint="on the first picture"
              value={igUserTags}
              onChange={setIgUserTags}
            />
            <LocationField id="sched-ig-loc" value={igLocation} onChange={setIgLocation} />
          </div>
</PhoneFold>
        )}

        {tkCarousel && (
          <div className="igopts">
            <label className="flabel" style={{ marginTop: 18 }}>
              TikTok options
            </label>
            <div className="igrow">
              <span
                className={`revtoggle${tkAutoMusic ? " on" : ""}`}
                title="TikTok attaches one of its recommended tracks to the photo post. TikTok chooses the song; picking one from their library is not possible through any API."
                onClick={() => setTkAutoMusic((v) => !v)}
              >
                Let TikTok add music
              </span>
            </div>
            {tkAutoMusic && (
              <p className="insworking" style={{ marginTop: 8 }}>
                TikTok picks a recommended track itself. Choosing a specific song from their
                library is app-only; no API offers it.
              </p>
            )}
          </div>
        )}

        {igSelected && (
          <PhoneFold title="Instagram" summary={igSummary} pf="ig">
<div className="igopts">
            <label className="flabel" style={{ marginTop: 18 }}>
              Instagram options
            </label>
            {igVideoProblem && (
              <div className="autherr" role="alert" data-testid="ig-video-limit">
                {igVideoProblem}
              </div>
            )}
            <HandleChips
              id="sched-ig-collabs"
              label="Collaborators"
              max={3}
              value={igCollaborators}
              onChange={setIgCollaborators}
              note="Collaborators get an invite. The post shows on their profile once they accept."
            />
            <HandleChips id="sched-ig-tags" label="Tag people" hint="usernames" value={igUserTags} onChange={setIgUserTags} />
            <LocationField id="sched-ig-loc" value={igLocation} onChange={setIgLocation} />
            <SwitchRow checked={igShareToFeed} onChange={setIgShareToFeed}>
              Also show in main feed
            </SwitchRow>
            <p className="lnote">Off means Reels tab only.</p>
            <TrialChoice trial={igTrial} onTrial={setIgTrial} graduate={igGraduate} onGraduate={setIgGraduate} />
            <div className="igrow" style={{ marginTop: 12 }}>
              <span
                className={`revtoggle${igAiLabel ? " on" : ""}`}
                title="Label this post as AI-generated content"
                onClick={() => setIgAiLabel((v) => !v)}
              >
                AI label
              </span>
              <span
                className={`revtoggle${igAlsoStory ? " on" : ""}`}
                title="Put this on the story as well, as a second post. Stories last 24 hours, show no caption, and must be 60 seconds or less."
                onClick={() => setIgAlsoStory((v) => !v)}
              >
                Also to story
              </span>
            </div>
            {igAlsoStory && (
              <p className="insworking" style={{ marginTop: 8 }}>
                Posts the video to the story as its own post alongside the reel. Instagram's
                "add post to your story", the one that shows a card linking back to the reel,
                cannot be done by any API, so this uploads the video itself. Stories disappear
                after 24 hours, show no caption, and Instagram refuses anything over 60 seconds.
              </p>
            )}
            <div style={{ marginTop: 12 }}>
              <AudioNameField id="sched-ig-audio" value={igAudioName} onChange={setIgAudioName} />
            </div>
            <label className="flabel" style={{ marginTop: 12 }}>
              Catalog audio
              <span className="hint">
                a licensed track from Instagram's catalog, laid over the reel
              </span>
            </label>
            {(igTrack ? (
                <>
                  <div className="igrow">
                    <span
                      className="revtoggle on"
                      title="Remove this track"
                      onClick={() => setIgTrack(null)}
                    >
                      {igTrack.title.slice(0, 40)}
                      {igTrack.artist ? ` — ${igTrack.artist}` : ""} ✕
                    </span>
                  </div>
                  {igTrack.previewUrl && (
                    <audio
                      controls
                      preload="none"
                      src={igTrack.previewUrl}
                      style={{ width: "100%", height: 32, marginTop: 8 }}
                    />
                  )}
                  <div className="igvols">
                    <label className="flabel">
                      Track volume<span className="hint">{igAudioVolume}</span>
                    </label>
                    <input
                      type="range"
                      min={0}
                      max={100}
                      value={igAudioVolume}
                      onChange={(e) => setIgAudioVolume(Number(e.target.value))}
                    />
                    <label className="flabel">
                      Video sound<span className="hint">{igVideoVolume}</span>
                    </label>
                    <input
                      type="range"
                      min={0}
                      max={100}
                      value={igVideoVolume}
                      onChange={(e) => setIgVideoVolume(Number(e.target.value))}
                    />
                  </div>
                </>
              ) : (
                <>
                  <span className="revtoggle" onClick={() => setIgAudioOpen((v) => !v)}>
                    {igAudioOpen ? "Close list" : "Choose a track"}
                  </span>
                  {igAudioOpen && (
                    <div style={{ marginTop: 8 }}>
                      {igCatalog && !igCatalog.available ? (
                        /*
                         * Not an error. The account publishes reels perfectly
                         * well; Meta simply serves audio only to Instagram
                         * accounts connected through Facebook Login, and the
                         * fix belongs to whoever owns the account.
                         */
                        <div className="igaudio-blocked">
                          <p>
                            {igCatalog.reason === "not_connected"
                              ? "This account is not connected to the publish provider yet."
                              : "Instagram only serves its audio catalog to accounts connected through Facebook. This one was connected the ordinary way, so it can publish reels but cannot reach any tracks."}
                          </p>
                          {igCatalog.reason === "facebook_login_required" && (
                            <span className="revtoggle" onClick={copyFacebookReconnect}>
                              Copy reconnect link
                            </span>
                          )}
                        </div>
                      ) : (
                        <>
                          <div className="igrow">
                            <span
                              className={`revtoggle${igAudioType === "music" ? " on" : ""}`}
                              onClick={() => setIgAudioType("music")}
                            >
                              Music
                            </span>
                            <span
                              className={`revtoggle${igAudioType === "original_sound" ? " on" : ""}`}
                              onClick={() => setIgAudioType("original_sound")}
                            >
                              Original sounds
                            </span>
                          </div>
                          <input
                            className="field-in"
                            style={{ marginTop: 6 }}
                            placeholder="Search, or leave empty for what's trending"
                            value={igAudioSearch}
                            onChange={(e) => setIgAudioSearch(e.target.value)}
                          />
                          <div style={{ maxHeight: 210, overflowY: "auto", marginTop: 6 }}>
                            {igAudioBusy && (
                              <p style={{ fontSize: 12.5, color: "var(--txt-3)" }}>Searching…</p>
                            )}
                            {!igAudioBusy && igCatalog?.available && !igCatalog.tracks.length && (
                              <p style={{ fontSize: 12.5, color: "var(--txt-3)" }}>
                                No tracks. Instagram's API catalog is smaller than the one in the
                                app, so a track you can see on your phone may simply not be
                                licensed for scheduling.
                              </p>
                            )}
                            {igCatalog?.available &&
                              igCatalog.tracks.slice(0, 40).map((t) => (
                                <div
                                  key={t.audioId}
                                  className="rrow"
                                  style={{ cursor: "pointer" }}
                                  onClick={() => {
                                    setIgTrack(t);
                                    setIgAudioOpen(false);
                                  }}
                                >
                                  <span className="t">
                                    {t.title}
                                    {t.artist ? ` — ${t.artist}` : ""}
                                  </span>
                                  <span className="v">
                                    {t.durationSec
                                      ? `${Math.floor(t.durationSec / 60)}:${String(
                                          t.durationSec % 60,
                                        ).padStart(2, "0")}`
                                      : ""}
                                  </span>
                                </div>
                              ))}
                          </div>
                        </>
                      )}
                    </div>
                  )}
                </>
              ))}
            <label className="flabel" style={{ marginTop: 12 }}>
              First comment
              <span className="hint">posted automatically right after the reel</span>
            </label>
            <input
              className="field-in"
              placeholder="e.g. the hashtags, or a question for the comments"
              maxLength={2200}
              value={igFirstComment}
              onChange={(e) => setIgFirstComment(e.target.value)}
            />
          </div>
</PhoneFold>
        )}

        {ytSelected && (
          <PhoneFold title="YouTube" summary={ytSummary} pf="yt">
<div className="ytopts">
            <label className="flabel" style={{ marginTop: 18 }}>
              YouTube options
            </label>
            <div className="igrow">
              <span
                className={`revtoggle${ytKids ? " on" : ""}`}
                title="Declares the video made for kids. YouTube permanently disables comments, cards, and personalized ads on it"
                onClick={() => setYtKids((v) => !v)}
              >
                Made for kids
              </span>
              <span
                className={`revtoggle${ytAiLabel ? " on" : ""}`}
                title="Discloses altered or synthetic content"
                onClick={() => setYtAiLabel((v) => !v)}
              >
                AI label
              </span>
            </div>
            <label className="flabel" style={{ marginTop: 12 }}>
              Visibility
            </label>
            <Select
              value={ytVisibility}
              onChange={setYtVisibility}
              aria-label="Visibility"
              options={[
                { value: "", label: "Public (default)" },
                { value: "unlisted", label: "Unlisted" },
                { value: "private", label: "Private" },
              ]}
            />
            <label className="flabel" style={{ marginTop: 12 }}>
              Category
            </label>
            <Select
              value={ytCategoryId}
              onChange={setYtCategoryId}
              aria-label="Category"
              options={[
                { value: "", label: "Default (People & Blogs)" },
                ...YT_CATEGORIES.map(([id, label]) => ({ value: id, label })),
              ]}
            />
            <label className="flabel" style={{ marginTop: 12 }}>
              Playlist
            </label>
            {ytPlaylists && ytPlaylists.length > 0 ? (
              <Select
                value={ytPlaylistId}
                onChange={setYtPlaylistId}
                aria-label="Playlist"
                options={[
                  { value: "", label: "None" },
                  ...ytPlaylists.map((p) => ({ value: p.id, label: p.title })),
                ]}
              />
            ) : (
              <p style={{ fontSize: 12.5, color: "var(--txt-3)", marginTop: 4 }}>
                {ytPlaylists === null ? "Loading playlists…" : "No public playlists found."}
              </p>
            )}
            <label className="flabel" style={{ marginTop: 12 }}>
              First comment
              <span className="hint">
                {ytKids
                  ? "unavailable: made-for-kids videos have comments disabled"
                  : "posted and pinned automatically"}
              </span>
            </label>
            <input
              className="field-in"
              placeholder="e.g. full build playlist on the channel"
              maxLength={10000}
              disabled={ytKids}
              value={ytFirstComment}
              onChange={(e) => setYtFirstComment(e.target.value)}
            />
          </div>
</PhoneFold>
        )}

        {isPhone && !isCarousel && <p className="mb-help">Cover: the one set with Edit cover on the video card.</p>}
        {/* Keyed by the message so a second, different failure redraws. */}
        {error && (
          <div className="autherr" key={error}>
            <svg className="failmark" viewBox="0 0 52 52" aria-hidden="true">
              <circle cx="26" cy="26" r="23" />
              <path d="M18 18L34 34M34 18L18 34" />
            </svg>
            {error}
          </div>
        )}
      </div>
      <div className="modal-foot">
        {sopReminder && (
          <span className="sop-hint" role="status" data-testid="sop-reminder">
            Reminder: check {selectedClient?.name}'s SOP
          </span>
        )}
        {!isPhone && (
          <button className="btn ghost" onClick={onClose}>
            Cancel
          </button>
        )}
        {/* Publishing is irreversible, so Post now asks once before firing. */}
        <button
          className={`btn ${confirmNow ? "danger" : "ghost"}`}
          disabled={busy !== null || accountIds.length === 0 || blocked}
          title={blocked ? problems[0] : undefined}
          data-testid="schedule-post-now"
          onClick={() => {
            if (confirmNow) void submit("now");
            else {
              setConfirmNow(true);
              setTimeout(() => setConfirmNow(false), 4000);
            }
          }}
        >
          {busy === "now" ? "Publishing…" : confirmNow ? "Publish now?" : "Post now"}
        </button>
        <button
          className="btn"
          disabled={busy !== null || accountIds.length === 0 || whenError !== null || blocked}
          title={whenError ?? (blocked ? problems[0] : undefined)}
          data-testid="schedule-submit"
          onClick={() => void submit("schedule")}
        >
          {!isPhone && (
            <svg>
              <use href="#i-bolt" />
            </svg>
          )}{" "}
          {busy === "schedule"
            ? "Scheduling…"
            : isPhone
              ? `Schedule for ${new Date(when).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" })}`
              : "Schedule"}
        </button>
      </div>
    </Modal>
  );
}
