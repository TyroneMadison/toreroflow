import { useCallback, useEffect, useState } from "react";
import { api, fileUrl, type ClientSummary } from "../../lib/api";
import { COPY_SOURCES, copyLinkFor, leadsPath, showLanding, type LandingPage } from "../../lib/landing";
import { navigatePath } from "../../lib/routes";
import { I, Switch } from "../automations/parts";
import { useToast } from "../Toasts";
import FileRow from "./FileRow";
import "./landing.css";

/**
 * Create > Workflows > Automations: the brand's landing pages (K1, Torerone
 * only; nothing renders for any other brand). One per calendar video, each
 * with its torerone.com form link and Copy, on/off, the per-video file and
 * its leads count. A card in the area's existing side column (desktop) or one
 * more section under Basic replies (phone): no new tab or nav.
 */
export default function LandingPages({ client, phone, viewer }: { client: ClientSummary; phone: boolean; viewer: boolean }) {
  const toast = useToast();
  const [pages, setPages] = useState<LandingPage[] | null>(null);
  const [failed, setFailed] = useState(false);
  // L2: which source each page's Copy is for (YouTube until changed).
  const [src, setSrc] = useState<Record<string, string>>({});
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
  const toggle = async (p: LandingPage, enabled: boolean) => {
    replace({ ...p, enabled });
    try {
      replace((await api.patch<{ page: LandingPage }>(`/clients/${client.id}/landing-pages/${p.id}`, { enabled })).page);
    } catch (err) {
      replace(p);
      toast.fail(enabled ? "Could not turn the page on" : "Could not turn the page off", err);
    }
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
                <Switch on={p.enabled} label={`${p.enabled ? "Turn off" : "Turn on"} the page for ${p.title}`} disabled={viewer} onChange={(v) => void toggle(p, v)} />
              </div>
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
    </section>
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
