import { useCallback, useEffect, useState } from "react";
import { api, type ClientSummary } from "../../lib/api";
import { leadsPath, showLanding, type LandingPage } from "../../lib/landing";
import { navigatePath } from "../../lib/routes";
import type { VideoTriggerExtrasContext } from "../automations/VideoTriggers";
import { useToast } from "../Toasts";
import FileRow from "./FileRow";
import "./landing.css";

/**
 * K1's pieces inside J1's keyword entry (VideoTriggers `extras`, under the
 * message, approved mockup v2 Step 2): the video's per-video file row
 * (attach, replace, remove), its leads count, and "Create landing page" when
 * the video has none yet, after which the entry shows the form link and Copy.
 * Torerone only, like the entry itself.
 */
export default function LandingExtras({ client, ctx, phone, viewer }: { client: ClientSummary; ctx: VideoTriggerExtrasContext; phone: boolean; viewer: boolean }) {
  const toast = useToast();
  const [page, setPage] = useState<LandingPage | null | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const on = showLanding(client);

  const load = useCallback(async () => {
    try {
      const r = await api.get<{ pages: LandingPage[] }>(`/clients/${client.id}/landing-pages`);
      setPage(r.pages.find((p) => p.calendarPostId === ctx.postId) ?? null);
    } catch {
      setPage(null);
    }
  }, [client.id, ctx.postId]);
  useEffect(() => {
    if (on) void load();
  }, [on, load, ctx.formLink]);
  if (!on || page === undefined) return null;

  const create = async () => {
    setBusy(true);
    try {
      const r = await api.post<{ page: LandingPage }>(`/clients/${client.id}/landing-pages`, { postId: ctx.postId });
      setPage(r.page);
      ctx.reload();
      toast.success("Landing page made. Its form link is ready to copy.");
    } catch (err) {
      toast.fail("Could not make the landing page", err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className={`au-field lp-extras${phone ? " ph" : ""}`} data-testid="landing.extras">
      {page ? (
        <>
          <FileRow clientId={client.id} page={page} viewer={viewer} onChange={setPage} />
          <a className="au-lnk lp-leadscount" href={leadsPath(page.id)} onClick={(e) => (e.preventDefault(), navigatePath(leadsPath(page.id)))} data-testid="landing.extras.leads">
            {page.leads} {page.leads === 1 ? "lead" : "leads"} from this video's form
          </a>
          {!page.enabled && <p className="au-help warn">This landing page is turned off: its form link answers "not available". Turn it on in Landing pages below.</p>}
        </>
      ) : (
        <>
          <span className="flab">Landing page</span>
          <p className="au-help">No torerone.com form for this video yet. Make one to get its link, attach a file and collect leads.</p>
          {!viewer && (
            <button type="button" className={phone ? "mb-btn" : "ibx-btn"} disabled={busy} onClick={() => void create()} data-testid="landing.extras.create">
              {busy ? "Making..." : "Create landing page"}
            </button>
          )}
        </>
      )}
    </div>
  );
}
