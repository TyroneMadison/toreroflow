# Landing pages: public API for torerone.com

Per-video landing pages (K1, Torerone only). The page people see is built on
torerone.com (the hero-app site) at `https://torerone.com/v/<slug>`. Toreroflow
serves only JSON, from `https://api.torerone.com`. This is the whole contract.

## Links

A keyword DM (or public reply) links to:

```
https://torerone.com/v/<slug>?kw=<KEYWORD>&utm_source=<platform>&utm_medium=dm&utm_campaign=<slug>
```

- `utm_medium` is `dm` for a private message (Instagram, X) and `comment` for a public reply (TikTok, YouTube).
- `utm_source` is the platform: `instagram`, `tiktok`, `youtube` or `x`.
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
    "heardAboutOptions": ["Instagram", "TikTok", "YouTube", "X", "LinkedIn", "Friend / Referral", "Other"]
  },
  "hasFile": true,
  "fileName": "50-Video-System-Playbook.pdf"
}
```

- `thumbnailUrl` is a signed link, good for 7 days from the request, or `null`
  when the video has no thumbnail. Fetch the JSON on every page view; do not
  cache the link.
- `video.publishedAt` is present only once the video is up somewhere.
- `keyword` can be `null` (a page made without one). Prefer the `kw` query
  parameter for the "Commented "SYSTEM" on Instagram" line, fall back to this.
- `fileName` is present only when `hasFile` is true.
- No other ids or internal fields are returned.

**404** `{ "error": "not_found" }` for an unknown slug, a malformed slug, or a
page that is turned off. Never 500 for a bad slug.

Headers: `Cache-Control: no-store`, `X-Robots-Tag: noindex`.

## POST /public/landing-pages/:slug/submit

No auth, no cookies. `Content-Type: application/json`.

```json
{
  "firstName": "Jordan",
  "lastName": "Rivera",
  "email": "jordan@example.com",
  "heardAbout": "Other",
  "heardAboutOther": "A podcast",
  "utm_source": "instagram",
  "utm_medium": "dm",
  "utm_campaign": "how-i-run-a-50-video-system",
  "utm_content": "",
  "kw": "SYSTEM",
  "platform": "instagram",
  "referrer": "https://www.instagram.com/",
  "website": ""
}
```

Rules (checked on the server with Zod; mirror them in the form):

| Field | Rule |
|---|---|
| `firstName` | required, 1 to 80 characters after trimming |
| `lastName` | required, 1 to 80 characters after trimming |
| `email` | required, a valid email, at most 254 characters (stored lower case) |
| `heardAbout` | required, exactly one of `heardAboutOptions` |
| `heardAboutOther` | required (1 to 120 characters) when `heardAbout` is `Other`, ignored otherwise |
| `utm_source`, `utm_medium`, `utm_campaign`, `utm_content` | optional, at most 100 characters |
| `kw` | optional, at most 60 characters |
| `platform` | optional, at most 40 characters; the lead's platform comes from this, else `utm_source` |
| `referrer` | optional, at most 500 characters (the API falls back to the Referer header) |
| `website` | honeypot: keep it hidden and empty |

**201**

```json
{ "ok": true, "emailStatus": "queued", "downloadUrl": "https://api.torerone.com/files/<key>?e=<expiry>&s=<signature>" }
```

- `emailStatus`:
  - `queued`: the file is emailed to the lead within seconds.
  - `skipped_no_file`: the page has no file attached, so no email is sent.
  - `not_configured`: the server cannot send email yet (no Resend key).
- `downloadUrl`: a signed link to the page's file (7 days), present when a file
  is attached; otherwise the page's destination link when one is set; otherwise
  absent. Show it after submit so nobody is stuck waiting for the email.
- A filled `website` honeypot gets the same 201 shape and nothing is saved.

**400**

```json
{ "error": "validation", "fields": { "email": "Enter a valid email", "heardAboutOther": "Tell me where you heard about me" } }
```

One message per failing field, keyed by field name, ready to show under it.

**404** `{ "error": "not_found" }`: unknown or turned-off page.

**429** `{ "error": "rate_limited", "detail": "Too many tries. Wait a few minutes and try again." }`:
more than 8 submits from one address in 10 minutes.

## CORS

Only `https://torerone.com` and `https://www.torerone.com` (plus
`http://localhost:5173` when the API is not in production) get
`Access-Control-Allow-Origin` on these routes. Preflight `OPTIONS` is answered
(204, methods `GET, POST, OPTIONS`, `Access-Control-Max-Age: 600`). No
credentials: do not send cookies (`credentials: "omit"`, the fetch default for
cross-origin).

## What happens on submit

The lead is saved in Toreroflow's Postgres with the landing page, its calendar
video, the keyword (from `kw`, else the page's), the platform, the UTM values,
the referrer and the time. The email with the file is sent by the worker, From
the sender address in Toreroflow Settings (default `tyrone@torerone.com`).
Each lead's email status (queued, sent, failed with the reason, skipped,
not configured) shows in Create > Workflows > Automations > Leads.

## Server setup (names only)

- `RESEND_API_KEY`: the Resend key the worker sends with (already set for
  reminder emails). Without it every lead's email status is `not_configured`.
- The sender address is a setting, not an env var: Settings > Connected
  Accounts, Torerone's card, "Sender email (landing pages)", default
  `tyrone@torerone.com`. Resend only sends From a verified domain: in the
  Resend dashboard, Domains, `torerone.com` must show Verified (add the SPF,
  DKIM and return-path DNS records it lists at the DNS host). A send from an
  unverified domain is recorded on the lead as `failed` with Resend's reason.
- `LANDING_PAGE_BASE_URL`: optional, default `https://torerone.com`.
- `API_DOMAIN` (already set, `api.torerone.com`) is the host of the signed
  thumbnail and download links.