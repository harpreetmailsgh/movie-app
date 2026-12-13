import React, { useCallback, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator, AppState, FlatList, Image, Linking, Pressable, RefreshControl, ScrollView,
  StyleSheet, Text, useWindowDimensions, View,
} from 'react-native';
import { router, useFocusEffect } from 'expo-router';
import { useStore } from '../lib/store';
import {
  BUZZ_FILTERS, BuzzFilter, BuzzVideo, PAGE_SIZE, buildSections, buzzMovieToInput, embedUrl,
  feedRows, fetchBuzzVideos, isNewVideo, loadCachedBuzz, postedAgo, recordBuzzEvent, FeedRow,
} from '../lib/buzz';

const H_PAD = 16;
const GAP = 10;

/**
 * Buzz Around: top-movie videos from YouTube creators, by genre.
 * Read from Supabase on every open of the Discover tab, on return to the
 * foreground while it is showing, and on pull-to-refresh (see lib/buzz.ts).
 */
export default function BuzzAround() {
  const { addMovie, hasMovie } = useStore();
  const { width } = useWindowDimensions();
  const [videos, setVideos] = useState<BuzzVideo[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [filter, setFilter] = useState<BuzzFilter>('all');
  const [count, setCount] = useState(PAGE_SIZE);
  /** Per-video line under its button after a save tap. */
  const [saved, setSaved] = useState<Record<string, string>>({});
  const focused = useRef(false);
  const loading = useRef(false);

  const load = useCallback(async (pull = false) => {
    if (loading.current) return;
    loading.current = true;
    if (pull) setRefreshing(true);
    try {
      const list = await fetchBuzzVideos();
      setVideos(list);
      setFailed(false);
    } catch {
      setFailed(true);
      setVideos((v) => v ?? []);
    } finally {
      loading.current = false;
      if (pull) setRefreshing(false);
    }
  }, []);

  // Every time the tab is opened: show the last list at once, then read the live one.
  useFocusEffect(
    useCallback(() => {
      focused.current = true;
      let live = true;
      loadCachedBuzz().then((c) => {
        if (live && c) setVideos((v) => v ?? c);
      });
      void load();
      const sub = AppState.addEventListener('change', (s) => {
        if (s === 'active' && focused.current) void load();
      });
      return () => {
        live = false;
        focused.current = false;
        sub.remove();
      };
    }, [load]),
  );

  const sections = useMemo(() => buildSections(videos ?? [], filter), [videos, filter]);
  const total = sections.handpicked.length + sections.fresh.length;
  const rows = useMemo(() => feedRows(sections, count), [sections, count]);

  const chooseFilter = (f: BuzzFilter) => {
    setFilter(f);
    setCount(PAGE_SIZE);
  };

  const play = (v: BuzzVideo) => {
    void recordBuzzEvent(v.id, 'play');
    router.push({ pathname: '/trailer', params: { url: embedUrl(v.youtubeId), title: 'Buzz Around' } });
  };

  const saveAll = (v: BuzzVideo) => {
    if (v.movies.length === 0) {
      // No stored list: fall back to the app's usual YouTube import.
      router.push({ pathname: '/import', params: { sharedUrl: v.youtubeUrl, fromBuzz: '1' } });
      return;
    }
    let added = 0;
    for (const m of v.movies) {
      if (hasMovie({ title: m.title, year: m.year, mediaType: m.mediaType, tmdbID: m.tmdbID })) continue;
      addMovie(buzzMovieToInput(m, v));
      added++;
    }
    if (added > 0) void recordBuzzEvent(v.id, 'save');
    setSaved((s) => ({
      ...s,
      [v.id]: added === 0
        ? 'These movies are already in your watchlist.'
        : `Saved ${added} ${added === 1 ? 'movie' : 'movies'} to your watchlist.`,
    }));
  };

  const shortWidth = (width - H_PAD * 2 - GAP) / 2;
  const longWidth = width - H_PAD * 2;

  const header = (
    <View>
      <Text style={styles.heading}>Top movie picks from top creators</Text>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chips}>
        {BUZZ_FILTERS.map((f) => {
          const on = f.id === filter;
          return (
            <Pressable
              key={f.id}
              onPress={() => chooseFilter(f.id)}
              style={[styles.chip, on && styles.chipOn]}
              accessibilityRole="button"
              accessibilityState={{ selected: on }}
              accessibilityLabel={`${f.label} genre`}
            >
              <Text style={[styles.chipText, on && styles.chipTextOn]}>{f.label}</Text>
            </Pressable>
          );
        })}
      </ScrollView>
    </View>
  );

  const tile = (v: BuzzVideo, w: number) => {
    const tall = v.format === 'short';
    const ago = postedAgo(v.postedAt);
    return (
      <View key={v.id + v.genre} style={[styles.tile, { width: w }]}>
        <Pressable onPress={() => play(v)} accessibilityRole="button" accessibilityLabel={`Play ${v.title}`}>
          <Image
            source={{ uri: v.thumbnailUrl || `https://i.ytimg.com/vi/${v.youtubeId}/hqdefault.jpg` }}
            style={[styles.thumb, { width: w, height: tall ? (w * 16) / 9 : (w * 9) / 16 }]}
            resizeMode="cover"
          />
          <View style={styles.playBadge}><Text style={styles.playGlyph}>▶</Text></View>
          {isNewVideo(v) && <View style={styles.newBadge}><Text style={styles.newText}>New</Text></View>}
        </Pressable>
        <Text style={styles.title} numberOfLines={2}>{v.title}</Text>
        <View style={styles.metaRow}>
          <Text style={styles.channel} numberOfLines={1}>{v.channelName}</Text>
          {!!v.channelUrl && (
            <Pressable
              onPress={() => { void Linking.openURL(v.channelUrl); }}
              hitSlop={6}
              accessibilityRole="link"
              accessibilityLabel={`Visit channel ${v.channelName}`}
            >
              <Text style={styles.visit}>Visit channel</Text>
            </Pressable>
          )}
        </View>
        {!!ago && <Text style={styles.ago}>{ago}</Text>}
        <Pressable
          style={styles.saveBtn}
          onPress={() => saveAll(v)}
          accessibilityRole="button"
          accessibilityLabel="Save all movies to my watchlist"
        >
          <Text style={styles.saveText}>Save all movies to my watchlist</Text>
        </Pressable>
        {!!saved[v.id] && <Text style={styles.savedLine}>{saved[v.id]}</Text>}
      </View>
    );
  };

  const renderRow = ({ item }: { item: FeedRow }) => {
    if (item.kind === 'heading') return <Text style={styles.section}>{item.text}</Text>;
    if (item.kind === 'long') return <View style={styles.row}>{tile(item.item, longWidth)}</View>;
    return <View style={[styles.row, { gap: GAP }]}>{item.items.map((v) => tile(v, shortWidth))}</View>;
  };

  if (videos === null) {
    return (
      <View style={styles.center}>
        <ActivityIndicator size="large" color="#fff" />
      </View>
    );
  }

  return (
    <FlatList
      data={rows}
      keyExtractor={(r) => r.key}
      renderItem={renderRow}
      ListHeaderComponent={header}
      ListEmptyComponent={
        <Text style={styles.empty}>
          {failed ? 'Couldn\'t load videos. Pull down to try again.' : 'New picks for this genre are coming soon'}
        </Text>
      }
      onEndReached={() => { if (count < total) setCount((c) => c + PAGE_SIZE); }}
      onEndReachedThreshold={0.6}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { void load(true); }} tintColor="#fff" />}
      contentContainerStyle={styles.list}
      testID="buzz-feed"
    />
  );
}

const styles = StyleSheet.create({
  list: { paddingBottom: 40 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  heading: { color: '#fff', fontSize: 20, fontWeight: '800', paddingHorizontal: H_PAD, marginTop: 14 },
  chips: { paddingHorizontal: H_PAD, gap: 8, paddingVertical: 12 },
  chip: {
    paddingHorizontal: 14, paddingVertical: 7, borderRadius: 16,
    borderWidth: 1, borderColor: 'rgba(255,255,255,0.3)',
  },
  chipOn: { backgroundColor: '#fff', borderColor: '#fff' },
  chipText: { color: '#fff', fontSize: 14, fontWeight: '600' },
  chipTextOn: { color: '#000' },
  section: {
    color: 'rgba(255,255,255,0.6)', fontSize: 13, fontWeight: '700', textTransform: 'uppercase',
    letterSpacing: 0.6, paddingHorizontal: H_PAD, marginTop: 8, marginBottom: 8,
  },
  row: { flexDirection: 'row', paddingHorizontal: H_PAD, marginBottom: 18, alignItems: 'flex-start' },
  tile: {},
  thumb: { borderRadius: 12, backgroundColor: '#1c1c1e' },
  playBadge: {
    position: 'absolute', top: '50%', left: '50%', width: 44, height: 44, marginLeft: -22, marginTop: -22,
    borderRadius: 22, backgroundColor: 'rgba(0,0,0,0.55)', alignItems: 'center', justifyContent: 'center',
  },
  playGlyph: { color: '#fff', fontSize: 18, marginLeft: 3 },
  newBadge: {
    position: 'absolute', top: 8, left: 8, backgroundColor: '#ff9f0a', borderRadius: 6,
    paddingHorizontal: 7, paddingVertical: 2,
  },
  newText: { color: '#000', fontSize: 12, fontWeight: '800' },
  title: { color: '#fff', fontSize: 14, fontWeight: '700', marginTop: 8, lineHeight: 19 },
  metaRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 3, flexWrap: 'wrap' },
  channel: { color: 'rgba(255,255,255,0.7)', fontSize: 12, flexShrink: 1 },
  visit: { color: '#64d2ff', fontSize: 12, fontWeight: '600' },
  ago: { color: 'rgba(255,255,255,0.5)', fontSize: 12, marginTop: 2 },
  saveBtn: {
    marginTop: 8, backgroundColor: '#30d158', borderRadius: 10, paddingVertical: 8, paddingHorizontal: 10,
    alignItems: 'center',
  },
  saveText: { color: '#000', fontSize: 13, fontWeight: '700', textAlign: 'center' },
  savedLine: { color: '#30d158', fontSize: 12, marginTop: 6 },
  empty: { color: 'rgba(255,255,255,0.6)', fontSize: 15, textAlign: 'center', marginTop: 40, paddingHorizontal: 24 },
});
