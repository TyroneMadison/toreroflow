import type { DragEvent as RDragEvent, ReactNode } from "react";
import Pf from "./Pf";
import { fileUrl, type PostTargetInfo } from "../lib/api";
import { PF_ID, PLATFORM_LABELS } from "../lib/platforms";
import { POST_STATUS, type PostStatus, type StatusMeta } from "../lib/postStatus";
import { groupMovable, groupStatus, otherTimes, targetTime, type PostGroup } from "../lib/postGroups";

/**
 * The calendar's video card, one per post: the desktop card (.ev) and the
 * phone card's body (.mb-postin content). Moved here unchanged from
 * CalendarScreen so the calendar and the Workflows video picker (J1) draw the
 * very same card: thumbnail, title, time, status and platform marks.
 */

const ICON_HREF: Record<StatusMeta["icon"], string> = {
  lock: "#i-lock",
  unlock: "#i-unlock",
  alert: "#i-alert",
};

export const fmtTime = (iso: string): string => new Date(iso).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

/**
 * The status dot, in every view and in the legend.
 *
 * Colour is never the only carrier: the label goes to screen readers here,
 * and the card's `title` says it in plain words for everyone else.
 */
export function StatusDot({ status, decorative }: { status: PostStatus; decorative?: boolean }) {
  const meta = POST_STATUS[status];
  const cls = `stdot st-${status}${meta.pulses ? " pulse" : ""}`;
  // In the legend the words sit right beside it, so announcing the label
  // again would just read the status twice.
  if (decorative) return <span className={cls} aria-hidden="true" />;
  return <span className={cls} role="img" aria-label={meta.label} />;
}

/** Padlock, open padlock or warning triangle, following the drag rule. */
export function StatusIcon({ status }: { status: PostStatus }) {
  return (
    <svg className={`sticon st-${status}`} aria-hidden="true">
      <use href={ICON_HREF[POST_STATUS[status].icon]} />
    </svg>
  );
}

export const platformName = (t: PostTargetInfo) => `${PLATFORM_LABELS[t.platform]}${t.accountHandle ? ` @${t.accountHandle.replace(/^@/, "")}` : ""}`;

/**
 * One tile per platform the post goes to, each marked with where that
 * platform stands: a check once posted, red when it failed, a pulse while it
 * goes out. Colour is never the only carrier: each tile names its platform,
 * status and time to screen readers and on hover.
 */
export function PlatformIcons({ group }: { group: PostGroup }) {
  return (
    <span className="pfstrip">
      {group.targets.map((t) => {
        const words = `${platformName(t)}: ${POST_STATUS[t.status].label}, ${targetTime(t, group.lead)}${t.trial ? ", trial reel" : ""}`;
        return (
          <span key={t.id} className={`pfmark st-${t.status}${t.trial ? " trial" : ""}`} role="img" aria-label={words} title={words}>
            <Pf p={PF_ID[t.platform]} size="sm" />
          </span>
        );
      })}
    </span>
  );
}

/*
 * Drive auto-post wins over a plain trial reel: the trial look, in violet.
 * Drive is a whole post. The trial look needs every platform to be a trial,
 * so a reel that is a trial only on Instagram does not dress its TikTok as
 * one; the Instagram tile carries the teal ring instead.
 */
export const kindCls = (g: PostGroup) => (g.targets.some((t) => t.drive) ? " trial drive" : g.targets.every((t) => t.trial) ? " trial" : "");
export const kindTag = (g: PostGroup) => {
  const drive = g.targets.some((t) => t.drive);
  return drive || g.targets.some((t) => t.trial) ? <span className="trialtag">{drive ? "Drive" : "Trial reel"}</span> : null;
};
export const carouselMark = (g: PostGroup) =>
  g.lead.assetKind === "carousel" && (
    <span className="qcarousel" title="A carousel of images">
      ▤ {g.lead.slideCount || ""}
    </span>
  );

/** The desktop calendar card. */
export function CalendarEventCard({
  group: g,
  held,
  title,
  draggable,
  onClick,
  onDragStart,
}: {
  group: PostGroup;
  held: boolean;
  title: string;
  draggable: boolean;
  onClick(): void;
  onDragStart?(e: RDragEvent<HTMLDivElement>): void;
}) {
  const thumb = fileUrl(g.lead.thumbUrl);
  const status = groupStatus(g);
  const others = otherTimes(g);
  return (
    <div className={`ev st-${status}${held ? " held" : ""}${kindCls(g)}`} title={title} draggable={draggable} onDragStart={onDragStart} onClick={onClick} style={{ cursor: draggable ? "grab" : "pointer" }}>
      <div className="t1">
        <StatusDot status={status} />
        <span className="evwhen">{`${fmtTime(g.lead.scheduledAt!)} · ${POST_STATUS[status].label}`}</span>
        <StatusIcon status={status} />
      </div>
      <PlatformIcons group={g} />
      {others.length > 0 && <div className="evtimes">{others.join(" · ")}</div>}
      {held && <span className="heldbadge">Paused</span>}
      {kindTag(g)}
      <div className="t2">
        {carouselMark(g)}
        {g.lead.assetName}
      </div>
      {thumb && <div className="evthumb" style={{ background: `url(${thumb}) center/cover` }} />}
    </div>
  );
}

/**
 * The phone calendar card's body: thumbnail, title, time, platform marks,
 * pills and the status line. `failAction` is the calendar's Retry or
 * Reconnect button beside a failure (the picker shows the failure alone).
 */
export function CalendarPhoneCardBody({ group: g, held, failAction }: { group: PostGroup; held: boolean; failAction?: (failed: PostTargetInfo, reconnect: boolean) => ReactNode }) {
  const status = groupStatus(g);
  const failed = g.targets.find((t) => t.status === "failed");
  const reconnect = g.targets.some((t) => t.status === "failed" && /token|auth|expired|reconnect|permission|signed out/i.test(t.error ?? ""));
  const lead = g.lead;
  const leadTime = lead.scheduledAt ? new Date(lead.scheduledAt).getTime() : 0;
  const others = g.targets.filter((t) => t.scheduledAt && new Date(t.scheduledAt).getTime() !== leadTime);
  const drive = g.targets.some((t) => t.drive);
  const carousel = lead.assetKind === "carousel";
  const thumb = fileUrl(lead.thumbUrl);
  const handles = [...new Set(g.targets.map((t) => t.accountHandle).filter(Boolean))] as string[];
  const sameAll = others.length === 0;
  return (
    <>
      <span className={`mb-thumb${carousel ? " stack" : ""}`}>
        {thumb && <img src={thumb} alt="" />}
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <use href={carousel ? "#i-layers" : "#i-play"} />
        </svg>
        {carousel && lead.slideCount > 0 && <span className="mb-dur">{lead.slideCount}</span>}
      </span>
      <span className="mb-pb">
        <span className="mb-pt">
          <b>{lead.assetName}</b>
          <span className="mb-ptime">{lead.scheduledAt ? fmtTime(lead.scheduledAt).replace(/\s?[AP]M$/i, "") : ""}</span>
        </span>
        <span className="mb-pfs">
          {g.targets.map((t) => (
            <span key={t.id} className={`mb-pfm ${t.status}${t.trial ? " trial" : ""}`} role="img" aria-label={`${platformName(t)}: ${POST_STATUS[t.status].label}, ${targetTime(t, lead)}`}>
              <Pf p={PF_ID[t.platform]} size="sm" />
            </span>
          ))}
          {drive && (
            <span className="mb-pill drive nodot">
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <use href="#i-drive" />
              </svg>
              Drive
            </span>
          )}
          {!drive && g.targets.some((t) => t.trial) && <span className="mb-pill trial nodot">Trial reel</span>}
          {carousel && <span className="mb-pill nodot">Carousel{lead.slideCount ? `, ${lead.slideCount} slides` : ""}</span>}
          {held && <span className="mb-pill paused nodot">Paused</span>}
          {others.length > 0 && !failed && <span className="mb-times inline">{others.map((t) => `${PLATFORM_LABELS[t.platform]} at ${fmtTime(t.scheduledAt!)}`).join(", ")}</span>}
        </span>
        {failed ? (
          <span className="mb-fail">
            <span className="mb-failtxt">
              {PLATFORM_LABELS[failed.platform]}: {failed.error ?? "did not post"}
            </span>
            {failAction?.(failed, reconnect)}
          </span>
        ) : (
          <span className="mb-times">
            {drive && handles.length
              ? handles.map((h) => `@${h.replace(/^@/, "")}`).join(" and ")
              : sameAll && g.targets.length > 1
                ? `${g.targets.length === 2 ? "Both" : g.targets.length === 3 ? "All three" : `All ${g.targets.length}`} at ${fmtTime(lead.scheduledAt!)}. ${POST_STATUS[status].label}${groupMovable(g) ? ", can move." : "."}`
                : others.length
                  ? ""
                  : `${POST_STATUS[status].label}${groupMovable(g) ? ", can move." : "."}`}
          </span>
        )}
      </span>
    </>
  );
}
