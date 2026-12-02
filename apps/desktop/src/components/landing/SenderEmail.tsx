import { useEffect, useState } from "react";
import { DEFAULT_SENDER_EMAIL } from "@toreroflow/core";
import { api, type ClientSummary } from "../../lib/api";
import { showLanding } from "../../lib/landing";
import { useIsPhone } from "../../lib/phone";
import { useToast } from "../Toasts";

/**
 * Settings > Connected Accounts, Torerone's card only (K1): the address every
 * landing page email goes out from. Default tyrone@torerone.com. The worker
 * reads it at send time, so a change applies to the next email. Saved on blur
 * or Enter like the contact fields beside it.
 */
export default function SenderEmail({ client }: { client: ClientSummary }) {
  const toast = useToast();
  const isPhone = useIsPhone();
  const on = showLanding(client);
  const [value, setValue] = useState("");
  const [saved, setSaved] = useState<string | null>(null);
  const [configured, setConfigured] = useState(true);
  const [state, setState] = useState<"idle" | "saving" | "saved" | "bad">("idle");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!on) return;
    api
      .get<{ senderEmail: string; emailConfigured: boolean }>(`/clients/${client.id}/sender-email`)
      .then((r) => {
        setValue(r.senderEmail);
        setSaved(r.senderEmail);
        setConfigured(r.emailConfigured);
      })
      .catch(() => {
        setValue(DEFAULT_SENDER_EMAIL);
        setSaved(DEFAULT_SENDER_EMAIL);
      });
  }, [on, client.id]);
  if (!on) return null;

  const save = async () => {
    const v = value.trim().toLowerCase();
    if (v === saved) return;
    setState("saving");
    setError(null);
    try {
      const r = await api.put<{ senderEmail: string }>(`/clients/${client.id}/sender-email`, { senderEmail: v });
      setSaved(r.senderEmail);
      setValue(r.senderEmail);
      setState("saved");
    } catch (err) {
      setState("bad");
      setError("Enter a valid email, like tyrone@torerone.com.");
      toast.fail("Could not save the sender email", err);
    }
  };

  const id = `st-${client.id}-sender`;
  const note = !configured ? "Email is not set up on the server yet (RESEND_API_KEY), so nothing sends." : "Landing page emails go out from this address. It must be on a domain verified in Resend.";
  const input = (
    <input
      id={id}
      className={isPhone ? "mb-input" : "field-in"}
      type="email"
      autoComplete="off"
      value={value}
      placeholder={DEFAULT_SENDER_EMAIL}
      aria-invalid={state === "bad"}
      aria-describedby={`${id}-note`}
      onChange={(e) => {
        setValue(e.target.value);
        if (state !== "saving") setState("idle");
      }}
      onBlur={() => void save()}
      onKeyDown={(e) => {
        if (e.key === "Enter") e.currentTarget.blur();
      }}
      data-testid="settings.sender-email"
    />
  );
  const tag = state === "saving" ? " saving..." : state === "saved" ? " saved" : "";

  if (isPhone)
    return (
      <div className="mb-field" data-testid="settings.sender-email.field">
        <label className="mb-flab st-flab" htmlFor={id}>
          Sender email (landing pages)
          {tag && <i>{tag}</i>}
        </label>
        {input}
        <small id={`${id}-note`} className="mb-hint">
          {error ?? note}
        </small>
      </div>
    );
  return (
    <label className="cfield lp-sender" htmlFor={id} data-testid="settings.sender-email.field">
      <span className="lab">
        Sender email (landing pages)
        {tag && <i>{tag}</i>}
      </span>
      {input}
      <small id={`${id}-note`} className="lp-sendnote">
        {error ?? note}
      </small>
    </label>
  );
}
