import React, { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Image, Linking, Modal, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { router } from 'expo-router';
import { useStore } from '../lib/store';
import { BuzzMovie, BuzzVideo, buzzMovieToInput, findMovies, recordBuzzEvent } from '../lib/buzz';
import { PaywallRequest, usePro } from '../lib/pro';
import { holdReviewPrompt } from '../lib/reviewPrompt';

/**
 * Shown under the player when a Buzz Around video is open: the title, the
 * creator's channel and the button that saves the video's movies to the
 * watchlist. The first tap on a video asks the server to find its movies
 * ("Finding movies…"); the list is then kept, so later taps are instant.
 *
 * Save My Movie Pro: each video's Save all uses one AI scan (checked
 * before it runs, counted only when movies were added), and a free
 * watchlist takes movies until it holds 25; the paywall says how many
 * weren't added.
 *
 * The result shows in a dialog with an OK button (Harpreet, Dec 29: the
 * small line under the button was easy to miss): how many movies were
 * saved, all already in the watchlist, or none found. When some movies
 * didn't fit, the paywall opens after OK, never on top of the dialog. A
 * full watchlist or the scan limit goes straight to the paywall, which
 * says why; a video the server can't read goes to the Add screen.
 * The store's rating request (src/lib/reviewPrompt.ts) waits while the
 * dialog is up: these saves still count, and a due ask comes after OK,
 * or at a later save when the paywall opens next.
 */
type Result = { title: string; text: string; after?: PaywallRequest };
export default function BuzzSaveBar({ video, bottomInset }: { video: BuzzVideo; bottomInset: number }) {
  const { addMovie, hasMovie } = useStore();
  const pro = usePro();
  const [result, setResult] = useState<Result | null>(null);
  // Paywall to open once the dialog has gone (two modals at once can fail on iPhone).
  const pendingPaywall = useRef<PaywallRequest | null>(null);
  // Releases the rating-request hold taken for this result (see saveList).
  const releaseReview = useRef<((askNow: boolean) => void) | null>(null);
  const release = (askNow: boolean) => {
    const r = releaseReview.current;
    releaseReview.current = null;
    r?.(askNow);
  };
  useEffect(() => () => release(false), []);
  // After the dialog has closed: the paywall if some movies didn't fit
  // (no rating request then), otherwise a rating request if one is due.
  const afterClose = () => {
    const next = pendingPaywall.current;
    pendingPaywall.current = null;
    if (next) { release(false); pro.openPaywall(next); } else release(true);
  };
  const [finding, setFinding] = useState(false);
  // Movies the server found on this screen's first tap (the feed's copy is older).
  const [found, setFound] = useState<BuzzMovie[] | null>(null);

  const saveList = (movies: BuzzMovie[]) => {
    release(false);
    releaseReview.current = holdReviewPrompt();
    let added = 0;
    let notAdded = 0;
    let room = pro.watchlistRoom();
    for (const m of movies) {
      if (hasMovie({ title: m.title, year: m.year, mediaType: m.mediaType, tmdbID: m.tmdbID })) continue;
      if (room <= 0) { notAdded++; continue; }
      addMovie(buzzMovieToInput(m, video));
      room--;
      added++;
    }
    if (added > 0) {
      void recordBuzzEvent(video.id, 'save');
      void pro.recordScan(video.youtubeId, 'save_all');
      pro.logEvent('scan_done', 'save_all');
    }
    const after: PaywallRequest | undefined = notAdded > 0 ? { reason: 'watchlist_partial', notAdded } : undefined;
    // Nothing added and some didn't fit: the paywall says it all.
    if (added === 0 && after) { release(false); pro.openPaywall(after); return; }
    setResult(added > 0
      ? { title: 'Scan complete', text: `Saved ${added} ${added === 1 ? 'movie' : 'movies'} to your watchlist.`, after }
      : { title: 'Scan complete', text: 'These movies are already in your watchlist.' });
  };

  const closeResult = () => {
    pendingPaywall.current = result?.after ?? null;
    setResult(null);
    // iOS: act when the dialog has finished closing (onDismiss), with a
    // timer as a backstop in case onDismiss doesn't fire. Each runs once.
    if (Platform.OS === 'ios') setTimeout(afterClose, 700);
    else afterClose();
  };

  const saveAll = async () => {
    if (finding) return;
    // Nothing fits: the paywall, before an AI scan is used.
    if (pro.watchlistRoom() <= 0) { pro.openPaywall({ reason: 'watchlist_full' }); return; }
    setFinding(true);
    const allowed = await pro.checkScan(video.youtubeId);
    setFinding(false);
    if (!allowed) return;
    pro.logEvent('video_added', 'save_all');
    const known = found ?? video.movies;
    if (known.length > 0) { saveList(known); return; }
    setResult(null);
    setFinding(true);
    const r = await findMovies(video);
    setFinding(false);
    if (r.ok) { setFound(r.movies); saveList(r.movies); return; }
    if (r.reason === 'no_movies') {
      pro.logEvent('scan_failed', 'no_movies');
      setResult({ title: 'No movies found', text: 'No movies were found in this video.' });
      return;
    }
    pro.logEvent('scan_failed', 'failed');
    // The server couldn't read it: fall back to the app's usual YouTube import.
    router.push({ pathname: '/import', params: { sharedUrl: video.youtubeUrl, fromBuzz: '1' } });
  };

  return (
    <View style={[styles.bar, { paddingBottom: Math.max(bottomInset, 12) }]}>
      <Text style={styles.title} numberOfLines={2}>{video.title}</Text>
      {!!video.channelName && (
        <Pressable
          style={({ pressed }) => [styles.channelRow, pressed && styles.channelRowPressed]}
          onPress={() => { if (video.channelUrl) void Linking.openURL(video.channelUrl); }}
          disabled={!video.channelUrl}
          accessibilityRole="link"
          accessibilityLabel={`Visit ${video.channelName}'s channel on YouTube`}
        >
          <RowLogo name={video.channelName} uri={video.channelLogoUrl} />
          <View style={styles.channelText}>
            <Text style={styles.channelName} numberOfLines={1}>{video.channelName}</Text>
            <Text style={styles.channelSub}>Visit creator&apos;s channel</Text>
          </View>
          {!!video.channelUrl && (
            <View style={styles.ytPill}>
              <Text style={styles.ytText}>▶ YouTube</Text>
            </View>
          )}
        </Pressable>
      )}
      <Pressable
        style={[styles.saveBtn, finding && styles.saveBtnBusy]}
        onPress={() => void saveAll()}
        disabled={finding}
        accessibilityRole="button"
        accessibilityLabel={finding ? 'Finding movies…' : 'Save all movies with AI, uses 1 AI scan'}
        accessibilityState={{ busy: finding, disabled: finding }}
      >
        {finding ? (
          <View style={styles.busyRow}>
            <ActivityIndicator color="#000" size="small" />
            <Text style={styles.saveText}>Finding movies…</Text>
          </View>
        ) : (
          <Text style={styles.saveText}>✨ Save all movies with AI (uses 1 AI scan)</Text>
        )}
      </Pressable>
      {finding && <Text style={styles.findingLine}>This can take up to a minute the first time.</Text>}
      <Modal
        visible={!!result}
        transparent
        animationType="fade"
        onRequestClose={closeResult}
        onDismiss={afterClose}
      >
        <View style={styles.backdrop}>
          <View style={styles.dialog} testID="buzz-save-result" accessibilityViewIsModal>
            <Text style={styles.dialogTitle}>{result?.title}</Text>
            <Text style={styles.dialogText}>{result?.text}</Text>
            <Pressable style={styles.okBtn} onPress={closeResult} accessibilityRole="button" testID="buzz-save-ok">
              <Text style={styles.okText}>OK</Text>
            </Pressable>
          </View>
        </View>
      </Modal>
    </View>
  );
}

/** The channel's round logo; its first letter when there is no logo or it fails to load. */
function RowLogo({ name, uri }: { name: string; uri: string }) {
  const [failed, setFailed] = useState(false);
  if (uri && !failed) {
    return <Image source={{ uri }} style={styles.logo} onError={() => setFailed(true)} accessible={false} />;
  }
  return (
    <View style={[styles.logo, styles.logoLetter]} accessible={false}>
      <Text style={styles.logoLetterText}>{(name.trim()[0] ?? '?').toUpperCase()}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  // Full-width row that opens the creator's YouTube channel (above the save button).
  channelRow: {
    marginTop: 10, flexDirection: 'row', alignItems: 'center', gap: 12,
    backgroundColor: '#2c2c2e', borderRadius: 12, paddingVertical: 10, paddingHorizontal: 12,
  },
  channelRowPressed: { opacity: 0.7 },
  logo: { width: 36, height: 36, borderRadius: 18 },
  logoLetter: { backgroundColor: '#5a5a5e', alignItems: 'center', justifyContent: 'center' },
  logoLetterText: { color: '#fff', fontSize: 16, fontWeight: '700' },
  channelText: { flex: 1 },
  channelName: { color: '#fff', fontSize: 15, fontWeight: '700' },
  channelSub: { color: 'rgba(255,255,255,0.7)', fontSize: 12.5, marginTop: 2 },
  ytPill: { backgroundColor: '#ff0000', borderRadius: 15, paddingHorizontal: 12, paddingVertical: 6 },
  ytText: { color: '#fff', fontSize: 13, fontWeight: '700' },
  bar: { paddingHorizontal: 16, paddingTop: 12, backgroundColor: '#000' },
  title: { color: '#fff', fontSize: 15, fontWeight: '700', lineHeight: 20 },
  saveBtn: {
    marginTop: 10, backgroundColor: '#30d158', borderRadius: 12, paddingVertical: 12, alignItems: 'center',
  },
  saveBtnBusy: { opacity: 0.75 },
  busyRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  saveText: { color: '#000', fontSize: 15, fontWeight: '700' },
  findingLine: { color: 'rgba(255,255,255,0.7)', fontSize: 13, marginTop: 8, textAlign: 'center' },
  // Result dialog: big, centred, one OK button.
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.6)', alignItems: 'center', justifyContent: 'center', padding: 28 },
  dialog: { width: '100%', maxWidth: 360, backgroundColor: '#1c1c1e', borderRadius: 18, paddingHorizontal: 22, paddingTop: 24, paddingBottom: 18 },
  dialogTitle: { color: '#fff', fontSize: 22, fontWeight: '800', textAlign: 'center' },
  dialogText: { color: 'rgba(255,255,255,0.85)', fontSize: 17, lineHeight: 23, textAlign: 'center', marginTop: 10 },
  okBtn: { marginTop: 22, backgroundColor: '#30d158', borderRadius: 12, paddingVertical: 14, alignItems: 'center' },
  okText: { color: '#000', fontSize: 17, fontWeight: '800' },
});
