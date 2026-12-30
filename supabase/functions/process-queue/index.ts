// Supabase Edge Function: process-queue
//
// Server-side processor for the fetch_queue table. Every minute (via the
// pg_cron schedule in supabase/migrations/process_queue_push.sql) it:
//
//  1. Claims up to 3 queued YouTube rows the app's local worker hasn't
//     finished within 90 seconds (app closed or backgrounded). The claim is
//     atomic, so the app's local worker and this function never process the
//     same row. Non-YouTube rows are left for the local worker (v1 scope).
//  2. Processes each claimed row with the same pipeline the app runs locally
//     (src/lib/importWorker.ts fetchYouTube): YouTube oEmbed title ->
//     caption-first TMDB match -> Gemini fallback (via the gemini-titles
//     function over HTTP) -> unverified items for titles TMDB can't match.
//     Starts are staggered 2s apart, max 3 rows per run (Harpreet's rate
//     limits). Writes go to movie_cache / user_movies via the service role.
//  3. Sends one batched Expo push per user for rows finished since the last
//     notification: "N movies found from M videos" (Harpreet's verbatim
//     copy). Rows that added nothing, or have no push token, are marked
//     notified without a push.
//
// Save My Movie Pro (once supabase/migrations/pro.sql is applied; before
// that every row runs exactly as before): Pro users' rows are claimed
// first, a video longer than the user's limit (5 min free, 10 min Pro)
// is refused before Gemini runs, a user past their monthly AI scans is
// refused before Gemini runs, a free user's watchlist gets only as many
// new movies as fit under 25 (movies already listed don't count), and a
// video that added movies counts one AI scan (scan_usage, via "queue").
//
// Env: SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY (built in),
//      TMDB_API_KEY (Harpreet sets it as a function secret in the dashboard).
// Never throws: every failure path returns HTTP 200 { processed: n }.

// @ts-ignore - Deno-only specifier; the app's tsc cannot resolve `npm:` imports.
// eslint-disable-next-line import/no-unresolved -- Deno resolves `npm:` at runtime.
import { createClient } from "npm:@supabase/supabase-js@2";

// Keeps the app's `tsc --noEmit` (which type-checks **/*.ts) at its
// pre-existing baseline; Deno provides the real global at runtime.
declare const Deno: {
  env: { get(key: string): string | undefined };
  serve(handler: (req: Request) => Promise<Response> | Response): void;
};

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
};

const TMDB_BASE = "https://api.themoviedb.org/3";
const EXPO_PUSH_URL = "https://exp.host/--/api/v2/push/send";

// 90s grace: the app's local worker gets first crack at a queued row while
// the app is open; the server only picks up rows it left behind.
const CLAIM_GRACE_MS = 90_000;
const MAX_ROWS_PER_RUN = 3;
const STAGGER_MS = 2_000;

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS_HEADERS, "Content-Type": "application/json" },
  });
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/* ------------------------------------------------------------------ */
/* Ports from the app — behavior copied verbatim from src/lib.        */
/* ------------------------------------------------------------------ */

interface TmdbMatch {
  tmdbID: number;
  title: string;
  mediaType: "movie" | "tv";
  year: number;
  genres: string[];
  overview: string;
  posterPath: string;
  popularity: number;
  originalLanguage: string;
}

/** TMDB genre IDs rarely change, so they are bundled instead of fetched. (src/lib/genres.ts) */
const GENRE_NAMES: Record<number, string> = {
  28: "Action", 12: "Adventure", 16: "Animation", 35: "Comedy",
  80: "Crime", 99: "Documentary", 18: "Drama", 10751: "Family",
  14: "Fantasy", 36: "History", 27: "Horror", 10402: "Music",
  9648: "Mystery", 10749: "Romance", 878: "Sci-Fi", 10770: "TV Movie",
  53: "Thriller", 10752: "War", 37: "Western",
  10759: "Action & Adventure", 10762: "Kids", 10763: "News",
  10764: "Reality", 10765: "Sci-Fi & Fantasy", 10766: "Soap",
  10767: "Talk", 10768: "War & Politics",
};

function genreNames(ids: number[]): string[] {
  const seen: string[] = [];
  for (const id of ids) {
    const name = GENRE_NAMES[id];
    if (name && !seen.includes(name)) seen.push(name);
  }
  return seen;
}

/** Human-readable language name from a TMDB ISO 639-1 code. (src/lib/tmdb.ts) */
const LANGUAGE_NAMES: Record<string, string> = {
  en: "English", es: "Spanish", hi: "Hindi", fr: "French", de: "German",
  it: "Italian", pt: "Portuguese", ru: "Russian", ja: "Japanese", ko: "Korean",
  zh: "Mandarin Chinese", ar: "Arabic", bn: "Bengali", te: "Telugu", ta: "Tamil",
  ml: "Malayalam", kn: "Kannada", mr: "Marathi", pa: "Punjabi", id: "Indonesian",
  nl: "Dutch", sv: "Swedish", da: "Danish", no: "Norwegian", fi: "Finnish",
  pl: "Polish", tr: "Turkish", el: "Greek", he: "Hebrew", th: "Thai",
  vi: "Vietnamese", ms: "Malay", uk: "Ukrainian",
};

function languageName(code: string): string {
  return LANGUAGE_NAMES[code?.toLowerCase()] ?? "";
}

/**
 * The shared row id for a movie: the real TMDB id when there is one,
 * otherwise an FNV-1a hash of title|year|mediaType (negative, so it can
 * never collide with a TMDB id). Verbatim from cacheIdFor in src/lib/sync.ts.
 */
function cacheIdFor(m: { tmdbID: number; title: string; year: number; mediaType: string }): number {
  if (m.tmdbID > 0) return m.tmdbID;
  let h = 2166136261;
  const s = `${m.title}|${m.year}|${m.mediaType}`;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return -((h >>> 0) + 1);
}

/** Parse a YouTube video id from watch / Shorts / youtu.be URLs, or null. (src/lib/youtube.ts) */
function parseYouTubeId(url: string): string | null {
  let u: URL;
  try {
    u = new URL(url.trim());
  } catch {
    return null;
  }
  const host = u.hostname.toLowerCase();
  const idPattern = /^[A-Za-z0-9_-]{11}$/;
  const ok = (v: string | null): string | null =>
    v && idPattern.test(v) ? v : null;
  if (
    host === "www.youtube.com" ||
    host === "youtube.com" ||
    host === "m.youtube.com"
  ) {
    if (u.pathname === "/watch") return ok(u.searchParams.get("v"));
    const shorts = u.pathname.match(/^\/shorts\/([^/?#]+)/);
    if (shorts) return ok(shorts[1]);
    return null;
  }
  if (host === "youtu.be") {
    return ok(u.pathname.split("/").filter(Boolean)[0] ?? null);
  }
  return null;
}

/** Canonical watch URL for a YouTube link, or null when no id parses.
 *  Gemini gets this form (see processYouTubeRow): it fetches the URL
 *  verbatim, and Shorts / youtu.be forms may not behave like watch form. */
function canonicalYouTubeUrl(url: string): string | null {
  const id = parseYouTubeId(url);
  return id ? `https://www.youtube.com/watch?v=${id}` : null;
}

/**
 * Automatic-retry scheduling (backlog #98). Port of src/lib/retrySchedule.ts
 * — same rules, same constants: Gemini's daily quota resets at midnight
 * Pacific Time (3:00 AM Toronto); a 429 waits for that reset, a Retry-After
 * is honored (capped at 24h), anything else waits 15 min on the first
 * re-queue and 30 min on the second.
 */
const MAX_AUTO_RETRIES = 2;
const MAX_RETRY_AFTER_MS = 24 * 60 * 60_000;
const FIRST_RETRY_DELAY_MS = 15 * 60_000;
const SECOND_RETRY_DELAY_MS = 30 * 60_000;

/** UTC offset (ms) of a timezone at one instant, via Intl. Negative west
 *  of UTC (e.g. -8h for Pacific Standard Time). */
function timeZoneOffsetMs(timeZone: string, utcMs: number): number {
  const dtf = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
  const parts = dtf.formatToParts(new Date(utcMs));
  const get = (type: string): number =>
    Number(parts.find((p) => p.type === type)?.value ?? 0);
  const asUtcMs = Date.UTC(
    get("year"),
    get("month") - 1,
    get("day"),
    get("hour"),
    get("minute"),
    get("second"),
  );
  return asUtcMs - utcMs;
}

/** Epoch ms of midnight (00:00 wall time) on a calendar date in a zone.
 *  Iterates so a DST change between the guess and the answer converges. */
function zonedMidnightUtcMs(year: number, month: number, day: number, timeZone: string): number {
  const wallMidnightAsUtc = Date.UTC(year, month - 1, day, 0, 0, 0);
  let guess = wallMidnightAsUtc;
  for (let i = 0; i < 3; i++) {
    const next = wallMidnightAsUtc - timeZoneOffsetMs(timeZone, guess);
    if (next === guess) break;
    guess = next;
  }
  return guess;
}

/** Next midnight in America/Los_Angeles after `fromMs` (epoch ms).
 *  Timezone-correct via Intl — the Pacific offset (PST/PDT) is read off
 *  the clock, never hardcoded. */
function nextMidnightPacific(fromMs: number): number {
  const dtf = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Los_Angeles",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  const parts = dtf.formatToParts(new Date(fromMs));
  const get = (type: string): number =>
    Number(parts.find((p) => p.type === type)?.value ?? 0);
  // Next calendar day in Pacific time; Date.UTC rolls month/year over.
  const nextDay = new Date(Date.UTC(get("year"), get("month") - 1, get("day") + 1));
  return zonedMidnightUtcMs(
    nextDay.getUTCFullYear(),
    nextDay.getUTCMonth() + 1,
    nextDay.getUTCDate(),
    "America/Los_Angeles",
  );
}

/**
 * When a transiently-failed row should be tried again (epoch ms).
 * `retryCount` is the row's count BEFORE this re-queue (0 = first,
 * 1 = second). Only called for 'transient' / 'deadline' failures.
 */
function computeRetryAt(
  reason: "transient" | "deadline",
  httpStatus: number | undefined,
  retryAfterMs: number | undefined,
  retryCount: number,
): number {
  const now = Date.now();
  // Gemini asked to wait: honor it, capped at 24h (see MAX_RETRY_AFTER_MS).
  if (typeof retryAfterMs === "number" && retryAfterMs > 0) {
    return now + Math.min(retryAfterMs, MAX_RETRY_AFTER_MS);
  }
  // Daily quota exhausted: the quota resets at midnight Pacific
  // (3:00 AM Toronto) — retry then, not after a fixed delay.
  if (httpStatus === 429) {
    return nextMidnightPacific(now);
  }
  // Any other transient blip / deadline: short backoff by re-queue count
  // (15 min first, 30 min second).
  return now + (retryCount >= 1 ? SECOND_RETRY_DELAY_MS : FIRST_RETRY_DELAY_MS);
}

/**
 * Structured transient Gemini failure: the reason, HTTP status, and
 * Retry-After ride on the error itself, so the run() catch can decide
 * re-queue vs failed without parsing the "(gemini: …)" message suffix.
 * The message text is unchanged (locked sentence + suffix) for the row.
 */
class GeminiTransientError extends Error {
  reason: "transient" | "deadline";
  httpStatus?: number;
  retryAfterMs?: number;
  constructor(
    message: string,
    reason: "transient" | "deadline",
    httpStatus?: number,
    retryAfterMs?: number,
  ) {
    super(message);
    this.name = "GeminiTransientError";
    this.reason = reason;
    this.httpStatus = httpStatus;
    this.retryAfterMs = retryAfterMs;
  }
}

interface YouTubeVideoInfo {
  videoId: string;
  title: string;
  author: string;
}

/**
 * Keyless video title/author via YouTube's public oEmbed endpoint.
 * Returns null for private, removed, or otherwise unreadable videos. (src/lib/youtube.ts)
 */
async function fetchYouTubeTitle(url: string): Promise<YouTubeVideoInfo | null> {
  const videoId = parseYouTubeId(url);
  if (!videoId) return null;
  try {
    const res = await fetch(
      `https://www.youtube.com/oembed?url=${encodeURIComponent(url.trim())}&format=json`
    );
    if (!res.ok) return null;
    const data = await res.json();
    const title = (data?.title ?? "").trim();
    if (!title) return null;
    return { videoId, title, author: (data?.author_name ?? "").trim() };
  } catch {
    return null;
  }
}

/**
 * Best-effort video length in seconds from the watch page's player JSON
 * (same scrape as fetchYouTubeDurationSeconds in src/lib/importWorker.ts).
 * Null when it can't be read; the row then goes ahead, as in the app.
 */
async function fetchYouTubeDurationSeconds(url: string): Promise<number | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15_000);
  try {
    const res = await fetch(url, {
      headers: {
        "User-Agent":
          "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1",
      },
      signal: controller.signal,
    });
    if (!res.ok) return null;
    const m = /"lengthSeconds":"(\d+)"/.exec(await res.text());
    return m ? Number(m[1]) : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** The parts of pro_plan_for() this function uses (Save My Movie Pro). */
interface UserPlan {
  plan: "free" | "pro";
  scans_used: number;
  scans_limit: number;
  max_video_seconds: number;
  watchlist_max: number | null;
  server_watchlist_count: number;
}

async function planFor(sb: ReturnType<typeof createClient>, userId: string): Promise<UserPlan | null> {
  // Before the Pro migration is applied the function doesn't exist: no
  // plan, so the row is processed exactly as before. The same for anyone
  // who has never opened version 1.7.0 or later (no pro_users row, so no
  // first_open_at): App Store users on 1.6.33 keep today's behaviour, with
  // no video length limit, no watchlist limit and no scan counting.
  const { data, error } = await sb.rpc("pro_plan_for", { p_user: userId });
  if (error || !data) return null;
  const plan = data as UserPlan & { first_open_at?: string | null };
  if (!plan.first_open_at) return null;
  return plan;
}

/** Usage event for a scan this function ran (Save My Movie Pro, approved
 *  Dec 27): only for users on version 1.7.0 or later (a plan exists), so
 *  App Store users on 1.6.33 are not recorded. Never throws. */
async function logQueueEvent(
  sb: ReturnType<typeof createClient>,
  userId: string,
  event: "scan_done" | "scan_failed",
  detail: string,
): Promise<void> {
  try {
    const { error } = await sb.from("app_events").insert({ user_id: userId, event, detail: detail.slice(0, 40) });
    if (error) console.error(`process-queue: usage event failed: ${error.message}`);
  } catch (e) {
    console.error(`process-queue: usage event failed: ${e instanceof Error ? e.message : e}`);
  }
}

/**
 * fetch with a 6s timeout: a hung TMDB request must never stall the queue
 * processor. (src/lib/tmdb.ts)
 */
async function timedFetch(url: string, init?: RequestInit): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 6000);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

/** Likely title phrases from messy text: quoted phrases first, then short lines. (src/lib/tmdb.ts) */
function candidates(text: string): string[] {
  const ordered: string[] = [];
  const add = (value: string) => {
    let t = value.trim();
    // Strip list numbering/bullets: "1. ", "2) ", "- ", "• ".
    t = t.replace(/^(\d{1,3}[.)]\s*|[-*•]\s*)+/, "");
    // Raw year-stripped variants: strip a trailing year ONLY if it's in
    // [1900, current year] — never numbers that are part of the title
    // ("Blade Runner 2049"). Keep both stripped and unstripped variants so
    // titles that legitimately end in a year-number still match. The strips
    // must run BEFORE the special-chars cleaning below, which would eat
    // the separators first.
    const variants = new Set<string>([t]);
    const inYearRange = (y: number) => y >= 1900 && y <= new Date().getFullYear();
    let ym: RegExpExecArray | null;
    if ((ym = /\s*\((\d{4})\)\s*$/.exec(t)) !== null && inYearRange(Number(ym[1]))) {
      variants.add(t.slice(0, ym.index)); // "Devs (2020)" -> "Devs"
    }
    if ((ym = /\s*[|\-–—:]\s*(\d{4})\s*$/.exec(t)) !== null && inYearRange(Number(ym[1]))) {
      variants.add(t.slice(0, ym.index)); // "The Witches | 2020" -> "The Witches"
    }
    // Bare trailing year ("Devs 2020") — the lookbehind excludes years
    // preceded by a separator ("Avatar - 2009"), which the strip above
    // already covers; without it we'd emit a junk "Avatar -" variant.
    if ((ym = /(?<![|\-–—:])\s+(\d{4})\s*$/.exec(t)) !== null && inYearRange(Number(ym[1]))) {
      variants.add(t.slice(0, ym.index)); // "Devs 2020" -> "Devs"
    }
    for (const variant of variants) {
      let c = variant;
      // Ignore special characters: drop emoji/symbols, keep letters, numbers,
      // spaces and the few punctuation marks titles use.
      c = c.replace(/[^\p{L}\p{N}\s'&:,-]/gu, "").replace(/\s+/g, " ").trim();
      c = c.replace(/[@#]\w+/g, "").trim();
      if (c.length < 2 || c.length > 60) continue;
      if (c.split(/\s+/).length > 8) continue;
      if (!ordered.includes(c)) ordered.push(c);
    }
  };
  const quoteRe = /"([^"]+)"|'([^']+)'|“([^”]+)”/g;
  let m: RegExpExecArray | null;
  while ((m = quoteRe.exec(text)) !== null) {
    for (let i = 1; i <= 3; i++) if (m[i]) add(m[i]);
  }
  for (const line of text.split("\n")) add(line);
  return ordered;
}

/**
 * Lowercase, strip punctuation, collapse spaces — so a TMDB title like
 * "Why Did I Get Married Again?" still matches a query like
 * "Why Did I Get Married Again 2026". (src/lib/tmdb.ts)
 */
function normTitle(s: string): string {
  return s
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function score(resultTitle: string, candidate: string, popularity: number): number {
  const title = normTitle(resultTitle);
  const query = normTitle(candidate);
  let s = 0;
  if (title === query) s += 100;
  else if (query.includes(title) || title.includes(query)) s += 50;
  else return 0;
  s += Math.min(popularity, 40);
  return s;
}

interface RawItem {
  id: number;
  media_type?: string;
  title?: string;
  name?: string;
  overview?: string;
  poster_path?: string;
  release_date?: string;
  first_air_date?: string;
  popularity?: number;
  genre_ids?: number[];
  original_language?: string;
}

async function searchMulti(query: string, apiKey: string): Promise<TmdbMatch[] | null> {
  try {
    const url =
      `${TMDB_BASE}/search/multi?api_key=${encodeURIComponent(apiKey)}` +
      `&query=${encodeURIComponent(query)}&include_adult=false`;
    const res = await timedFetch(url);
    if (!res.ok) {
      // A bad/revoked key degrades to no-match (and a log line) — the row
      // then falls through to the Gemini path below.
      if (res.status === 401 || res.status === 403) {
        console.error(`process-queue: TMDB key rejected (${res.status})`);
      }
      return null;
    }
    const json = (await res.json()) as { results?: RawItem[] };
    return (json.results ?? []).flatMap((item) => {
      const mediaType = item.media_type;
      const title = item.title ?? item.name;
      if ((mediaType !== "movie" && mediaType !== "tv") || !title) return [];
      const dateStr = item.release_date ?? item.first_air_date ?? "";
      const year = parseInt(dateStr.slice(0, 4), 10) || 0;
      return [{
        tmdbID: item.id,
        title,
        mediaType,
        year,
        genres: genreNames(item.genre_ids ?? []),
        overview: item.overview ?? "",
        posterPath: item.poster_path ?? "",
        popularity: item.popularity ?? 0,
        originalLanguage: languageName(item.original_language ?? ""),
      }];
    });
  } catch {
    return null;
  }
}

/** Best TMDB match for free text, or null when nothing matches confidently. (src/lib/tmdb.ts) */
async function bestMatch(text: string, apiKey: string): Promise<TmdbMatch | null> {
  if (!apiKey || !text) return null;
  const cands = candidates(text).slice(0, 6);
  const scored = await Promise.all(
    cands.map(async (candidate) => {
      const results = await searchMulti(candidate, apiKey);
      if (!results) return null;
      let top: { match: TmdbMatch; score: number } | null = null;
      for (const r of results) {
        const s = score(r.title, candidate, r.popularity);
        if (s >= 60 && (!top || s > top.score)) top = { match: r, score: s };
      }
      return top;
    }),
  );
  // Exact title match (score 100): return it immediately, first candidate wins.
  for (const top of scored) {
    if (top && top.score === 100) return top.match;
  }
  let best: { match: TmdbMatch; score: number } | null = null;
  for (const top of scored) {
    if (top && (!best || top.score > best.score)) best = top;
  }
  return best?.match ?? null;
}

/**
 * Collapse year-suffixed / bare candidate twins ("Johnny English 2003" +
 * "Johnny English") to one entry. Port of dedupeYearSuffixedCandidates in
 * src/lib/tmdb.ts — see there for the full reasoning. The dedupe MUST run
 * before any slice: candidates() emits both variants per line, so a raw
 * .slice(0, 10) keeps only the first 5 distinct movies of a Top 10 list.
 */
function dedupeYearSuffixedCandidates(list: string[]): string[] {
  const keyOf = (s: string) => s
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+\d{4}\s*$/, "")
    .replace(/\s+/g, " ")
    .trim();
  const byKey = new Map<string, string>();
  for (const c of list) {
    const key = keyOf(c);
    const prev = byKey.get(key);
    if (prev === undefined || c.length < prev.length) byKey.set(key, c);
  }
  return [...byKey.values()];
}

/**
 * Every confident title match in the text — for videos that list multiple
 * titles ("1. Devs (2020)", "2. Fringe (2008)", ...). Runs each candidate
 * through the keyed search and keeps every result scoring ≥ 60,
 * deduplicated. Requests are paced with one retry so a throttled response
 * can't silently drop a title. Returns [] when nothing matches. (src/lib/tmdb.ts)
 */
async function bestMatches(text: string, apiKey?: string): Promise<TmdbMatch[]> {
  if (!text) return [];
  const found: TmdbMatch[] = [];
  const seen = new Set<string>();
  // "Label: value" lines are caption metadata, not titles — skip them.
  // Dedupe BEFORE slicing (see dedupeYearSuffixedCandidates): a raw
  // .slice(0, 10) keeps only the first 5 distinct movies of a Top 10 list.
  const list = dedupeYearSuffixedCandidates(
    candidates(text).filter((c) => !/^[A-Za-z]{2,12}:/.test(c)),
  ).slice(0, 10);
  // Caption-level hint ("series"/"movie") breaks exact movie-vs-tv title ties.
  const tvHint = /\b(series|shows?|seasons?|episodes?)\b/i.test(text);
  const movieHint = /\bfilms?\b|\bmovies?\b/i.test(text);
  for (let i = 0; i < list.length; i++) {
    if (i > 0) await sleep(250);
    const candidate = list[i];
    let results: TmdbMatch[] | null = null;
    for (let attempt = 0; attempt < 2 && (!results || results.length === 0); attempt++) {
      try {
        results = apiKey ? await searchMulti(candidate, apiKey) : [];
      } catch {
        results = null;
      }
      if (!results || results.length === 0) await sleep(400);
    }
    if (!results) {
      // Diagnostic only: a candidate that yields nothing after its retries
      // is otherwise dropped silently, so the next transient miss (e.g. a
      // 429/timeout on one title) leaves no trace. Behaviour-neutral.
      console.warn(`process-queue: bestMatches: no result for candidate after retries: ${JSON.stringify(candidate)}`);
      continue;
    }
    let best: { match: TmdbMatch; total: number } | null = null;
    for (const r of results) {
      const s = score(r.title, candidate, apiKey ? r.popularity : 0);
      if (s < 60) continue;
      // +1 only breaks exact ties — it can never beat a genuinely higher score.
      const hintBonus = (tvHint && r.mediaType === "tv") || (movieHint && r.mediaType === "movie") ? 1 : 0;
      const total = s + hintBonus;
      if (!best || total > best.total) best = { match: r, total };
    }
    if (best) {
      const key = `${best.match.title.toLowerCase()}|${best.match.year}|${best.match.mediaType}`;
      if (!seen.has(key)) {
        seen.add(key);
        found.push(best.match);
      }
    }
  }
  return found;
}

/* ------------------------------------------------------------------ */
/* Row processing                                                      */
/* ------------------------------------------------------------------ */

interface QueueRow {
  id: string;
  user_id: string;
  url: string;
  push_token: string | null;
  /** Auto re-queues so far (backlog #98); 0 on rows never re-queued. */
  retry_count: number;
}

interface MovieItem {
  title: string;
  year: number;
  mediaType: "movie" | "tv";
  tmdbID: number;
  overview: string;
  posterPath: string;
  genres: string[];
  originalLanguage: string;
}

function toMovieItem(m: TmdbMatch): MovieItem {
  return {
    title: m.title,
    year: m.year,
    mediaType: m.mediaType,
    tmdbID: m.tmdbID,
    overview: m.overview,
    posterPath: m.posterPath,
    genres: m.genres,
    originalLanguage: m.originalLanguage,
  };
}

/**
 * Gemini fallback over HTTP: reuses the gemini-titles function instead of
 * duplicating its model/retry logic. gemini-titles caps itself at 30s, so a
 * 40s client-side timeout is a hard backstop. Returns the reason alongside
 * the titles so the caller can tell "no movies in this video" (no_movies)
 * from "Gemini is down" (transient / deadline / permanent) — previously
 * every failure collapsed to a bare null.
 */
type GeminiTitlesResult = {
  text: string | null;
  reason: "ok" | "transient" | "permanent" | "no_movies" | "deadline" | "unknown";
  httpStatus?: number;
  /** Retry-After Gemini asked for (ms), when reported. */
  retryAfterMs?: number;
};

async function callGeminiTitles(
  supabaseUrl: string,
  serviceKey: string,
  youtubeUrl: string,
): Promise<GeminiTitlesResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 40_000);
  try {
    const res = await fetch(`${supabaseUrl}/functions/v1/gemini-titles`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "apikey": serviceKey,
        "Authorization": `Bearer ${serviceKey}`,
      },
      body: JSON.stringify({ youtubeUrl }),
      signal: controller.signal,
    });
    if (!res.ok) return { text: null, reason: "unknown", httpStatus: res.status };
    const data = await res.json();
    const titles = data?.titles;
    const reason = ["ok", "transient", "permanent", "no_movies", "deadline"].includes(data?.reason)
      ? data.reason
      : "unknown";
    return {
      text: typeof titles === "string" && titles.trim() !== "" ? titles : null,
      reason,
      ...(typeof data?.status === "number" ? { httpStatus: data.status } : {}),
      ...(typeof data?.retryAfterMs === "number" ? { retryAfterMs: data.retryAfterMs } : {}),
    };
  } catch {
    return { text: null, reason: "transient" };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * YouTube import: oEmbed title (caption-first step), then TMDB match, then
 * Gemini fallback. Mirrors fetchYouTube in src/lib/importWorker.ts, minus
 * the duration check (oEmbed has no duration) and the per-match enrichment
 * (the local worker enriches the same rows on its next sync).
 */
async function processYouTubeRow(
  url: string,
  tmdbKey: string,
  gemini: { supabaseUrl: string; serviceKey: string },
  maxVideoSeconds: number | null = null,
  mayScan: () => Promise<boolean> = () => Promise.resolve(true),
): Promise<MovieItem[]> {
  if (!parseYouTubeId(url)) {
    throw new Error("That doesn't look like a YouTube link — use a watch, Shorts, or youtu.be link.");
  }
  const info = await fetchYouTubeTitle(url);
  if (!info) {
    throw new Error("Couldn't read that video (it may be private or removed).");
  }
  const match = await bestMatch(info.title, tmdbKey);
  if (match) return [toMovieItem(match)];

  // Pro video limits (5 min free, 10 min Pro): only an AI scan is
  // limited, so the check runs after the title match, as in the app.
  if (maxVideoSeconds !== null) {
    const seconds = await fetchYouTubeDurationSeconds(canonicalYouTubeUrl(url) ?? url);
    if (seconds !== null && seconds > maxVideoSeconds) {
      throw new Error(`Share a video up to ${Math.round(maxVideoSeconds / 60)} mins long.`);
    }
  }

  // The monthly AI scan limit, checked here on the server too (Dec 29
  // review), so a changed app or a failed check in the app can't scan for
  // free past the limit.
  if (!(await mayScan())) {
    throw new Error("You’ve used all your AI scans this month.");
  }

  // oEmbed title matched nothing — ask Gemini which movie titles the video
  // mentions or shows, then match each through TMDB. Gemini gets the
  // canonical watch URL (see canonicalYouTubeUrl), not the raw queued form.
  const geminiResult = await callGeminiTitles(gemini.supabaseUrl, gemini.serviceKey, canonicalYouTubeUrl(url) ?? url);
  const geminiText = geminiResult.text;
  if (!geminiText) {
    // Locked copy for the genuine "no movies" case. Any other failure
    // keeps the locked sentence but appends the reason (dashboard-only
    // row error, never user-facing copy) so the next outage is visible
    // in the row instead of indistinguishable from no-movies. A transient
    // / deadline failure throws structured (reason + status + Retry-After
    // on the error) so run() can re-queue it instead of failing the row.
    const suffix = geminiResult.reason === "no_movies"
      ? ""
      : ` (gemini: ${geminiResult.reason}${geminiResult.httpStatus !== undefined ? `, HTTP ${geminiResult.httpStatus}` : ""})`;
    const message = "Could not fetch any movie in this video." + suffix;
    if (geminiResult.reason === "transient" || geminiResult.reason === "deadline") {
      throw new GeminiTransientError(
        message,
        geminiResult.reason,
        geminiResult.httpStatus,
        geminiResult.retryAfterMs,
      );
    }
    throw new Error(message);
  }
  const matches = await bestMatches(geminiText, tmdbKey || undefined);
  // The same candidate list bestMatches ran internally: a Gemini title TMDB
  // couldn't match is saved unverified (title=raw, year 0, tmdbID 0).
  // Dedupe BEFORE slicing (see dedupeYearSuffixedCandidates): a raw
  // .slice(0, 10) keeps only the first 5 distinct movies of a Top 10 list.
  const rawCandidates = dedupeYearSuffixedCandidates(
    candidates(geminiText).filter((c) => !/^[A-Za-z]{2,12}:/.test(c)),
  ).slice(0, 10);
  const effectiveCandidates = dedupeYearSuffixedCandidates(rawCandidates.length > 0
    ? rawCandidates
    // Gemini returned an unparseable blob (e.g. all titles on one long
    // line): save the raw non-empty lines as unverified rather than
    // marking the row done with zero results.
    : geminiText.split("\n").map((l) => l.trim()).filter((l) => l.length > 0).slice(0, 10));
  const norm = (s: string) => s.toLowerCase().replace(/\s*\(\d{4}\)\s*$/, "").trim();
  const usedMatches = new Set<TmdbMatch>();
  const items: MovieItem[] = [];
  for (const candidate of effectiveCandidates) {
    const m = matches.find((x) => !usedMatches.has(x) && norm(x.title) === norm(candidate));
    if (m) {
      usedMatches.add(m);
      items.push(toMovieItem(m));
    } else {
      items.push({
        title: candidate,
        year: 0,
        mediaType: "movie",
        tmdbID: 0,
        overview: "",
        posterPath: "",
        genres: [],
        originalLanguage: "",
      });
    }
  }
  return items;
}

/** Writes processed movies to movie_cache + user_movies (service role). */
async function writeItems(
  sb: ReturnType<typeof createClient>,
  userId: string,
  url: string,
  items: MovieItem[],
): Promise<void> {
  const now = new Date().toISOString();
  const cacheRows = items.map((i) => ({
    tmdb_id: cacheIdFor(i),
    media_type: i.mediaType,
    title: i.title,
    year: i.year || null,
    overview: i.overview || null,
    poster_path: i.posterPath || null,
    genres: i.genres,
    original_language: i.originalLanguage || null,
    imdb_rating: null,
    updated_at: now,
  }));
  const { error: cacheError } = await sb
    .from("movie_cache")
    .upsert(cacheRows, { onConflict: "tmdb_id" });
  if (cacheError) throw new Error(`movie_cache upsert: ${cacheError.message}`);

  const userRows = items.map((i) => ({
    user_id: userId,
    tmdb_id: cacheIdFor(i),
    status: "watchlist",
    notes: "",
    reel_url: url,
    date_added: now,
    updated_at: now,
  }));
  const { error: userError } = await sb
    .from("user_movies")
    .upsert(userRows, { onConflict: "user_id,tmdb_id" });
  if (userError) throw new Error(`user_movies upsert: ${userError.message}`);
}

interface DoneRow {
  id: string;
  user_id: string;
  result: { added?: number } | null;
  push_token: string | null;
}

/**
 * Batched push: one notification per user for rows finished since the last
 * notification. Rows that added nothing, or have no push token, are marked
 * notified without a push — failures never notify (the local worker shows
 * those in the queue UI).
 */
async function batchPush(sb: ReturnType<typeof createClient>): Promise<void> {
  const { data: rows, error } = await sb
    .from("fetch_queue")
    .select("id,user_id,result,push_token")
    .eq("status", "done")
    .is("notified_at", null);
  if (error || !rows || rows.length === 0) return;

  const byUser = new Map<string, { ids: string[]; videos: number; movies: number; token: string | null }>();
  for (const r of rows as DoneRow[]) {
    let g = byUser.get(r.user_id);
    if (!g) {
      g = { ids: [], videos: 0, movies: 0, token: null };
      byUser.set(r.user_id, g);
    }
    g.ids.push(r.id);
    g.videos += 1;
    g.movies += Number(r.result?.added ?? 0) || 0;
    if (!g.token && typeof r.push_token === "string" && r.push_token !== "") {
      g.token = r.push_token;
    }
  }

  for (const g of byUser.values()) {
    if (g.movies > 0 && g.token) {
      try {
        await fetch(EXPO_PUSH_URL, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          // Harpreet's verbatim copy.
          body: JSON.stringify([{
            to: g.token,
            sound: "default",
            title: `🎬 ${g.movies} ${g.movies === 1 ? 'movie' : 'movies'} found from ${g.videos} ${g.videos === 1 ? 'video' : 'videos'}`,
            body: "Tap to view your watchlist",
            data: { screen: "watchlist" },
          }]),
        });
      } catch {
        // Notification is best-effort; still mark the rows notified below.
      }
    }
    await sb.from("fetch_queue").update({ notified_at: new Date().toISOString() }).in("id", g.ids);
  }
}

async function run(): Promise<number> {
  const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
  if (!supabaseUrl || !serviceKey) {
    console.error("process-queue: missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY");
    return 0;
  }
  const tmdbKey = Deno.env.get("TMDB_API_KEY") ?? "";
  const sb = createClient(supabaseUrl, serviceKey, { auth: { persistSession: false } });

  // Stuck rows: a server run that crashes mid-row leaves it 'processing'
  // forever — the claim select below only takes 'queued' rows, so it is
  // never retried. Re-queue 'processing' rows untouched for over 10 min
  // so a stuck row gets another chance. 10 min is far past any healthy
  // run (a server row takes seconds; the local worker's worst case is
  // ~3 min, and its claim refreshes updated_at, so a locally-processing
  // row is never this stale). YouTube rows only — the server only
  // processes those; a non-YouTube row must stay with the local worker.
  const STALE_PROCESSING_MS = 10 * 60_000;
  const staleCutoff = new Date(Date.now() - STALE_PROCESSING_MS).toISOString();
  const { error: staleError } = await sb
    .from("fetch_queue")
    .update({ status: "queued", retry_at: null })
    .eq("status", "processing")
    .lt("updated_at", staleCutoff)
    .or("url.like.%youtube.com%,url.like.%youtu.be%");
  if (staleError) {
    console.error(`process-queue: stale re-queue failed: ${staleError.message}`);
  }

  // Claim rows the app's local worker hasn't finished within the grace
  // window. YouTube-only in v1; everything else stays with the local worker.
  // A re-queued row is only claimed once its retry time arrives
  // (retry_at null = never re-queued, or cleared by the stale re-queue
  // above). The retry count rides along for the re-queue cap in the catch.
  const graceCutoff = new Date(Date.now() - CLAIM_GRACE_MS).toISOString();
  const nowIso = new Date().toISOString();
  const { data: candidateRows, error } = await sb
    .from("fetch_queue")
    .select("id,user_id,url,push_token,retry_count")
    .eq("status", "queued")
    .lt("created_at", graceCutoff)
    .or(`retry_at.is.null,retry_at.lte.${nowIso}`)
    .or("url.like.%youtube.com%,url.like.%youtu.be%")
    .order("created_at", { ascending: true })
    .limit(MAX_ROWS_PER_RUN * 5);
  if (error || !candidateRows) {
    if (error) console.error(`process-queue: claim select failed: ${error.message}`);
    return 0;
  }
  // Save My Movie Pro: Pro users' scans go first, oldest first within each
  // group. Still at most MAX_ROWS_PER_RUN rows per run.
  const plans = new Map<string, UserPlan | null>();
  for (const r of candidateRows as QueueRow[]) {
    if (!plans.has(r.user_id)) plans.set(r.user_id, await planFor(sb, r.user_id));
  }
  const isProRow = (r: QueueRow) => plans.get(r.user_id)?.plan === "pro";
  const rows = [
    ...(candidateRows as QueueRow[]).filter(isProRow),
    ...(candidateRows as QueueRow[]).filter((r) => !isProRow(r)),
  ].slice(0, MAX_ROWS_PER_RUN);

  let processed = 0;
  for (let i = 0; i < rows.length; i++) {
    // Harpreet's rate limits: 2s stagger between starts, max 3 per run.
    if (i > 0) await sleep(STAGGER_MS);
    const row = rows[i] as QueueRow;
    // Atomic claim — 0 rows affected means the app's local worker (or a
    // concurrent run) got there first.
    const { data: claimed } = await sb
      .from("fetch_queue")
      .update({ status: "processing" })
      .eq("id", row.id)
      .eq("status", "queued")
      .select("id");
    if (!claimed || claimed.length === 0) continue;

    try {
      const plan = plans.get(row.user_id) ?? null;
      const youtubeIdForScan = parseYouTubeId(row.url);
      const mayScan = async (): Promise<boolean> => {
        if (!plan || !youtubeIdForScan) return true;
        if (plan.scans_used < plan.scans_limit) return true;
        // A video already counted this month never counts again.
        const { data: month } = await sb.rpc("pro_month_start");
        if (!month) return true; // can't tell: let it through, as the app does
        const { data: counted } = await sb.from("scan_usage").select("youtube_id")
          .eq("user_id", row.user_id).eq("youtube_id", youtubeIdForScan)
          .eq("month", month).limit(1);
        return (counted ?? []).length > 0;
      };
      const found = await processYouTubeRow(row.url, tmdbKey, { supabaseUrl, serviceKey }, plan?.max_video_seconds ?? null, mayScan);
      // Free watchlist limit (25): movies already in the watchlist always
      // go through (they take no room); new ones only as many as fit. The
      // app shows the paywall for the rest when the user next adds a movie.
      let items = found;
      let notAdded = 0;
      if (plan && plan.watchlist_max !== null) {
        const room = Math.max(0, plan.watchlist_max - plan.server_watchlist_count);
        const ids = found.map(cacheIdFor);
        const { data: existing } = ids.length > 0
          ? await sb.from("user_movies").select("tmdb_id").eq("user_id", row.user_id)
            .eq("status", "watchlist").in("tmdb_id", ids)
          : { data: [] };
        const listed = new Set(((existing ?? []) as { tmdb_id: number }[]).map((r) => r.tmdb_id));
        const already = found.filter((m) => listed.has(cacheIdFor(m)));
        const fresh = found.filter((m) => !listed.has(cacheIdFor(m)));
        items = [...already, ...fresh.slice(0, room)];
        notAdded = Math.max(0, fresh.length - room);
        plan.server_watchlist_count += Math.min(fresh.length, room);
      }
      if (items.length > 0) await writeItems(sb, row.user_id, row.url, items);
      if (plan) {
        // One AI scan for a video that added movies (once per video per month).
        const youtubeId = parseYouTubeId(row.url);
        if (youtubeId && items.length > 0) {
          const { error: scanError } = await sb.from("scan_usage").upsert(
            { user_id: row.user_id, youtube_id: youtubeId, via: "queue" },
            { onConflict: "user_id,youtube_id,month", ignoreDuplicates: true },
          );
          if (scanError) console.error(`process-queue: scan count failed: ${scanError.message}`);
          else plan.scans_used += 1;
        }
        await logQueueEvent(sb, row.user_id, found.length > 0 ? "scan_done" : "scan_failed", found.length > 0 ? "queue" : "queue_no_movies");
      }
      const titles = [...new Set(items.map((x) => x.title))];
      await sb
        .from("fetch_queue")
        .update({
          status: "done",
          result: {
            titles,
            added: items.length,
            ...(notAdded > 0 ? { notAdded, watchlistFull: true } : {}),
          },
        })
        .eq("id", row.id);
      processed += 1;
    } catch (e) {
      // Transient Gemini failure (quota / outage / deadline): re-queue
      // the row for an automatic retry instead of failing it (backlog
      // #98, max 2 auto re-queues per row). The error text is kept on the
      // row; the next run only claims it once retry_at arrives. At the
      // cap — or for any non-transient failure — the row fails as before.
      const message = e instanceof Error && e.message ? e.message : "Something went wrong.";
      const retryCount = row.retry_count ?? 0;
      if (e instanceof GeminiTransientError && retryCount < MAX_AUTO_RETRIES) {
        const retryAtMs = computeRetryAt(e.reason, e.httpStatus, e.retryAfterMs, retryCount);
        const { error: requeueError } = await sb
          .from("fetch_queue")
          .update({
            status: "queued",
            retry_at: new Date(retryAtMs).toISOString(),
            retry_count: retryCount + 1,
            retry_reason: e.reason,
            retry_status: e.httpStatus ?? null,
            error: message,
          })
          .eq("id", row.id);
        if (requeueError) {
          console.error(`process-queue: re-queue failed for ${row.id}: ${requeueError.message}`);
          await sb.from("fetch_queue").update({ status: "failed", error: message }).eq("id", row.id);
        }
      } else {
        await sb.from("fetch_queue").update({ status: "failed", error: message }).eq("id", row.id);
        if (plans.get(row.user_id)) {
          await logQueueEvent(sb, row.user_id, "scan_failed", message.startsWith("Share a video up to") ? "queue_too_long" : "queue_error");
        }
      }
    }
  }

  try {
    await batchPush(sb);
  } catch (e) {
    console.error(`process-queue: batchPush failed: ${e instanceof Error ? e.message : e}`);
  }
  return processed;
}

Deno.serve(async (req: Request): Promise<Response> => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: CORS_HEADERS });
  }
  try {
    const processed = await run();
    return jsonResponse({ processed });
  } catch {
    return jsonResponse({ processed: 0 });
  }
});
