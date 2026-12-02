# LinkedIn video posts (J2, Torerone only)

Tyrone's personal LinkedIn profile, through Zernio. Sources, quoted, with
URLs: the J2 evidence file `linkedin-capabilities.md` (docs.zernio.com).

## Where the account comes from

Tyrone connected LinkedIn at Zernio under the Zernio profile "Default", not
Torerone's. The Zernio API key is account-wide ("'full' grants access to all
profiles (default)", https://docs.zernio.com/api-keys/create-api-key), and
POST /v1/posts needs no profile ("Ignored when platforms are set",
https://docs.zernio.com/posts/create-post). So Toreroflow uses the account as
it is: the account sync on Torerone also takes a LinkedIn account from a Zernio
profile that no other brand is backed by (`linkedInElsewhere`,
apps/api/src/onboardingSweep.ts). Verified read-only on 2026-12-02: the key
lists the account (personal, "Default"), and its health shows `w_member_social`
(posting) and `r_member_postAnalytics` (post analytics) granted. Nothing needs
moving. If Tyrone moves it into Torerone's Zernio profile later, the normal
sync finds it there; a reconnect makes a new account id, which the sync imports
the same way.

## What works

| Piece | How |
|-------|-----|
| Upload | LinkedIn is one more account in the schedule picker (Upload & Schedule, Torerone only), off until ticked because Tyrone also posts there by hand. One video, 3 seconds to 10 minutes, up to 5 GB, caption up to 3,000 characters; the schedule route refuses anything else and any other brand (403 `torerone_only`). Zernio has no LinkedIn video title or visibility field, so none is sent. |
| Publish confirm | The existing confirm stores LinkedIn's post id (`urn:li:share:...`) and link on the target, as for every platform. |
| Posts made by hand | Zernio cannot list a personal profile's posts ("LinkedIn has no listing API for personal profiles", https://docs.zernio.com/analytics/sync-external-posts). The calendar post details (Torerone only) take the post's link: Zernio imports it (`POST /v1/posts/sync-external`) and the video carries it from then on. The worker also reads Zernio's list of posts made outside it every hour (`GET /v1/posts?source=external`): empty for a personal profile today, it matches any post that does appear (caption and title words, within a week, same length when known). Sure: tagged. Close call: **Confirm match** / **Not this video** in the post details. Nothing near: left alone. One row per LinkedIn post (`LinkedInManualPost`). |
| Measure | Each LinkedIn post on a calendar video is read once a day with the analytics job (`GET /v1/accounts/{id}/linkedin-post-analytics?urn=`): video views, reactions, comments, reposts, saves, reach, impressions, link clicks. It lands in Measure as a LinkedIn row (stored video, the only writer for LinkedIn) and in PostMetric for the calendar. No watch time: LinkedIn does not report it. |
| Monthly report | LinkedIn has its own account card and videos on Torerone's report; every other brand's report drops LinkedIn entirely. |
| Connected Accounts | Torerone's card has a read-only LinkedIn row: connected, personal profile, the Zernio profile it sits in, and the two grants that matter (uploads, analytics). No connect, reconnect or disconnect here: disconnecting would remove it at Zernio too. |

## L3 additions (improvements 21 to 26, Torerone only)

Sources, quoted with URLs: the L3 evidence file `sources.md`.

| Piece | How |
|-------|-----|
| Post id at upload (21) | With `publishNow` Zernio answers with the post's own entries; a LinkedIn post that went up already carries its urn and link there, so the target keeps them from the upload itself. The confirm pass still fills them in otherwise. Posts made by hand carry their urn from J2's tagging. |
| Weekly snapshot (21) | `LinkedInMetricSnapshot`: one row per LinkedIn post per week (Monday UTC, unique), with views, watch time (null: not reported), impressions, members reached, reactions, comments, reposts, clicks and Zernio's JSON. A pg-boss cron on the `linkedin` queue every Monday 05:00 UTC, plus one run five minutes after the worker starts (the backfill on deploy). A read that comes back empty never buries numbers already kept. LinkedIn's API stops giving member video plays a year after the post (Microsoft Learn) and LinkedIn's own pages say 180 to 400 days for some counts, so Measure and the monthly report fall back to the newest snapshot with numbers whenever it beats the stored row, and bring back a post whose row is gone. |
| Lead funnel (22) | Measure, Torerone only: per landing page video, views per platform and in total (Measure's own posts), landing page visits (`LandingVisit`, page views), leads, leads per visit and leads per view. Ranked by leads (ties share a rank), every column sorts; a table on desktop and web, cards on phones. `GET /clients/:id/measure/funnel`. |
| Footnotes (23) | The monthly report (Torerone only) ends its overview and its video breakdown with platform-labeled footnotes: LinkedIn's member video view (at least 2 seconds, like the app; 3 seconds is the company page API), impressions vs members reached, YouTube, Instagram and TikTok views. |
| Top video by leads (24) | Torerone's report summary opens with the period's top video by leads: thumbnail, title, leads, leads per landing page visit, and where those leads came from (first-touch utm_source). Ties go to the better conversion, then more visits, then the title. A month without leads says so. |
| Caption box (25) | Upload & Schedule: ticking LinkedIn opens its own caption box, filled with the caption and `https://torerone.com/v/<slug>?utm_source=linkedin&utm_medium=post&utm_campaign=<slug>`, a live preview (the box, then the hashtags) and a 3,000 counter. It posts exactly as written. The calendar video does not exist yet, so the slug is the one its page will get; scheduling makes the page (or moves the link if the slug was taken meanwhile). Note: Zernio suggests a first comment for links because LinkedIn may show posts with a link less; the box keeps the link in the caption as asked. |
| Preflight (26) | Before anything is queued and again right before the upload (no Zernio call either way): MP4, MOV or AVI; H.264 video with AAC audio (or silent); 75 KB to 5 GB; 3 seconds to 10 minutes; 256 x 144 to 4096 x 2304; 1:2.4 to 2.4:1; 10 to 60 fps. ffprobe through `@toreroflow/media`. A file not on disk at schedule time is left to the upload-time check. |

Out of scope: LinkedIn keyword triggers, comment replies and DMs (no Company
Page). X uploads stay off.

## Gating

`isOwnBrand` everywhere: the API plugin `/clients/:id/linkedin/*` runs
`toreroneOnly` (403 for any other brand, bots included); scheduling to and
connecting LinkedIn are 403 on other brands; the worker skips other brands;
the screens render nothing LinkedIn for them. Viewers and bots read, never write.
