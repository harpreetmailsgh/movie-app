import React, { useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View, Keyboard } from 'react-native';
import { BUZZ_GENRES, BuzzGenre, addHandpicked, notifyUsers } from '../lib/buzz';

type Added = { id: string; title: string; movies: number; genre: BuzzGenre };
type NotifyState =
  | { kind: 'ask' }
  | { kind: 'sending' }
  | { kind: 'done'; text: string };

/**
 * On the Discover admin screen, for a pasted YouTube link: adds the video
 * to Handpicked (it shows for 10 days; at most 10 per genre), then asks
 * whether to notify users. The server checks the admin account again for
 * both steps.
 */
export default function BuzzAdminCard({
  url, onAdded, onClear,
}: { url: string; onAdded: () => void; onClear: () => void }) {
  const [genre, setGenre] = useState<BuzzGenre | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [added, setAdded] = useState<Added | null>(null);
  const [notify, setNotify] = useState<NotifyState>({ kind: 'ask' });

  const add = async () => {
    if (!genre || busy) return;
    // Put the keyboard away so the result and the list below are in view.
    Keyboard.dismiss();
    setBusy(true);
    setError(null);
    const r = await addHandpicked(url, genre);
    setBusy(false);
    if (r.ok) {
      setAdded({ id: r.id, title: r.title, movies: r.movies, genre });
      onAdded();
    } else setError(r.message);
  };

  const answer = async (yes: boolean) => {
    if (!added) return;
    if (!yes) {
      setNotify({ kind: 'done', text: 'No notification was sent.' });
      return;
    }
    setNotify({ kind: 'sending' });
    const r = await notifyUsers(added.id);
    if (!r.ok) setNotify({ kind: 'done', text: r.message });
    else if (r.capped) {
      setNotify({ kind: 'done', text: 'Not sent: users already got a Discover notification today, and the limit is one a day.' });
    } else {
      setNotify({ kind: 'done', text: `Notification sent to ${r.sent} ${r.sent === 1 ? 'device' : 'devices'}.` });
    }
  };

  const genreLabel = (g: BuzzGenre) => BUZZ_GENRES.find((x) => x.id === g)?.label ?? g;

  if (added) {
    return (
      <View style={styles.card} testID="buzz-admin-card">
        <Text style={styles.heading}>Added to Buzz Around</Text>
        <Text style={styles.body}>
          {added.title ? `"${added.title}" is ` : 'This video is '}in Handpicked under {genreLabel(added.genre)}
          {added.movies > 0 ? ` with ${added.movies} ${added.movies === 1 ? 'movie' : 'movies'}` : ''}. It shows for 10 days.
        </Text>
        {notify.kind === 'ask' && (
          <>
            <Text style={styles.question}>Send a notification to users?</Text>
            <View style={styles.btnRow}>
              <Pressable style={[styles.btn, styles.btnPrimary]} onPress={() => { void answer(true); }} accessibilityRole="button" accessibilityLabel="Yes, send notification">
                <Text style={styles.btnPrimaryText}>Yes</Text>
              </Pressable>
              <Pressable style={[styles.btn, styles.btnSecondary]} onPress={() => { void answer(false); }} accessibilityRole="button" accessibilityLabel="No, don't send notification">
                <Text style={styles.btnSecondaryText}>No</Text>
              </Pressable>
            </View>
          </>
        )}
        {notify.kind === 'sending' && <ActivityIndicator color="#fff" style={styles.spinner} />}
        {notify.kind === 'done' && (
          <>
            <Text style={styles.result}>{notify.text}</Text>
            <Pressable onPress={onClear} style={styles.linkBtn} accessibilityRole="button" accessibilityLabel="Add another video">
              <Text style={styles.link}>Add another video</Text>
            </Pressable>
          </>
        )}
      </View>
    );
  }

  return (
    <View style={styles.card} testID="buzz-admin-card">
      <Text style={styles.heading}>Add to Buzz Around</Text>
      <Text style={styles.body}>Pick a genre. The video goes into Handpicked for 10 days.</Text>
      <View style={styles.chips}>
        {BUZZ_GENRES.map((g) => {
          const on = g.id === genre;
          return (
            <Pressable
              key={g.id}
              onPress={() => setGenre(g.id)}
              style={[styles.chip, on && styles.chipOn]}
              accessibilityRole="button"
              accessibilityState={{ selected: on }}
              accessibilityLabel={`Genre ${g.label}`}
            >
              <Text style={[styles.chipText, on && styles.chipTextOn]}>{g.label}</Text>
            </Pressable>
          );
        })}
      </View>
      {busy ? (
        <View style={styles.busyRow}>
          <ActivityIndicator color="#fff" />
          <Text style={styles.body}>Adding and finding the movies in this video…</Text>
        </View>
      ) : (
        <Pressable
          style={[styles.btn, styles.btnPrimary, styles.full, !genre && styles.disabled]}
          disabled={!genre}
          onPress={() => { void add(); }}
          accessibilityRole="button"
          accessibilityLabel="Add to Buzz Around"
        >
          <Text style={styles.btnPrimaryText}>Add to Buzz Around</Text>
        </Pressable>
      )}
      {!!error && <Text style={styles.error}>{error}</Text>}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: 'rgba(255,255,255,0.06)', borderRadius: 14, padding: 14, marginTop: 4, marginBottom: 16,
    borderWidth: 1, borderColor: '#ff9f0a',
  },
  heading: { color: '#fff', fontSize: 19, fontWeight: '800' },
  body: { color: 'rgba(255,255,255,0.75)', fontSize: 14, lineHeight: 21, marginTop: 6 },
  question: { color: '#fff', fontSize: 16, fontWeight: '700', marginTop: 14 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 12, marginBottom: 14 },
  chip: { paddingHorizontal: 12, paddingVertical: 7, borderRadius: 16, borderWidth: 1, borderColor: 'rgba(255,255,255,0.35)' },
  chipOn: { backgroundColor: '#fff', borderColor: '#fff' },
  chipText: { color: '#fff', fontSize: 14, fontWeight: '600' },
  chipTextOn: { color: '#000' },
  btnRow: { flexDirection: 'row', gap: 10, marginTop: 10 },
  btn: { borderRadius: 12, paddingVertical: 12, paddingHorizontal: 22, alignItems: 'center' },
  full: { alignSelf: 'stretch' },
  btnPrimary: { backgroundColor: '#fff' },
  btnPrimaryText: { color: '#000', fontSize: 15, fontWeight: '700' },
  btnSecondary: { borderWidth: 1, borderColor: 'rgba(255,255,255,0.4)' },
  btnSecondaryText: { color: '#fff', fontSize: 15, fontWeight: '700' },
  disabled: { opacity: 0.35 },
  busyRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  error: { color: '#ff453a', fontSize: 14, lineHeight: 21, marginTop: 10 },
  linkBtn: { marginTop: 12, alignSelf: 'flex-start' },
  link: { color: '#64d2ff', fontSize: 14, fontWeight: '600' },
  spinner: { marginTop: 12, alignSelf: 'flex-start' },
  result: { color: '#30d158', fontSize: 14, lineHeight: 21, marginTop: 12 },
});
