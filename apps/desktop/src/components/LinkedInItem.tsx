import { useCallback, useEffect, useState } from "react";
import { api } from "../lib/api";
import { useIsPhone } from "../lib/phone";
import { openExternal } from "../lib/external";
import Pf from "./Pf";

/**
 * LinkedIn in the calendar post details (J2, Torerone only; the caller checks
 * isOwnBrand). One small item:
 * - a post made by hand that might be this video waits here: Confirm match or
 *   Not this video (nothing is tagged without Tyrone saying so);
 * - the video's LinkedIn post, when it has one, with its link (and Remove for
 *   a post tied by hand, in case it went on the wrong video);
 * - otherwise "Posted this to LinkedIn by hand? Add the link": Zernio cannot
 *   list a personal profile's posts, so the link is how one made outside
 *   Toreroflow gets tied to its video and read for numbers.
 * Nothing renders until the answer arrives, or when LinkedIn is not connected.
 */

interface Matches {
  connected: boolean;
  linked: { targetId: string; url: string | null; publishedAt: string | null; byHand: boolean; manualId: string | null } | null;
  scheduled?: boolean;
  pending: Array<{ id: string; url: string | null; content: string | null; postedAt: string | null; score: number; others: number }>;
}

const day = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric" }) : "a recent day");

export default function LinkedInItem({ clientId, postId, onChanged }: { clientId: string; postId: string; onChanged(): void }) {
  const isPhone = useIsPhone();
  const [m, setM] = useState<Matches | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [url, setUrl] = useState("");

  const load = useCallback(async () => {
    try {
      setM(await api.get<Matches>(`/clients/${clientId}/linkedin/matches?postId=${encodeURIComponent(postId)}`));
    } catch {
      setM(null);
    }
  }, [clientId, postId]);
  useEffect(() => {
    void load();
  }, [load]);

  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setErr(null);
    try {
      await fn();
      setAdding(false);
      setUrl("");
      await load();
      onChanged();
    } catch (e) {
      setErr(e instanceof Error ? e.message : "That did not work. Try again.");
    } finally {
      setBusy(false);
    }
  };
  const confirm = (id: string) => run(() => api.post(`/clients/${clientId}/linkedin/matches/${id}/confirm`, { postId }));
  const reject = (id: string) => run(() => api.post(`/clients/${clientId}/linkedin/matches/${id}/reject`, { postId }));
  const addLink = () => run(() => api.post(`/clients/${clientId}/linkedin/link`, { postId, url: url.trim() }));
  const remove = (manualId: string) => run(() => api.del(`/clients/${clientId}/linkedin/manual/${manualId}`));

  if (!m || !m.connected || (m.scheduled && !m.pending.length)) return null;

  const btn = isPhone ? "mb-btn" : "btn";
  const open = (href: string | null) =>
    href ? (
      <button type="button" className={isPhone ? "mb-btn ghost" : "btn ghost"} onClick={() => void openExternal(href)}>
        Open on LinkedIn
      </button>
    ) : null;

  return (
    <div className={isPhone ? "mb-li" : "pdtasks pdli"} data-testid="post-details.linkedin">
      <div className={isPhone ? "mb-li-h" : "tt pdli-h"}>
        <Pf p="li" size={isPhone ? "sm" : "xs"} />
        <span>LinkedIn</span>
      </div>

      {m.pending.map((p) => (
        <div key={p.id} className={isPhone ? "mb-li-blk" : "pdli-blk"} data-testid="post-details.linkedin.match">
          <p className={isPhone ? "mb-p" : "pdli-p"}>
            A LinkedIn video you posted by hand on {day(p.postedAt)} might be this one.
            {p.others > 0 ? ` It also looks like ${p.others === 1 ? "one other video" : `${p.others} other videos`}.` : ""}
          </p>
          {p.content && <p className={isPhone ? "mb-p muted small mb-li-quote" : "pdli-quote"}>{p.content.slice(0, 160)}</p>}
          <div className={isPhone ? "mb-btnrow mb-li-acts" : "pdli-acts"}>
            <button type="button" className={`${btn} pri`} disabled={busy} onClick={() => void confirm(p.id)}>
              Confirm match
            </button>
            <button type="button" className={isPhone ? "mb-btn ghost" : "btn ghost"} disabled={busy} onClick={() => void reject(p.id)}>
              Not this video
            </button>
            {open(p.url)}
          </div>
        </div>
      ))}

      {m.linked ? (
        <div className={isPhone ? "mb-li-blk" : "pdli-blk"} data-testid="post-details.linkedin.linked">
          <p className={isPhone ? "mb-p" : "pdli-p"}>
            {m.linked.byHand ? "Posted by hand" : "Posted"} on {day(m.linked.publishedAt)}. Its numbers appear in Measure and the monthly report.
          </p>
          <div className={isPhone ? "mb-btnrow mb-li-acts" : "pdli-acts"}>
            {open(m.linked.url)}
            {m.linked.manualId && (
              <button type="button" className={isPhone ? "mb-btn ghost" : "btn ghost"} disabled={busy} onClick={() => void remove(m.linked!.manualId!)}>
                Wrong video? Remove
              </button>
            )}
          </div>
        </div>
      ) : (
        !m.pending.length &&
        (adding ? (
          <div className={isPhone ? "mb-li-blk" : "pdli-blk"}>
            <label htmlFor="pd-li-url" className={isPhone ? "mb-flab" : "flabel"}>
              Link to the LinkedIn post
            </label>
            <input
              id="pd-li-url"
              className={isPhone ? "mb-input" : "field-in"}
              type="url"
              inputMode="url"
              autoComplete="off"
              placeholder="https://www.linkedin.com/feed/update/..."
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && url.trim()) void addLink();
              }}
            />
            <div className={isPhone ? "mb-btnrow mb-li-acts" : "pdli-acts"}>
              <button type="button" className={isPhone ? "mb-btn" : "btn ghost"} disabled={busy || !url.trim()} onClick={() => void addLink()}>
                {busy ? "Adding" : "Add link"}
              </button>
              <button type="button" className={isPhone ? "mb-btn ghost" : "btn ghost"} disabled={busy} onClick={() => setAdding(false)}>
                Cancel
              </button>
            </div>
          </div>
        ) : (
          <button type="button" className={isPhone ? "mb-li-add" : "pdli-add"} onClick={() => setAdding(true)} data-testid="post-details.linkedin.add">
            Posted this to LinkedIn by hand? Add the link
          </button>
        ))
      )}
      {err && <div className={isPhone ? "mb-err" : "autherr"}>{err}</div>}
    </div>
  );
}
