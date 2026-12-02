import {
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import type { SignatureFieldType } from "@toreroflow/contracts";

/**
 * pdf.js is about a megabyte, and it is needed only once this modal is open.
 * Imported statically it rode in the entry chunk, so every screen in the app
 * paid for it at startup to show a card with three numbers on it.
 */
const PdfPages = lazy(() => import("./PdfPages"));
import { useToast } from "../Toasts";
import BrandAvatar from "../BrandAvatar";
import { api, type SignatureRequest } from "../../lib/api";
import {
  boxStyle,
  dropBox,
  moveBox,
  placeToolbar,
  resizeBox,
  sendBlockers,
  type FieldDraft,
  type Rect,
  type SignerDraft,
} from "../../lib/signatures";
import { useIsPhone } from "../../lib/phone";
import { isTauri } from "../../lib/autostart";
import { useAppState } from "../../state/AppState";
import "./signatures.css";

/**
 * Upload a contract, say who signs it, drag their boxes onto the pages, send.
 *
 * The draft lives here and goes to the server in one PATCH, which replaces the
 * whole set. That is deliberate: deleting a signer has to take their fields
 * with them, and reconciling two lists across a network is how a field ends up
 * assigned to somebody who is no longer on the document.
 *
 * Two layouts on the same state. The desktop app (wider than a phone) gets a
 * modal with the pages on the left and a settings column on the right. Phones
 * and the browser get a sheet with a Document / Setup switcher, which CSS
 * centres from 760px and splits side by side from 1100px.
 */

const FIELD_TYPES: { type: SignatureFieldType; label: string; hint: string }[] = [
  { type: "signature", label: "Signature", hint: "Drawn or typed" },
  { type: "initials", label: "Initials", hint: "For initialling a clause" },
  { type: "date", label: "Date signed", hint: "Filled in on signing" },
  { type: "text", label: "Text", hint: "A name, title, address" },
  { type: "checkbox", label: "Checkbox", hint: "Agree, opt in" },
];
const LABEL = Object.fromEntries(FIELD_TYPES.map((t) => [t.type, t.label])) as Record<SignatureFieldType, string>;
/** The phone field bar only has room for "Date"; its accessible name stays "Date signed". */
const SHORT: Partial<Record<SignatureFieldType, string>> = { date: "Date" };
const TYPE_ICON: Record<SignatureFieldType, string> = { signature: "i-pencil", initials: "", date: "i-cal", text: "i-type", checkbox: "i-check" };

/** Colour per signer, so whose box is whose is readable at a glance. */
const SIGNER_COLORS = ["#7b2d8e", "#1f6feb", "#0f8f6a", "#b4530a", "#9a1750", "#4a5568"];
export const signerColor = (i: number) => SIGNER_COLORS[i % SIGNER_COLORS.length]!;

const EXPIRY_DAYS = [7, 14, 30, 60, 90];
/** A US Letter page is 612 points wide: that is 100%. */
const BASE_WIDTH = 612;
const ZOOM_LEVELS = [50, 67, 75, 90, 100, 110, 125, 150, 175, 200];
const EMAIL = /^[^@\s]+@[^@\s.]+\.[^@\s]+$/;
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;
const reducedMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

let keySeq = 0;

function Ic({ n }: { n: string }) {
  if (n === "minus")
    return (
      <svg className="sgb-i" aria-hidden="true" viewBox="0 0 24 24">
        <path d="M5 12h14" />
      </svg>
    );
  return (
    <svg className="sgb-i" aria-hidden="true">
      <use href={`#${n}`} />
    </svg>
  );
}
const TypeIcon = ({ type }: { type: SignatureFieldType }) =>
  type === "initials" ? (
    <span className="sgb-mono" aria-hidden="true">
      AB
    </span>
  ) : (
    <Ic n={TYPE_ICON[type]} />
  );
const cssVars = (v: Record<string, string>) => v as CSSProperties;

type MenuKind = "brand" | "expires" | "active" | "reassign";
interface MenuItem {
  v: string;
  label: string;
  node: ReactNode;
  sep?: boolean;
}

export default function SignatureBuilder({ onClose, onSent }: { onClose(): void; onSent(r: SignatureRequest): void }) {
  const toast = useToast();
  const { clients } = useAppState();
  const phone = useIsPhone();
  // The desktop app wider than a phone gets the modal; phones and the browser get the sheet.
  const desk = !phone && isTauri();

  const [file, setFile] = useState<{ name: string; bytes: ArrayBuffer } | null>(null);
  const [uploaded, setUploaded] = useState<SignatureRequest | null>(null);
  const [title, setTitle] = useState("");
  const [message, setMessage] = useState("");
  const [clientId, setClientId] = useState("");
  const [expiresInDays, setExpiresInDays] = useState(30);
  const [signers, setSigners] = useState<SignerDraft[]>([{ email: "", name: "", order: 1 }]);
  const [fields, setFields] = useState<FieldDraft[]>([]);
  const [activeSigner, setActiveSigner] = useState(0);
  const [tool, setTool] = useState<SignatureFieldType>("signature");
  const [selected, setSelected] = useState<string | null>(null);
  const [busy, setBusy] = useState<"upload" | "send" | null>(null);

  // Presentation only: none of these reach the server.
  /** The checklist and every warning stay hidden until the first Send attempt. */
  const [tried, setTried] = useState(false);
  const [tab, setTab] = useState<"doc" | "setup">("doc");
  const [zoom, setZoom] = useState<"fit" | number>("fit");
  const [viewW, setViewW] = useState(0);
  const [page, setPage] = useState(0);
  const [menu, setMenu] = useState<{ kind: MenuKind; anchor: HTMLElement } | null>(null);
  const [over, setOver] = useState(false);
  const [reveal, setReveal] = useState(0);

  const pageCount = uploaded?.pageCount ?? 0;
  const blockers = useMemo(
    () => sendBlockers(title, signers, fields, pageCount),
    [title, signers, fields, pageCount],
  );
  const blocked = blockers.length > 0;
  const nameOf = (i: number) => {
    const s = signers[i];
    return s ? s.name.trim() || s.email.trim() || `Signer ${i + 1}` : "";
  };
  const fieldLabel = (f: FieldDraft) => `${LABEL[f.type]}${f.required ? "" : " (optional)"}`;
  const emailBad = (i: number) => {
    const e = signers[i]!.email.trim();
    return !EMAIL.test(e) || signers.some((s, j) => j !== i && s.email.trim().toLowerCase() === e.toLowerCase());
  };

  /* ---- upload ---- */
  const pick = useCallback(
    async (f: File) => {
      if (f.type !== "application/pdf" && !f.name.toLowerCase().endsWith(".pdf")) {
        toast.fail("That has to be a PDF", new Error("Only PDF documents can be signed."));
        return;
      }
      setBusy("upload");
      try {
        const bytes = await f.arrayBuffer();
        const form = new FormData();
        form.append("file", f, f.name);
        const created = await api.postForm<SignatureRequest>("/signature-requests", form);
        setUploaded(created);
        setTitle(created.title);
        setFile({ name: f.name, bytes });
      } catch (err) {
        toast.fail("Could not upload the document", err);
      } finally {
        setBusy(null);
      }
    },
    [toast],
  );

  /* ---- placing boxes ---- */
  const addField = (page: number, xFrac: number, yFrac: number) => {
    if (!signers.length) return;
    // PdfPages already reports the click as fractions, so the "rendered size"
    // dropBox divides by is 1: it centres and clamps, and converts nothing.
    const box = dropBox(tool, page, xFrac, yFrac, { width: 1, height: 1 });
    const key = `f${++keySeq}`;
    setFields((prev) => [...prev, { ...box, key, signerIndex: activeSigner, type: tool, required: true }]);
    setSelected(key);
  };

  // Drag state in a ref: a pointer move must not wait on a render, and reading
  // `fields` from the render closure is how a fast drag loses its first moves.
  const drag = useRef<{ key: string; mode: "move" | "resize"; x: number; y: number; rect: DOMRect } | null>(null);

  const onBoxDown = (e: ReactPointerEvent<HTMLElement>, key: string, mode: "move" | "resize") => {
    e.stopPropagation();
    if (e.button && e.button !== 0) return;
    const page = (e.currentTarget as HTMLElement).closest(".sg-page");
    if (!page) return;
    e.preventDefault();
    drag.current = { key, mode, x: e.clientX, y: e.clientY, rect: page.getBoundingClientRect() };
    setSelected(key);
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    hideToolbar();
  };

  const onBoxMove = (e: ReactPointerEvent<HTMLElement>) => {
    const d = drag.current;
    if (!d) return;
    const dx = e.clientX - d.x;
    const dy = e.clientY - d.y;
    d.x = e.clientX;
    d.y = e.clientY;
    const rendered = { width: d.rect.width, height: d.rect.height };
    setFields((prev) =>
      prev.map((f) =>
        f.key !== d.key ? f : { ...f, ...(d.mode === "move" ? moveBox(f, dx, dy, rendered) : resizeBox(f, dx, dy, rendered)) },
      ),
    );
  };

  const onBoxUp = () => {
    drag.current = null;
    requestAnimationFrame(() => live.current.positionToolbar());
  };

  const removeField = (key: string) => {
    setFields((prev) => prev.filter((x) => x.key !== key));
    setSelected(null);
  };
  const patchField = (key: string, patch: Partial<FieldDraft>) =>
    setFields((prev) => prev.map((f) => (f.key === key ? { ...f, ...patch } : f)));

  /* ---- signers ---- */
  const setSigner = (i: number, patch: Partial<SignerDraft>) =>
    setSigners((prev) => prev.map((s, j) => (j === i ? { ...s, ...patch } : s)));

  const removeSigner = (i: number) => {
    setSigners((prev) => prev.filter((_, j) => j !== i));
    // Their boxes go with them, and everyone after them shifts down one.
    setFields((prev) =>
      prev.filter((f) => f.signerIndex !== i).map((f) => (f.signerIndex > i ? { ...f, signerIndex: f.signerIndex - 1 } : f)),
    );
    setActiveSigner((a) => (a >= i && a > 0 ? a - 1 : a));
    setSelected((k) => (k && fields.some((f) => f.key === k && f.signerIndex === i) ? null : k));
  };

  const addSigner = () => {
    setSigners((prev) => [...prev, { email: "", name: "", order: prev.length + 1 }]);
    const n = signers.length;
    requestAnimationFrame(() => document.querySelector<HTMLInputElement>(`[data-testid="signature-builder.email-${n}"]`)?.focus());
  };

  /* ---- send ---- */
  const send = async () => {
    if (!uploaded || blockers.length) return;
    setBusy("send");
    try {
      await api.patch<SignatureRequest>(`/signature-requests/${uploaded.id}`, {
        title: title.trim(),
        message: message.trim(),
        clientId: clientId || null,
        expiresInDays,
        signers: signers.map((s) => ({ email: s.email.trim(), name: s.name.trim(), order: s.order })),
        fields: fields.map((f) => ({
          signerIndex: f.signerIndex,
          type: f.type,
          page: f.page,
          x: f.x,
          y: f.y,
          width: f.width,
          height: f.height,
          required: f.required,
        })),
      });
      const sent = await api.post<SignatureRequest>(`/signature-requests/${uploaded.id}/send`);
      toast.success(
        sent.emailed === false
          ? "Ready to sign. Email is off on this server, so copy the signing link and send it yourself."
          : `Sent to ${signers.length === 1 ? signers[0]!.email.trim() : `${signers.length} people`}`,
      );
      onSent(sent);
      onClose();
    } catch (err) {
      toast.fail("Could not send the document", err);
    } finally {
      setBusy(null);
    }
  };

  /** Send stays clickable. Incomplete, it shows what is missing instead of sending. */
  const trySend = () => {
    if (busy) return;
    setTried(true);
    if (blocked) {
      setReveal((n) => n + 1);
      return;
    }
    setSelected(null);
    void send();
  };

  /* ---- the stage: zoom, pages, the toolbar ---- */
  const rootRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const pagesRef = useRef<HTMLDivElement>(null);
  const tbRef = useRef<HTMLDivElement>(null);
  const chkRef = useRef<HTMLDivElement>(null);
  const setupRef = useRef<HTMLDivElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const anchorRatio = useRef<number | null>(null);

  const cssNum = (el: Element | null, prop: string, fallback: number) =>
    el ? parseFloat(getComputedStyle(el).getPropertyValue(prop)) || fallback : fallback;
  const fitWidth = () => {
    const el = pagesRef.current;
    const pad = cssNum(el, "padding-left", 0);
    return Math.max(220, Math.min(viewW - 2 * pad, cssNum(el, "--fit-max", 820)));
  };
  const pageWidth = zoom === "fit" ? (viewW ? fitWidth() : 0) : (BASE_WIDTH * zoom) / 100;
  const pct = pageWidth ? Math.round((pageWidth / BASE_WIDTH) * 100) : 100;

  const zoomTo = (z: "fit" | number) => {
    const sc = scrollRef.current;
    if (sc && sc.scrollHeight) anchorRatio.current = (sc.scrollTop + sc.clientHeight / 2) / sc.scrollHeight;
    setZoom(z);
  };
  const zoomStep = (d: 1 | -1) => {
    const next = d > 0 ? ZOOM_LEVELS.find((l) => l > pct + 0.5) : [...ZOOM_LEVELS].reverse().find((l) => l < pct - 0.5);
    if (next) zoomTo(next);
  };

  // Keep the middle of what you were looking at in the middle after a zoom.
  useLayoutEffect(() => {
    const sc = scrollRef.current;
    if (!sc || anchorRatio.current === null) return;
    sc.scrollTop = anchorRatio.current * sc.scrollHeight - sc.clientHeight / 2;
    sc.scrollLeft = (sc.scrollWidth - sc.clientWidth) / 2;
    anchorRatio.current = null;
  }, [pageWidth]);

  const syncPage = () => {
    const sc = scrollRef.current;
    if (!sc || !sc.clientHeight) return;
    const mid = sc.getBoundingClientRect().top + sc.clientHeight * 0.4;
    let p = 0;
    sc.querySelectorAll(".sg-page").forEach((pg, i) => {
      if (pg.getBoundingClientRect().top <= mid) p = i;
    });
    setPage(p);
  };
  const goPage = (i: number) => {
    const sc = scrollRef.current;
    const pg = sc?.querySelectorAll<HTMLElement>(".sg-page")[Math.max(0, Math.min(pageCount - 1, i))];
    if (!sc || !pg) return;
    const top = sc.scrollTop + pg.getBoundingClientRect().top - sc.getBoundingClientRect().top - 20;
    sc.scrollTo({ top, behavior: reducedMotion() ? "auto" : "smooth" });
  };

  function hideToolbar() {
    if (tbRef.current) tbRef.current.style.visibility = "hidden";
  }
  /**
   * The selected box's toolbar sits in the stage, outside the scrolling pages,
   * so it can flip above or below the box, stay inside the visible document and
   * never land on another box or on the floating controls.
   */
  function positionToolbar() {
    const tb = tbRef.current;
    const sc = scrollRef.current;
    const stage = stageRef.current;
    if (!tb || !sc || !stage) return;
    const boxEl = selected ? sc.querySelector<HTMLElement>(`[data-key="${selected}"]`) : null;
    if (!boxEl || drag.current || !sc.clientWidth) return hideToolbar();
    const s = sc.getBoundingClientRect();
    const view: Rect = { left: s.left, top: s.top, right: s.left + sc.clientWidth, bottom: s.top + sc.clientHeight };
    const clip = (r: Rect): Rect | null => {
      const c = { left: Math.max(r.left, view.left), top: Math.max(r.top, view.top), right: Math.min(r.right, view.right), bottom: Math.min(r.bottom, view.bottom) };
      return c.right > c.left && c.bottom > c.top ? c : null;
    };
    const obstacles = [
      ...[...sc.querySelectorAll<HTMLElement>(".sgb-box")].filter((b) => b !== boxEl).map((b) => clip(b.getBoundingClientRect())),
      ...[...stage.querySelectorAll<HTMLElement>(".sgb-float > *")].map((f) => f.getBoundingClientRect()),
    ].filter((r): r is Rect => !!r && r.right > r.left);
    const p = placeToolbar(boxEl.getBoundingClientRect(), { width: tb.offsetWidth, height: tb.offsetHeight }, view, obstacles);
    if (!p) return hideToolbar();
    const st = stage.getBoundingClientRect();
    tb.style.transform = `translate(${Math.round(p.left - st.left)}px, ${Math.round(p.top - st.top)}px)`;
    tb.style.visibility = "visible";
  }
  // After every render: a box moved, the zoom changed, a field was dropped.
  useLayoutEffect(() => {
    positionToolbar();
  });

  // What the native listeners below need from the latest render.
  const live = useRef({ tool, activeSigner, positionToolbar });
  live.current = { tool, activeSigner, positionToolbar };

  const step2 = !!(uploaded && file);
  useEffect(() => {
    const sc = scrollRef.current;
    if (!step2 || !sc) return;
    let raf = 0;
    const onScroll = () => {
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        syncPage();
        live.current.positionToolbar();
      });
    };
    const ro = new ResizeObserver(() => {
      if (sc.clientWidth) setViewW(sc.clientWidth);
      onScroll();
    });
    ro.observe(sc);
    // New pages arriving from pdf.js move everything under the first one.
    const mo = new MutationObserver(onScroll);
    mo.observe(sc, { childList: true, subtree: true });
    sc.addEventListener("scroll", onScroll, { passive: true });

    // A dashed preview of the next box under the mouse (never on touch).
    const ghost = document.createElement("div");
    ghost.className = "sgb-ghost";
    ghost.setAttribute("aria-hidden", "true");
    const hide = () => ghost.remove();
    const onMove = (e: PointerEvent) => {
      const t = e.target as HTMLElement;
      if (e.pointerType !== "mouse" || drag.current || !t.classList?.contains("sg-page")) return hide();
      const r = t.getBoundingClientRect();
      const { tool, activeSigner } = live.current;
      const b = dropBox(tool, 0, e.clientX - r.left, e.clientY - r.top, r);
      const st = boxStyle(b);
      ghost.style.cssText = `--c:${signerColor(activeSigner)};left:${st.left};top:${st.top};width:${st.width};height:${st.height}`;
      if (ghost.parentElement !== t) t.appendChild(ghost);
    };
    sc.addEventListener("pointermove", onMove);
    sc.addEventListener("pointerleave", hide);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      mo.disconnect();
      sc.removeEventListener("scroll", onScroll);
      sc.removeEventListener("pointermove", onMove);
      sc.removeEventListener("pointerleave", hide);
      hide();
    };
    // positionToolbar and syncPage read refs and the latest render through `live`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step2, desk]);

  /* ---- the checklist, shown on demand ---- */
  const revealed = useRef(0);
  useEffect(() => {
    // Once per click on Send (or on the footer reasons), never on a later tab change.
    if (!reveal || revealed.current === reveal) return;
    const setup = setupRef.current;
    if (!desk && setup && getComputedStyle(setup).display === "none") {
      setTab("setup");
      return; // the tab switch re-runs this effect through `tab`
    }
    const c = chkRef.current;
    if (!c) return;
    c.scrollIntoView({ block: "nearest", behavior: reducedMotion() ? "auto" : "smooth" });
    c.classList.remove("flash");
    void c.offsetWidth;
    c.classList.add("flash");
    c.focus({ preventScroll: true });
    revealed.current = reveal;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reveal, tab]);

  /* ---- keys: Escape peels one layer at a time ---- */
  const keys = useRef({ menu, selected, onClose, removeField });
  keys.current = { menu, selected, onClose, removeField };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const k = keys.current;
      if (e.key === "Escape") {
        // Nothing behind the builder reacts to this Escape.
        e.stopPropagation();
        if (k.menu) {
          k.menu.anchor.focus();
          return setMenu(null);
        }
        if (k.selected) return setSelected(null);
        return k.onClose();
      }
      if ((e.key === "Delete" || e.key === "Backspace") && k.selected && !k.menu) {
        if ((e.target as HTMLElement).closest?.("input,textarea,[contenteditable]")) return;
        e.preventDefault();
        k.removeField(k.selected);
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);

  /* ---- custom listboxes: Brand, Expires in, Placing for, Assign to ---- */
  const current = fields.find((f) => f.key === selected);
  const signerItems = (): MenuItem[] =>
    signers.map((s, i) => ({
      v: String(i),
      label: nameOf(i),
      node: (
        <>
          <span className="sgb-dot" style={cssVars({ "--c": signerColor(i) })} aria-hidden="true" />
          <span className="sgb-mi-t">
            <b>{nameOf(i)}</b>
            {s.name.trim() && s.email.trim() && <small>{s.email.trim()}</small>}
          </span>
        </>
      ),
    }));
  const menuSpec = (kind: MenuKind): { label: string; value: string; items: MenuItem[]; pick(v: string): void } => {
    if (kind === "brand")
      return {
        label: "Brand",
        value: clientId,
        items: [
          { v: "", label: "Not tied to a brand", node: <><span className="sgb-av-none" aria-hidden="true" /><span className="sgb-mi-t"><b>Not tied to a brand</b></span></> },
          ...clients.map((c, i) => ({ v: c.id, label: c.name, node: <><BrandAvatar client={c} index={i} size={desk ? 22 : 26} /><span className="sgb-mi-t"><b>{c.name}</b></span></> })),
        ],
        pick: setClientId,
      };
    if (kind === "expires")
      return {
        label: "Expires in",
        value: String(expiresInDays),
        items: EXPIRY_DAYS.map((d) => ({ v: String(d), label: `${d} days`, node: <span className="sgb-mi-t"><b>{d} days</b></span> })),
        pick: (v) => setExpiresInDays(Number(v)),
      };
    if (kind === "active")
      return {
        label: "Placing for",
        value: String(activeSigner),
        items: [
          ...signerItems(),
          ...(desk ? [] : [{ v: "edit", label: "Edit signers", sep: true, node: <><Ic n="i-users" /><span className="sgb-mi-t"><b>Edit signers</b></span></> }]),
        ],
        pick: (v) => {
          if (v !== "edit") return setActiveSigner(Number(v));
          setTab("setup");
          requestAnimationFrame(() => setupRef.current?.querySelector(".sgb-sgs")?.scrollIntoView({ block: "start" }));
        },
      };
    return {
      label: "Assign to",
      value: String(current?.signerIndex ?? ""),
      items: signerItems(),
      pick: (v) => current && patchField(current.key, { signerIndex: Number(v) }),
    };
  };
  const openMenu = (kind: MenuKind, anchor: HTMLElement) =>
    setMenu((m) => (m && m.anchor === anchor ? null : { kind, anchor }));
  const ddProps = (kind: MenuKind) => ({
    "aria-haspopup": "listbox" as const,
    "aria-expanded": menu?.kind === kind,
    onClick: (e: { stopPropagation(): void; currentTarget: HTMLElement }) => {
      e.stopPropagation();
      openMenu(kind, e.currentTarget);
    },
    onKeyDown: (e: ReactKeyboardEvent<HTMLElement>) => {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        setMenu({ kind, anchor: e.currentTarget });
      }
    },
  });

  /* ---------------- render pieces ---------------- */

  const closeBtn = (
    <button type="button" className="sgb-x" aria-label="Close" onClick={onClose}>
      <Ic n="i-x" />
    </button>
  );

  const head = (ttl: string, sub: string, doc?: string) => (
    <header className="sgb-h">
      <div className="sgb-row">
        <button type="button" className="sgb-cancel-top" onClick={onClose}>
          Cancel
        </button>
        <div className="sgb-row-t">
          <h2 className="sgb-ttl">{ttl}</h2>
          {doc !== undefined && <p className="sgb-doc">{doc}</p>}
        </div>
        <span />
      </div>
      <div className="sgb-wide">
        <div className="sgb-tt">
          <h2 className="sgb-ttl">{ttl}</h2>
          <p className="sgb-sub">{sub}</p>
        </div>
        {closeBtn}
      </div>
      {doc !== undefined && !desk && seg}
    </header>
  );

  /* ---- step 1: the picker, before a file is chosen ---- */
  if (!step2) {
    const choose = () => {
      if (!busy) fileRef.current?.click();
    };
    return createPortal(
      <div ref={rootRef} className={`sgb ${desk ? "is-desk" : "is-sheet"}`}>
        <div className="sgb-scrim" onClick={onClose} aria-hidden="true" />
        <section className="sgb-dlg pick" role="dialog" aria-modal="true" aria-label="Send a document for signature" data-testid="signature-builder">
          {head("Send for signature", "Upload the contract. You place the signature boxes next.")}
          <div className="sgb-pick-b">
            <p className="sgb-pick-sub">Upload the contract. You place the signature boxes next.</p>
            <button
              type="button"
              className={`sgb-drop${busy === "upload" ? " busy" : ""}${over ? " over" : ""}`}
              aria-busy={busy === "upload"}
              onClick={choose}
              onDragOver={(e) => {
                e.preventDefault();
                setOver(true);
              }}
              onDragLeave={() => setOver(false)}
              onDrop={(e) => {
                e.preventDefault();
                setOver(false);
                const f = e.dataTransfer.files[0];
                if (f && !busy) void pick(f);
              }}
            >
              <span className="sgb-drop-ic">
                <Ic n="i-upload" />
              </span>
              <b>{busy === "upload" ? "Reading the document…" : "Choose a PDF, or drop one here"}</b>
              <small>Up to 25 MB. The original is never altered; signatures go onto a copy.</small>
            </button>
            <input
              ref={fileRef}
              type="file"
              accept="application/pdf,.pdf"
              hidden
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void pick(f);
              }}
              data-testid="signature-builder.file"
            />
          </div>
        </section>
      </div>,
      document.body,
    );
  }

  const fieldsOf = (i: number) => fields.filter((f) => f.signerIndex === i).length;
  const countText = `${plural(fields.length, "field")} on ${plural(pageCount, "page")}`;

  const details = (
    <div className="sgb-stack">
      <div className="sgb-field">
        <label htmlFor="sg-title">Title</label>
        <input
          id="sg-title"
          className={`sgb-in${tried && !title.trim() ? " warn" : ""}`}
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          maxLength={200}
          autoComplete="off"
        />
      </div>
      <div className="sgb-field">
        <label htmlFor="sg-msg">Message to the signers</label>
        <textarea
          id="sg-msg"
          className="sgb-in"
          rows={2}
          value={message}
          maxLength={2000}
          placeholder="Optional. Goes in the email with their link."
          onChange={(e) => setMessage(e.target.value)}
        />
      </div>
    </div>
  );

  const signerCards = (
    <div className="sgb-sgs">
      {signers.map((s, i) => {
        const n = fieldsOf(i);
        const bad = tried && emailBad(i);
        return (
          <div
            key={i}
            className={`sgb-sg${i === activeSigner ? " on" : ""}`}
            style={cssVars({ "--c": signerColor(i) })}
            onClick={() => setActiveSigner(i)}
            data-testid={`signature-builder.signer-${i}`}
          >
            <div className="sgb-sg-r1">
              <span className="sgb-dot" aria-hidden="true" />
              <input
                className={`sgb-in${bad ? " warn" : ""}`}
                type="email"
                inputMode="email"
                autoComplete="off"
                spellCheck={false}
                placeholder="name@example.com"
                value={s.email}
                onChange={(e) => setSigner(i, { email: e.target.value })}
                aria-label={`Signer ${i + 1} email`}
                aria-invalid={bad}
                data-testid={`signature-builder.email-${i}`}
              />
              <span className={`sgb-n${tried && !n && fields.length ? " warn" : ""}`} title="Fields for this signer" data-testid={`signature-builder.count-${i}`}>
                {n}
                <span className="w"> field{n === 1 ? "" : "s"}</span>
              </span>
              {signers.length > 1 && (
                <button
                  type="button"
                  className="sgb-sg-rm"
                  aria-label={`Remove signer ${i + 1}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    removeSigner(i);
                  }}
                >
                  <Ic n="i-x" />
                </button>
              )}
            </div>
            <div className="sgb-sg-r2">
              <input
                className="sgb-in"
                placeholder="Name (optional)"
                value={s.name}
                onChange={(e) => setSigner(i, { name: e.target.value })}
                aria-label={`Signer ${i + 1} name`}
                autoComplete="off"
              />
              <div className="sgb-ord" title="Signers with the same number are asked together">
                <button type="button" aria-label={`Signer ${i + 1} earlier`} disabled={s.order <= 1} onClick={() => setSigner(i, { order: Math.max(1, s.order - 1) })}>
                  <Ic n="minus" />
                </button>
                <label>
                  <span aria-hidden="true">#</span>
                  <input
                    inputMode="numeric"
                    value={s.order}
                    onChange={(e) => setSigner(i, { order: Math.max(1, Number(e.target.value) || 1) })}
                    aria-label={`Signing order for signer ${i + 1}`}
                  />
                </label>
                <button type="button" aria-label={`Signer ${i + 1} later`} disabled={s.order >= 20} onClick={() => setSigner(i, { order: Math.min(20, s.order + 1) })}>
                  <Ic n="i-plus" />
                </button>
              </div>
            </div>
          </div>
        );
      })}
      <button type="button" className="sgb-add" onClick={addSigner} data-testid="signature-builder.add-signer">
        <Ic n="i-plus" />
        Add a signer
      </button>
      <p className="sgb-help">Signers with the same number are asked together.</p>
    </div>
  );

  const tools = (compact: boolean) => (
    <div className={`sgb-tools${compact ? " compact" : ""}`} role="group" aria-label="Field to place" style={cssVars({ "--c": signerColor(activeSigner) })}>
      {FIELD_TYPES.map((t) => (
        <button
          key={t.type}
          type="button"
          className={`sgb-tool${t.type === tool ? " on" : ""}`}
          aria-pressed={t.type === tool}
          title={t.hint}
          aria-label={t.label}
          onClick={() => setTool(t.type)}
          data-testid={`signature-builder.tool-${t.type}`}
        >
          <TypeIcon type={t.type} />
          <span>{compact ? SHORT[t.type] ?? t.label : t.label}</span>
        </button>
      ))}
    </div>
  );

  const brand = clients.find((c) => c.id === clientId);
  const settings = (
    <div className="sgb-set">
      <div className="sgb-field">
        <span className="sgb-flabel" id="sg-lb-brand">
          Brand
        </span>
        <button type="button" className="sgb-dd" aria-labelledby="sg-lb-brand sg-brand-v" data-testid="signature-builder.brand" {...ddProps("brand")}>
          <span className="sgb-dd-v" id="sg-brand-v">
            {brand ? <BrandAvatar client={brand} index={clients.indexOf(brand)} size={desk ? 22 : 26} /> : <span className="sgb-av-none" aria-hidden="true" />}
            <span className="t">{brand?.name ?? "Not tied to a brand"}</span>
          </span>
          <Ic n="i-chev" />
        </button>
      </div>
      <div className="sgb-field">
        <span className="sgb-flabel" id="sg-lb-exp">
          Expires in
        </span>
        <button type="button" className="sgb-dd" aria-labelledby="sg-lb-exp sg-exp-v" data-testid="signature-builder.expires" {...ddProps("expires")}>
          <span className="sgb-dd-v" id="sg-exp-v">
            <span className="t">{expiresInDays} days</span>
          </span>
          <Ic n="i-chev" />
        </button>
      </div>
    </div>
  );

  const checklist = tried ? (
    blocked ? (
      <div className="sgb-chk" ref={chkRef} tabIndex={-1} data-testid="signature-builder.blockers">
        <div className="sgb-chk-h">
          <Ic n="i-alert" />
          <b>Before you can send</b>
          <span className="sgb-chk-n">{blockers.length}</span>
        </div>
        <ul>
          {blockers.map((b) => (
            <li key={b}>{b}</li>
          ))}
        </ul>
      </div>
    ) : (
      <div className="sgb-chk ok" ref={chkRef} tabIndex={-1}>
        <Ic n="i-check-circle" />
        <b>Ready to send.</b>
      </div>
    )
  ) : null;

  const count = (
    <span className="sgb-count" data-testid="signature-builder.count">
      {countText}
    </span>
  );
  const sending = busy === "send";
  const footer = (
    <footer className="sgb-f">
      {tried && blocked ? (
        <button
          type="button"
          className="sgb-ft-l"
          onClick={() => setReveal((n) => n + 1)}
          aria-label={`${countText}. Before you can send: ${blockers.join(" ")}`}
          data-testid="signature-builder.why"
        >
          {count}
          <span className="sgb-why">
            <Ic n="i-alert" />
            {blockers.slice(0, 2).map((b, k) => (
              <span key={b} className={`t${k ? " t2" : ""}`}>
                {b}
              </span>
            ))}
            {blockers.length > 2 && <span className="more">and {blockers.length - 2} more</span>}
            {blockers.length > 1 && <span className="more m1">and {blockers.length - 1} more</span>}
          </span>
        </button>
      ) : (
        <div className="sgb-ft-l">
          {count}
          {!blocked && (
            <span className="sgb-ok">
              <Ic n="i-check-circle" />
              Ready to send
            </span>
          )}
        </div>
      )}
      <div className="sgb-ft-r">
        <button type="button" className="sgb-btn ghost sgb-cancel" onClick={onClose}>
          Cancel
        </button>
        <button
          type="button"
          className={`sgb-btn sgb-send${blocked ? "" : " pri"}`}
          disabled={busy !== null}
          onClick={trySend}
          data-testid="signature-builder.send"
        >
          {sending ? (
            <>
              <span className="sgb-spin" aria-hidden="true" />
              Sending…
            </>
          ) : (
            <>
              <Ic n="i-send" />
              Send for signature
            </>
          )}
        </button>
      </div>
    </footer>
  );

  const pill = (
    <button
      type="button"
      className="sgb-pill"
      style={cssVars({ "--c": signerColor(activeSigner) })}
      aria-label={`Placing for ${nameOf(activeSigner)}. Change signer`}
      data-testid="signature-builder.signer-pill"
      {...ddProps("active")}
    >
      <span className="sgb-dot" aria-hidden="true" />
      <span className="t">
        <small>{desk ? `Placing ${LABEL[tool]} for` : "Placing for"}</small>
        <b>{nameOf(activeSigner)}</b>
      </span>
      <Ic n="i-chev" />
    </button>
  );

  const pageText = (
    <span className="sgb-cp" aria-live="polite" data-testid="signature-builder.page">
      Page <b>{Math.min(page + 1, Math.max(pageCount, 1))}</b> of {pageCount}
    </span>
  );
  const zoomBtns = (
    <>
      <button type="button" className="sgb-cb" aria-label="Zoom out" disabled={pct <= ZOOM_LEVELS[0]!} onClick={() => zoomStep(-1)} data-testid="signature-builder.zoom-out">
        <Ic n="minus" />
      </button>
      {desk && (
        <span className="sgb-cz" aria-live="polite" data-testid="signature-builder.zoom-level">
          {pct}%
        </span>
      )}
      <button type="button" className="sgb-cb" aria-label="Zoom in" disabled={pct >= ZOOM_LEVELS[ZOOM_LEVELS.length - 1]!} onClick={() => zoomStep(1)} data-testid="signature-builder.zoom-in">
        <Ic n="i-plus" />
      </button>
      <button type="button" className={`sgb-cb fit${zoom === "fit" ? " on" : ""}`} aria-pressed={zoom === "fit"} aria-label="Fit width" onClick={() => zoomTo("fit")} data-testid="signature-builder.fit">
        <Ic n="i-expand" />
        {desk && <span>Fit width</span>}
      </button>
    </>
  );
  const controls = desk ? (
    <div className="sgb-ctl" role="toolbar" aria-label="Pages and zoom">
      <button type="button" className="sgb-cb" aria-label="Previous page" disabled={page <= 0} onClick={() => goPage(page - 1)}>
        <Ic n="i-chev-l" />
      </button>
      {pageText}
      <button type="button" className="sgb-cb" aria-label="Next page" disabled={page >= pageCount - 1} onClick={() => goPage(page + 1)}>
        <Ic n="i-chev-r" />
      </button>
      <span className="sgb-csep" aria-hidden="true" />
      {zoomBtns}
    </div>
  ) : (
    <div className="sgb-ctl" role="toolbar" aria-label="Zoom">
      {zoomBtns}
    </div>
  );

  const toolbar = current && (
    <div
      ref={tbRef}
      className="sgb-tb"
      role="toolbar"
      aria-label={`${fieldLabel(current)} for ${nameOf(current.signerIndex)}`}
      data-testid="signature-builder.toolbar"
      style={{ visibility: "hidden" }}
      onPointerDown={(e) => e.stopPropagation()}
    >
      <button
        type="button"
        className="sgb-tb-who"
        style={cssVars({ "--c": signerColor(current.signerIndex) })}
        aria-label={`Signer: ${nameOf(current.signerIndex)}. Re-assign`}
        data-testid="signature-builder.reassign"
        {...ddProps("reassign")}
      >
        <span className="sgb-dot" aria-hidden="true" />
        <span className="t">{nameOf(current.signerIndex)}</span>
        <Ic n="i-chev" />
      </button>
      <button
        type="button"
        className="sgb-tb-req"
        role="switch"
        aria-checked={current.required}
        aria-label="This field is required"
        onClick={() => patchField(current.key, { required: !current.required })}
        data-testid="signature-builder.required"
      >
        <span className="sgb-swt" aria-hidden="true" />
        Required
      </button>
      <button type="button" className="sgb-tb-del" aria-label="Remove this field" onClick={() => removeField(current.key)} data-testid="signature-builder.delete">
        <Ic n="i-trash" />
      </button>
    </div>
  );

  const loading = (
    <div className="sg-loading" aria-live="polite">
      <div className="sg-ghost" aria-hidden="true">
        <span style={{ width: "40%" }} />
        <span style={{ width: "85%" }} />
        <span style={{ width: "70%" }} />
        <span style={{ width: "78%" }} />
      </div>
      <p>Opening the document…</p>
    </div>
  );

  const stage = (
    <div className="sgb-stage" ref={stageRef} aria-label="Document">
      <div
        className="sgb-scroll sgb-scrolly"
        ref={scrollRef}
        onClick={(e) => {
          // A click on the dark stage, between or beside the pages, deselects.
          if (!(e.target as HTMLElement).closest(".sg-page") && selected) setSelected(null);
        }}
      >
        <div className="sgb-pages" ref={pagesRef} style={cssVars({ "--pw": pageWidth ? `${pageWidth}px` : "100%" })}>
          <Suspense fallback={loading}>
            <PdfPages
              bytes={file!.bytes}
              onPagePointer={addField}
              onError={(m) => toast.fail("Could not show the document", new Error(m))}
              overlay={(pg) => (
                <>
                  {fields
                    .filter((f) => f.page === pg)
                    .map((f) => {
                      const on = f.key === selected;
                      const label = `${fieldLabel(f)} for ${nameOf(f.signerIndex)}`;
                      return (
                        <div
                          key={f.key}
                          className={`sgb-box t-${f.type}${on ? " on" : ""}${f.required ? "" : " opt"}`}
                          style={{ ...boxStyle(f), ...cssVars({ "--c": signerColor(f.signerIndex) }) }}
                          data-key={f.key}
                          tabIndex={0}
                          role="button"
                          aria-pressed={on}
                          aria-label={`${label}, page ${pg + 1}`}
                          title={label}
                          data-testid={`signature-builder.box-${f.key}`}
                          onPointerDown={(e) => onBoxDown(e, f.key, "move")}
                          onPointerMove={onBoxMove}
                          onPointerUp={onBoxUp}
                          onPointerCancel={onBoxUp}
                          onKeyDown={(e) => {
                            if (e.key === "Enter" || e.key === " ") {
                              e.preventDefault();
                              setSelected(f.key);
                            }
                          }}
                        >
                          <span className="sgb-box-in">
                            <TypeIcon type={f.type} />
                            <span className="lbl">{fieldLabel(f)}</span>
                          </span>
                          <span
                            className="sgb-grip"
                            aria-hidden="true"
                            onPointerDown={(e) => onBoxDown(e, f.key, "resize")}
                            onPointerMove={onBoxMove}
                            onPointerUp={onBoxUp}
                            onPointerCancel={onBoxUp}
                          />
                        </div>
                      );
                    })}
                </>
              )}
            />
          </Suspense>
        </div>
      </div>
      <div className="sgb-float tl">{pill}</div>
      <div className="sgb-float tr">{controls}</div>
      {!desk && !fields.length && (
        <div className="sgb-hint-slot">
          <p className="sgb-hint">
            <Ic n="i-hand" />
            <span>Pick a signer, pick a field, then tap the page to drop it. Drag to move, drag the corner to resize.</span>
          </p>
        </div>
      )}
      {!desk && (
        <div className="sgb-strip">
          <span className="sgb-pi">
            {pageText}
            <span className="sgb-cz">&nbsp;· {pct}%</span>
          </span>
          {tools(true)}
        </div>
      )}
      {toolbar}
    </div>
  );

  const seg = (
    <div className="sgb-seg" role="tablist" aria-label="Builder views">
      <button type="button" role="tab" aria-selected={tab === "doc"} onClick={() => setTab("doc")} data-testid="signature-builder.tab-doc">
        Document<span className="sgb-sb">{fields.length}</span>
      </button>
      <button type="button" role="tab" aria-selected={tab === "setup"} onClick={() => setTab("setup")} data-testid="signature-builder.tab-setup">
        Setup
        {tried && blocked ? (
          <span className="sgb-sb warn" aria-label={`${blockers.length} to fix`}>
            {blockers.length}
          </span>
        ) : !blocked ? (
          <span className="sgb-sb ok" aria-label="ready">
            <Ic n="i-check" />
          </span>
        ) : null}
      </button>
    </div>
  );

  const menuEl = menu && <Listbox {...menuSpec(menu.kind)} anchor={menu.anchor} large={!desk} onClose={() => setMenu(null)} />;
  const sub = "Pick a signer, pick a field, then click the page to drop it. Drag to move, drag the corner to resize.";

  return createPortal(
    <div ref={rootRef} className={`sgb ${desk ? "is-desk" : "is-sheet"}`}>
      <div className="sgb-scrim" onClick={onClose} aria-hidden="true" />
      <section className="sgb-dlg place" role="dialog" aria-modal="true" aria-label={`Place fields on ${title}`} data-testid="signature-builder">
        {head("Place the fields", sub, title.trim() || "Untitled document")}
        {desk ? (
          <div className="sgb-body">
            {stage}
            <aside className="sgb-side sgb-scrolly" aria-label="Document settings">
              <section className="sgb-sec">
                <h3 className="sgb-lab">Details</h3>
                {details}
              </section>
              <section className="sgb-sec">
                <div className="sgb-sec-h">
                  <h3 className="sgb-lab">Signers</h3>
                  <span className="sgb-sec-m">{plural(signers.length, "signer")}</span>
                </div>
                {signerCards}
              </section>
              <section className="sgb-sec stick">
                <h3 className="sgb-lab">Field to place</h3>
                {tools(false)}
              </section>
              <section className="sgb-sec">
                <h3 className="sgb-lab">Settings</h3>
                {settings}
              </section>
              {checklist}
            </aside>
          </div>
        ) : (
          <div className="sgb-body">
            <div className={`sgb-panel doc${tab === "doc" ? " on" : ""}`} role="tabpanel" aria-label="Document">
              {stage}
            </div>
            <div ref={setupRef} className={`sgb-panel setup sgb-scrolly${tab === "setup" ? " on" : ""}`} role="tabpanel" aria-label="Setup">
              {checklist}
              <section className="sgb-sec">
                <h3 className="sgb-lab">Details</h3>
                {details}
              </section>
              <section className="sgb-sec">
                <div className="sgb-sec-h">
                  <h3 className="sgb-lab">Signers</h3>
                  <span className="sgb-sec-m">{plural(signers.length, "signer")}</span>
                </div>
                {signerCards}
              </section>
              <section className="sgb-sec">
                <h3 className="sgb-lab">Settings</h3>
                {settings}
              </section>
            </div>
          </div>
        )}
        {footer}
      </section>
      {menuEl}
    </div>,
    document.body,
  );
}

/**
 * A listbox popover for a trigger button: pointer and keyboard (arrows, Home,
 * End, Enter or Space picks, Escape closes and returns focus, Tab closes).
 * Rendered at the builder's root so the dialog's transform does not move it.
 */
function Listbox({
  label,
  value,
  items,
  pick,
  anchor,
  large,
  onClose,
}: {
  label: string;
  value: string;
  items: MenuItem[];
  pick(v: string): void;
  anchor: HTMLElement;
  large: boolean;
  onClose(): void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<CSSProperties | null>(null);

  useLayoutEffect(() => {
    const r = anchor.getBoundingClientRect();
    const w = Math.max(r.width, 240);
    const h = Math.min(items.length * (large ? 50 : 44) + 44, window.innerHeight * 0.6);
    const left = Math.max(8, Math.min(r.left, window.innerWidth - w - 8));
    setPos(
      r.bottom + h + 12 < window.innerHeight
        ? { left, width: w, top: r.bottom + 6, transformOrigin: "top left" }
        : { left, width: w, bottom: window.innerHeight - r.top + 6, transformOrigin: "bottom left" },
    );
  }, [anchor, items.length, large]);

  useEffect(() => {
    if (!pos) return;
    const el = ref.current;
    (el?.querySelector<HTMLElement>('[aria-selected="true"]') ?? el?.querySelector<HTMLElement>("[role=option]"))?.focus({ preventScroll: true });
  }, [pos]);

  useEffect(() => {
    const outside = (e: PointerEvent) => {
      const t = e.target as Node;
      if (!ref.current?.contains(t) && !anchor.contains(t)) onClose();
    };
    document.addEventListener("pointerdown", outside, true);
    return () => document.removeEventListener("pointerdown", outside, true);
  }, [anchor, onClose]);

  const onKey = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    const opts = [...(ref.current?.querySelectorAll<HTMLElement>("[role=option]") ?? [])];
    const i = opts.indexOf(document.activeElement as HTMLElement);
    const go = (n: number) => opts[(n + opts.length) % opts.length]?.focus();
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      go(i + (e.key === "ArrowDown" ? 1 : -1));
    } else if (e.key === "Home" || e.key === "End") {
      e.preventDefault();
      go(e.key === "Home" ? 0 : opts.length - 1);
    } else if (e.key === "Tab") onClose();
  };

  return (
    <div
      ref={ref}
      className={`sgb-menu${large ? " large" : ""}`}
      role="listbox"
      aria-label={label}
      data-testid="signature-builder.listbox"
      style={pos ?? { visibility: "hidden" }}
      onKeyDown={onKey}
    >
      <div className="sgb-menu-h" aria-hidden="true">
        {label}
      </div>
      {items.map((it) => (
        <div key={it.v} role="none">
          {it.sep && <div className="sgb-menu-sep" role="separator" />}
          <button
            type="button"
            role="option"
            aria-selected={it.v === value}
            className="sgb-mi"
            onClick={() => {
              onClose();
              anchor.focus({ preventScroll: true });
              pick(it.v);
            }}
          >
            {it.node}
            {it.v === value && <Ic n="i-check" />}
          </button>
        </div>
      ))}
    </div>
  );
}
