import React, { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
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

const styles = StyleSheet.create({
  bar: { paddingHorizontal: 16, paddingTop: 12, backgroundColor: '#000' },
  title: { color: '#fff', fontSize: 15, fontWeight: '700', lineHeight: 20 },
  movies: { color: 'rgba(255,255,255,0.7)', fontSize: 13, marginTop: 4, lineHeight: 18 },
  saveBtn: {
    marginTop: 10, backgroundColor: '#30d158', borderRadius: 12, paddingVertical: 12, alignItems: 'center',
  },
  saveText: { color: '#000', fontSize: 15, fontWeight: '700' },
  savedLine: { color: '#30d158', fontSize: 13, marginTop: 8, textAlign: 'center' },
});
