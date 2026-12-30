import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { router } from 'expo-router';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Movie, EntryStatus, Settings, ViewMode } from './types';
import { backfillSeedData, normalizeMovie } from './seed';
import { bestMatch, bestMatchKeyless, bestMatches, fetchImdbRating, fetchReelText, fetchReelTitle, searchTitlesKeyless, fetchKeylessMeta } from './tmdb';
import { pickRandomTitles } from './testMovies';
import { fetchFrameOcrText } from './frameOcr';
import { useAuth } from './auth';
import { getSupabase } from './supabase';
import {
  cacheIdFor, pushLibrary, pullLibrary, deleteRemoteMovie,
  remoteToMovie, getDeletedIds, addDeletedId, removeDeletedIds, getLastSyncAt,
} from './sync';
import { recordWatchlistSave } from './reviewPrompt';

const MOVIES_KEY = 'movies.v1';
const SETTINGS_KEY = 'settings.v1';
const DETAIL_BACKFILL_KEY = 'detail-backfill.v1';
// Last time persist([]) emptied a non-empty library (diagnostic breadcrumb).
const EMPTY_BREADCRUMB_KEY = 'movies.emptyBreadcrumb.v1';
// First-launch seed enrichment never traps the user on the loader: the
// Watchlist falls back to the deck (poster fallbacks) after this long.
const SEED_ENRICH_TIMEOUT_MS = 30000;

// TMDB API key baked in at export time (EXPO_PUBLIC_TMDB_API_KEY).
// A key saved later via setTmdbKey overrides it.
const BAKED_TMDB_KEY = process.env.EXPO_PUBLIC_TMDB_API_KEY ?? '';

function newId(): string {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * First-time guide seed: the top-5 IMDb movies, hardcoded by TMDB id so the
 * entries work offline. Posters/overview/genres fill in later via the
 * existing enrich flow (backfillDetails / enrichLibrary).
 */
const GUIDE_SEEDS: { title: string; year: number; tmdbID: number }[] = [
  { title: 'The Shawshank Redemption', year: 1994, tmdbID: 278 },
  { title: 'The Godfather', year: 1972, tmdbID: 238 },
  { title: 'The Dark Knight', year: 2008, tmdbID: 155 },
  { title: 'The Godfather Part II', year: 1974, tmdbID: 240 },
  { title: '12 Angry Men', year: 1957, tmdbID: 389 },
];

function seedGuideMovies(): Movie[] {
  const now = Date.now();
  return GUIDE_SEEDS.map((s, i) => ({
    id: `guide-seed-${i}-${now}`,
    title: s.title,
    year: s.year,
    mediaType: 'movie' as const,
    genres: [],
    overview: '',
    posterPath: '',
    reelURL: '',
    caption: '',
    notes: '',
    status: 'watchlist' as const,
    tmdbID: s.tmdbID,
    imdbRating: 0,
    originalLanguage: '',
    cast: [],
    needsReview: false,
    dateAdded: now + i,
  }));
}

/** Outcome of a reel import: every title found, split by what happened to it. */
export interface ReelImportOutcome {
  ok: boolean;
  /** Titles newly added to the watchlist. */
  added: string[];
  /** Titles matched but already in the library — not duplicated. */
  alreadyHave: string[];
  /** Titles saved for manual review when nothing matched confidently. */
  savedForReview: { title: string; caption: string }[];
}

/** Library identity key for dedupe: TMDB id when known, else title/year/type. */
function libraryKey(title: string, year: number, mediaType: string, tmdbID: number): string {
  if (tmdbID) return `id:${tmdbID}`;
  return `t:${title.toLowerCase().trim()}|${year}|${mediaType}`;
}

/** Loose title key: catches the same title saved with a different year or id. */
function titleKey(title: string): string {
  return `n:${title.toLowerCase().replace(/[^a-z0-9]/g, '')}`;
}

/** All identity keys for a library entry or a fresh match. */
function allKeys(title: string, year: number, mediaType: string, tmdbID: number): string[] {
  const keys = [titleKey(title), libraryKey(title, year, mediaType, tmdbID)];
  if (tmdbID) keys.push(`t:${title.toLowerCase().trim()}|${year}|${mediaType}`);
  return keys;
}

interface Store {
  movies: Movie[];
  ready: boolean;
  settings: Settings;
  importing: boolean;
  importMessage: string | null;
  /** True on the first-launch seed path while the seed posters load. */
  seedingPosters: boolean;
  syncState: 'idle' | 'syncing' | 'error';
  lastSyncAt: number | null;
  /** How many delete-tombstones are held (pull filters these out). */
  tombstoneCount: number;
  /** Last time the library went from non-empty to empty, or null. */
  lastEmptyBreadcrumb: string | null;
  /**
   * Force-pull the cloud library and merge anything missing locally,
   * bypassing the once-per-launch sync guard. Drops tombstones for the
   * restored movies so a mistaken Clear can actually be undone.
   * Returns how many movies were restored, or -1 when the cloud
   * couldn't be reached / there is no session.
   */
  restoreFromBackup: () => Promise<number>;
  moveMovie: (id: string, status: EntryStatus) => void;
  deleteMovie: (id: string) => void;
  updateMovie: (id: string, patch: Partial<Movie>) => void;
  addMovie: (m: Omit<Movie, 'id' | 'dateAdded'>) => void;
  /** True when the library already holds this title (TMDB id or title key). */
  hasMovie: (m: { title: string; year: number; mediaType: string; tmdbID: number }) => boolean;
  importReel: (url: string) => Promise<ReelImportOutcome>;
  revalidateTitle: (id: string, titleOverride?: string) => Promise<void>;
  addTestMovies: (count: number) => Promise<number>;
  clearLibrary: () => void;
  clearWatchlist: () => void;
  clearSeen: () => void;
  setTmdbKey: (key: string) => void;
  playTrailer: (url: string) => void;
  setCardAnimation: (style: 'flick' | 'peel') => void;
  setDeckStyle: (style: 'stack' | 'sidepeek' | 'fan') => void;
  setWatchlistView: (view: ViewMode) => void;
  setTrendingView: (view: ViewMode) => void;
  setSeenView: (view: ViewMode) => void;
  cycleToBack: (id: string) => void;
  enrichLibrary: () => Promise<void>;
  setGuideSeen: (tab: 'watchlist' | 'trending' | 'seen') => void;
  setPrivacySeen: () => void;
  setShareGuideSeen: () => void;
  /** Re-shows the coach-mark arrows once (does NOT re-seed movies). */
  replayGuide: () => void;
}

const Ctx = createContext<Store | null>(null);

export function useStore(): Store {
  const s = useContext(Ctx);
  if (!s) throw new Error('useStore must be used inside StoreProvider');
  return s;
}

export function StoreProvider({ children }: { children: React.ReactNode }) {
  const [movies, setMovies] = useState<Movie[]>([]);
  const [ready, setReady] = useState(false);
  const [settings, setSettings] = useState<Settings>({ tmdbKey: BAKED_TMDB_KEY, guideSeenWatchlist: false, guideSeenTrending: false, guideSeenSeen: false, privacySeen: false, seeded: false, cardAnimation: 'flick', deckStyle: 'stack', watchlistView: 'cards', trendingView: 'tiles', seenView: 'list' });
  const [importing, setImporting] = useState(false);
  const [importMessage, setImportMessage] = useState<string | null>(null);
  const [seedingPosters, setSeedingPosters] = useState(false);
  const [syncState, setSyncState] = useState<'idle' | 'syncing' | 'error'>('idle');
  const [lastSyncAt, setLastSyncAt] = useState<number | null>(null);
  const [tombstoneCount, setTombstoneCount] = useState(0);
  const [lastEmptyBreadcrumb, setLastEmptyBreadcrumb] = useState<string | null>(null);
  const { session, ready: authReady } = useAuth();
  const moviesRef = useRef<Movie[]>([]);
  const sessionRef = useRef<string | null>(null);
  const pushTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const syncedUser = useRef<string | null>(null);
  /** True when this launch wrote the top-5 guide seeds (first-launch path). */
  const seededThisLaunch = useRef(false);
  /** The seed-poster enrichment runs at most once per launch. */
  const seedEnrichStarted = useRef(false);

  // Load persisted state (first launch seeds the top-5 guide movies).
  useEffect(() => {
    (async () => {
      try {
        const [moviesRaw, settingsRaw] = await Promise.all([
          AsyncStorage.getItem(MOVIES_KEY),
          AsyncStorage.getItem(SETTINGS_KEY),
        ]);
        // Settings first — the guide logic below needs the seeded and
        // guide-seen flags.
        // Old saves lack the newer keys; the defaults fill them in.
        const parsed = settingsRaw ? JSON.parse(settingsRaw) : {};
        const nextSettings: Settings = {
          guideSeenWatchlist: false, guideSeenTrending: false, guideSeenSeen: false,
          privacySeen: false, seeded: false,
          cardAnimation: 'flick', deckStyle: 'stack',
          watchlistView: 'cards', trendingView: 'tiles', seenView: 'list',
          ...parsed,
          tmdbKey: parsed.tmdbKey || BAKED_TMDB_KEY,
        };
        // Defensive normalize: old saves lack the per-tab flags entirely
        // (a baked default could also have persisted as an empty string).
        nextSettings.guideSeenWatchlist = parsed.guideSeenWatchlist || false;
        nextSettings.guideSeenTrending = parsed.guideSeenTrending || false;
        nextSettings.guideSeenSeen = parsed.guideSeenSeen || false;
        // One-time migration: the single onboardingSeen flag becomes three
        // per-tab flags. An old save that had seen the guide must not get
        // re-guided on any tab. The legacy key is dropped so it can't fire
        // again (replayGuide flips only the new flags).
        if (parsed.onboardingSeen === true) {
          nextSettings.guideSeenWatchlist = true;
          nextSettings.guideSeenTrending = true;
          nextSettings.guideSeenSeen = true;
        }
        delete (nextSettings as unknown as Record<string, unknown>).onboardingSeen;
        // One-time migration: seen default changed tiles → list.
        // Runs once; the toggle still works afterwards.
        if (!parsed.seenViewMigrated && nextSettings.seenView === 'tiles') {
          nextSettings.seenView = 'list';
        }
        nextSettings.seenViewMigrated = true;
        // The share guide opens by itself on new installs only. Anyone who
        // got past the privacy sheet in an older version already knows the
        // app; they find the guide in Add Movie and Settings.
        if (parsed.privacySeen && parsed.shareGuideSeen === undefined) {
          nextSettings.shareGuideSeen = true;
        }
        let finalMovies: Movie[];
        if (moviesRaw) {
          const stored: Movie[] = JSON.parse(moviesRaw);
          // Normalize first (old saves lack newer fields), then backfill
          // poster/overview/cast/etc. from the enriched seeds by title.
          const normalized = stored.map(normalizeMovie);
          // Old 'trash' entries are dropped for good — there is no Trash anymore.
          const live = normalized.filter((m) => (m.status as string) !== 'trash');
          const { movies: backfilled, changed } = backfillSeedData(live);
          finalMovies = backfilled;
          if (changed || live.length !== stored.length) {
            await AsyncStorage.setItem(MOVIES_KEY, JSON.stringify(backfilled));
          }
          // Library empty and the guide never seen: seed the top-5 once.
          if (!nextSettings.seeded && !nextSettings.guideSeenWatchlist && finalMovies.length === 0) {
            finalMovies = seedGuideMovies();
            await AsyncStorage.setItem(MOVIES_KEY, JSON.stringify(finalMovies));
            nextSettings.seeded = true;
            seededThisLaunch.current = true;
          }
        } else {
          // First launch: seed the top-5 IMDb movies so the deck isn't empty.
          finalMovies = seedGuideMovies();
          await AsyncStorage.setItem(MOVIES_KEY, JSON.stringify(finalMovies));
          nextSettings.seeded = true;
          seededThisLaunch.current = true;
        }
        setMovies(finalMovies);
        setSettings(nextSettings);
        if (nextSettings.seeded && !parsed.seeded) {
          // Persist the seeded flag so the top-5 are added exactly once.
          await AsyncStorage.setItem(SETTINGS_KEY, JSON.stringify(nextSettings));
        }
      } catch {
        // Corrupt storage: start fresh with the guide seeds.
        setMovies(seedGuideMovies());
      } finally {
        setReady(true);
      }
    })();
  }, []);

  // Keep refs fresh for async sync work.
  useEffect(() => { moviesRef.current = movies; }, [movies]);
  useEffect(() => { sessionRef.current = session?.user?.id ?? null; }, [session]);
  useEffect(() => { getLastSyncAt().then(setLastSyncAt); }, []);
  useEffect(() => { getDeletedIds().then((ids) => setTombstoneCount(ids.length)); }, []);
  useEffect(() => {
    AsyncStorage.getItem(EMPTY_BREADCRUMB_KEY).then((v) => { if (v) setLastEmptyBreadcrumb(v); }).catch(() => {});
  }, []);

  /** Debounced cloud push after any local change (upsert — safe to repeat). */
  const schedulePush = useCallback(() => {
    const userId = sessionRef.current;
    if (!userId || !getSupabase()) return;
    if (pushTimer.current) clearTimeout(pushTimer.current);
    pushTimer.current = setTimeout(async () => {
      try {
        await pushLibrary(userId, moviesRef.current);
        setLastSyncAt(Date.now());
        setSyncState('idle');
      } catch {
        setSyncState('error');
      }
    }, 2000);
  }, []);

  const persist = useCallback(async (next: Movie[], caller = 'unknown') => {
    // Breadcrumb: the library going from non-empty to empty is the event
    // a future wipe investigation needs — log it and persist a stamp
    // naming the caller, so a silent emptying is provable after the fact.
    if (next.length === 0 && moviesRef.current.length > 0) {
      const stamp = `${new Date().toISOString()} — library went from ${moviesRef.current.length} movies to empty (caller: ${caller})`;
      console.warn(`[store] persist([]) on non-empty library: ${stamp}`);
      setLastEmptyBreadcrumb(stamp);
      try { await AsyncStorage.setItem(EMPTY_BREADCRUMB_KEY, stamp); } catch { /* ignore */ }
    }
    // Chain the ref synchronously so rapid back-to-back calls (e.g. the
    // import worker's addMovie loop) each build on the previous call's
    // result instead of the same stale render closure. The [movies] effect
    // below keeps the ref fresh for any setMovies done outside persist.
    moviesRef.current = next;
    setMovies(next);
    try {
      await AsyncStorage.setItem(MOVIES_KEY, JSON.stringify(next));
    } catch { /* storage full etc. — keep in-memory copy */ }
    schedulePush();
  }, [schedulePush]);

  /**
   * Restore from backup (Settings → Library): force-pull the cloud
   * library and merge anything missing locally, bypassing the
   * once-per-launch `syncedUser` guard. Tombstones for restored movies
   * are dropped first — otherwise the next pull filters them out again
   * and a mistaken Clear can never be undone by sync.
   */
  const restoreFromBackup = useCallback(async (): Promise<number> => {
    const userId = sessionRef.current;
    if (!userId || !getSupabase()) return -1;
    setSyncState('syncing');
    try {
      const remote = await pullLibrary(userId);
      const localIds = new Set(moviesRef.current.map(cacheIdFor));
      const additions = remote
        .filter((r) => !localIds.has(r.tmdb_id))
        .map(remoteToMovie);
      if (additions.length > 0) {
        await removeDeletedIds(additions.map((m) => cacheIdFor(m)));
        await persist([...additions, ...moviesRef.current], 'restoreFromBackup');
        setTombstoneCount((await getDeletedIds()).length);
      }
      // This pull counts as the launch sync — don't re-run it.
      syncedUser.current = userId;
      setLastSyncAt(Date.now());
      setSyncState('idle');
      return additions.length;
    } catch {
      setSyncState('error');
      return -1;
    }
  }, [persist]);

  const backfilledOnce = useRef(false);

  /**
   * One-time enrichment: movies saved without a description or genres (e.g.
   * keyless adds from the slim catalog search) get their overview, genres,
   * cast and missing IMDb rating filled in from the full Cinemeta meta entry
   * — the same lookup the "Add 20 random movies" flow uses.
   * Runs in the background; movies that already have a description AND genres
   * are untouched.
   */
  const backfillDetails = useCallback(async () => {
    const targets = moviesRef.current.filter((m) => !m.overview || !(m.genres?.length));
    if (!targets.length) return;
    const patches = new Map<string, Partial<Movie>>();
    for (let i = 0; i < targets.length; i += 4) {
      const batch = await Promise.all(targets.slice(i, i + 4).map(async (movie) => {
        try {
          const matches = await searchTitlesKeyless(movie.title);
          if (!matches.length) return null;
          const key = movie.title.trim().toLowerCase();
          const m = matches.find((x) => x.title.trim().toLowerCase() === key) ?? matches[0];
          if (!m.cinemetaId) return null;
          const meta = await fetchKeylessMeta(m.cinemetaId, m.mediaType);
          if (!meta) return null;
          const patch: Partial<Movie> = {};
          if (meta.description) patch.overview = meta.description;
          if (meta.genres?.length) patch.genres = meta.genres.slice(0, 3);
          if (meta.cast?.length) patch.cast = meta.cast.slice(0, 3);
          const r = parseFloat(meta.imdbRating ?? '');
          if (Number.isFinite(r) && r > 0 && !(movie.imdbRating > 0)) patch.imdbRating = r;
          return Object.keys(patch).length ? { id: movie.id, patch } : null;
        } catch {
          return null;
        }
      }));
      for (const u of batch) if (u) patches.set(u.id, u.patch);
    }
    if (!patches.size) return;
    await persist(moviesRef.current.map((m) =>
      patches.has(m.id) ? { ...m, ...patches.get(m.id)! } : m
    ));
  }, [persist]);

  // Enrich detail-less movies in the background, exactly once (persisted flag).
  useEffect(() => {
    if (!ready || backfilledOnce.current) return;
    backfilledOnce.current = true;
    void (async () => {
      try {
        const done = await AsyncStorage.getItem(DETAIL_BACKFILL_KEY);
        if (done === '1') return; // already ran on a previous launch
        await backfillDetails();
      } finally {
        // Always mark done so this runs at most once, even if some fetches
        // failed — failures simply keep today's slim fields.
        try { await AsyncStorage.setItem(DETAIL_BACKFILL_KEY, '1'); } catch { /* best-effort */ }
      }
    })();
  }, [ready, backfillDetails]);

  // First cloud sync once signed in: pull anything new from the cloud,
  // then push the local library up (local wins on conflict).
  useEffect(() => {
    if (!ready || !authReady || !session?.user?.id) return;
    const userId = session.user.id;
    if (syncedUser.current === userId) return;
    syncedUser.current = userId;
    (async () => {
      if (!getSupabase()) return;
      setSyncState('syncing');
      try {
        const remote = await pullLibrary(userId);
        const deleted = new Set(await getDeletedIds());
        for (const row of remote) {
          if (deleted.has(row.tmdb_id)) {
            await deleteRemoteMovie(userId, row.tmdb_id).catch(() => {});
          }
        }
        const live = remote.filter((r) => !deleted.has(r.tmdb_id));
        const localIds = new Set(moviesRef.current.map(cacheIdFor));
        const additions = live.filter((r) => !localIds.has(r.tmdb_id)).map(remoteToMovie);
        if (additions.length > 0) {
          const next = [...additions, ...moviesRef.current];
          setMovies(next);
          try { await AsyncStorage.setItem(MOVIES_KEY, JSON.stringify(next)); } catch { /* ignore */ }
        }
        await pushLibrary(userId, moviesRef.current);
        setLastSyncAt(Date.now());
        setSyncState('idle');
      } catch {
        setSyncState('error');
        syncedUser.current = null; // retry on next launch
      }
    })();
  }, [ready, authReady, session]);

  const persistSettings = useCallback(async (next: Settings) => {
    setSettings(next);
    try {
      await AsyncStorage.setItem(SETTINGS_KEY, JSON.stringify(next));
    } catch { /* ignore */ }
  }, []);

  const moveMovie = useCallback((id: string, status: EntryStatus) => {
    persist(movies.map((m) => (m.id === id ? { ...m, status } : m)));
  }, [movies, persist]);

  const clearLibrary = useCallback(() => {
    const userId = sessionRef.current;
    for (const m of movies) {
      // Tombstone each movie so a later cloud pull doesn't resurrect them.
      const cacheId = cacheIdFor(m);
      addDeletedId(cacheId);
      if (userId) deleteRemoteMovie(userId, cacheId).catch(() => {});
    }
    setTombstoneCount((c) => c + movies.length);
    persist([], 'clearLibrary');
  }, [movies, persist]);

  const clearWatchlist = useCallback(() => {
    const userId = sessionRef.current;
    let cleared = 0;
    for (const m of movies) {
      if (m.status !== 'watchlist') continue;
      // Tombstone each movie so a later cloud pull doesn't resurrect them.
      const cacheId = cacheIdFor(m);
      addDeletedId(cacheId);
      if (userId) deleteRemoteMovie(userId, cacheId).catch(() => {});
      cleared += 1;
    }
    setTombstoneCount((c) => c + cleared);
    persist(movies.filter((m) => m.status !== 'watchlist'), 'clearWatchlist');
  }, [movies, persist]);

  const clearSeen = useCallback(() => {
    const userId = sessionRef.current;
    let cleared = 0;
    for (const m of movies) {
      if (m.status !== 'seen') continue;
      // Tombstone each movie so a later cloud pull doesn't resurrect them.
      const cacheId = cacheIdFor(m);
      addDeletedId(cacheId);
      if (userId) deleteRemoteMovie(userId, cacheId).catch(() => {});
      cleared += 1;
    }
    setTombstoneCount((c) => c + cleared);
    persist(movies.filter((m) => m.status !== 'seen'), 'clearSeen');
  }, [movies, persist]);

  const deleteMovie = useCallback((id: string) => {
    const m = movies.find((x) => x.id === id);
    persist(movies.filter((x) => x.id !== id), 'deleteMovie');
    if (m) {
      // Remember the delete so a later cloud pull doesn't resurrect the movie.
      const cacheId = cacheIdFor(m);
      addDeletedId(cacheId);
      setTombstoneCount((c) => c + 1);
      if (sessionRef.current) {
        deleteRemoteMovie(sessionRef.current, cacheId).catch(() => {});
      }
    }
  }, [movies, persist]);

  const updateMovie = useCallback((id: string, patch: Partial<Movie>) => {
    persist(movies.map((m) => (m.id === id ? { ...m, ...patch } : m)));
  }, [movies, persist]);

  const addMovie = useCallback((m: Omit<Movie, 'id' | 'dateAdded'>) => {
    // Build on moviesRef (chained synchronously by persist), not the render
    // closure: the import worker calls this in a tight loop, and the old
    // closure made every call persist over the same stale array — only the
    // last add survived.
    persist([{ ...m, id: newId(), dateAdded: Date.now() }, ...moviesRef.current]);
    // Rating prompt (backlog #80): after the save completes. Every save
    // path (import, search-add, Trending add) flows through here.
    void recordWatchlistSave();
  }, [persist]);

  /** Same identity check as importReel's dedupe (TMDB id, else title/year/
   *  type, plus the loose title key): a retry after the server already
   *  added these titles must not add them a second time locally. */
  const hasMovie = useCallback((m: { title: string; year: number; mediaType: string; tmdbID: number }) => {
    const keys = new Set(allKeys(m.title, m.year, m.mediaType, m.tmdbID));
    return moviesRef.current.some((lib) =>
      allKeys(lib.title, lib.year, lib.mediaType, lib.tmdbID).some((k) => keys.has(k))
    );
  }, []);

  /** Adds `count` random well-known movies to the Inbox (for testing the deck).
   *  Resolves titles through the keyless search in small parallel batches and
   *  adds everything in a single persist. Returns how many were added. */
  const addTestMovies = useCallback(async (count: number): Promise<number> => {
    const seen = new Set(movies.map((m) => m.title.trim().toLowerCase()));
    const titles = pickRandomTitles(count, seen);
    const inputs: Omit<Movie, 'id' | 'dateAdded'>[] = [];
    for (let i = 0; i < titles.length; i += 4) {
      const batch = await Promise.all(titles.slice(i, i + 4).map(async (title) => {
        try {
          const matches = await searchTitlesKeyless(title);
          if (!matches.length) return null;
          const key = title.toLowerCase();
          return matches.find((m) => m.title.trim().toLowerCase() === key) ?? matches[0];
        } catch {
          return null;
        }
      }));
      for (const m of batch) {
        if (!m) continue;
        const key = m.title.trim().toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        // Keyless matches carry a Cinemeta id: one meta fetch returns the
        // rating, description, genres and cast (the catalog search is slim).
        let imdbRating = 0, overview = m.overview, genres = m.genres;
        let cast: string[] = [];
        if (m.cinemetaId) {
          try {
            const meta = await fetchKeylessMeta(m.cinemetaId, m.mediaType);
            if (meta) {
              const r = parseFloat(meta.imdbRating ?? '');
              if (Number.isFinite(r)) imdbRating = r;
              if (meta.description) overview = meta.description;
              if (meta.genres?.length) genres = meta.genres.slice(0, 3);
              if (meta.cast?.length) cast = meta.cast.slice(0, 3);
            }
          } catch { /* keep the slim fields */ }
        } else {
          try {
            imdbRating = await fetchImdbRating(m.tmdbID, m.mediaType, m.title, settings.tmdbKey);
          } catch { /* keep 0 */ }
        }
        inputs.push({
          title: m.title, year: m.year, mediaType: m.mediaType, genres,
          overview, posterPath: m.posterPath, reelURL: '',
          caption: '', notes: '', status: 'watchlist', tmdbID: m.tmdbID, imdbRating,
          originalLanguage: m.originalLanguage, cast, needsReview: false,
        });
      }
    }
    if (inputs.length) {
      persist(inputs.map((m) => ({ ...m, id: newId(), dateAdded: Date.now() })).concat(movies));
    }
    return inputs.length;
  }, [movies, persist, settings.tmdbKey]);

  const setTmdbKey = useCallback((key: string) => {
    persistSettings({ ...settings, tmdbKey: key.trim() });
  }, [settings, persistSettings]);

  // The trailer plays on a regular Stack screen (src/app/trailer.tsx), not
  // an RN Modal: the detail screen is itself a modal, and a Modal presented
  // over it wedges on iOS (invisible overlay, frozen app, no trailer).
  const playTrailer = useCallback((url: string) => {
    router.push({ pathname: '/trailer', params: { url } });
  }, []);

  const setCardAnimation = useCallback((style: 'flick' | 'peel') => {
    persistSettings({ ...settings, cardAnimation: style });
  }, [settings, persistSettings]);

  const setDeckStyle = useCallback((style: 'stack' | 'sidepeek' | 'fan') => {
    persistSettings({ ...settings, deckStyle: style });
  }, [settings, persistSettings]);

  const setWatchlistView = useCallback((view: ViewMode) => {
    persistSettings({ ...settings, watchlistView: view });
  }, [settings, persistSettings]);

  const setTrendingView = useCallback((view: ViewMode) => {
    persistSettings({ ...settings, trendingView: view });
  }, [settings, persistSettings]);

  const setSeenView = useCallback((view: ViewMode) => {
    persistSettings({ ...settings, seenView: view });
  }, [settings, persistSettings]);

  /** "Next" swipe: cycle the movie to the back of the Watch List. */
  const cycleToBack = useCallback((id: string) => {
    const m = movies.find((x) => x.id === id);
    if (!m) return;
    persist([...movies.filter((x) => x.id !== id), m]);
  }, [movies, persist]);

  /** Marks a tab's first-time guide as seen (fired on that tab's first swipe). */
  const setGuideSeen = useCallback((tab: 'watchlist' | 'trending' | 'seen') => {
    const key = tab === 'watchlist' ? 'guideSeenWatchlist'
      : tab === 'trending' ? 'guideSeenTrending' : 'guideSeenSeen';
    persistSettings({ ...settings, [key]: true });
  }, [settings, persistSettings]);

  const setPrivacySeen = useCallback(() => {
    // shareGuideSeen false (not undefined) = still owed: if the app is
    // closed before the guide shows, the next open shows it.
    persistSettings({ ...settings, privacySeen: true, shareGuideSeen: settings.shareGuideSeen ?? false });
  }, [settings, persistSettings]);

  const setShareGuideSeen = useCallback(() => {
    persistSettings({ ...settings, shareGuideSeen: true });
  }, [settings, persistSettings]);

  /**
   * Re-shows the coach-mark arrows once on every tab (flips all three
   * per-tab guide flags back to false). Never re-seeds: seeding runs only
   * in the load effect, guarded by the persisted `seeded` flag.
   */
  const replayGuide = useCallback(() => {
    persistSettings({
      ...settings,
      guideSeenWatchlist: false, guideSeenTrending: false, guideSeenSeen: false,
    });
  }, [settings, persistSettings]);

  /** Paste a reel link → read its caption → TMDB match → add to Inbox. */
  const importReel = useCallback(async (url: string): Promise<ReelImportOutcome> => {
    const clean = url.trim();
    const empty: ReelImportOutcome = { ok: false, added: [], alreadyHave: [], savedForReview: [] };
    if (!/^https?:\/\//i.test(clean)) {
      setImportMessage('That doesn’t look like a link — paste the full reel URL.');
      return empty;
    }
    setImporting(true);
    setImportMessage(null);
    try {
      const text = await fetchReelText(clean);
      if (!text) {
        setImportMessage('Couldn’t read that reel (it may be private). You can add the title manually below.');
        return empty;
      }
      // A reel can list several titles — identify and add every one of them.
      let matches = settings.tmdbKey
        ? await bestMatches(text, settings.tmdbKey)
        : await bestMatches(text);
      // Zero caption matches: fall back to reading on-screen text from video
      // frames (backlog item 35). Skipped entirely when the caption matched,
      // and fetchFrameOcrText is a no-op when the native module is absent
      // (Expo Go), so the flow below behaves exactly as before.
      if (matches.length === 0) {
        setImportMessage('Reading video frames…');
        const ocrText = await fetchFrameOcrText(clean);
        if (ocrText) {
          matches = settings.tmdbKey
            ? await bestMatches(ocrText, settings.tmdbKey)
            : await bestMatches(ocrText);
        }
      }
      const have = new Set<string>();
      for (const m of moviesRef.current) {
        for (const k of allKeys(m.title, m.year, m.mediaType, m.tmdbID)) have.add(k);
      }
      const added: string[] = [];
      const alreadyHave: string[] = [];
      for (const match of matches) {
        const keys = allKeys(match.title, match.year, match.mediaType, match.tmdbID);
        if (keys.some((k) => have.has(k))) {
          alreadyHave.push(match.title);
          continue;
        }
        const imdbRating = await fetchImdbRating(match.tmdbID, match.mediaType, match.title, settings.tmdbKey);
        addMovie({
          title: match.title, year: match.year, mediaType: match.mediaType,
          genres: match.genres, overview: match.overview, posterPath: match.posterPath,
          reelURL: clean, caption: text, notes: '', status: 'watchlist',
          tmdbID: match.tmdbID, imdbRating, originalLanguage: match.originalLanguage, cast: [], needsReview: false,
        });
        for (const k of keys) have.add(k);
        added.push(match.title);
      }      if (added.length > 0 || alreadyHave.length > 0) {
        return { ok: true, added, alreadyHave, savedForReview: [] };
      }
      const savedTitle = (await fetchReelTitle(clean)) ?? 'Unknown title';
      addMovie({
        title: savedTitle, year: 0, mediaType: 'movie', genres: [],
        overview: '', posterPath: '', reelURL: clean, caption: text, notes: '',
        status: 'watchlist', tmdbID: 0, imdbRating: 0, originalLanguage: '', cast: [], needsReview: true,
      });
      return { ok: true, added: [], alreadyHave: [], savedForReview: [{ title: savedTitle, caption: text }] };
    } finally {
      setImporting(false);
    }
  }, [settings.tmdbKey, addMovie]);

  /**
   * Re-validates a needsReview entry against its title (or an explicit
   * override). On a match the catalog details are filled in but the user's
   * title is kept; either way needsReview is cleared. No-ops when the movie
   * is missing or no longer needs review.
   */
  const revalidateTitle = useCallback(async (id: string, titleOverride?: string): Promise<void> => {
    const movie = moviesRef.current.find((m) => m.id === id);
    // The ✎ title-save calls this with an override immediately after
    // updateMovie set needsReview: true — before the store's state flush, so
    // the override itself carries the needsReview signal here.
    if (!movie || (!movie.needsReview && !titleOverride)) return;
    const title = (titleOverride ?? movie.title).trim();
    if (!title) return;
    const match = settings.tmdbKey
      ? await bestMatch(title, settings.tmdbKey)
      : await bestMatchKeyless(title);
    if (match) {
      const imdbRating = await fetchImdbRating(match.tmdbID, match.mediaType, match.title, settings.tmdbKey);
      persist(moviesRef.current.map((m) => (m.id === id ? {
        ...m,
        posterPath: match.posterPath,
        overview: match.overview,
        genres: match.genres,
        tmdbID: match.tmdbID,
        imdbRating: imdbRating > 0 ? imdbRating : m.imdbRating,
        originalLanguage: match.originalLanguage,
        needsReview: false,
      } : m)));
    } else {
      persist(moviesRef.current.map((m) => (m.id === id ? { ...m, needsReview: false } : m)));
    }
  }, [persist, settings.tmdbKey]);

  /** Fills in posters/overviews/genres/IMDb ratings for entries missing them. */
  const enrichLibrary = useCallback(async () => {
    setImporting(true);
    try {
      const next = await Promise.all(movies.map(async (m) => {
        let out = m;
        // IMDb rating: works with or without the TMDB key.
        if (!out.imdbRating) {
          const r = await fetchImdbRating(out.tmdbID, out.mediaType, out.title, settings.tmdbKey);
          if (r > 0) out = { ...out, imdbRating: r };
        }
        if (out.posterPath || out.needsReview) return out;
        // Keyless path searches by title only: bestMatchKeyless scores with
        // popularity 0, so a "Title Year" candidate caps at 50 — below the 60
        // confidence threshold — and can never match (root-caused 2026-10-12:
        // seed posters stayed empty on keyless builds). Title-only scores an
        // exact Cinemeta name at 100.
        const match = settings.tmdbKey
          ? await bestMatch(`${out.title} ${out.year || ''}`, settings.tmdbKey)
          : await bestMatchKeyless(out.title);
        if (!match) return out;
        return {
          ...out,
          overview: match.overview || out.overview,
          posterPath: match.posterPath || out.posterPath,
          genres: match.genres.length ? match.genres : out.genres,
          originalLanguage: out.originalLanguage || match.originalLanguage,
          // Keyless matches carry tmdbID 0 — never clobber the real id.
          tmdbID: match.tmdbID || out.tmdbID,
        };
      }));
      // Merge the enrichment onto the CURRENT library, not the snapshot
      // taken when the network phase started: movies added while the fetches
      // were in flight must not be clobbered by this terminal persist.
      // Entries deleted mid-flight stay deleted (they're not in the ref), and
      // entries added mid-flight pass through untouched.
      const enrichedById = new Map(next.map((m) => [m.id, m]));
      await persist(moviesRef.current.map((m) =>
        enrichedById.has(m.id) ? enrichedById.get(m.id)! : m
      ));
    } finally {
      setImporting(false);
    }
  }, [movies, settings.tmdbKey, persist]);

  /**
   * First-launch seed path only: after the top-5 seeds are written, enrich
   * them (posters etc.) via the existing enrichLibrary while the Watchlist
   * tab shows the large film-strip loader. The ~30s timeout guarantees the
   * deck shows regardless — offline/failure falls back to poster fallbacks
   * (current behavior), and nothing re-runs on later launches.
   *
   * Any-launch silent path: if the library already has movies missing
   * posters (e.g. the v1.6.33 native build lacked the baked TMDB key when the
   * one-time seed enrichment ran), enrich them silently in the background —
   * no loader, no UI block. Offline / no key → silent no-op.
   * seedEnrichStarted guards both paths: exactly one enrichment per launch.
   */
  useEffect(() => {
    if (!ready || seedEnrichStarted.current) return;
    if (movies.length === 0) return; // wait for the library to land in state
    if (seededThisLaunch.current) {
      // First-launch seed path (unchanged).
      seedEnrichStarted.current = true;
      void (async () => {
        // Inside the async callback (not the effect body itself) so the
        // loader flag flips without a synchronous setState-in-effect.
        setSeedingPosters(true);
        try {
          await Promise.race([
            enrichLibrary(),
            new Promise<void>((resolve) => setTimeout(resolve, SEED_ENRICH_TIMEOUT_MS)),
          ]);
        } catch {
          // Offline / network failure → poster fallbacks (current behavior).
        } finally {
          setSeedingPosters(false);
        }
      })();
      return;
    }
    // Silent background path: only when some movie still lacks a poster.
    if (!movies.some((m) => !m.posterPath)) return;
    seedEnrichStarted.current = true;
    void (async () => {
      try {
        await Promise.race([
          enrichLibrary(),
          new Promise<void>((resolve) => setTimeout(resolve, SEED_ENRICH_TIMEOUT_MS)),
        ]);
      } catch {
        // Offline / no key / network failure → silent no-op.
      }
    })();
  }, [ready, movies, enrichLibrary]);

  const value = useMemo<Store>(() => ({
    movies, ready, settings, importing, importMessage, seedingPosters, syncState, lastSyncAt,
    tombstoneCount, lastEmptyBreadcrumb, restoreFromBackup,
    moveMovie, deleteMovie, updateMovie, addMovie, hasMovie, addTestMovies, clearLibrary,
    clearWatchlist, clearSeen,
    importReel, revalidateTitle, setTmdbKey, playTrailer, setCardAnimation, setDeckStyle, setWatchlistView, setTrendingView, setSeenView, cycleToBack, enrichLibrary, setGuideSeen, setPrivacySeen, setShareGuideSeen, replayGuide,
  }), [movies, ready, settings, importing, importMessage, seedingPosters, syncState, lastSyncAt, tombstoneCount, lastEmptyBreadcrumb, restoreFromBackup, moveMovie, deleteMovie, updateMovie, addMovie, hasMovie, addTestMovies, clearLibrary, clearWatchlist, clearSeen, importReel, revalidateTitle, setTmdbKey, playTrailer, setCardAnimation, setDeckStyle, setWatchlistView, setTrendingView, setSeenView, cycleToBack, enrichLibrary, setGuideSeen, setPrivacySeen, setShareGuideSeen, replayGuide]);

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
