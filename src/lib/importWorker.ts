import {
  bestMatch, bestMatchKeyless, bestMatches, candidates,
  dedupeYearSuffixedCandidates,
  fetchImdbRating, fetchKeylessMeta,
  TmdbMatch,
} from '../lib/tmdb';
import { parseYouTubeId, fetchYouTubeTitle, canonicalYouTubeUrl } from '../lib/youtube';
import { isTikTokUrl, fetchTikTokInfo } from '../lib/tiktok';
import { fetchGeminiTitles, GeminiFailureReason } from '../lib/gemini';

export type WorkerResultItem = {
  title: string;
  unverified: boolean;
  caption?: string;
};

export type WorkerResult = {
  ok: boolean;
  results: WorkerResultItem[];
  error?: string;
  /** Movies actually added to the Watchlist by this fetch (present on
   *  ok:true). The queue mirrors it as `result.added`, which the server's
   *  push step counts — titles the library already had are reported in
   *  `results` but NOT counted here. */
  added?: number;
  /** Fetched during processing (YouTube oEmbed title, TikTok caption). */
  videoTitle?: string | null;
  /** Why the Gemini step failed, when it did — lets the UI tell "no
   *  movies in this video" from "the movie service is down". */
  failureReason?: GeminiFailureReason;
  /** Last Gemini HTTP status the server saw, when reported. */
  failureStatus?: number;
  /** Retry-After Gemini asked for (ms), when reported — lets the UI
   *  schedule the automatic retry instead of guessing a delay. */
  failureRetryAfterMs?: number;
  /** Rejected non-YouTube link (worker gate): the UI must show the
   *  message and drop the item WITHOUT recording a failed Recent entry
   *  or mirroring a failure to the server — a rejection is not a fetch
   *  failure, and a Retry button on it would only fail again. */
  rejected?: boolean;
  /** Save My Movie Pro: movies found but not added because the free
   *  watchlist is full (25). The Add screen opens the paywall for them. */
  notAdded?: number;
  /** The video is longer than the user's AI-scan limit (5 min free,
   *  10 min Pro); durationSeconds says by how much. */
  tooLong?: boolean;
  durationSeconds?: number;
};

export type WorkerDeps = {
  tmdbKey?: string;
  importReel: (url: string) => Promise<{
    ok: boolean;
    added: string[];
    alreadyHave: string[];
    savedForReview: { title: string; caption: string }[];
  }>;
  addMovie: (m: any) => void;
  /** Library already-have check (store.hasMovie): skips the add when the
   *  title is already in the library — e.g. a retry after the server
   *  already added it — while still reporting it in the results. */
  hasMovie?: (m: { title: string; year: number; mediaType: string; tmdbID: number }) => boolean;
  /** Stage progress (0–1 fraction) for the determinate queue bar. */
  onProgress?: (fraction: number) => void;
  /** Longest video for an AI scan, in seconds (Pro plan: 300 free, 600
   *  Pro). Defaults to 300, the limit before Pro. */
  maxVideoSeconds?: number;
  /** How many more movies fit on the watchlist (Infinity for Pro).
   *  Defaults to no limit. */
  watchlistRoom?: number;
};

// Same iPhone Safari User-Agent pattern as fetchMp4Url in lib/frameOcr.ts.
// Copied from src/app/import.tsx (private helper there): this file is the
// extraction of that screen's doFetchYt logic, and existing files must not
// be modified.
const YT_IPHONE_SAFARI_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';

/**
 * Timeout for the import-path duration scrape: 15s — same value and
 * AbortController pattern as the YouTube/TikTok import fetches, so a hung
 * watch-page fetch is bounded instead of stalling the sequential queue.
 */
const IMPORT_FETCH_TIMEOUT_MS = 15_000;

/**
 * Best-effort YouTube video duration in seconds, scraped from the watch
 * page's embedded player JSON. Null when it can't be determined — the
 * caller proceeds anyway in that case. (Copied from import.tsx.)
 * A timed-out fetch also returns null, preserving that same semantics.
 */
async function fetchYouTubeDurationSeconds(url: string): Promise<number | null> {
  const controller = new AbortController();
  const timeoutId = setTimeout(
    () => controller.abort(),
    IMPORT_FETCH_TIMEOUT_MS
  );
  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': YT_IPHONE_SAFARI_UA },
      signal: controller.signal,
    });
    if (!res.ok) return null;
    const html = await res.text();
    const m = /"lengthSeconds":"(\d+)"/.exec(html);
    return m ? Number(m[1]) : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timeoutId);
  }
}

/**
 * Shared enrichment for every TMDB match: keyless matches carry a Cinemeta
 * id (one meta fetch returns rating, description, genres, cast); keyed
 * matches resolve the IMDb rating through TMDB. Identical to the per-branch
 * blocks in import.tsx's doFetchYt/doFetchTt.
 */
async function enrichMatch(match: TmdbMatch, tmdbKey?: string): Promise<{
  imdbRating: number; overview: string; genres: string[]; cast: string[];
}> {
  let imdbRating = 0, overview = match.overview, genres = match.genres;
  let cast: string[] = [];
  if (match.cinemetaId) {
    try {
      const meta = await fetchKeylessMeta(match.cinemetaId, match.mediaType);
      if (meta) {
        const r = parseFloat(meta.imdbRating ?? '');
        if (Number.isFinite(r)) imdbRating = r;
        if (meta.description) overview = meta.description;
        if (meta.genres?.length) genres = meta.genres.slice(0, 3);
        if (meta.cast?.length) cast = meta.cast.slice(0, 3);
      }
    } catch { /* keep the slim fields */ }
  } else {
    imdbRating = await fetchImdbRating(match.tmdbID, match.mediaType, match.title, tmdbKey ?? '');
  }
  return { imdbRating, overview, genres, cast };
}

/** YouTube import: oEmbed title (caption-first step), then TMDB/keyless match, then Gemini fallback. */
async function fetchYouTube(target: string, deps: WorkerDeps): Promise<WorkerResult> {
  if (!parseYouTubeId(target)) {
    return { ok: false, results: [], error: 'Only YouTube videos supported', rejected: true };
  }
  const info = await fetchYouTubeTitle(target);
  if (!info) {
    return { ok: false, results: [], error: "Couldn't read that video (it may be private or removed)." };
  }
  deps.onProgress?.(0.10);
  const videoTitle = info.title;
  const caption = `${info.title} — ${info.author}`;
  const match = deps.tmdbKey
    ? await bestMatch(info.title, deps.tmdbKey)
    : await bestMatchKeyless(info.title);
  deps.onProgress?.(0.25);
  if (match) {
    deps.onProgress?.(0.85);
    const e = await enrichMatch(match, deps.tmdbKey);
    // Already-have: report the title but don't add a duplicate (a retry
    // after the server already added it lands here) — and don't count it
    // in `added`, so the push step counts only movies actually added.
    const alreadyHave = deps.hasMovie?.({ title: match.title, year: match.year, mediaType: match.mediaType, tmdbID: match.tmdbID }) ?? false;
    // Free watchlist full (Pro plan): found, but not added.
    if (!alreadyHave && (deps.watchlistRoom ?? Infinity) <= 0) {
      return { ok: true, results: [], videoTitle, added: 0, notAdded: 1 };
    }
    if (!alreadyHave) {
      deps.addMovie({
        title: match.title, year: match.year, mediaType: match.mediaType, genres: e.genres,
        overview: e.overview, posterPath: match.posterPath, reelURL: target,
        caption, notes: '', status: 'watchlist', tmdbID: match.tmdbID, imdbRating: e.imdbRating,
        originalLanguage: match.originalLanguage, cast: e.cast,
        needsReview: false,
      });
    }
    return { ok: true, results: [{ title: match.title, unverified: false }], videoTitle, added: alreadyHave ? 0 : 1 };
  }
  // oEmbed title matched nothing — fall back to Gemini: ask which movie
  // titles the video mentions or shows, then match each through TMDB.
  const durationSeconds = await fetchYouTubeDurationSeconds(target);
  const maxSeconds = deps.maxVideoSeconds ?? 300;
  if (durationSeconds !== null && durationSeconds > maxSeconds) {
    return {
      ok: false, results: [], error: `Share a video up to ${Math.round(maxSeconds / 60)} mins long.`, videoTitle,
      tooLong: true, durationSeconds,
    };
  }
  // Gemini gets the canonical watch URL, not the raw shared/pasted form
  // (Shorts / youtu.be / ?si= links): Gemini fetches the URL verbatim,
  // and the forms may not behave the same. Original URL stays as reelURL.
  // fetchGeminiTitles returns one result object (single attempt, 45s) —
  // the failure reason is threaded through in item 7; here only the
  // titles text is consumed.
  // Gemini stage: the server call can take up to its 45s client timeout,
  // so the bar creeps elapsed-based from 0.25 toward 0.80 (250ms ticks,
  // capped at 0.80 — it only reaches 0.80 at the timeout itself).
  // Cleared in a finally on settle, whatever the outcome.
  const creepStart = Date.now();
  const creepTimer = setInterval(() => {
    const elapsedMs = Date.now() - creepStart;
    deps.onProgress?.(Math.min(0.80, 0.25 + 0.55 * elapsedMs / 45_000));
  }, 250);
  let gemini: Awaited<ReturnType<typeof fetchGeminiTitles>>;
  try {
    gemini = await fetchGeminiTitles(canonicalYouTubeUrl(target) ?? target);
  } finally {
    clearInterval(creepTimer);
  }
  const geminiText = gemini.text;
  if (geminiText) {
    deps.onProgress?.(0.85);
    const matches = deps.tmdbKey
      ? await bestMatches(geminiText, deps.tmdbKey)
      : await bestMatches(geminiText);
    // Same candidate list bestMatches ran internally: a Gemini title TMDB
    // couldn't match is saved unverified (the TikTok no-match pattern).
    // Dedupe BEFORE slicing: candidates() emits a year-suffixed AND a bare
    // variant per line, so a raw .slice(0, 10) keeps only the first 5
    // distinct movies of a Top 10 list (movies 6-10 never reach the diff
    // loop, let alone TMDB).
    const rawCandidates = dedupeYearSuffixedCandidates(
      candidates(geminiText).filter((c) => !/^[A-Za-z]{2,12}:/.test(c)),
    ).slice(0, 10);
    const effectiveCandidates = dedupeYearSuffixedCandidates(rawCandidates.length > 0 ? rawCandidates
      // Gemini returned an unparseable blob (e.g. all titles on one long
      // line): save the raw non-empty lines as unverified rather than
      // clearing the queue item with zero results.
      : geminiText.split('\n').map((l) => l.trim()).filter((l) => l.length > 0).slice(0, 10));
    const norm = (s: string) => s.toLowerCase().replace(/\s*\(\d{4}\)\s*$/, '').trim();
    const usedMatches = new Set<TmdbMatch>();
    const results: WorkerResultItem[] = [];
    // Movies actually added (addMovie calls only — an already-have title
    // is reported in `results` but not counted in `added`).
    let added = 0;
    // Free watchlist room (Pro plan): new titles past it are left out of
    // the watchlist and of `results`, and counted in notAdded.
    let room = deps.watchlistRoom ?? Infinity;
    let notAdded = 0;
    for (const candidate of effectiveCandidates) {
      const match = matches.find((m) => !usedMatches.has(m) && norm(m.title) === norm(candidate));
      if (match) {
        usedMatches.add(match);
        const e = await enrichMatch(match, deps.tmdbKey);
        if (!deps.hasMovie?.({ title: match.title, year: match.year, mediaType: match.mediaType, tmdbID: match.tmdbID })) {
          if (room <= 0) { notAdded += 1; continue; }
          room -= 1;
          deps.addMovie({
            title: match.title, year: match.year, mediaType: match.mediaType, genres: e.genres,
            overview: e.overview, posterPath: match.posterPath, reelURL: target,
            caption, notes: '', status: 'watchlist', tmdbID: match.tmdbID, imdbRating: e.imdbRating,
            originalLanguage: match.originalLanguage, cast: e.cast,
            needsReview: false,
          });
          added += 1;
        }
        results.push({ title: match.title, unverified: false });
      } else {
        if (!deps.hasMovie?.({ title: candidate, year: 0, mediaType: 'movie', tmdbID: 0 })) {
          if (room <= 0) { notAdded += 1; continue; }
          room -= 1;
          deps.addMovie({
            title: candidate, year: 0, mediaType: 'movie', genres: [],
            overview: '', posterPath: '', reelURL: target,
            caption, notes: '', status: 'watchlist', tmdbID: 0, imdbRating: 0,
            originalLanguage: '', cast: [], needsReview: true,
          });
          added += 1;
        }
        results.push({ title: candidate, unverified: true, caption });
      }
    }
    // Backlog #70 issue 3: verified titles first, original relative order
    // preserved within each group (two-filter concat is stable).
    const sortedResults = [
      ...results.filter((r) => !r.unverified),
      ...results.filter((r) => r.unverified),
    ];
    return { ok: true, results: sortedResults, videoTitle, added, ...(notAdded > 0 ? { notAdded } : {}) };
  }
  // Locked copy stays the user-facing sentence for every Gemini failure
  // (the distinct outage wording needs Harpreet's approval first) — but
  // the reason rides along so the UI + diagnostics can tell "no movies
  // in this video" (no_movies) from "the movie service is down".
  return { ok: false, results: [], error: 'Could not fetch any movie in this video.', videoTitle, failureReason: gemini.reason, ...(gemini.httpStatus !== undefined ? { failureStatus: gemini.httpStatus } : {}), ...(gemini.retryAfterMs !== undefined ? { failureRetryAfterMs: gemini.retryAfterMs } : {}) };
}

/** TikTok import: oEmbed caption (caption-first step), then TMDB/keyless match; no match → save caption as-is for review. */
async function fetchTikTok(target: string, deps: WorkerDeps): Promise<WorkerResult> {
  if (!isTikTokUrl(target)) {
    return { ok: false, results: [], error: "That doesn't look like a TikTok link — use a tiktok.com or vm.tiktok.com link." };
  }
  const info = await fetchTikTokInfo(target);
  if (!info) {
    return { ok: false, results: [], error: "Couldn't read that video (it may be private or removed)." };
  }
  deps.onProgress?.(0.10);
  const videoTitle = info.caption;
  const caption = `${info.caption} — ${info.author}`;
  const match = deps.tmdbKey
    ? await bestMatch(info.caption, deps.tmdbKey)
    : await bestMatchKeyless(info.caption);
  deps.onProgress?.(0.25);
  if (match) {
    const e = await enrichMatch(match, deps.tmdbKey);
    deps.addMovie({
      title: match.title, year: match.year, mediaType: match.mediaType, genres: e.genres,
      overview: e.overview, posterPath: match.posterPath, reelURL: target,
      caption, notes: '', status: 'watchlist', tmdbID: match.tmdbID, imdbRating: e.imdbRating,
      originalLanguage: match.originalLanguage, cast: e.cast,
      needsReview: false,
    });
    return { ok: true, results: [{ title: match.title, unverified: false }], videoTitle, added: 1 };
  }
  deps.addMovie({
    title: info.caption, year: 0, mediaType: 'movie', genres: [],
    overview: '', posterPath: '', reelURL: target,
    caption, notes: '', status: 'watchlist', tmdbID: 0, imdbRating: 0,
    originalLanguage: '', cast: [], needsReview: true,
  });
  return { ok: true, results: [{ title: info.caption, unverified: true, caption }], videoTitle, added: 1 };
}

/** Facebook/Instagram reel import via the store's importReel (caption → TMDB → add). */
async function fetchReel(target: string, deps: WorkerDeps): Promise<WorkerResult> {
  // The store does title + TMDB internally, so 0.25 is the entry stage.
  deps.onProgress?.(0.25);
  const outcome = await deps.importReel(target);
  if (outcome.ok) {
    const unsorted = [
      ...outcome.added.map((t) => ({ title: t, unverified: false })),
      ...outcome.alreadyHave.map((t) => ({ title: t, unverified: false })),
      ...outcome.savedForReview.map((t) => ({ title: t.title, unverified: true, caption: t.caption })),
    ].slice(0, 10);
    // Backlog #70 issue 3: verified titles first, original relative order
    // preserved within each group (two-filter concat is stable).
    return {
      ok: true,
      results: [
        ...unsorted.filter((r) => !r.unverified),
        ...unsorted.filter((r) => r.unverified),
      ],
      // Only titles actually added count: already-have titles were
      // reported, not added; saved-for-review titles were added.
      added: outcome.added.length + outcome.savedForReview.length,
    };
  }
  // Mirrors the store importReel messages shown inline on the Add screen.
  return {
    ok: false,
    results: [],
    error: /^https?:\/\//i.test(target)
      ? 'Couldn’t read that reel (it may be private). You can add the title manually below.'
      : 'That doesn’t look like a link — paste the full reel URL.',
  };
}

async function runQueueItem(url: string, deps: WorkerDeps): Promise<WorkerResult> {
  const target = url.trim();
  if (!target) {
    return { ok: false, results: [], error: 'That doesn’t look like a link — paste the full reel URL.' };
  }
  // YouTube-only gate (defence in depth behind the Add-screen gate):
  // a link with no parseable video id is rejected with no failureReason,
  // so the backlog #98 auto-retry never fires for it. TikTok / reel
  // branches below are unreachable for new links; they stay dormant.
  if (!parseYouTubeId(target)) {
    return { ok: false, results: [], error: 'Only YouTube videos supported', rejected: true };
  }
  // Same routing as the Add screen's routeLink: TikTok first, then YouTube
  // by hostname, everything else through the reel (Facebook/Instagram)
  // import. No component state or run-id refs — item-scoped only.
  if (isTikTokUrl(target)) {
    return fetchTikTok(target, deps);
  }
  let host = '';
  try { host = new URL(target).hostname.toLowerCase(); } catch { /* fall through to the reel handler */ }
  if (host.includes('youtube.com') || host.includes('youtu.be')) {
    return fetchYouTube(target, deps);
  }
  return fetchReel(target, deps);
}

/**
 * Processes one queue item: routes the URL to the platform import and
 * returns the outcome. Never throws — every failure (network, parse, or
 * unexpected) comes back as { ok: false, error }.
 */
export async function processQueueItem(url: string, deps: WorkerDeps): Promise<WorkerResult> {
  try {
    return await runQueueItem(url, deps);
  } catch (e) {
    return {
      ok: false,
      results: [],
      error: e instanceof Error && e.message ? e.message : 'Something went wrong.',
    };
  }
}
