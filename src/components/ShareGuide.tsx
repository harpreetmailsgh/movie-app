import React, { useEffect, useState } from 'react';
import {
  Animated, Easing, Image, Linking, Modal, Pressable, ScrollView, StyleSheet, Text, View, useWindowDimensions,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider, useSafeAreaInsets } from 'react-native-safe-area-context';
import GuideMusic, { HAS_GUIDE_MUSIC } from './GuideMusic';
import { GUIDE_MOVIES, GUIDE_OS, openPracticeShort } from '../lib/shareGuide';

/**
 * How to share a YouTube Short to the app (Dec 30, pictures approved by
 * Harpreet): a 13-second loop with soft music, Skip, "Try it now" (opens a
 * practice Short that doesn't use an AI scan) and "Can't find Save My
 * Movie?". Shown once on a new install after the privacy sheet, and any time
 * from Add Movie and Settings. iPhone and Android each show their own steps.
 *
 * Everything moves on one clock (0 to LOOP seconds, native driver), so the
 * drawing, the captions and the step bars can't drift apart.
 */

type IconName = React.ComponentProps<typeof Ionicons>['name'];
type OS = 'ios' | 'android';

const RED = '#FF453A';
const GREEN = '#30d158';
const BLUE = '#0a84ff';

const LOOP = 13;
// When each step starts, in seconds.
const S2 = 2.9;
const S3 = 6.1;
const S4 = 9.6;
const FOUND = S4 + 1.15;

// The drawn phone's screen, in points at scale 1 (same shape as short.jpg).
const PH = 410;
const PW = 211;

const CAPTIONS: Record<OS, [string, string, string]> = {
  ios: ['Tap Share', 'Swipe across and tap More', 'Swipe again, tap Save My Movie'],
  android: ['Tap Share', 'Swipe across and tap More', 'Swipe up, tap Save My Movie'],
};

const HELP: Record<OS, { sub: string; steps: string[] }> = {
  ios: {
    sub: 'Turn it on once and it stays in your list.',
    steps: [
      'Swipe the apps to the very end\nand tap More',
      'Tap Edit, then the green +\nnext to Save My Movie',
      'Tap Done (a ✓ on newer iPhones)\nand pick Save My Movie',
    ],
  },
  android: {
    sub: 'It’s in your phone’s full app list.',
    steps: [
      'In YouTube’s Share panel,\nswipe to the end and tap More',
      'Swipe up to see all your apps\nand tap Save My Movie',
      'To keep it on top, touch and hold it\nand tap Pin (on most phones)',
    ],
  },
};

const YT_ROW: { icon: IconName; label: string; color: string }[] = [
  { icon: 'link', label: 'Copy link', color: '#48484c' },
  { icon: 'chatbubble', label: 'Messages', color: '#34aa50' },
  { icon: 'mail', label: 'Email', color: '#2878dc' },
  { icon: 'people', label: 'Friends', color: '#785ac8' },
  { icon: 'ellipsis-horizontal', label: 'More', color: '#48484c' },
];

const IOS_ROW: { icon: IconName | null; label: string; color: string }[] = [
  { icon: 'chatbubble', label: 'Messages', color: '#34c759' },
  { icon: 'mail', label: 'Mail', color: '#1e82f6' },
  { icon: 'document-text', label: 'Notes', color: '#f0b41e' },
  { icon: 'list', label: 'Reminders', color: '#96969c' },
  { icon: null, label: 'Save My\nMovie', color: '' },
  { icon: 'ellipsis-horizontal', label: 'More', color: '#6e6e74' },
];

const ANDROID_GRID: { icon: IconName | null; label: string; color: string }[] = [
  { icon: 'chatbubble', label: 'Messages', color: '#4285f4' },
  { icon: 'mail', label: 'Email', color: '#db584c' },
  { icon: 'document-text', label: 'Notes', color: '#f0b41e' },
  { icon: 'bluetooth', label: 'Bluetooth', color: '#466edc' },
  { icon: 'calendar', label: 'Calendar', color: '#4285f4' },
  { icon: null, label: 'Save My\nMovie', color: '' },
  { icon: 'checkmark-done', label: 'Tasks', color: '#3c82dc' },
  { icon: 'images', label: 'Photos', color: '#34a853' },
  { icon: 'cloud', label: 'Drive', color: '#50966e' },
  { icon: 'bookmark', label: 'Reading', color: '#8264be' },
  { icon: 'print', label: 'Print', color: '#787c84' },
  { icon: 'earth', label: 'Browser', color: '#5a8cc8' },
];

type Keys = [time: number, value: number][];

/** Turns [time, value] keys into an interpolation, easing between them. */
function track(clock: Animated.Value, keys: Keys) {
  const input: number[] = [];
  const output: number[] = [];
  const push = (t: number, v: number) => {
    // inputRange must keep rising.
    input.push(input.length > 0 ? Math.max(t, input[input.length - 1] + 0.001) : t);
    output.push(v);
  };
  keys.forEach(([t, v], i) => {
    if (i > 0) {
      const [t0, v0] = keys[i - 1];
      if (v !== v0) {
        for (const q of [0.2, 0.4, 0.6, 0.8]) push(t0 + (t - t0) * q, v0 + (v - v0) * q * q * (3 - 2 * q));
      }
    }
    push(t, v);
  });
  return clock.interpolate({ inputRange: input, outputRange: output, extrapolate: 'clamp' });
}

/** 1 between `from` and `to`, 0 outside, with a short fade. */
function during(clock: Animated.Value, from: number, to: number, fade = 0.12) {
  const keys: Keys = [];
  if (from > 0) keys.push([from, 0], [from + fade, 1]); else keys.push([0, 1]);
  if (to < LOOP) keys.push([to - fade, 1], [to, 0]); else keys.push([LOOP, 1]);
  return track(clock, keys);
}

/** Red ring around a target, never over it, that beats twice at `at`. */
function Ring({ clock, w, h, r, at, k }: { clock: Animated.Value; w: number; h: number; r: number; at: number; k: number }) {
  const box = { position: 'absolute' as const, width: w * k, height: h * k, borderRadius: r * k, borderColor: RED };
  return (
    <>
      <View style={[box, { borderWidth: 3 * k }]} />
      {[0, 0.45].map((d) => (
        <Animated.View
          key={d}
          style={[box, {
            borderWidth: 2.5 * k,
            opacity: track(clock, [[at + d, 0], [at + d + 0.05, 0.9], [at + d + 0.6, 0]]),
            transform: [{ scale: track(clock, [[at + d, 1], [at + d + 0.6, 1 + 20 / Math.max(w, h)]]) }],
          }]}
        />
      ))}
    </>
  );
}

function Finger({ k, style }: { k: number; style: object }) {
  return (
    <Animated.View
      style={[{
        position: 'absolute', width: 28 * k, height: 28 * k, borderRadius: 14 * k,
        backgroundColor: 'rgba(255,255,255,0.5)', borderWidth: 1.6 * k, borderColor: '#fff',
      }, style]}
    />
  );
}

/** YouTube's own Share panel: swipe the row, then More. */
function YouTubePanel({ clock, k }: { clock: Animated.Value; k: number }) {
  const full = 5 * 62 + 10 - PW;
  const swipe: [number, number] = [S2 + 0.85, S2 + 1.8];
  return (
    <>
      <Animated.View style={[StyleSheet.absoluteFill, { backgroundColor: '#000', opacity: track(clock, [[S2 - 0.35, 0], [S2 + 0.1, 0.45], [S3 + 0.2, 0.45], [S3 + 0.4, 0]]) }]} />
      <Animated.View
        style={[styles.sheet, {
          height: 220 * k, top: (PH - 172) * k, borderTopLeftRadius: 16 * k, borderTopRightRadius: 16 * k,
          backgroundColor: '#212121',
          transform: [{ translateY: track(clock, [[S2 - 0.35, 180 * k], [S2 + 0.1, 0], [S3 + 0.3, 0], [S3 + 0.4, 180 * k]]) }],
        }]}
      >
        <View style={[styles.grabber, { width: 32 * k, height: 4 * k, borderRadius: 2 * k, top: 8 * k }]} />
        <Text allowFontScaling={false} style={{ color: '#fff', fontSize: 14 * k, fontWeight: '700', position: 'absolute', left: 16 * k, top: 22 * k }}>Share</Text>
        <Animated.View style={{ position: 'absolute', top: 68 * k, left: 0, flexDirection: 'row', transform: [{ translateX: track(clock, [[swipe[0], 0], [swipe[1], -full * k]]) }] }}>
          {YT_ROW.map((a, i) => (
            <View key={a.label} style={{ width: 62 * k, marginLeft: i === 0 ? 5 * k : 0, alignItems: 'center' }}>
              {a.label === 'More' ? (
                <View style={{ position: 'absolute', top: -5 * k, left: 4 * k, width: 54 * k, height: 54 * k }}>
                  <Ring clock={clock} w={54} h={54} r={27} at={S2 + 2.1} k={k} />
                </View>
              ) : null}
              <View style={{ width: 44 * k, height: 44 * k, borderRadius: 22 * k, backgroundColor: a.color, alignItems: 'center', justifyContent: 'center' }}>
                <Ionicons name={a.icon} size={21 * k} color="#fff" />
              </View>
              <Text allowFontScaling={false} numberOfLines={1} style={{ color: '#fff', fontSize: 10.5 * k, marginTop: 8 * k, fontWeight: a.label === 'More' ? '700' : '400' }}>{a.label}</Text>
            </View>
          ))}
        </Animated.View>
        <Finger
          k={k}
          style={{
            left: 0, top: 76 * k,
            opacity: track(clock, [[S2 + 0.45, 0], [S2 + 0.6, 1], [S2 + 1.8, 1], [S2 + 2.05, 0]]),
            transform: [{ translateX: track(clock, [[swipe[0], (PW * 0.78 - 14) * k], [swipe[1], (PW * 0.3 - 14) * k]]) }],
          }}
        />
      </Animated.View>
    </>
  );
}

function AppIcon({ size, round }: { size: number; round?: boolean }) {
  return <Image source={require('../../assets/guide/app-icon.png')} style={{ width: size, height: size, borderRadius: size * (round ? 0.5 : 0.225) }} />;
}

/** The link preview at the top of the phone's share sheet. */
function SharedLink({ k }: { k: number }) {
  return (
    <>
      <Image source={require('../../assets/guide/short-thumb.jpg')} style={{ width: 38 * k, height: 38 * k, borderRadius: 8 * k }} />
      <View style={{ marginLeft: 8 * k, flex: 1 }}>
        <Text allowFontScaling={false} numberOfLines={1} style={{ color: '#fff', fontSize: 11 * k, fontWeight: '600' }}>Top 5 BEST Supernatural Horror…</Text>
        <Text allowFontScaling={false} style={{ color: '#a0a0a6', fontSize: 10 * k, marginTop: 2 * k }}>youtube.com</Text>
      </View>
    </>
  );
}

/** The iPhone's share sheet: swipe the app row, then Save My Movie. */
function IosSheet({ clock, k }: { clock: Animated.Value; k: number }) {
  const full = 6 * 64 + 4 - PW;
  const swipe: [number, number] = [S3 + 0.9, S3 + 1.9];
  return (
    <Animated.View
      style={[styles.sheet, {
        height: 300 * k, top: (PH - 258) * k, borderTopLeftRadius: 18 * k, borderTopRightRadius: 18 * k,
        backgroundColor: '#2c2c2e',
        transform: [{ translateY: track(clock, [[S3 - 0.2, 265 * k], [S3 + 0.3, 0], [S4 + 0.36, 0], [S4 + 0.4, 265 * k]]) }],
      }]}
    >
      <View style={[styles.grabber, { width: 32 * k, height: 4 * k, borderRadius: 2 * k, top: 7 * k }]} />
      <View style={{ position: 'absolute', left: 14 * k, right: 10 * k, top: 22 * k, flexDirection: 'row', alignItems: 'center' }}>
        <SharedLink k={k} />
      </View>
      <View style={{ position: 'absolute', left: 0, right: 0, top: 74 * k, height: StyleSheet.hairlineWidth, backgroundColor: '#5a5a5e' }} />
      <Animated.View style={{ position: 'absolute', top: 96 * k, left: 0, flexDirection: 'row', transform: [{ translateX: track(clock, [[swipe[0], 0], [swipe[1], -full * k]]) }] }}>
        {IOS_ROW.map((a, i) => (
          <View key={a.label} style={{ width: 64 * k, marginLeft: i === 0 ? 2 * k : 0, alignItems: 'center' }}>
            {a.icon === null ? (
              <View style={{ position: 'absolute', top: -6 * k, left: 1 * k, width: 62 * k, height: 62 * k }}>
                <Ring clock={clock} w={62} h={62} r={17} at={S3 + 2.3} k={k} />
              </View>
            ) : null}
            {a.icon === null ? <AppIcon size={50 * k} /> : (
              <View style={{ width: 50 * k, height: 50 * k, borderRadius: 12 * k, backgroundColor: a.color, alignItems: 'center', justifyContent: 'center' }}>
                <Ionicons name={a.icon} size={27 * k} color="#fff" />
              </View>
            )}
            <Text allowFontScaling={false} style={{ color: '#fff', fontSize: 10 * k, lineHeight: 12.5 * k, marginTop: 9 * k, textAlign: 'center', fontWeight: a.icon === null ? '700' : '400' }}>{a.label}</Text>
          </View>
        ))}
      </Animated.View>
      <View style={{ position: 'absolute', left: 12 * k, right: 12 * k, top: 194 * k, height: 90 * k, borderRadius: 12 * k, backgroundColor: '#3c3c3f', paddingHorizontal: 14 * k }}>
        {([['Copy', 'copy-outline'], ['Add to Reading List', 'glasses-outline']] as [string, IconName][]).map(([label, icon], i) => (
          <View key={label} style={{ height: 38 * k, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', borderTopWidth: i ? StyleSheet.hairlineWidth : 0, borderTopColor: '#5a5a5e' }}>
            <Text allowFontScaling={false} style={{ color: '#fff', fontSize: 12.5 * k }}>{label}</Text>
            <Ionicons name={icon} size={16 * k} color="#fff" />
          </View>
        ))}
      </View>
      <Finger
        k={k}
        style={{
          left: 0, top: 107 * k,
          opacity: track(clock, [[S3 + 0.45, 0], [S3 + 0.6, 1], [S3 + 1.9, 1], [S3 + 2.15, 0]]),
          transform: [{ translateX: track(clock, [[swipe[0], (PW * 0.8 - 14) * k], [swipe[1], (PW * 0.3 - 14) * k]]) }],
        }}
      />
    </Animated.View>
  );
}

/** Android's share sheet: swipe up for all apps, then Save My Movie. */
function AndroidSheet({ clock, k }: { clock: Animated.Value; k: number }) {
  const swipe: [number, number] = [S3 + 0.9, S3 + 1.9];
  const cell = PW / 4;
  return (
    <>
      <Animated.View style={[StyleSheet.absoluteFill, { backgroundColor: '#000', opacity: track(clock, [[S3 - 0.2, 0], [S3 + 0.3, 0.35], [S4 + 0.36, 0.35], [S4 + 0.4, 0]]) }]} />
      <Animated.View
        style={[styles.sheet, {
          height: 400 * k, top: (PH - 332) * k, borderTopLeftRadius: 22 * k, borderTopRightRadius: 22 * k,
          backgroundColor: '#1f2126',
          transform: [{ translateY: track(clock, [[S3 - 0.2, 340 * k], [S3 + 0.3, 142 * k], [swipe[0], 142 * k], [swipe[1], 0], [S4 + 0.36, 0], [S4 + 0.4, 340 * k]]) }],
        }]}
      >
        <View style={[styles.grabber, { width: 28 * k, height: 4 * k, borderRadius: 2 * k, top: 8 * k }]} />
        <Text allowFontScaling={false} style={{ color: '#fff', fontSize: 13 * k, fontWeight: '500', textAlign: 'center', marginTop: 20 * k }}>Sharing link</Text>
        <View style={{ position: 'absolute', left: 12 * k, right: 12 * k, top: 44 * k, height: 50 * k, borderRadius: 12 * k, backgroundColor: '#2e3138', flexDirection: 'row', alignItems: 'center', paddingHorizontal: 6 * k }}>
          <SharedLink k={k} />
        </View>
        {ANDROID_GRID.map((a, i) => (
          <View key={a.label} style={{ position: 'absolute', left: cell * (i % 4) * k, top: (108 + Math.floor(i / 4) * 76) * k, width: cell * k, alignItems: 'center' }}>
            {a.icon === null ? (
              <View style={{ position: 'absolute', top: -5 * k, left: (cell / 2 - 25) * k, width: 50 * k, height: 50 * k }}>
                <Ring clock={clock} w={50} h={50} r={25} at={S3 + 2.3} k={k} />
              </View>
            ) : null}
            {a.icon === null ? <AppIcon size={40 * k} round /> : (
              <View style={{ width: 40 * k, height: 40 * k, borderRadius: 20 * k, backgroundColor: a.color, alignItems: 'center', justifyContent: 'center' }}>
                <Ionicons name={a.icon} size={20 * k} color="#fff" />
              </View>
            )}
            <Text allowFontScaling={false} style={{ color: '#fff', fontSize: 9 * k, lineHeight: 11 * k, marginTop: 7 * k, textAlign: 'center', fontWeight: a.icon === null ? '700' : '400' }}>{a.label}</Text>
          </View>
        ))}
      </Animated.View>
      <Finger
        k={k}
        style={{
          left: (PW * 0.8 - 14) * k, top: 0,
          opacity: track(clock, [[S3 + 0.45, 0], [S3 + 0.6, 1], [S3 + 1.9, 1], [S3 + 2.15, 0]]),
          transform: [{ translateY: track(clock, [[swipe[0], (PH - 54) * k], [swipe[1], (PH - 204) * k]]) }],
        }}
      />
    </>
  );
}

/** Save My Movie opens, scans, and the five movies land. */
function Result({ clock, k }: { clock: Animated.Value; k: number }) {
  const bar = PW - 64;
  return (
    <Animated.View style={[StyleSheet.absoluteFill, { backgroundColor: '#000', transform: [{ translateY: track(clock, [[S4, PH * k], [S4 + 0.35, 0]]) }] }]}>
      <Text allowFontScaling={false} style={{ color: '#fff', fontSize: 13 * k, fontWeight: '700', textAlign: 'center', marginTop: 26 * k }}>Save My Movie</Text>
      <Animated.View style={{ position: 'absolute', left: 0, right: 0, top: 132 * k, alignItems: 'center', opacity: track(clock, [[FOUND - 0.05, 1], [FOUND, 0]]) }}>
        <Ionicons name="sparkles" size={34 * k} color="#ffc83c" />
        <Text allowFontScaling={false} style={{ color: '#fff', fontSize: 13 * k, fontWeight: '600', marginTop: 14 * k }}>AI is finding the movies…</Text>
        <View style={{ width: bar * k, height: 6 * k, borderRadius: 3 * k, backgroundColor: '#323234', marginTop: 12 * k, overflow: 'hidden' }}>
          <Animated.View style={{ width: bar * k, height: 6 * k, borderRadius: 3 * k, backgroundColor: RED, transform: [{ translateX: track(clock, [[S4 + 0.1, -bar * k], [S4 + 1.1, 0]]) }] }} />
        </View>
      </Animated.View>
      <Animated.Text allowFontScaling={false} style={{ position: 'absolute', left: 14 * k, top: 56 * k, color: '#34C759', fontSize: 16 * k, fontWeight: '800', opacity: track(clock, [[FOUND, 0], [FOUND + 0.1, 1]]) }}>
        AI found 5 movies
      </Animated.Text>
      {GUIDE_MOVIES.map((m, i) => {
        const at = FOUND + 0.1 + i * 0.14;
        return (
          <Animated.View
            key={m.title}
            style={{
              position: 'absolute', left: 11 * k, right: 11 * k, top: (88 + i * 61) * k, height: 54 * k,
              borderRadius: 11 * k, backgroundColor: '#1c1c1e', flexDirection: 'row', alignItems: 'center', paddingHorizontal: 6 * k,
              opacity: track(clock, [[at, 0], [at + 0.3, 1]]),
              transform: [{ translateY: track(clock, [[at, 14 * k], [at + 0.3, 0]]) }],
            }}
          >
            <View style={{ width: 30 * k, height: 44 * k, borderRadius: 5 * k, backgroundColor: m.tint, alignItems: 'center', justifyContent: 'center' }}>
              <Ionicons name="film-outline" size={16 * k} color="#fff" />
            </View>
            <View style={{ flex: 1, marginLeft: 8 * k }}>
              <Text allowFontScaling={false} numberOfLines={1} style={{ color: '#fff', fontSize: 12.5 * k, fontWeight: '700' }}>{m.title}</Text>
              <Text allowFontScaling={false} style={{ color: '#a0a0a6', fontSize: 10.5 * k, marginTop: 2 * k }}>{m.year} · Movie</Text>
            </View>
            <Ionicons name="checkmark-circle" size={22 * k} color={GREEN} />
          </Animated.View>
        );
      })}
    </Animated.View>
  );
}

function Phone({ clock, k, os }: { clock: Animated.Value; k: number; os: OS }) {
  return (
    <View style={{ borderWidth: 1.5, borderColor: '#5c5c62', backgroundColor: '#141416', padding: 6 * k, borderRadius: 31 * k }}>
      <View style={{ width: PW * k, height: PH * k, borderRadius: 25 * k, overflow: 'hidden', backgroundColor: '#000' }}>
        <Image source={require('../../assets/guide/short.jpg')} style={{ width: PW * k, height: PH * k }} />
        <Animated.View style={{ position: 'absolute', left: (0.918 * PW - 17) * k, top: (0.7103 * PH - 13) * k, width: 34 * k, height: 40 * k, opacity: during(clock, 0, S2 + 0.1) }}>
          <Ring clock={clock} w={34} h={40} r={12} at={1.5} k={k} />
        </Animated.View>
        <Finger
          k={k}
          style={{
            left: 0, top: 0,
            opacity: track(clock, [[0.25, 0], [0.4, 1], [1.35, 1], [1.6, 0]]),
            transform: [
              { translateX: track(clock, [[0.4, (PW * 0.45 - 14) * k], [1.3, (0.918 * PW - 22) * k]]) },
              { translateY: track(clock, [[0.4, PH * k], [1.3, (0.7103 * PH + 30) * k]]) },
            ],
          }}
        />
        <YouTubePanel clock={clock} k={k} />
        {os === 'ios' ? <IosSheet clock={clock} k={k} /> : <AndroidSheet clock={clock} k={k} />}
        <Result clock={clock} k={k} />
      </View>
    </View>
  );
}

function Captions({ clock, os }: { clock: Animated.Value; os: OS }) {
  const lines: { from: number; to: number; badge: string | null; text: string }[] = [
    { from: 0, to: S2 - 0.2, badge: '1', text: CAPTIONS[os][0] },
    { from: S2 - 0.2, to: S3 - 0.1, badge: '2', text: CAPTIONS[os][1] },
    { from: S3 - 0.1, to: S4, badge: '3', text: CAPTIONS[os][2] },
    { from: S4, to: FOUND, badge: '4', text: 'AI finds the movies' },
    { from: FOUND, to: LOOP, badge: null, text: 'Done! They’re in your watchlist' },
  ];
  return (
    <>
      <View style={styles.captionBox}>
        {lines.map((l) => (
          <Animated.View key={l.text} style={[styles.caption, { opacity: during(clock, l.from, l.to) }]}>
            <View style={[styles.badge, { backgroundColor: l.badge ? RED : GREEN }]}>
              {l.badge ? <Text allowFontScaling={false} style={styles.badgeText}>{l.badge}</Text> : <Ionicons name="checkmark" size={18} color="#000" />}
            </View>
            <Text style={styles.captionText} numberOfLines={1} adjustsFontSizeToFit maxFontSizeMultiplier={1.2}>{l.text}</Text>
          </Animated.View>
        ))}
      </View>
      <View style={styles.bars}>
        {[0, S2 - 0.2, S3 - 0.1, S4].map((from) => (
          <View key={from} style={styles.bar}>
            <Animated.View style={[styles.barFill, { backgroundColor: RED, opacity: during(clock, from, LOOP) }]} />
            <Animated.View style={[styles.barFill, { backgroundColor: GREEN, opacity: during(clock, FOUND, LOOP) }]} />
          </View>
        ))}
      </View>
    </>
  );
}

function HelpSheet({ os, onClose }: { os: OS; onClose: () => void }) {
  const insets = useSafeAreaInsets();
  return (
    <View style={StyleSheet.absoluteFill} accessibilityViewIsModal>
      <Pressable style={[StyleSheet.absoluteFill, styles.dim]} onPress={onClose} accessibilityLabel="Close help" />
      <View style={[styles.help, { paddingBottom: insets.bottom + 20 }]} testID="share-guide-help">
        <View style={styles.helpGrabber} />
        <ScrollView bounces={false} showsVerticalScrollIndicator={false}>
          <Text style={styles.helpTitle}>Can’t find Save My Movie?</Text>
          <Text style={styles.helpSub}>{HELP[os].sub}</Text>
          {HELP[os].steps.map((s, i) => (
            <View key={s} style={styles.helpRow}>
              <View style={[styles.badge, styles.helpBadge]}><Text allowFontScaling={false} style={styles.badgeText}>{i + 1}</Text></View>
              <Text style={styles.helpText}>{s}</Text>
            </View>
          ))}
          <View style={styles.helpApp}>
            {os === 'ios' ? <Ionicons name="add-circle" size={28} color={GREEN} /> : null}
            <AppIcon size={40} round={os === 'android'} />
            <Text style={styles.helpAppName}>Save My Movie</Text>
            {os === 'ios'
              ? <Ionicons name="reorder-three-outline" size={24} color="#96969c" />
              : <><Ionicons name="pin" size={17} color="#fff" /><Text style={styles.helpPin}>Pin</Text></>}
          </View>
          <Text style={styles.helpSub}>Or tap Copy link and paste it in Add Movie.</Text>
        </ScrollView>
        <Pressable style={styles.button} onPress={onClose} accessibilityRole="button" testID="share-guide-help-close">
          <Text style={styles.buttonText}>Got it</Text>
        </Pressable>
      </View>
    </View>
  );
}

interface GuideProps {
  /** Skip, Close, or the Android back button. */
  onClose: () => void;
  /** "Try it now": close first (and leave the screen below), then YouTube opens. */
  onTry?: () => void;
  /** "Skip" on first open, "Close" from Add Movie and Settings. */
  firstOpen?: boolean;
}

function GuideBody({ onClose, onTry, firstOpen }: GuideProps) {
  const insets = useSafeAreaInsets();
  const { height, width } = useWindowDimensions();
  const [clock] = useState(() => new Animated.Value(0));
  const [muted, setMuted] = useState(false);
  const [help, setHelp] = useState(false);
  const os = GUIDE_OS;

  useEffect(() => {
    const loop = Animated.loop(
      Animated.timing(clock, { toValue: LOOP, duration: LOOP * 1000, easing: Easing.linear, useNativeDriver: true }),
    );
    loop.start();
    return () => loop.stop();
  }, [clock]);

  // A video shared in while the guide is up: get out of the way, so the
  // scan is what they see.
  useEffect(() => {
    const sub = Linking.addEventListener('url', ({ url }) => { if (url.includes('sharedUrl=')) onClose(); });
    return () => sub.remove();
  }, [onClose]);

  // The phone takes the height the fixed parts leave over.
  const small = height < 740;
  const fixed = insets.top + insets.bottom + (small ? 330 : 376);
  const k = Math.max(0.55, Math.min(1.7, (height - fixed) / (PH + 14), (width - 60) / PW));

  const tryIt = () => {
    onClose();
    // iOS drops a new screen that opens while this one is still closing.
    setTimeout(() => { onTry?.(); openPracticeShort(); }, 450);
  };

  return (
    <View style={[styles.root, { paddingTop: insets.top + 8, paddingBottom: insets.bottom + 8 }]} testID="share-guide">
      <StatusBar style="light" />
      <GuideMusic muted={muted} />
      <View style={styles.top}>
        {HAS_GUIDE_MUSIC ? (
          <Pressable
            style={styles.round} hitSlop={8} onPress={() => setMuted((m) => !m)} testID="share-guide-mute"
            accessibilityRole="button" accessibilityLabel={muted ? 'Turn music on' : 'Turn music off'}
          >
            <Ionicons name={muted ? 'volume-mute' : 'volume-medium'} size={19} color="#fff" />
          </Pressable>
        ) : <View />}
        <Pressable style={styles.skip} hitSlop={8} onPress={onClose} accessibilityRole="button" testID="share-guide-skip">
          <Text style={styles.skipText} maxFontSizeMultiplier={1.2}>{firstOpen ? 'Skip' : 'Close'}</Text>
        </Pressable>
      </View>
      <Text style={[styles.title, small && styles.titleSmall]} maxFontSizeMultiplier={1.1}>Save movies from{'\n'}any YouTube Short</Text>
      <Text style={styles.sub} maxFontSizeMultiplier={1.1}>Share it here. AI finds every movie in it.</Text>
      <View
        style={styles.phone} accessible accessibilityRole="image"
        accessibilityLabel={`In YouTube: 1, ${CAPTIONS[os][0]}. 2, ${CAPTIONS[os][1]}. 3, ${CAPTIONS[os][2]}. The movies are added to your watchlist.`}
        importantForAccessibility="yes"
      >
        <Phone clock={clock} k={k} os={os} />
      </View>
      <Captions clock={clock} os={os} />
      <Pressable onPress={() => setHelp(true)} hitSlop={8} accessibilityRole="button" testID="share-guide-help-open">
        <Text style={styles.link} maxFontSizeMultiplier={1.2}>Can’t find Save My Movie?</Text>
      </Pressable>
      <Pressable style={[styles.button, styles.tryButton]} onPress={tryIt} accessibilityRole="button" testID="share-guide-try">
        <Text style={styles.buttonText} maxFontSizeMultiplier={1.2}>Try it now</Text>
      </Pressable>
      <Text style={styles.note} maxFontSizeMultiplier={1.2}>Opens this Short. Won’t use a free scan.</Text>
      {help ? <HelpSheet os={os} onClose={() => setHelp(false)} /> : null}
    </View>
  );
}

export default function ShareGuide({ visible, ...props }: GuideProps & { visible: boolean }) {
  return (
    <Modal visible={visible} animationType="fade" onRequestClose={props.onClose} statusBarTranslucent>
      {/* A Modal is its own window, so it needs its own safe-area provider. */}
      <SafeAreaProvider style={styles.black}>
        {visible ? <GuideBody {...props} /> : null}
      </SafeAreaProvider>
    </Modal>
  );
}

const styles = StyleSheet.create({
  black: { flex: 1, backgroundColor: '#000' },
  root: { flex: 1, backgroundColor: '#000', alignItems: 'center' },
  top: { alignSelf: 'stretch', flexDirection: 'row', justifyContent: 'space-between', paddingHorizontal: 16 },
  round: { width: 34, height: 34, borderRadius: 17, backgroundColor: '#2c2c2e', alignItems: 'center', justifyContent: 'center' },
  skip: { height: 34, borderRadius: 17, paddingHorizontal: 16, backgroundColor: '#2c2c2e', justifyContent: 'center' },
  skipText: { color: '#fff', fontSize: 15, fontWeight: '600' },
  title: { color: '#fff', fontSize: 29, lineHeight: 34, fontWeight: '800', textAlign: 'center', marginTop: 6 },
  titleSmall: { fontSize: 23, lineHeight: 27, marginTop: -8 },
  sub: { color: '#b9b9be', fontSize: 15, marginTop: 6, textAlign: 'center' },
  phone: { flex: 1, justifyContent: 'center' },
  sheet: { position: 'absolute', left: 0, right: 0 },
  grabber: { position: 'absolute', alignSelf: 'center', backgroundColor: '#78787c' },
  captionBox: { alignSelf: 'stretch', height: 34, marginTop: 4 },
  caption: { ...StyleSheet.absoluteFill, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 10, paddingHorizontal: 16 },
  captionText: { color: '#fff', fontSize: 18, fontWeight: '700', flexShrink: 1 },
  badge: { width: 26, height: 26, borderRadius: 13, alignItems: 'center', justifyContent: 'center' },
  badgeText: { color: '#fff', fontSize: 15, fontWeight: '800' },
  bars: { flexDirection: 'row', gap: 6, marginTop: 6 },
  bar: { width: 26, height: 4, borderRadius: 2, backgroundColor: '#46464a', overflow: 'hidden' },
  barFill: { ...StyleSheet.absoluteFill },
  link: { color: BLUE, fontSize: 14.5, fontWeight: '600', marginTop: 12 },
  button: { backgroundColor: RED, borderRadius: 14, height: 52, alignItems: 'center', justifyContent: 'center', alignSelf: 'stretch' },
  tryButton: { marginHorizontal: 24, marginTop: 12 },
  buttonText: { color: '#fff', fontSize: 18, fontWeight: '700' },
  note: { color: '#96969c', fontSize: 12.5, marginTop: 10, textAlign: 'center' },
  dim: { backgroundColor: 'rgba(0,0,0,0.66)' },
  help: {
    position: 'absolute', left: 0, right: 0, bottom: 0, maxHeight: '90%',
    backgroundColor: '#1c1c1e', borderTopLeftRadius: 24, borderTopRightRadius: 24, paddingHorizontal: 24, paddingTop: 9,
  },
  helpGrabber: { alignSelf: 'center', width: 36, height: 5, borderRadius: 2.5, backgroundColor: '#646468', marginBottom: 20 },
  helpTitle: { color: '#fff', fontSize: 22, fontWeight: '800', textAlign: 'center' },
  helpSub: { color: '#b9b9be', fontSize: 14.5, textAlign: 'center', marginTop: 8, marginBottom: 16 },
  helpRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 14, marginBottom: 14 },
  helpBadge: { width: 30, height: 30, borderRadius: 15, backgroundColor: RED, marginTop: 2 },
  helpText: { color: '#fff', fontSize: 16, lineHeight: 21, fontWeight: '600', flex: 1 },
  helpApp: { flexDirection: 'row', alignItems: 'center', gap: 12, backgroundColor: '#2c2c2e', borderRadius: 14, padding: 11, marginTop: 4 },
  helpAppName: { color: '#fff', fontSize: 16.5, fontWeight: '600', flex: 1 },
  helpPin: { color: '#fff', fontSize: 15, fontWeight: '600' },
});
