import { useEffect, useMemo, useState } from "react";
import { buildFunnel, funnelRate, funnelViews, sortFunnel, type FunnelRow, type FunnelSort } from "@toreroflow/core";
import { api, fileUrl, type ClientPost } from "../../lib/api";
import { FUNNEL_COLS, nextSort, PHONE_SORTS, perPlatformLine } from "../../lib/funnel";
import { fmt } from "./fmt";
import "./funnel.css";

/**
 * Measure's lead funnel (L3, item 22, Torerone only; the caller checks the
 * brand): per landing page video, views on every platform, landing page
 * visits, leads and both conversion rates, ranked by leads. A sortable table
 * on desktop and web, cards on phones. Views are joined from the posts the
 * screen already shows, so they are Measure's own numbers.
 */
interface FunnelPage {
  pageId: string;
  slug: string;
  title: string;
  thumbUrl: string | null;
  calendarPostId: string | null;
  keys: string[];
  visits: number;
  leads: number;
}

export default function LeadFunnel({ clientId, posts, phone = false }: { clientId: string; posts: readonly ClientPost[] | null; phone?: boolean }) {
  const [pages, setPages] = useState<FunnelPage[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  const [sort, setSort] = useState<{ key: FunnelSort; dir: "asc" | "desc" }>({ key: "rank", dir: "asc" });

  useEffect(() => {
    let live = true;
    setFailed(false);
    api
      .get<{ pages: FunnelPage[] }>(`/clients/${clientId}/measure/funnel`)
      .then((r) => live && setPages(r.pages))
      .catch(() => {
        if (!live) return;
        setPages(null);
        setFailed(true);
      });
    return () => {
      live = false;
    };
  }, [clientId, retry]);

  const rows: FunnelRow[] = useMemo(
    () => (pages ? sortFunnel(buildFunnel(pages.map((p) => ({ ...p, views: funnelViews(p.keys, posts ?? []) }))), sort.key, sort.dir) : []),
    [pages, posts, sort],
  );

  const body = failed ? (
    <div className="lf-empty" role="alert">
      <b>Could not load the lead funnel.</b>
      <button type="button" className={phone ? "mb-btn ghost sm" : "btn ghost"} onClick={() => setRetry((n) => n + 1)}>
        Try again
      </button>
    </div>
  ) : pages === null ? (
    <div className="lf-empty">
      <b>Loading leads</b>
    </div>
  ) : !rows.length ? (
    <div className="lf-empty" data-testid="measure.funnel.empty">
      <b>No landing pages yet</b>
      <p>Make one for a video in Create, Workflows. Its views, visits and leads show here, ranked by leads.</p>
    </div>
  ) : phone ? (
    <div className="lf-cards">
      {rows.map((r) => (
        <article className="lf-card" key={r.pageId} data-testid="measure.funnel.row">
          <div className="lf-ch">
            <span className="lf-rk" aria-label={`Rank ${r.rank}`}>
              {r.rank}
            </span>
            <span className="lf-thumb">{r.thumbUrl && <img src={fileUrl(r.thumbUrl) ?? undefined} alt="" />}</span>
            <span className="lf-t">
              <b>{r.title}</b>
              <small>{perPlatformLine(r.views) || "No views counted yet"}</small>
            </span>
          </div>
          <dl className="lf-stats">
            <div>
              <dt>Views</dt>
              <dd>{fmt(r.viewsTotal)}</dd>
            </div>
            <div>
              <dt>Visits</dt>
              <dd>{fmt(r.visits)}</dd>
            </div>
            <div>
              <dt>Leads</dt>
              <dd className="lf-leads">{r.leads}</dd>
            </div>
            <div>
              <dt>Leads / visits</dt>
              <dd>{funnelRate(r.visitRate)}</dd>
            </div>
            <div>
              <dt>Leads / views</dt>
              <dd>{funnelRate(r.viewRate)}</dd>
            </div>
          </dl>
        </article>
      ))}
    </div>
  ) : (
    <div className="lf-scroll">
      <table className="lf-table">
        <thead>
          <tr>
            {FUNNEL_COLS.map((c) => {
              const on = sort.key === c.key;
              return (
                <th key={c.key} className={c.num ? "num" : undefined} aria-sort={on ? (sort.dir === "asc" ? "ascending" : "descending") : "none"}>
                  <button
                    type="button"
                    className={`lf-sort${on ? " on" : ""}`}
                    data-testid={`measure.funnel.sort.${c.key}`}
                    onClick={() => setSort(nextSort(sort, c.key))}
                  >
                    {c.label}
                    <span className="lf-arrow" aria-hidden="true">
                      {on ? (sort.dir === "asc" ? "▲" : "▼") : ""}
                    </span>
                  </button>
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.pageId} data-testid="measure.funnel.row">
              <td className="lf-rank">{r.rank}</td>
              <td>
                <div className="lf-vid">
                  <span className="lf-thumb">{r.thumbUrl && <img src={fileUrl(r.thumbUrl) ?? undefined} alt="" />}</span>
                  <span className="lf-t">
                    <b title={r.title}>{r.title}</b>
                    <small>/v/{r.slug}</small>
                  </span>
                </div>
              </td>
              <td className="num">
                <b>{fmt(r.viewsTotal)}</b>
                <small>{perPlatformLine(r.views) || "none yet"}</small>
              </td>
              <td className="num">{fmt(r.visits)}</td>
              <td className="num lf-leads">{r.leads}</td>
              <td className="num">{funnelRate(r.visitRate)}</td>
              <td className="num">{funnelRate(r.viewRate)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );

  if (phone) {
    return (
      <section className="mb-card lf-ph" data-testid="measure.funnel">
        <div className="rp-cardh row">
          <h3>Lead funnel</h3>
          <small>Views, visits and leads per video</small>
        </div>
        {rows.length > 1 && (
          <label className="lf-sortlab">
            <span>Rank by</span>
            <select
              className="lf-select"
              data-testid="measure.funnel.sort"
              value={PHONE_SORTS.find((s) => s.key === sort.key && s.dir === sort.dir)?.id ?? "rank"}
              onChange={(e) => {
                const s = PHONE_SORTS.find((x) => x.id === e.target.value) ?? PHONE_SORTS[0]!;
                setSort({ key: s.key, dir: s.dir });
              }}
            >
              {PHONE_SORTS.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.label}
                </option>
              ))}
            </select>
          </label>
        )}
        {body}
      </section>
    );
  }
  return (
    <section id="an-funnel" className="card glass lf" data-testid="measure.funnel">
      <div className="rowhead">
        <div>
          <h3>Lead funnel</h3>
          <div className="sub">Views on every platform, landing page visits and leads per video. Ranked by leads; click a column to sort.</div>
        </div>
      </div>
      {body}
    </section>
  );
}
