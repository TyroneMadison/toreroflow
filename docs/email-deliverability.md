# Email deliverability (L2, Torerone only)

Landing page emails (the file a lead asked for) and the Settings test email go
out through Resend, From the sender set in **Settings > Connected Accounts**,
Torerone's card. Everything here is Torerone only: other brands never see it
and every route answers 403 for them.

## The sender

| Field | Default | Notes |
|---|---|---|
| Sender email (landing pages) | `tyrone@torerone.com` | Must be on a domain verified in Resend |
| From name | `Tyrone Madison` | Shown as who the email is from. Empty means the default |
| Reply-To | empty | Empty means replies go to the sender address |

All three are read at send time by the worker (and the test email), so a change
applies to the next email. Saved per brand on `Client.senderEmail`,
`Client.senderName`, `Client.replyTo`.

## Sender health (SPF, DKIM, DMARC)

Under the sender fields: one row per check, pass or fail, with a plain reason
and the exact record to add when it fails. Checked live from DNS, cached five
minutes; **Recheck** asks again. Route: `GET /clients/:id/sender-health`
(`?refresh=1` skips the cache).

Resend sends from Amazon SES, so for the sender's domain (`torerone.com`):

| Check | Where | Passes when | Record to add if it fails |
|---|---|---|---|
| SPF | `send.torerone.com` TXT + MX | TXT has `v=spf1 ... include:amazonses.com` and an MX points at `feedback-smtp.<region>.amazonses.com` | TXT `v=spf1 include:amazonses.com ~all`; MX `10 feedback-smtp.us-east-1.amazonses.com` |
| DKIM | `resend._domainkey.torerone.com` TXT | It holds a public key (`p=...`) | The `p=` value Resend shows under Domains, torerone.com |
| DMARC | `_dmarc.torerone.com` TXT | `v=DMARC1` with a policy (`p=none`, `quarantine` or `reject`) | `v=DMARC1; p=none;` |

On 2026-12-02 all three pass for torerone.com (DMARC is `p=none`, monitoring
only; raise it to `quarantine` once reports look clean). The production Resend
key is send-only, so Resend's own domain status cannot be read; the panel says
so instead of guessing.

## Send test email

Beside the sender: a recipient field (default `tye@mail.grokbot.com`, a
different domain from the sender) and **Send test**. It goes through the same
send path as lead emails (`sendEmail` in `packages/db/src/outbound.ts`), with
the saved sender, From name and Reply-To, and shows Resend's message id and
whether Resend accepted it. Five an hour per brand. Route:
`POST /clients/:id/sender-email/test` (`{ "to": "..." }`, optional);
`GET /clients/:id/sender-email/tests` lists the latest five (`?refresh=1` asks
Resend's status API about the newest; a send-only key cannot, and says so).

Every send is logged as an `EmailSend` row (kind `test` or `lead_file`) with
Resend's id, so delivery can be filled in later.

## Delivered, bounced, opened: the Resend webhook (Tyrone's step)

Delivery reports come from a Resend webhook. Until it is set up the endpoint
answers 503 (dark launch) and the screens say delivery is unknown; sending is
not affected.

1. Resend dashboard > **Webhooks** > **Add endpoint**.
2. URL: `https://api.torerone.com/webhooks/resend`
3. Events: `email.delivered`, `email.bounced`, `email.complained`,
   `email.delivery_delayed`, `email.opened`, `email.clicked`, `email.failed`.
4. Save, open the endpoint, copy its **Signing secret** (`whsec_...`).
5. On the server, add it to `/opt/toreroflow/infra/.env` as
   `RESEND_WEBHOOK_SECRET=whsec_...` (keep the file `chmod 600`), then
   `sudo touch /opt/toreroflow/deploy/request` to redeploy.
6. Optional, for opens: Resend > Domains > torerone.com > enable open tracking.

Each event is checked against the Svix signature (five minute window). It sets
the test email's delivery in Settings and, for a lead email, the lead's email
delivery (and opened time). A spam complaint unsubscribes that address.

## Every lead email

- **From** `"<From name>" <sender>`, **Reply-To** when set.
- A visible **Unsubscribe** link in the footer, and the headers
  `List-Unsubscribe: <https://api.torerone.com/public/unsubscribe?t=...>, <mailto:<reply-to or sender>?subject=unsubscribe>`
  (the mailto only when that address's domain has an MX record) and
  `List-Unsubscribe-Post: List-Unsubscribe=One-Click` (RFC 8058).
  Mailto requests land in that mailbox and are handled by hand; Gmail and
  Yahoo use the one-click link.
- The download button is the tracked verify link
  (`/public/leads/verify?t=...`): the first click marks the lead **Verified**,
  then opens the file. Small files are also attached.
- A plain-text part next to the HTML.

## Unsubscribe

`GET /public/unsubscribe?t=<token>` shows a page with one button (opening the
link changes nothing, so mail scanners cannot unsubscribe anyone);
`POST` (the button, or a mail client's one-click) marks every lead of that
brand with that address unsubscribed. The file someone asks for again on
torerone.com still arrives (it is transactional); anything else
(`leadMaySend(lead, "marketing")`) skips unsubscribed leads. Leads shows
**Unsubscribed**.

Tokens are `<leadId>.<signature>` (HMAC with the server's JWT secret, one per
purpose: a verify token cannot unsubscribe and the other way round). They never
expire, so an old email's unsubscribe link keeps working.

## Leads: one per page and email, every submit a touch

A lead is unique per (landing page, lower-cased trimmed email). A repeat
submit sends the file again, adds a `LeadTouch` (time, slug, utm fields, kw,
platform, heard about, a 16 character hash of the user agent, never the raw
string), bumps `touchCount` and `lastTouchAt`, and never changes the first
touch's attribution (the utm, keyword, platform and heard-about columns on the
lead). Per page rather than per brand, because a lead row belongs to one video
(its keyword, file and email status). The L2 migration lower-cased existing
emails and merged duplicates, keeping the earliest row as the first touch and
every old row as a touch.
