import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Loading } from "../components/states";
import SignatureBuilder from "../components/signatures/SignatureBuilder";
import { useRequestActions } from "../components/signatures/useRequestActions";
import { PhoneHead, Sheet } from "../components/analytics/phoneBits";
import { useAppState } from "../state/AppState";
import { useToast } from "../components/Toasts";
import { api, API_URL, type SignatureRequest, type SignatureSigner } from "../lib/api";
import { isTauri } from "../lib/autostart";
import { openExternal } from "../lib/external";
import { useIsPhone } from "../lib/phone";
import { usePageHead } from "../lib/pageHead";
import {
  brandMatches,
  copyable,
  daysLeft,
  isExpired,
  isStuck,
  matchesSearch,
  progress,
  requestActions,
  rowDate,
  signedCount,
  statusLine,
  waitingOn,
  whereItStands,
  type ActionId,
} from "../lib/signatures";
import "../components/signatures/signatures.css";
import "./ContractsScreen.css";

/**
 * Every contract, on its own screen (Overview > Contracts, the approved
 * redesign in toreroflow-redesign/pages/overview-contracts).
 *
 * Three layouts over one list:
 * - desktop app (Tauri, wider than a phone): KPI strip, status tabs, brand
 *   filter, a dense table with a "..." menu per row, and the detail in a drawer
 *   on the right (a column from 1280px, a slide-over below that);
 * - phone (any app at phone width): 2x2 KPI tiles, search and a filter sheet,
 *   sideways status tabs, card rows, and bottom sheets for the detail and a
 *   card's actions;
 * - web (app.torerone.com wider than a phone): the phone's card design scaled
 *   up, two columns then three, with the sheets as centred dialogs.
 *
 * The list is fetched whole and filtered here, in memory: status, brand and
 * search are a few rows at most, and a round trip per keystroke would buy
 * nothing. clientId is nullable on a contract precisely so one can go to
 * someone who is not a client yet, which is why this page needs no brand.
 */

const SUB =
  "Send a document for signature, watch who has signed, and keep the signed copy with its certificate. Signing happens in the signer's browser, and they need no account.";

const FILTERS = [
  { id: "all", label: "All" },
  { id: "sent", label: "Out for signature" },
  { id: "completed", label: "Signed" },
  { id: "draft", label: "Drafts" },
  { id: "declined", label: "Declined" },
  { id: "voided", label: "Cancelled" },
] as const;
type FilterId = (typeof FILTERS)[number]["id"];
type Status = SignatureRequest["status"];

const STATUS: Record<Status, { label: string; tone: string }> = {
  draft: { label: "Draft", tone: "warn" },
  sent: { label: "Out for signature", tone: "info" },
  completed: { label: "Signed", tone: "ok" },
  declined: { label: "Declined", tone: "bad" },
  voided: { label: "Cancelled", tone: "" },
};

const fmt = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric" }) : "");
const who = (s: { name: string; email: string }) => s.name || s.email;

/* ---------------- small pieces ---------------- */

function Ic({ n }: { n: string }) {
  return (
    <svg className="ctr-i" aria-hidden="true">
      <use href={`#${n}`} />
    </svg>
  );
}

const Pill = ({ r }: { r: SignatureRequest }) => <span className={`ctr-pill ${STATUS[r.status].tone}`}>{STATUS[r.status].label}</span>;

const StuckTag = () => (
  <span className="ctr-tag warn">
    <Ic n="i-alert" />
    needs finishing
  </span>
);

function Prog({ r }: { r: SignatureRequest }) {
  const sorted = [...r.signers].sort((a, b) => a.order - b.order);
  return (
    <div className="ctr-prog">
      <div className="segs">
        {sorted.length ? sorted.map((s) => <i key={s.id} className={s.status === "signed" ? "on" : s.status === "declined" ? "no" : undefined} />) : <i />}
      </div>
      <span className="lbl">{r.signers.length ? progress(signedCount(r.signers), r.signers.length) : "No signers yet"}</span>
    </div>
  );
}

function Where({ r }: { r: SignatureRequest }) {
  const w = whereItStands(r);
  return (
    <div className={`ctr-wh ${w.tone ?? ""}`} title={w.title}>
      <span className="m">
        {w.icon && <Ic n={w.icon} />}
        <span>{w.main}</span>
      </span>
      {w.sub && (
        <span className={`s${w.subBad ? " bad" : ""}`} title={w.sub}>
          {w.sub}
        </span>
      )}
    </div>
  );
}

function Note({ tone, icon, testId, children }: { tone?: "warn" | "bad"; icon: string; testId?: string; children: ReactNode }) {
  return (
    <div className={`ctr-note ${tone ?? ""}`} data-testid={testId}>
      <Ic n={icon} />
      <span className="grow">{children}</span>
    </div>
  );
}

/** Escape closes the newest layer only (menu over drawer, confirm over detail). */
const escStack: { current: () => void }[] = [];
let escBound = false;
function useEscape(fn: () => void, on = true) {
  const ref = useRef(fn);
  ref.current = fn;
  useEffect(() => {
    if (!on) return;
    if (!escBound) {
      escBound = true;
      window.addEventListener("keydown", (e) => {
        if (e.key === "Escape" && escStack.length) escStack[escStack.length - 1]!.current();
      });
    }
    escStack.push(ref);
    return () => void escStack.splice(escStack.indexOf(ref), 1);
  }, [on]);
}

/** A centred dialog over a scrim: the web's detail, filters and actions, and the Cancel confirmation everywhere. */
function Dialog({
  label,
  title,
  sub,
  top,
  foot,
  onClose,
  testId,
  className,
  children,
}: {
  label: string;
  title: ReactNode;
  sub?: ReactNode;
  top?: ReactNode;
  foot?: ReactNode;
  onClose(): void;
  testId?: string;
  className?: string;
  children?: ReactNode;
}) {
  useEscape(onClose);
  return createPortal(
    <>
      <div className="ctr-scrim" onClick={onClose} aria-hidden="true" />
      <div className={`ctr-dialog${className ? ` ${className}` : ""}`} role="dialog" aria-modal="true" aria-label={label} data-testid={testId}>
        <div className="ctr-ph">
          <div className="tt">
            {top}
            <div className="ttl">{title}</div>
            {sub && <div className="ttl-sub">{sub}</div>}
          </div>
          <button type="button" className="ctr-x" aria-label="Close" onClick={onClose}>
            <Ic n="i-x" />
          </button>
        </div>
        {children && <div className="ctr-pb">{children}</div>}
        {foot && <div className="ctr-pf">{foot}</div>}
      </div>
    </>,
    document.body,
  );
}

/** The phone gets the app's bottom sheet; anything wider gets a dialog. */
function Layer(p: {
  phone: boolean;
  label: string;
  title: ReactNode;
  sub?: ReactNode;
  top?: ReactNode;
  foot?: ReactNode;
  onClose(): void;
  testId?: string;
  className?: string;
  children: ReactNode;
}) {
  if (!p.phone) return <Dialog {...p} />;
  return (
    <Sheet label={p.label} title={p.title} sub={p.sub} foot={p.foot} onClose={p.onClose} testId={p.testId} className={`ctr-sheet ${p.className ?? ""}`}>
      {p.top}
      {p.children}
    </Sheet>
  );
}

/** A dropdown pinned to the button that opened it: the row "..." menu and the brand filter. */
function Popover({ anchor, align, label, onClose, children }: { anchor: HTMLElement; align: "left" | "right"; label: string; onClose(): void; children: ReactNode }) {
  const el = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  const [pos, setPos] = useState<{ top: number; left: number; up: boolean } | null>(null);
  useLayoutEffect(() => {
    const r = anchor.getBoundingClientRect();
    const m = el.current!;
    const below = r.bottom + 6 + m.offsetHeight < innerHeight - 112;
    setPos({
      top: below ? r.bottom + 6 : Math.max(8, r.top - 6 - m.offsetHeight),
      left: Math.min(innerWidth - m.offsetWidth - 8, Math.max(8, align === "left" ? r.left : r.right - m.offsetWidth)),
      up: !below,
    });
  }, [anchor, align]);
  useEscape(onClose);
  useEffect(() => {
    const down = (e: PointerEvent) => {
      const t = e.target as Node;
      if (!el.current?.contains(t) && !anchor.contains(t)) close.current();
    };
    const away = () => close.current();
    const main = document.querySelector(".main");
    window.addEventListener("pointerdown", down);
    window.addEventListener("resize", away);
    main?.addEventListener("scroll", away, { passive: true });
    return () => {
      window.removeEventListener("pointerdown", down);
      window.removeEventListener("resize", away);
      main?.removeEventListener("scroll", away);
    };
  }, [anchor]);
  return createPortal(
    <div
      ref={el}
      className={`ctr-menu${pos ? " show" : ""}`}
      role="menu"
      aria-label={label}
      style={pos ? { top: pos.top, left: pos.left, transformOrigin: `${pos.up ? "bottom" : "top"} ${align}` } : { visibility: "hidden" }}
    >
      {children}
    </div>,
    document.body,
  );
}

/* ---------------- the screen ---------------- */

interface MenuItem {
  key: string;
  label: string;
  icon: string;
  pri?: boolean;
  run(): void;
}

export default function ContractsScreen() {
  const { clients } = useAppState();
  const toast = useToast();
  const phone = useIsPhone();
  // The desktop app gets the table; the web, at any width, gets the cards.
  const table = !phone && isTauri();

  const [all, setAll] = useState<SignatureRequest[] | null>(null);
  const [error, setError] = useState("");
  const [building, setBuilding] = useState(false);
  const [filter, setFilter] = useState<FilterId>("all");
  const [brand, setBrand] = useState("any");
  const [q, setQ] = useState("");
  const [confirm, setConfirm] = useState<SignatureRequest | null>(null);
  const [menu, setMenu] = useState<{ kind: "row" | "brand"; id: string; anchor: HTMLElement } | null>(null);
  const [actFor, setActFor] = useState<string | null>(null);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const search = useRef<HTMLInputElement>(null);
  const grid = useRef<HTMLDivElement>(null);

  const load = useCallback(async () => {
    try {
      setError("");
      const { requests } = await api.get<{ requests: SignatureRequest[] }>("/signature-requests");
      setAll(requests);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      // After the first load the list stays up, so a failed refresh has to say so.
      toast.fail("Could not refresh the contracts", err);
    }
  }, [toast]);

  useEffect(() => {
    void load();
  }, [load]);

  const { open, setOpen, openRequest, act, voidRequest } = useRequestActions(load);

  const nameOf = useCallback((clientId: string | null) => (clientId ? (clients.find((c) => c.id === clientId)?.name ?? null) : null), [clients]);

  /*
   * Counted from the list in hand rather than from /signature-requests/summary:
   * two sources for the same numbers is two numbers that can disagree on
   * screen. "Expiring soon" matches the server's rule: strictly inside three days.
   */
  const counts = useMemo(() => {
    const list = all ?? [];
    const by = (st: Status) => list.filter((r) => r.status === st).length;
    return {
      sent: by("sent"),
      completed: by("completed"),
      draft: by("draft"),
      declined: by("declined"),
      voided: by("voided"),
      expiringSoon: list.filter((r) => r.status === "sent" && daysLeft(r.expiresAt) < 3).length,
      stuck: list.filter(isStuck),
    };
  }, [all]);

  const rows = useMemo(
    () =>
      (all ?? []).filter(
        (r) => (filter === "all" || r.status === filter) && brandMatches(r.clientId, brand) && matchesSearch(r, nameOf(r.clientId), q),
      ),
    [all, filter, brand, q, nameOf],
  );

  const state = error && !all ? "error" : all ? "ready" : "loading";
  const narrowed = !!q.trim() || brand !== "any";
  const brandLabel = brand === "any" ? "Any brand" : brand === "none" ? "Not tied to a brand" : (nameOf(brand) ?? "Any brand");
  const clearFilters = () => {
    setFilter("all");
    setBrand("any");
    setQ("");
  };

  /* ---------- actions ---------- */
  const copy = async (s: SignatureSigner) => {
    try {
      // The server sends it absolute, on the address the signer can open. Older servers sent a path.
      await navigator.clipboard.writeText(/^https?:\/\//.test(s.signingUrl!) ? s.signingUrl! : `${API_URL}${s.signingUrl}`);
      toast.success(`Signing link for ${who(s)} copied`);
    } catch (err) {
      toast.fail("Could not copy the link", err);
    }
  };
  const run = (r: SignatureRequest, id: ActionId) => {
    if (id === "cancel") setConfirm(r);
    else if (id === "remind") void act(`/signature-requests/${r.id}/remind`, "Reminder sent", "Could not send the reminder");
    else if (id === "finish") void act(`/signature-requests/${r.id}/complete`, "Signed copy built", "Could not build the signed copy");
    else if (id === "original") void openExternal(`${API_URL}${r.documentUrl}`);
    else if (id === "signed" && r.signedUrl) void openExternal(`${API_URL}${r.signedUrl}`);
  };
  /** A row's menu: open it, copy whoever is up, then the detail's own actions. Cancel comes last, apart. */
  const menuFor = (r: SignatureRequest) => {
    const acts = requestActions(r);
    const items: MenuItem[] = [
      { key: "open", label: "Open details", icon: "i-eye", run: () => void openRequest(r.id) },
      ...copyable(r).map((s) => ({ key: `copy-${s.id}`, label: `Copy link for ${who(s)}`, icon: "i-link", run: () => void copy(s as SignatureSigner) })),
      ...acts.filter((a) => a.id !== "cancel").map((a) => ({ key: a.id, label: a.label, icon: a.icon, pri: a.kind === "pri", run: () => run(r, a.id) })),
    ];
    return { items, cancel: acts.some((a) => a.id === "cancel") ? () => run(r, "cancel") : null };
  };

  // Escape closes the drawer (the phone sheet and the dialogs close themselves).
  useEscape(() => setOpen(null), table && !!open);
  // The column drawer ends just above the Dock wherever the page is scrolled.
  useLayoutEffect(() => {
    if (!table || !open) return;
    const main = document.querySelector(".main");
    const fit = () => {
      const g = grid.current;
      if (g) g.style.setProperty("--side-h", `${Math.round(innerHeight - Math.max(12, g.getBoundingClientRect().top) - 118)}px`);
    };
    fit();
    main?.addEventListener("scroll", fit, { passive: true });
    window.addEventListener("resize", fit);
    return () => {
      main?.removeEventListener("scroll", fit);
      window.removeEventListener("resize", fit);
    };
  }, [table, open]);
  // "/" jumps to the search, as the hint in the box says.
  useEffect(() => {
    if (!table) return;
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === "/" && document.activeElement === document.body) {
        e.preventDefault();
        search.current?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [table]);

  /* ---------- header ---------- */
  const sendBtn = (extra = "") => (
    <button type="button" className={`ctr-btn pri ctr-send${extra}`} onClick={() => setBuilding(true)} data-testid="contracts.new">
      <Ic n="i-plus" />
      <span className="long">Send a contract</span>
      <span className="short">Send</span>
    </button>
  );
  const searchBox = (cls: string) => (
    <label className={`ctr-search ${cls}${q ? " has" : ""}`}>
      <Ic n="i-search" />
      <input
        ref={cls === "head" ? search : undefined}
        type="search"
        placeholder="Search title, signer or brand"
        aria-label="Search contracts"
        autoComplete="off"
        enterKeyHint="search"
        value={q}
        onChange={(e) => setQ(e.target.value)}
        data-testid="contracts.search"
      />
      {cls === "head" && (
        <span className="kbd" aria-hidden="true">
          /
        </span>
      )}
      <button type="button" className="clr" aria-label="Clear search" onClick={() => setQ("")}>
        <Ic n="i-x" />
      </button>
    </label>
  );
  usePageHead(
    phone
      ? null
      : {
          sub: SUB,
          controls:
            state === "ready" ? (
              <div className="ctr-head">
                {table && all?.length ? searchBox("head") : null}
                {sendBtn()}
              </div>
            ) : undefined,
        },
  );

  /* ---------- pieces of the page ---------- */
  const kpi = (label: string, value: number, tone: string, sub?: string) => (
    <div className={`ctr-kpi ${value ? tone : ""}`}>
      <span className="v">{value}</span>
      <span className="kt">
        <span className="k">{label}</span>
        {sub && <span className="s">{sub}</span>}
      </span>
    </div>
  );
  const kpis = (
    <div className={`ctr-kpis${table ? "" : " tiles"}`} data-testid="contracts.stats">
      {kpi("Out for signature", counts.sent, "info")}
      {kpi("Signed", counts.completed, "ok")}
      {kpi("Drafts", counts.draft, "")}
      {kpi("Expiring soon", counts.expiringSoon, "bad", "within 3 days")}
    </div>
  );
  const stuckNote = counts.stuck.length > 0 && (
    <div className="ctr-note warn" data-testid="contracts.stuck">
      <Ic n="i-alert" />
      <span className="grow">
        {counts.stuck.length === 1
          ? "One contract is signed by everyone but has no signed copy. Open it and press Finish it."
          : `${counts.stuck.length} contracts are signed by everyone but have no signed copy. Open each one and press Finish it.`}
      </span>
      {counts.stuck.length === 1 && (
        <button type="button" className="ctr-btn sm" onClick={() => void openRequest(counts.stuck[0]!.id)}>
          Open it
        </button>
      )}
    </div>
  );
  const tabCount = (id: FilterId) => (id === "all" ? null : <span className="ct">{counts[id]}</span>);
  const tabs = (cls: string) => (
    <div className={cls} role="tablist" aria-label="Status" data-testid="contracts.filters">
      {FILTERS.map((f) => (
        <button
          key={f.id}
          type="button"
          role="tab"
          className="ctr-tab"
          aria-selected={filter === f.id}
          onClick={() => setFilter(f.id)}
          data-testid={`contracts.filter-${f.id}`}
        >
          {f.label}
          {tabCount(f.id)}
        </button>
      ))}
    </div>
  );

  const empty = () => {
    const e = narrowed
      ? {
          icon: "i-search",
          title: "Nothing matches",
          hint: "No contract matches that search or brand. Try another, or clear the filters.",
          action: (
            <button type="button" className="ctr-btn" onClick={clearFilters}>
              Clear filters
            </button>
          ),
        }
      : filter !== "all"
        ? { icon: "i-filter", title: "Nothing with that status", hint: "Try another filter.", action: null }
        : {
            icon: "i-pencil",
            title: "No contracts yet",
            hint: "Upload a PDF, drop the signature boxes where they go, say who signs it, and it goes out by email with a link of their own.",
            action: sendBtn(" in-state"),
          };
    return (
      <div className="ctr-state" data-state="empty" data-testid="contracts.empty">
        <span className="ic">
          <Ic n={e.icon} />
        </span>
        <b>{e.title}</b>
        <p>{e.hint}</p>
        {e.action}
      </div>
    );
  };

  const rowKeys = (e: KeyboardEvent<HTMLTableRowElement>, id: string) => {
    if (e.target !== e.currentTarget) return;
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      void openRequest(id);
    } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      ((e.key === "ArrowDown" ? e.currentTarget.nextElementSibling : e.currentTarget.previousElementSibling) as HTMLElement | null)?.focus();
    }
  };

  const tableView = (
    <div className="ctr-tblwrap">
      <table className="ctr-tbl" aria-label="Contracts" data-testid="contracts.list">
        <thead>
          <tr>
            <th scope="col" className="c-doc">Document</th>
            <th scope="col" className="c-brand">Brand</th>
            <th scope="col" className="c-sign">Signers</th>
            <th scope="col" className="c-where">Where it stands</th>
            <th scope="col" className="c-st">Status</th>
            <th scope="col" className="c-act">
              <span className="vh">Actions</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => {
            const b = nameOf(r.clientId);
            return (
              <tr
                key={r.id}
                tabIndex={0}
                aria-selected={open?.id === r.id}
                onClick={() => void openRequest(r.id)}
                onKeyDown={(e) => rowKeys(e, r.id)}
                data-testid={`contracts.item-${r.id}`}
              >
                <td className="c-doc">
                  <span className="ctr-doc">
                    <span className="ic">
                      <Ic n="i-pencil" />
                    </span>
                    <span className="min0">
                      <span className="t1" title={r.title}>
                        {r.title}
                      </span>
                      <span className="t2">
                        <span className="inline-brand">{b ?? "No brand"} · </span>
                        {rowDate(r)}
                      </span>
                    </span>
                  </span>
                </td>
                <td className="c-brand">{b ? <span className="t1 b">{b}</span> : <span className="muted">Not tied to a brand</span>}</td>
                <td className="c-sign">
                  <Prog r={r} />
                </td>
                <td className="c-where">
                  <Where r={r} />
                </td>
                <td className="c-st">
                  <div className="st">
                    <Pill r={r} />
                    {isStuck(r) && <StuckTag />}
                  </div>
                </td>
                <td className="c-act">
                  <button
                    type="button"
                    className="ctr-btn icon sm ghost rowmenu"
                    aria-haspopup="menu"
                    aria-expanded={menu?.kind === "row" && menu.id === r.id}
                    aria-label={`Actions for ${r.title}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      const a = e.currentTarget;
                      setMenu((m) => (m?.kind === "row" && m.id === r.id ? null : { kind: "row", id: r.id, anchor: a }));
                    }}
                  >
                    <Ic n="i-dots-h" />
                  </button>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <div className="ctr-tblfoot">
        <span>
          {rows.length} contract{rows.length === 1 ? "" : "s"}, newest first
        </span>
        <span>Click a row for its signers and actions</span>
      </div>
    </div>
  );

  const cardsView = (
    <ul className="ctr-cards" data-testid="contracts.list">
      {rows.map((r) => (
        <li key={r.id} className="ctr-card" aria-selected={open?.id === r.id}>
          <button type="button" className="open" aria-label={`Open ${r.title}`} onClick={() => void openRequest(r.id)} data-testid={`contracts.item-${r.id}`} />
          <div className="top">
            <span className="title">{r.title}</span>
            <button type="button" className="more" aria-haspopup="dialog" aria-label={`Actions for ${r.title}`} onClick={() => setActFor(r.id)}>
              <Ic n="i-dots-h" />
            </button>
          </div>
          <div className="meta">
            {nameOf(r.clientId) ?? "No brand"} · {rowDate(r)}
          </div>
          <Where r={r} />
          <div className="foot">
            <div className="st">
              <Pill r={r} />
              {isStuck(r) && <StuckTag />}
            </div>
            <Prog r={r} />
          </div>
        </li>
      ))}
    </ul>
  );

  /* ---------- the detail ---------- */
  const detailTop = (r: SignatureRequest) => (
    <div className="ctr-dtop">
      <Pill r={r} />
      {isStuck(r) && <StuckTag />}
    </div>
  );
  const detailBody = (r: SignatureRequest) => {
    const now = Date.now();
    const up = new Set(copyable(r, now).map((s) => s.id));
    const turn = new Set(r.status === "sent" ? waitingOn(r.signers).map((s) => s.id) : []);
    const stuck = isStuck(r);
    const exp = isExpired(r, now);
    const byHand = r.emailed === false || r.emailConnected === false;
    const reason = r.signers.find((s) => s.declineReason)?.declineReason;
    const inOrder = new Set(r.signers.map((s) => s.order)).size > 1;
    const d = daysLeft(r.expiresAt, now);
    const b = nameOf(r.clientId);
    return (
      <>
        {stuck && (
          <Note tone="warn" icon="i-alert">
            Everyone has signed, but the signed copy was not built. Finish it to produce the signed document and the certificate.
          </Note>
        )}
        {exp && r.status === "sent" && (
          <Note tone="bad" icon="i-clock">
            This document has expired, so its links no longer open. Send it again.
          </Note>
        )}
        {byHand && r.status === "sent" && !exp && (
          <Note tone="warn" icon="i-mail" testId="signatures.not-emailed">
            Email is not connected on this server, so signers are not emailed. Copy the link for whoever is up now and send it to them
            yourself. When they have signed, come back here for the next person&apos;s link.
          </Note>
        )}
        <section className="ctr-dsec">
          <div className="ctr-dsec-h">
            <span className="ctr-lab">Signers</span>
            <span className="m">{r.signers.length ? `${progress(signedCount(r.signers), r.signers.length)}${inOrder ? ", in order" : ""}` : ""}</span>
          </div>
          {r.signers.length ? (
            <ol className="ctr-signers">
              {[...r.signers]
                .sort((a, z) => a.order - z.order)
                .map((s) => (
                  <li key={s.id} data-status={s.status}>
                    <span
                      className={`ctr-step${s.status === "signed" ? " done" : s.status === "declined" ? " no" : turn.has(s.id) ? " now" : ""}`}
                      title="Signing order"
                    >
                      {s.order}
                    </span>
                    <span className="ctr-who">
                      <b>{who(s)}</b>
                      <small>
                        {s.name ? s.email : `Signer ${s.order}`}
                        {turn.has(s.id) && (
                          <>
                            {" · "}
                            <em>up now</em>
                          </>
                        )}
                      </small>
                      {up.has(s.id) && (
                        <span className="act">
                          <button type="button" className="ctr-btn sm" onClick={() => void copy(s)}>
                            <Ic n="i-link" />
                            Copy link
                          </button>
                        </span>
                      )}
                    </span>
                    <span className="r">
                      <span className={`ctr-pill ${s.status === "signed" ? "ok" : s.status === "declined" ? "bad" : "info"}`}>
                        {s.status === "signed" && s.signedAt ? `signed ${fmt(s.signedAt)}` : s.status}
                      </span>
                    </span>
                  </li>
                ))}
            </ol>
          ) : (
            <p className="ctr-emptyline">No signers yet. A draft gets its signers when it is sent.</p>
          )}
        </section>
        {reason && (
          <Note icon="i-comment">
            <b>Reason given:</b> {reason}
          </Note>
        )}
        <section className="ctr-dsec">
          <div className="ctr-dsec-h">
            <span className="ctr-lab">Document</span>
          </div>
          <dl className="ctr-facts">
            <div>
              <dt>Brand</dt>
              <dd>{b ?? <span className="muted">Not tied to a brand</span>}</dd>
            </div>
            <div>
              <dt>Pages</dt>
              <dd>{r.pageCount}</dd>
            </div>
            <div>
              <dt>{r.sentAt ? "Sent" : "Created"}</dt>
              <dd>{fmt(r.sentAt ?? r.createdAt)}</dd>
            </div>
            {r.status === "completed" ? (
              <div>
                <dt>Signed</dt>
                <dd>{fmt(r.completedAt)}</dd>
              </div>
            ) : r.status === "voided" ? (
              <div>
                <dt>Cancelled</dt>
                <dd>{fmt(r.voidedAt)}</dd>
              </div>
            ) : (
              <div>
                <dt>Expires</dt>
                <dd>
                  {fmt(r.expiresAt)}
                  {r.status === "sent" && <span className="muted"> ({exp ? "expired" : d === 0 ? "today" : `${d} days`})</span>}
                </dd>
              </div>
            )}
          </dl>
          <p className="ctr-hash" title="SHA-256 fingerprints">
            Original SHA-256 {r.sourceSha256.slice(0, 16)}…{r.signedSha256 ? ` · signed copy ${r.signedSha256.slice(0, 16)}…` : ""}
          </p>
        </section>
      </>
    );
  };
  const detailFoot = (r: SignatureRequest) => {
    const acts = requestActions(r);
    const btn = (a: (typeof acts)[number]) => (
      <button
        key={a.id}
        type="button"
        className={`ctr-btn${a.kind === "pri" ? " pri" : a.kind === "danger" ? " danger" : ""}`}
        onClick={() => run(r, a.id)}
        data-testid={`signatures.${a.id === "cancel" ? "void" : a.id}`}
      >
        <Ic n={a.icon} />
        {a.label}
      </button>
    );
    const pri = acts.filter((a) => a.kind === "pri");
    const rest = acts.filter((a) => a.kind !== "pri");
    return (
      <div className="ctr-acts">
        {pri.length > 0 && <div className="row">{pri.map(btn)}</div>}
        {rest.length > 0 && <div className="row">{rest.map(btn)}</div>}
      </div>
    );
  };

  /* ---------- render ---------- */
  const main =
    state === "error" ? (
      <div className="ctr-state err" data-state="error" role="alert" data-testid="contracts.error">
        <span className="ic">
          <Ic n="i-alert" />
        </span>
        <b>Something went wrong</b>
        <p>{error}</p>
        <button type="button" className="ctr-btn" onClick={() => void load()} data-testid="contracts.retry">
          <Ic n="i-refresh" />
          Retry
        </button>
      </div>
    ) : state === "loading" ? (
      <Loading screen="contracts" label="Loading contracts">
        <div className={`ctr-kpis${table ? "" : " tiles"}`} aria-hidden="true">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="ctr-kpi sk">
              <span className="skel" style={{ width: "50%" }} />
              <span className="skel" style={{ width: "30%", height: 26 }} />
            </div>
          ))}
        </div>
        <div className="ctr-skrows">
          {[0, 1, 2, 3, 4].map((i) => (
            <div key={i} className="ctr-skrow">
              <span className="skel" style={{ width: "60%" }} />
              <span className="skel" style={{ width: "35%", height: 10 }} />
            </div>
          ))}
        </div>
      </Loading>
    ) : table ? (
      <>
        {kpis}
        {stuckNote}
        {all!.length > 0 && (
          <div className="ctr-bar">
            {tabs("ctr-tabs")}
            <button
              type="button"
              className={`ctr-chip${brand !== "any" ? " on" : ""}`}
              aria-haspopup="menu"
              aria-expanded={menu?.kind === "brand"}
              onClick={(e) => {
                const a = e.currentTarget;
                setMenu((m) => (m?.kind === "brand" ? null : { kind: "brand", id: "", anchor: a }));
              }}
              data-testid="contracts.brand"
            >
              <Ic n="i-tag" />
              {brand === "any" ? "Brand" : <>Brand: <b>{brandLabel}</b></>}
              <Ic n="i-chev" />
            </button>
          </div>
        )}
        {narrowed && (
          <div className="ctr-active">
            <span>
              Showing {rows.length} of {all!.length}
            </span>
            {q.trim() && (
              <span className="ctr-chip on">
                Search: <b>{q.trim()}</b>
                <button type="button" className="x" aria-label="Clear search" onClick={() => setQ("")}>
                  <Ic n="i-x" />
                </button>
              </span>
            )}
            {brand !== "any" && (
              <span className="ctr-chip on">
                Brand: <b>{brandLabel}</b>
                <button type="button" className="x" aria-label="Clear brand filter" onClick={() => setBrand("any")}>
                  <Ic n="i-x" />
                </button>
              </span>
            )}
            <button type="button" className="ctr-link" onClick={clearFilters}>
              Clear filters
            </button>
          </div>
        )}
        {rows.length ? tableView : empty()}
      </>
    ) : (
      <>
        {kpis}
        {stuckNote}
        {all!.length > 0 ? (
          <>
            <div className="ctr-searchrow">
              {searchBox("body")}
              <button
                type="button"
                className={`ctr-filterbtn${brand !== "any" ? " on" : ""}`}
                aria-haspopup="dialog"
                aria-label={`Filters${brand !== "any" ? ", 1 on" : ""}`}
                onClick={() => setFiltersOpen(true)}
                data-testid="contracts.open-filters"
              >
                <Ic n="i-filter" />
                {brand !== "any" && <span className="cnt">1</span>}
              </button>
            </div>
            {tabs("ctr-chips")}
            <div className="ctr-meta">
              <span>{narrowed ? `Showing ${rows.length} of ${all!.length}` : `${rows.length} contract${rows.length === 1 ? "" : "s"}, newest first`}</span>
              {narrowed && (
                <button type="button" className="ctr-link" onClick={clearFilters}>
                  Clear filters
                </button>
              )}
            </div>
            {rows.length ? cardsView : empty()}
          </>
        ) : (
          empty()
        )}
      </>
    );

  const rowMenu = menu?.kind === "row" ? all?.find((r) => r.id === menu.id) : undefined;
  const sheetFor = actFor ? all?.find((r) => r.id === actFor) : undefined;
  const pick = (fn: () => void) => () => {
    setMenu(null);
    setActFor(null);
    fn();
  };
  const optRow = (key: string, label: string, count: number, on: boolean, onPick: () => void) => (
    <button key={key} type="button" className="ctr-opt" role="menuitemradio" aria-checked={on} onClick={onPick}>
      <span className="rd" aria-hidden="true" />
      {label}
      <span className="ct">{count}</span>
    </button>
  );
  const brandCount = (b: string) => (all ?? []).filter((r) => brandMatches(r.clientId, b)).length;

  return (
    <section className={`screen active ctr ${table ? "is-table" : phone ? "is-phone" : "is-web"}`} data-screen="contracts" data-state={state}>
      {phone && state === "ready" && <PhoneHead screen="contracts" actions={sendBtn(" ph")} />}

      <div ref={grid} className={`ctr-grid${table && open ? " open" : ""}`}>
        <div className="ctr-main">{main}</div>
        {table && open && (
          <>
            <div className="ctr-side-scrim" onClick={() => setOpen(null)} aria-hidden="true" />
            <aside className="ctr-side" aria-label="Contract details">
              <div className="ctr-drawer" role="dialog" aria-label={open.title} data-testid="signatures.detail">
                <div className="ctr-ph">
                  <div className="tt">
                    {detailTop(open)}
                    <div className="ttl">{open.title}</div>
                    <div className="ttl-sub">{statusLine(open)}</div>
                  </div>
                  <button type="button" className="ctr-x" aria-label="Close" onClick={() => setOpen(null)}>
                    <Ic n="i-x" />
                  </button>
                </div>
                <div className="ctr-pb">{detailBody(open)}</div>
                <div className="ctr-pf">{detailFoot(open)}</div>
              </div>
            </aside>
          </>
        )}
      </div>

      {!table && open && (
        <Layer
          phone={phone}
          label={open.title}
          title={open.title}
          sub={statusLine(open)}
          top={detailTop(open)}
          foot={detailFoot(open)}
          onClose={() => setOpen(null)}
          testId="signatures.detail"
          className="detail"
        >
          {detailBody(open)}
        </Layer>
      )}

      {menu?.kind === "brand" && (
        <Popover anchor={menu.anchor} align="right" label="Brand" onClose={() => setMenu(null)}>
          <div className="ctr-menu-h">Brand</div>
          {[{ id: "any", name: "Any brand" }, ...clients].map((c) => (
            <button key={c.id} type="button" className="ctr-mi" role="menuitemradio" aria-checked={brand === c.id} onClick={pick(() => setBrand(c.id))}>
              {c.name}
              <span className="ct">{brandCount(c.id)}</span>
              <span className="tick">
                <Ic n="i-check" />
              </span>
            </button>
          ))}
          <div className="ctr-menu-sep" />
          <button type="button" className="ctr-mi" role="menuitemradio" aria-checked={brand === "none"} onClick={pick(() => setBrand("none"))}>
            Not tied to a brand
            <span className="ct">{brandCount("none")}</span>
            <span className="tick">
              <Ic n="i-check" />
            </span>
          </button>
        </Popover>
      )}

      {menu?.kind === "row" && rowMenu && (
        <Popover anchor={menu.anchor} align="right" label="Actions" onClose={() => setMenu(null)}>
          {(() => {
            const { items, cancel } = menuFor(rowMenu);
            return (
              <>
                <div className="ctr-menu-h">{rowMenu.title}</div>
                {items.map((x) => (
                  <button key={x.key} type="button" className={`ctr-mi${x.pri ? " pri" : ""}`} role="menuitem" onClick={pick(x.run)}>
                    <Ic n={x.icon} />
                    {x.label}
                  </button>
                ))}
                {cancel && (
                  <>
                    <div className="ctr-menu-sep" />
                    <button type="button" className="ctr-mi danger" role="menuitem" onClick={pick(cancel)}>
                      <Ic n="i-x-circle" />
                      Cancel document
                    </button>
                  </>
                )}
              </>
            );
          })()}
        </Popover>
      )}

      {sheetFor && (
        <Layer
          phone={phone}
          label="Actions"
          title={sheetFor.title}
          sub={statusLine(sheetFor)}
          onClose={() => setActFor(null)}
          testId="contracts.actions"
          className="as"
          foot={
            <button type="button" className="ctr-btn" onClick={() => setActFor(null)}>
              Close
            </button>
          }
        >
          {(() => {
            const { items, cancel } = menuFor(sheetFor);
            return (
              <div className="ctr-aslist" role="menu">
                {items.map((x) => (
                  <button key={x.key} type="button" className={`ctr-asi${x.pri ? " pri" : ""}`} role="menuitem" onClick={pick(x.run)}>
                    <Ic n={x.icon} />
                    {x.label}
                  </button>
                ))}
                {cancel && (
                  <>
                    <div className="ctr-assep" />
                    <button type="button" className="ctr-asi danger" role="menuitem" onClick={pick(cancel)}>
                      <Ic n="i-x-circle" />
                      Cancel document
                    </button>
                  </>
                )}
              </div>
            );
          })()}
        </Layer>
      )}

      {filtersOpen && (
        <Layer
          phone={phone}
          label="Filters"
          title="Filters"
          sub="Status and brand. Search stays as typed."
          onClose={() => setFiltersOpen(false)}
          testId="contracts.filters-sheet"
          className="filters"
          foot={
            <div className="ctr-acts">
              <div className="row">
                <button
                  type="button"
                  className="ctr-btn"
                  onClick={() => {
                    setFilter("all");
                    setBrand("any");
                  }}
                >
                  Clear
                </button>
                <button type="button" className="ctr-btn pri" onClick={() => setFiltersOpen(false)}>
                  Show {rows.length} contract{rows.length === 1 ? "" : "s"}
                </button>
              </div>
            </div>
          }
        >
          <section className="ctr-dsec">
            <span className="ctr-lab">Status</span>
            <div className="ctr-optgroup" role="group" aria-label="Status">
              {FILTERS.map((f) => optRow(f.id, f.label, f.id === "all" ? all?.length ?? 0 : counts[f.id], filter === f.id, () => setFilter(f.id)))}
            </div>
          </section>
          <section className="ctr-dsec">
            <span className="ctr-lab">Brand</span>
            <div className="ctr-optgroup" role="group" aria-label="Brand">
              {optRow("any", "Any brand", brandCount("any"), brand === "any", () => setBrand("any"))}
              {clients.map((c) => optRow(c.id, c.name, brandCount(c.id), brand === c.id, () => setBrand(c.id)))}
              {optRow("none", "Not tied to a brand", brandCount("none"), brand === "none", () => setBrand("none"))}
            </div>
          </section>
        </Layer>
      )}

      {confirm && (
        <Dialog
          label="Cancel this document?"
          title="Cancel this document?"
          sub={confirm.title}
          className="confirm"
          testId="contracts.cancel-confirm"
          onClose={() => setConfirm(null)}
          foot={
            <div className="ctr-acts">
              <div className="row">
                <button type="button" className="ctr-btn" onClick={() => setConfirm(null)}>
                  Keep it
                </button>
                <button
                  type="button"
                  className="ctr-btn danger solid"
                  onClick={() => {
                    const id = confirm.id;
                    setConfirm(null);
                    void voidRequest(id);
                  }}
                  data-testid="contracts.cancel-confirm.yes"
                >
                  <Ic n="i-x-circle" />
                  Cancel document
                </button>
              </div>
            </div>
          }
        >
          <p className="ctr-confirm">Every signing link stops working straight away, so nobody can sign it after this.</p>
        </Dialog>
      )}

      {building && (
        <SignatureBuilder
          onClose={() => setBuilding(false)}
          onSent={(r) => {
            void load();
            // The new one has to be on screen, and its detail open: a contract
            // that just went out is the one whose links the owner may need to copy.
            clearFilters();
            setOpen(r);
            setBuilding(false);
          }}
        />
      )}
    </section>
  );
}
