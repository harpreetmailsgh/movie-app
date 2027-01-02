import React, { useState } from 'react';
import { ActivityIndicator, Modal, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { BUZZ_GENRES, BuzzGenre, pullFreshFinds } from '../lib/buzz';
import { useSheetBottom } from '../lib/sheetInset';

type Pick = BuzzGenre | 'all';

/**
 * Discover admin: pull Fresh finds now instead of waiting for the Thursday
 * night refresh (Harpreet, Dec 18: "Picked genre but also keep an option of
 * all"). Same search and title rule as the weekly refresh; each genre is
 * filled up to 20. "All genres" pulls one genre at a time.
 * Genre is a dropdown in the same row as the button (Harpreet, Dec 20: "Put
 * all the genres and the fresh finds button in same row", "I meant dropdown
 * menu for genres"). The list opens as the same bottom sheet as Discover's
 * own genre picker.
 */
export default function BuzzPullCard({ onPulled }: { onPulled: () => void }) {
  const [pick, setPick] = useState<Pick | null>(null);
  const sheetBottom = useSheetBottom(34);
  const [busy, setBusy] = useState<string | null>(null);
  const [result, setResult] = useState<{ text: string; ok: boolean } | null>(null);
  const [picking, setPicking] = useState(false);

  const label = (g: BuzzGenre) => BUZZ_GENRES.find((x) => x.id === g)?.label ?? g;

  const pull = async () => {
    if (!pick || busy) return;
    setResult(null);
    const genres: BuzzGenre[] = pick === 'all' ? BUZZ_GENRES.map((g) => g.id) : [pick];
    let added = 0;
    let failed = 0;
    let lastError = '';
    for (let i = 0; i < genres.length; i++) {
      setBusy(genres.length > 1
        ? `Pulling ${label(genres[i])} (${i + 1} of ${genres.length})…`
        : `Pulling ${label(genres[i])}…`);
      const r = await pullFreshFinds(genres[i]);
      if (r.ok) added += r.added;
      else { failed += 1; lastError = r.message; }
    }
    setBusy(null);
    onPulled();
    const where = pick === 'all' ? 'across all genres' : `to ${label(pick)}`;
    if (failed === genres.length) setResult({ text: lastError, ok: false });
    else if (failed > 0) setResult({ text: `Added ${added} ${added === 1 ? 'video' : 'videos'} ${where}. ${failed} ${failed === 1 ? 'genre' : 'genres'} didn't finish.`, ok: false });
    else if (added === 0) setResult({ text: 'No new videos passed the rules this time.', ok: true });
    else setResult({ text: `Added ${added} ${added === 1 ? 'video' : 'videos'} ${where}.`, ok: true });
  };

  const options: { id: Pick; text: string }[] = [
    { id: 'all', text: 'All genres' },
    ...BUZZ_GENRES.map((g) => ({ id: g.id as Pick, text: g.label })),
  ];
  const pickText = options.find((o) => o.id === pick)?.text ?? 'Choose genre';

  const choose = (id: Pick) => {
    setPick(id);
    setResult(null);
    setPicking(false);
  };

  const genreSheet = (
    <Modal visible={picking} transparent animationType="fade" onRequestClose={() => setPicking(false)}>
      <View style={styles.backdrop}>
        {/* A sibling, not a parent, so iOS still lists each genre row on its own. */}
        <Pressable style={StyleSheet.absoluteFill} onPress={() => setPicking(false)} accessibilityLabel="Close genres" />
        <View style={[styles.sheet, { paddingBottom: sheetBottom }]}>
          <Text style={styles.sheetTitle}>Pull which genre?</Text>
          <ScrollView bounces={false}>
            {options.map((o) => {
              const on = o.id === pick;
              return (
                <Pressable
                  key={o.id}
                  onPress={() => choose(o.id)}
                  style={[styles.sheetRow, on && styles.sheetRowOn]}
                  accessibilityRole="button"
                  accessibilityState={{ selected: on }}
                  accessibilityLabel={`Pull genre ${o.text}`}
                >
                  <Text style={[styles.sheetText, on && styles.sheetTextOn]}>{o.text}</Text>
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
    <View style={styles.card} testID="buzz-pull-card">
      {genreSheet}
      <Text style={styles.heading}>Pull Fresh finds</Text>
      <Text style={styles.body}>
        Runs the Thursday night search now and fills the genre up to 20 videos.
      </Text>
      {busy ? (
        <View style={styles.busyRow}>
          <ActivityIndicator color="#fff" />
          <Text style={styles.body}>{busy}</Text>
        </View>
      ) : (
        <View style={styles.row}>
          <Pressable
            onPress={() => setPicking(true)}
            style={styles.genreBtn}
            accessibilityRole="button"
            accessibilityLabel={pick ? `Genre: ${pickText}` : 'Choose genre'}
            testID="buzz-pull-genre"
          >
            <Text style={[styles.genreBtnText, !pick && styles.placeholder]} numberOfLines={1}>{pickText}</Text>
            <Text style={styles.genreCaret}>▾</Text>
          </Pressable>
          <Pressable
            style={[styles.btn, !pick && styles.disabled]}
            disabled={!pick}
            onPress={() => { void pull(); }}
            accessibilityRole="button"
            accessibilityLabel="Pull Fresh finds now"
          >
            <Text style={styles.btnText} numberOfLines={1}>Pull Fresh finds</Text>
          </Pressable>
        </View>
      )}
      {!!result && <Text style={result.ok ? styles.ok : styles.error}>{result.text}</Text>}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: 'rgba(255,255,255,0.06)', borderRadius: 14, padding: 14, marginTop: 4, marginBottom: 16,
    borderWidth: 1, borderColor: 'rgba(255,255,255,0.28)',
  },
  heading: { color: '#fff', fontSize: 19, fontWeight: '800' },
  body: { color: 'rgba(255,255,255,0.75)', fontSize: 14, lineHeight: 21, marginTop: 6 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 12 },
  genreBtn: {
    flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 6,
    paddingHorizontal: 14, paddingVertical: 11, borderRadius: 22,
    backgroundColor: '#2c2c2e', borderWidth: 1, borderColor: 'rgba(255,255,255,0.18)',
  },
  genreBtnText: { color: '#fff', fontSize: 14, fontWeight: '700', flexShrink: 1 },
  placeholder: { color: 'rgba(255,255,255,0.55)', fontWeight: '600' },
  genreCaret: { color: '#ff453a', fontSize: 14, fontWeight: '800' },
  btn: { backgroundColor: '#fff', borderRadius: 22, paddingVertical: 12, paddingHorizontal: 16, alignItems: 'center' },
  btnText: { color: '#000', fontSize: 15, fontWeight: '700' },
  disabled: { opacity: 0.35 },
  busyRow: { flexDirection: 'row', alignItems: 'center', gap: 10, marginTop: 12 },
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
  ok: { color: '#30d158', fontSize: 14, lineHeight: 21, marginTop: 12 },
  error: { color: '#ff453a', fontSize: 14, lineHeight: 21, marginTop: 12 },
});
