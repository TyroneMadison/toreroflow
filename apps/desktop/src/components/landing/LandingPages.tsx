import { useCallback, useEffect, useState } from "react";
import { api, fileUrl, type ClientSummary } from "../../lib/api";
import { leadsPath, showLanding, type LandingPage } from "../../lib/landing";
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
                  <label className="vh" htmlFor={`lp-link-${p.id}`}>
                    Form link for {p.title}
                  </label>
                  <input id={`lp-link-${p.id}`} className="ibx-input lp-link" readOnly value={p.formLink} onFocus={(e) => e.currentTarget.select()} />
                  <button type="button" className="ibx-btn lp-copy" onClick={() => void copy(p.formLink!)} data-testid={`landing.page.${p.id}.copy`}>
                    Copy
                  </button>
                  <a className="ibx-btn ghost lp-open" href={p.formLink} target="_blank" rel="noreferrer">
                    Open
                  </a>
                </div>
              )}
              <FileRow clientId={client.id} page={p} viewer={viewer} onChange={replace} />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
