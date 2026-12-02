import { useCallback, useEffect, useMemo, useState } from "react";
import { api, type ClientSummary } from "../../lib/api";
import { activeFilters, deliveryLabel, emailPill, heardLabel, leadName, leadsQuery, leadStatePill, showLanding, submitsLabel, type LandingLead, type LandingPage, type LeadTouch } from "../../lib/landing";
import { usePageHead } from "../../lib/pageHead";
import { usePhoneBar } from "../../lib/phoneBar";
import { linkProps, navigate } from "../../lib/routes";
import { Dialog, I } from "../automations/parts";
import { useAppState } from "../../state/AppState";
import { useToast } from "../Toasts";
import "./landing.css";

const when = (iso: string) => new Date(iso).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const PLATFORM: Record<string, string> = { instagram: "Instagram", tiktok: "TikTok", youtube: "YouTube", x: "X", linkedin: "LinkedIn", facebook: "Facebook" };

/**
 * Leads (K1, Torerone only): everyone who filled in a landing page form, with
 * the video, keyword, platform, how they heard and where their email stands.
 * Filter by video, keyword, source and how they heard (L1), mark who was
 * contacted (L1), export CSV with the same filters. A deeper page of Automations
 * (/create/workflows/automations/leads), like the automation editor: no new
 * tab or nav item. Cards on a phone, a table on desktop.
 */
export default function Leads({ client, phone }: { client: ClientSummary; phone: boolean }) {
  const toast = useToast();
  const initialPage = new URLSearchParams(window.location.search).get("page") ?? "";
  const [pageId, setPageId] = useState(initialPage);
  const [keyword, setKeyword] = useState("");
  // L1: the source (platform or utm_source) and How did you hear filters, the phone's filter sheet.
  const [source, setSource] = useState("");
  const [heard, setHeard] = useState("");
  const [sources, setSources] = useState<string[]>([]);
  const [heardOpts, setHeardOpts] = useState<string[]>([]);
  const [sheet, setSheet] = useState(false);
  const { user } = useAppState();
  const viewer = user?.role === "viewer";
  const [leads, setLeads] = useState<LandingLead[] | null>(null);
  const [keywords, setKeywords] = useState<string[]>([]);
  const [pages, setPages] = useState<LandingPage[]>([]);
  const [failed, setFailed] = useState(false);
  const [exporting, setExporting] = useState(false);
  // L2: the submits of one lead, opened from its "N submits" link.
  const [open, setOpen] = useState<{ id: string; touches: LeadTouch[] | null } | null>(null);
  const toggleTouches = async (l: LandingLead) => {
    if (open?.id === l.id) return setOpen(null);
    setOpen({ id: l.id, touches: null });
    try {
      const r = await api.get<{ touches: LeadTouch[] }>(`/clients/${client.id}/landing-pages/leads/${l.id}/touches`);
      setOpen((o) => (o?.id === l.id ? { id: l.id, touches: r.touches } : o));
    } catch (err) {
      setOpen(null);
      toast.fail("Could not load the submits", err);
    }
  };
  usePageHead(phone ? null : { title: "Leads", sub: `People who filled in a ${client.name} landing page form.` });
  usePhoneBar(phone ? { title: "Leads", back: () => navigate("workflows", "automations") } : null);

  const query = useMemo(() => leadsQuery({ pageId, keyword, source, heard }), [pageId, keyword, source, heard]);
  const nFilters = activeFilters({ pageId, keyword, source, heard });

  const load = useCallback(async () => {
    try {
      const r = await api.get<{ leads: LandingLead[]; keywords: string[]; sources?: string[]; heard?: string[] }>(`/clients/${client.id}/landing-pages/leads${query}`);
      setLeads(r.leads);
      setKeywords(r.keywords);
      setSources(r.sources ?? []);
      setHeardOpts(r.heard ?? []);
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, [client.id, query]);
  useEffect(() => {
    if (showLanding(client)) void load();
  }, [client, load]);
  useEffect(() => {
    if (!showLanding(client)) return;
    api
      .get<{ pages: LandingPage[] }>(`/clients/${client.id}/landing-pages`)
      .then((r) => setPages(r.pages))
      .catch(() => undefined);
  }, [client]);
  // Email statuses move from queued to sent in seconds: refresh while any is in flight.
  useEffect(() => {
    if (!leads?.some((l) => l.emailStatus === "queued" || l.emailStatus === "sending")) return;
    const t = window.setInterval(() => void load(), 5000);
    return () => window.clearInterval(t);
  }, [leads, load]);

  if (!showLanding(client)) return null;

  const exportCsv = async () => {
    setExporting(true);
    try {
      await api.download(`/clients/${client.id}/landing-pages/leads.csv${query}`, `leads-${new Date().toISOString().slice(0, 10)}.csv`);
    } catch (err) {
      toast.fail("Could not export the leads", err);
    } finally {
      setExporting(false);
    }
  };

  /** L1: the Contacted toggle (optimistic; put back if the save fails). */
  const toggleContacted = async (l: LandingLead) => {
    const next = !l.contactedAt;
    const at = next ? new Date().toISOString() : null;
    setLeads((ls) => ls?.map((x) => (x.id === l.id ? { ...x, contactedAt: at } : x)) ?? ls);
    try {
      const r = await api.patch<{ contactedAt: string | null }>(`/clients/${client.id}/landing-pages/leads/${l.id}`, { contacted: next });
      setLeads((ls) => ls?.map((x) => (x.id === l.id ? { ...x, contactedAt: r.contactedAt } : x)) ?? ls);
    } catch (err) {
      setLeads((ls) => ls?.map((x) => (x.id === l.id ? { ...x, contactedAt: l.contactedAt ?? null } : x)) ?? ls);
      toast.fail("Could not save Contacted", err);
    }
  };
  const contacted = (l: LandingLead) => (
    <button
      type="button"
      role="switch"
      aria-checked={!!l.contactedAt}
      aria-label={`Contacted ${leadName(l)}`}
      className={`lp-contacted${l.contactedAt ? " on" : ""}`}
      disabled={viewer}
      title={l.contactedAt ? `Contacted ${when(l.contactedAt)}` : "Mark as contacted"}
      onClick={() => void toggleContacted(l)}
      data-testid={`leads.contacted.${l.id}`}
    >
      <span className={`au-tog${l.contactedAt ? " on" : ""}`} aria-hidden="true" />
      <span>{l.contactedAt ? "Contacted" : "Not yet"}</span>
    </button>
  );
  const SOURCE_LABEL: Record<string, string> = { ...PLATFORM, direct: "Direct" };
  const filterFields = (
    <>
      <label className="lp-sel">
        <span>Video</span>
        <select value={pageId} onChange={(e) => setPageId(e.target.value)} data-testid="leads.filter.video">
          <option value="">All videos</option>
          {pages.map((p) => (
            <option key={p.id} value={p.id}>
              {p.title}
            </option>
          ))}
        </select>
      </label>
      <label className="lp-sel">
        <span>Keyword</span>
        <select value={keyword} onChange={(e) => setKeyword(e.target.value)} data-testid="leads.filter.keyword">
          <option value="">All keywords</option>
          {keywords.map((k) => (
            <option key={k} value={k}>
              {k}
            </option>
          ))}
        </select>
      </label>
      <label className="lp-sel">
        <span>Source</span>
        <select value={source} onChange={(e) => setSource(e.target.value)} data-testid="leads.filter.source">
          <option value="">All sources</option>
          {sources.map((s) => (
            <option key={s} value={s}>
              {SOURCE_LABEL[s] ?? s}
            </option>
          ))}
        </select>
      </label>
      <label className="lp-sel">
        <span>How they heard</span>
        <select value={heard} onChange={(e) => setHeard(e.target.value)} data-testid="leads.filter.heard">
          <option value="">Any answer</option>
          {heardOpts.map((h) => (
            <option key={h} value={h}>
              {h}
            </option>
          ))}
        </select>
      </label>
    </>
  );
  const exportBtn = (
    <button type="button" className={phone ? "mb-btn" : "ibx-btn"} disabled={exporting || !leads?.length} onClick={() => void exportCsv()} data-testid="leads.export">
      {exporting ? "Exporting..." : "Export CSV"}
    </button>
  );
  // Desktop: the filters in a row. Phone: one Filters button and a sheet (L1), Export beside it.
  const filters = phone ? (
    <div className="lp-filters ph">
      <button type="button" className="mb-btn" aria-haspopup="dialog" onClick={() => setSheet(true)} data-testid="leads.filters">
        <I name="i-filter" />
        {nFilters ? `Filters (${nFilters})` : "Filters"}
      </button>
      {exportBtn}
      {sheet && (
        <Dialog
          phone
          title="Filter leads"
          onClose={() => setSheet(false)}
          testId="leads.sheet"
          foot={
            <div className="lp-sheetfoot">
              <button type="button" className="mb-btn" disabled={!nFilters} onClick={() => (setPageId(""), setKeyword(""), setSource(""), setHeard(""))} data-testid="leads.filters.clear">
                Clear
              </button>
              <button type="button" className="mb-btn pri" onClick={() => setSheet(false)} data-testid="leads.filters.done">
                Show {leads?.length ?? 0} {leads?.length === 1 ? "lead" : "leads"}
              </button>
            </div>
          }
        >
          <div className="lp-filters ph lp-sheetbody">{filterFields}</div>
        </Dialog>
      )}
    </div>
  ) : (
    <div className="lp-filters">
      {filterFields}
      {exportBtn}
    </div>
  );

  const pill = (l: LandingLead) => {
    const p = emailPill(l.emailStatus);
    return (
      <span className={`au-pill${p.tone ? ` ${p.tone}` : ""}`} title={l.emailError ?? undefined}>
        {p.label}
      </span>
    );
  };
  /** Verified / Unverified / Unsubscribed, the submits link, and the submits when open (L2). */
  const state = (l: LandingLead) => {
    const p = leadStatePill(l);
    const shown = open?.id === l.id ? open : null;
    return (
      <div className="lp-state">
        <span className={`au-pill${p.tone ? ` ${p.tone}` : ""}`} data-testid={`leads.state.${l.id}`}>
          {p.label}
        </span>
        <button type="button" className="lp-subs" aria-expanded={!!shown} onClick={() => void toggleTouches(l)} data-testid={`leads.submits.${l.id}`}>
          {submitsLabel(l.touchCount)}
        </button>
        {shown && (
          <ul className="lp-touches" aria-label={`Submits by ${leadName(l)}`}>
            {!shown.touches ? (
              <li>Loading...</li>
            ) : (
              shown.touches.map((t) => (
                <li key={t.id}>
                  {when(t.createdAt)}: {[t.utmSource, t.utmMedium, t.utmContent].filter(Boolean).join(" / ") || "no tracking"}
                  {t.heardAbout ? `, heard via ${t.heardAbout === "Other" && t.heardAboutOther ? `Other: ${t.heardAboutOther}` : t.heardAbout}` : ""}
                </li>
              ))
            )}
          </ul>
        )}
      </div>
    );
  };

  return (
    <div className={`ibx-wrap au lp-leads${phone ? " ph" : ""}`} data-testid="leads">
      {!phone && (
        <a className="au-lnk lp-back" {...linkProps("workflows", "automations")}>
          <I name="i-chev-l" />
          Automations
        </a>
      )}
      {filters}
      {failed ? (
        <p className="au-empty-side">
          Could not load the leads.{" "}
          <button type="button" className="au-lnk" onClick={() => void load()}>
            Try again
          </button>
        </p>
      ) : !leads ? (
        <p className="au-empty-side">Loading...</p>
      ) : !leads.length ? (
        <p className="au-empty-side" data-testid="leads.empty">
          {nFilters ? "No leads match these filters." : "No leads yet. They appear here as soon as someone fills in a landing page form."}
        </p>
      ) : phone ? (
        <ul className="lp-lcards" aria-label="Leads">
          {leads.map((l) => (
            <li key={l.id} className="mb-card lp-lcard" data-testid={`leads.row.${l.id}`}>
              <div className="lp-lch">
                <b>{leadName(l)}</b>
                {pill(l)}
              </div>
              {state(l)}
              {contacted(l)}
              <a className="lp-mail" href={`mailto:${l.email}`}>
                {l.email}
              </a>
              <dl>
                <dt>Video</dt>
                <dd>{l.videoTitle}</dd>
                <dt>Keyword</dt>
                <dd>{l.keyword ?? "None"}</dd>
                <dt>Platform</dt>
                <dd>{l.platform ? PLATFORM[l.platform] ?? l.platform : "Unknown"}</dd>
                <dt>Heard via</dt>
                <dd>{heardLabel(l)}</dd>
                <dt>Date</dt>
                <dd>{when(l.createdAt)}</dd>
              </dl>
              {deliveryLabel(l.emailDelivery) && <span className="lp-deliv">Email {deliveryLabel(l.emailDelivery)!.toLowerCase()}</span>}
              {l.emailStatus === "failed" && l.emailError && <p className="au-help warn">Email failed: {l.emailError}</p>}
              {l.emailStatus === "not_configured" && <p className="au-help warn">Email is not set up on the server (RESEND_API_KEY).</p>}
            </li>
          ))}
        </ul>
      ) : (
        <section className="au-card p0 lp-table" aria-label="Leads">
          <table>
            <thead>
              <tr>
                <th scope="col">Name</th>
                <th scope="col">Email</th>
                <th scope="col">Video</th>
                <th scope="col">Keyword</th>
                <th scope="col">Platform</th>
                <th scope="col">Heard via</th>
                <th scope="col">Email sent</th>
                <th scope="col">Lead</th>
                <th scope="col">Contacted</th>
                <th scope="col">Date</th>
              </tr>
            </thead>
            <tbody>
              {leads.map((l) => (
                <tr key={l.id} data-testid={`leads.row.${l.id}`}>
                  <td>
                    <b>{leadName(l)}</b>
                  </td>
                  <td>
                    <a href={`mailto:${l.email}`}>{l.email}</a>
                  </td>
                  <td className="lp-vt" title={l.videoTitle}>
                    {l.videoTitle}
                  </td>
                  <td>{l.keyword ? <span className="au-kw">{l.keyword}</span> : "None"}</td>
                  <td>{l.platform ? PLATFORM[l.platform] ?? l.platform : "Unknown"}</td>
                  <td>{heardLabel(l)}</td>
                  <td>
                    {pill(l)}
                    {l.emailStatus === "failed" && l.emailError && <small className="lp-err">{l.emailError}</small>}
                    {deliveryLabel(l.emailDelivery) && <small className="lp-deliv">{deliveryLabel(l.emailDelivery)}</small>}
                  </td>
                  <td>{state(l)}</td>
                  <td>{contacted(l)}</td>
                  <td className="lp-when">{when(l.createdAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}
    </div>
  );
}
