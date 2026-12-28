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
- **+ Add**: paste a YouTube link (regular video or Shorts), or search by
  title. Any other link gets "Only YouTube videos supported". On iOS you can
  also share a link to the app from the share sheet.
- **Seen**: movies you've watched.
- **Settings**: sign in with Apple or Google, send feedback, diagnostics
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
   over 5 minutes ("Share a video up to 5 mins long."). Otherwise the
   `gemini-titles` function lists the movies in the video, each title is
   matched on TMDB, and titles TMDB can't match are saved as unverified.
3. **Queue:** imports go into `fetch_queue`. The app works through it while
   open; if the app is closed, the `process-queue` function picks up the
   rows (see below) and sends a push when they're done.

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
- Deploy: `supabase functions deploy process-queue`. The schedule and its
  columns are in `supabase/migrations/process_queue_push.sql`.

### trending-push

Fridays at 13:00 UTC (8 AM Toronto in winter): compares this week's Trending
titles (same sources as the app) with the last snapshot and sends one push
to everyone if there are new ones.

### delete-account

Deletes the signed-in caller's data (watchlist, push token, queued videos,
feedback), then the account itself.

### Database files

`supabase/migrations/` holds the SQL for the tables and schedules
(`fetch_queue`, retries, push tokens, trending, `gemini_cache`, Discover's
country lists in `buzz_region.sql`).

## Building and releasing

- The app uses native modules (iOS share extension, on-device text
  recognition), so it needs a development build, not Expo Go:
  `npx eas-cli@latest build --profile development`, then `npx expo start`.
- Every push to `master` publishes an over-the-air update to the
  `production` channel (`.github/workflows/expo-update.yml`).
- Store builds run only when the commit message contains `[build-ios]` or
  `[build-android]`, or when started by hand from GitHub Actions.
- Add `[skip ci]` to a commit message (docs or server-only changes) to skip
  all of the above.
