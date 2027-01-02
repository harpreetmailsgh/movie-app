// Runner-only (never in the app): puts the music player's state on an
// invisible element so the Maestro flow can check it really plays / mutes.
const fs = require('fs');
const f = 'src/components/GuideMusic.tsx';
let s = fs.readFileSync(f, 'utf8');
const rep = (a, b) => { if (s.split(a).length !== 2) { console.error('no match', a); process.exit(1); } s = s.replace(a, b); };
rep("import { useEffect, useRef } from 'react';", "import React, { useEffect, useRef, useState } from 'react';\nimport { Text } from 'react-native';");
rep("  return null;\n}\n\n/** Plays", `  const [probe, setProbe] = useState('music none');
  useEffect(() => {
    const t = setInterval(() => {
      const p = playerRef.current;
      setProbe(p ? 'music playing=' + p.playing + ' moved=' + (p.currentTime > 0.5) + ' muted=' + p.muted + ' loop=' + p.loop : 'music none');
    }, 500);
    return () => clearInterval(t);
  }, []);
  return <Text testID="music-probe" style={{ position: 'absolute', bottom: 0, left: 0, fontSize: 5, color: '#111' }}>{probe}</Text>;
}

/** Plays`);
fs.writeFileSync(f, s);

// Real free limits in this test build too (test accounts normally skip them),
// so the practice Short goes through the real scan_check on the server.
const p2 = 'src/lib/pro.tsx';
let t = fs.readFileSync(p2, 'utf8');
const a = "const TEST_BUILD = process.env.EXPO_PUBLIC_TEST_ACCOUNT === '1';";
if (!t.includes(a)) { console.error('no TEST_BUILD'); process.exit(1); }
fs.writeFileSync(p2, t.replace(a, 'const TEST_BUILD = false;'));
