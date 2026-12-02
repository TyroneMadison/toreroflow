# Keyword triggers per platform

Torerone only (see Gating). Each rule targets one platform and one account and
can be linked to one calendar video. Someone comments the keyword; the rule
answers the way that platform's API really allows. Sources and verbatim quotes:
the J1 evidence file platform-capabilities.md. LinkedIn keyword replies are not
offered.

| Platform  | What goes out | Runs through | Latency | Setup needed |
|-----------|---------------|--------------|---------|--------------|
| Instagram | Private DM (private reply to the comment), optional public reply | Torerone's own Meta app (native, unchanged F4 path) | seconds (webhook) | Done for @tore.rone. docs/meta-instagram-setup.md |
| TikTok    | Public reply under every matching comment | Toreroflow worker, comments read and replied through Zernio's inbox | about 2 min (+ Zernio cache up to 10) | None: TikTok is connected in Zernio |
| YouTube   | Public reply under every matching comment, with the video's form link | Toreroflow worker through Zernio's inbox; fallback: comments.insert through the channel's own Google connection | about 2 min (+ up to 10) | None for the Zernio path. The fallback needs Torerone's channel connected once through Toreroflow's existing Google login (docs/youtube-keyword-triggers-setup.md) |
| X         | DM when Zernio already has a chat with that person, else the public reply (when "reply if the DM cannot go" is on) | Toreroflow worker through Zernio's inbox | about 2 min (+ up to 10) | Connect X in Zernio (DM scopes, X inbox on). Not connected yet |

## Why the worker, not Zernio comment automations

Zernio's comment automations default to `repeatPolicy` "once": "with the default
`once`, a person gets one public reply per automation, and their later comments
get none" (https://docs.zernio.com/comment-automations/create-comment-automation).
Tyrone wants every matching comment answered, and Zernio refuses X automations
("X comment polling is off"). So the worker (apps/worker/src/commentTriggers.ts)
reads each linked video's comments (GET /v1/inbox/comments/{postId}) every 2
minutes and replies (POST /v1/inbox/comments/{postId}). Every comment is claimed
by a run row unique per account and comment id before anything is sent, so each
comment gets exactly one reply across overlapping polls and restarts. Comments
older than the rule going live are left alone; a video that binds later is read
from the next pass. No human approval, no review queue.

YouTube fallback: when Zernio cannot post the reply, comments.insert with
`snippet.parentId` through the channel's own Google connection (scope
youtube.force-ssl, already in Toreroflow's Google login; 50 units per reply of
the default 10,000 a day). Zernio is primary because the channel is already
connected there and its reads cost Toreroflow's Google project nothing.

## Why public replies on TikTok and YouTube

- YouTube: the Data API has no messaging resource. Public reply only.
- TikTok: "TikTok does not let a business start a conversation" (Zernio TikTok
  inbox). TikTok's Business Messaging comment-to-message (a DM to a high-intent
  commenter) needs a Verified Business Account and an approved Business
  Messaging app; its docs (business-api.tiktok.com) did not render for review,
  so it is not built. The switch `TIKTOK_COMMENT_TO_MESSAGE` exists, is off, and
  when set only records that the integration is not built; the public reply
  always runs. Nothing is faked.

## X

The DM goes in an existing Zernio conversation; Zernio documents no way to open
a new X conversation, and X refuses DMs to people whose settings do not accept
them ("The recipient may have DM settings that prevent messages from unknown
users"). Then the rule posts its public reply instead (on by default) and the
run records why.

## Calendar video links

- Pick a calendar video (Upcoming, Scheduled, Previous), shown as the calendar's
  own cards. It must include the rule's platform on the rule's account, or the
  link is refused with a clear message.
- Previous videos bind at once to the platform's post id. Upcoming and scheduled
  ones make the rule "Waiting for publish"; it binds when the post publishes on
  that platform (the publish confirmation stores the post id and binds; a 2
  minute sweep catches the rest). A waiting rule answers nothing; a bound rule
  answers only its post; an unlinked rule answers every post (as before).

## Template variables

`{first_name}`, `{username}` (the commenter, filled by the worker),
`{video_title}`, `{video_link}` (need a linked video), `{form_link}` (the linked
video's landing page, https://torerone.com/v/<slug> with kw, utm_source,
utm_medium and utm_campaign; from K1's landing pages). With no `{form_link}` and
"Append form link" on (default), the link goes at the end. With no landing page
yet, nothing is appended and the screen says "Landing page not created yet"; a
message that uses `{form_link}` cannot publish until the page exists.

## Reply safety (L1)

Every matching comment is claimed and **queued**, never answered on the spot.
The worker (apps/worker/src/commentTriggers.ts, drainCommentReplies, every 15
seconds) sends it when it is due:

- **Random delay**: each rule waits a random 20 to 90 seconds (editable per
  video, 0 to 3,600) before each reply.
- **Per-hour cap per channel**: each connected TikTok, YouTube or X channel
  posts at most 30 keyword replies an hour (editable, 1 to 200,
  DmAccount.replyHourlyCap); the rest wait until the hour rolls.
- **YouTube quota**: see docs/youtube-keyword-triggers-setup.md, Quota math.
- **Rotating variants**: YouTube and TikTok post one of the video's public reply
  variants (up to 20; the screen asks for at least 5), picked at random and
  never the one the rule used last on the same video. X falls back to them.
  Merge fields: {commenter_name}, {first_name}, {keyword}, {slug}, {form_link},
  {video_title}, {video_link}.
- **Matching**: case, accents, punctuation, emoji and spaces are normalised and
  the keyword is a whole word (link, LINK, link! and "Link." match LINK;
  linkedin does not). Extra keywords and exclude words per video.
- **One reply per commenter per video**, whichever rule; the channel's own
  comments and the app's own replies (by reply id and by their words) are never
  answered.
- **Failures** are classified: comment deleted, reconnect needed (token expired
  or revoked), needs approval (held for review), quota, rate limited (waits and
  tries again, up to 4 times), unknown. After 5 failures in a row (editable; 0
  never) a rule pauses itself; deleted comments, quota and rate limits do not
  count. The video's card in Workflows shows the problem with its fix
  (Reconnect, Open YouTube Studio, Resume) and the entry shows a Paused banner
  with Resume.
- **Held for review**: a YouTube reply with a link is looked at again 12 minutes
  later through Zernio (its cache is 10 minutes), or 3 minutes later with the
  channel's own Google connection (comments.list by id, moderationStatus).
  Held, hidden or missing: Needs approval, with the way to approve it in YouTube
  Studio. Each look counts 1 unit.
- **Dry run**: "Send me a test reply" in the entry runs matching, the variant,
  the tracked link, the delay, the hourly cap and the quota and shows the exact
  text, posting nothing. There is no test channel concept at Zernio or YouTube
  for this; nothing is ever posted on a live account by a test.
- **Conversion** on each card: replies sent, clicks (views of the landing page
  JSON torerone.com loads, per page and day, LandingVisit; views, not unique
  people), leads and leads divided by clicks.

## Gating (Torerone only)

There is no own-brand flag on a client, so the brand name decides: `isOwnBrand`
(packages/core/src/triggers.ts), the same predicate the calendar's "posted to X"
tick has used. Shared by the API, the worker and the screen.

- API: every route under `/clients/:id/triggers` runs `toreroneOnly`
  (apps/api/src/triggers/gate.ts) after auth: another brand gets 403
  `torerone_only`, bots included. Connecting X on another brand: 403.
  Scheduling a calendar post to X: refused for everyone.
- Worker: the comment poller, publish binding and the waiting sweep skip every
  rule whose brand is not Torerone. Zernio X accounts are imported for Torerone
  only.
- The Instagram automation routes (`/clients/:id/dm/automations`) are unchanged
  for every brand; they only list Instagram and Messenger rules.
- Screen: the new controls render only when the selected brand is Torerone.
- Tests: core triggers.check.ts, db triggerBind.check.ts, worker
  commentTriggers.check.ts, api dm/triggers.check.ts (every route 403 for Dud
  Rents and Caleb, owner and Polly).
