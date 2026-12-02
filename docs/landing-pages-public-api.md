# Landing pages: public API for torerone.com

Per-video landing pages (K1, L2, Torerone only). The page people see is built
on torerone.com (the hero-app site) at `https://torerone.com/v/<slug>`.
Toreroflow serves only JSON, from `https://api.torerone.com`. This is the whole
contract. L2 only added fields and accepted values: a page built for K1 keeps
working unchanged.

## Links

A keyword DM, a public reply and the Copy buttons in Toreroflow link to:

```
https://torerone.com/v/<slug>?kw=<KEYWORD>&utm_source=<platform>&utm_medium=<dm|comment>&utm_campaign=<slug>&utm_content=<KEYWORD>
```

- `utm_source` is the platform: `youtube`, `instagram`, `tiktok`, `x` or `linkedin`
  (LinkedIn only for a link pasted into a post; there is no LinkedIn keyword rule).
- `utm_medium` is `dm` for a private message (Instagram, X) and `comment` for a
  public reply or a post (TikTok, YouTube, LinkedIn).
- `utm_campaign` is the slug; `utm_content` is the keyword (L2), left out when
  there is no keyword. `kw` stays for the page's "Commented "GUIDE"" line.
- The base is `LANDING_PAGE_BASE_URL` on the server (default `https://torerone.com`).
  It is never `api.torerone.com`.
- Pass every query parameter through to the submit call below.

## GET /public/landing-pages/:slug

No auth. `:slug` is lower-case letters, digits and dashes, at most 80 characters.

**200**

```json
{
  "slug": "how-i-run-a-50-video-system",
  "title": "How I Run a 50-Video System",
  "thumbnailUrl": "https://api.torerone.com/files/<key>?e=<expiry>&s=<signature>",
  "video": {
    "calendarPostId": "cm...",
    "platforms": ["instagram", "youtube"],
    "publishedAt": "2026-12-03T12:00:00.000Z"
  },
  "keyword": "SYSTEM",
  "form": {
    "fields": ["firstName", "lastName", "email", "heardAbout"],
    "heardAboutOptions": ["YouTube", "LinkedIn", "Instagram", "TikTok", "X", "Friend", "Other"]
  },
  "hasFile": true,
  "fileName": "50-Video-System-Playbook.pdf",
  "nextStep": { "label": "Book a free call", "url": "https://torerone.com/#contact" }
}
```

- `thumbnailUrl` is a signed link, good for 7 days from the request, or `null`
  when the video has no thumbnail. Fetch the JSON on every page view; do not
  cache the link. Show it with `title` above the form (L2, item 19).
- `video.publishedAt` is present only once the video is up somewhere.
- `keyword` can be `null` (a page made without one). Prefer the `kw` query
  parameter for the "Commented "SYSTEM" on Instagram" line, fall back to this.
- `heardAboutOptions` (L2 order): preselect the option matching `utm_source`
  (`youtube` YouTube, `linkedin` LinkedIn, `instagram` Instagram, `tiktok`
  TikTok, `x` X); the person can change it.
- `fileName` is present only when `hasFile` is true. Name the file on the
  submit button ("Send me 50 Video System Playbook").
- `nextStep` (L2): the one next-step link for the thank-you state, set per
  page in Toreroflow, or `null`; hide it when `null`. The url is http(s).
- No other ids or internal fields are returned.

**404** `{ "error": "not_found" }` for an unknown slug, a malformed slug, a
page that is turned off, or a page that was deleted (LD1: the same answer and
CORS headers as a slug that never existed). Never 500 for a bad slug.

Headers: `Cache-Control: no-store`, `X-Robots-Tag: noindex`.

## POST /public/landing-pages/:slug/submit

No auth, no cookies. `Content-Type: application/json`.

```json
{
  "firstName": "Jordan",
  "lastName": "Rivera",
  "email": "jordan@example.com",
  "heardAbout": "YouTube",
  "heardAboutOther": "",
  "utm_source": "youtube",
  "utm_medium": "comment",
  "utm_campaign": "how-i-run-a-50-video-system",
  "utm_content": "SYSTEM",
  "kw": "SYSTEM",
  "platform": "youtube",
  "referrer": "https://www.youtube.com/",
  "website": ""
}
```

Rules (checked on the server with Zod; mirror them in the form):

| Field | Rule |
|---|---|
| `firstName` | required, 1 to 80 characters after trimming |
| `lastName` | required, 1 to 80 characters after trimming |
| `email` | required, a valid email, at most 254 characters (stored trimmed and lower case) |
| `heardAbout` | required, exactly one of `heardAboutOptions` (K1's `Friend / Referral` is still accepted and stored as `Friend`) |
| `heardAboutOther` | required (1 to 120 characters) when `heardAbout` is `Other`, ignored otherwise |
| `utm_source`, `utm_medium`, `utm_campaign`, `utm_content` | optional, at most 100 characters |
| `kw` | optional, at most 60 characters |
| `platform` | optional, at most 40 characters; the lead's platform comes from this, else `utm_source` |
| `referrer` | optional, at most 500 characters (the API falls back to the Referer header) |
| `website` | honeypot: keep it hidden and empty |

**201**

```json
{
  "ok": true,
  "emailStatus": "queued",
  "downloadUrl": "https://api.torerone.com/files/<key>?e=<expiry>&s=<signature>",
  "repeat": false,
  "nextStep": { "label": "Book a free call", "url": "https://torerone.com/#contact" }
}
```

- `emailStatus`:
  - `queued`: the file is emailed to the lead within seconds.
  - `skipped_no_file`: the page has no file attached, so no email is sent.
  - `not_configured`: the server cannot send email yet (no Resend key).
- `downloadUrl`: the instant download for the thank-you state. A signed link to
  the page's file, good for **30 minutes** (L2; the email carries the lasting
  link); otherwise the page's destination link when one is set; otherwise
  absent. Show it right away so nobody waits on the email.
- `repeat` (L2): this email already filled in this page (same lead, one more touch).
- `nextStep` (L2): as in the GET, or `null`.
- A filled `website` honeypot gets a 201 with `ok` and `emailStatus` only, and nothing is saved.

**400**

```json
{ "error": "validation", "fields": { "email": "Enter a valid email", "heardAboutOther": "Tell me where you heard about me" } }
```

One message per failing field, keyed by field name, ready to show under it.

**404** `{ "error": "not_found" }`: unknown or turned-off page.

**429** `{ "error": "rate_limited", "detail": "Too many tries. Wait a few minutes and try again." }`:
more than 8 submits from one address in 10 minutes.

## What happens on submit

One lead per (landing page, lower-cased email) (L2). The first submit saves the
lead with the page, its calendar video, the keyword (from `kw`, else the
page's), the platform, the UTM values, how they heard, the referrer and the
time; that first-touch attribution is never overwritten. Every submit, the
first included, is also a touch (time, slug, the same fields, a hash of the
user agent). A repeat submit sends the file again and bumps the lead's submit
count and last submit time.

The email with the file is sent by the worker From the sender, From name and
Reply-To in Toreroflow Settings (defaults `tyrone@torerone.com`, "Tyrone
Madison", replies to the sender). It carries a visible unsubscribe link,
`List-Unsubscribe` and `List-Unsubscribe-Post: List-Unsubscribe=One-Click`
headers, and a download button that marks the lead **Verified** on the first
click. Details: docs/email-deliverability.md. Each lead's email status, its
state (Unverified, Verified, Unsubscribed) and its submits show in Create >
Workflows > Automations > Leads.

## The links in the email (api.torerone.com, no auth)

- `GET /public/leads/verify?t=<token>`: marks the lead Verified, then 302 to a
  fresh signed file link (7 days).
- `GET /public/unsubscribe?t=<token>`: a page with one Unsubscribe button
  (changes nothing on its own).
- `POST /public/unsubscribe?t=<token>`: unsubscribes (the button, or a mail
  client's one-click). Files asked for again still arrive.

## CORS

Only `https://torerone.com` and `https://www.torerone.com` (plus
`http://localhost:5173` when the API is not in production) get
`Access-Control-Allow-Origin` on the `/public/landing-pages/*` routes. Preflight
`OPTIONS` is answered (204, methods `GET, POST, OPTIONS`, `Access-Control-Max-Age: 600`).
No credentials: do not send cookies (`credentials: "omit"`, the fetch default for
cross-origin). The email links above are opened by the browser directly, not by
the page.

## Server setup (names only)

- `RESEND_API_KEY`: the Resend key the worker and the test email send with.
  Without it every lead's email status is `not_configured`.
- `RESEND_WEBHOOK_SECRET` (L2, optional): the Resend webhook's signing secret,
  for delivered, bounced and opened. Empty: `/webhooks/resend` answers 503.
- The sender, From name and Reply-To are settings, not env vars: Settings >
  Connected Accounts, Torerone's card. Resend only sends From a verified
  domain; the card's Sender health panel checks SPF, DKIM and DMARC live.
- `LANDING_PAGE_BASE_URL`: optional, default `https://torerone.com`.
- `API_DOMAIN` (already set, `api.torerone.com`) is the host of the signed
  thumbnail, download, verify and unsubscribe links.
