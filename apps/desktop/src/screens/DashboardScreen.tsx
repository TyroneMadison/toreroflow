import { useCallback, useEffect, useMemo, useState, type CSSProperties, type ReactNode } from "react";
import BrandAvatar from "../components/BrandAvatar";
import BrandViewsChart from "../components/BrandViewsChart";
import DataProvenance from "../components/DataProvenance";
import PageHeader from "../components/PageHeader";
import Pf from "../components/Pf";
import { Empty, ErrorState, Loading } from "../components/states";
import { api, type ClientAnalytics, type ClientPost } from "../lib/api";
import BestTimes from "../components/BestTimes";
import QuotaCard from "../components/QuotaCard";
import PhoneViewsChart from "../components/mobile/PhoneViewsChart";
import { useIsPhone } from "../lib/phone";
import { brandColor } from "../lib/avatar";
import { dailyViews, pctChange } from "../lib/brandTrend";
import { PF_ID } from "../lib/platforms";
import { setQuery, useRoute } from "../lib/routes";
import { useAppState } from "../state/AppState";
import "./DashboardScreen.css";

interface DashboardScreenProps {
  onOpenInsights(clientId: string): void;
  onOpenConnect(): void;
}

function fmt(n: number | null | undefined): string {
  if (n == null) return "-";
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(Math.round(n));
}

const fmtPct = (p: number) => `${p >= 0 ? "▲" : "▼"} ${Math.abs(p).toFixed(1)}%`;

/** Quick glance across every brand; the Analytics tab is the deep dive. */
const RANGES = [30, 60, 90] as const;

interface BrandData {
  a: ClientAnalytics;
  /** Views in the window before this one; null when that request failed. */
  prevViews: number | null;
  series: number[];
}

type Load = { state: "loading" } | { state: "error" } | { state: "ready"; data: Record<string, BrandData> };

/** What each account adds to the brand's views, most first. Only when there is more than one to tell apart. */
function AccountViews({ accounts }: { accounts: ClientAnalytics["accounts"] }) {
  if (accounts.length < 2) return null;
  return (
    <ul className="acct-views" aria-label="Views by account">
      {[...accounts]
        .sort((a, b) => b.window.views - a.window.views)
        .map((a) => (
          <li key={a.id}>
            <Pf p={PF_ID[a.platform]} size="sm" />
            <span>{/\s/.test(a.handle) ? a.handle : `@${a.handle.replace(/^@/, "")}`}</span>
            <b>{fmt(a.window.views)}</b>
          </li>
        ))}
    </ul>
  );
}

/** A small trend line for a card, same shape as the mockup's. */
function Sparkline({ values, color, w = 120, h = 36 }: { values: number[]; color: string; w?: number; h?: number }) {
  // Min to max, not zero to max: a sparkline is about shape, not size.
  const min = Math.min(...values);
  const span = Math.max(1, Math.max(...values) - min);
  const pts = values
    .map((v, i) => `${((i / (values.length - 1)) * w).toFixed(1)},${(h - 3 - ((v - min) / span) * (h - 6)).toFixed(1)}`)
    .join(" ");
  return (
    <svg width={w} height={h} viewBox={`0 0 ${w} ${h}`} aria-hidden="true">
      <polyline points={pts} fill="none" stroke={color} strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" style={{ filter: `drop-shadow(0 0 4px ${color})` }} />
    </svg>
  );
}

export default function DashboardScreen({ onOpenInsights, onOpenConnect }: DashboardScreenProps) {
  const { clients, selectedClient } = useAppState();
  const isPhone = useIsPhone();
  // Phone only: the active brand's published history for Best times.
  const [bestPosts, setBestPosts] = useState<ClientPost[]>([]);
  useEffect(() => {
    if (!isPhone || !selectedClient) return;
    let gone = false;
    api
      .get<{ posts: ClientPost[] }>(`/clients/${selectedClient.id}/analytics/posts`)
      .then((d) => !gone && setBestPosts(d.posts))
      .catch(() => !gone && setBestPosts([]));
    return () => {
      gone = true;
    };
  }, [isPhone, selectedClient]);
  // The period lives in ?range; one this screen does not offer reads as 30.
  const { range } = useRoute();
  const days: number = RANGES.find((r) => r === range) ?? 30;
  const [load, setLoad] = useState<Load>({ state: "loading" });
  const [nonce, setNonce] = useState(0);
  const refresh = useCallback(() => setNonce((n) => n + 1), []);

  /** Every platform connected anywhere, since this screen spans all brands. */
  const allPlatforms = useMemo(
    () =>
      clients.flatMap((c) =>
        c.accounts.filter((a) => a.status === "connected").map((a) => a.platform),
      ),
    [clients],
  );

  useEffect(() => {
    if (!clients.length) return;
    let cancelled = false;
    setLoad({ state: "loading" });
    void (async () => {
      const entries = await Promise.all(
        clients.map(async (c) => {
          // ponytail: the previous period is the doubled window minus this one,
          // so each brand costs two requests. A prevViews field on the
          // analytics route would make it one.
          const [cur, both] = await Promise.allSettled([
            api.get<ClientAnalytics>(`/clients/${c.id}/analytics?days=${days}`),
            api.get<ClientAnalytics>(`/clients/${c.id}/analytics?days=${days * 2}`),
          ]);
          if (cur.status === "rejected") return null;
          const a = cur.value;
          const prevViews = both.status === "fulfilled" ? both.value.totals.views - a.totals.views : null;
          return [c.id, { a, prevViews, series: dailyViews(a, days) }] as const;
        }),
      );
      if (cancelled) return;
      const ok = entries.filter((e): e is NonNullable<typeof e> => e !== null);
      // One brand failing still shows the rest; only nothing at all is an error.
      setLoad(ok.length ? { state: "ready", data: Object.fromEntries(ok) } : { state: "error" });
    })();
    return () => {
      cancelled = true;
    };
  }, [clients, days, nonce]);

  const state = clients.length === 0 ? "empty" : load.state;
  const data = load.state === "ready" ? load.data : {};

  /** CSV of exactly what the cards show, for pasting into a client email. */
  const exportReport = () => {
    const rows = [["Brand", "Views", "Change %", "Retention (s)", "Likes", "Comments"]];
    for (const c of clients) {
      const d = data[c.id];
      if (!d) continue;
      const p = pctChange(d.a.totals.views, d.prevViews);
      rows.push([
        c.name,
        String(d.a.totals.views),
        p == null ? "" : p.toFixed(1),
        d.a.totals.avgWatchSec == null ? "" : d.a.totals.avgWatchSec.toFixed(1),
        String(d.a.totals.likes),
        String(d.a.totals.comments),
      ]);
    }
    const csv = rows.map((r) => r.map((v) => `"${v.replace(/"/g, '""')}"`).join(",")).join("\n");
    const url = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `toreroflow-dashboard-${days}d-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const series = clients
    .map((c, i) => ({ id: c.id, name: c.name, color: brandColor(i), values: data[c.id]?.series ?? [] }))
    .filter((s) => s.values.length > 1);
  const totalViews = clients.reduce((s, c) => s + (data[c.id]?.a.totals.views ?? 0), 0);
  const knownPrev = clients.filter((c) => data[c.id]?.prevViews != null);
  const totalChange = knownPrev.length
    ? pctChange(
        knownPrev.reduce((s, c) => s + data[c.id]!.a.totals.views, 0),
        knownPrev.reduce((s, c) => s + data[c.id]!.prevViews!, 0),
      )
    : null;
  const chartLabel =
    `Views per day over the last ${days} days. ` +
    series
      .map((s) => {
        const d = data[s.id]!;
        const p = pctChange(d.a.totals.views, d.prevViews);
        return `${s.name}: ${fmt(d.a.totals.views)}${p == null ? "" : `, ${p >= 0 ? "up" : "down"} ${Math.abs(p).toFixed(1)}%`}.`;
      })
      .join(" ");

  // Day labels under the chart: five, evenly spaced, ending today.
  const ticks = [0, 1, 2, 3, 4].map((k) => {
    const back = Math.round(((4 - k) / 4) * (days - 1));
    return new Date(Date.now() - back * 86_400_000).toLocaleDateString([], { month: "short", day: "numeric" });
  });

  const controls = (
    <>
      <div className="tf-seg glass-z1" role="group" aria-label="Date range">
        {RANGES.map((r) => (
          <button
            key={r}
            type="button"
            aria-pressed={days === r}
            onClick={() => setQuery({ range: r })}
            data-testid={`dashboard.range.${r}`}
          >
            {r}d
          </button>
        ))}
      </div>
      <button type="button" className="tf-btn glass-z1" onClick={refresh} disabled={state === "loading"} data-testid="dashboard.refresh">
        <svg aria-hidden="true">
          <use href="#i-refresh" />
        </svg>
        Refresh
      </button>
      <button type="button" className="tf-btn glass-z1" onClick={exportReport} disabled={state !== "ready"} data-testid="dashboard.export">
        <svg aria-hidden="true">
          <use href="#i-dl" />
        </svg>
        Export report
      </button>
      <button type="button" className="tf-btn pri" onClick={onOpenConnect} data-testid="dashboard.add-client">
        <svg aria-hidden="true">
          <use href="#i-plus" />
        </svg>
        Add client
      </button>
    </>
  );

  const wrap = (body: ReactNode) =>
    state === "loading" ? (
      <Loading screen="dashboard" label="Loading the numbers">
        {body}
      </Loading>
    ) : (
      body
    );

  if (isPhone) {
    // Phone dashboard (mobile pass): period chips with words and the dates,
    // one readable chart first, one summary card per brand (the active one
    // outlined), Add client as a dashed row, then the active brand's work
    // this period and best times. Page tabs live in More on the phone.
    const day = (d: Date) => d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
    const from = new Date(Date.now() - (days - 1) * 86_400_000);
    const skel = <span className="skel" />;
    return (
      <section className="dash mb-page mb-dash" data-screen="dashboard" data-state={state} aria-busy={state === "loading"}>
        <div className="mb-head">
          <div>
            <div className="mb-eyebrow">Overview</div>
            <h1 className="mb-h1">Dashboard</h1>
            <p className="mb-sub">
              {clients.length
                ? `Quick overview across ${clients.length} ${clients.length === 1 ? "brand" : "brands"}`
                : "Add your first brand to get started"}
            </p>
          </div>
          <button type="button" className="mb-ib" aria-label="Refresh" onClick={refresh} disabled={state === "loading"} data-testid="dashboard.refresh">
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <use href="#i-refresh" />
            </svg>
          </button>
        </div>
        <div className="mb-range" role="group" aria-label="Date range">
          {RANGES.map((r) => (
            <button
              key={r}
              type="button"
              className={`mb-chip${days === r ? " on" : ""}`}
              aria-pressed={days === r}
              onClick={() => setQuery({ range: r })}
              data-testid={`dashboard.range.${r}`}
            >
              {r} days
            </button>
          ))}
          <span className="mb-dates">
            {day(from)} to {day(new Date())}
          </span>
        </div>

        {state === "empty" && (
          <Empty
            screen="dashboard"
            title="No brands yet"
            hint="Every brand you add gets its own results card here."
            action={
              <button type="button" className="mb-btn pri" onClick={onOpenConnect} data-testid="dashboard.empty.add-client">
                Add client
              </button>
            }
          />
        )}
        {state === "error" && (
          <ErrorState
            screen="dashboard"
            message="None of the brands' analytics came back. Check that the API is online, then try again."
            onRetry={refresh}
          />
        )}

        {(state === "loading" || state === "ready") && (
          <>
            <section className="mb-card mb-vcard" aria-labelledby="mvot" data-testid="dashboard.views-chart">
              <div className="mb-lab" id="mvot">
                Views, all brands
              </div>
              <div className="mb-vtop">
                <span className="mb-num">{state === "loading" ? skel : fmt(totalViews)}</span>
                {totalChange != null && (
                  <span className={`mb-delta ${totalChange < 0 ? "down" : "up"}`}>
                    {totalChange < 0 ? "▼" : "▲"} {Math.abs(totalChange).toFixed(1)}%
                  </span>
                )}
                <span className="mb-vvs">vs the {days} days before</span>
              </div>
              {series.length > 0 ? (
                <PhoneViewsChart series={series} days={days} label={chartLabel} />
              ) : (
                state === "ready" && <p className="mb-p muted small">No daily views recorded in this window yet.</p>
              )}
              <div className="mb-vlg">
                {clients.map((c, i) => (
                  <span key={c.id} style={{ ["--c" as string]: brandColor(i) }}>
                    <b>
                      <i />
                      {c.name}
                    </b>
                    {data[c.id] ? fmt(data[c.id]!.a.totals.views) : "-"}
                  </span>
                ))}
              </div>
            </section>

            <div className="mb-sech">
              <h2 className="mb-h2">Brands</h2>
              <button type="button" className="mb-btn ghost sm" onClick={exportReport} disabled={state !== "ready"} data-testid="dashboard.export">
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  <use href="#i-dl" />
                </svg>
                Export report
              </button>
            </div>

            {clients.map((client, i) => {
              const d = data[client.id];
              const connected = client.accounts.filter((a) => a.status === "connected");
              const change = d ? pctChange(d.a.totals.views, d.prevViews) : null;
              const on = client.id === selectedClient?.id;
              const tiles: Array<[string, string]> = [
                ["Views", d ? fmt(d.a.totals.views) : "-"],
                ["Retention", d?.a.totals.avgWatchSec != null ? `${d.a.totals.avgWatchSec.toFixed(1)}s` : "-"],
                ["Likes", d?.a.hasData ? fmt(d.a.totals.likes) : "-"],
                ["Comments", d?.a.hasData ? fmt(d.a.totals.comments) : "-"],
              ];
              return (
                <section
                  key={client.id}
                  className={`mb-card mb-bc${on ? " on" : ""}`}
                  aria-label={client.name}
                  onClick={() => onOpenInsights(client.id)}
                  data-testid={`dashboard.brand-card.${client.id}`}
                >
                  <div className="mb-bch">
                    <BrandAvatar client={client} index={i} size={40} />
                    <span className="mb-bcn">
                      <b>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onOpenInsights(client.id);
                          }}
                          data-testid={`dashboard.brand-card.${client.id}.open`}
                        >
                          {client.name}
                        </button>
                        {on && <span className="mb-pill acc nodot">Active</span>}
                      </b>
                      <small>
                        {connected.map((a) => (
                          <Pf key={a.id} p={PF_ID[a.platform]} size="xs" />
                        ))}
                        {connected.length
                          ? connected.length > 3
                            ? connected.length
                            : `${connected.length} ${connected.length === 1 ? "platform" : "platforms"}`
                          : "No platforms connected"}
                      </small>
                    </span>
                    {d && d.series.length > 1 && change != null && (
                      <span className="mb-trend">
                        <Sparkline values={d.series} color={change < 0 ? "var(--c-bad)" : "var(--c-ok)"} w={64} h={24} />
                        <span className={`mb-delta ${change < 0 ? "down" : "up"}`}>{fmtPct(change)}</span>
                      </span>
                    )}
                  </div>
                  <dl className="mb-tiles4">
                    {tiles.map(([label, value]) => (
                      <div key={label}>
                        <dt>{label}</dt>
                        <dd>{state === "loading" ? skel : value}</dd>
                      </div>
                    ))}
                  </dl>
                  {d && <AccountViews accounts={d.a.accounts} />}
                </section>
              );
            })}

            <button type="button" className="mb-addrow" onClick={onOpenConnect} data-testid="dashboard.add-client">
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <use href="#i-plus" />
              </svg>
              Add client
            </button>

            {selectedClient && <QuotaCard clientId={selectedClient.id} clientName={selectedClient.name} reloadKey={nonce} />}
            {selectedClient && (
              <section className="mb-card mb-best" aria-label="Best times to post">
                <div>
                  <h3 className="mb-cardt">Best times to post</h3>
                  <p className="mb-p muted small">{selectedClient.name}, average views per post by hour</p>
                </div>
                <BestTimes posts={bestPosts} />
              </section>
            )}
          </>
        )}
        <DataProvenance platforms={allPlatforms} />
      </section>
    );
  }

  return (
    <section className="dash" data-screen="dashboard" data-state={state} aria-busy={state === "loading"}>
      <PageHeader
        screen="dashboard"
        subtitle={`Toreroflow by Torerone · ${
          clients.length
            ? `Quick overview across ${clients.length} ${clients.length === 1 ? "brand" : "brands"}`
            : "Add your first brand to get started"
        }`}
        controls={controls}
      />

      {state === "empty" && (
        <Empty
          screen="dashboard"
          title="No brands yet"
          hint="Every brand you add gets its own results card here."
          action={
            <button type="button" className="tf-btn pri" onClick={onOpenConnect} data-testid="dashboard.empty.add-client">
              Add client
            </button>
          }
        />
      )}

      {state === "error" && (
        <ErrorState
          screen="dashboard"
          message="None of the brands' analytics came back. Check that the API is online, then try again."
          onRetry={refresh}
        />
      )}

      {/* Loading keeps the cards' own skeleton, inside the shared wrapper. */}
      {(state === "loading" || state === "ready") &&
        wrap(
        <>
          <div className="dash-cards">
            {clients.map((client, i) => {
              const d = data[client.id];
              const connected = client.accounts.filter((a) => a.status === "connected");
              const change = d ? pctChange(d.a.totals.views, d.prevViews) : null;
              const changeColor = change != null && change < 0 ? "var(--c-bad)" : "var(--c-ok)";
              const nameId = `brand-${client.id}`;
              const tiles: Array<[string, string]> = [
                ["Views", d ? fmt(d.a.totals.views) : "-"],
                ["Retention", d?.a.totals.avgWatchSec != null ? `${d.a.totals.avgWatchSec.toFixed(1)}s` : "-"],
                ["Likes", d?.a.hasData ? fmt(d.a.totals.likes) : "-"],
                ["Comments", d?.a.hasData ? fmt(d.a.totals.comments) : "-"],
              ];
              return (
                <section
                  key={client.id}
                  className="bcard glass-z1"
                  aria-labelledby={nameId}
                  onClick={() => onOpenInsights(client.id)}
                  data-testid={`dashboard.brand-card.${client.id}`}
                >
                  <div className="bcard-h">
                    <BrandAvatar client={client} index={i} />
                    <div className="bcard-name">
                      <h2 id={nameId}>
                        {/* The card is clickable for a mouse; this is the same
                            action for a keyboard or a bot. */}
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onOpenInsights(client.id);
                          }}
                          data-testid={`dashboard.brand-card.${client.id}.open`}
                        >
                          {client.name}
                        </button>
                      </h2>
                      <small>
                        {connected.length
                          ? `${connected.length} connected ${connected.length === 1 ? "platform" : "platforms"}`
                          : "No platforms connected"}
                      </small>
                    </div>
                    {d && d.series.length > 1 && change != null && (
                      <div className="bc-trend">
                        <Sparkline values={d.series} color={changeColor} />
                        <div>
                          <em style={{ color: changeColor }}>{fmtPct(change)}</em> <span>views</span>
                        </div>
                      </div>
                    )}
                  </div>
                  {connected.length > 0 && (
                    <div className="bcard-pf" aria-label="Connected platforms">
                      {connected.map((a) => (
                        <Pf key={a.id} p={PF_ID[a.platform]} size="sm" />
                      ))}
                    </div>
                  )}
                  <dl className="bcard-tiles">
                    {tiles.map(([label, value]) => (
                      <div className="tile glass-z2" key={label}>
                        <dt className="tf-lbl">{label}</dt>
                        <dd>{state === "loading" ? <span className="skel" /> : value}</dd>
                      </div>
                    ))}
                  </dl>
                  {d && <AccountViews accounts={d.a.accounts} />}
                </section>
              );
            })}
          </div>

          <section className="vot glass-z1" aria-labelledby="vot-title" data-testid="dashboard.views-chart">
            <div className="vot-h">
              <div>
                <h2 id="vot-title" className="tf-lbl">
                  Views over time · all brands
                </h2>
                <div className="vot-total">
                  {state === "loading" ? <span className="skel" /> : fmt(totalViews)}
                  {totalChange != null && (
                    <span style={{ color: totalChange < 0 ? "var(--c-bad)" : "var(--c-ok)" }}>
                      {fmtPct(totalChange)} vs prev {days}d
                    </span>
                  )}
                </div>
              </div>
              <ul className="vot-leg" aria-label="Brands">
                {clients.map((c, i) => (
                  <li key={c.id} style={{ "--c": brandColor(i) } as CSSProperties}>
                    {c.name}
                  </li>
                ))}
              </ul>
            </div>
            <div className="vot-plot">
              {series.length > 0 ? (
                <BrandViewsChart series={series} label={chartLabel} />
              ) : (
                state === "ready" && <p className="vot-none">No daily views recorded in this window yet.</p>
              )}
            </div>
            <div className="vot-x" aria-hidden="true">
              {ticks.map((t, k) => (
                <span key={k}>{t}</span>
              ))}
            </div>
          </section>
        </>,
        )}

      {/* Every brand's platforms together: the dashboard is the one screen
          that spans all of them, so its footer names the whole set. */}
      <DataProvenance platforms={allPlatforms} />
    </section>
  );
}
