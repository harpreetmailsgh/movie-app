import React, { useCallback, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator, AppState, FlatList, Image, Linking, Modal, Pressable, RefreshControl, ScrollView,
  StyleSheet, Text, useWindowDimensions, View,
} from 'react-native';
import { router, useFocusEffect } from 'expo-router';
import {
  BUZZ_FILTERS, BuzzFilter, BuzzList, BuzzVideo, PAGE_SIZE, buildSections, embedUrl,
  feedRows, fetchBuzzVideos, isBuzzAdmin, isNewVideo, loadCachedBuzz, postedAgo, recordBuzzEvent, rememberBuzzVideo, FeedRow,
} from '../lib/buzz';
import { isBuzzFixture } from '../lib/buzzFixture';
import { useAuth } from '../lib/auth';
import { useSheetBottom } from '../lib/sheetInset';
import { SlideSwitch } from './DiscoverSwitch';

const LISTS: { id: BuzzList; label: string }[] = [
  { id: 'handpicked', label: 'Handpicked' },
  { id: 'fresh', label: 'Fresh finds' },
];
/** The dark grey panel behind the videos. */
const PANEL = '#1c1c1e';
const PANEL_M = 8;

const H_PAD = 16;
const GAP = 10;
/** Height of the text under a short's picture: 1-line title, channel line, posted line, row gap. */
const SHORT_TEXT_H = 84;
/** The panel's top padding above the first row. */
const SECTION_H = 12;

/**
 * Buzz Around: top-movie videos from YouTube creators, by genre.
 * Read from Supabase on every open of the Discover tab, on return to the
 * foreground while it is showing, and on pull-to-refresh (see lib/buzz.ts).
 */
export default function BuzzAround() {
  const { width } = useWindowDimensions();
  const sheetBottom = useSheetBottom(34);
  const [videos, setVideos] = useState<BuzzVideo[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [filter, setFilter] = useState<BuzzFilter>('all');
  /** Handpicked or Fresh finds; always opens on Handpicked. */
  const [list, setList] = useState<BuzzList>('handpicked');
  /** The genre list is open. */
  const [picking, setPicking] = useState(false);
  const { session } = useAuth();
  // The admin account sees the Admin button; test builds show it to anyone so it can be tried.
  const showAdmin = isBuzzAdmin(session) || isBuzzFixture();
  const [count, setCount] = useState(PAGE_SIZE);
  /** Measured heights, so two rows of shorts fit on the first screen. */
  const [viewH, setViewH] = useState(0);
  const [headH, setHeadH] = useState(0);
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
  const total = sections[list].length;
  const rows = useMemo(() => feedRows(sections, list, count), [sections, list, count]);

  const filterLabel = filter === 'all' ? 'All genres' : BUZZ_FILTERS.find((f) => f.id === filter)?.label ?? 'All genres';

  const chooseFilter = (f: BuzzFilter) => {
    setPicking(false);
    setFilter(f);
    setCount(PAGE_SIZE);
  };

  const chooseList = (l: BuzzList) => {
    setList(l);
    setCount(PAGE_SIZE);
  };

  const play = (v: BuzzVideo) => {
    void recordBuzzEvent(v.id, 'play');
    rememberBuzzVideo(v);
    router.push({
      pathname: '/trailer',
      params: { url: embedUrl(v.youtubeId), title: 'Buzz Around', buzzId: v.id },
    });
  };

  const shortWidth = (width - H_PAD * 2 - GAP) / 2;
  const longWidth = width - H_PAD * 2;
  // Rows sit inside the panel: PANEL_M outside it, the rest of H_PAD inside.
  const inner = H_PAD - PANEL_M;
  // Shorts: two per row, and short enough that two rows (four videos) fit
  // under the heading and chips, like the Trending tiles. Never taller than
  // a 2:3 poster, never shorter than a square.
  const fitH = viewH && headH ? (viewH - headH - SECTION_H) / 2 - SHORT_TEXT_H : shortWidth * 1.3;
  const shortThumbH = Math.round(Math.min(shortWidth * 1.5, Math.max(shortWidth, fitH)));

  const header = (
    <View onLayout={(e) => setHeadH(e.nativeEvent.layout.height)}>
      <View style={styles.headRow}>
        <Text style={styles.heading}>Top picks from top YouTubers</Text>
        {showAdmin && (
          <Pressable
            onPress={() => router.push('/buzz-admin')}
            style={styles.adminBtn}
            hitSlop={6}
            accessibilityRole="button"
            accessibilityLabel="Admin"
            testID="buzz-admin-button"
          >
            <Text style={styles.adminText}>Admin</Text>
          </Pressable>
        )}
      </View>
      <View style={styles.controls}>
        <Pressable
          onPress={() => setPicking(true)}
          style={styles.genreBtn}
          accessibilityRole="button"
          accessibilityLabel={`Genre: ${filterLabel}`}
          testID="buzz-genre-button"
        >
          <Text style={styles.genreBtnText} numberOfLines={1}>{filterLabel}</Text>
          <Text style={styles.genreCaret}>▾</Text>
        </Pressable>
        <SlideSwitch options={LISTS} value={list} onChange={chooseList} small style={styles.listSwitch} />
      </View>
      <View style={styles.panelTop} />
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
            style={[styles.thumb, { width: w, height: tall ? shortThumbH : (w * 9) / 16 }]}
            resizeMode="cover"
          />
          <View style={styles.playBadge}><Text style={styles.playGlyph}>▶</Text></View>
          {isNewVideo(v) && <View style={styles.newBadge}><Text style={styles.newText}>New</Text></View>}
        </Pressable>
        <Text style={styles.title} numberOfLines={tall ? 1 : 2}>{v.title}</Text>
        <Pressable
          style={styles.channelBox}
          onPress={() => { if (v.channelUrl) void Linking.openURL(v.channelUrl); }}
          disabled={!v.channelUrl}
          hitSlop={{ top: 6, bottom: 6 }}
          accessibilityRole="link"
          accessibilityLabel={`Open ${v.channelName} on YouTube`}
        >
          <ChannelLogo name={v.channelName} uri={v.channelLogoUrl} />
          <Text style={styles.channel} numberOfLines={1}>{v.channelName}</Text>
        </Pressable>
        {!!ago && <Text style={styles.ago}>{ago}</Text>}
      </View>
    );
  };

  const renderRow = ({ item }: { item: FeedRow }) => {
    const rowStyle = [styles.row, { paddingHorizontal: inner }];
    if (item.kind === 'long') return <View style={rowStyle}>{tile(item.item, longWidth)}</View>;
    return <View style={[rowStyle, { gap: GAP }]}>{item.items.map((v) => tile(v, shortWidth))}</View>;
  };

  const emptyText = failed
    ? 'Couldn\'t load videos. Pull down to try again.'
    : list === 'handpicked' ? 'No handpicked videos yet' : 'New picks for this genre are coming soon';

  if (videos === null) {
    return (
      <View style={styles.center}>
        <ActivityIndicator size="large" color="#fff" />
      </View>
    );
  }

  const genreSheet = (
    <Modal visible={picking} transparent animationType="fade" onRequestClose={() => setPicking(false)}>
      <View style={styles.backdrop}>
        {/* A sibling, not a parent, so iOS still lists each genre row on its own. */}
        <Pressable style={StyleSheet.absoluteFill} onPress={() => setPicking(false)} accessibilityLabel="Close genres" />
        <View style={[styles.sheet, { paddingBottom: sheetBottom }]}>
          <Text style={styles.sheetTitle}>Choose a genre</Text>
          <ScrollView bounces={false}>
            {BUZZ_FILTERS.map((f) => {
              const on = f.id === filter;
              return (
                <Pressable
                  key={f.id}
                  onPress={() => chooseFilter(f.id)}
                  style={[styles.sheetRow, on && styles.sheetRowOn]}
                  accessibilityRole="button"
                  accessibilityState={{ selected: on }}
                  accessibilityLabel={`${f.label} genre`}
                >
                  <Text style={[styles.sheetText, on && styles.sheetTextOn]}>{f.id === 'all' ? 'All genres' : f.label}</Text>
                  {on && <Text style={styles.sheetCheck}>✓</Text>}
                </Pressable>
              );
            })}
          </ScrollView>
        </View>
      </View>
    </Modal>
  );

  return (
    <>
    {genreSheet}
    <FlatList
      data={rows}
      keyExtractor={(r) => r.key}
      renderItem={renderRow}
      ListHeaderComponent={header}
      ListEmptyComponent={<View style={styles.emptyBox}><Text style={styles.empty}>{emptyText}</Text></View>}
      ListFooterComponent={<View style={styles.panelBottom} />}
      onEndReached={() => { if (count < total) setCount((c) => c + PAGE_SIZE); }}
      onEndReachedThreshold={0.6}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { void load(true); }} tintColor="#fff" />}
      contentContainerStyle={styles.list}
      onLayout={(e) => setViewH(e.nativeEvent.layout.height)}
      testID="buzz-feed"
    />
    </>
  );
}

const styles = StyleSheet.create({
  list: { paddingBottom: 40 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  headRow: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: H_PAD, marginTop: 14, gap: 10 },
  heading: { color: '#fff', fontSize: 20, fontWeight: '800', flex: 1 },
  adminBtn: {
    paddingHorizontal: 12, paddingVertical: 5, borderRadius: 14,
    borderWidth: 1, borderColor: '#ff9f0a',
  },
  adminText: { color: '#ff9f0a', fontSize: 13, fontWeight: '700' },
  panelTop: {
    height: SECTION_H, marginHorizontal: PANEL_M, backgroundColor: PANEL,
    borderTopLeftRadius: 16, borderTopRightRadius: 16,
  },
  panelBottom: {
    height: 4, marginHorizontal: PANEL_M, backgroundColor: PANEL,
    borderBottomLeftRadius: 16, borderBottomRightRadius: 16,
  },
  emptyBox: { marginHorizontal: PANEL_M, backgroundColor: PANEL, paddingBottom: 40 },
  controls: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: H_PAD, paddingTop: 12, paddingBottom: 12 },
  genreBtn: {
    flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 6,
    paddingHorizontal: 14, paddingVertical: 11, borderRadius: 22,
    backgroundColor: '#2c2c2e', borderWidth: 1, borderColor: 'rgba(255,255,255,0.18)',
  },
  genreBtnText: { color: '#fff', fontSize: 14, fontWeight: '700', flexShrink: 1 },
  genreCaret: { color: '#ff453a', fontSize: 14, fontWeight: '800' },
  listSwitch: { flex: 1.4, marginHorizontal: 0, marginBottom: 0 },
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.6)', justifyContent: 'flex-end' },
  sheet: {
    backgroundColor: '#1c1c1e', borderTopLeftRadius: 20, borderTopRightRadius: 20,
    paddingTop: 16, paddingBottom: 34, paddingHorizontal: 12, maxHeight: '85%',
  },
  sheetTitle: { color: 'rgba(255,255,255,0.6)', fontSize: 13, fontWeight: '700', marginBottom: 6, paddingHorizontal: 12 },
  sheetRow: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    paddingVertical: 11, paddingHorizontal: 12, borderRadius: 12,
  },
  sheetRowOn: { backgroundColor: 'rgba(255,69,58,0.16)' },
  sheetText: { color: '#fff', fontSize: 16, fontWeight: '600' },
  sheetTextOn: { color: '#ff453a', fontWeight: '800' },
  sheetCheck: { color: '#ff453a', fontSize: 16, fontWeight: '800' },
  row: {
    flexDirection: 'row', marginHorizontal: PANEL_M, paddingBottom: 14,
    alignItems: 'flex-start', backgroundColor: PANEL,
  },
  tile: {},
  thumb: { borderRadius: 12, backgroundColor: '#2c2c2e' },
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
  channelBox: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 3, alignSelf: 'flex-start', maxWidth: '100%' },
  logo: { width: 18, height: 18, borderRadius: 9, backgroundColor: '#48484a' },
  logoLetter: { alignItems: 'center', justifyContent: 'center' },
  logoLetterText: { color: '#fff', fontSize: 10, fontWeight: '800' },
  channel: { color: 'rgba(255,255,255,0.8)', fontSize: 12, fontWeight: '600', flexShrink: 1 },
  ago: { color: 'rgba(255,255,255,0.5)', fontSize: 12, marginTop: 2 },
  empty: { color: 'rgba(255,255,255,0.6)', fontSize: 15, textAlign: 'center', marginTop: 28, paddingHorizontal: 24 },
});

/** The channel's round logo; the channel's first letter when there is no logo or it fails to load. */
function ChannelLogo({ name, uri }: { name: string; uri: string }) {
  const [failed, setFailed] = React.useState(false);
  if (uri && !failed) {
    return (
      <Image
        source={{ uri }}
        style={styles.logo}
        onError={() => setFailed(true)}
        accessibilityIgnoresInvertColors
        accessible={false}
      />
    );
  }
  const letter = (name.trim()[0] ?? '?').toUpperCase();
  return (
    <View style={[styles.logo, styles.logoLetter]} accessible={false}>
      <Text style={styles.logoLetterText}>{letter}</Text>
    </View>
  );
}
