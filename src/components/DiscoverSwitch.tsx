import React, { useEffect, useRef, useState } from 'react';
import { Animated, Pressable, StyleProp, StyleSheet, Text, View, ViewStyle } from 'react-native';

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
  const [x] = useState(() => new Animated.Value(value === first ? 0 : 1));
  /** True only while the pill slides; at rest it is a plain View. */
  const [moving, setMoving] = useState(false);
  const mounted = useRef(false);

  // Harpreet, Dec 26: on his iPhone the Handpicked pill still had no red
  // background on first open and only showed after switching sides, even
  // with a JS-driven animation. The pill used to wait for onLayout to
  // measure the track, and its width sat in the same style as the animated
  // position, so if the animated style isn't applied on the first frame the
  // pill has no width and can't be seen. Now the pill is a plain View at
  // rest, sized and placed by percentages inside a frame 4 px in from the
  // track's edges: nothing to measure, nothing animated, drawn on the first
  // frame. The Animated.View is used only while it slides.
  useEffect(() => {
    const to = value === first ? 0 : 1;
    if (!mounted.current) {
      mounted.current = true;
      x.setValue(to);
      return;
    }
    setMoving(true);
    Animated.spring(x, { toValue: to, useNativeDriver: false, speed: 18, bounciness: 6 })
      .start(() => setMoving(false));
  }, [value, x, first]);

  return (
    <View style={[styles.track, small && styles.trackSmall, style]} accessibilityRole="tablist">
      <View pointerEvents="none" style={styles.pillFrame}>
        {moving ? (
          <Animated.View
            style={[styles.pill, { left: x.interpolate({ inputRange: [0, 1], outputRange: ['0%', '50%'] }) }]}
          />
        ) : (
          <View style={[styles.pill, value === first ? styles.pillFirst : styles.pillSecond]} />
        )}
      </View>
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
  pillFrame: { position: 'absolute', top: 4, left: 4, right: 4, bottom: 4 },
  pillFirst: { left: 0 },
  pillSecond: { left: '50%' },
  pill: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    width: '50%',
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
