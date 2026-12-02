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

Out of scope: LinkedIn keyword triggers, comment replies and DMs (no Company
Page). X uploads stay off.

## Gating

`isOwnBrand` everywhere: the API plugin `/clients/:id/linkedin/*` runs
`toreroneOnly` (403 for any other brand, bots included); scheduling to and
connecting LinkedIn are 403 on other brands; the worker skips other brands;
the screens render nothing LinkedIn for them. Viewers and bots read, never write.
