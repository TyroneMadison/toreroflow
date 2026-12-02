import { useCallback, useEffect, useRef, useState } from "react";
import { platformLabel } from "@toreroflow/core";
import { api, ApiError, fileUrl, type ClientSummary } from "../../lib/api";
import { COPY_SOURCES, copyLinkFor, deleteSummary, leadsPath, pageAddress, showLanding, videoChip, type LandingPage } from "../../lib/landing";
import { navigatePath } from "../../lib/routes";
import { Dialog, I } from "../automations/parts";
import { useToast } from "../Toasts";
import FileRow from "./FileRow";
import "./landing.css";

/**
 * Create > Workflows > Automations: the brand's landing pages (K1, Torerone
 * only; nothing renders for any other brand). One per calendar video, each
 * with its torerone.com form link and Copy, the per-video file, its leads
 * count, its connected calendar video and Delete (LD1: the page for good,
 * after a confirmation; the old On/Off switch is gone from the card). A card
 * in the area's existing side column (desktop) or one more section under
 * Basic replies (phone): no new tab or nav.
 */
export default function LandingPages({ client, phone, viewer }: { client: ClientSummary; phone: boolean; viewer: boolean }) {
  const toast = useToast();
  const [pages, setPages] = useState<LandingPage[] | null>(null);
  const [failed, setFailed] = useState(false);
  // L2: which source each page's Copy is for (YouTube until changed).
  const [src, setSrc] = useState<Record<string, string>>({});
  // LD1: the page whose delete confirmation is open.
  const [deleting, setDeleting] = useState<LandingPage | null>(null);
  const on = showLanding(client);

  const load = useCallback(async () => {
    try {
      const r = await api.get<{ pages: LandingPage[] }>(`/clients/${client.id}/landing-pages`);
      setPages(r.pages);
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, [client.id]);
  useEffect(() => {
    if (on) void load();
  }, [on, load]);
  if (!on) return null;

  const replace = (p: LandingPage) => setPages((ps) => (ps ?? []).map((x) => (x.id === p.id ? p : x)));
  const copy = async (link: string) => {
    try {
      await navigator.clipboard.writeText(link);
      toast.success("Form link copied.");
    } catch (err) {
      toast.fail("Could not copy the link", err);
    }
  };
  const deleted = (p: LandingPage) => {
    setDeleting(null);
    setPages((ps) => (ps ?? []).filter((x) => x.id !== p.id));
    toast.success(p.leads ? `Landing page deleted. Its ${p.leads} ${p.leads === 1 ? "lead stays" : "leads stay"} in Leads.` : "Landing page deleted.");
  };
  const total = (pages ?? []).reduce((n, p) => n + p.leads, 0);

  return (
    <section className={phone ? "mb-card lp-pages ph" : "au-card lp-pages"} aria-label="Landing pages" data-testid="landing.pages">
      <div className="sb lp-ph">
        <div className="sect-t">
          <h3>Landing pages</h3>
          <small>{pages ? `${pages.length} ${pages.length === 1 ? "page" : "pages"}, ${total} ${total === 1 ? "lead" : "leads"}` : ""}</small>
        </div>
        <a className="au-lnk lp-leadslink" href={leadsPath()} onClick={(e) => (e.preventDefault(), navigatePath(leadsPath()))} data-testid="landing.leads.open">
          Leads
          <I name="i-chev-r" />
        </a>
      </div>
      <p className="au-help">A torerone.com form for each video. The keyword DM sends its link; people who fill it in get the file by email.</p>
      {failed ? (
        <p className="au-empty-side">
          Could not load the landing pages.{" "}
          <button type="button" className="au-lnk" onClick={() => void load()}>
            Try again
          </button>
        </p>
      ) : !pages ? (
        <p className="au-empty-side">Loading...</p>
      ) : !pages.length ? (
        <p className="au-empty-side" data-testid="landing.pages.empty">
          No landing pages yet. Upload a video that says "comment GUIDE below" and press Create landing page &amp; keyword rule.
        </p>
      ) : (
        <ul className="lp-plist">
          {pages.map((p) => (
            <li key={p.id} className={`lp-prow${p.enabled ? "" : " off"}`} data-testid={`landing.page.${p.id}`}>
              <div className="lp-ptop">
                <span className="lp-pthumb" aria-hidden="true">
                  {p.thumbUrl && <img src={fileUrl(p.thumbUrl) ?? undefined} alt="" />}
                </span>
                <span className="lp-pt">
                  <b title={p.title}>{p.title}</b>
                  <small>
                    {p.keyword && <span className="au-kw">{p.keyword}</span>}
                    <a href={leadsPath(p.id)} onClick={(e) => (e.preventDefault(), navigatePath(leadsPath(p.id)))}>
                      {p.leads} {p.leads === 1 ? "lead" : "leads"}
                    </a>
                    {!p.enabled && <span className="au-pill nodot">Off</span>}
                  </small>
                </span>
                {!viewer && (
                  <button type="button" className="lp-del" onClick={() => setDeleting(p)} aria-label={`Delete the landing page ${p.title}`} data-testid="landing-page-delete">
                    <I name="i-trash" />
                    Delete
                  </button>
                )}
              </div>
              <ConnectedVideo page={p} />
              {p.formLink && (
                <div className="lp-linkrow">
                  <label className="vh" htmlFor={`lp-src-${p.id}`}>
                    Copy the link for
                  </label>
                  <select id={`lp-src-${p.id}`} className="lp-copyfor" value={src[p.id] ?? "youtube"} onChange={(e) => setSrc((x) => ({ ...x, [p.id]: e.target.value }))} data-testid={`landing.page.${p.id}.copyfor`}>
                    {COPY_SOURCES.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.label}
                      </option>
                    ))}
                  </select>
                  <label className="vh" htmlFor={`lp-link-${p.id}`}>
                    Form link for {p.title}
                  </label>
                  <input id={`lp-link-${p.id}`} className="ibx-input lp-link" readOnly value={copyLinkFor(p.trackedLinks, src[p.id] ?? "youtube", p.formLink) ?? ""} onFocus={(e) => e.currentTarget.select()} data-testid={`landing.page.${p.id}.link`} />
                  <button type="button" className="ibx-btn lp-copy" onClick={() => void copy(copyLinkFor(p.trackedLinks, src[p.id] ?? "youtube", p.formLink)!)} data-testid={`landing.page.${p.id}.copy`}>
                    Copy
                  </button>
                  <a className="ibx-btn ghost lp-open" href={p.formLink} target="_blank" rel="noreferrer">
                    Open
                  </a>
                </div>
              )}
              <FileRow clientId={client.id} page={p} viewer={viewer} onChange={replace} />
              <NextStep clientId={client.id} page={p} viewer={viewer} onChange={replace} />
            </li>
          ))}
        </ul>
      )}
      {deleting && <DeletePage clientId={client.id} page={deleting} phone={phone} onCancel={() => setDeleting(null)} onDeleted={deleted} />}
    </section>
  );
}

/**
 * The calendar video the page belongs to (LD1): thumbnail, title (two lines
 * at most), the post's status and date, and its platforms. Not tappable: the
 * calendar has no route to one post. Unlinked, or its post deleted: one muted line.
 */
function ConnectedVideo({ page }: { page: LandingPage }) {
  const v = page.video;
  if (!v) {
    return (
      <p className="lp-vnone" data-testid={`landing.page.${page.id}.video.none`}>
        Not linked to a calendar video
      </p>
    );
  }
  const chip = videoChip(v);
  return (
    <div className="lp-vid" data-testid={`landing.page.${page.id}.video`}>
      <span className="lp-flab">Connected video</span>
      <div className="lp-vrow">
        <span className="lp-vthumb" aria-hidden="true">
          {v.thumbUrl && <img src={fileUrl(v.thumbUrl) ?? undefined} alt="" />}
        </span>
        <span className="lp-vtxt">
          <b className="lp-vtitle" title={v.title}>
            {v.title}
          </b>
          <span className="lp-vmeta">
            <span className={`au-pill${chip.tone ? ` ${chip.tone}` : ""}`}>{chip.label}</span>
            {chip.date && <span className="lp-vdate">{chip.date}</span>}
            {v.platforms.map((pl) => (
              <span key={pl} className="au-pill nodot lp-vpf">
                {platformLabel(pl)}
              </span>
            ))}
          </span>
        </span>
      </div>
    </div>
  );
}

/**
 * Delete a landing page (LD1): names the page and its torerone.com address,
 * says it is permanent and what goes with it. Cancel has the focus; Tab stays
 * inside; Escape closes (not while the delete is running). Only Delete calls
 * the API, once; a page someone else already deleted counts as deleted.
 */
function DeletePage({ clientId, page, phone, onCancel, onDeleted }: { clientId: string; page: LandingPage; phone: boolean; onCancel(): void; onDeleted(p: LandingPage): void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  useEffect(() => cancel.current?.focus(), []);
  // Keep Tab inside the dialog.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Tab") return;
      const box = document.querySelector<HTMLElement>('[data-testid="landing.delete"]');
      const els = box ? [...box.querySelectorAll<HTMLElement>("button:not([disabled]), a[href], input, select, textarea")] : [];
      if (!box || !els.length) return;
      const first = els[0]!;
      const last = els[els.length - 1]!;
      if (!box.contains(document.activeElement)) {
        e.preventDefault();
        first.focus();
      } else if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  const confirm = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await api.del(`/clients/${clientId}/landing-pages/${page.id}`);
      onDeleted(page);
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) return onDeleted(page);
      setError(err instanceof Error ? err.message : "Try again.");
      setBusy(false);
    }
  };
  const close = () => {
    if (!busy) onCancel();
  };
  return (
    <Dialog
      phone={phone}
      title="Delete this landing page?"
      sub="Deleting is permanent. It cannot be undone."
      onClose={close}
      testId="landing.delete"
      foot={
        <>
          <button ref={cancel} type="button" className={phone ? "mb-btn" : "au-hbtn"} onClick={close} disabled={busy} data-testid="landing.delete.cancel">
            Cancel
          </button>
          <button type="button" className={phone ? "mb-btn danger solid" : "au-hbtn lp-danger"} onClick={() => void confirm()} disabled={busy} aria-busy={busy} data-testid="landing.delete.confirm">
            {busy ? "Deleting..." : "Delete for good"}
          </button>
        </>
      }
    >
      <div className="lp-delname" data-testid="landing.delete.name">
        <b>{page.title}</b>
        <span>{pageAddress(page)}</span>
      </div>
      <ul className="lp-delsum">
        {deleteSummary(page).map((l) => (
          <li key={l}>{l}</li>
        ))}
      </ul>
      {error && (
        <p className="lp-delerr" role="alert" data-testid="landing.delete.error">
          Could not delete the page. {error}
        </p>
      )}
    </Dialog>
  );
}

/**
 * The thank-you state's one next step (L2): a label and a link shown under the
 * instant download on torerone.com/v/<slug>. Optional; hidden when empty.
 */
function NextStep({ clientId, page, viewer, onChange }: { clientId: string; page: LandingPage; viewer: boolean; onChange(p: LandingPage): void }) {
  const toast = useToast();
  const [label, setLabel] = useState(page.nextStep?.label ?? "");
  const [url, setUrl] = useState(page.nextStep?.url ?? "");
  const [busy, setBusy] = useState(false);
  const dirty = label.trim() !== (page.nextStep?.label ?? "") || url.trim() !== (page.nextStep?.url ?? "");
  const save = async () => {
    setBusy(true);
    try {
      const r = await api.patch<{ page: LandingPage }>(`/clients/${clientId}/landing-pages/${page.id}`, { nextStepLabel: label.trim(), nextStepUrl: url.trim() });
      onChange(r.page);
      toast.success(label.trim() ? "Next step saved." : "Next step removed.");
    } catch (err) {
      toast.fail("Could not save the next step. Give it both a label and an https link, or clear both.", err);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="lp-next" data-testid={`landing.page.${page.id}.next`}>
      <span className="lp-flab">Thank-you next step (optional)</span>
      <div className="lp-nextrow">
        <label className="vh" htmlFor={`lp-nl-${page.id}`}>
          Next step label for {page.title}
        </label>
        <input id={`lp-nl-${page.id}`} className="ibx-input" value={label} maxLength={60} placeholder="Book a free call" disabled={viewer} onChange={(e) => setLabel(e.target.value)} data-testid={`landing.page.${page.id}.next.label`} />
        <label className="vh" htmlFor={`lp-nu-${page.id}`}>
          Next step link for {page.title}
        </label>
        <input id={`lp-nu-${page.id}`} className="ibx-input" type="url" value={url} maxLength={1000} placeholder="https://torerone.com/#contact" disabled={viewer} onChange={(e) => setUrl(e.target.value)} data-testid={`landing.page.${page.id}.next.url`} />
        <button type="button" className="ibx-btn" disabled={viewer || busy || !dirty} onClick={() => void save()} data-testid={`landing.page.${page.id}.next.save`}>
          {busy ? "Saving..." : "Save"}
        </button>
      </div>
    </div>
  );
}
