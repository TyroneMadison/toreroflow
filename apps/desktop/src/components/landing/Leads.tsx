import { useCallback, useEffect, useMemo, useState } from "react";
import { api, type ClientSummary } from "../../lib/api";
import { deliveryLabel, emailPill, heardLabel, leadName, leadStatePill, showLanding, submitsLabel, type LandingLead, type LandingPage, type LeadTouch } from "../../lib/landing";
import { usePageHead } from "../../lib/pageHead";
import { usePhoneBar } from "../../lib/phoneBar";
import { linkProps, navigate } from "../../lib/routes";
import { I } from "../automations/parts";
import { useToast } from "../Toasts";
import "./landing.css";

const when = (iso: string) => new Date(iso).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const PLATFORM: Record<string, string> = { instagram: "Instagram", tiktok: "TikTok", youtube: "YouTube", x: "X", linkedin: "LinkedIn", facebook: "Facebook" };

/**
 * Leads (K1, Torerone only): everyone who filled in a landing page form, with
 * the video, keyword, platform, how they heard and where their email stands.
 * Filter by video and keyword, export CSV. A deeper page of Automations
 * (/create/workflows/automations/leads), like the automation editor: no new
 * tab or nav item. Cards on a phone, a table on desktop.
 */
export default function Leads({ client, phone }: { client: ClientSummary; phone: boolean }) {
  const toast = useToast();
  const initialPage = new URLSearchParams(window.location.search).get("page") ?? "";
  const [pageId, setPageId] = useState(initialPage);
  const [keyword, setKeyword] = useState("");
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

  const query = useMemo(() => {
    const q = new URLSearchParams();
    if (pageId) q.set("pageId", pageId);
    if (keyword) q.set("keyword", keyword);
    const s = q.toString();
    return s ? `?${s}` : "";
  }, [pageId, keyword]);

  const load = useCallback(async () => {
    try {
      const r = await api.get<{ leads: LandingLead[]; keywords: string[] }>(`/clients/${client.id}/landing-pages/leads${query}`);
      setLeads(r.leads);
      setKeywords(r.keywords);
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

  const filters = (
    <div className={`lp-filters${phone ? " ph" : ""}`}>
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
      <button type="button" className={phone ? "mb-btn" : "ibx-btn"} disabled={exporting || !leads?.length} onClick={() => void exportCsv()} data-testid="leads.export">
        {exporting ? "Exporting..." : "Export CSV"}
      </button>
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
          {pageId || keyword ? "No leads match these filters." : "No leads yet. They appear here as soon as someone fills in a landing page form."}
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
