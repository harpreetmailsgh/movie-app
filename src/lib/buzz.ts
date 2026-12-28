import AsyncStorage from '@react-native-async-storage/async-storage';
import type { Session } from '@supabase/supabase-js';
import { getSupabase } from './supabase';
import { getCountryCode } from './trending';
import {
  fixtureAddHandpicked, fixtureBuzzVideos, fixtureFindMovies, fixturePullFreshFinds, fixtureRemoveHandpicked, isBuzzFixture,
} from './buzzFixture';
import type { Movie } from './types';

/**
 * Buzz Around (Discover tab): YouTube Shorts and long videos of top-movie
 * lists, picked by the weekly job (Fresh finds) or by the admin (Handpicked).
 *
 * Freshness: the feed is read from Supabase every time the Discover tab is
 * opened, every time the app comes back to the foreground on it, and on
 * pull-to-refresh. The AsyncStorage copy is only shown while that read is
 * in flight, so a video added on the server shows for every user on their
 * next open, with no app update. There is no weekly cache like Trending's.
 */

export type BuzzGenre =
  | 'horror' | 'comedy' | 'action' | 'romance' | 'psych_thriller' | 'scifi' | 'time_travel'
  | 'mystery' | 'family' | 'suspense';
export type BuzzFilter = 'all' | BuzzGenre;

export const BUZZ_GENRES: { id: BuzzGenre; label: string }[] = [
  { id: 'horror', label: 'Horror' },
  { id: 'comedy', label: 'Comedy' },
  { id: 'action', label: 'Action' },
  { id: 'romance', label: 'Romance' },
  { id: 'psych_thriller', label: 'Psychological thriller' },
  { id: 'scifi', label: 'Sci-fi' },
  { id: 'time_travel', label: 'Time travel' },
  { id: 'mystery', label: 'Mystery' },
  { id: 'family', label: 'Family' },
  { id: 'suspense', label: 'Suspense' },
];

export const BUZZ_FILTERS: { id: BuzzFilter; label: string }[] = [
  { id: 'all', label: 'All' },
  ...BUZZ_GENRES,
];

/** Up to 10 handpicked videos per genre (the admin deletes one to add more). */
export const HANDPICKED_LIMIT = 10;
/** Up to 20 Fresh finds per genre, on top of the handpicked ones. */
export const FRESH_LIMIT = 20;
/** Discover shows English videos only for now; a video with no known language is kept. */
export const BUZZ_LANGUAGES = ['en'];
/** Videos shown before scrolling, and how many more each scroll adds. */
export const PAGE_SIZE = 20;
const NEW_FOR_MS = 7 * 86_400_000;

/** The admin account (server checks this too, in is_buzz_admin()). */
export const BUZZ_ADMIN_EMAIL = 'aitbconsulting@gmail.com';

export interface BuzzMovie {
  title: string;
  year: number;
  mediaType: 'movie' | 'tv';
  tmdbID: number;
  overview: string;
  posterPath: string;
  genres: string[];
  originalLanguage: string;
}

export interface BuzzVideo {
  id: string;
  youtubeId: string;
  youtubeUrl: string;
  format: 'short' | 'long';
  genre: BuzzGenre;
  title: string;
  channelName: string;
  channelUrl: string;
  /** The channel's small logo from YouTube; empty when unknown (the app then shows the first letter). */
  channelLogoUrl: string;
  thumbnailUrl: string;
  postedAt: string | null;
  addedAt: string;
  movies: BuzzMovie[];
  score: number;
  handpicked: boolean;
  /** The video's language from YouTube ('en', 'hi', ...); empty when unknown. */
  language: string;
  /** YouTube: only these countries may play it (null = no allow list). Optional: older cached lists lack it. */
  regionAllowed?: string[] | null;
  /** YouTube: these countries may not play it (null = none). */
  regionBlocked?: string[] | null;
}

export type BuzzList = 'handpicked' | 'fresh';

const CACHE_KEY = 'buzz.cache.v1';
const COLUMNS =
  'id,youtube_id,youtube_url,format,genre,title,channel_name,channel_url,channel_logo_url,thumbnail_url,youtube_posted_at,added_at,movies,score,handpicked,language,region_allowed,region_blocked';

// A row as PostgREST returns it.
type Row = Record<string, unknown>;

function fromRow(r: Row): BuzzVideo {
  return {
    id: String(r.id),
    youtubeId: String(r.youtube_id ?? ''),
    youtubeUrl: String(r.youtube_url ?? ''),
    format: r.format === 'long' ? 'long' : 'short',
    genre: String(r.genre) as BuzzGenre,
    title: String(r.title ?? ''),
    channelName: String(r.channel_name ?? ''),
    channelUrl: String(r.channel_url ?? ''),
    channelLogoUrl: String(r.channel_logo_url ?? ''),
    thumbnailUrl: String(r.thumbnail_url ?? '') || `https://i.ytimg.com/vi/${String(r.youtube_id)}/hqdefault.jpg`,
    postedAt: r.youtube_posted_at ? String(r.youtube_posted_at) : null,
    addedAt: String(r.added_at ?? new Date().toISOString()),
    movies: Array.isArray(r.movies) ? (r.movies as BuzzMovie[]) : [],
    score: Number(r.score ?? 0),
    handpicked: r.handpicked === true,
    language: String(r.language ?? ''),
    regionAllowed: Array.isArray(r.region_allowed) ? (r.region_allowed as string[]) : null,
    regionBlocked: Array.isArray(r.region_blocked) ? (r.region_blocked as string[]) : null,
  };
}

/** Last list read, shown instantly while a fresh read loads. */
export async function loadCachedBuzz(): Promise<BuzzVideo[] | null> {
  try {
    const raw = await AsyncStorage.getItem(CACHE_KEY);
    return raw ? (JSON.parse(raw) as BuzzVideo[]) : null;
  } catch {
    return null;
  }
}

/** Reads the live list from Supabase (row rules hide retired and expired videos). Throws on failure. */
export async function fetchBuzzVideos(): Promise<BuzzVideo[]> {
  if (isBuzzFixture()) return fixtureBuzzVideos();
  const sb = getSupabase();
  if (!sb) throw new Error('not_configured');
  const { data, error } = await sb
    .from('buzz_videos')
    .select(COLUMNS)
    .eq('active', true)
    .order('added_at', { ascending: false })
    .limit(1000);
  if (error) throw error;
  // Same country check as Trending (Harpreet, Dec 27: "I don't want 2
  // different logics"; no country found = show every video).
  const country = await getCountryCode();
  const list = ((data ?? []) as Row[]).map(fromRow).filter(inShownLanguage).filter((v) => playableIn(v, country));
  void AsyncStorage.setItem(CACHE_KEY, JSON.stringify(list)).catch(() => {});
  return list;
}

/**
 * YouTube lets this video play in the country (Harpreet, Dec 26: "the app
 * should not show any video blocked in users country"). No country found, or
 * no lists from YouTube, = shown.
 */
export function playableIn(v: { regionAllowed?: string[] | null; regionBlocked?: string[] | null }, country: string | null): boolean {
  if (!country) return true;
  const c = country.toUpperCase();
  if (v.regionBlocked && v.regionBlocked.includes(c)) return false;
  if (v.regionAllowed && !v.regionAllowed.includes(c)) return false;
  return true;
}

/** English only for now: a video in another language is left out; unknown language is kept. */
export function inShownLanguage(v: BuzzVideo): boolean {
  const lang = v.language.toLowerCase().split('-')[0];
  return !lang || BUZZ_LANGUAGES.includes(lang);
}

/** Counts a save or a play for the buzz score (once per user, video and day). Never throws. */
export async function recordBuzzEvent(videoId: string, kind: 'save' | 'play'): Promise<void> {
  if (isBuzzFixture()) return;
  try {
    const sb = getSupabase();
    if (!sb) return;
    await sb.rpc('record_buzz_event', { p_video_id: videoId, p_kind: kind });
  } catch {
    /* best effort */
  }
}

export function isBuzzAdmin(session: Session | null): boolean {
  const user = session?.user;
  if (!user || user.is_anonymous) return false;
  return (user.email ?? '').toLowerCase() === BUZZ_ADMIN_EMAIL;
}

export type AddResult =
  | { ok: true; id: string; title: string; movies: number }
  | { ok: false; message: string };

const ADD_ERRORS: Record<string, string> = {
  not_admin: 'Only the admin account can add to Buzz Around.',
  bad_url: 'That doesn\'t look like a YouTube video link.',
  bad_genre: 'Pick a genre first.',
  handpicked_full: 'This genre already has 10 handpicked videos. Delete one first.',
  already_added: 'This video is already in Discover.',
  not_embeddable: 'This video can\'t be played inside the app, so it can\'t be added.',
  not_english: 'This video isn\'t in English. Discover shows English videos only for now.',
  no_movies: 'No movies were found in this video, so it wasn\'t added.',
  save_failed: 'The video couldn\'t be saved. Please try again.',
};

function addError(code: string, genre: BuzzGenre): string {
  if (code === 'handpicked_full') {
    const label = BUZZ_GENRES.find((g) => g.id === genre)?.label ?? 'This genre';
    return `${label} already has ${HANDPICKED_LIMIT} handpicked videos. Delete one first.`;
  }
  return ADD_ERRORS[code] ?? 'The video couldn\'t be added.';
}

/** Admin only: removes a handpicked video from Discover (the server checks the admin). */
export async function removeHandpicked(videoId: string): Promise<{ ok: true } | { ok: false; message: string }> {
  if (isBuzzFixture()) {
    fixtureRemoveHandpicked(videoId);
    return { ok: true };
  }
  const sb = getSupabase();
  if (!sb) return { ok: false, message: 'The app isn\'t connected to the server.' };
  try {
    const { data, error } = await sb.functions.invoke('buzz-around', { body: { action: 'remove', videoId } });
    const d = (data ?? {}) as { ok?: boolean; error?: string };
    if (error || !d.ok) {
      return { ok: false, message: d.error === 'not_admin' ? ADD_ERRORS.not_admin : 'The video couldn\'t be deleted. Please try again.' };
    }
    return { ok: true };
  } catch {
    return { ok: false, message: 'The video couldn\'t be deleted. Please try again.' };
  }
}

/** Days a handpicked video has left before it is removed (10 days from when it was added). */
export function handpickedDaysLeft(v: BuzzVideo, now = Date.now()): number {
  const t = Date.parse(v.addedAt);
  if (Number.isNaN(t)) return 10;
  return Math.max(0, Math.ceil((t + 10 * 86_400_000 - now) / 86_400_000));
}

/** Admin only: adds a handpicked video (the server checks the admin and finds the movies). */
export async function addHandpicked(youtubeUrl: string, genre: BuzzGenre): Promise<AddResult> {
  if (isBuzzFixture()) {
    const r = await fixtureAddHandpicked(youtubeUrl, genre);
    if (!r.ok) return { ok: false, message: addError(r.error, genre) };
    return r;
  }
  const sb = getSupabase();
  if (!sb) return { ok: false, message: 'The app isn\'t connected to the server.' };
  try {
    const { data, error } = await sb.functions.invoke('buzz-around', {
      body: { action: 'add', genre, youtubeUrl },
    });
    if (error) return { ok: false, message: 'The server couldn\'t add this video. Please try again.' };
    const d = (data ?? {}) as { ok?: boolean; id?: string; title?: string; movies?: number; error?: string };
    if (!d.ok || !d.id) return { ok: false, message: addError(d.error ?? '', genre) };
    return { ok: true, id: d.id, title: d.title ?? '', movies: d.movies ?? 0 };
  } catch {
    return { ok: false, message: 'The server couldn\'t add this video. Please try again.' };
  }
}

export type PullResult =
  | { ok: true; added: number; removed: number }
  | { ok: false; message: string };

/**
 * Admin only: runs the weekly Fresh finds search for one genre now (same
 * search and title rule, fills the genre up to 20). The server checks the
 * admin. "All genres" calls this once per genre, one after another, so each
 * call stays inside the server's time limit.
 */
export async function pullFreshFinds(genre: BuzzGenre): Promise<PullResult> {
  if (isBuzzFixture()) return fixturePullFreshFinds(genre);
  const sb = getSupabase();
  if (!sb) return { ok: false, message: 'The app isn\'t connected to the server.' };
  try {
    const { data, error } = await sb.functions.invoke('buzz-around', { body: { action: 'pull', genre } });
    const d = (data ?? {}) as { ok?: boolean; added?: number; removed?: number; failed?: number; error?: string };
    if (error || !d.ok) {
      return { ok: false, message: d.error === 'not_admin' ? ADD_ERRORS.not_admin : 'The pull didn\'t finish. Please try again.' };
    }
    if ((d.failed ?? 0) > 0 && (d.added ?? 0) === 0) return { ok: false, message: 'YouTube didn\'t answer. Please try again later.' };
    return { ok: true, added: d.added ?? 0, removed: d.removed ?? 0 };
  } catch {
    return { ok: false, message: 'The pull didn\'t finish. Please try again.' };
  }
}

export type FindMoviesResult =
  | { ok: true; movies: BuzzMovie[] }
  | { ok: false; reason: 'no_movies' | 'failed' };

/**
 * The first "Save all movies to my watchlist" tap on a video with no movie
 * list: the server reads that one video with Gemini (about 20-40 seconds),
 * keeps the list on the video and returns it. Later taps, by anyone, get the
 * kept list straight back.
 */
export async function findMovies(video: BuzzVideo): Promise<FindMoviesResult> {
  if (isBuzzFixture()) return fixtureFindMovies(video);
  const sb = getSupabase();
  if (!sb) return { ok: false, reason: 'failed' };
  try {
    const { data, error } = await sb.functions.invoke('buzz-around', { body: { action: 'movies', videoId: video.id } });
    const d = (data ?? {}) as { ok?: boolean; movies?: unknown; error?: string };
    if (error || !d.ok) return { ok: false, reason: d.error === 'no_movies' ? 'no_movies' : 'failed' };
    const movies = Array.isArray(d.movies) ? (d.movies as BuzzMovie[]) : [];
    return movies.length > 0 ? { ok: true, movies } : { ok: false, reason: 'no_movies' };
  } catch {
    return { ok: false, reason: 'failed' };
  }
}

export type NotifyResult =
  | { ok: true; sent: number; capped: boolean }
  | { ok: false; message: string };

/** Admin only: one push to every user about a handpicked video. The daily limit is checked on the server. */
let fixtureNotifies = 0;
export async function notifyUsers(videoId: string): Promise<NotifyResult> {
  // Test builds: the first Yes sends, later ones hit the daily limit.
  if (isBuzzFixture()) return { ok: true, sent: fixtureNotifies++ === 0 ? 3 : 0, capped: fixtureNotifies > 1 };
  const sb = getSupabase();
  if (!sb) return { ok: false, message: 'The app isn\'t connected to the server.' };
  try {
    const { data, error } = await sb.functions.invoke('buzz-around', { body: { action: 'notify', videoId } });
    const d = (data ?? {}) as { ok?: boolean; sent?: number; capped?: boolean };
    if (error || !d.ok) return { ok: false, message: 'The notification couldn\'t be sent.' };
    return { ok: true, sent: d.sent ?? 0, capped: d.capped === true };
  } catch {
    return { ok: false, message: 'The notification couldn\'t be sent.' };
  }
}

// ---------------------------------------------------------------------------
// Feed building (pure; covered by the Discover Maestro flow and fixture data)
// ---------------------------------------------------------------------------

export function isNewVideo(v: BuzzVideo, now = Date.now()): boolean {
  const t = Date.parse(v.addedAt);
  return !Number.isNaN(t) && now - t < NEW_FOR_MS;
}

/** "Posted 2 months ago" from YouTube's publish date. */
export function postedAgo(iso: string | null, now = Date.now()): string | null {
  if (!iso) return null;
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return null;
  const days = Math.max(0, Math.floor((now - t) / 86_400_000));
  const unit = (n: number, w: string) => `Posted ${n} ${w}${n === 1 ? '' : 's'} ago`;
  if (days < 1) return 'Posted today';
  if (days < 7) return unit(days, 'day');
  if (days < 30) return unit(Math.floor(days / 7), 'week');
  if (days < 365) return unit(Math.floor(days / 30), 'month');
  return unit(Math.floor(days / 365), 'year');
}

/** Moves a video down when it would follow one from the same channel. */
export function spreadChannels(list: BuzzVideo[]): BuzzVideo[] {
  const out = [...list];
  for (let i = 1; i < out.length; i++) {
    if (out[i].channelName && out[i].channelName === out[i - 1].channelName) {
      const j = out.findIndex((v, k) => k > i && v.channelName !== out[i - 1].channelName);
      if (j > i) {
        const [moved] = out.splice(j, 1);
        out.splice(i, 0, moved);
      }
    }
  }
  return out;
}

function genreSections(videos: BuzzVideo[], genre: BuzzGenre): { handpicked: BuzzVideo[]; fresh: BuzzVideo[] } {
  const mine = videos.filter((v) => v.genre === genre);
  const handpicked = mine
    .filter((v) => v.handpicked)
    .sort((a, b) => Date.parse(b.addedAt) - Date.parse(a.addedAt));
  // Up to 10 handpicked (newest first) and, separately, up to 20 Fresh finds.
  const fresh = mine
    .filter((v) => !v.handpicked)
    .sort((a, b) => b.score - a.score)
    .slice(0, FRESH_LIMIT);
  return { handpicked: handpicked.slice(0, HANDPICKED_LIMIT), fresh };
}

/** Genres take turns: first of each genre, then second of each, and so on. */
function takeTurns(lists: BuzzVideo[][]): BuzzVideo[] {
  const out: BuzzVideo[] = [];
  const seen = new Set<string>();
  const longest = Math.max(0, ...lists.map((l) => l.length));
  for (let i = 0; i < longest; i++) {
    for (const l of lists) {
      const v = l[i];
      if (v && !seen.has(v.youtubeId)) {
        seen.add(v.youtubeId);
        out.push(v);
      }
    }
  }
  return out;
}

export interface BuzzSections {
  handpicked: BuzzVideo[];
  fresh: BuzzVideo[];
}

export function buildSections(videos: BuzzVideo[], filter: BuzzFilter): BuzzSections {
  if (filter !== 'all') {
    const s = genreSections(videos, filter);
    return { handpicked: spreadChannels(s.handpicked), fresh: spreadChannels(s.fresh) };
  }
  const per = BUZZ_GENRES.map((g) => genreSections(videos, g.id));
  const handpicked = takeTurns(per.map((s) => s.handpicked));
  const shown = new Set(handpicked.map((v) => v.youtubeId));
  const fresh = takeTurns(per.map((s) => s.fresh)).filter((v) => !shown.has(v.youtubeId));
  return { handpicked: spreadChannels(handpicked), fresh: spreadChannels(fresh) };
}

export type FeedRow =
  | { key: string; kind: 'shorts'; items: BuzzVideo[] }
  | { key: string; kind: 'long'; item: BuzzVideo };

/**
 * Shorts go two to a row as tall tiles; a long video takes a full row, at
 * most once every 2 rows of Shorts (sooner only when no Shorts are left).
 */
export function layoutRows(list: BuzzVideo[], prefix: string): FeedRow[] {
  const shorts = list.filter((v) => v.format === 'short');
  const longs = list.filter((v) => v.format === 'long');
  const pos = new Map(list.map((v, i) => [v.id + v.genre, i]));
  const rows: FeedRow[] = [];
  let shortRowsSinceLong = 2;
  while (shorts.length || longs.length) {
    const nextLong = longs[0];
    const nextShort = shorts[0];
    const longFirst = nextLong && (!nextShort || (pos.get(nextLong.id + nextLong.genre) ?? 0) < (pos.get(nextShort.id + nextShort.genre) ?? 0));
    if (nextLong && (!nextShort || (longFirst && shortRowsSinceLong >= 2))) {
      longs.shift();
      rows.push({ key: `${prefix}-l-${nextLong.id}-${nextLong.genre}`, kind: 'long', item: nextLong });
      shortRowsSinceLong = 0;
    } else {
      const pair = shorts.splice(0, 2);
      rows.push({ key: `${prefix}-s-${pair.map((v) => v.id + v.genre).join('-')}`, kind: 'shorts', items: pair });
      shortRowsSinceLong++;
    }
  }
  return rows;
}

/** The rows to show for the first `count` videos of the chosen list (Handpicked or Fresh finds). */
export function feedRows(sections: BuzzSections, list: BuzzList, count: number): FeedRow[] {
  return layoutRows(sections[list].slice(0, count), list === 'handpicked' ? 'hp' : 'fr');
}

/** A stored movie as a new Watchlist entry (the same fields the import fills). */
export function buzzMovieToInput(m: BuzzMovie, v: BuzzVideo): Omit<Movie, 'id' | 'dateAdded'> {
  return {
    title: m.title,
    year: m.year,
    mediaType: m.mediaType,
    genres: m.genres ?? [],
    overview: m.overview ?? '',
    posterPath: m.posterPath ?? '',
    reelURL: v.youtubeUrl,
    caption: v.channelName ? `${v.title} (${v.channelName})` : v.title,
    notes: '',
    status: 'watchlist',
    tmdbID: m.tmdbID,
    originalLanguage: m.originalLanguage ?? '',
    cast: [],
    imdbRating: 0,
    needsReview: false,
  };
}

export function embedUrl(youtubeId: string): string {
  return `https://www.youtube.com/embed/${youtubeId}`;
}

// Videos opened from the feed, so the player screen can show their movies and
// the "Save all movies to my watchlist" button without another database read.
const openedVideos = new Map<string, BuzzVideo>();

export function rememberBuzzVideo(v: BuzzVideo): void {
  openedVideos.set(v.id, v);
}

export function rememberedBuzzVideo(id: string | undefined | null): BuzzVideo | null {
  return id ? openedVideos.get(id) ?? null : null;
}
