import { useState, type ReactNode } from "react";
import { useToast } from "../Toasts";

/*
 * Phone parts for the Knowledge base and Workflows pages (mobile pass): a
 * minus and plus stepper, and delete with Undo. Phone markup only.
 */

/** Minus, the number and plus. `children` replaces the number, for one that can also be typed. */
export function Stepper({
  value,
  min,
  max,
  label,
  onChange,
  children,
}: {
  value: number;
  min: number;
  max: number;
  label: string;
  onChange(n: number): void;
  children?: ReactNode;
}) {
  return (
    <div className="fl-stepper" role="group" aria-label={label}>
      <button type="button" aria-label={`Fewer ${label.toLowerCase()}`} disabled={value <= min} onClick={() => onChange(Math.max(min, value - 1))}>
        &minus;
      </button>
      {children ?? (
        <output className="fl-num" aria-live="polite">
          {value}
        </output>
      )}
      <button type="button" aria-label={`More ${label.toLowerCase()}`} disabled={value >= max} onClick={() => onChange(Math.min(max, value + 1))}>
        +
      </button>
    </div>
  );
}

/**
 * Delete with Undo: the row goes at once and the delete runs once the toast
 * is gone, unless Undo brings it back. `remove` throws on failure (after its
 * own toast), which brings the row back too.
 */
export function useSoftDelete(remove: (id: string) => Promise<void>) {
  const toast = useToast();
  const [hidden, setHidden] = useState<ReadonlySet<string>>(new Set());
  const back = (id: string) =>
    setHidden((h) => {
      const n = new Set(h);
      n.delete(id);
      return n;
    });
  const del = (id: string, name: string) => {
    setHidden((h) => new Set(h).add(id));
    const t = window.setTimeout(() => void remove(id).catch(() => back(id)), 4000);
    toast.success(`Deleted ${name}.`, {
      label: "Undo",
      run: () => {
        window.clearTimeout(t);
        back(id);
      },
    });
  };
  return { hidden, del };
}

/** The red tile a swiped row slides off to show. */
export function SwipeDel() {
  return (
    <span className="fl-swdel" aria-hidden="true">
      <svg viewBox="0 0 24 24">
        <use href="#i-trash" />
      </svg>
      Delete
    </span>
  );
}
