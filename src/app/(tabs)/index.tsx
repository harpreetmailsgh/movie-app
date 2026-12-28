import React, { useMemo, useRef, useState } from 'react';
import { View, Text, StyleSheet, Pressable } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { router } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { useStore } from '../../lib/store';
import { Movie } from '../../lib/types';
import SwipeDeck, { SwipeDir } from '../../components/SwipeDeck';
import ViewHeader from '../../components/ViewHeader';
import TilesView from '../../components/TilesView';
import ListView from '../../components/ListView';
import { useSharedFilters, applyFilters } from '../../lib/sharedFilters';
import FilterBar from '../../components/FilterBar';
import MovieProgressBar from '../../components/MovieProgressBar';
import GuideOverlay, { GuideOverlayHandle, GuideMark } from '../../components/GuideOverlay';
import ScansLeftBanner from '../../components/ScansLeftBanner';

// Coach-mark arrows for the Watchlist's first-time guide: ↑ Seen, ↓ Trash,
// ← → Next. Rendered by GuideOverlay; hidden once this tab's guide flag flips.
const WATCHLIST_GUIDE_MARKS: GuideMark[] = [
  { dir: 'up', label: 'Seen', color: '#0a84ff' },
  { dir: 'down', label: 'Trash', color: '#ff453a' },
  { dir: 'left', label: 'Next', color: '#ff9f0a' },
  { dir: 'right', label: 'Next', color: '#ff9f0a' },
];

export default function WatchlistScreen() {
  const {
    movies, ready, settings, setWatchlistView,
    moveMovie, deleteMovie, cycleToBack, setGuideSeen, seedingPosters,
  } = useStore();
  const insets = useSafeAreaInsets();
  const [filters, setFilters] = useSharedFilters();
  // Jump-to-cards machinery (focusId/originView): retained as-is so the
  // cards view jump keeps working; tile/row taps now open the detail page.
  // originView remembers where the jump came from so the back chevron
  // can return to it; null when cards was reached normally.
  const [focusId, setFocusId] = useState<string | null>(null);
  const [originView, setOriginView] = useState<'tiles' | 'list' | null>(null);

  const view = settings.watchlistView;

  const watchlist = useMemo(
    () => movies.filter((m) => m.status === 'watchlist'),
    [movies]
  );

  // Alphabetical A→Z for tiles/list — sorted copy, never the stored order.
  const filtered = useMemo(
    () => [...applyFilters(watchlist, filters)].sort((a, b) => a.title.localeCompare(b.title)),
    [watchlist, filters]
  );

  // Cards deck: library order, NOT A→Z. "Next" swipes (left/right) cycle the
  // card to the back of the stored order via cycleToBack — on a sorted deck
  // that reorder is a no-op, so the deck could never advance past the top
  // card (v1.6.0 regression).
  const deckOrder = useMemo(
    () => applyFilters(watchlist, filters),
    [watchlist, filters]
  );

  const deck = useMemo(() => {
    if (!focusId) return deckOrder;
    const m = deckOrder.find((t) => t.id === focusId);
    return m ? [m, ...deckOrder.filter((t) => t.id !== focusId)] : deckOrder;
  }, [deckOrder, focusId]);

  const clearJump = () => {
    setFocusId(null);
    setOriginView(null);
  };

  const changeView = (v: 'cards' | 'tiles' | 'list') => {
    clearJump();
    setWatchlistView(v);
  };

  // Tapping a tile/row opens the detail page; the cards view stays
  // reachable via the view switcher.
  const openDetail = (m: Movie) => {
    router.push(`/movie/${m.id}`);
  };

  const goBackToOrigin = () => {
    const target = originView ?? 'tiles';
    clearJump();
    setWatchlistView(target);
  };

  // First-time guide: animated coach-mark arrows floating over the deck.
  // Shows when the deck has cards and this tab's guide hasn't been seen
  // (fresh install or Settings → Replay guide); fades out permanently on
  // the user's first swipe, then this tab's guide flag flips and the
  // overlay unmounts for good.
  const guideRef = useRef<GuideOverlayHandle>(null);
  const showGuide = ready && !settings.guideSeenWatchlist && view === 'cards' && deck.length > 0;

  const handleSwipe = (dir: SwipeDir, movie: Movie) => {
    guideRef.current?.dismiss();
    clearJump();
    if (dir === 'left' || dir === 'right') {
      // Next: cycle the card to the back of the deck.
      cycleToBack(movie.id);
    } else if (dir === 'up') {
      moveMovie(movie.id, 'seen');
    } else if (dir === 'down') {
      deleteMovie(movie.id);
    }
  };

  if (!ready) {
    return (
      <View style={styles.center}>
        <View style={styles.progressWrap}>
          <MovieProgressBar indeterminate size="large" />
        </View>
        <Text style={styles.dim}>Loading your watchlist…</Text>
      </View>
    );
  }

  // First-launch seed path: while the top-5 seeds are enriched with posters,
  // show the large film-strip loader — same component and look as the
  // Trending tab's loading state. Enrichment done (or timed out) → the
  // existing flow resumes below: deck + coach-mark arrows.
  if (seedingPosters) {
    return (
      <View style={styles.center}>
        <View style={styles.progressWrap}>
          <MovieProgressBar indeterminate size="large" />
        </View>
        <Text style={styles.dim}>Loading posters…</Text>
      </View>
    );
  }

  return (
    <View style={[styles.container, { paddingTop: insets.top }]}>
      <ViewHeader
        title="Watchlist"
        value={view}
        onChange={changeView}
      />
      <FilterBar values={filters} onChange={setFilters} />
      {/* Not while the first-time guide shows: its "Tap to switch views" hint sits on the same spot. */}
      {!showGuide && <ScansLeftBanner />}

      {view === 'cards' && (
        <View style={styles.deckArea}>
          {deck.length === 0 ? (
            <View style={styles.center}>
              <Text style={styles.emptyIcon}>🎬</Text>
              <Text style={styles.emptyTitle}>Nothing here yet</Text>
              <Text style={styles.dim}>
                {watchlist.length === 0
                  ? 'Save movies from Trending or add your own with +.'
                  : 'No movies match these filters.'}
              </Text>
            </View>
          ) : (
            <View style={styles.deckWrap}>
              <SwipeDeck
                cards={deck}
                onSwipe={handleSwipe}
                trashBin
                toBackDirs={['left', 'right']}
                onInfoTap={(m) => router.push(`/movie/${m.id}`)}
                animation={settings.cardAnimation}
                deckStyle={settings.deckStyle}
              />
              {/* Floating back button on the poster after a tile/row jump. */}
              {originView !== null && (
                <Pressable
                  accessibilityLabel="Back"
                  hitSlop={6}
                  style={styles.jumpBack}
                  onPress={goBackToOrigin}
                >
                  <Ionicons name="chevron-back" size={26} color="#1c1c1e" />
                </Pressable>
              )}
              {/* Coach-mark arrows for the first-time guide — pointer-transparent
                  so swipes pass through; the overlay fades out on first swipe. */}
              {showGuide && (
                <GuideOverlay
                  ref={guideRef}
                  marks={WATCHLIST_GUIDE_MARKS}
                  showViewHint={true}
                  onDismiss={() => setGuideSeen('watchlist')}
                />
              )}
            </View>
          )}
        </View>
      )}

      {view === 'tiles' && (
        <TilesView movies={filtered} onSelect={openDetail} emptyText="Nothing in your watchlist yet." />
      )}

      {view === 'list' && (
        <ListView
          movies={filtered}
          onSelect={openDetail}
          actions={{
            onSeen: (m) => moveMovie(m.id, 'seen'),
            onRemove: (m) => deleteMovie(m.id),
          }}
          emptyText="Nothing in your watchlist yet."
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#000', paddingBottom: 24 },
  deckArea: { flex: 1, alignItems: 'center', justifyContent: 'flex-start', marginTop: 8 },
  deckWrap: { position: 'relative' },
  // Floating back button after a tile/row jump: white solid circle with a dark
  // chevron, so it stays visible on any poster art (dark or light).
  jumpBack: {
    position: 'absolute',
    top: 12,
    left: 12,
    zIndex: 10,
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: '#fff',
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.35,
    shadowRadius: 4,
    elevation: 4,
  },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24, gap: 12 },
  // Same wrapper as the import screen's fetching bar.
  progressWrap: { marginTop: 12, width: '80%' },
  dim: { color: 'rgba(255,255,255,0.6)', fontSize: 14, textAlign: 'center' },
  emptyIcon: { fontSize: 56, marginBottom: 12 },
  emptyTitle: { color: '#fff', fontSize: 20, fontWeight: '800', marginBottom: 8 },
});
