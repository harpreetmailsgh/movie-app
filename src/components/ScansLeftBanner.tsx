import React, { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { usePro } from '../lib/pro';

/**
 * "2 AI scans left this month" (Pro plan): a small banner on the Watchlist
 * for free users once they're down to their last 2 scans of the month.
 * Tapping it opens the paywall; the × hides it until the app restarts.
 */
export default function ScansLeftBanner() {
  const pro = usePro();
  const [hidden, setHidden] = useState(false);
  if (hidden || !pro.ready || pro.isPro || pro.scansLeft < 1 || pro.scansLeft > 2) return null;
  return (
    <View style={styles.banner}>
      <Pressable style={styles.textWrap} onPress={() => pro.openPaywall({ reason: 'settings' })} accessibilityRole="button">
        <Text style={styles.text}>
          {pro.scansLeft === 1 ? '1 AI scan left this month' : `${pro.scansLeft} AI scans left this month`}
        </Text>
      </Pressable>
      <Pressable onPress={() => setHidden(true)} hitSlop={10} accessibilityLabel="Hide">
        <Ionicons name="close" size={16} color="rgba(255,255,255,0.6)" />
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  banner: {
    flexDirection: 'row', alignItems: 'center', gap: 10,
    marginHorizontal: 16, marginTop: 6, marginBottom: 2,
    backgroundColor: 'rgba(255,69,58,0.12)', borderRadius: 10, paddingHorizontal: 12, paddingVertical: 8,
    borderWidth: 1, borderColor: 'rgba(255,69,58,0.35)',
  },
  textWrap: { flex: 1 },
  text: { color: '#fff', fontSize: 13, fontWeight: '700' },
});
