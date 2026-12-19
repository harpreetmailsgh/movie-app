import React, { useCallback, useEffect, useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import DiscoverSwitch, { DiscoverView } from '../../components/DiscoverSwitch';
import BuzzAround from '../../components/BuzzAround';
import TrendingFeed from '../../components/TrendingFeed';

/**
 * Discover tab: Buzz Around | Trending under one slide switch.
 * It always opens on Buzz Around. The one exception is a Trending
 * notification tap, which opens with ?view=trending; the param is cleared
 * right away so the next open is Buzz Around again.
 */
export default function DiscoverScreen() {
  const insets = useSafeAreaInsets();
  const { view: viewParam } = useLocalSearchParams<{ view?: string }>();
  const [view, setView] = useState<DiscoverView>('buzz');

  // Every time the tab gains focus: back to Buzz Around.
  useFocusEffect(
    useCallback(() => {
      setView('buzz');
    }, []),
  );

  // A Trending notification tap: show Trending once, then clear the param.
  const handled = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (viewParam === 'trending' && handled.current !== viewParam) {
      handled.current = viewParam;
      queueMicrotask(() => setView('trending'));
      router.setParams({ view: undefined });
    }
    if (!viewParam) handled.current = undefined;
  }, [viewParam]);

  return (
    <View style={[styles.container, { paddingTop: insets.top }]}>
      <DiscoverSwitch value={view} onChange={setView} />
      <View style={styles.body}>
        {view === 'buzz' ? <BuzzAround /> : <TrendingFeed embedded />}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#000' },
  body: { flex: 1 },
});
