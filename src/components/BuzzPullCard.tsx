import React, { useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { BUZZ_GENRES, BuzzGenre, pullFreshFinds } from '../lib/buzz';

type Pick = BuzzGenre | 'all';

/**
 * Discover admin: pull Fresh finds now instead of waiting for the Thursday
 * night refresh (Harpreet, Dec 18: "Picked genre but also keep an option of
 * all"). Same search and title rule as the weekly refresh; each genre is
 * filled up to 20. "All genres" pulls one genre at a time.
 */
export default function BuzzPullCard({ onPulled }: { onPulled: () => void }) {
  const [pick, setPick] = useState<Pick | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [result, setResult] = useState<{ text: string; ok: boolean } | null>(null);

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

  const chip = (id: Pick, text: string) => {
    const on = pick === id;
    return (
      <Pressable
        key={id}
        onPress={() => { setPick(id); setResult(null); }}
        disabled={!!busy}
        style={[styles.chip, on && styles.chipOn]}
        accessibilityRole="button"
        accessibilityState={{ selected: on }}
        accessibilityLabel={`Pull genre ${text}`}
      >
        <Text style={[styles.chipText, on && styles.chipTextOn]}>{text}</Text>
      </Pressable>
    );
  };

  return (
    <View style={styles.card} testID="buzz-pull-card">
      <Text style={styles.heading}>Pull Fresh finds</Text>
      <Text style={styles.body}>
        Runs the Thursday night search now and fills the genre up to 20 videos.
      </Text>
      <View style={styles.chips}>
        {chip('all', 'All genres')}
        {BUZZ_GENRES.map((g) => chip(g.id, g.label))}
      </View>
      {busy ? (
        <View style={styles.busyRow}>
          <ActivityIndicator color="#fff" />
          <Text style={styles.body}>{busy}</Text>
        </View>
      ) : (
        <Pressable
          style={[styles.btn, !pick && styles.disabled]}
          disabled={!pick}
          onPress={() => { void pull(); }}
          accessibilityRole="button"
          accessibilityLabel="Pull Fresh finds now"
        >
          <Text style={styles.btnText}>Pull Fresh finds</Text>
        </Pressable>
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
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 12, marginBottom: 14 },
  chip: { paddingHorizontal: 12, paddingVertical: 7, borderRadius: 16, borderWidth: 1, borderColor: 'rgba(255,255,255,0.35)' },
  chipOn: { backgroundColor: '#e50914', borderColor: '#e50914' },
  chipText: { color: '#fff', fontSize: 14, fontWeight: '600' },
  chipTextOn: { color: '#fff' },
  btn: { backgroundColor: '#fff', borderRadius: 12, paddingVertical: 12, alignItems: 'center', alignSelf: 'stretch' },
  btnText: { color: '#000', fontSize: 15, fontWeight: '700' },
  disabled: { opacity: 0.35 },
  busyRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  ok: { color: '#30d158', fontSize: 14, lineHeight: 21, marginTop: 12 },
  error: { color: '#ff453a', fontSize: 14, lineHeight: 21, marginTop: 12 },
});
