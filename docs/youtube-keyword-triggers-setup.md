# YouTube keyword triggers: setup

Torerone only. A YouTube keyword trigger watches the comments on a channel (or
on one calendar video) and, when a comment contains the keyword, posts a public
reply under that comment.

## Comment reply, not DM

YouTube has no private messaging in its API. The YouTube Data API v3 has
comments, comment threads, videos, captions and live chat; none of them sends a
private message to a person
(https://developers.google.com/youtube/v3/determine_quota_cost lists every
resource). So on YouTube the trigger always answers with a **public reply under
the comment**, visible to everyone. The editor says "Posts a public reply" for
YouTube and never offers a DM. Put the link you want to share (for example
`{video_link}` or `{form_link}`) in the reply text.

## Does it work out of the box?

Yes. No new Google Cloud app, no new API key, no manual step per video:

1. Torerone's YouTube channel is already connected in Zernio (Toreroflow
   publishes to it through Zernio).
2. In Create, Workflows, Automations, make a YouTube keyword trigger, write the
   keyword and the reply, link the calendar video (optional) and Publish.

From then on the worker answers on its own, 100% automatically: every 2 minutes
it reads the comments of every linked YouTube video (including videos that bind
later, when they publish) through Zernio's inbox (GET
/v1/inbox/comments/{postId}), and posts one public reply under every comment
with the keyword (POST /v1/inbox/comments/{postId}), with that video's
https://torerone.com/v/<slug> form link when the video has a landing page. Each
comment id is stored before the reply goes out, so every comment gets exactly
one reply, across overlapping polls and restarts. Every matching comment is
answered, including a second one from the same person (Zernio's own comment
automations default to one reply per person, which is why the worker does this
instead). Latency: about 2 minutes plus Zernio's cache (up to 10 minutes).

## The fallback: Toreroflow's own Google login

When Zernio cannot post a reply, the worker replies through comments.insert
(`snippet.parentId` = the comment) with the channel's own Google connection.
Toreroflow's existing Google login already asks for `youtube.force-ssl`
(GOOGLE_SCOPES in packages/publishers/src/youtubeAnalytics.ts), the scope
comments.insert needs. Checked on the server (scope names only): the only
YouTube channel connected that way today is Caleb's, which carries
`youtube.force-ssl`. Torerone's channel is not connected through it, so the
fallback stays off for Torerone until Tyrone connects the channel once with the
existing "Connect YouTube" Google button for the Torerone brand (the same
consent screen, no new app). The Zernio path does not need it.

The Google Cloud project behind that login (only if it ever has to be redone):

1. Google Cloud console, the project, APIs and Services, Library: enable
   **YouTube Data API v3** (and YouTube Analytics API for analytics).
2. OAuth consent screen: User type **External**, app name, support email,
   authorized domain `torerone.com`, the scopes below. While in Testing, add the
   channel owner's Google account as a Test user. `youtube.force-ssl` and
   `youtube.upload` are sensitive scopes: Production needs Google's verification.
3. Scopes: `https://www.googleapis.com/auth/youtube.force-ssl` (comments, and
   the enrichment's videos.update), `https://www.googleapis.com/auth/youtube.upload`
   (videos.insert; force-ssl also allows it),
   `https://www.googleapis.com/auth/yt-analytics.readonly`,
   `https://www.googleapis.com/auth/youtube.readonly`.
4. OAuth client ID, type **Web application**, Authorized redirect URI exactly
   `https://api.torerone.com/oauth/google/callback` (OAUTH_REDIRECT_BASE +
   /oauth/google/callback).
5. Server env names (already present): `GOOGLE_CLIENT_ID`,
   `GOOGLE_CLIENT_SECRET`, `OAUTH_REDIRECT_BASE`; `YOUTUBE_API_KEY` for public reads.

## Quota math (default 10,000 units a day per project)

From https://developers.google.com/youtube/v3/determine_quota_cost and the
method pages:

| Call | Cost |
|------|------|
| commentThreads.list (read a video's comments, `videoId` filter) | 1 unit |
| comments.insert (reply, `snippet.parentId` = the comment) | 50 units |
| videos.insert (upload) | 1 unit in its own Video Uploads bucket, 100 calls a day |

"a default quota allocation of 100 `search.list` calls, 100 `videos.insert`
calls, and 10,000 units per day combined for all other endpoints", reset at
midnight Pacific. The primary path (Zernio) uses none of Toreroflow's quota.
The native fallback spends 50 units per reply: 10,000 units cover 200 replies a
day. Natively polling a video every 2 minutes would cost 720 units a day per
video (commentThreads.list, 1 unit each), so 10 linked videos polled natively
would use 7,200 units; that is why reads stay on Zernio and only failed replies
go native.

**The meter (L1).** Toreroflow keeps its own count per Pacific day in Postgres
(table YouTubeQuotaDay) against `YOUTUBE_QUOTA_DAILY_UNITS` (default 10,000):
every YouTube Data API call the API or the worker makes is counted at its
documented cost by one wrapper on fetch (packages/db/src/ytQuota.ts; uploads
count 0, they spend their own bucket; YouTube Analytics is a separate quota and
is not counted), and every keyword reply counts 50 units, the Zernio ones too.
Zernio's replies really spend Zernio's own Google project, not ours; counting
them anyway keeps a conservative ceiling of about 200 replies a day, which is
also a sensible daily limit for one channel. A reply that would go over waits in
the queue (status Queued) and goes out one minute after midnight
America/Los_Angeles (a pg-boss job with that time zone, so daylight saving is
right); a quotaExceeded answer from YouTube does the same and marks the day
spent. Workflows shows "N replies left today, resets at midnight Pacific".

## videos.insert (direct upload, J2)

- Scope `youtube.upload` (or `youtube`, `youtube.force-ssl`).
- Resumable upload: POST
  `https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status`
  with `X-Upload-Content-Length` and `X-Upload-Content-Type`, then PUT the bytes
  to the returned `Location` session URI; 308 means resume from the `Range`
  header; chunks are multiples of 256 KB
  (https://developers.google.com/youtube/v3/guides/using_resumable_upload_protocol).
- Privacy: the current pages say "Videos uploaded from unverified API projects
  are not restricted to private viewing mode"
  (https://developers.google.com/youtube/v3/docs/videos/insert). The older rule
  (unverified projects after July 28, 2020 forced private) is no longer on the
  page.
- Toreroflow uploads to YouTube through Zernio's posts API today (title via
  `platformSpecificData.title`), so J2 uses that; the native path above is the
  fallback if Zernio is ever unavailable.

## Env var names (values never in the repo)

`PUBLISH_PROVIDER`, `PUBLISH_PROVIDER_API_KEY` (Zernio), `GOOGLE_CLIENT_ID`,
`GOOGLE_CLIENT_SECRET`, `OAUTH_REDIRECT_BASE`, `YOUTUBE_API_KEY`, and optional
`LANDING_PAGE_BASE_URL` (the form link base, defaults to https://torerone.com).
