import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from "react";
import type { QueueItem } from "@toreroflow/contracts";
import { api, fileUrl, getToken, type PostTargetInfo } from "../lib/api";
import { navigate } from "../lib/routes";
import { useIsPhone } from "../lib/phone";
import { moveId, principalFrom, queueOrder } from "../lib/workflow";
import { useAppState } from "../state/AppState";
import { useToast } from "../components/Toasts";
import { ErrorState, Loading } from "../components/states";
import "./WorkflowScreens.css";

/*
 * The upload queue (mockup W3). Every shape is from @toreroflow/contracts and
 * every call is one of its ENDPOINTS; the server decides who may do what, and
 * the buttons only hide what it would refuse.
 */

function usePrincipal() {
  const { user } = useAppState();
  return useMemo(() => principalFrom(user?.role, getToken()), [user?.role]);
}

const errText = (err: unknown, fallback: string) => (err instanceof Error ? err.message : fallback);

// ----------------------------------------------------------- W3 upload queue

interface QueueLabel {
  name: string;
  client: string;
  at: string | null;
  thumb: string | null;
}

export function QueueScreen() {
  const { clients } = useAppState();
  const toast = useToast();
  const principal = usePrincipal();
  const [items, setItems] = useState<QueueItem[] | null>(null);
  const [labels, setLabels] = useState<Map<string, QueueLabel>>(new Map());
  const [error, setError] = useState<string | null>(null);
  const [dragId, setDragId] = useState<string | null>(null);
  const [live, setLive] = useState("");
  const canWrite = principal.role !== "viewer";
  const isPhone = useIsPhone();
  // The phone's hold-and-drag on a row's grip: the row follows the finger and
  // drops between the rows its middle passes.
  const [lift, setLift] = useState<{ id: string; y0: number; dy: number } | null>(null);
  const listRef = useRef<HTMLOListElement>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      const [q, posts] = await Promise.all([
        api.get<{ items: QueueItem[] }>("/queue"),
        // QueueItem carries ids only; the names and slots come from each brand's posts.
        Promise.all(clients.map((c) => api.get<PostTargetInfo[]>(`/clients/${c.id}/posts`).then((ps) => ({ c, ps }), () => ({ c, ps: [] })))),
      ]);
      const m = new Map<string, QueueLabel>();
      for (const { c, ps } of posts)
        for (const p of ps) {
          const prev = m.get(p.postId);
          if (!prev || (p.scheduledAt && (!prev.at || p.scheduledAt < prev.at)))
            m.set(p.postId, { name: p.assetName, client: c.name, at: p.scheduledAt, thumb: p.thumbUrl });
        }
      setLabels(m);
      setItems(q.items);
    } catch (err) {
      setError(errText(err, "could not load the queue"));
    }
  }, [clients]);

  useEffect(() => {
    void load();
  }, [load]);

  const label = (id: string) => labels.get(id)?.name ?? "Post";
  const ordered = items ? queueOrder(items) : [];
  const uploading = ordered.filter((i) => i.state === "uploading");
  const next = ordered.filter((i) => i.state !== "uploading");

  const send = async (call: () => Promise<{ items: QueueItem[] }>, what: string) => {
    try {
      setItems((await call()).items);
    } catch (err) {
      toast.fail(what, err);
      void load();
    }
  };

  const reorder = (id: string, to: number) => applyOrder(moveId(next.map((i) => i.id), id, to), id);
  const applyOrder = (ids: string[], id: string) => {
    if (ids.join() === next.map((i) => i.id).join()) return;
    setItems([...uploading, ...ids.map((x, position) => ({ ...next.find((i) => i.id === x)!, position }))]);
    setLive(`${label(id)} moved to position ${ids.indexOf(id) + 1} of ${ids.length}.`);
    void send(() => api.patch("/queue/reorder", { ids: [...uploading.map((i) => i.id), ...ids] }), "Could not reorder the queue");
  };

  const rush = (item: QueueItem) => {
    const priority = item.priority === "rush" ? "normal" : "rush";
    setLive(`${label(item.id)} ${priority === "rush" ? "marked Client rush" : "back to normal"}.`);
    void send(() => api.patch(`/queue/${item.id}/priority`, { priority }), "Could not change the priority");
  };

  const onKey = (e: KeyboardEvent, id: string, i: number) => {
    const to = e.key === "ArrowUp" ? i - 1 : e.key === "ArrowDown" ? i + 1 : e.key === "Home" ? 0 : e.key === "End" ? next.length - 1 : null;
    if (to == null) return;
    e.preventDefault();
    reorder(id, to);
    requestAnimationFrame(() => document.getElementById(`wf-drag-${id}`)?.focus());
  };

  const when = (at: string | null) =>
    at ? new Date(at).toLocaleString("en-US", { weekday: "short", hour: "numeric", minute: "2-digit", timeZone: "America/New_York" }) + " ET" : "No slot";

  const state = error && !items ? "error" : items ? "ready" : "loading";

  if (isPhone) {
    // Failures first in their own card; the rest keep their queue slots, so a
    // phone reorder moves only the waiting rows around the failed ones.
    const failedRows = next.filter((i) => i.state === "failed");
    const waiting = next.filter((i) => i.state !== "failed");
    const dropAt = (id: string, y: number) => {
      const rows = [...(listRef.current?.querySelectorAll<HTMLElement>("[data-qid]") ?? [])].filter((r) => r.dataset.qid !== id);
      const to = rows.filter((r) => {
        const b = r.getBoundingClientRect();
        return b.top + b.height / 2 < y;
      }).length;
      const order = moveId(waiting.map((i) => i.id), id, to);
      let k = 0;
      applyOrder(next.map((i) => (i.state === "failed" ? i.id : order[k++])), id);
    };
    const grip = (item: QueueItem) => ({
      onPointerDown: (e: ReactPointerEvent<HTMLButtonElement>) => {
        if (!canWrite) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        setLift({ id: item.id, y0: e.clientY, dy: 0 });
      },
      onPointerMove: (e: ReactPointerEvent<HTMLButtonElement>) => {
        if (lift?.id === item.id) setLift({ ...lift, dy: e.clientY - lift.y0 });
      },
      onPointerUp: (e: ReactPointerEvent<HTMLButtonElement>) => {
        if (lift?.id === item.id && Math.abs(lift.dy) > 8) dropAt(item.id, e.clientY);
        setLift(null);
      },
      onPointerCancel: () => setLift(null),
    });
    const thumb = (id: string) => {
      const t = labels.get(id)?.thumb;
      return t ? <img className="wfq-thumb" src={fileUrl(t) ?? undefined} alt="" /> : <span className="wfq-thumb" aria-hidden="true" />;
    };
    return (
      <section className="screen active wf wfq" data-screen="queue" data-state={state}>
        <div className="stage">
        {state === "error" && <ErrorState screen="queue" message={error} onRetry={() => void load()} />}
        {state === "loading" && <Loading screen="queue" label="Loading the queue" />}
        {state === "ready" && (
          <>
            <div className="sr-only" aria-live="polite">
              {live}
            </div>
            {uploading.length > 0 && (
              <section className="mb-card wfq-card">
                <div className="wfq-h">
                  <h3>Uploading now</h3>
                  <span>{uploading.length}</span>
                </div>
                {uploading.map((i) => (
                  <div key={i.id} className="wfq-fly">
                    {thumb(i.id)}
                    <div className="mb-lt">
                      <b>{label(i.id)}</b>
                      <small>{labels.get(i.id)?.client ?? ""}</small>
                      <div className="wf-prog" role="progressbar" aria-label={`Uploading ${label(i.id)}`}>
                        <i />
                      </div>
                    </div>
                    <span className="wfq-spin" aria-hidden="true" />
                  </div>
                ))}
              </section>
            )}
            {failedRows.length > 0 && (
              <section className="mb-card wfq-card wfq-fail">
                <div className="wfq-h">
                  <h3>Failed</h3>
                  <span className="mb-pill bad">{failedRows.length}</span>
                </div>
                {failedRows.map((i) => (
                  <div key={i.id} className="wfq-fly" data-testid={`queue-row-${i.id}`}>
                    {thumb(i.id)}
                    <div className="mb-lt">
                      <b>{label(i.id)}</b>
                      <small>
                        {labels.get(i.id)?.client}, {when(labels.get(i.id)?.at ?? null)}
                      </small>
                    </div>
                    <button type="button" className="mb-btn sm ghost" onClick={() => navigate("failed")}>
                      See why
                    </button>
                  </div>
                ))}
                <p className="mb-help">Shown first so it is not missed. The reason and Retry are in Failed posts.</p>
              </section>
            )}
            <section className="mb-card wfq-card">
              <div className="wfq-h">
                <h3 id="wf-next">Up next</h3>
                <span>{waiting.length}</span>
                {waiting.length > 0 && <span className="mb-lab">Client rush</span>}
              </div>
              {waiting.length === 0 ? (
                <p className="mb-help" data-testid="queue.empty">
                  Nothing waiting to upload.
                </p>
              ) : (
                <ol className="wfq-list" aria-labelledby="wf-next" ref={listRef}>
                  {waiting.map((item, i) => {
                    const l = labels.get(item.id);
                    const lifted = lift?.id === item.id;
                    return (
                      <li
                        key={item.id}
                        data-qid={item.id}
                        className={`wfq-row${lifted ? " lift" : ""}`}
                        style={lifted ? { transform: `translateY(${lift.dy}px)` } : undefined}
                        data-testid={`queue-row-${item.id}`}
                      >
                        <button
                          type="button"
                          id={`wf-drag-${item.id}`}
                          className="wfq-grip"
                          disabled={!canWrite}
                          aria-label={`Reorder ${label(item.id)}, position ${i + 1} of ${waiting.length}. Hold and drag, or use the arrow keys.`}
                          onKeyDown={(e) => onKey(e, item.id, next.indexOf(item))}
                          {...grip(item)}
                        >
                          <svg viewBox="0 0 24 24" aria-hidden="true">
                            <use href="#i-grip" />
                          </svg>
                        </button>
                        <span className="wfq-pos">{i + 1}</span>
                        <span className="mb-lt">
                          <b>
                            <span className="wfq-name">{label(item.id)}</span>
                            {item.priority === "rush" && <span className="mb-pill acc nodot">Client rush</span>}
                          </b>
                          <small>
                            {l?.client}, {when(l?.at ?? null)}
                          </small>
                        </span>
                        <button
                          type="button"
                          role="switch"
                          className={`mb-tog${item.priority === "rush" ? " on" : ""}`}
                          aria-checked={item.priority === "rush"}
                          aria-label={`Client rush for ${label(item.id)}`}
                          disabled={!canWrite}
                          onClick={() => rush(item)}
                          data-testid={`queue-rush-${item.id}`}
                        />
                      </li>
                    );
                  })}
                </ol>
              )}
            </section>
            <p className="mb-help wfq-foot">Calendar and the daily counter stay as they are. This only changes upload order.</p>
          </>
        )}
        </div>
      </section>
    );
  }

  return (
    <section className="screen active wf" data-screen="queue" data-state={state}>
      <div className="topbar">
        <div className="h">
          <h2>Upload queue</h2>
          <p>Client rush jumps ahead. Drag to reorder the rest.</p>
        </div>
      </div>
      <div className="stage">
        {state === "error" && <ErrorState screen="queue" message={error} onRetry={() => void load()} />}
        {state === "loading" && <Loading screen="queue" label="Loading the queue" />}
        {state === "ready" && (
          <>
            <div className="sr-only" aria-live="polite">
              {live}
            </div>
            {uploading.length > 0 && (
              <div className="card glass wf-card">
                <div className="wf-lbl">Uploading now</div>
                {uploading.map((i) => (
                  <div key={i.id} className="wf-up">
                    <p>
                      {label(i.id)}, {labels.get(i.id)?.client ?? ""}
                    </p>
                    <div className="wf-prog" role="progressbar" aria-label={`Uploading ${label(i.id)}`}>
                      <i />
                    </div>
                  </div>
                ))}
              </div>
            )}
            <div className="card glass wf-card">
              <div className="wf-lbl" id="wf-next">
                Up next
              </div>
              {next.length === 0 ? (
                <p className="wf-note" data-testid="queue.empty">
                  Nothing waiting to upload.
                </p>
              ) : (
                <ol className="wf-list" aria-labelledby="wf-next">
                  {next.map((item, i) => {
                    const l = labels.get(item.id);
                    return (
                      <li
                        key={item.id}
                        className={`wf-chk wf-qrow${dragId === item.id ? " dragging" : ""}`}
                        draggable={canWrite}
                        onDragStart={(e: DragEvent) => {
                          setDragId(item.id);
                          e.dataTransfer.effectAllowed = "move";
                        }}
                        onDragEnd={() => setDragId(null)}
                        onDragOver={(e) => dragId && e.preventDefault()}
                        onDrop={(e) => {
                          e.preventDefault();
                          if (dragId) reorder(dragId, i);
                          setDragId(null);
                        }}
                        data-testid={`queue-row-${item.id}`}
                      >
                        <button
                          type="button"
                          id={`wf-drag-${item.id}`}
                          className="wf-drag"
                          disabled={!canWrite}
                          aria-label={`Reorder ${label(item.id)}, position ${i + 1} of ${next.length}. Arrow keys move it.`}
                          onKeyDown={(e) => onKey(e, item.id, i)}
                        >
                          <span aria-hidden="true">⠿</span>
                        </button>
                        <span className="wf-chktext">
                          <b>{label(item.id)}</b> {l?.client}
                          {item.priority === "rush" && <span className="wf-rush">Client rush</span>}
                          {item.state === "failed" && <span className="wf-ov">Failed</span>}
                          <small>{when(l?.at ?? null)}</small>
                        </span>
                        <span className="wf-acts">
                          <button
                            type="button"
                            className={`btn ${item.priority === "rush" ? "pri" : "ghost"} wf-btn`}
                            aria-pressed={item.priority === "rush"}
                            disabled={!canWrite}
                            onClick={() => rush(item)}
                            data-testid={`queue-rush-${item.id}`}
                          >
                            Client rush
                          </button>
                          <button type="button" className="btn ghost wf-btn" disabled={!canWrite || i === 0} onClick={() => reorder(item.id, i - 1)}>
                            Move up
                          </button>
                        </span>
                      </li>
                    );
                  })}
                </ol>
              )}
              <p className="wf-note">Calendar and the daily counter stay as they are. This only changes upload order.</p>
            </div>
          </>
        )}
      </div>
    </section>
  );
}
