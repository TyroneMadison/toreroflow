import { useCallback, useEffect, useState } from "react";
import { DEFAULT_SENDER_EMAIL, DEFAULT_SENDER_NAME, TEST_EMAIL_DEFAULT_TO } from "@toreroflow/core";
import { api, type ClientSummary } from "../../lib/api";
import { deliveryLabel, showLanding } from "../../lib/landing";
import { useIsPhone } from "../../lib/phone";
import { useToast } from "../Toasts";
import "./landing.css";

/**
 * Settings > Connected Accounts, Torerone's card only (K1, L2): who landing
 * page emails come from. The sender address (default tyrone@torerone.com),
 * the From name (default Tyrone Madison) and the Reply-To (empty means the
 * sender). The worker reads all three at send time, so a change applies to
 * the next email. Each field saves on blur or Enter like the contact fields
 * beside it. Under them: the sender domain's SPF, DKIM and DMARC (pass or fail
 * with the record to add, Recheck) and a test email through the real send path.
 */

interface SenderView {
  senderEmail: string;
  senderName: string;
  senderNameIsDefault?: boolean;
  replyTo: string;
  emailConfigured: boolean;
}
interface HealthRow {
  key: string;
  label: string;
  ok: boolean;
  reason: string;
  fix: { host: string; type: string; value: string } | null;
}
interface Health {
  domain: string;
  checkedAt: string;
  rows: HealthRow[];
  allOk: boolean;
  provider: { name: string; domainStatus: string | null; note: string | null };
}
interface TestSend {
  id: string;
  to: string;
  status: string;
  error: string | null;
  providerId: string | null;
  delivery: string | null;
  createdAt: string;
}

type Field = "senderEmail" | "senderName" | "replyTo";
const LABEL: Record<Field, string> = { senderEmail: "Sender email (landing pages)", senderName: "From name", replyTo: "Reply-To" };
const BAD: Record<Field, string> = {
  senderEmail: "Enter a valid email, like tyrone@torerone.com.",
  senderName: "Letters, spaces and simple punctuation, up to 80 characters.",
  replyTo: "Enter a valid email, or leave it empty to use the sender.",
};

export default function SenderEmail({ client }: { client: ClientSummary }) {
  const toast = useToast();
  const isPhone = useIsPhone();
  const on = showLanding(client);
  const [values, setValues] = useState<Record<Field, string>>({ senderEmail: "", senderName: "", replyTo: "" });
  const [saved, setSaved] = useState<Record<Field, string> | null>(null);
  const [configured, setConfigured] = useState(true);
  const [state, setState] = useState<{ field: Field; s: "saving" | "saved" | "bad" } | null>(null);

  const apply = (r: SenderView) => {
    const v = { senderEmail: r.senderEmail, senderName: r.senderNameIsDefault ? "" : r.senderName, replyTo: r.replyTo ?? "" };
    setValues(v);
    setSaved(v);
    setConfigured(r.emailConfigured);
  };
  useEffect(() => {
    if (!on) return;
    api
      .get<SenderView>(`/clients/${client.id}/sender-email`)
      .then(apply)
      .catch(() => {
        const v = { senderEmail: DEFAULT_SENDER_EMAIL, senderName: "", replyTo: "" };
        setValues(v);
        setSaved(v);
      });
  }, [on, client.id]);
  if (!on) return null;

  const save = async (field: Field) => {
    const v = field === "senderName" ? values[field].trim() : values[field].trim().toLowerCase();
    if (saved && v === saved[field]) return;
    setState({ field, s: "saving" });
    try {
      apply(await api.put<SenderView>(`/clients/${client.id}/sender-email`, { [field]: v }));
      setState({ field, s: "saved" });
    } catch (err) {
      setState({ field, s: "bad" });
      toast.fail(`Could not save the ${LABEL[field].replace(" (landing pages)", "").toLowerCase()}`, err);
    }
  };

  const note = !configured ? "Email is not set up on the server yet (RESEND_API_KEY), so nothing sends." : "Landing page emails go out from this address. It must be on a domain verified in Resend.";
  const hint: Record<Field, string> = {
    senderEmail: note,
    senderName: `Shown as who the email is from. Empty means ${DEFAULT_SENDER_NAME}.`,
    replyTo: `Where replies go. Empty means the sender address (${values.senderEmail || DEFAULT_SENDER_EMAIL}).`,
  };
  const field = (f: Field, extra: { type: string; placeholder: string; testid: string }) => {
    const id = `st-${client.id}-${f}`;
    const st = state?.field === f ? state.s : null;
    const tag = st === "saving" ? " saving..." : st === "saved" ? " saved" : "";
    const input = (
      <input
        id={id}
        className={isPhone ? "mb-input" : "field-in"}
        type={extra.type}
        autoComplete="off"
        value={values[f]}
        placeholder={extra.placeholder}
        maxLength={f === "senderName" ? 80 : 254}
        aria-invalid={st === "bad"}
        aria-describedby={`${id}-note`}
        onChange={(e) => {
          const val = e.target.value;
          setValues((x) => ({ ...x, [f]: val }));
          if (state?.field === f && state.s !== "saving") setState(null);
        }}
        onBlur={() => void save(f)}
        onKeyDown={(e) => {
          if (e.key === "Enter") e.currentTarget.blur();
        }}
        data-testid={extra.testid}
      />
    );
    const text = st === "bad" ? BAD[f] : hint[f];
    return isPhone ? (
      <div className="mb-field" data-testid={`${extra.testid}.field`} key={f}>
        <label className="mb-flab st-flab" htmlFor={id}>
          {LABEL[f]}
          {tag && <i>{tag}</i>}
        </label>
        {input}
        <small id={`${id}-note`} className="mb-hint">
          {text}
        </small>
      </div>
    ) : (
      <label className="cfield lp-sender" htmlFor={id} data-testid={`${extra.testid}.field`} key={f}>
        <span className="lab">
          {LABEL[f]}
          {tag && <i>{tag}</i>}
        </span>
        {input}
        <small id={`${id}-note`} className="lp-sendnote">
          {text}
        </small>
      </label>
    );
  };

  return (
    <>
      {field("senderEmail", { type: "email", placeholder: DEFAULT_SENDER_EMAIL, testid: "settings.sender-email" })}
      {field("senderName", { type: "text", placeholder: DEFAULT_SENDER_NAME, testid: "settings.sender-name" })}
      {field("replyTo", { type: "email", placeholder: "Same as the sender", testid: "settings.reply-to" })}
      <SenderHealth clientId={client.id} phone={isPhone} sender={saved?.senderEmail ?? ""} />
      <TestEmail clientId={client.id} phone={isPhone} />
    </>
  );
}

/** SPF, DKIM and DMARC for the sender's domain: a row each, pass or fail, the record to add, Recheck. */
function SenderHealth({ clientId, phone, sender }: { clientId: string; phone: boolean; sender: string }) {
  const [h, setH] = useState<Health | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const load = useCallback(
    async (refresh: boolean) => {
      setBusy(true);
      try {
        setH(await api.get<Health>(`/clients/${clientId}/sender-health${refresh ? "?refresh=1" : ""}`));
        setFailed(false);
      } catch {
        setFailed(true);
      } finally {
        setBusy(false);
      }
    },
    [clientId],
  );
  // Again whenever the saved sender changes domain.
  useEffect(() => {
    if (sender) void load(false);
  }, [load, sender]);

  return (
    <section className={`lp-health${phone ? " ph" : ""}`} aria-label="Sender health" data-testid="settings.sender-health">
      <div className="lp-hhead">
        <span className={phone ? "mb-flab" : "lab"}>Sender health{h ? `: ${h.domain}` : ""}</span>
        <button type="button" className={phone ? "mb-btn lp-recheck" : "btn ghost lp-recheck"} disabled={busy} onClick={() => void load(true)} data-testid="settings.sender-health.recheck">
          {busy ? "Checking..." : "Recheck"}
        </button>
      </div>
      {failed ? (
        <p className="lp-hnote">Could not check the sender domain. Try Recheck.</p>
      ) : !h ? (
        <p className="lp-hnote">Checking SPF, DKIM and DMARC...</p>
      ) : (
        <>
          <ul className="lp-hrows">
            {h.rows.map((r) => (
              <li key={r.key} className={`lp-hrow ${r.ok ? "ok" : "bad"}`} data-testid={`settings.sender-health.${r.key}`}>
                <span className={`lp-hpill ${r.ok ? "ok" : "bad"}`}>{r.ok ? "Pass" : "Fail"}</span>
                <div className="lp-hbody">
                  <b>{r.label}</b>
                  <p>{r.reason}</p>
                  {r.fix && (
                    <p className="lp-hfix">
                      Add this {r.fix.type} record at your DNS host: <code>{r.fix.host}</code> <code>{r.fix.value}</code>
                    </p>
                  )}
                </div>
              </li>
            ))}
          </ul>
          <p className="lp-hnote">
            {h.provider.domainStatus ? `Resend says ${h.domain} is ${h.provider.domainStatus}. ` : ""}
            {h.provider.note ? `${h.provider.note} ` : ""}Checked {new Date(h.checkedAt).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" })}.
          </p>
        </>
      )}
    </section>
  );
}

/** Send a test email through the real send path; show Resend's id and what it said. Five an hour. */
function TestEmail({ clientId, phone }: { clientId: string; phone: boolean }) {
  const toast = useToast();
  const [to, setTo] = useState(TEST_EMAIL_DEFAULT_TO);
  const [busy, setBusy] = useState(false);
  const [last, setLast] = useState<TestSend | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [webhook, setWebhook] = useState(false);
  const refresh = useCallback(
    async (ask: boolean) => {
      try {
        const r = await api.get<{ sends: TestSend[]; note: string | null; webhook: boolean }>(`/clients/${clientId}/sender-email/tests${ask ? "?refresh=1" : ""}`);
        setLast(r.sends[0] ?? null);
        setNote(r.note);
        setWebhook(r.webhook);
      } catch {
        /* the list is a nicety; the send answer already shows */
      }
    },
    [clientId],
  );
  useEffect(() => {
    void refresh(false);
  }, [refresh]);

  const send = async () => {
    setBusy(true);
    try {
      const r = await api.post<{ send: TestSend }>(`/clients/${clientId}/sender-email/test`, { to: to.trim() });
      setLast(r.send);
      setNote(null);
      if (r.send.status === "accepted") toast.success(`Test email accepted by Resend for ${r.send.to}.`);
      else toast.error(`Resend did not accept it: ${r.send.error ?? r.send.status}`);
    } catch (err) {
      toast.fail("Could not send the test email", err);
    } finally {
      setBusy(false);
    }
  };

  const id = `st-${clientId}-test-to`;
  const status = !last
    ? null
    : last.status === "accepted"
      ? `Accepted by Resend, id ${last.providerId ?? "unknown"}. ${deliveryLabel(last.delivery) ? `Delivery: ${deliveryLabel(last.delivery)}.` : webhook ? "Waiting for the delivery report." : "Delivery reports need the Resend webhook (see docs/email-deliverability.md)."}`
      : last.status === "not_configured"
        ? "Not sent: email is not set up on the server (RESEND_API_KEY)."
        : `Failed: ${last.error ?? "Resend did not accept it"}`;
  return (
    <section className={`lp-test${phone ? " ph" : ""}`} aria-label="Send test email" data-testid="settings.test-email">
      <label className={phone ? "mb-flab" : "lab"} htmlFor={id}>
        Send test email
      </label>
      <div className="lp-testrow">
        <input id={id} className={phone ? "mb-input" : "field-in"} type="email" autoComplete="off" value={to} maxLength={254} onChange={(e) => setTo(e.target.value)} data-testid="settings.test-email.to" />
        <button type="button" className={phone ? "mb-btn pri" : "btn pri"} disabled={busy || !to.trim()} onClick={() => void send()} data-testid="settings.test-email.send">
          {busy ? "Sending..." : "Send test"}
        </button>
      </div>
      {status && (
        <p className={`lp-hnote${last?.status === "accepted" ? "" : " warn"}`} aria-live="polite" data-testid="settings.test-email.status">
          {status}{" "}
          {last?.status === "accepted" && !["delivered", "bounced", "complained"].includes(last.delivery ?? "") && (
            <button type="button" className="lp-check" onClick={() => void refresh(true)} data-testid="settings.test-email.check">
              Check status
            </button>
          )}
        </p>
      )}
      {note && <p className="lp-hnote">{note}</p>}
      <small className={phone ? "mb-hint" : "lp-sendnote"}>Uses the sender, From name and Reply-To above. At most five an hour.</small>
    </section>
  );
}
