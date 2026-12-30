import React, { useCallback, useMemo, useState } from 'react';
import {
  ActivityIndicator, Alert, Image, KeyboardAvoidingView, Platform, Pressable, ScrollView,
  StyleSheet, Text, TextInput, View,
} from 'react-native';
import { router, useFocusEffect } from 'expo-router';
import BuzzAdminCard from '../components/BuzzAdminCard';
import BuzzPullCard from '../components/BuzzPullCard';
import {
  BUZZ_GENRES, BuzzVideo, HANDPICKED_LIMIT, fetchBuzzVideos, handpickedDaysLeft, removeHandpicked,
} from '../lib/buzz';

/**
 * Discover admin (admin account only; the server checks it again):
 * paste a YouTube link to add it to Handpicked, and see or delete the
 * handpicked videos of each genre (up to 10 per genre, each for 10 days),
 * and pull Fresh finds now for one genre or all of them.
 */
export default function BuzzAdminScreen() {
  const [link, setLink] = useState('');
  const [cardKey, setCardKey] = useState(0);
  const [videos, setVideos] = useState<BuzzVideo[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setVideos(await fetchBuzzVideos());
      setError(null);
    } catch {
      setVideos((v) => v ?? []);
      setError('Couldn\'t load the handpicked videos.');
    }
  }, []);

  useFocusEffect(useCallback(() => { void load(); }, [load]));

  const byGenre = useMemo(
    () => BUZZ_GENRES.map((g) => ({
      ...g,
      items: (videos ?? [])
        .filter((v) => v.handpicked && v.genre === g.id)
        .sort((a, b) => Date.parse(b.addedAt) - Date.parse(a.addedAt)),
    })),
    [videos],
  );

  const confirmDelete = (v: BuzzVideo) => {
    Alert.alert('Delete this video?', `"${v.title}" will be removed from Handpicked for everyone.`, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: async () => {
          const r = await removeHandpicked(v.id);
          if (!r.ok) Alert.alert('Not deleted', r.message);
          await load();
        },
      },
    ]);
  };

  const url = link.trim();

  return (
    <KeyboardAvoidingView style={styles.flex} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <ScrollView contentContainerStyle={styles.page} keyboardShouldPersistTaps="handled" testID="buzz-admin-screen">
        <Pressable style={styles.proLink} onPress={() => router.push('/pro-admin')} accessibilityRole="button">
          <Text style={styles.proLinkText}>Give Pro free →</Text>
        </Pressable>
        <Text style={styles.label}>YouTube video link</Text>
        <TextInput
          value={link}
          onChangeText={(t) => { setLink(t); setCardKey((k) => k + 1); }}
          placeholder="Paste a YouTube link"
          placeholderTextColor="rgba(255,255,255,0.55)"
          autoCapitalize="none"
          autoCorrect={false}
          keyboardType="url"
          style={styles.input}
          testID="buzz-admin-link"
          accessibilityLabel="YouTube video link"
        />
        {!!url && (
          <BuzzAdminCard
            key={cardKey}
            url={url}
            onAdded={() => { void load(); }}
            onClear={() => { setLink(''); setCardKey((k) => k + 1); }}
          />
        )}

        <BuzzPullCard onPulled={() => { void load(); }} />

        <Text style={styles.sectionTitle}>Handpicked videos</Text>
        {videos === null ? (
          <ActivityIndicator color="#fff" style={styles.spinner} />
        ) : (
          byGenre.map((g) => (
            <View key={g.id} style={styles.genre}>
              <Text style={styles.genreTitle}>{g.label} ({g.items.length} of {HANDPICKED_LIMIT})</Text>
              {g.items.length === 0 && <Text style={styles.none}>None yet</Text>}
              {g.items.map((v) => (
                <View key={v.id} style={styles.item}>
                  <Image source={{ uri: v.thumbnailUrl }} style={styles.thumb} />
                  <View style={styles.itemText}>
                    <Text style={styles.itemTitle} numberOfLines={2}>{v.title}</Text>
                    <Text style={styles.itemMeta} numberOfLines={1}>
                      {v.channelName} · {daysLeftText(handpickedDaysLeft(v))}
                    </Text>
                  </View>
                  <Pressable
                    onPress={() => confirmDelete(v)}
                    style={styles.delete}
                    hitSlop={6}
                    accessibilityRole="button"
                    accessibilityLabel={`Delete ${v.title}`}
                  >
                    <Text style={styles.deleteText}>Delete</Text>
                  </Pressable>
                </View>
              ))}
            </View>
          ))
        )}
        {!!error && <Text style={styles.error}>{error}</Text>}
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

function daysLeftText(n: number): string {
  if (n <= 0) return 'leaves today';
  return `${n} ${n === 1 ? 'day' : 'days'} left`;
}

const styles = StyleSheet.create({
  flex: { flex: 1, backgroundColor: '#000' },
  page: { padding: 16, paddingBottom: 60 },
  label: { color: 'rgba(255,255,255,0.7)', fontSize: 13, fontWeight: '700', marginBottom: 6 },
  input: {
    color: '#fff', fontSize: 15, backgroundColor: '#3a3a3c', borderRadius: 12,
    borderWidth: 1, borderColor: 'rgba(255,255,255,0.28)',
    paddingHorizontal: 14, paddingVertical: 14, marginBottom: 12,
  },
  sectionTitle: { color: '#fff', fontSize: 19, fontWeight: '800', marginTop: 8, marginBottom: 6 },
  spinner: { marginTop: 20 },
  genre: { backgroundColor: '#1c1c1e', borderRadius: 14, padding: 12, marginTop: 10 },
  genreTitle: { color: '#fff', fontSize: 15, fontWeight: '700', marginBottom: 6 },
  none: { color: 'rgba(255,255,255,0.5)', fontSize: 13 },
  item: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 6 },
  thumb: { width: 64, height: 40, borderRadius: 6, backgroundColor: '#2c2c2e' },
  itemText: { flex: 1 },
  itemTitle: { color: '#fff', fontSize: 13, fontWeight: '600' },
  itemMeta: { color: 'rgba(255,255,255,0.55)', fontSize: 12, marginTop: 2 },
  delete: { paddingHorizontal: 10, paddingVertical: 6, borderRadius: 10, borderWidth: 1, borderColor: '#ff453a' },
  deleteText: { color: '#ff453a', fontSize: 13, fontWeight: '700' },
  error: { color: '#ff453a', fontSize: 14, marginTop: 12 },
  proLink: { backgroundColor: '#1c1c1e', borderRadius: 12, paddingVertical: 12, paddingHorizontal: 14, marginBottom: 14 },
  proLinkText: { color: '#FF453A', fontSize: 15, fontWeight: '800' },
});
