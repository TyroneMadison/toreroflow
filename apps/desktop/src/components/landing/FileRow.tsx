import { useRef, useState } from "react";
import { LANDING_FILE_HINT, LANDING_FILE_MAX_BYTES, LANDING_FILE_TYPES } from "@toreroflow/core";
import { api } from "../../lib/api";
import type { LandingPage } from "../../lib/landing";
import { useToast } from "../Toasts";
import "./landing.css";

/**
 * The per-video file row (K1): the one download a landing page emails to
 * every lead. Attach, replace or remove, through the same storage every other
 * upload uses. Read-only for viewers. Mockup: "ATTACHED PER-VIDEO FILE
 * (EMAILED ON SUBMIT)" with the file name and "Attached (2.4 MB)".
 */
export default function FileRow({ clientId, page, viewer, onChange }: { clientId: string; page: LandingPage; viewer: boolean; onChange(page: LandingPage): void }) {
  const toast = useToast();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState<"up" | "rm" | null>(null);
  const accept = Object.keys(LANDING_FILE_TYPES).join(",");

  const attach = async (f: File) => {
    if (f.size > LANDING_FILE_MAX_BYTES) return toast.fail("That file is too big", new Error(`up to ${Math.round(LANDING_FILE_MAX_BYTES / 1024 / 1024)} MB`));
    if (!LANDING_FILE_TYPES[f.type]) return toast.fail("That file type is not allowed", new Error(LANDING_FILE_HINT));
    setBusy("up");
    try {
      const form = new FormData();
      form.append("file", f, f.name);
      const r = await api.putForm<{ page: LandingPage }>(`/clients/${clientId}/landing-pages/${page.id}/file`, form);
      onChange(r.page);
      toast.success(page.file ? "File replaced." : "File attached.");
    } catch (err) {
      toast.fail("Could not attach the file", err);
    } finally {
      setBusy(null);
    }
  };
  const remove = async () => {
    setBusy("rm");
    try {
      const r = await api.del<{ page: LandingPage }>(`/clients/${clientId}/landing-pages/${page.id}/file`);
      onChange(r.page);
    } catch (err) {
      toast.fail("Could not remove the file", err);
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="lp-file" data-testid={`landing.file.${page.id}`}>
      <span className="lp-flab">Attached per-video file (emailed on submit)</span>
      <div className={`lp-frow${page.file ? " has" : ""}`}>
        {page.file ? (
          <>
            <b className="lp-fname" title={page.file.name}>
              {page.file.name}
            </b>
            <span className="lp-fok">Attached{page.file.sizeLabel ? ` (${page.file.sizeLabel})` : ""}</span>
          </>
        ) : (
          <span className="lp-fnone">No file yet. Leads get the form link only until one is attached.</span>
        )}
      </div>
      {!viewer && (
        <div className="lp-facts">
          <button type="button" className="ibx-btn ghost" disabled={!!busy} onClick={() => input.current?.click()} data-testid={`landing.file.${page.id}.attach`}>
            {busy === "up" ? "Uploading..." : page.file ? "Replace" : "Attach file"}
          </button>
          {page.file && (
            <button type="button" className="ibx-btn ghost" disabled={!!busy} onClick={() => void remove()} data-testid={`landing.file.${page.id}.remove`}>
              {busy === "rm" ? "Removing..." : "Remove"}
            </button>
          )}
          <input
            ref={input}
            type="file"
            accept={accept}
            hidden
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void attach(f);
              e.target.value = "";
            }}
          />
        </div>
      )}
    </div>
  );
}
