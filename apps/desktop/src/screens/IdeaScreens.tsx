import { useCallback, useEffect, useMemo, useState } from "react";
import {
  FailedPostListSchema,
  FailedPostRetryResultSchema,
  InsightsResponseSchema,
  REPORT_SENDER,
  type MonthlyReport,
  type ReportJobConfig,
} from "@toreroflow/contracts";
import { api, fileUrl, type ClientPost, type MediaAssetInfo, type PostTargetInfo } from "../lib/api";
import {
  bestTime,
  BANDS,
  compact,
  DAYS,
  ENOUGH_POSTS,
  fmtEt,
  hourLabel,
  insightTable,
  monthLabel,
  nextRunLabel,
  recentMonths,
  RETRY_OUTCOME,
  slotLabel,
  SOURCE_LABEL,
} from "../lib/ideas";
import { linkProps, navigate } from "../lib/routes";
import { FAILED_CHANGED, useFailedPosts } from "../lib/failedPosts";
import { useIsPhone } from "../lib/phone";
import SwipeRow from "../components/mobile/SwipeRow";
import ConfirmSheet from "../components/mobile/ConfirmSheet";
import { PF_ID, PLATFORM_LABELS, type Platform } from "../lib/platforms";
import Pf from "../components/Pf";
import { useAppState } from "../state/AppState";
import { useToast } from "../components/Toasts";
import { Empty, ErrorState, Loading } from "../components/states";
import Select from "../components/Select";
import { Badge, KillSwitch, Lbl, Note } from "../components/ideas/IdeaBits";
import { Ic, PhoneHead, PickSheet, Sheet } from "../components/analytics/phoneBits";
import "./IdeaScreens.css";

/*
 * The ideas set on Sadie's endpoints (feat/toreroflow-ideas-be): the monthly
 * report, merged insights with best time to post, and failed posts.
 */

type FailedList = ReturnType<typeof FailedPostListSchema.parse>;
type RetryOutcome = ReturnType<typeof FailedPostRetryResultSchema.parse>["outcome"];
type Insights = ReturnType<typeof InsightsResponseSchema.parse>;

const errText = (err: unknown, fallback: string) => (err instanceof Error ? err.message : fallback);

export function useBrandVideos(clientId: string | null | undefined) {
  const [videos, setVideos] = useState<MediaAssetInfo[] | null>(null);
  useEffect(() => {
    setVideos(null);
    if (!clientId) return;
    api
      .get<MediaAssetInfo[]>(`/clients/${clientId}/media`)
      .then((list) => setVideos(list.filter((a) => a.kind === "video" && a.status === "ready")))
      .catch(() => setVideos([]));
  }, [clientId]);
  return videos;
}

/** The brand's post targets, for names behind the ids other routes answer with. */
function useBrandPosts(clientId: string | null | undefined) {
  const [posts, setPosts] = useState<PostTargetInfo[] | null>(null);
  useEffect(() => {
    setPosts(null);
    if (!clientId) return;
    api
      .get<PostTargetInfo[]>(`/clients/${clientId}/posts`)
      .then(setPosts)
      .catch(() => setPosts([]));
  }, [clientId]);
  return posts;
}

function Screen({ id, state, title, sub, children }: { id: string; state: string; title: string; sub: string; children: React.ReactNode }) {
  return (
    <section className="screen active id" data-screen={id} data-state={state}>
      <div className="topbar">
        <div className="h">
          <h2>{title}</h2>
          <p>{sub}</p>
        </div>
      </div>
      <div className="stage">{children}</div>
    </section>
  );
}

const NO_BRAND = (screen: string, hint: string) => <Empty screen={screen} title="No brand selected" hint={hint} />;

// ------------------------------------------------- the no-login page shell

export function PublicShell({
  title,
  children,
  phoneTitle,
  sub,
  brand,
  context,
  status,
}: {
  title: string;
  children: React.ReactNode;
  /** Phone only (mobile pass): the shorter title, one line under it, the brand and a status pill. */
  phoneTitle?: string;
  sub?: string;
  brand?: string;
  /** Replaces "For <brand>" in the phone header, e.g. "Review an edit". */
  context?: string;
  status?: React.ReactNode;
}) {
  const isPhone = useIsPhone();
  if (isPhone)
    return (
      <main className="id id-public mb-pub">
        <header className="mb-pubbar">
          <span className="mb-mk" aria-hidden="true">
            T
          </span>
          <span className="mb-grow">
            <b>Torerone</b>
            <small>{context ?? (brand ? `For ${brand}` : null) ? `${context ?? `For ${brand}`} · no account needed` : "No account needed"}</small>
          </span>
          {status}
        </header>
        <div className="mb-pubbody">
          <div>
            <h1 className="mb-h1 pub">{phoneTitle ?? title}</h1>
            {sub && <p className="mb-sub">{sub}</p>}
          </div>
          {children}
        </div>
      </main>
    );
  return (
    <main className="id id-public">
      <header className="id-pubhead">
        <h1>{title}</h1>
        <p>From Torerone. No account needed.</p>
      </header>
      <div className="card glass id-card">{children}</div>
    </main>
  );
}

// ------------------------------------------------------ 4. monthly report

export function MonthlyReportScreen() {
  const { selectedClient } = useAppState();
  const months = useMemo(() => recentMonths(6), []);
  const [month, setMonth] = useState(months[0]!);
  const [report, setReport] = useState<MonthlyReport | null>(null);
  const [config, setConfig] = useState<ReportJobConfig | null>(null);
  const [error, setError] = useState<string | null>(null);
  const posts = useBrandPosts(selectedClient?.id);
  const isPhone = useIsPhone();
  const [picking, setPicking] = useState(false);
  const [allPlan, setAllPlan] = useState(false);

  const load = useCallback(async () => {
    if (!selectedClient) return;
    setReport(null);
    try {
      const [r, c] = await Promise.all([
        api.get<MonthlyReport>(`/reports/monthly/${selectedClient.id}/${month}`),
        api.get<ReportJobConfig>("/reports/job-config"),
      ]);
      setReport(r);
      setConfig(c);
      setError(null);
    } catch (err) {
      setError(errText(err, "could not build the report"));
    }
  }, [selectedClient, month]);

  useEffect(() => {
    void load();
  }, [load]);

  const top = report?.topPostId ? posts?.find((p) => p.postId === report.topPostId)?.assetName : null;
  const state = !selectedClient ? "empty" : error ? "error" : report && config ? "ready" : "loading";

  // Phone (mobile pass, mockup "monthly"): the preview reads like the report
  // (three tiles, the top post), next month as a short list with See all, and
  // the schedule as a two-column list with the send switch and its warning.
  // The switch stays read-only, as on the desktop: sending is turned on at the server.
  if (isPhone) {
    const plan = (report?.nextMonthPlan ?? []).map((line) => {
      // The API writes "Nov 17, instagram: first caption line"; anything else shows as written.
      const m = /^([A-Z][a-z]{2} \d{1,2}), ([a-z]+)(?:: (.*))?$/.exec(line);
      return m ? { day: m[1]!, platform: m[2]!, text: m[3] ?? "" } : { day: "", platform: "", text: line };
    });
    const topPost = report?.topPostId ? posts?.find((p) => p.postId === report.topPostId) : null;
    const gained = report?.followersGained ?? 0;
    return (
      <section className="screen active mb-page rp-page" data-screen="monthly" data-state={state}>
        <PhoneHead screen="monthly" sub="Preview first. The job builds every report on the 1st." />
        {state === "empty" && NO_BRAND("monthly", "Pick a brand with the switcher at the top to preview its report.")}
        {state === "error" && <ErrorState screen="monthly" message={error} onRetry={() => void load()} />}
        {state === "loading" && <Loading screen="monthly" label="Building the report" />}
        {state === "ready" && report && config && (
          <>
            <section className="rp-hero" data-testid="report.preview">
              <div className="rp-rowsb">
                <span className="mb-lab">Preview · {selectedClient!.name}</span>
                <button type="button" className="mb-btn sm ghost rp-monthbtn" aria-haspopup="dialog" onClick={() => setPicking(true)} data-testid="report.month">
                  {monthLabel(report.month)}
                  <Ic name="i-chev" />
                </button>
              </div>
              <div className="rp-stats three">
                <div className="rp-stat">
                  <div className="k">Views</div>
                  <div className="v">{compact(report.views)}</div>
                </div>
                <div className="rp-stat">
                  <div className="k">Followers</div>
                  <div className={`v${gained > 0 ? " rp-ok" : ""}`}>
                    {gained >= 0 ? "+" : ""}
                    {gained.toLocaleString("en-US")}
                  </div>
                </div>
                <div className="rp-stat">
                  <div className="k">Posts</div>
                  <div className="v">{report.posts}</div>
                </div>
              </div>
              {report.views === 0 && report.posts === 0 ? (
                <p className="rp-note">
                  Nothing to report for {monthLabel(report.month)}.{" "}
                  <a className="rp-a" {...linkProps("analytics")}>
                    Open Analytics
                  </a>
                </p>
              ) : (
                <div className="rp-top1">
                  <span className="rp-thumb">{topPost?.thumbUrl && <img src={fileUrl(topPost.thumbUrl)!} alt="" />}</span>
                  <span className="rp-grow">
                    <small>Top post</small>
                    <b>{report.topPostId ? (topPost?.assetName ?? "a post from this month") : "none this month"}</b>
                  </span>
                </div>
              )}
              {report.sentAt && <p className="rp-note rp-ok">Sent {fmtEt(report.sentAt)}.</p>}
            </section>

            <section className="mb-card" data-testid="report.next">
              <div className="rp-cardh row">
                <h3>Next month in the report</h3>
                <small>
                  {plan.length} {plan.length === 1 ? "post" : "posts"} scheduled
                </small>
              </div>
              {plan.length ? (
                <div className="rp-list">
                  {(allPlan ? plan : plan.slice(0, 4)).map((p, i) => (
                    <div className="rp-nx" key={i}>
                      <span className="rp-d">{p.day}</span>
                      {p.platform in PF_ID && <Pf p={PF_ID[p.platform as Platform]} size="xs" />}
                      <span className="rp-ell">{p.text || PLATFORM_LABELS[p.platform as Platform] || p.platform}</span>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="rp-empty">Nothing scheduled yet.</p>
              )}
              {plan.length > 4 && (
                <button type="button" className="mb-btn text sm rp-more" aria-expanded={allPlan} onClick={() => setAllPlan((v) => !v)}>
                  {allPlan ? "Show fewer" : `See all ${plan.length}`}
                </button>
              )}
            </section>

            <section className="mb-card" data-testid="report.schedule">
              <div className="rp-cardh">
                <h3>Schedule</h3>
              </div>
              <dl className="rp-kv">
                <dt>Runs</dt>
                <dd>The 1st of every month, ET. Next: {nextRunLabel()}</dd>
                <dt>From</dt>
                <dd>{REPORT_SENDER}</dd>
                <dt>To</dt>
                <dd>
                  Every email on the client profile.{" "}
                  {selectedClient!.contactEmail
                    ? `For ${selectedClient!.name}: ${selectedClient!.contactEmail}`
                    : `${selectedClient!.name} has no email on the profile yet.`}
                </dd>
                <dt>Covers</dt>
                <dd>The month that just ended</dd>
              </dl>
              <div className="rp-send" data-testid="report.killswitch">
                <span className="rp-grow">
                  <b>Send emails</b>
                  <small>
                    {config.killSwitch
                      ? "On. Reports go out on the 1st."
                      : "Off: reports are built as previews and never emailed. Turning this on needs Tyrone's yes."}
                  </small>
                </span>
                <span
                  className={`mb-tog${config.killSwitch ? " on" : ""}`}
                  role="switch"
                  aria-checked={config.killSwitch}
                  aria-disabled="true"
                  aria-label="Send monthly report emails"
                />
              </div>
              <div className={`mb-banner ${config.killSwitch ? "info" : "warn"} rp-okb`}>
                <Ic name={config.killSwitch ? "i-check-circle" : "i-lock"} />
                <span className="mb-bt">
                  {config.killSwitch
                    ? "Sending is on. Each brand gets one email per month."
                    : "Sending is off. Nothing leaves this app until the kill switch is turned on at the server."}
                </span>
              </div>
            </section>
          </>
        )}
        {picking && (
          <PickSheet
            label="Report month"
            value={month}
            options={months.map((m) => ({ value: m, label: monthLabel(m) }))}
            onPick={setMonth}
            onClose={() => setPicking(false)}
            testId="report.month-sheet"
          />
        )}
      </section>
    );
  }

  return (
    <Screen id="monthly" state={state} title="Monthly client report" sub="Preview first. The job builds every report on the 1st.">
      {state === "empty" && NO_BRAND("monthly", "Pick a brand in the dock to preview its report.")}
      {state === "error" && <ErrorState screen="monthly" message={error} onRetry={() => void load()} />}
      {state === "loading" && <Loading screen="monthly" label="Building the report" />}
      {state === "ready" && report && config && (
        <div className="id-two">
          <div className="card glass id-card" data-testid="report.preview">
            <div className="id-cardhead">
              <Lbl>
                Preview, {selectedClient!.name}, {monthLabel(report.month)}
              </Lbl>
              <Select
                aria-label="Report month"
                className="id-month"
                value={month}
                options={months.map((m) => ({ value: m, label: monthLabel(m) }))}
                onChange={setMonth}
              />
            </div>
            <div className="id-stats">
              <div className="id-stat">
                <b>{compact(report.views)}</b>
                <span>Views</span>
              </div>
              <div className="id-stat">
                <b>{report.followersGained >= 0 ? "+" : ""}{report.followersGained.toLocaleString("en-US")}</b>
                <span>Followers</span>
              </div>
              <div className="id-stat">
                <b>{report.posts}</b>
                <span>Posts</span>
              </div>
            </div>
            <p className="id-line">
              <b>Top post:</b> {report.topPostId ? (top ?? "a post from this month") : "none this month"}.
            </p>
            <p className="id-line">
              <b>Next month:</b> {report.nextMonthPlan.length ? report.nextMonthPlan.join(", ") : "nothing scheduled yet"}.
            </p>
            {report.sentAt && <Note tone="ok">Sent {fmtEt(report.sentAt)}.</Note>}
          </div>
          <div className="card glass id-card" data-testid="report.schedule">
            <Lbl>Schedule</Lbl>
            <dl className="id-dl">
              <dt>Runs</dt>
              <dd>The 1st of every month, ET. Next: {nextRunLabel()}</dd>
              <dt>From</dt>
              <dd>{REPORT_SENDER}</dd>
              <dt>To</dt>
              <dd>
                Every email on the client profile.{" "}
                {selectedClient!.contactEmail ? `For ${selectedClient!.name}: ${selectedClient!.contactEmail}` : `${selectedClient!.name} has no email on the profile yet.`}
              </dd>
              <dt>Covers</dt>
              <dd>The month that just ended</dd>
            </dl>
            <KillSwitch on={config.killSwitch} />
            <Note tone={config.killSwitch ? "ok" : "warn"}>
              {config.killSwitch
                ? "Sending is on. Each brand gets one email per month."
                : "Sending is off. Nothing leaves this app until the kill switch is turned on at the server."}
            </Note>
          </div>
        </div>
      )}
    </Screen>
  );
}

// ------------------------------------------- 3 + 6. insights and best time

export function InsightsScreen() {
  const { selectedClient } = useAppState();
  const targets = useBrandPosts(selectedClient?.id);
  const [history, setHistory] = useState<ClientPost[] | null>(null);
  const [postId, setPostId] = useState("");
  const [insights, setInsights] = useState<Insights | null>(null);
  const [error, setError] = useState<string | null>(null);
  const isPhone = useIsPhone();
  const [picking, setPicking] = useState(false);
  const [cell, setCell] = useState<{ d: number; b: number } | null>(null);
  const [source, setSource] = useState<{ metric: string; platform: string; row: Insights["insights"][number] } | null>(null);

  useEffect(() => {
    setHistory(null);
    if (!selectedClient) return;
    api
      .get<{ posts: ClientPost[] }>(`/clients/${selectedClient.id}/analytics/posts`)
      .then((r) => setHistory(r.posts))
      .catch(() => setHistory([]));
  }, [selectedClient]);

  const posted = useMemo(() => {
    const seen = new Map<string, PostTargetInfo>();
    for (const t of targets ?? []) if (t.status === "posted" && !seen.has(t.postId)) seen.set(t.postId, t);
    return [...seen.values()].sort((a, b) => (b.publishedAt ?? "").localeCompare(a.publishedAt ?? ""));
  }, [targets]);
  const current = postId || posted[0]?.postId || "";

  useEffect(() => {
    setInsights(null);
    setError(null);
    if (!current) return;
    api
      .get<Insights>(`/insights/${current}`)
      .then(setInsights)
      .catch((err) => setError(errText(err, "could not load insights")));
  }, [current]);

  const bt = useMemo(() => (history ? bestTime(history.map((p) => ({ publishedAt: p.publishedAt, views: p.views }))) : null), [history]);
  const table = insights ? insightTable(insights.insights) : [];
  const platforms = [...new Set(insights?.insights.map((i) => i.platform ?? "total"))].sort((a, b) => (a === "total" ? 1 : b === "total" ? -1 : a.localeCompare(b)));
  const state = !selectedClient ? "empty" : targets === null || history === null ? "loading" : "ready";

  // Phone (mobile pass, mockup "insights"): the best time first, views by hour
  // as a heat map that fits the screen, the post as a thumbnail row with a
  // searchable sheet, and one compact table whose numbers open their source.
  if (isPhone) {
    const best = bt?.slots[0] ?? null;
    const level = (v: number | null) => (v == null || !bt?.max ? 0 : Math.max(1, Math.ceil((v / bt.max) * 4)));
    const band = (b: number) => hourLabel(b).replace(" AM", "a").replace(" PM", "p");
    const post = posted.find((t) => t.postId === current);
    const cols = platforms.filter((p) => p !== "total");
    // Totals, and every number once four platform columns share 390px, as short numbers.
    const num = (v: number, p: string) =>
      (p !== "total" && cols.length <= 3) || v < 10_000 ? v.toLocaleString("en-US") : v < 100_000 ? `${+(v / 1000).toFixed(1)}K` : compact(v);
    const ORDER = ["views", "reach", "impressions", "likes", "comments", "saves", "shares"];
    const rank = (m: string) => (ORDER.includes(m) ? ORDER.indexOf(m) : ORDER.length);
    const rows = [...table].sort((a, b) => rank(a.metric) - rank(b.metric));
    const label = (p: string) => (p === "total" ? "Total" : ((PLATFORM_LABELS as Record<string, string>)[p] ?? p));
    const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
    const tapped = cell && bt ? bt.grid[cell.d]![cell.b] : null;
    const thumbOf = (t: PostTargetInfo | undefined) => (
      <span className="rp-thumb">{t?.thumbUrl && <img src={fileUrl(t.thumbUrl)!} alt="" />}</span>
    );
    return (
      <section className="screen active mb-page rp-page" data-screen="insights" data-state={state}>
        <PhoneHead screen="insights" sub="Every number from every source, merged once, with where it came from." />
        {state === "empty" && NO_BRAND("insights", "Pick a brand with the switcher at the top to see its numbers.")}
        {state === "loading" && <Loading screen="insights" label="Loading insights" />}
        {state === "ready" && bt && (
          <>
            <div className="rp-best" data-testid="besttime.slots">
              <Ic name="i-clock" />
              <span className="rp-grow">
                <span className="mb-lab">Best time to post</span>
                <b>{best ? slotLabel(best) : "No slot beats the average yet"}</b>
                <small>
                  {best ? `+${best.uplift}% views vs average, ${best.posts} posts. ` : ""}
                  {bt.enough
                    ? `From ${bt.count} posts in the last 90 days.`
                    : `Not enough data: ${bt.count} of ${ENOUGH_POSTS} posts in the last 90 days. Treat this as a hint.`}
                </small>
                {bt.slots.length > 1 && (
                  <small>
                    Also good: {bt.slots.slice(1).map((s) => `${slotLabel(s).replace(" ET", "")} (+${s.uplift}%)`).join(", ")}
                  </small>
                )}
              </span>
            </div>

            <section className="mb-card" data-testid="besttime.heatmap">
              <div className="rp-cardh row">
                <h3>Views per post by hour</h3>
                <small>ET</small>
              </div>
              <div className={`rp-heat${bt.enough ? "" : " thin"}`} role="group" aria-label={`Average views per post for ${selectedClient!.name}, by day and three-hour band, last 90 days`}>
                <span />
                {BANDS.map((b) => (
                  <span className="hh" key={b}>
                    {band(b)}
                  </span>
                ))}
                {DAYS.flatMap((d, di) => [
                  <span className="dd" key={d}>
                    {d}
                  </span>,
                  ...BANDS.map((b, bi) => {
                    const v = bt.grid[di]![bi] ?? null;
                    return (
                      <button
                        type="button"
                        key={`${d}${b}`}
                        className={`l${level(v)}${cell?.d === di && cell?.b === bi ? " on" : ""}`}
                        aria-label={`${d} ${hourLabel(b)}: ${v == null ? "no posts" : `${compact(v)} views per post`}`}
                        aria-pressed={cell?.d === di && cell?.b === bi}
                        onClick={() => setCell({ d: di, b: bi })}
                      />
                    );
                  }),
                ])}
              </div>
              <p className="rp-note" aria-live="polite">
                {cell
                  ? `${slotLabel({ day: cell.d, band: BANDS[cell.b]! })}: ${tapped == null ? "no posts" : `${compact(tapped)} views per post`}.`
                  : bt.enough
                    ? "Tap a cell to read it. Last 90 days, every platform."
                    : `Needs about ${ENOUGH_POSTS} posts to be sure. Tap a cell to read it.`}
              </p>
              <div className="rp-legend">
                <span>
                  <i className="l0" />
                  No posts
                </span>
                <span>
                  <i className="l2" />
                  Some views
                </span>
                <span>
                  <i className="l4" />
                  Most views
                </span>
              </div>
            </section>
          </>
        )}
        {state === "ready" && (
          <div className="rp-grp" data-testid="insights.merged">
            <div className="mb-lab">Merged insights, one post</div>
            {posted.length === 0 ? (
              <p className="rp-empty">Nothing has posted for {selectedClient!.name} yet.</p>
            ) : (
              <>
                <button type="button" className="rp-vpick" aria-haspopup="dialog" onClick={() => setPicking(true)} data-testid="insights.post">
                  {thumbOf(post)}
                  <span className="rp-grow">
                    <b>{post?.assetName ?? "Pick a post"}</b>
                    <small>{post?.publishedAt ? fmtEt(post.publishedAt) : ""}</small>
                  </span>
                  <Ic name="i-chev" />
                </button>
                {error ? (
                  <div className="mb-banner bad rp-okb">
                    <Ic name="i-alert" />
                    <span className="mb-bt">{error}</span>
                  </div>
                ) : !insights ? (
                  <Loading screen="insights-post" />
                ) : table.length === 0 ? (
                  <p className="rp-empty">No source has reported numbers for this post yet.</p>
                ) : (
                  <section className="mb-card">
                    <table className="rp-mx mb-keep">
                      <caption className="sr-only">Numbers by metric and platform; tap a number for its source</caption>
                      <thead>
                        <tr>
                          <th scope="col">
                            <span className="sr-only">Metric</span>
                          </th>
                          {platforms.map((p) => (
                            <th scope="col" key={p}>
                              {p in PF_ID ? <Pf p={PF_ID[p as Platform]} size="sm" /> : label(p)}
                              {p in PF_ID && <span className="sr-only">{label(p)}</span>}
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {rows.map((r) => (
                          <tr key={r.metric}>
                            <th scope="row">{cap(r.metric)}</th>
                            {platforms.map((p) => {
                              const c = r.cells[p];
                              return (
                                <td key={p} className={!c ? "na" : p === "total" ? "tot" : undefined}>
                                  {c ? (
                                    <button
                                      type="button"
                                      className="rp-cell"
                                      aria-label={`${cap(r.metric)}, ${label(p)}: ${c.value.toLocaleString("en-US")}, from ${SOURCE_LABEL[c.chosenSource]}`}
                                      onClick={() => setSource({ metric: r.metric, platform: p, row: c })}
                                    >
                                      {num(c.value, p)}
                                    </button>
                                  ) : (
                                    "n/a"
                                  )}
                                </td>
                              );
                            })}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                    <p className="rp-help">Tap a number to see its source (Instagram API, YouTube API, Zernio or Toreroflow).</p>
                  </section>
                )}
                {insights?.unavailable.map((u) => (
                  <div className="mb-banner warn rp-okb" key={u.source}>
                    <Ic name="i-alert" />
                    <span className="mb-bt">
                      {SOURCE_LABEL[u.source]} could not answer: {u.reason}
                    </span>
                  </div>
                ))}
              </>
            )}
          </div>
        )}
        {picking && (
          <PickSheet
            label="Post"
            value={current}
            search="Find a post"
            onPick={setPostId}
            onClose={() => setPicking(false)}
            testId="insights.post-sheet"
            options={posted.map((t) => ({ value: t.postId, label: t.assetName, hint: t.publishedAt ? fmtEt(t.publishedAt) : undefined, lead: thumbOf(t) }))}
          />
        )}
        {source && (
          <Sheet
            label="Where this number came from"
            title={`${cap(source.metric)}, ${label(source.platform)}`}
            sub={source.row.day ? `Measured ${source.row.day}` : undefined}
            onClose={() => setSource(null)}
            testId="insights.source-sheet"
          >
            <div className="rp-stat">
              <div className="k">Value</div>
              <div className="v">{source.row.value.toLocaleString("en-US")}</div>
            </div>
            <div className="mb-card list">
              {source.row.sources.map((s) => (
                <div className="mb-lrow" key={s}>
                  <span className="mb-lt">
                    <b>{SOURCE_LABEL[s] ?? s}</b>
                    <small>{s === source.row.chosenSource ? "Used for this number" : "Also reported it"}</small>
                  </span>
                  {s === source.row.chosenSource && (
                    <span className="rp-ck">
                      <Ic name="i-check" />
                    </span>
                  )}
                </div>
              ))}
            </div>
          </Sheet>
        )}
      </section>
    );
  }

  return (
    <Screen id="insights" state={state} title="Insights" sub="Every number from every source, merged once, with where it came from.">
      {state === "empty" && NO_BRAND("insights", "Pick a brand in the dock to see its numbers.")}
      {state === "loading" && <Loading screen="insights" label="Loading insights" />}
      {state === "ready" && (
        <>
          <div className="card glass id-card" data-testid="insights.merged">
            <div className="id-cardhead">
              <Lbl>Merged insights, one post</Lbl>
              {posted.length > 0 && (
                <Select
                  aria-label="Post"
                  className="id-month"
                  value={current}
                  options={posted.map((t) => ({ value: t.postId, label: t.assetName, hint: t.publishedAt ? fmtEt(t.publishedAt) : undefined }))}
                  onChange={setPostId}
                />
              )}
            </div>
            {posted.length === 0 ? (
              <p className="id-note">Nothing has posted for {selectedClient!.name} yet.</p>
            ) : error ? (
              <Note tone="bad">{error}</Note>
            ) : !insights ? (
              <Loading screen="insights-post" />
            ) : table.length === 0 ? (
              <p className="id-note">No source has reported numbers for this post yet.</p>
            ) : (
              <div className="id-scroll">
                <table className="id-table">
                  <caption className="sr-only">Numbers by metric and platform, with their source</caption>
                  <thead>
                    <tr>
                      <th scope="col">Metric</th>
                      {platforms.map((p) => (
                        <th scope="col" key={p}>
                          {p === "total" ? "Total" : (PLATFORM_LABELS as Record<string, string>)[p] ?? p}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {table.map((r) => (
                      <tr key={r.metric}>
                        <th scope="row">{r.metric}</th>
                        {platforms.map((p) => {
                          const c = r.cells[p];
                          return (
                            <td key={p}>
                              {c ? (
                                <>
                                  {c.value.toLocaleString("en-US")}
                                  <small>
                                    {SOURCE_LABEL[c.chosenSource]}
                                    {c.sources.length > 1 ? `, also ${c.sources.filter((s) => s !== c.chosenSource).map((s) => SOURCE_LABEL[s]).join(", ")}` : ""}
                                  </small>
                                </>
                              ) : (
                                <span aria-label="not reported">-</span>
                              )}
                            </td>
                          );
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {insights?.unavailable.map((u) => (
              <Note tone="warn" key={u.source}>
                {SOURCE_LABEL[u.source]} could not answer: {u.reason}
              </Note>
            ))}
          </div>
          {bt && <BestTimeCard bt={bt} brand={selectedClient!.name} />}
        </>
      )}
    </Screen>
  );
}

function BestTimeCard({ bt, brand }: { bt: ReturnType<typeof bestTime>; brand: string }) {
  return (
    <div className="id-two">
      <div className="card glass id-card" data-testid="besttime.heatmap">
        <Lbl>Views per post by hour, ET</Lbl>
        <div className="id-scroll">
          <table className="id-heat">
            <caption className="sr-only">Average views per post for {brand}, by day and three-hour band, last 90 days, Eastern time</caption>
            <thead>
              <tr>
                <td />
                {DAYS.map((d) => (
                  <th scope="col" key={d}>
                    {d}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {BANDS.map((b, bi) => (
                <tr key={b}>
                  <th scope="row">{hourLabel(b).replace(" AM", "a").replace(" PM", "p")}</th>
                  {DAYS.map((d, di) => {
                    const v = bt.grid[di]![bi];
                    const k = v == null || !bt.max ? 0 : Math.max(0.12, v / bt.max);
                    return (
                      <td key={d}>
                        <span className="id-cell" style={{ ["--k" as string]: k }} title={v == null ? "No posts" : `${compact(v)} views per post`}>
                          <span className="sr-only">{v == null ? "no posts" : `${compact(v)} views per post`}</span>
                        </span>
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="id-note">Darker coral means more views per post. Last 90 days, every platform.</p>
      </div>
      <div className="card glass id-card" data-testid="besttime.slots">
        <Lbl>Suggested slots</Lbl>
        {bt.slots.length === 0 ? (
          <p className="id-note">No slot beats the average yet.</p>
        ) : (
          <ul className="id-list">
            {bt.slots.map((s) => (
              <li className="id-row" key={`${s.day}-${s.band}`}>
                <div className="id-rowtext">
                  <b>{slotLabel(s)}</b>
                  <small>
                    +{s.uplift}% views vs average, {s.posts} posts
                  </small>
                </div>
              </li>
            ))}
          </ul>
        )}
        <Note tone={bt.enough ? undefined : "warn"}>
          {bt.enough
            ? `Based on ${bt.count} posts.`
            : `Not enough data: ${bt.count} of ${ENOUGH_POSTS} posts in the last 90 days. Treat these as hints.`}
        </Note>
      </div>
    </div>
  );
}

// ------------------------------------------------------- 7. failed posts


export function FailedPostsScreen() {
  const { clients, selectClient } = useAppState();
  const toast = useToast();
  const isPhone = useIsPhone();
  const [list, setList] = useState<FailedList | null>(null);
  const [names, setNames] = useState<Record<string, string>>({});
  const [thumbs, setThumbs] = useState<Record<string, string | null>>({});
  const [brandFilter, setBrandFilter] = useState<string>("all");
  const [selecting, setSelecting] = useState(false);
  const [askRemoveAll, setAskRemoveAll] = useState(false);
  const [done, setDone] = useState<Record<string, RetryOutcome>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());

  const load = useCallback(async () => {
    try {
      const l = await api.get<FailedList>("/failed-posts");
      setList(l);
      setError(null);
      // Names come from each brand's posts; the failed list only carries ids.
      const brands = [...new Set(l.items.map((i) => i.brandId))];
      const all = await Promise.all(brands.map((b) => api.get<PostTargetInfo[]>(`/clients/${b}/posts`).catch(() => [])));
      setNames(Object.fromEntries(all.flat().map((t) => [t.id, t.assetName])));
      setThumbs(Object.fromEntries(all.flat().map((t) => [t.id, t.thumbUrl])));
    } catch (err) {
      setError(errText(err, "could not load failed posts"));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const retry = async (id: string) => {
    setBusy(id);
    try {
      const r = await api.post<{ outcome: RetryOutcome }>(`/failed-posts/${id}/retry`);
      setDone((d) => ({ ...d, [id]: r.outcome }));
      setPicked((s) => new Set([...s].filter((p) => p !== id)));
      toast.success(RETRY_OUTCOME[r.outcome]);
      window.dispatchEvent(new Event(FAILED_CHANGED));
    } catch (err) {
      toast.fail("Retry did not go through", err);
    } finally {
      setBusy(null);
    }
  };

  const brandName = (id: string) => clients.find((c) => c.id === id)?.name ?? "Unknown brand";
  // Still failed: not retried, or retried into "reconnect first".
  const openIds = list ? list.items.filter((i) => !done[i.postTargetId] || done[i.postTargetId] === "needs_reconnect").map((i) => i.postTargetId) : [];
  const open = openIds.length;
  const allPicked = open > 0 && openIds.every((id) => picked.has(id));
  const toggle = (id: string) =>
    setPicked((s) => {
      const next = new Set(s);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  const state = error ? "error" : list === null ? "loading" : list.items.length === 0 ? "empty" : "ready";

  // Removing hides the failure notice only; the post and its media stay put.
  const remove = async (ids: string[] | "all", confirmed = false) => {
    if (ids === "all" && !confirmed && !window.confirm(`Remove all ${open} failure notices? The posts themselves are not deleted.`)) return;
    setBusy("remove");
    try {
      const r = await (ids === "all"
        ? api.post<{ dismissed: number }>("/failed-posts/dismiss", { all: true })
        : ids.length === 1
          ? api.post<{ dismissed: number }>(`/failed-posts/${ids[0]}/dismiss`)
          : api.post<{ dismissed: number }>("/failed-posts/dismiss", { postTargetIds: ids }));
      const gone = new Set(ids === "all" ? openIds : ids);
      setList((l) => l && { count: Math.max(0, l.count - gone.size), items: l.items.filter((i) => !gone.has(i.postTargetId)) });
      setPicked(new Set());
      toast.success(`Removed ${gone.size} ${gone.size === 1 ? "notice" : "notices"}. The posts are untouched.`);
      window.dispatchEvent(new Event(FAILED_CHANGED));
    } catch (err) {
      toast.fail("Remove did not go through", err);
    } finally {
      setBusy(null);
    }
  };

  if (isPhone) {
    // Phone (mobile pass): brand chips with counts, one card per failure that
    // leads with the post and says the reason first, a full-width red Retry
    // (Reconnect when the login expired), Select as a mode with a bottom bar,
    // and swipe left to remove a notice (the post itself stays).
    const shown = list ? list.items.filter((i) => brandFilter === "all" || i.brandId === brandFilter) : [];
    const countFor = (id: string) => list?.items.filter((i) => i.brandId === id).length ?? 0;
    const retryPicked = async () => {
      for (const id of [...picked]) await retry(id);
    };
    return (
      <section className="screen active id mb-page mb-failed" data-screen="failed" data-state={state}>
        <p className="mb-sub mb-subonly">Every failure with the reason. Nothing retries on its own.</p>
        {state === "error" && <ErrorState screen="failed" message={error} onRetry={() => void load()} />}
        {state === "loading" && <Loading screen="failed" label="Loading failed posts" />}
        {state === "empty" && (
          <div className="mb-empty">
            <span className="mb-ei ok">
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <use href="#i-check-circle" />
              </svg>
            </span>
            <h3>No failed posts</h3>
            <p>Everything went out.</p>
          </div>
        )}
        {state === "ready" && (
          <>
            <div className="mb-chiphead">
              <div className="mb-chips" role="tablist" aria-label="Brands">
                <button type="button" role="tab" aria-selected={brandFilter === "all"} className={`mb-chip${brandFilter === "all" ? " on" : ""}`} onClick={() => setBrandFilter("all")}>
                  All brands <small>{list!.items.length}</small>
                </button>
                {clients.map((c) => (
                  <button key={c.id} type="button" role="tab" aria-selected={brandFilter === c.id} className={`mb-chip${brandFilter === c.id ? " on" : ""}`} onClick={() => setBrandFilter(c.id)}>
                    {c.name} {countFor(c.id) > 0 && <small>{countFor(c.id)}</small>}
                  </button>
                ))}
              </div>
            </div>
            {open > 0 && (
              <div className="mb-selhead">
                <span className="mb-lab">
                  {open} {open === 1 ? "post" : "posts"} failed{selecting && picked.size ? `, ${picked.size} selected` : ""}
                </span>
                <button
                  type="button"
                  className="mb-btn text sm"
                  onClick={() => {
                    setSelecting((v) => !v);
                    setPicked(new Set());
                  }}
                >
                  {selecting ? "Done" : "Select"}
                </button>
              </div>
            )}
            {shown.map((i) => {
              const outcome = done[i.postTargetId];
              const reconnect = i.action === "reconnect" || outcome === "needs_reconnect";
              const stillFailed = !outcome || outcome === "needs_reconnect";
              const name = names[i.postTargetId] ?? "A post";
              const thumb = thumbs[i.postTargetId];
              return (
                <SwipeRow
                  key={i.postTargetId}
                  className={`mb-fp${stillFailed ? "" : " ok"}${picked.has(i.postTargetId) ? " picked" : ""}`}
                  onLeft={stillFailed ? () => void remove([i.postTargetId]) : undefined}
                  onLong={stillFailed ? () => {
                    setSelecting(true);
                    toggle(i.postTargetId);
                  } : undefined}
                  testId={`failed.card.${i.postTargetId}`}
                >
                  <div className="mb-fptop">
                    {selecting && stillFailed && (
                      <input
                        type="checkbox"
                        className="mb-check"
                        checked={picked.has(i.postTargetId)}
                        onChange={() => toggle(i.postTargetId)}
                        aria-label={`Select ${name}, ${PLATFORM_LABELS[i.platform]}`}
                      />
                    )}
                    <span className="mb-thumb">{thumb && <img src={fileUrl(thumb) ?? undefined} alt="" />}</span>
                    <span className="mb-lt">
                      <b>{name}</b>
                      <small>
                        {brandName(i.brandId)}
                        {i.scheduledAt ? ` · ${fmtEt(i.scheduledAt)}` : ""}
                      </small>
                      <span className="mb-fpf">
                        <span className="mb-pfm failed">
                          <Pf p={PF_ID[i.platform as Platform]} size="sm" />
                        </span>
                        <span className={stillFailed ? "mb-bad" : "mb-okc"}>
                          {stillFailed ? `${PLATFORM_LABELS[i.platform]} failed` : outcome === "already_live" ? "Already live" : "Queued again"}
                        </span>
                      </span>
                    </span>
                  </div>
                  {outcome && outcome !== "needs_reconnect" ? (
                    <div className="mb-fpdone">{RETRY_OUTCOME[outcome]}</div>
                  ) : (
                    <>
                      <div className="mb-why">
                        <b>{i.reason}.</b> {i.advice}
                      </div>
                      {i.error && <div className="mb-raw">{i.error}</div>}
                      <div className="mb-btnrow">
                        {reconnect ? (
                          <a className="mb-btn sm ghost" {...linkProps("settings", "accounts")}>
                            Reconnect
                          </a>
                        ) : (
                          <button
                            type="button"
                            className="mb-btn sm ghost"
                            onClick={() => {
                              selectClient(i.brandId);
                              navigate("calendar");
                            }}
                          >
                            Details
                          </button>
                        )}
                        <button type="button" className="mb-btn sm mb-retry" disabled={busy === i.postTargetId} onClick={() => void retry(i.postTargetId)}>
                          <svg viewBox="0 0 24 24" aria-hidden="true">
                            <use href="#i-refresh" />
                          </svg>
                          {busy === i.postTargetId ? "Checking" : "Retry"}
                        </button>
                      </div>
                    </>
                  )}
                </SwipeRow>
              );
            })}
            {shown.length === 0 && <p className="mb-p muted mb-center">Nothing failed for this brand.</p>}
            {open > 0 && <p className="mb-p muted small mb-center">Swipe a card left to remove it from this list. The post is not deleted.</p>}
            {selecting && (
              <div className="mb-actionbar">
                <button type="button" className="mb-btn sm" disabled={!picked.size} onClick={() => void retryPicked()}>
                  Retry selected
                </button>
                <button type="button" className="mb-btn sm" disabled={!picked.size || busy === "remove"} onClick={() => void remove([...picked])}>
                  Remove selected
                </button>
                <button type="button" className="mb-btn sm danger" disabled={busy === "remove"} onClick={() => setAskRemoveAll(true)}>
                  Remove all
                </button>
              </div>
            )}
          </>
        )}
        {askRemoveAll && (
          <ConfirmSheet
            title={`Remove all ${open} notices?`}
            body="This clears them from the list. The posts themselves are not deleted."
            confirm="Remove all"
            danger
            busy={busy === "remove"}
            onConfirm={() => {
              setAskRemoveAll(false);
              void remove("all", true);
            }}
            onClose={() => setAskRemoveAll(false)}
          />
        )}
      </section>
    );
  }

  return (
    <Screen id="failed" state={state} title="Failed posts" sub="Every failure with the reason, and one tap to retry. Nothing retries on its own.">
      {state === "error" && <ErrorState screen="failed" message={error} onRetry={() => void load()} />}
      {state === "loading" && <Loading screen="failed" label="Loading failed posts" />}
      {state === "empty" && <Empty screen="failed" title="Nothing failed" hint="Every scheduled post went out." />}
      {state === "ready" && (
        <>
          {open > 0 && (
            <div className="id-alert id-fail-bar" role="region" aria-label="Failed posts actions">
              <label className="id-check">
                <input
                  type="checkbox"
                  checked={allPicked}
                  ref={(el) => {
                    if (el) el.indeterminate = picked.size > 0 && !allPicked;
                  }}
                  onChange={() => setPicked(allPicked ? new Set() : new Set(openIds))}
                  aria-label={allPicked ? "Clear selection" : "Select all failed posts"}
                />
                <span>Select all</span>
              </label>
              <span className="id-fail-count" role="status">
                <b>
                  {open} {open === 1 ? "post" : "posts"} failed.
                </b>{" "}
                {picked.size ? `${picked.size} selected.` : "Fix and retry below."}
              </span>
              <span className="id-fail-acts">
                <button
                  type="button"
                  className="btn ghost"
                  disabled={!picked.size || busy === "remove"}
                  onClick={() => void remove([...picked])}
                  aria-label={`Remove ${picked.size} selected failure ${picked.size === 1 ? "notice" : "notices"}`}
                >
                  Remove selected{picked.size ? ` (${picked.size})` : ""}
                </button>
                <button type="button" className="btn ghost" disabled={busy === "remove"} onClick={() => void remove("all")} aria-label="Remove all failure notices">
                  Remove all
                </button>
              </span>
            </div>
          )}
          <div className="card glass id-card">
            <ul className="id-list">
              {list!.items.map((i) => {
                const outcome = done[i.postTargetId];
                const reconnect = i.action === "reconnect" || outcome === "needs_reconnect";
                const stillFailed = !outcome || outcome === "needs_reconnect";
                const name = names[i.postTargetId] ?? "A post";
                return (
                  <li className={`id-row${picked.has(i.postTargetId) ? " picked" : ""}`} key={i.postTargetId}>
                    {stillFailed && (
                      <input
                        type="checkbox"
                        className="id-rowcheck"
                        checked={picked.has(i.postTargetId)}
                        onChange={() => toggle(i.postTargetId)}
                        aria-label={`Select ${name}, ${PLATFORM_LABELS[i.platform]}`}
                      />
                    )}
                    <div className="id-rowtext">
                      <b>{name}</b> {brandName(i.brandId)}, {PLATFORM_LABELS[i.platform]}
                      {i.scheduledAt ? `, ${fmtEt(i.scheduledAt)}` : ""}
                      {outcome && outcome !== "needs_reconnect" && (
                        <>
                          {" "}
                          <Badge tone="ok">{outcome === "already_live" ? "Already live" : "Queued"}</Badge>
                        </>
                      )}
                      <small>
                        {outcome ? RETRY_OUTCOME[outcome] : `${i.reason}. ${i.advice}`}
                      </small>
                      {!outcome && i.error && <small className="id-err">Platform said: {i.error}</small>}
                    </div>
                    {reconnect ? (
                      <a className="btn ghost" {...linkProps("settings", "accounts")}>
                        Reconnect
                      </a>
                    ) : (
                      !outcome && (
                        <button type="button" className="btn ghost" disabled={busy === i.postTargetId} onClick={() => void retry(i.postTargetId)}>
                          {busy === i.postTargetId ? "Checking..." : "Retry"}
                        </button>
                      )
                    )}
                    {stillFailed && (
                      <button
                        type="button"
                        className="iconbtn id-dismiss"
                        disabled={busy === "remove"}
                        onClick={() => void remove([i.postTargetId])}
                        aria-label={`Remove the failure notice for ${name}, ${PLATFORM_LABELS[i.platform]}`}
                        title="Remove from this list. The post is not deleted."
                      >
                        <svg viewBox="0 0 24 24" aria-hidden="true">
                          <path d="M6 6l12 12M18 6L6 18" />
                        </svg>
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
          </div>
        </>
      )}
    </Screen>
  );
}

/** The app-wide alert: a failed post shows on every screen until it is dealt with. */
export function FailedPostBanner() {
  // Shared with the phone's Calendar badge (lib/failedPosts.ts), so one poll.
  const count = useFailedPosts()?.count ?? 0;
  if (!count) return null;
  return (
    <div className="id-alert id-alert-global" role="status" data-testid="failed.banner">
      <svg className="id-alert-ic" viewBox="0 0 24 24" aria-hidden="true">
        <use href="#i-alert" />
      </svg>
      <span>
        <b>
          {count} {count === 1 ? "post" : "posts"} failed.
        </b>{" "}
        <span className="id-alert-more">Nothing retries on its own.</span>
      </span>
      <button type="button" className="btn ghost" onClick={() => navigate("failed")}>
        <span className="id-alert-long">See failed posts</span>
        <span className="id-alert-short">Review</span>
      </button>
    </div>
  );
}
