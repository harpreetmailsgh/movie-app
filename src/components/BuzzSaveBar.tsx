import React, { useState } from 'react';
import { Image, Linking, Pressable, StyleSheet, Text, View } from 'react-native';
import { router } from 'expo-router';
import { useStore } from '../lib/store';
import { BuzzVideo, buzzMovieToInput, recordBuzzEvent } from '../lib/buzz';

/**
 * Shown under the player when a Buzz Around video is open: which movies the
 * video is about, and the button that saves them all to the watchlist.
 */
export default function BuzzSaveBar({ video, bottomInset }: { video: BuzzVideo; bottomInset: number }) {
  const { addMovie, hasMovie } = useStore();
  const [line, setLine] = useState<string | null>(null);
  const n = video.movies.length;

  const saveAll = () => {
    if (n === 0) {
      // No stored list: fall back to the app's usual YouTube import.
      router.push({ pathname: '/import', params: { sharedUrl: video.youtubeUrl, fromBuzz: '1' } });
      return;
    }
    let added = 0;
    for (const m of video.movies) {
      if (hasMovie({ title: m.title, year: m.year, mediaType: m.mediaType, tmdbID: m.tmdbID })) continue;
      addMovie(buzzMovieToInput(m, video));
      added++;
    }
    if (added > 0) void recordBuzzEvent(video.id, 'save');
    setLine(
      added === 0
        ? 'These movies are already in your watchlist.'
        : `Saved ${added} ${added === 1 ? 'movie' : 'movies'} to your watchlist.`,
    );
  };

  return (
    <View style={[styles.bar, { paddingBottom: Math.max(bottomInset, 12) }]}>
      <Text style={styles.title} numberOfLines={2}>{video.title}</Text>
      {n > 0 && (
        <Text style={styles.movies} numberOfLines={2}>
          {`${n} ${n === 1 ? 'movie' : 'movies'}: ${video.movies.map((m) => m.title).join(', ')}`}
        </Text>
      )}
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
        style={styles.saveBtn}
        onPress={saveAll}
        accessibilityRole="button"
        accessibilityLabel="Save all movies to my watchlist"
      >
        <Text style={styles.saveText}>Save all movies to my watchlist</Text>
      </Pressable>
      {!!line && <Text style={styles.savedLine}>{line}</Text>}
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
  movies: { color: 'rgba(255,255,255,0.7)', fontSize: 13, marginTop: 4, lineHeight: 18 },
  saveBtn: {
    marginTop: 10, backgroundColor: '#30d158', borderRadius: 12, paddingVertical: 12, alignItems: 'center',
  },
  saveText: { color: '#000', fontSize: 15, fontWeight: '700' },
  savedLine: { color: '#30d158', fontSize: 13, marginTop: 8, textAlign: 'center' },
});
