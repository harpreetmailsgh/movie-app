import React, { useEffect, useRef, useState } from 'react';
import { View, Text, ScrollView, Image, Pressable, StyleSheet, Linking, TextInput, Alert } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useLocalSearchParams, router } from 'expo-router';
import { useStore } from '../../lib/store';
import { getFeedItem } from '../../lib/feedCache';
import { posterUrl, tmdbUrl } from '../../lib/types';
import { resolveTrailerForTitle } from '../../lib/tmdb';
import { firstYoutubeResultId } from '../../lib/youtube';
import ClapboardPoster from '../../components/ClapboardPoster';
import SheetGrabber from '../../components/SheetGrabber';
import MovieProgressBar from '../../components/MovieProgressBar';

export default function MovieDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { movies, moveMovie, deleteMovie, updateMovie, revalidateTitle, settings, playTrailer } = useStore();
  // Library first; fall back to the in-memory feed cache so tapping a
  // Trending tile (feed items are not in the library) still renders the
  // detail page. Library data always wins; feed items are never written
  // into the library.
  const movie = movies.find((m) => m.id === id) ?? getFeedItem(id);
  const inLibrary = movies.some((m) => m.id === id);
  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState('');
  const [resolvingTrailer, setResolvingTrailer] = useState(false);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  if (!movie) {
    return (
      <View style={styles.center}>
        <Text style={styles.dim}>This entry no longer exists.</Text>
      </View>
    );
  }

  const openTrailer = async () => {
    // Only the trailer video itself ever opens, inside the app: the official
    // TMDB trailer when there is one, otherwise the top YouTube result for
    // "<title> <year> official trailer". The "not found" note only appears
    // when both come up empty — never a search page.
    // Cached key from the enrich/backfill pass: plays immediately, direct call.
    if (movie.trailerKey) {
      playTrailer(`https://www.youtube.com/embed/${movie.trailerKey}?autoplay=1&rel=0`);
      return;
    }
    // A resolve is already in flight — extra taps are ignored.
    if (resolvingTrailer) return;
    setResolvingTrailer(true);
    try {
      // Single TMDB search with a strict title-agreement guard — the tap
      // never does heavy searching; the enrich/backfill pass already saved
      // keys for everything it could match.
      const tmdb = await resolveTrailerForTitle(movie.title, movie.mediaType, settings.tmdbKey);
      if (!mountedRef.current) return;
      let videoKey: string | null = tmdb ? tmdb.key : null;
      if (!videoKey) {
        // The YouTube scrape has no built-in timeout, so bound it here at
        // 6s — worst case the whole resolve takes ~12s, never silent forever.
        videoKey = await Promise.race([
          firstYoutubeResultId(`${movie.title} ${movie.year || ''} official trailer`),
          new Promise<null>((resolve) => setTimeout(() => resolve(null), 6000)),
        ]);
        if (!mountedRef.current) return;
      }
      if (!videoKey) {
        Alert.alert(`We couldn't find a trailer for "${movie.title}".`);
        return;
      }
      if (!mountedRef.current) return;
      playTrailer(`https://www.youtube.com/embed/${videoKey}?autoplay=1&rel=0`);
    } finally {
      if (mountedRef.current) setResolvingTrailer(false);
    }
  };

  const uri = posterUrl(movie.posterPath, 'w780');

  const saveTitle = async () => {
    const t = titleDraft.trim();
    setEditingTitle(false);
    if (!t) return;
    updateMovie(movie.id, { title: t, needsReview: true });
    await revalidateTitle(movie.id, t);
  };

  return (
    <ScrollView style={styles.container} contentContainerStyle={styles.content}>
      <SheetGrabber />
      {uri ? (
        <Image source={{ uri }} style={styles.poster} resizeMode="cover" />
      ) : movie.needsReview && movie.status === 'watchlist' ? (
        <ClapboardPoster style={styles.poster} />
      ) : (
        <View style={[styles.poster, styles.posterFallback]}>
          <Text style={styles.fallbackIcon}>{movie.mediaType === 'tv' ? '📺' : '🎬'}</Text>
        </View>
      )}

      {/* One main action (Dec 17): a full-width red Watch trailer button,
          then two quieter grey buttons, so removing a movie by accident is
          harder. Same actions as before. */}
      <Pressable
        style={styles.trailerBtn}
        onPress={openTrailer}
        disabled={resolvingTrailer}
        accessibilityRole="button"
        accessibilityLabel="Watch trailer"
      >
        {resolvingTrailer ? (
          <MovieProgressBar indeterminate size="small" />
        ) : (
          <>
            <Ionicons name="play" size={18} color="#fff" />
            <Text style={styles.trailerBtnText}>Watch trailer</Text>
          </>
        )}
      </Pressable>
      {inLibrary && (
        <View style={styles.actionRow}>
          {movie.status !== 'seen' && (
            <Pressable
              style={styles.quietBtn}
              accessibilityRole="button"
              accessibilityLabel="Mark as seen"
              onPress={() => {
                moveMovie(movie.id, 'seen');
                router.back();
              }}
            >
              <Ionicons name="checkmark-circle-outline" size={18} color="#7ee2a0" />
              <Text style={[styles.quietBtnText, { color: '#7ee2a0' }]}>Mark as seen</Text>
            </Pressable>
          )}
          <Pressable
            style={styles.quietBtn}
            accessibilityRole="button"
            accessibilityLabel="Remove"
            onPress={() => {
              deleteMovie(movie.id);
              router.back();
            }}
          >
            <Ionicons name="trash-outline" size={18} color="rgba(255,255,255,0.6)" />
            <Text style={styles.quietBtnText}>Remove</Text>
          </Pressable>
        </View>
      )}

      {editingTitle ? (
        <View style={styles.editRow}>
          <TextInput
            style={styles.titleInput}
            value={titleDraft}
            onChangeText={setTitleDraft}
            autoFocus
            placeholder="Movie title"
            placeholderTextColor="rgba(255,255,255,0.35)"
          />
          <Pressable style={styles.saveBtn} onPress={saveTitle}>
            <Text style={styles.saveBtnText}>Save</Text>
          </Pressable>
        </View>
      ) : (
        <View style={styles.titleBlock}>
          <Pressable
            onPress={() => {
              setTitleDraft(movie.title === 'Unknown title' ? '' : movie.title);
              setEditingTitle(true);
            }}
          >
            <Text style={styles.title} numberOfLines={1} ellipsizeMode="tail">
              {movie.title} <Text style={styles.editHint}>✎</Text>
            </Text>
          </Pressable>
          {(() => {
            const segments: string[] = [];
            if (movie.year > 0) segments.push(String(movie.year));
            if (movie.imdbRating > 0) segments.push(`★ ${movie.imdbRating.toFixed(1)}`);
            if ((movie.genres ?? []).length > 0) segments.push((movie.genres ?? []).join(' · '));
            return segments.length > 0 ? (
              <Text style={styles.meta}>{segments.join(' · ')}</Text>
            ) : null;
          })()}
        </View>
      )}

      {movie.needsReview && movie.status === 'watchlist' && (
        <View style={styles.reviewBox}>
          <Text style={styles.reviewText}>
            We couldn’t validate this title. Do you want to Keep It or Trash It?
          </Text>
          <View style={styles.reviewRow}>
            <Pressable
              style={styles.keepBtn}
              onPress={async () => { await revalidateTitle(movie.id); }}
            >
              <Text style={styles.keepBtnText}>Keep It</Text>
            </Pressable>
            <Pressable
              style={styles.trashBtn}
              onPress={() => {
                deleteMovie(movie.id);
                router.back();
              }}
            >
              <Text style={styles.trashBtnText}>Trash It</Text>
            </Pressable>
          </View>
        </View>
      )}

      {!!movie.overview && <Text style={styles.overview}>{movie.overview}</Text>}
      {(() => {
        const source = tmdbUrl(movie.tmdbID, movie.mediaType);
        return source ? (
          <Pressable style={styles.linkBtn} onPress={() => Linking.openURL(source)}>
            <Text style={styles.linkBtnText}>More on TMDB ↗</Text>
          </Pressable>
        ) : null;
      })()}
      {(movie.cast ?? []).length > 0 && (
        <View style={styles.castBox}>
          <Text style={styles.castLabel}>Cast</Text>
          <Text style={styles.cast}>{(movie.cast ?? []).join(', ')}</Text>
        </View>
      )}
      {!!movie.notes && (
        <Text style={styles.notes}>📌 {movie.notes}</Text>
      )}
      {!!movie.caption && (
        <View style={styles.captionBox}>
          <Text style={styles.captionLabel}>From the reel</Text>
          <Text style={styles.caption}>{movie.caption}</Text>
        </View>
      )}
      {!!movie.reelURL && (
        <Pressable style={styles.linkBtn} onPress={() => Linking.openURL(movie.reelURL)}>
          <Text style={styles.linkBtnText}>Open source reel ↗</Text>
        </Pressable>
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#000' },
  content: { padding: 20, paddingTop: 8, paddingBottom: 48 },
  center: { flex: 1, backgroundColor: '#000', alignItems: 'center', justifyContent: 'center' },
  dim: { color: 'rgba(255,255,255,0.6)' },
  poster: { width: '100%', aspectRatio: 2 / 3, borderRadius: 18, backgroundColor: '#1c1c1e' },
  posterFallback: { alignItems: 'center', justifyContent: 'center' },
  fallbackIcon: { fontSize: 72, opacity: 0.5 },
  actionRow: { flexDirection: 'row', gap: 10, marginTop: 10 },
  // Trailer: the one main button, full width, deeper cinematic red (NOT
  // YouTube brand red).
  trailerBtn: {
    flexDirection: 'row', gap: 8, marginTop: 14, minHeight: 48,
    backgroundColor: '#C1272D', borderRadius: 14,
    paddingVertical: 13, alignItems: 'center', justifyContent: 'center',
  },
  trailerBtnText: { color: '#fff', fontSize: 16, fontWeight: '700' },
  // Seen and Remove: smaller, equal, dark grey.
  quietBtn: {
    flex: 1, flexDirection: 'row', gap: 6, minHeight: 42,
    backgroundColor: '#2c2c2e', borderRadius: 12,
    paddingVertical: 10, alignItems: 'center', justifyContent: 'center',
  },
  quietBtnText: { color: 'rgba(255,255,255,0.75)', fontSize: 14, fontWeight: '600' },
  trashBtn: {
    backgroundColor: '#ff453a', borderRadius: 12,
    paddingHorizontal: 16, paddingVertical: 10, justifyContent: 'center',
  },
  trashBtnText: { color: '#fff', fontSize: 14, fontWeight: '700' },
  titleBlock: { marginTop: 20 },
  title: { color: '#fff', fontSize: 26, fontWeight: '800' },
  editHint: { fontSize: 16, color: 'rgba(255,255,255,0.4)' },
  editRow: { flexDirection: 'row', marginTop: 20, gap: 10 },
  titleInput: {
    flex: 1, backgroundColor: '#1c1c1e', color: '#fff', borderRadius: 12,
    paddingHorizontal: 14, paddingVertical: 12, fontSize: 18, fontWeight: '700',
  },
  saveBtn: { backgroundColor: '#fff', borderRadius: 12, paddingHorizontal: 18, justifyContent: 'center' },
  saveBtnText: { color: '#000', fontWeight: '700' },
  reviewBox: {
    backgroundColor: '#1c1c1e', borderRadius: 14, padding: 14, marginTop: 16,
  },
  reviewText: { color: 'rgba(255,255,255,0.85)', fontSize: 14, lineHeight: 20 },
  reviewRow: { flexDirection: 'row', gap: 10, marginTop: 12 },
  keepBtn: {
    flex: 1, backgroundColor: '#30d158', borderRadius: 12,
    paddingVertical: 10, alignItems: 'center', justifyContent: 'center',
  },
  keepBtnText: { color: '#000', fontSize: 14, fontWeight: '700' },
  meta: {
    color: 'rgba(255,255,255,0.55)', fontSize: 15, marginTop: 6,
  },
  overview: { color: 'rgba(255,255,255,0.85)', fontSize: 15, lineHeight: 23, marginTop: 14 },
  castBox: { marginTop: 16 },
  castLabel: { color: 'rgba(255,255,255,0.45)', fontSize: 12, fontWeight: '700', marginBottom: 6 },
  cast: { color: 'rgba(255,255,255,0.8)', fontSize: 14, lineHeight: 21 },
  notes: { color: 'rgba(255,255,255,0.75)', fontSize: 14, lineHeight: 21, marginTop: 12 },
  captionBox: { backgroundColor: '#1c1c1e', borderRadius: 12, padding: 14, marginTop: 16 },
  captionLabel: { color: 'rgba(255,255,255,0.45)', fontSize: 12, fontWeight: '700', marginBottom: 6 },
  caption: { color: 'rgba(255,255,255,0.8)', fontSize: 14, lineHeight: 20 },
  linkBtn: {
    backgroundColor: 'rgba(10,132,255,0.15)', borderRadius: 12,
    paddingVertical: 13, alignItems: 'center', marginTop: 16,
  },
  linkBtnText: { color: '#0a84ff', fontSize: 15, fontWeight: '700' },
});
