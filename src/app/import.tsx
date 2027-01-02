import { useCallback, useEffect, useRef, useState } from 'react';
import {
  View, Text, TextInput, Pressable, ScrollView, StyleSheet, Image, ActivityIndicator, Alert,
  BackHandler, Platform, useWindowDimensions,
} from 'react-native';
import { router, useFocusEffect, useLocalSearchParams, useNavigation } from 'expo-router';
import { useStore } from '../lib/store';
import { searchTitles, searchTitlesKeyless, fetchImdbRating, fetchKeylessMeta, TmdbMatch } from '../lib/tmdb';
import { posterUrl } from '../lib/types';
import ClapboardPoster from '../components/ClapboardPoster';
import SheetGrabber from '../components/SheetGrabber';
import { Ionicons } from '@expo/vector-icons';
import QueueList from '../components/QueueList';
import ShareGuide from '../components/ShareGuide';
import StageProgressBar from '../components/StageProgressBar';
import { useQueue } from '../lib/queue';
import { processQueueItem } from '../lib/importWorker';
import { parseYouTubeId } from '../lib/youtube';
import { useRecentVideos } from '../lib/recentVideos';
import type { RecentVideoEntry } from '../lib/recentVideos';
import { describeGeminiFailure } from '../lib/geminiDiagnostics';
import type { GeminiFailureReason } from '../lib/gemini';
import { computeRetryAt, formatRetryMessage } from '../lib/retrySchedule';
import { usePro } from '../lib/pro';

// Dark fields that match the rest of the app (Dec 17).
const FIELD_BG = '#2c2c2e';
const PLACEHOLDER = 'rgba(255,255,255,0.5)';
const SEARCH_DEBOUNCE_MS = 500;

/** Rejection line for non-YouTube links — Harpreet's exact wording,
 *  verbatim everywhere it shows. Acceptance test is
 *  parseYouTubeId(url) !== null: any YouTube link (Shorts or regular
 *  video) is accepted; everything else is rejected with this line. */
const REJECT_NON_YOUTUBE = 'Only YouTube videos supported';

/** One "Recent videos" row (backlog #72): thumbnail, title, subtitle,
 *  status glyph; tap expands an accordion with the video's titles. */
function RecentVideoRow({ entry, expanded, onToggle, onRetry }: {
  entry: RecentVideoEntry;
  expanded: boolean;
  onToggle: () => void;
  onRetry: (url: string) => void;
}) {
  const videoId = parseYouTubeId(entry.url);
  const [imgFailed, setImgFailed] = useState(false);
  const glyph = entry.status === 'success' ? '✓' : entry.status === 'partial' ? '⚠' : '✕';
  const glyphColor = entry.status === 'success' ? '#30d158' : entry.status === 'partial' ? '#ff9f0a' : '#ff453a';
  const statusWord = entry.status === 'success' ? 'Added' : entry.status === 'partial' ? 'Some titles missing' : 'Failed';
  const fetchedDate = new Date(entry.createdAt).toLocaleDateString(undefined, {
    month: 'short', day: 'numeric', year: 'numeric',
  });
  const fetchedTime = new Date(entry.createdAt).toLocaleTimeString(undefined, {
    hour: 'numeric', minute: '2-digit',
  });
  return (
    <View style={styles.recentRow}>
      <Pressable style={styles.recentHeader} onPress={onToggle}>
        {videoId && !imgFailed ? (
          <Image
            source={{ uri: `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg` }}
            style={styles.videoThumb}
            onError={() => setImgFailed(true)}
          />
        ) : (
          <ClapboardPoster style={styles.videoThumb} />
        )}
        <View style={styles.resultText}>
          <Text style={styles.resultTitle} numberOfLines={2} ellipsizeMode="tail">
            {entry.videoTitle ?? entry.url}
          </Text>
          <Text style={styles.resultDate}>{fetchedDate} · {fetchedTime}</Text>
          {entry.status !== 'failed' && (
            <Text style={styles.resultSub}>
              {entry.titles.length === 1 ? '1 title' : `${entry.titles.length} titles`}
            </Text>
          )}
        </View>
        <View style={styles.recentStatus}>
          <Text style={[styles.recentGlyph, { color: glyphColor }]}>{glyph}</Text>
          <Text style={[styles.recentStatusWord, { color: glyphColor }]}>{statusWord}</Text>
          <Text style={styles.recentChevron}>{expanded ? '˄' : '˅'}</Text>
        </View>
      </Pressable>
      {expanded && (
        <View style={styles.recentExpanded}>
          {entry.status === 'failed' ? (
            <>
              {!!entry.error && <Text style={styles.errorText}>{entry.error}</Text>}
              {/* Diagnostic line, not user-facing copy: shows WHY the
               * lookup failed when the reason is known and it wasn't a
               * genuine "no movies" video (quota/outage vs no-movies).
               * The locked sentence above stays the error itself. */}
              {!!entry.failureReason && entry.failureReason !== 'no_movies' && (
                <Text style={styles.recentDiag}>
                  Diagnostic: {describeGeminiFailure({
                    reason: entry.failureReason,
                    httpStatus: entry.failureStatus ?? null,
                    at: entry.failureAt ?? entry.createdAt,
                  })}
                </Text>
              )}
              <Pressable style={styles.retryButton} onPress={() => onRetry(entry.url)}>
                <Text style={styles.retryButtonText}>Retry</Text>
              </Pressable>
            </>
          ) : (
            entry.titles.map((t, i) => (
              t.unverified ? (
                <View key={`${i}-${t.title}`} style={styles.unverifiedRow}>
                  <Text style={styles.unverifiedTitle}>Couldn&apos;t verify this title</Text>
                  <Text style={styles.unverifiedRawTitle}>{t.title}</Text>
                </View>
              ) : (
                <Text key={`${i}-${t.title}`} style={styles.resultsRow}>
                  {i + 1}. {t.title}
                </Text>
              )
            ))
          )}
        </View>
      )}
    </View>
  );
}

export default function ImportScreen() {
  const { importReel, settings, addMovie, hasMovie } = useStore();
  const pro = usePro();
  const { width, fontScale } = useWindowDimensions();
  /** Small Android phones (360 wide) or large text: the button goes under the field, or the field's hint is cut. */
  const stackFetch = Platform.OS === 'android' && width / fontScale < 400;
  const navigation = useNavigation();
  /**
   * Android: a video shared while the app was closed opens this screen on its
   * own, with nothing behind it. Back (the phone's or the header's) then goes
   * to the Watchlist instead of closing the app, which would reopen here.
   */
  useFocusEffect(useCallback(() => {
    if (Platform.OS !== 'android' || navigation.canGoBack()) return undefined;
    const toWatchlist = () => { router.replace('/'); return true; };
    navigation.setOptions({
      headerLeft: () => (
        <Pressable onPress={toWatchlist} hitSlop={12} style={styles.headerBack} accessibilityRole="button" accessibilityLabel="Back to Watchlist">
          <Ionicons name="arrow-back" size={24} color="#fff" />
        </Pressable>
      ),
    });
    const sub = BackHandler.addEventListener('hardwareBackPress', toWatchlist);
    return () => sub.remove();
  }, [navigation]));
  /** One-time "Pro gives you 30 AI scans a month" card after a big scan. */
  const [goodMoment, setGoodMoment] = useState(false);
  const [shareGuide, setShareGuide] = useState(false);
  // Deep link from the iOS share extension: movierecommender://import?sharedUrl=...
  // Handpicked Discover videos are added on the Discover admin screen; a
  // shared link is always a normal import, the admin account's too.
  const { sharedUrl } = useLocalSearchParams<{ sharedUrl?: string }>();
  /** One link field for YouTube — paste a YouTube link to add a movie.
   *  Only YouTube links are accepted (any watch / Shorts / youtu.be link
   *  with a video id); anything else is rejected before it is queued. */
  const [link, setLink] = useState('');
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<TmdbMatch[]>([]);
  const [searching, setSearching] = useState(false);
  /** Inline results card data — replaces the old Alert.alert popup. */
  const [fetchResults, setFetchResults] = useState<{ title: string; unverified: boolean; caption?: string }[] | null>(null);
  /** Inline error card — shows the worker's error verbatim, in the results card's spot. */
  const [fetchError, setFetchError] = useState<string | null>(null);
  /** URL behind the current fetch error, so the error card's Retry button
   *  can re-enqueue it. Cleared on new link input and on success. */
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  /** Why the current fetch error happened (Gemini failure reason + status
   *  + time), when known — drives the error card's Diagnostic line. The
   *  card's sentence itself stays the locked copy; this only adds the
   *  diagnostic detail. Cleared with the error. */
  const [fetchFailure, setFetchFailure] = useState<{
    reason: GeminiFailureReason;
    httpStatus?: number;
    at: number;
  } | null>(null);

  /** Fetch queue: paste/share links enqueue here; the worker loop below processes them one at a time. */
  const { items: queueItems, enqueue, updateItem, removeItem, completeItem } = useQueue();
  /** Any item currently processing — drives the "Finding the movies…" line. */
  const isProcessing = queueItems.some((i) => i.status === 'processing');

  /** Recent videos (backlog #72): replaces the "Recently added" section. */
  const { videos: recentVideos, recordVideo, clearVideos } = useRecentVideos();
  const [expandedVideoId, setExpandedVideoId] = useState<string | null>(null);

  // ---- Card 1: live search-as-you-type -------------------------------------
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const queryRef = useRef('');

  const runSearch = useCallback(async (q: string) => {
    setSearching(true);
    try {
      const hits = settings.tmdbKey
        ? await searchTitles(q, settings.tmdbKey)
        : await searchTitlesKeyless(q);
      if (queryRef.current === q) setResults(hits);
    } finally {
      if (queryRef.current === q) setSearching(false);
    }
  }, [settings.tmdbKey]);

  const onQueryChange = (text: string) => {
    setQuery(text);
    queryRef.current = text;
    if (debounceRef.current) clearTimeout(debounceRef.current);
    const q = text.trim();
    if (!q) {
      setResults([]);
      setSearching(false);
      return;
    }
    debounceRef.current = setTimeout(() => runSearch(q), SEARCH_DEBOUNCE_MS);
  };

  const submitSearch = () => {
    if (debounceRef.current) clearTimeout(debounceRef.current);
    const q = queryRef.current.trim();
    if (!q) {
      setResults([]);
      setSearching(false);
      return;
    }
    runSearch(q);
  };

  const addManual = async (m: TmdbMatch) => {
    // Free watchlist limit (25): the paywall opens instead.
    if (!pro.guardWatchlistAdd()) return;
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
      imdbRating = await fetchImdbRating(m.tmdbID, m.mediaType, m.title, settings.tmdbKey);
    }
    addMovie({
      title: m.title, year: m.year, mediaType: m.mediaType, genres,
      overview, posterPath: m.posterPath, reelURL: link.trim(),
      caption: '', notes: '', status: 'watchlist', tmdbID: m.tmdbID, imdbRating,
      originalLanguage: m.originalLanguage, cast,
      needsReview: false,
    });
    router.back();
  };

  /** "By title" last row: save the typed text as-is, flagged for review. */
  const saveAsTyped = () => {
    const t = query.trim();
    if (!t) return;
    if (!pro.guardWatchlistAdd()) return;
    addMovie({
      title: t, year: 0, mediaType: 'movie', genres: [],
      overview: '', posterPath: '', reelURL: '',
      caption: '', notes: '', status: 'watchlist', tmdbID: 0, imdbRating: 0,
      originalLanguage: '', cast: [], needsReview: true,
    });
    router.back();
  };

  // ---- Unified link import: one field, platform auto-detected ------------------
  // Links enqueue into the fetch queue (worker loop processes them one at a time).
  const onLinkChange = (text: string) => {
    setLink(text);
    setFetchResults(null);
    setFetchError(null);
    setFailedUrl(null);
    setFetchFailure(null);
  };

  /** Queue replaces the immediate-fetch path: Fetch tap enqueues the link.
   *  YouTube-only gate: a link with no parseable video id is rejected in
   *  the error card — no queue row, no Recent entry, no Retry (failedUrl
   *  stays null), and the field is cleared, as on a successful fetch. */
  /** Save My Movie Pro: every video uses one AI scan, checked on the
   *  server before it is queued (the paywall opens at the limit). Videos
   *  already waiting in the queue count as pending scans. */
  const startScan = async (url: string, via: 'paste' | 'share'): Promise<boolean> => {
    const pending = queueItems.filter((i) => i.status !== 'failed').length;
    if (!(await pro.checkScan(parseYouTubeId(url), pending))) return false;
    await enqueue(url, via);
    pro.logEvent('video_added', via);
    return true;
  };

  const submitLink = () => {
    const trimmed = link.trim();
    if (!trimmed) return;
    if (!parseYouTubeId(trimmed)) {
      setFetchResults(null);
      setFetchError(REJECT_NON_YOUTUBE);
      setFailedUrl(null);
      setFetchFailure(null);
      setLink('');
      return;
    }
    setLink('');
    void startScan(trimmed, 'paste').then((started) => {
      // Out of scans: put the link back so it isn't lost.
      if (!started) setLink(trimmed);
    });
  };

  // ---- Share-extension deep link --------------------------------------------
  // The iOS share extension opens movierecommender://import?sharedUrl=... .
  // The incoming URL seeds the link field and enqueues into the fetch queue —
  // the worker picks it up; nothing runs immediately.
  // The last link handled, not just "one was": a second video shared while
  // this screen is still open arrives as a new sharedUrl on the same screen,
  // and used to be dropped without a word (Dec 30).
  const sharedHandled = useRef<string | null>(null);
  useEffect(() => {
    // Mount diagnostic: log whether a shared URL arrived and the queue
    // length at the time, so a share lost to the load race is visible in
    // the device log instead of failing silently. The URL itself is never
    // logged.
    console.log('[import] sharedUrl:', sharedUrl ? 'present' : 'absent', 'queue length:', queueItems.length);
    if (!sharedUrl || sharedHandled.current === String(sharedUrl)) return;
    const incoming = String(sharedUrl);
    sharedHandled.current = incoming;
    // YouTube-only gate, same as the Fetch tap: a shared non-YouTube
    // link shows the rejection in the error card instead of enqueueing.
    // Deferred a microtask so the effect body itself sets no state
    // (react-hooks/set-state-in-effect).
    if (!parseYouTubeId(incoming)) {
      queueMicrotask(() => {
        setFetchResults(null);
        setFetchError(REJECT_NON_YOUTUBE);
        setFailedUrl(null);
        setFetchFailure(null);
      });
      return;
    }
    // Share-extension URLs go through the fetch queue now — no auto-run.
    // Don't seed the text field: the queue shows the item, and leaving the
    // URL in the field would let one Fetch tap enqueue it a second time.
    void startScan(incoming, 'share').then((started) => {
      // Out of scans: keep the shared link in the field so it isn't lost.
      if (!started) setLink(incoming);
    });
    // The guard ref above keeps this to once per link, so no dependency tracking is needed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sharedUrl]);

  // ---- Fetch queue worker: one item at a time, oldest queued first -------------
  // Guard ref so the effect never starts two items concurrently. processQueueItem
  // returns a result and never throws; the finally resets the guard regardless.
  const queueProcessingRef = useRef(false);
  // Retry timer (backlog #98): when the earliest not-yet-due queued retry
  // is within 60 min, this tick wakes the worker effect at that moment so
  // an open app retries short waits without user action. Longer waits are
  // the server's job (its cron claims the row when retry_at is due).
  const [retryTick, setRetryTick] = useState(0);
  useEffect(() => {
    const now = Date.now();
    const upcoming = queueItems
      .filter((i) => i.status === 'queued' && i.retryAt && i.retryAt > now)
      .map((i) => i.retryAt as number)
      .sort((a, b) => a - b)[0];
    if (upcoming === undefined || upcoming - now > 60 * 60_000) return;
    const t = setTimeout(() => setRetryTick((v) => v + 1), upcoming - now);
    return () => clearTimeout(t);
  }, [queueItems]);
  useEffect(() => {
    if (queueProcessingRef.current) return;
    // Not-yet-due retries wait: a re-queued row is only picked up once
    // its retry time arrives (backlog #98).
    const next = queueItems
      .filter((i) => i.status === 'queued' && (!i.retryAt || i.retryAt <= Date.now()))
      .sort((a, b) => a.createdAt - b.createdAt)[0];
    if (!next) return;
    if (queueItems.some((i) => i.status === 'processing')) return;
    queueProcessingRef.current = true;
    (async () => {
      try {
        await updateItem(next.id, { status: 'processing', progress: null });
        const result = await processQueueItem(next.url, {
          tmdbKey: settings.tmdbKey,
          importReel,
          addMovie,
          hasMovie,
          // Save My Movie Pro limits: 5 / 10-minute videos, 25-movie free watchlist.
          maxVideoSeconds: pro.maxVideoSeconds,
          watchlistRoom: pro.watchlistRoom(),
          // Progress ticks skip AsyncStorage (persist: false) — they fire
          // every 250ms for up to 45s and only feed the in-memory bar.
          onProgress: (f) => { void updateItem(next.id, { progress: f }, { persist: false }); },
        });
        // Rider (backlog #70): write the worker-fetched video title back so
        // QueueRow shows the title instead of the raw URL.
        if (result.videoTitle) {
          await updateItem(next.id, { videoTitle: result.videoTitle });
        }
        if (result.ok) {
          // One AI scan for a video that added movies (Pro plan).
          if ((result.added ?? 0) > 0) {
            void pro.recordScan(parseYouTubeId(next.url), next.via);
            pro.logEvent('scan_done', next.via);
          }
          if ((result.notAdded ?? 0) > 0) {
            pro.openPaywall({ reason: 'watchlist_partial', notAdded: result.notAdded });
          } else if ((result.added ?? 0) >= 5 && await pro.takeGoodMoment()) {
            setGoodMoment(true);
          }
          // Record first, then auto-dismiss — failure path mirrors this order.
          await recordVideo({
            url: next.url,
            videoTitle: result.videoTitle ?? null,
            titles: result.results.slice(0, 10).map((r) => ({ title: r.title, unverified: !!r.unverified })),
            status: result.results.some((r) => r.unverified) ? 'partial' : 'success',
            error: null,
          });
          // Results card is set BEFORE the queue row is removed, so both
          // state updates flush in the same render — the row never vanishes
          // leaving a gap before the card appears.
          setFetchResults(result.results.slice(0, 10));
          setFetchError(null);
          setFailedUrl(null);
          setFetchFailure(null);
          // Verified completion (backlog #102): mirror 'done' + the added
          // count to the server row and wait for the ack BEFORE the local
          // item goes away — the server's next-minute push step reads
          // result.added, so the push lands within about a minute instead
          // of the 10-min stale rescue. completeItem keeps a pending
          // record + a Diagnostics entry when the mirror can't land, so a
          // one-off failure can never strand the row silently again.
          // Failed and re-queued items never reach this branch.
          await completeItem(next.id, {
            titles: result.results.slice(0, 10).map((r) => r.title),
            added: result.added ?? 0,
          });
        } else if (result.rejected) {
          // Rejected non-YouTube link from the worker gate (a stale
          // pre-existing queue row — fresh links never reach here, the
          // Add-screen gate stops them). Nothing is recorded: no failed
          // Recent entry, no updateItem({status:'failed'}) so no
          // mirrorFail to the server, and no Retry — failedUrl stays
          // null, which hides the error card's Retry button. The item
          // is simply removed.
          setFetchError(result.error ?? REJECT_NON_YOUTUBE);
          setFetchResults(null);
          setFailedUrl(null);
          setFetchFailure(null);
          await removeItem(next.id);
        } else if (
          (result.failureReason === 'transient' || result.failureReason === 'deadline') &&
          next.retryCount < 2
        ) {
          // Transient Gemini failure (quota / outage / deadline): re-queue
          // for an automatic retry instead of failing (backlog #98, max 2
          // auto re-queues per video). The row stays 'queued' with its
          // retry time and message — NO Recent 'failed' entry, NO error
          // card, and the item is NOT removed. The server mirrors it via
          // updateItem (mirrorRetry), so its cron can retry it too.
          const retryAt = computeRetryAt(
            result.failureReason,
            result.failureStatus,
            result.failureRetryAfterMs,
            next.retryCount,
          );
          const retryMessage = formatRetryMessage(result.failureReason, result.failureStatus, retryAt);
          await updateItem(next.id, {
            status: 'queued',
            retryAt,
            retryCount: next.retryCount + 1,
            retryMessage,
            error: null,
            progress: null,
            retryReason: result.failureReason,
            retryStatus: result.failureStatus,
          });
        } else {
          const error = result.error ?? 'Something went wrong.';
          pro.logEvent('scan_failed', result.tooLong ? 'too_long' : (result.failureReason ?? 'error'));
          // A free user's video over 5 minutes but within Pro's 10: that's a
          // Pro feature, so the paywall opens over the error.
          if (result.tooLong && !pro.isPro && (result.durationSeconds ?? 0) <= pro.plan.proMaxVideoSeconds) {
            pro.openPaywall({ reason: 'video_length' });
          }
          // Mirror the failure BEFORE removing the item: updateItem with
          // status 'failed' runs mirrorFail, so the server row reads
          // 'failed' (with the error) instead of 'done'. removeItem
          // alone used to mirror 'done' unconditionally, which made
          // mirrorFail unreachable and the server could never rescue
          // the row. The local 'failed' item is dropped on load anyway
          // (loadQueue filters it), so the status only lives long
          // enough to mirror.
          await updateItem(next.id, { status: 'failed', error });
          // Record first, then auto-dismiss — mirrors the success path.
          await recordVideo({
            url: next.url,
            videoTitle: result.videoTitle ?? null,
            titles: [],
            status: 'failed',
            error,
            failureReason: result.failureReason ?? null,
            failureStatus: result.failureStatus ?? null,
            failureAt: Date.now(),
          });
          // Error card set before the row is removed — same no-gap ordering
          // as the success path above. The sentence stays the locked copy;
          // the reason rides in fetchFailure for the Diagnostic line.
          setFetchError(error);
          setFetchResults(null);
          setFailedUrl(next.url);
          setFetchFailure(result.failureReason
            ? {
              reason: result.failureReason,
              ...(result.failureStatus !== undefined ? { httpStatus: result.failureStatus } : {}),
              at: Date.now(),
            }
            : null);
          await removeItem(next.id);
        }
      } finally {
        queueProcessingRef.current = false;
      }
    })();
  }, [queueItems, retryTick, updateItem, removeItem, completeItem, settings.tmdbKey, importReel, addMovie, hasMovie, recordVideo, pro]);

  const confirmClearVideos = () => {
    Alert.alert(
      'Clear recent videos?',
      'This removes your recent videos history. Movies already in your Watchlist are untouched. This can’t be undone.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Clear',
          style: 'destructive',
          onPress: () => { setExpandedVideoId(null); void clearVideos(); },
        },
      ],
    );
  };

  return (
    <ScrollView style={styles.container} contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
      <SheetGrabber />
      {/* "Try it now" leaves this screen first, so the link they share back
        * opens a fresh Add Movie screen and is picked up. */}
      <ShareGuide visible={shareGuide} onClose={() => setShareGuide(false)} onTry={() => router.back()} />
      <View style={[styles.section, styles.firstSection]}>
        <Text style={styles.heading}>Add by title</Text>
        <View style={styles.sectionCard}>
          <View style={styles.inputWrap}>
          <Ionicons name="search" size={18} color="rgba(255,255,255,0.55)" />
          <TextInput
            style={styles.input}
            value={query}
            onChangeText={onQueryChange}
            accessibilityLabel="Search movies"
            placeholder="e.g. Predestination"
            placeholderTextColor={PLACEHOLDER}
            onSubmitEditing={submitSearch}
            returnKeyType="search"
          />
          </View>
          {searching && <ActivityIndicator color="#fff" style={styles.loader} />}
          {!searching && query.trim().length > 0 && results.length === 0 && (
            <Text style={styles.body}>No matches — check the spelling, or try the original title.</Text>
          )}
          {results.map((m) => {
            const uri = posterUrl(m.posterPath);
            return (
              <Pressable key={`${m.mediaType}-${m.tmdbID}-${m.title}`} style={styles.result} onPress={() => addManual(m)}>
                {uri ? (
                  <Image source={{ uri }} style={styles.thumb} />
                ) : (
                  <View style={[styles.thumb, styles.thumbFallback]}>
                    <Text>🎬</Text>
                  </View>
                )}
                <View style={styles.resultText}>
                  <Text style={styles.resultTitle} numberOfLines={1}>{m.title}</Text>
                  <Text style={styles.resultSub}>
                    {[m.year > 0 ? String(m.year) : null, m.mediaType === 'tv' ? 'Series' : 'Movie']
                      .filter(Boolean)
                      .join(' · ')}
                  </Text>
                </View>
                <Text style={styles.addPlus}>＋</Text>
              </Pressable>
            );
          })}
          {query.trim().length > 0 && (
            <Pressable style={styles.result} onPress={saveAsTyped}>
              <ClapboardPoster style={styles.thumb} />
              <View style={styles.resultText}>
                <Text style={styles.resultTitle} numberOfLines={2}>
                  Don&apos;t see it? Save &quot;{query.trim()}&quot; exactly as typed
                </Text>
              </View>
              <Text style={styles.addPlus}>＋</Text>
            </Pressable>
          )}
        </View>
      </View>

      <View style={styles.section}>
        <Text style={styles.heading}>Scan a YouTube video with AI</Text>
        <View style={styles.sectionCard}>
          <Pressable
            style={styles.shareRow} onPress={() => setShareGuide(true)} testID="open-share-guide"
            accessibilityRole="button" accessibilityLabel="Share straight from YouTube. See how in 13 seconds"
          >
            <View style={styles.shareIcon}><Ionicons name="arrow-redo" size={18} color="#fff" /></View>
            <View style={styles.shareText}>
              <Text style={styles.shareTitle}>Share straight from YouTube</Text>
              <Text style={styles.shareSub}>See how in 13 seconds</Text>
            </View>
            <Ionicons name="chevron-forward" size={18} color="#c8c8cd" />
          </Pressable>
          <View style={stackFetch ? styles.fetchColumn : styles.fetchRow}>
            <View style={[styles.inputWrap, !stackFetch && styles.inputFlex]}>
            <Ionicons name="link" size={18} color="rgba(255,255,255,0.55)" />
            <TextInput
              style={styles.input}
              value={link}
              onChangeText={onLinkChange}
              accessibilityLabel="Paste link"
              placeholder="Paste a link here"
              placeholderTextColor={PLACEHOLDER}
              autoCapitalize="none"
              autoCorrect={false}
            />
            </View>
            <Pressable
              style={[styles.fetchButton, !link.trim() && styles.fetchButtonDisabled]}
              onPress={submitLink}
              disabled={!link.trim()}
            >
              <Text style={styles.fetchButtonText}>✨ Scan with AI</Text>
            </Pressable>
          </View>
          <Text style={styles.body}>
            Paste a link and AI finds the movies. Uses 1 AI scan. {pro.scansLeft} of {pro.scansLimit} left this month.
          </Text>
          {isProcessing && (
            <View style={styles.progressWrap}>
              <View style={styles.progressRow}>
                <ActivityIndicator size="small" color="#fff" />
                <Text style={styles.progressText}>AI is finding the movies…</Text>
              </View>
              <StageProgressBar
                progress={queueItems.find((i) => i.status === 'processing')?.progress ?? 0}
              />
            </View>
          )}
          <QueueList items={queueItems} />
          {fetchResults && fetchResults.length > 0 && (
            <View style={styles.resultsCard}>
              <Text style={styles.resultsHeader}>
                {fetchResults.length === 1 ? 'AI found 1 movie' : `AI found ${fetchResults.length} movies`}
              </Text>
              {fetchResults.map((r, i) => (
                r.unverified ? (
                  <View key={`${i}-${r.title}`} style={styles.unverifiedRow}>
                    <Text style={styles.unverifiedTitle}>Couldn&apos;t verify this title</Text>
                    <Text style={styles.unverifiedRawTitle}>{r.title}</Text>
                  </View>
                ) : (
                  <Pressable key={`${i}-${r.title}`} onPress={() => router.push('/(tabs)')}>
                    <Text style={styles.resultsRow}>
                      {i + 1}. {r.title}
                    </Text>
                  </Pressable>
                )
              ))}
            </View>
          )}
          {goodMoment && !pro.isPro && (
            <View style={styles.goodMoment}>
              <Text style={styles.goodMomentText}>Pro gives you {pro.plan.proScansPerMonth} AI scans a month.</Text>
              <Pressable onPress={() => { setGoodMoment(false); pro.openPaywall({ reason: 'good_moment' }); }} hitSlop={8}>
                <Text style={styles.goodMomentLink}>See Pro</Text>
              </Pressable>
              <Pressable onPress={() => setGoodMoment(false)} hitSlop={8} accessibilityLabel="Dismiss">
                <Ionicons name="close" size={18} color="rgba(255,255,255,0.6)" />
              </Pressable>
            </View>
          )}
          {fetchError && (
            <View style={styles.errorCard}>
              <Text style={styles.errorText}>{fetchError}</Text>
              {/* Diagnostic line, not user-facing copy: shows WHY the
               * lookup failed when the reason is known and it wasn't a
               * genuine "no movies" video. The sentence above stays the
               * locked copy; a distinct outage sentence needs Harpreet's
               * approval first. */}
              {!!fetchFailure && fetchFailure.reason !== 'no_movies' && (
                <Text style={styles.errorDiag}>
                  Diagnostic: {describeGeminiFailure(fetchFailure)}
                </Text>
              )}
              {!!failedUrl && (
                <Pressable style={styles.retryButton} onPress={() => { void startScan(failedUrl, 'paste'); }}>
                  <Text style={styles.retryButtonText}>Retry</Text>
                </Pressable>
              )}
            </View>
          )}
        </View>
      </View>

      <View style={styles.section}>
        <View style={styles.headingRow}>
          <Text style={styles.heading}>🕘&nbsp; Recent videos</Text>
          <Pressable
            style={styles.clearButton}
            onPress={confirmClearVideos}
          >
            <Text style={styles.clearButtonText}>Clear</Text>
          </Pressable>
        </View>
        <View style={styles.sectionCard}>
          {recentVideos.length === 0 ? (
            <Text style={styles.emptyText}>Videos you fetch will show up here.</Text>
          ) : (
            recentVideos.map((entry) => (
              <RecentVideoRow
                key={entry.id}
                entry={entry}
                expanded={expandedVideoId === entry.id}
                onToggle={() => setExpandedVideoId((cur) => (cur === entry.id ? null : entry.id))}
                onRetry={(url) => { void startScan(url, 'paste'); }}
              />
            ))
          )}
        </View>
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#000' },
  content: { padding: 20, paddingTop: 8, paddingBottom: 48 },
  section: { marginTop: 20 },
  // With the screen title dropped, the first section sits closer to the top.
  firstSection: { marginTop: 4 },
  sectionCard: { backgroundColor: 'rgba(255,255,255,0.06)', borderRadius: 14, padding: 14, borderWidth: 1, borderColor: 'rgba(255,255,255,0.25)' },
  divider: { height: 1, backgroundColor: '#2c2c2e', marginTop: 28 },
  heading: { color: '#fff', fontSize: 19, fontWeight: '800' },
  headingRow: { flexDirection: 'row', justifyContent: 'flex-start', alignItems: 'center', gap: 10 },
  body: { color: 'rgba(255,255,255,0.7)', fontSize: 14, lineHeight: 21, marginTop: 8, marginBottom: 10 },
  emptyText: { color: 'rgba(255,255,255,0.55)', fontSize: 14, lineHeight: 21, marginTop: 4 },
  inputWrap: {
    flexDirection: 'row', alignItems: 'center', gap: 8,
    backgroundColor: FIELD_BG, borderRadius: 12, paddingLeft: 12,
    borderWidth: 1, borderColor: 'rgba(255,255,255,0.18)',
  },
  input: {
    flex: 1, color: '#fff', paddingRight: 14, paddingVertical: 13, fontSize: 15,
  },
  inputFlex: { flex: 1 },
  shareRow: {
    flexDirection: 'row', alignItems: 'center', gap: 12, marginBottom: 14,
    backgroundColor: 'rgba(255,69,58,0.14)', borderRadius: 12, padding: 12,
    borderWidth: 1, borderColor: 'rgba(255,69,58,0.55)',
  },
  shareIcon: { width: 34, height: 34, borderRadius: 17, backgroundColor: '#FF453A', alignItems: 'center', justifyContent: 'center' },
  shareText: { flex: 1 },
  shareTitle: { color: '#fff', fontSize: 15, fontWeight: '700' },
  shareSub: { color: '#b9b9be', fontSize: 13, marginTop: 2 },
  fetchRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  fetchColumn: { gap: 10 },
  headerBack: { marginRight: 24 },
  fetchButton: {
    backgroundColor: '#fff', borderRadius: 12, paddingHorizontal: 20,
    paddingVertical: 13, alignItems: 'center', justifyContent: 'center',
  },
  fetchButtonDisabled: { opacity: 0.35 },
  fetchButtonText: { color: '#000', fontSize: 15, fontWeight: '700' },
  progressWrap: { marginTop: 4, marginBottom: 10 },
  progressRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 8 },
  progressText: { color: 'rgba(255,255,255,0.85)', fontSize: 14, lineHeight: 21 },
  unverifiedRow: { marginTop: 10 },
  unverifiedTitle: { color: '#fff', fontSize: 14, fontWeight: '700', lineHeight: 22 },
  unverifiedRawTitle: { color: 'rgba(255,255,255,0.75)', fontSize: 14, lineHeight: 20, marginTop: 2 },
  // Flat panels, not nested cards: the section card is the single card,
  // so results/error sit behind a top divider instead of their own #1c1c1e box.
  resultsCard: {
    marginTop: 14, paddingTop: 14,
    borderTopWidth: 1, borderTopColor: 'rgba(255,255,255,0.15)',
  },
  goodMoment: {
    flexDirection: 'row', alignItems: 'center', gap: 12, marginTop: 14,
    backgroundColor: 'rgba(255,69,58,0.12)', borderRadius: 12, padding: 12,
    borderWidth: 1, borderColor: 'rgba(255,69,58,0.4)',
  },
  goodMomentText: { color: '#fff', fontSize: 14, fontWeight: '700', flex: 1 },
  goodMomentLink: { color: '#FF453A', fontSize: 14, fontWeight: '800' },
  resultsHeader: { color: '#34C759', fontSize: 16, fontWeight: '800', marginBottom: 10 },
  resultsRow: { color: 'rgba(255,255,255,0.85)', fontSize: 14, lineHeight: 24 },
  errorCard: {
    marginTop: 14, paddingTop: 14,
    borderTopWidth: 1, borderTopColor: 'rgba(255,255,255,0.15)',
  },
  errorText: { color: '#ff453a', fontSize: 14, lineHeight: 21 },
  // Muted diagnostic detail under an error (Queue card / Recent row):
  // factual, clearly not product copy.
  errorDiag: { color: 'rgba(255,255,255,0.55)', fontSize: 12, lineHeight: 18, marginTop: 6 },
  recentDiag: { color: 'rgba(255,255,255,0.55)', fontSize: 12, lineHeight: 18, marginTop: 6 },
  recentRow: {
    paddingVertical: 10, marginTop: 4,
  },
  recentHeader: { flexDirection: 'row', alignItems: 'center' },
  recentStatus: { flexDirection: 'row', alignItems: 'center', gap: 6, marginLeft: 8 },
  recentStatusWord: { fontSize: 13, fontWeight: '700' },
  recentChevron: { color: 'rgba(255,255,255,0.55)', fontSize: 14, fontWeight: '700' },
  recentGlyph: { fontSize: 18, fontWeight: '800' },
  recentErrorSub: { color: '#ff453a', fontSize: 13, marginTop: 4, lineHeight: 18 },
  recentExpanded: { marginTop: 12, paddingTop: 12, borderTopWidth: 1, borderTopColor: 'rgba(255,255,255,0.15)' },
  retryButton: {
    backgroundColor: '#fff', borderRadius: 10, paddingHorizontal: 18,
    paddingVertical: 13, minHeight: 44, justifyContent: 'center',
    alignSelf: 'flex-start', marginTop: 10, alignItems: 'center',
  },
  retryButtonText: { color: '#000', fontSize: 14, fontWeight: '700' },
  // Clear deletes history, so it is a muted red TEXT button (not a white
  // pill like Fetch/Retry, which would read as a main action). marginLeft
  // auto pushes it right in the headingRow; 44pt target like Retry.
  clearButton: {
    marginLeft: 'auto', minHeight: 44, paddingHorizontal: 12,
    paddingVertical: 13, alignItems: 'center', justifyContent: 'center',
  },
  clearButtonText: { color: '#ff453a', fontSize: 14, fontWeight: '700' },
  loader: { marginTop: 16 },
  // Flat rows: transparent, no radius — the section card is the single card.
  result: {
    flexDirection: 'row', alignItems: 'center',
    paddingVertical: 10, marginTop: 4,
  },
  thumb: { width: 44, height: 66, borderRadius: 8, backgroundColor: '#2c2c2e' },
  // Landscape 4:3 video thumb to match hqdefault.jpg (480x360) — no portrait crop.
  videoThumb: { width: 88, height: 66, borderRadius: 8, backgroundColor: '#2c2c2e' },
  thumbFallback: { alignItems: 'center', justifyContent: 'center' },
  resultText: { flex: 1, marginLeft: 12 },
  resultTitle: { color: '#fff', fontSize: 15, fontWeight: '700' },
  resultDate: { color: 'rgba(255,255,255,0.55)', fontSize: 13, marginTop: 4 },
  resultSub: { color: 'rgba(255,255,255,0.55)', fontSize: 13, marginTop: 4 },
  addPlus: { color: '#30d158', fontSize: 24, fontWeight: '700', marginRight: 6 },
});
