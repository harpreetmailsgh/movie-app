import { useEffect, useRef } from 'react';

declare const require: any;

/**
 * Soft music for the share guide: an original loop made for this app
 * (assets/guide/guide-music.mp3, no samples or licensed recordings).
 * Quiet when the iPhone's silent switch is on, and it plays alongside
 * music the user already has on instead of stopping it.
 *
 * expo-audio is native code that builds before 1.7.0 (15) don't have, so it
 * is loaded behind a guard: without it the guide simply has no sound.
 */
let audio: any = null;
try {
  audio = require('expo-audio');
} catch {
  audio = null;
}

export const HAS_GUIDE_MUSIC = !!audio?.createAudioPlayer;

const VOLUME = 0.6;

function Player({ muted }: { muted: boolean }) {
  const playerRef = useRef<any>(null);
  const mutedRef = useRef(muted);

  useEffect(() => {
    let gone = false;
    void (async () => {
      try {
        await audio.setAudioModeAsync({
          playsInSilentMode: false,
          interruptionMode: 'mixWithOthers',
          shouldPlayInBackground: false,
          allowsRecording: false,
        });
        // Closed while the mode was being set: don't start at all.
        if (gone) return;
        const player = audio.createAudioPlayer(require('../../assets/guide/guide-music.mp3'));
        playerRef.current = player;
        player.loop = true;
        player.volume = VOLUME;
        player.muted = mutedRef.current;
        player.play();
      } catch { /* no sound is fine */ }
    })();
    return () => {
      gone = true;
      try { playerRef.current?.pause(); playerRef.current?.remove(); } catch { /* ignore */ }
      playerRef.current = null;
    };
  }, []);

  useEffect(() => {
    mutedRef.current = muted;
    try { if (playerRef.current) playerRef.current.muted = muted; } catch { /* ignore */ }
  }, [muted]);

  return null;
}

/** Plays while mounted. Renders nothing. */
export default function GuideMusic({ muted }: { muted: boolean }) {
  return HAS_GUIDE_MUSIC ? <Player muted={muted} /> : null;
}
