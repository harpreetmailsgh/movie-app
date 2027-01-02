# Save My Movie

An Expo / React Native app (iOS and Android) that saves the movies from
YouTube videos to your watchlist. Share or paste a YouTube link and the app
finds the movies in it and adds them, with poster, year, genres and
description from TMDB.

This is the only README in the repo. `AGENTS.md` holds the coding rules for
AI agents; `docs/` holds specs and the privacy and support pages.

## What the app does

Tabs: **Watchlist**, **Trending**, **+** (Add), **Seen**, **Settings**.

- **Watchlist**: movies you saved. Swipe up to move one to Seen, down to
  Trash, left or right for the next card. Tap a movie for its detail page
  and trailer.
- **Trending**: what's popular in Canada this week, from the Netflix Canada
  top 10 and Apple's Canadian iTunes movie and TV charts.
- **+ Add**: paste a YouTube link (regular video or Shorts) under "Scan a
  YouTube video with AI" and tap **✨ Scan with AI**, or search by
  title. Any other link gets "Only YouTube videos supported". You can also
  share a video to the app from YouTube's Share list, on iPhone and Android.
- **Seen**: movies you've watched.
- **Settings**: the Pro plan row ("Current Plan: Free / Pro", AI scans
  left, Upgrade button, Restore purchases), sign in with Apple or Google, send feedback, diagnostics
  (including the last movie-lookup failure), and delete your account and
  data.

Accounts: the app starts with an anonymous account; signing in with Apple or
Google keeps your list. Lists sync to Supabase (`movie_cache` +
`user_movies`).

Discover / Buzz Around (curated YouTube movie lists by genre) is being built
on branch `feature/discover-buzz-around`. Its server function `buzz-around`
is already live, but its app screens are not on `master` yet.

On that branch, the **Discover admin** screen (admins only) has a
**Pull Fresh finds** card: pick a genre (or "All genres") from the genre
dropdown and tap **Pull Fresh finds**, which sits in the same row. It runs
the Thursday night search now and fills each genre up to 20 videos; "All
genres" pulls one genre at a time.

Buzz Around's Handpicked / Fresh finds switch and the Buzz Around /
Trending switch share one slide switch (`src/components/DiscoverSwitch.tsx`).
At rest its red pill is a plain view placed by percentages (nothing to
measure, nothing animated), so the chosen side shows the pill from the
first frame, including when Discover first opens; an animated copy is used
only while the pill slides to the other side.
Pulling Fresh finds sends no notification; the "Send a notification to
users?" question only follows adding a handpicked video by link.

Discover hides a video in a country YouTube blocks it in. `buzz-around`
saves YouTube's country lists on each video (`buzz_videos.region_allowed` /
`region_blocked`, migration `buzz_region.sql`) when the weekly fill, Pull
Fresh finds or a handpicked add brings it in, and the weekly job refreshes
them for its genre. Its `regions` action (cron secret only) refreshes every
live video; it was run once on Dec 28, 2026 to fill the lists for the
videos already in Discover. The app uses the same country check as Trending
(`getCountryCode()` in `src/lib/trending.ts`, from the internet connection)
and `playableIn()` in `src/lib/buzz.ts`; when no country is found, every
video is shown.

## How a YouTube video becomes movies

1. **Title first (no AI):** the video's title (from YouTube oEmbed) is
   matched against TMDB. A confident match is saved and nothing else runs.
2. **Gemini only when the title doesn't match:** the app refuses videos
   over the plan's limit ("Share a video up to 5 mins long."; 10 minutes
   for Pro, and a free user's 5–10 minute video opens the Pro paywall). Otherwise the
   `gemini-titles` function lists the movies in the video, each title is
   matched on TMDB, and titles TMDB can't match are saved as unverified.
3. **Queue:** imports go into `fetch_queue`. The app works through it while
   open; if the app is closed, the `process-queue` function picks up the
   rows (see below) and sends a push when they're done.

## Save My Movie Pro (app on branch `feature/pro`; server parts live since Dec 28)

Paywall and free/Pro limits, built from the Claude Doc "Save My Movie
paywall and freemium plan" (approved Dec 26–27, 2026). The server
parts went live on Dec 28, 2026 (Harpreet's go-ahead); they change nothing
for App Store users on 1.6.33 (see process-queue). The app side reaches
users only when the PR is merged and a new store build (version / runtime
**1.7.0**) ships.

| | Free | Pro |
|---|---|---|
| AI scans a month | 7 (first month prorated) | 30 (fair-use cap) |
| Longest video for an AI scan | 5 min | 10 min |
| Watchlist | 25 movies | unlimited |
| Scan queue | normal | goes first |

- **AI scan** = one YouTube video the user adds movies from (paste, share
  or Discover **✨ Save all movies with AI**), whether or not Gemini runs.
  Checked on the server before the scan (`scan_check`), counted after it
  adds at least one movie (`record_scan`, or `process-queue` for videos
  the server finishes). Since Dec 29 `process-queue` also refuses a
  video past the user's monthly limit before Gemini runs ("You've used
  all your AI scans this month."), so the limit holds even if the app's
  check is skipped. A video that adds nothing doesn't count; the same
  video twice in a month counts once. Videos already waiting in the queue
  count as pending. Counts reset on the 1st (Toronto time).
- **First month prorated** from the day the account was made (Dec 29;
  was the first open of 1.7.0), and never for accounts made before Pro
  went live (`pro_settings.pro_live_at`), so long-time users who update
  mid-month get the full 7.
- **Watchlist limit:** adding the 26th movie opens the paywall with
  "Your Watchlist is full (Limit: 25). Delete some to add more or Go
  **Pro**" (Harpreet's wording, Dec 28); Save all and video scans add
  movies until the list is full, then the paywall says how many weren't
  added. Moving a movie to Seen or deleting it frees a spot. The 5 guide movies
  count until removed. Discover Save all has no video-length limit (the
  list comes from Discover).
- **Discover Save all result** (`src/components/BuzzSaveBar.tsx`, Dec 29,
  Harpreet asked for it, in build 14): a big dialog with an OK button
  instead of a small line under the button. "Scan complete" with "Saved N
  movies to your watchlist." or "These movies are already in your
  watchlist.", or "No movies found". When some movies didn't fit, the
  paywall ("N movies weren't added") opens after OK, never on top of the
  dialog (on iOS from the dialog's onDismiss). A full watchlist or the scan
  limit opens the paywall straight away; a video the server can't read goes
  to the Add screen as before. "Finding movies…" still shows while it works.
  The store's rating request (`src/lib/reviewPrompt.ts`, milestones 5/20/50
  saves, 30 days apart, 3 asks at most, unchanged) waits while this dialog
  is up (`holdReviewPrompt`): Save all's movies still count, a due ask comes
  after OK, and when the paywall opens next it's left for a later save.
  Other save paths ask as before.
- **Paywall** (`src/components/Paywall.tsx`): black, red `#FF453A`.
  Three Pro lines: "30 AI scans a month (free: 7)", "Scan videos up to 10
  minutes, and your AI scans go first", "Add unlimited movies in
  watchlist". During
  each user's first 3 months: "SALE PRICE / 40% off Pro today", $4.99
  crossed out next to $2.99/month, "Lock in this price forever. Limited
  time only.", "This offer is available for a very limited time" (no date,
  Dec 28; the renewal terms still say that after [date] a new subscription
  costs the regular price), Yearly (picked by default; under its
  price "Get an additional 25% off with the yearly plan. That's **55%**
  savings." with 55% in bold, Harpreet's wording Dec 29, no badge) and
  Monthly ("Locked in"), renewal terms, "Cancel anytime" under the Go Pro button (Dec 28), and
  "Restore · Terms · Privacy". After the 3 months: regular prices, no sale
  wording, and Yearly shows a "Save 25%" badge. Shows at the scan limit (with "Wait until [the 1st]"), on a
  free user's 5–10 minute video, when the watchlist is full, from
  Settings, from the scans-left banner, from the one-time "Pro gives you
  30 AI scans a month" card (after a scan that added 5+ movies; said
  "unlimited scans" before Dec 29) and from a Pro push (on a cold start
  it waits for the plan, so a Pro user never sees it). Never at first
  open. After buying: "You're Pro" screen (redesigned Dec 29 after
  Harpreet's TestFlight test): red check badge, "You're Pro", "Your
  price: $2.99 a month, locked in.", the three Pro lines in a card, and a
  full-width red **Done** button like Go Pro. If Apple charges but the
  `pro` entitlement doesn't show yet, it says "Your purchase went
  through, but Pro isn't showing yet. Tap Restore in a minute." (never
  "You haven't been charged").
- **Early price window:** 3 months from the account's first open of a
  Pro build (`pro_users.first_open_at`); accounts from before go-live
  count from `pro_settings.pro_live_at`. A reinstall without sign-in
  starts a new window.
- **Purchases:** RevenueCat `react-native-purchases` 11.1.x (the 12.x
  line needs React Native 0.88). RevenueCat user id = Supabase user id, so
  Pro follows a signed-in account; anonymous users keep it on that phone
  and can Restore. Offerings `early` and `regular`, entitlement `pro`,
  products `smm_pro_monthly_early` (US$2.99), `smm_pro_yearly_early`
  (US$26.99), `smm_pro_monthly` (US$4.99), `smm_pro_yearly` (US$44.99).
  All prices are US dollars (Harpreet, Dec 28); Apple sets the rest, e.g.
  Canada CA$3.99 / CA$39.99 / CA$6.99 / CA$59.99. Made in App Store Connect
  on Dec 28 in subscription group "Pro" (id 22773728), all 175 countries;
  billing grace period 16 days (all renewals) turned on. Cancel offer
  (Apple retention offer, Harpreet's pick Dec 28): first month free on all
  4 plans (`smm_cancel_1m_free_monthly_early`, `_monthly`, `_yearly_early`,
  `_yearly`); needs 1 paid month, once per 12 months. Retention message
  "Pro cancel message" (draft, not yet added for review) shows it, with
  header "Your next favorite movie could be in the very next video you
  save" and a 3840x2160 picture. RevenueCat (set up Dec 28): project
  "Save My Movie", App Store app for com.harpreetmails.moviedeck with
  Apple in-app purchase key UQUXZHFLL4 (valid), entitlement `pro` with all
  4 products, offerings `regular` (current; $rc_monthly smm_pro_monthly,
  $rc_annual smm_pro_yearly) and `early` ($rc_monthly smm_pro_monthly_early,
  $rc_annual smm_pro_yearly_early). Keys and secrets (Dec 28, pasted by
  Harpreet): GitHub secret EXPO_PUBLIC_REVENUECAT_IOS_KEY; RevenueCat secret
  key "Supabase server" (API v1) in Supabase secret REVENUECAT_SECRET_KEY;
  RevenueCat webhook "Supabase revenuecat-webhook" (production + sandbox)
  posting to /functions/v1/revenuecat-webhook with an Authorization value
  that matches Supabase secret REVENUECAT_WEBHOOK_AUTH. RevenueCat's test
  event returns 200. App Store Server Notifications (Dec 29, pasted by
  Harpreet): App Store Connect > App Information > Production and Sandbox
  Server URL are both RevenueCat's "Apple Server Notification URL" (it has
  a private token; never copy it into code, docs or chat), so Apple tells
  RevenueCat about renewals, cancellations and refunds right away.
  RevenueCat shows "No notifications received" until Apple sends the
  first one. Keys come
  from `EXPO_PUBLIC_REVENUECAT_IOS_KEY` / `EXPO_PUBLIC_REVENUECAT_ANDROID_KEY`.
  The OTA workflow (`expo-update.yml`) passes the iOS key from the GitHub
  secret and stops if it is empty (Dec 29), so an update after merging
  never turns purchases off; no key line is needed in `.env.production`.
  First sandbox purchase (Harpreet's own account, TestFlight 1.7.0 (12),
  Dec 29): monthly early plan, recorded by RevenueCat and the webhook in
  `pro_users`. It's test data: leave it out of counts.
  Without a key (Expo Go, test builds) the app runs on the free plan and
  the paywall's button is disabled.
- **Settings plan row:** "Current Plan: Free" + "N of 7 AI scans left this
  month" + red **Upgrade to Pro - 40% discount** (just "Upgrade to Pro"
  after the 3 months); "Current Plan: Pro" + "Your price: …"; free grants
  show "Pro (free until [date])" or "Pro (free forever)" (also when
  RevenueCat reports the grant as a promotional entitlement, Dec 29). **Restore
  purchases** under it. No Manage subscription button.
- **Watchlist banner:** "2 AI scans left this month" (and 1) for free users,
  hidden while the first-time Watchlist guide shows (same spot).
- **Give Pro free** (admin only; Settings and Discover admin link to it,
  screen `src/app/pro-admin.tsx`): email; how long is a dropdown of 1 to
  12 months plus a separate Forever button (Harpreet, Dec 30; was 1 month /
  1 year / forever); and a list of grants with Remove. The app sends 1 and
  12 months as the older "month" / "year" so builds 13 and 14 still label
  them; any other count goes as "2".."11". The `pro` function accepts
  "1".."12", "month", "year" and "forever" (anything else = bad_duration);
  `pro_grants.duration` is plain text, no table change. It reaches 1.7.0
  builds as an Expo update (JS only, no new build). The server side is
  live (pro v7, Dec 30), so 2 to 11 month grants work. No search by name (Harpreet, Dec 28). The
  launch-notification button was removed (Harpreet, Dec 29: "Drop it");
  the launch push now goes automatically, once (see `pro` below). A
  second grant never shortens the first (the longest running one counts);
  removing one keeps Pro if another grant or a paid plan is still running.
  A month from the 31st ends on the last day of the next month. The person
  gets a push, "You've got Save My Movie Pro" / "Pro is yours free until
  [date]…" (or "forever"), straight away if they have an account, or when
  that email first signs in; tapping it opens Settings with the new plan.
  No push if their notifications are off.
- **Privacy text** (Dec 29): the first-open "Your privacy" sheet
  (`PrivacySheet.tsx`) now says usage events, scan counts and RevenueCat
  are recorded, and the full policy (`src/lib/privacy.ts` and
  `docs/privacy-policy.html`, dated December 29, 2026) is the Dec 27
  draft (Claude Doc "Save My Movie privacy policy (draft update)"). App
  Store Connect privacy labels must add Purchases (purchase history) and
  Usage Data (product interaction), keep Identifiers (user ID), tracking
  No.
- **Usage events** (`app_events`, anonymous id only, no third-party
  analytics): `first_open`, `app_open` (one a day), `paywall_shown` (where
  from), `paywall_result` (closed / bought), `scan_done`, `scan_failed`,
  `video_added` (share / paste / save_all). Test runs: leave out users with
  `raw_user_meta_data->>'test_run' = 'true'`.
- **iPhone or Android** (Dec 30, Harpreet asked for it): `pro_users.platform`
  (`ios` / `android`) for every account that opens 1.7.0 or later, signed in
  or not. The app calls `set_platform` once per launch (`src/lib/pro.tsx`);
  someone with two phones keeps the last one opened. iPads count as `ios`.
  App Store 1.6.33 accounts have no `pro_users` row and get none here,
  because that row turns the scan limits on (see process-queue); their
  phone type is only in `push_tokens.platform`, for those who allowed
  notifications. `supabase/migrations/phone_platform.sql`, live since Dec
  30 (migration `phone_platform`). The privacy sheet, policy screen and web
  policy each have one line for it.
- **YouTube share guide** (Dec 30, Harpreet approved the pictures;
  `src/components/ShareGuide.tsx`): a 13-second loop that shows Share, More,
  Save My Movie, and the movies landing, over his own Shorts screenshot
  with the channel name blurred. iPhone and Android each show only their
  own steps. "Can't find Save My Movie?" shows how to turn the app on in
  the share list. Opens by itself once on a new install, after the privacy
  sheet (`shareGuideSeen` in the saved settings; anyone updating from an
  older version is not interrupted), and any time from Add Movie ("Share
  straight from YouTube") and Settings ("How to save from YouTube"). It
  closes, or doesn't open at all, when a video is shared into the app, so it
  never covers a scan.
  - **Music:** an original loop made for the app (`assets/guide/
    guide-music.mp3`, no samples or licensed recordings), with a mute
    button. Silent when the iPhone's silent switch is on; plays alongside
    the user's own music. Uses `expo-audio` (native, so 1.7.0 build 15 or
    later; on an older build the guide has no sound or mute button), with no
    background audio. The app never asks for the microphone, but expo-audio's
    native code includes a recorder, and Apple rejects an upload whose code
    can reach the microphone without a purpose text (ITMS-90683). So app.json
    sets one (Dec 30): "Save My Movie never records audio or uses your
    microphone." It never shows, because nothing asks for the microphone.
  - **Try it now** opens the practice Short (`q6FOuBJ1wKI`, 19 seconds; the
    AI scan finds the five movies in the last step). It never uses an AI
    scan, even at the limit: `is_practice_video`, `scan_check` and a
    trigger on `scan_usage` (`supabase/migrations/practice_scan.sql`, live
    since Dec 30 as migration `practice_scan`). Only that one id is free.
    One gap: a user already at the limit who closes the app within seconds
    of sharing it gets the usual "used all your AI scans" from
    `process-queue`. If the creator removes the Short, change the id in
    `src/lib/shareGuide.ts` and `practice_scan.sql` together.
- **Sharing two videos in a row** (fixed Dec 30, `src/app/import.tsx`): a
  second video shared while Add Movie is still open is scanned too. Before,
  the open screen ignored it, so that video was lost without a message
  (1.6.33 and older 1.7.0 builds still do this).
- **Android icon** (Dec 30): the adaptive icon is now the same film M as the
  iPhone's (it was an older play-button icon).
- **AI wording** (approved Dec 27): Add screen heading, button, help line
  ("Uses 1 AI scan. 5 of 7 left this month."), "AI is finding the
  movies…", "AI found 4 movies", share sheet "Scanning with AI…", Discover
  button, onboarding first line "Share any YouTube video. AI finds every
  movie in it."
- Automated test builds (`EXPO_PUBLIC_TEST_ACCOUNT=1`) skip the scan and
  watchlist limits so emulator runs don't hit the paywall.

## Android (Jan 2, 2027)

Merged to master Jan 2, 2027 (PR #9, on Harpreet's yes). Nothing was sent to
iPhones. Signed Google Play bundle: Expo build 6353ad88 (1.7.0, version code
1), not uploaded yet.

Same app and same server as the iPhone. What is Android's own, what is still
missing and how to release are in `docs/android-vs-ios.md`. In short:

- **Native settings:** `plugins/withAndroidApp.js` (black film M launch
  screen, always dark, `singleTop` for Google Play purchases, portrait on
  tablets), `plugins/withAndroidShareTarget.js` (YouTube's Share list) and
  `android` in `app.json` (blocked permissions). None of it runs for iOS:
  `npx expo config --type introspect` gives the same iOS settings as build 15.
- **Pro on Android:** `PRO_ON_SALE` in `src/lib/pro.tsx` is true on iPhone
  always, and on Android only when the build has
  `EXPO_PUBLIC_REVENUECAT_ANDROID_KEY`. Without the key the free limits stay,
  but a plain message replaces the paywall, and the Upgrade and Restore
  buttons and the purchase lines in the privacy sheet are hidden. With the
  key, the full paywall shows with Google Play wording.
- **Small phones:** `src/lib/sheetInset.ts` keeps the last button of the
  filter and genre sheets above Android's navigation bar; on phones under 400
  wide, Scan with AI sits under the link field. Android only.
- **Push on Android:** off until `google-services.json` is there at build
  time (`app.config.js`; CI writes it from the GitHub secret
  `GOOGLE_SERVICES_JSON`). Until then the app doesn't ask for notifications.
- **Google Play bundle:** Actions > "EAS Android Build" > Run workflow >
  `production` makes the signed `.aab`; `preview` makes a test `.apk`.

### Server files for Pro (live since Dec 28, 2026)

1. `supabase/migrations/pro.sql`: tables `pro_settings` (every number
   above; change them any time in the Table Editor), `pro_users`,
   `scan_usage`, `pro_grants`, `app_events`; functions `pro_status`,
   `scan_check`, `record_scan` (app), `pro_plan_for` and admin helpers
   (service role only); daily cron `pro-offer-reminder-daily` (15:00 UTC)
   and hourly `pro-launch-check-hourly` (:20, 14:00–01:00 UTC, stops for
   good once the launch push has gone).
   Safe to run twice. Applied Dec 28 as migration `pro`.
2. `supabase functions deploy pro --no-verify-jwt` (plan status, grants,
   launch check and push, reminder push; imports `_shared/proState.ts`) and
   `supabase functions deploy revenuecat-webhook --no-verify-jwt`.
   Deployed Dec 28 (pro v1, revenuecat-webhook v1); Dec 29 review fixes
   live as pro v6 and revenuecat-webhook v6 (with `_shared/proState.ts`).
   Dec 30: pro v7 live (Harpreet's yes): Give Pro free takes 1 to 12
   months; everything else unchanged.
   Dec 30: 1.7.0 merged to master (PR #7 into feature/discover-buzz-around,
   then PR #2), on Harpreet's yes. master's app code is the same as App
   Store build 1.7.0 (15) (built from feature/pro 7b61afb), so any Expo
   update from master (runtime 1.7.0, channel production) matches build
   15; phones on 1.6.33 (runtime 1.6.33) don't take it. Note (checked Dec
   30): the "Publish Expo update" workflow (expo-update.yml) is turned off
   in GitHub (disabled manually), so pushes to master publish no update
   right now. Build 15 carries all of 1.7.0's code, so nothing waits on it.
   Dec 30 ~16:30 UTC: 1.7.0 (15) submitted to App Review together with the
   Pro group and its 4 subscriptions (all "Waiting for Review"). Release is
   set to automatic, so 1.7.0 goes live when Apple approves it; the launch
   push then goes out by itself (hourly cron sets pro_live_at). What's New
   has the share-guide line in English, French and Spanish; French and
   Spanish now also carry the privacy policy link. Dec 30 ~16:40 UTC: the
   "Pro cancel message" retention message (1 month free offer on all 4
   plans) was submitted on its own, on Harpreet's ask; "Waiting for Review".
3. Redeploy `process-queue` (Pro first in the queue, video and watchlist
   limits, scan counting) and `delete-account` (also deletes Discover
   activity and Pro data). Deployed Dec 28 (process-queue v8,
   delete-account v3); Dec 29 review fixes live as process-queue v13.
   The Dec 29 `pro_plan_for` change and the hourly launch check were
   applied as migration `pro_review_fixes_dec29`. Checked after deploy:
   queue runs return 200, the launch check reads the store at 1.6.33 and
   sends nothing, and 1.6.33 accounts (no `pro_users` row) still get no
   limits.
4. Secrets: `REVENUECAT_SECRET_KEY`, `REVENUECAT_WEBHOOK_AUTH` (set Dec 28
   with the RevenueCat setup; RevenueCat's test event gets 200).
5. Release day is automatic (Dec 29): the hourly launch check sets
   `pro_live_at` and sends the one-time launch push the first time the
   App Store listing shows 1.7.0.

### pro

`POST { action }`: `status` (the caller's plan; also gives a waiting
free-Pro grant to an email's first sign-in), `admin_list`, `admin_grant` (duration "1".."12" months, "month", "year" or "forever"; Dec 30)
(also sends the "You've got Save My Movie Pro" push, `screen: "pro"`),
`admin_revoke` (admin account only, checked with `is_buzz_admin()`; a
waiting grant only goes to the exact same email, Dec 29),
`offer_reminders` (daily cron, `x-buzz-cron` secret): one push to free
users whose early price ends within `offer_reminder_days`, "Your early
Pro price ends in a week" (or "in N days" / "tomorrow"), and
`launch_check` (hourly cron, same secret): reads the App Store's public
listing (itunes.apple.com lookup, bundle com.harpreetmails.moviedeck);
the first time it shows 1.7.0 or later it sets `pro_live_at`, claims
`launch_push_sent_at` and sends one push to every saved device, including
phones still on 1.6.33 (they save tokens too): "New updates are here" /
"Handpicked YouTube Shorts with top movies, plus go Pro to get more from
your app." (Harpreet's wording, Dec 29). It never sends twice. Pushes
carry `screen: "paywall"`, which opens the paywall (on 1.6.33 the tap
just opens the app).

### revenuecat-webhook

RevenueCat's webhook (Authorization header = `REVENUECAT_WEBHOOK_AUTH`).
For each account an event names it reads the customer back from
RevenueCat and writes `pro_users` (Pro or not, purchase or grant, product,
expiry). Since Dec 29 both functions use `_shared/proState.ts`: a paid
subscription (read from RevenueCat's subscriptions list, refunds
skipped, billing grace counted) wins, then the longest running free grant
in `pro_grants`, then a RevenueCat promo made outside the app, else free.
So a webhook never wipes a grant, and removing a grant from someone who
also pays keeps them Pro.

## Server (Supabase project `movie-app`)

Edge functions live in `supabase/functions/`. Two live functions are not on
`master` yet: `buzz-around` (on the Discover branch) and `notify-feedback`.

### gemini-titles

Lists the movie titles mentioned, shown or discussed in a YouTube video.

- `POST { "youtubeUrl": "<watch, Shorts or youtu.be link>" }`, with the
  app's usual `apikey` / `Authorization` headers.
- Reply (always HTTP 200):
  `{ "titles": "Inception (2010)\nThe Matrix (1999)" | null,
  "reason": "ok" | "no_movies" | "transient" | "permanent" | "deadline",
  "status"?: number, "retryAfterMs"?: number, "cached": boolean }`.
  `no_movies` means Gemini found none; the other reasons mean Gemini failed.
- Models: `gemini-flash-latest` (main, one 10 s try), then
  `gemini-3.5-flash-lite` (backup, up to 3 tries). 30 s cap per call.
- **Saved lists:** each video's answer is kept in the `gemini_cache` table
  and reused for every user and caller (app import, `process-queue`,
  Discover Save all) with no Gemini call; those replies have
  `"cached": true`. A list lives 7 days after its last use; a Discover
  video's list also lives while the video is in Discover and 7 days after
  it leaves (daily `cleanup_gemini_cache()` job, 09:30 UTC = 4:30 AM
  Toronto in winter). "No movies" and failures are not saved, so they're
  tried again next time.
- **Main-model skip:** once the main model says its quota is used up, scans
  skip it until midnight Pacific (when Gemini's daily quota resets) and go
  straight to the backup.
- Secret: `GEMINI_API_KEY`. `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY`
  are built in.
- Deploy: `supabase functions deploy gemini-titles`.

### process-queue

Runs every minute (pg_cron) and handles `fetch_queue` rows the app hasn't
finished within 90 seconds (app closed or in the background). YouTube links
only.

1. Claims up to 3 queued rows, oldest first. The claim is atomic, so the
   app and the server never process the same row. Rows stuck in
   `processing` for over 10 minutes are put back in the queue.
2. Processes them 2 s apart with the same steps as the app (title → TMDB,
   then `gemini-titles` → TMDB), and writes `movie_cache` and
   `user_movies`.
3. A Gemini outage, quota error or timeout re-queues the row up to 2 times:
   a quota error waits for the midnight Pacific reset, other errors wait
   15 then 30 minutes. Any other failure marks the row `failed`.
4. Sends one push per user for finished rows:
   `🎬 N movies found from M videos` / `Tap to view your watchlist`.
   Rows that added nothing, or users with no push token, are marked
   notified without a push.

- Secret: `TMDB_API_KEY` (without it, every video falls through to Gemini
  and is saved unverified).
- Pro (once `pro.sql` is applied): Pro users' rows are claimed first; a
  video over the user's limit (5 min free, 10 min Pro) fails with "Share a
  video up to N mins long." before Gemini runs; a video past the month's
  AI scans fails with "You've used all your AI scans this month." before
  Gemini runs (a video already counted this month still goes; Dec 29); a
  free watchlist gets only as many new movies as fit under 25 (movies
  already on the watchlist don't use a spot, Dec 29); a video that added
  movies counts one AI scan, and each scan is recorded in `app_events` (`scan_done` "queue", or
  `scan_failed` "queue_no_movies" / "queue_too_long" / "queue_error").
  All of this applies only to accounts that have opened version 1.7.0 or
  later (they have a `pro_users` row). Accounts that haven't, such as App
  Store users on 1.6.33, are processed exactly as before: no limits, no
  scan counts, no usage events.
- Deploy: `supabase functions deploy process-queue`. The schedule and its
  columns are in `supabase/migrations/process_queue_push.sql`.

### trending-push

Fridays at 13:00 UTC (8 AM Toronto in winter): compares this week's Trending
titles (same sources as the app) with the last snapshot and sends one push
to everyone if there are new ones.

### delete-account

Deletes the signed-in caller's data (watchlist, push token, queued videos,
feedback; on `feature/pro` also Discover activity, usage events, AI scans
and the Pro plan row), then the account itself.

### Database files

`supabase/migrations/` holds the SQL for the tables and schedules
(`fetch_queue`, retries, push tokens, trending, `gemini_cache`, Discover's
country lists in `buzz_region.sql`).

## Building and releasing

- The app uses native modules (iOS share extension, on-device text
  recognition), so it needs a development build, not Expo Go:
  `npx eas-cli@latest build --profile development`, then `npx expo start`.
- `feature/pro` moves the app to version and runtime **1.7.0**, because
  RevenueCat adds native code: over-the-air updates for 1.7.0 reach only
  builds made from it, never the 1.6.33 store build. Store builds read the
  RevenueCat public keys from the GitHub secrets
  `EXPO_PUBLIC_REVENUECAT_IOS_KEY` / `EXPO_PUBLIC_REVENUECAT_ANDROID_KEY`;
  over-the-air updates read the committed `.env.production`, so the iOS
  key line goes there too (public by design, like the Supabase anon key).
- Test copies on TestFlight (Dec 28): **1.7.0 (10)** from `feature/pro`
  at b0684d2, then **1.7.0 (11)** at e8ca7eb (no-date offer line, "Cancel
  anytime"), both on update channel `pro-test` (no update from `master` or
  `production` reaches it), by a workflow on the never-merged branch
  `test/pro-screens`. Then **1.7.0 (12)** (Dec 28, feature/pro at 587155e)
  with the RevenueCat iOS key from the GitHub secret, so buying can be
  tried (TestFlight purchases are free sandbox ones). Build numbers 8 (a
  simulator build), 10, 11 and 12 are used, so the next 1.7.0 store build
  needs 13 or higher. **1.7.0 (13)**, the App Store build (production
  channel, feature/pro at 0f99c69), started Dec 29 with
  `[tf-build] [store]` on test/pro-screens. **1.7.0 (14)** (Dec 29,
  same way, production channel) adds the 55% yearly line on the paywall
  and replaces 13 on the 1.7.0 App Store version. The store build and OTA updates both take the iOS
  key from the GitHub secret (Dec 29), so nothing goes in `.env.production`.
- Every push to `master` publishes an over-the-air update to the
  `production` channel (`.github/workflows/expo-update.yml`).
- Store builds run only when the commit message contains `[build-ios]` or
  `[build-android]`, or when started by hand from GitHub Actions.
- Add `[skip ci]` to a commit message (docs or server-only changes) to skip
  all of the above.
