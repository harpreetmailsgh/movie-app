// Supabase Edge Function: buzz-around
//
// Server side of the Buzz Around feed in the Discover tab (plan:
// "Buzz Around: plan and guidelines"). Three actions, all POST JSON:
//
//  { "action": "weekly", "genre": "<genre>" }   (pg_cron, needs x-buzz-cron)
//    Hands-off weekly job for ONE genre (one call per genre keeps each call
//    inside the Edge Function time limit):
//      1. Find: fixed YouTube searches for the genre (Shorts + long videos,
//         English, safe search, posted in the last 60 days).
//      2. Filter: embeddable, not age-restricted, at least 1,000 views, not a
//         blocked channel, no reaction / recap / spoiler videos, the title
//         names the genre and says "movies" or "films", at most 2 videos per
//         channel per genre and 3 per channel in Buzz Around overall. No
//         channel-size filter (Harpreet, Dec 17).
//      3. No movie check here: YouTube search and filters only (Harpreet,
//         Dec 17: "Gemini should only be engaged when I click on save all
//         movies"). The movie list is found by the "movies" action below on
//         the first Save all tap, then kept on the row.
//      4. Add and retire: add the best new candidates by views per day, then
//         retire the lowest-scoring automatic videos (never one added in the
//         last 14 days) so Fresh finds stay at 20 per genre.
//      5. Log the counts in buzz_runs for the weekly summary.
//    Returns { added, removed, failed }.
//
//  { "action": "summary" }   (pg_cron, needs x-buzz-cron, Friday morning)
//    One push to the admin account's devices with the week's added /
//    removed / failed counts, using the app's push_tokens table. Users hear
//    about Fresh finds only in the one Friday 5 PM notification that
//    trending-push sends (Harpreet, Dec 17); this sends them nothing.
//
//  { "action": "notify", "videoId": "<buzz_videos.id>" }
//    Admin only: after a handpicked add, the app asks the admin "Send a
//    notification to users?" and calls this only on Yes. One push to every
//    user's device about that video.
//
//  User pushes are OFF until the app version with Discover is in the
//  stores (store users have no Discover screen). Set the secret
//  BUZZ_USER_PUSH=on to turn them on; until then notify answers off: true.
//
//  Daily limit (Harpreet's choice, Dec 13): at most one Discover push to
//  users per day (Toronto day). A push over the limit is skipped and
//  reported as capped, so the app can tell the admin. On by default; set
//  the secret BUZZ_DAILY_PUSH_CAP=off to turn it off. Every user push that
//  reached at least one device is logged in buzz_pushes.
//
//  { "action": "movies", "videoId": "<buzz_videos.id>" }
//    Any app user: the first "Save all movies to my watchlist" tap on a video.
//    Gemini reads that one video (gemini-titles -> TMDB, the same lookup as
//    the app's import), the list is kept on the row, and every later tap is
//    instant. Runs Gemini at most once per video.
//
//  { "action": "pull", "genre": "<genre>" }
//    Admin only: the Pull Fresh finds button. The weekly job for one genre,
//    run now (same search, title rule and limits).
//
//  { "action": "regions" }   (needs x-buzz-cron; run by hand once, Dec 28)
//    Saves YouTube's country lists (region_allowed / region_blocked) on every
//    live video. The weekly job also refreshes them for its genre each week.
//    The app hides a video in a country YouTube blocks it in (Harpreet,
//    Dec 26: "the app should not show any video blocked in users country").
//
//  { "action": "add", "youtubeUrl": "...", "genre": "<genre>" }
//    Handpicked add from the app's admin panel (no movie check: the list is
//    found on the first Save all tap, like Fresh finds). Only for the admin account
//    (checked from the caller's sign-in token, server side). Stores the
//    video as handpicked with a 10-day expiry; adding it again renews the
//    10 days.
//
// Env: SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY (built in),
//      TMDB_API_KEY (already set for process-queue), YOUTUBE_API_KEY (new,
//      YouTube Data API v3), BUZZ_USER_PUSH (optional, "on" to allow user
//      pushes). The pg_cron calls send a secret in the x-buzz-cron header;
//      it is made inside the database's Vault by the migration and checked
//      with buzz_cron_ok(), so nobody ever types or sees it.
// Deploy with JWT checking off (supabase functions deploy buzz-around
// --no-verify-jwt): the cron calls carry no sign-in, and the admin actions
// check the caller's sign-in token themselves.
// Never throws: every failure path returns HTTP 200 with an error field.

// @ts-ignore - Deno-only specifier; the app's tsc cannot resolve `npm:` imports.
// eslint-disable-next-line import/no-unresolved -- Deno resolves `npm:` at runtime.
import { createClient } from "npm:@supabase/supabase-js@2";

declare const Deno: {
  env: { get(key: string): string | undefined };
  serve(handler: (req: Request) => Promise<Response> | Response): void;
};

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type, x-buzz-cron",
};

const TMDB_BASE = "https://api.themoviedb.org/3";
const YT_API = "https://www.googleapis.com/youtube/v3";
const EXPO_PUSH_URL = "https://exp.host/--/api/v2/push/send";

export const GENRES = ["horror", "comedy", "action", "romance", "psych_thriller", "scifi", "time_travel", "mystery", "family", "suspense"] as const;
export type BuzzGenre = typeof GENRES[number];

/** Fixed searches per genre (plan section 1: "about 12 searches a week"). */
const SEARCHES: Record<BuzzGenre, string[]> = {
  horror: ["top 10 horror movies", "best horror movies to watch"],
  comedy: ["top 10 comedy movies", "best comedy movies to watch"],
  action: ["top 10 action movies", "best action movies to watch"],
  romance: ["top 10 romance movies", "best romantic movies to watch"],
  psych_thriller: ["top 10 psychological thriller movies", "best psychological thrillers to watch"],
  scifi: ["top 10 sci-fi movies", "best sci-fi movies to watch"],
  time_travel: ["top 10 time travel movies", "best time travel movies to watch"],
  mystery: ["top 10 mystery movies", "best mystery movies to watch"],
  family: ["top 10 family movies", "best family movies to watch"],
  suspense: ["top 10 suspense movies", "best suspense movies to watch"],
};

/**
 * Words that count as naming the genre in a video's title (Harpreet, Dec 17:
 * the title must name the genre and say "movies" or "films").
 */
const GENRE_WORDS: Record<BuzzGenre, RegExp> = {
  horror: /\bhorror\b/i,
  comedy: /\b(comedy|comedies)\b/i,
  action: /\baction\b/i,
  romance: /\b(romance|romantic|rom-?coms?)\b/i,
  psych_thriller: /\b(psychological|thrillers?)\b/i,
  scifi: /\b(sci-?fi|science fiction)\b/i,
  time_travel: /\btime[- ]travel\b/i,
  mystery: /\b(mystery|mysteries)\b/i,
  family: /\bfamily\b/i,
  suspense: /\b(suspense|suspenseful)\b/i,
};
const MOVIE_WORD = /\b(movies?|films?)\b/i;

/** A word that shows the video is a list of picks (Harpreet, Dec 17: "Tighten it"). */
const LIST_WORD = new RegExp(
  "\\b(top|best|must[- ]?(watch|see)|ranked|ranking|to watch|watch alone|underrated|hidden gems?|" +
    "recommendations?|you haven'?t seen|you need to (see|watch)|you should (see|watch))\\b" +
    "|\\b([2-9]|[1-4][0-9]|50)\\b",
  "i",
);
/** Not a list of movies: one short film, or a whole movie uploaded. */
const NOT_A_LIST = /\b(short(?:[- ]?\w+){0,2}[- ]?films?|shortfilms?|horror shorts?|full[\w\s-]{0,30}\b(movies?|films?))\b/i;
/** Lists of Indian-language movies, also inside hashtags (#hindidubbed). */
const NOT_ENGLISH_ANYWHERE = /(bollywood|tollywood|kollywood|hindi|tamil|telugu|malayalam|kannada|punjabi|bengali|marathi|dubbed)/i;
/** Titles in Hindi written in English letters. */
const NOT_ENGLISH_WORDS =
  /\b(mein|hai|bhi|jaoge|dekho|dekhna|dekh|zaroor|wali|sabse|kahani|aap|apni|apne|poori|sakte|sakta|akele|saath|sath)\b/i;
/** A list says movies/films (plural) or gives a count, so one movie's title doesn't pass. */
const PLURAL_OR_COUNT = /\b(movies|films)\b|\b([2-9]|[1-4][0-9]|50)\b/i;
/** Any letter outside the Latin alphabet (emoji and punctuation are fine). */
const NON_LATIN_LETTER = /(?!\p{Script=Latin})\p{L}/u;

/** The title names the genre and says movie(s) or film(s). Pure, for tests. */
export function titleFitsGenre(title: string, genre: BuzzGenre): boolean {
  return GENRE_WORDS[genre].test(title) && MOVIE_WORD.test(title);
}

/** The title reads like an English list of movies. Pure, for tests. */
export function titleIsEnglishList(title: string): boolean {
  if (!LIST_WORD.test(title)) return false;
  if (!PLURAL_OR_COUNT.test(title)) return false;
  if (NOT_A_LIST.test(title)) return false;
  if (NOT_ENGLISH_ANYWHERE.test(title)) return false;
  if (NOT_ENGLISH_WORDS.test(title)) return false;
  if (NON_LATIN_LETTER.test(title)) return false;
  return true;
}

/** Fresh finds (automatic) per genre, separate from Handpicked. */
export const PER_GENRE = 20;
/** Handpicked videos per genre (Harpreet, Dec 15: 10 handpicked, 20 fresh finds). */
export const HANDPICKED_LIMIT = 10;
const MAX_PER_CHANNEL_PER_GENRE = 2;
const MAX_PER_CHANNEL_OVERALL = 3;
const MIN_VIEWS = 1_000;
const POSTED_WITHIN_DAYS = 60;
const WEEKLY_TURNOVER = 10; // Harpreet, Dec 18: "Make that 10"
const PROTECT_NEW_DAYS = 14;
const HANDPICKED_DAYS = 10;
const SKIP_TITLE = /\b(reacts?|reaction|recap|ending explained|explained|spoilers?|trailer)\b/i;

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS_HEADERS, "Content-Type": "application/json" },
  });
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function timedFetch(url: string, init?: RequestInit, ms = 8_000): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

/* ------------------------------------------------------------------ */
/* YouTube helpers                                                     */
/* ------------------------------------------------------------------ */

export function parseYouTubeId(url: string): string | null {
  let u: URL;
  try {
    u = new URL(url.trim());
  } catch {
    return null;
  }
  const host = u.hostname.toLowerCase();
  const ok = (v: string | null) => (v && /^[A-Za-z0-9_-]{11}$/.test(v) ? v : null);
  if (host === "www.youtube.com" || host === "youtube.com" || host === "m.youtube.com") {
    if (u.pathname === "/watch") return ok(u.searchParams.get("v"));
    const m = u.pathname.match(/^\/(?:shorts|live|embed)\/([^/?#]+)/);
    return m ? ok(m[1]) : null;
  }
  if (host === "youtu.be") return ok(u.pathname.split("/").filter(Boolean)[0] ?? null);
  return null;
}

/** ISO 8601 duration ("PT1M5S") in seconds; 0 when unreadable. */
export function durationSeconds(iso: string | undefined): number {
  const m = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(iso ?? "");
  if (!m) return 0;
  return (Number(m[1] ?? 0) * 86400) + (Number(m[2] ?? 0) * 3600) + (Number(m[3] ?? 0) * 60) + Number(m[4] ?? 0);
}

/**
 * Short or long. YouTube answers /shorts/<id> with 200 for a Short and a
 * redirect to /watch for anything else; when that check can't run, any
 * video up to 3 minutes counts as a Short.
 */
async function videoFormat(id: string, seconds: number): Promise<"short" | "long"> {
  if (seconds > 180) return "long";
  try {
    const res = await timedFetch(`https://www.youtube.com/shorts/${id}`, { method: "HEAD", redirect: "manual" }, 5_000);
    if (res.status === 200) return "short";
    if (res.status >= 300 && res.status < 400) return "long";
  } catch { /* fall through */ }
  return seconds > 0 && seconds <= 180 ? "short" : "long";
}

interface YtVideo {
  id: string;
  title: string;
  channelId: string;
  channelTitle: string;
  publishedAt: string;
  thumbnail: string;
  seconds: number;
  views: number;
  embeddable: boolean;
  ageRestricted: boolean;
  language: string;
  madeForKids: boolean;
  /** YouTube's regionRestriction: only these countries may play it (null = no allow list). */
  regionAllowed: string[] | null;
  /** YouTube's regionRestriction: these countries may not play it (null = none). */
  regionBlocked: string[] | null;
}

/** ISO country codes from YouTube, upper case; null when YouTube gives no list. */
function countryList(v: unknown): string[] | null {
  if (!Array.isArray(v)) return null;
  return v.map((c) => String(c).toUpperCase()).filter((c) => /^[A-Z]{2}$/.test(c));
}

async function ytSearch(q: string, key: string, publishedAfter: string): Promise<string[]> {
  const params = new URLSearchParams({
    part: "snippet", q, type: "video", maxResults: "25", order: "relevance",
    publishedAfter, relevanceLanguage: "en", safeSearch: "strict",
    videoEmbeddable: "true", key,
  });
  const res = await timedFetch(`${YT_API}/search?${params}`);
  if (!res.ok) throw new Error(`youtube search ${res.status}`);
  const json = await res.json() as { items?: { id?: { videoId?: string } }[] };
  return (json.items ?? []).map((i) => i.id?.videoId ?? "").filter((v) => /^[A-Za-z0-9_-]{11}$/.test(v));
}

async function ytVideos(ids: string[], key: string): Promise<YtVideo[]> {
  const out: YtVideo[] = [];
  for (let i = 0; i < ids.length; i += 50) {
    const params = new URLSearchParams({
      part: "snippet,contentDetails,statistics,status", id: ids.slice(i, i + 50).join(","), key,
    });
    const res = await timedFetch(`${YT_API}/videos?${params}`);
    if (!res.ok) throw new Error(`youtube videos ${res.status}`);
    // deno-lint-ignore no-explicit-any
    const json = await res.json() as { items?: any[] };
    for (const v of json.items ?? []) {
      const sn = v.snippet ?? {};
      const th = sn.thumbnails ?? {};
      out.push({
        id: v.id,
        title: sn.title ?? "",
        channelId: sn.channelId ?? "",
        channelTitle: sn.channelTitle ?? "",
        publishedAt: sn.publishedAt ?? "",
        thumbnail: (th.maxres ?? th.standard ?? th.high ?? th.medium ?? th.default)?.url ?? "",
        seconds: durationSeconds(v.contentDetails?.duration),
        views: Number(v.statistics?.viewCount ?? 0) || 0,
        embeddable: v.status?.embeddable !== false,
        ageRestricted: v.contentDetails?.contentRating?.ytRating === "ytAgeRestricted",
        language: String(sn.defaultAudioLanguage ?? sn.defaultLanguage ?? ""),
        madeForKids: v.status?.madeForKids === true,
        regionAllowed: countryList(v.contentDetails?.regionRestriction?.allowed),
        regionBlocked: countryList(v.contentDetails?.regionRestriction?.blocked),
      });
    }
  }
  return out;
}

interface YtChannel { subs: number | null; logo: string }

/** Small logo for each channel (1 quota unit per 50 channels). */
async function ytChannels(ids: string[], key: string): Promise<Map<string, YtChannel>> {
  const out = new Map<string, YtChannel>();
  for (let i = 0; i < ids.length; i += 50) {
    const params = new URLSearchParams({ part: "snippet,statistics", id: ids.slice(i, i + 50).join(","), key });
    const res = await timedFetch(`${YT_API}/channels?${params}`);
    if (!res.ok) throw new Error(`youtube channels ${res.status}`);
    // deno-lint-ignore no-explicit-any
    const json = await res.json() as { items?: any[] };
    for (const c of json.items ?? []) {
      const hidden = c.statistics?.hiddenSubscriberCount === true;
      const th = c.snippet?.thumbnails ?? {};
      out.set(c.id, {
        subs: hidden ? null : Number(c.statistics?.subscriberCount ?? 0) || 0,
        logo: String((th.default ?? th.medium ?? th.high)?.url ?? ""),
      });
    }
  }
  return out;
}

/** Plan section 1 "Filter" + section 6 "Skip a video when". Pure, for tests. */
export function passesFilters(v: YtVideo, genre: BuzzGenre, blocked: Set<string>): boolean {
  if (!v.embeddable || v.ageRestricted || v.madeForKids) return false;
  if (blocked.has(v.channelId)) return false;
  if (SKIP_TITLE.test(v.title)) return false;
  if (!titleFitsGenre(v.title, genre)) return false;
  if (!titleIsEnglishList(v.title)) return false;
  if (v.language && !v.language.toLowerCase().startsWith("en")) return false;
  if (v.views < MIN_VIEWS) return false;
  return true;
}

export function viewsPerDay(views: number, postedAt: string, now = Date.now()): number {
  const t = Date.parse(postedAt);
  const days = Number.isFinite(t) ? Math.max(1, (now - t) / 86_400_000) : 30;
  return views / days;
}

/* ------------------------------------------------------------------ */
/* Movie check — same lookup as the app's import (gemini-titles, then  */
/* TMDB). Ported from process-queue, which ports src/lib/tmdb.ts.      */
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

export interface StoredMovie {
  title: string;
  year: number;
  mediaType: "movie" | "tv";
  tmdbID: number;
  overview: string;
  posterPath: string;
  genres: string[];
  originalLanguage: string;
}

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
 * Lines of Gemini's answer that are its own words, not titles
 * ("Here are the movies mentioned in the video:"). The app's import saves
 * those as unverified titles today; here they are dropped before matching.
 */
export function isPreambleLine(line: string): boolean {
  const t = line.trim();
  return /:\s*$/.test(t) || /^(here (are|is)|sure\b|okay\b|the (movies|films|titles)\b|this video\b)/i.test(t);
}

export function candidates(text: string): string[] {
  const ordered: string[] = [];
  const add = (value: string) => {
    let t = value.trim();
    t = t.replace(/^(\d{1,3}[.)]\s*|[-*•]\s*)+/, "");
    const variants = new Set<string>([t]);
    const inYearRange = (y: number) => y >= 1900 && y <= new Date().getFullYear();
    let ym: RegExpExecArray | null;
    if ((ym = /\s*\((\d{4})\)\s*$/.exec(t)) !== null && inYearRange(Number(ym[1]))) variants.add(t.slice(0, ym.index));
    if ((ym = /\s*[|\-–—:]\s*(\d{4})\s*$/.exec(t)) !== null && inYearRange(Number(ym[1]))) variants.add(t.slice(0, ym.index));
    if ((ym = /(?<![|\-–—:])\s+(\d{4})\s*$/.exec(t)) !== null && inYearRange(Number(ym[1]))) variants.add(t.slice(0, ym.index));
    for (const variant of variants) {
      let c = variant;
      c = c.replace(/[^\p{L}\p{N}\s'&:,-]/gu, "").replace(/\s+/g, " ").trim();
      c = c.replace(/[@#]\w+/g, "").trim();
      if (c.length < 2 || c.length > 60) continue;
      if (c.split(/\s+/).length > 8) continue;
      if (!ordered.includes(c)) ordered.push(c);
    }
  };
  for (const line of text.split("\n")) {
    if (!isPreambleLine(line)) add(line);
  }
  return ordered;
}

function normTitle(s: string): string {
  return s.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, " ").replace(/\s+/g, " ").trim();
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

export function dedupeYearSuffixedCandidates(list: string[]): string[] {
  const keyOf = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+\d{4}\s*$/, "").replace(/\s+/g, " ").trim();
  const byKey = new Map<string, string>();
  for (const c of list) {
    const key = keyOf(c);
    const prev = byKey.get(key);
    if (prev === undefined || c.length < prev.length) byKey.set(key, c);
  }
  return [...byKey.values()];
}

async function searchMulti(query: string, apiKey: string): Promise<TmdbMatch[] | null> {
  try {
    const url = `${TMDB_BASE}/search/multi?api_key=${encodeURIComponent(apiKey)}` +
      `&query=${encodeURIComponent(query)}&include_adult=false`;
    const res = await timedFetch(url, undefined, 6_000);
    if (!res.ok) return null;
    // deno-lint-ignore no-explicit-any
    const json = await res.json() as { results?: any[] };
    return (json.results ?? []).flatMap((item) => {
      const mediaType = item.media_type;
      const title = item.title ?? item.name;
      if ((mediaType !== "movie" && mediaType !== "tv") || !title) return [];
      const dateStr = item.release_date ?? item.first_air_date ?? "";
      return [{
        tmdbID: item.id, title, mediaType,
        year: parseInt(String(dateStr).slice(0, 4), 10) || 0,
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

/** Every confident TMDB match in Gemini's list (up to 25 titles). */
async function matchAll(text: string, apiKey: string): Promise<StoredMovie[]> {
  const list = dedupeYearSuffixedCandidates(
    candidates(text).filter((c) => !/^[A-Za-z]{2,12}:/.test(c)),
  ).slice(0, 25);
  const found: StoredMovie[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < list.length; i++) {
    if (i > 0) await sleep(250);
    let results: TmdbMatch[] | null = null;
    for (let attempt = 0; attempt < 2 && (!results || results.length === 0); attempt++) {
      results = await searchMulti(list[i], apiKey);
      if (!results || results.length === 0) await sleep(400);
    }
    if (!results) continue;
    let best: { m: TmdbMatch; s: number } | null = null;
    for (const r of results) {
      // Movies only for the button: a TV show breaks a tie, never wins one.
      const s = score(r.title, list[i], r.popularity) + (r.mediaType === "movie" ? 1 : 0);
      if (s >= 60 && (!best || s > best.s)) best = { m: r, s };
    }
    if (!best) continue;
    const key = `${best.m.mediaType}|${best.m.tmdbID}`;
    if (seen.has(key)) continue;
    seen.add(key);
    found.push({
      title: best.m.title, year: best.m.year, mediaType: best.m.mediaType,
      tmdbID: best.m.tmdbID, overview: best.m.overview, posterPath: best.m.posterPath,
      genres: best.m.genres, originalLanguage: best.m.originalLanguage,
    });
  }
  return found;
}

type CheckResult = { ok: true; movies: StoredMovie[] } | { ok: false; reason: string };

/** gemini-titles (the import's movie finder) + TMDB matching. */
async function checkMovies(youtubeId: string, env: Env): Promise<CheckResult> {
  try {
    const res = await timedFetch(`${env.supabaseUrl}/functions/v1/gemini-titles`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        apikey: env.serviceKey,
        Authorization: `Bearer ${env.serviceKey}`,
      },
      body: JSON.stringify({ youtubeUrl: `https://www.youtube.com/watch?v=${youtubeId}` }),
    }, 40_000);
    if (!res.ok) return { ok: false, reason: `gemini-titles HTTP ${res.status}` };
    const data = await res.json() as { titles?: string | null; reason?: string };
    if (typeof data.titles !== "string" || data.titles.trim() === "") {
      return data.reason === "no_movies" ? { ok: true, movies: [] } : { ok: false, reason: data.reason ?? "unknown" };
    }
    if (!env.tmdbKey) return { ok: false, reason: "TMDB_API_KEY not set" };
    return { ok: true, movies: await matchAll(data.titles, env.tmdbKey) };
  } catch {
    return { ok: false, reason: "timeout" };
  }
}

/* ------------------------------------------------------------------ */
/* Add / retire planning (pure, for tests)                             */
/* ------------------------------------------------------------------ */

export interface ActiveRow {
  id: string;
  handpicked: boolean;
  score: number;
  added_at: string;
  expires_at: string | null;
}

/** How many automatic videos the genre should hold, and how many to try to add. */
export function slotsToFill(active: ActiveRow[], now = Date.now()): { target: number; wantAdd: number } {
  // Fresh finds keep their own 20, whatever Handpicked holds.
  const auto = active.filter((r) => !r.handpicked).length;
  const target: number = PER_GENRE;
  const empty = Math.max(0, target - auto);
  // Weekly turnover only when there is something old enough to retire.
  const retirable = active.filter((r) => !r.handpicked && now - Date.parse(r.added_at) > PROTECT_NEW_DAYS * 86_400_000).length;
  return { target, wantAdd: target === 0 ? 0 : empty + Math.min(WEEKLY_TURNOVER, retirable) };
}

/** Automatic rows to retire after adding, lowest score first, never a new one. */
export function pickRetirements(autoRows: ActiveRow[], target: number, now = Date.now()): string[] {
  const extra = autoRows.length - target;
  if (extra <= 0) return [];
  return autoRows
    .filter((r) => !r.handpicked && now - Date.parse(r.added_at) > PROTECT_NEW_DAYS * 86_400_000)
    .sort((a, b) => a.score - b.score)
    .slice(0, extra)
    .map((r) => r.id);
}

/* ------------------------------------------------------------------ */
/* Actions                                                             */
/* ------------------------------------------------------------------ */

interface Env {
  supabaseUrl: string;
  serviceKey: string;
  anonKey: string;
  tmdbKey: string;
  ytKey: string;
  userPush: boolean;
  dailyCap: boolean;
}

function readEnv(): Env {
  return {
    supabaseUrl: Deno.env.get("SUPABASE_URL") ?? "",
    serviceKey: Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "",
    anonKey: Deno.env.get("SUPABASE_ANON_KEY") ?? "",
    tmdbKey: Deno.env.get("TMDB_API_KEY") ?? "",
    ytKey: Deno.env.get("YOUTUBE_API_KEY") ?? "",
    userPush: (Deno.env.get("BUZZ_USER_PUSH") ?? "off").toLowerCase() === "on",
    dailyCap: (Deno.env.get("BUZZ_DAILY_PUSH_CAP") ?? "on").toLowerCase() !== "off",
  };
}

/**
 * Saves YouTube's country lists (region_allowed / region_blocked) on live
 * videos: one genre, or every genre when genre is null. 1 quota unit per 50
 * videos. Returns a note on failure, else "".
 */
// deno-lint-ignore no-explicit-any
async function refreshRegions(sb: any, env: Env, genre: BuzzGenre | null): Promise<string> {
  try {
    if (!env.ytKey) return "regions: YOUTUBE_API_KEY not set";
    let q = sb.from("buzz_videos").select("id,youtube_id").eq("active", true);
    if (genre) q = q.eq("genre", genre);
    const { data, error } = await q;
    if (error) return `regions: ${error.message}`;
    const rows = (data ?? []) as { id: string; youtube_id: string }[];
    if (rows.length === 0) return "";
    const found = new Map((await ytVideos([...new Set(rows.map((r) => r.youtube_id))], env.ytKey)).map((v) => [v.id, v]));
    let bad = 0;
    for (const r of rows) {
      const v = found.get(r.youtube_id);
      if (!v) continue; // YouTube didn't return it (removed or private): leave the row as it is
      const { error: e } = await sb.from("buzz_videos")
        .update({ region_allowed: v.regionAllowed, region_blocked: v.regionBlocked }).eq("id", r.id);
      if (e) bad += 1;
    }
    return bad ? `regions: ${bad} updates failed` : "";
  } catch (e) {
    return `regions: ${e instanceof Error ? e.message : String(e)}`;
  }
}

async function runWeekly(genre: BuzzGenre, env: Env) {
  const sb = createClient(env.supabaseUrl, env.serviceKey);
  let added = 0, removed = 0, failed = 0;
  const notes: string[] = [];
  try {
    if (!env.ytKey) throw new Error("YOUTUBE_API_KEY not set");

    const [{ data: rows }, { data: blockedRows }, { data: allActive }] = await Promise.all([
      sb.from("buzz_videos").select("id,youtube_id,channel_id,handpicked,score,added_at,expires_at,active").eq("genre", genre),
      sb.from("blocked_channels").select("channel_id"),
      sb.from("buzz_videos").select("channel_id").eq("active", true),
    ]);
    const genreRows = (rows ?? []) as (ActiveRow & { youtube_id: string; channel_id: string | null; active: boolean })[];
    const active = genreRows.filter((r) => r.active);
    const known = new Set(genreRows.map((r) => r.youtube_id));
    const blocked = new Set(((blockedRows ?? []) as { channel_id: string }[]).map((b) => b.channel_id));
    const perChannelGenre = new Map<string, number>();
    for (const r of active) if (r.channel_id) perChannelGenre.set(r.channel_id, (perChannelGenre.get(r.channel_id) ?? 0) + 1);
    const perChannelAll = new Map<string, number>();
    for (const r of (allActive ?? []) as { channel_id: string | null }[]) {
      if (r.channel_id) perChannelAll.set(r.channel_id, (perChannelAll.get(r.channel_id) ?? 0) + 1);
    }

    const { wantAdd } = slotsToFill(active);
    if (wantAdd > 0) {
      // 1. Find
      const publishedAfter = new Date(Date.now() - POSTED_WITHIN_DAYS * 86_400_000).toISOString();
      const ids = new Set<string>();
      for (const q of SEARCHES[genre]) {
        for (const id of await ytSearch(q, env.ytKey, publishedAfter)) if (!known.has(id)) ids.add(id);
        // Shorts get their own search so the feed has both formats.
        for (const id of await ytSearch(`${q} #shorts`, env.ytKey, publishedAfter)) if (!known.has(id)) ids.add(id);
      }
      // 2. Filter
      const videos = await ytVideos([...ids], env.ytKey);
      const pool = videos
        .filter((v) => passesFilters(v, genre, blocked))
        .sort((a, b) => viewsPerDay(b.views, b.publishedAt) - viewsPerDay(a.views, a.publishedAt));

      // 3. Pick: best views per day first, channel limits kept. No movie check.
      const accepted: YtVideo[] = [];
      for (const v of pool) {
        if (accepted.length >= wantAdd) break;
        const chG = perChannelGenre.get(v.channelId) ?? 0;
        const chA = perChannelAll.get(v.channelId) ?? 0;
        if (chG >= MAX_PER_CHANNEL_PER_GENRE || chA >= MAX_PER_CHANNEL_OVERALL) continue;
        perChannelGenre.set(v.channelId, chG + 1);
        perChannelAll.set(v.channelId, chA + 1);
        accepted.push(v);
      }
      const channels = accepted.length > 0
        ? await ytChannels([...new Set(accepted.map((v) => v.channelId))], env.ytKey)
        : new Map<string, YtChannel>();

      // 4. Add
      for (const v of accepted) {
        const format = await videoFormat(v.id, v.seconds);
        const { error } = await sb.from("buzz_videos").insert({
          youtube_id: v.id,
          youtube_url: format === "short" ? `https://www.youtube.com/shorts/${v.id}` : `https://www.youtube.com/watch?v=${v.id}`,
          format, genre,
          title: v.title,
          channel_id: v.channelId,
          channel_name: v.channelTitle,
          channel_url: `https://www.youtube.com/channel/${v.channelId}`,
          channel_logo_url: channels.get(v.channelId)?.logo ?? "",
          language: v.language,
          thumbnail_url: v.thumbnail,
          youtube_posted_at: v.publishedAt || null,
          youtube_views: v.views,
          movies: [],
          handpicked: false,
          active: true,
          region_allowed: v.regionAllowed,
          region_blocked: v.regionBlocked,
          // Starts with the New boost; the daily score job refines it.
          score: 5 + Math.min(5, Math.log10(Math.max(1, viewsPerDay(v.views, v.publishedAt)))),
        });
        if (error) { failed += 1; notes.push(`${v.id}: insert ${error.message}`); } else added += 1;
      }
    }

    // 5. Retire (always, so Fresh finds never stay above 20).
    const { data: nowActive } = await sb.from("buzz_videos")
      .select("id,handpicked,score,added_at,expires_at").eq("genre", genre).eq("active", true);
    const act = (nowActive ?? []) as ActiveRow[];
    const tgt = slotsToFill(act).target;
    const retire = pickRetirements(act.filter((r) => !r.handpicked), tgt);
    if (retire.length > 0) {
      const { error } = await sb.from("buzz_videos")
        .update({ active: false, retired_at: new Date().toISOString() }).in("id", retire);
      if (error) { failed += 1; notes.push(`retire: ${error.message}`); } else removed = retire.length;
    }

    // 6. Refresh YouTube's country lists on the genre's live videos (they can change).
    const regionNote = await refreshRegions(sb, env, genre);
    if (regionNote) notes.push(regionNote);
  } catch (e) {
    failed += 1;
    notes.push(e instanceof Error ? e.message : String(e));
  }
  await sb.from("buzz_runs").insert({ genre, added, removed, failed, note: notes.join("; ").slice(0, 2000) });
  return { genre, added, removed, failed };
}

/** Start of today in Toronto, as a UTC timestamp (for the daily cap). */
export function torontoDayStartUtc(now = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Toronto", year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
  }).formatToParts(now);
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? 0);
  const asUtc = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"), get("second"));
  const offsetMs = asUtc - Math.floor(now.getTime() / 1000) * 1000;
  return new Date(Date.UTC(get("year"), get("month") - 1, get("day")) - offsetMs).toISOString();
}

// deno-lint-ignore no-explicit-any
type Sb = any;

/** Expo push to many tokens, 100 per request (Expo's limit). Returns how many were accepted. */
async function sendExpo(messages: Record<string, unknown>[]): Promise<number> {
  let sent = 0;
  for (let i = 0; i < messages.length; i += 100) {
    const chunk = messages.slice(i, i + 100);
    try {
      const res = await fetch(EXPO_PUSH_URL, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(chunk),
      });
      if (res.ok) sent += chunk.length;
    } catch { /* best effort */ }
  }
  return sent;
}

/** One push to every user's device, unless the daily cap is on and today's push already went. */
async function pushAllUsers(
  sb: Sb, env: Env, kind: "weekly" | "handpicked", title: string, body: string, videoId: string | null,
): Promise<{ sent: number; capped: boolean; off?: boolean }> {
  // Off until the app version with Discover is in the stores (store users
  // have no Discover screen to open). Turn on with BUZZ_USER_PUSH=on.
  if (!env.userPush) return { sent: 0, capped: false, off: true };
  if (env.dailyCap) {
    const { data: today } = await sb.from("buzz_pushes").select("id").gt("sent", 0).gte("sent_at", torontoDayStartUtc()).limit(1);
    if ((today ?? []).length > 0) return { sent: 0, capped: true };
  }
  const tokens: string[] = [];
  for (let from = 0; ; from += 1000) {
    const { data } = await sb.from("push_tokens").select("token").range(from, from + 999);
    const page = (data ?? []) as { token: string }[];
    tokens.push(...page.map((t) => t.token));
    if (page.length < 1000) break;
  }
  const unique = [...new Set(tokens)];
  const sent = await sendExpo(unique.map((to) => ({ to, sound: "default", title, body, data: { screen: "discover" } })));
  await sb.from("buzz_pushes").insert({ kind, video_id: videoId, tokens: unique.length, sent });
  return { sent, capped: false };
}

async function runSummary(env: Env) {
  const sb = createClient(env.supabaseUrl, env.serviceKey);
  const since = new Date(Date.now() - 7 * 86_400_000).toISOString();
  const { data: runs } = await sb.from("buzz_runs").select("id,added,removed,failed")
    .is("summarized_at", null).gte("ran_at", since);
  const list = (runs ?? []) as { id: number; added: number; removed: number; failed: number }[];
  const sum = list.reduce((a, r) => ({ added: a.added + r.added, removed: a.removed + r.removed, failed: a.failed + r.failed }), { added: 0, removed: 0, failed: 0 });
  const body = list.length === 0
    ? "The weekly job didn't run this week."
    : `${sum.added} added, ${sum.removed} removed, ${sum.failed} failed`;
  const { data: ids } = await sb.rpc("buzz_admin_user_ids");
  const userIds = (ids ?? []) as string[];
  let sent = 0;
  if (userIds.length > 0) {
    const { data: tokens } = await sb.from("push_tokens").select("token").in("user_id", userIds);
    sent = await sendExpo(((tokens ?? []) as { token: string }[]).map((t) => ({
      to: t.token, sound: "default", title: "Buzz Around this week", body, data: { screen: "discover" },
    })));
  }
  // Users hear about Fresh finds only in the one Friday 5 PM notification
  // that trending-push sends (Harpreet, Dec 17): no separate push here.
  if (list.length > 0) {
    await sb.from("buzz_runs").update({ summarized_at: new Date().toISOString() }).in("id", list.map((r) => r.id));
  }
  return { ...sum, runs: list.length, adminSent: sent };
}

async function oembed(id: string): Promise<{ title: string; author: string; authorUrl: string; thumb: string } | null> {
  try {
    const res = await timedFetch(`https://www.youtube.com/oembed?url=${encodeURIComponent(`https://www.youtube.com/watch?v=${id}`)}&format=json`);
    if (!res.ok) return null;
    const d = await res.json();
    return { title: d.title ?? "", author: d.author_name ?? "", authorUrl: d.author_url ?? "", thumb: d.thumbnail_url ?? "" };
  } catch {
    return null;
  }
}

async function runAdd(req: Request, body: { youtubeUrl?: unknown; genre?: unknown }, env: Env) {
  // The caller's own sign-in decides: is_buzz_admin() reads the email in
  // their token, so a changed app can't claim to be the admin.
  if (!(await isAdminCaller(req, env))) return { ok: false, error: "not_admin" };

  const genre = String(body.genre ?? "") as BuzzGenre;
  if (!GENRES.includes(genre)) return { ok: false, error: "bad_genre" };
  const url = String(body.youtubeUrl ?? "");
  const id = parseYouTubeId(url);
  if (!id) return { ok: false, error: "not_youtube" };

  const sb = createClient(env.supabaseUrl, env.serviceKey);
  const { data: hp } = await sb.from("buzz_videos").select("youtube_id,expires_at")
    .eq("genre", genre).eq("active", true).eq("handpicked", true);
  const live = ((hp ?? []) as { youtube_id: string; expires_at: string | null }[])
    .filter((r) => !r.expires_at || Date.parse(r.expires_at) > Date.now());
  if (live.some((r) => r.youtube_id === id)) return { ok: false, error: "already_added" };
  if (live.length >= HANDPICKED_LIMIT) return { ok: false, error: "handpicked_full", limit: HANDPICKED_LIMIT };

  let meta: { title: string; channelId: string | null; channelName: string; channelUrl: string; channelLogo: string; thumb: string; postedAt: string | null; views: number; seconds: number; language: string; regionAllowed: string[] | null; regionBlocked: string[] | null } | null = null;
  if (env.ytKey) {
    try {
      const [v] = await ytVideos([id], env.ytKey);
      if (v) {
        if (!v.embeddable) return { ok: false, error: "not_embeddable" };
        // English only for now (the app hides other languages, so it would never show).
        if (v.language && !v.language.toLowerCase().startsWith("en")) return { ok: false, error: "not_english", language: v.language };
        meta = {
          title: v.title, channelId: v.channelId, channelName: v.channelTitle,
          channelUrl: `https://www.youtube.com/channel/${v.channelId}`, channelLogo: "", thumb: v.thumbnail,
          postedAt: v.publishedAt || null, views: v.views, seconds: v.seconds, language: v.language,
          regionAllowed: v.regionAllowed, regionBlocked: v.regionBlocked,
        };
      }
    } catch { /* fall back to oEmbed */ }
  }
  if (meta?.channelId && env.ytKey) {
    try {
      meta.channelLogo = (await ytChannels([meta.channelId], env.ytKey)).get(meta.channelId)?.logo ?? "";
    } catch { /* no logo; the app shows the channel's first letter */ }
  }
  if (!meta) {
    const o = await oembed(id);
    if (!o) return { ok: false, error: "unreadable" };
    meta = {
      title: o.title, channelId: null, channelName: o.author, channelUrl: o.authorUrl, channelLogo: "",
      thumb: o.thumb || `https://i.ytimg.com/vi/${id}/hqdefault.jpg`, postedAt: null, views: 0,
      seconds: /\/shorts\//.test(url) ? 60 : 600, language: "",
      regionAllowed: null, regionBlocked: null,
    };
  }

  const format = /\/shorts\//.test(url) ? "short" : await videoFormat(id, meta.seconds);
  const expires = new Date(Date.now() + HANDPICKED_DAYS * 86_400_000).toISOString();
  const { data: saved, error } = await sb.from("buzz_videos").upsert({
    youtube_id: id,
    youtube_url: format === "short" ? `https://www.youtube.com/shorts/${id}` : `https://www.youtube.com/watch?v=${id}`,
    format, genre,
    title: meta.title,
    channel_id: meta.channelId,
    channel_name: meta.channelName,
    channel_url: meta.channelUrl,
    channel_logo_url: meta.channelLogo,
    language: meta.language,
    thumbnail_url: meta.thumb,
    youtube_posted_at: meta.postedAt,
    youtube_views: meta.views,
    movies: [],
    handpicked: true,
    active: true,
    retired_at: null,
    added_at: new Date().toISOString(),
    expires_at: expires,
    region_allowed: meta.regionAllowed,
    region_blocked: meta.regionBlocked,
  }, { onConflict: "youtube_id,genre" }).select("id").single();
  if (error || !saved) return { ok: false, error: "save_failed" };
  return { ok: true, id: saved.id, title: meta.title, movies: 0, expiresAt: expires };
}

async function cronSecretOk(secret: string, env: Env): Promise<boolean> {
  if (secret.length < 32) return false;
  const sb = createClient(env.supabaseUrl, env.serviceKey);
  const { data, error } = await sb.rpc("buzz_cron_ok", { p_secret: secret });
  return !error && data === true;
}

async function isAdminCaller(req: Request, env: Env): Promise<boolean> {
  const auth = req.headers.get("Authorization") ?? "";
  const asUser = createClient(env.supabaseUrl, env.anonKey, { global: { headers: { Authorization: auth } } });
  const { data } = await asUser.rpc("is_buzz_admin");
  return data === true;
}

/** Admin Delete in the Discover admin panel: takes a handpicked video off now. */
async function runRemove(req: Request, body: { videoId?: unknown }, env: Env) {
  if (!(await isAdminCaller(req, env))) return { ok: false, error: "not_admin" };
  const videoId = String(body.videoId ?? "");
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(videoId)) return { ok: false, error: "no_video" };
  const sb = createClient(env.supabaseUrl, env.serviceKey);
  const { data, error } = await sb.from("buzz_videos")
    .update({ active: false, retired_at: new Date().toISOString() })
    .eq("id", videoId).eq("handpicked", true).eq("active", true).select("id");
  if (error) return { ok: false, error: "remove_failed" };
  if (!data || data.length === 0) return { ok: false, error: "no_video" };
  return { ok: true };
}

/**
 * First Save all tap on a video: Gemini reads that one video, the list is
 * kept on the row, and later taps get it straight back. Any app user; only
 * live videos; Gemini runs at most once per video (a failure keeps nothing,
 * so the next tap tries again).
 */
async function runMovies(body: { videoId?: unknown }, env: Env) {
  const videoId = String(body.videoId ?? "");
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(videoId)) return { ok: false, error: "no_video" };
  const sb = createClient(env.supabaseUrl, env.serviceKey);
  const { data: v } = await sb.from("buzz_videos").select("id,youtube_id,movies,active,expires_at")
    .eq("id", videoId).maybeSingle();
  if (!v || !v.active || (v.expires_at && Date.parse(v.expires_at) <= Date.now())) return { ok: false, error: "no_video" };
  const stored = Array.isArray(v.movies) ? v.movies as StoredMovie[] : [];
  if (stored.length > 0) return { ok: true, movies: stored };
  const check = await checkMovies(String(v.youtube_id), env);
  if (!check.ok) return { ok: false, error: "check_failed" };
  if (check.movies.length === 0) return { ok: false, error: "no_movies" };
  await sb.from("buzz_videos").update({ movies: check.movies }).eq("id", videoId);
  return { ok: true, movies: check.movies };
}

/**
 * Admin Pull Fresh finds button (Harpreet, Dec 18): the weekly job for one
 * genre, run now. Admin only, checked from the caller's sign-in token. The
 * app pulls "All genres" one genre per call, to stay inside the time limit.
 */
async function runPull(req: Request, body: { genre?: unknown }, env: Env) {
  if (!(await isAdminCaller(req, env))) return { ok: false, error: "not_admin" };
  const genre = String(body.genre ?? "") as BuzzGenre;
  if (!GENRES.includes(genre)) return { ok: false, error: "bad_genre" };
  return { ok: true, ...(await runWeekly(genre, env)) };
}

async function runNotify(req: Request, body: { videoId?: unknown }, env: Env) {
  if (!(await isAdminCaller(req, env))) return { ok: false, error: "not_admin" };
  const sb = createClient(env.supabaseUrl, env.serviceKey);
  const { data: v } = await sb.from("buzz_videos").select("id,title,active,handpicked")
    .eq("id", String(body.videoId ?? "")).maybeSingle();
  if (!v || !v.active) return { ok: false, error: "no_video" };
  const r = await pushAllUsers(sb, env, "handpicked", "New video in Discover", `New pick in Buzz Around: ${String(v.title).slice(0, 90)}`, v.id);
  return { ok: true, ...r };
}

Deno.serve(async (req: Request): Promise<Response> => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS_HEADERS });
  if (req.method !== "POST") return jsonResponse({ ok: false, error: "post_only" });
  const env = readEnv();
  let body: { action?: unknown; genre?: unknown; youtubeUrl?: unknown; videoId?: unknown };
  try {
    body = await req.json();
  } catch {
    return jsonResponse({ ok: false, error: "bad_json" });
  }
  try {
    if (body.action === "add") return jsonResponse(await runAdd(req, body, env));
    if (body.action === "notify") return jsonResponse(await runNotify(req, body, env));
    if (body.action === "remove") return jsonResponse(await runRemove(req, body, env));
    if (body.action === "movies") return jsonResponse(await runMovies(body, env));
    if (body.action === "pull") return jsonResponse(await runPull(req, body, env));
    // Weekly and summary only for the scheduled calls.
    // The secret lives only in the database's Vault (made there, never
    // typed anywhere); the cron jobs read it from Vault and this checks it.
    const secret = req.headers.get("x-buzz-cron") ?? "";
    if (!(await cronSecretOk(secret, env))) return jsonResponse({ ok: false, error: "forbidden" });
    if (body.action === "summary") return jsonResponse({ ok: true, ...(await runSummary(env)) });
    if (body.action === "regions") {
      const sb = createClient(env.supabaseUrl, env.serviceKey);
      const note = await refreshRegions(sb, env, null);
      return jsonResponse({ ok: note === "", note });
    }
    if (body.action === "weekly") {
      const genre = String(body.genre ?? "") as BuzzGenre;
      if (!GENRES.includes(genre)) return jsonResponse({ ok: false, error: "bad_genre" });
      return jsonResponse({ ok: true, ...(await runWeekly(genre, env)) });
    }
    return jsonResponse({ ok: false, error: "unknown_action" });
  } catch (e) {
    return jsonResponse({ ok: false, error: e instanceof Error ? e.message : "error" });
  }
});
