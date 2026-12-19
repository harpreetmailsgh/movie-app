import React, { useEffect, useState } from 'react';
import { Animated, LayoutChangeEvent, Pressable, StyleProp, StyleSheet, Text, View, ViewStyle } from 'react-native';

export type DiscoverView = 'buzz' | 'trending';

const OPTIONS: { id: DiscoverView; label: string }[] = [
  { id: 'buzz', label: 'Buzz Around' },
  { id: 'trending', label: 'Trending' },
];

/** The slide switch at the top of Discover: a red pill that slides under the chosen side. */
export default function DiscoverSwitch({
  value, onChange,
}: { value: DiscoverView; onChange: (v: DiscoverView) => void }) {
  return <SlideSwitch options={OPTIONS} value={value} onChange={onChange} />;
}

/** A two-sided switch with a red pill that slides under the chosen side. */
export function SlideSwitch<T extends string>({
  options, value, onChange, small = false, style,
}: {
  options: { id: T; label: string }[]; value: T; onChange: (v: T) => void; small?: boolean;
  /** Extra style for the track, e.g. to sit beside another control in a row. */
  style?: StyleProp<ViewStyle>;
}) {
  const first = options[0].id;
  const [width, setWidth] = useState(0);
  const [x] = useState(() => new Animated.Value(value === first ? 0 : 1));

  useEffect(() => {
    Animated.spring(x, {
      toValue: value === first ? 0 : 1,
      useNativeDriver: true,
      speed: 18,
      bounciness: 6,
    }).start();
  }, [value, x, first]);

  const half = Math.max(0, (width - 8) / 2);
  const onLayout = (e: LayoutChangeEvent) => setWidth(e.nativeEvent.layout.width);

  return (
    <View style={[styles.track, small && styles.trackSmall, style]} onLayout={onLayout} accessibilityRole="tablist">
      {width > 0 && (
        <Animated.View
          pointerEvents="none"
          style={[
            styles.pill,
            { width: half, transform: [{ translateX: x.interpolate({ inputRange: [0, 1], outputRange: [0, half] }) }] },
          ]}
        />
      )}
      {options.map((o) => {
        const on = o.id === value;
        return (
          <Pressable
            key={o.id}
            style={[styles.option, small && styles.optionSmall]}
            onPress={() => onChange(o.id)}
            accessibilityRole="tab"
            accessibilityState={{ selected: on }}
            accessibilityLabel={o.label}
          >
            <Text style={[styles.label, small && styles.labelSmall, on && styles.labelOn]} numberOfLines={1}>{o.label}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  track: {
    flexDirection: 'row',
    marginHorizontal: 16,
    marginTop: 8,
    padding: 4,
    borderRadius: 22,
    backgroundColor: '#2c2c2e',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.18)',
  },
  pill: {
    position: 'absolute',
    top: 4,
    left: 4,
    bottom: 4,
    borderRadius: 18,
    backgroundColor: '#ff453a',
  },
  option: { flex: 1, paddingVertical: 9, alignItems: 'center', justifyContent: 'center' },
  label: { color: 'rgba(255,255,255,0.75)', fontSize: 15, fontWeight: '700' },
  labelOn: { color: '#fff' },
  trackSmall: { marginTop: 0, marginBottom: 12 },
  optionSmall: { paddingVertical: 7 },
  labelSmall: { fontSize: 14 },
});
