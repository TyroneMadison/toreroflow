import { linkedinCounter } from "@toreroflow/core";
import PhoneFold from "./mobile/PhoneFold";

/** GET /clients/:id/linkedin/upload-check (L3): the caption link and the file preflight. */
export interface LinkedInUploadCheck {
  slug: string;
  link: string | null;
  /** True when an earlier schedule of this video already made its landing page. */
  existing: boolean;
  problems: string[];
  /** Set by the screen when the check could not be reached. */
  unchecked?: boolean;
}

/**
 * LinkedIn's own caption box in Upload & Schedule (L3, item 25, Torerone
 * only): prefilled with the caption and the video's landing page link, a
 * live preview of exactly what posts (the box, then the hashtags) and
 * LinkedIn's 3,000 character counter. The file preflight's problems (item 26)
 * show here before anything is queued.
 */
export default function LinkedInCaption({
  value,
  onChange,
  words,
  check,
}: {
  value: string | null;
  onChange(v: string): void;
  /** What posts: the box, then the hashtags. */
  words: string;
  check: LinkedInUploadCheck | null;
}) {
  const count = linkedinCounter(words);
  return (
    <PhoneFold title="LinkedIn" summary={`${count.label} characters${check?.problems.length ? " · cannot post yet" : ""}`} pf="li" open={!!check?.problems.length}>
      <div className="liopts" data-testid="schedule-linkedin">
        <label className="flabel" htmlFor="sched-li-caption" style={{ marginTop: 18 }}>
          LinkedIn caption<span className="hint">posts on LinkedIn exactly as written</span>
        </label>
        <textarea
          id="sched-li-caption"
          className="field-in lfdesc li-cap"
          rows={6}
          value={value ?? ""}
          placeholder={value === null ? "Filling in the caption and link" : undefined}
          disabled={value === null}
          aria-invalid={count.over}
          aria-describedby="sched-li-count"
          onChange={(e) => onChange(e.target.value)}
          data-testid="schedule-linkedin-caption"
        />
        <div id="sched-li-count" className={`li-count${count.over ? " over" : ""}`} data-testid="schedule-linkedin-count">
          <b>{count.label}</b> characters, hashtags included
        </div>
        {check && (
          <p className="lnote" data-testid="schedule-linkedin-link">
            {check.link
              ? check.existing
                ? "The link opens this video's landing page, tracked as LinkedIn."
                : "The link opens this video's landing page, made when you schedule. Tracked as LinkedIn."
              : check.unchecked
                ? "The landing page link could not be filled in. The caption posts as written."
                : "No landing page link for this video."}
          </p>
        )}
        <div className="li-prev" data-testid="schedule-linkedin-preview">
          <div className="li-prev-h">Preview on LinkedIn</div>
          <div className="li-prev-body">{words || "Nothing to post yet"}</div>
        </div>
        {check?.problems.map((p) => (
          <div className="autherr" role="alert" key={p} data-testid="schedule-linkedin-preflight">
            {p}
          </div>
        ))}
      </div>
    </PhoneFold>
  );
}
