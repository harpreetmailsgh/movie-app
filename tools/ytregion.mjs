// Read-only (Dec 26): for each active Discover video, YouTube's region
// restriction (allowed / blocked country lists), duration and embeddable flag.
// About 4 quota units. Writes ytregion.json. The key is never printed.
import fs from 'node:fs';
const ids = fs.readFileSync(new URL('./ytregion-ids.txt', import.meta.url), 'utf8').trim().split(',');
const key = process.env.YT_KEY;
if (!key) { console.error('no key'); process.exit(1); }
const out = [];
for (let i = 0; i < ids.length; i += 50) {
  const p = new URLSearchParams({ part: 'contentDetails,status', id: ids.slice(i, i + 50).join(','), key });
  const r = await fetch(`https://www.googleapis.com/youtube/v3/videos?${p}`);
  if (!r.ok) { console.error('HTTP', r.status); process.exit(1); }
  const j = await r.json();
  for (const v of j.items ?? []) {
    const rr = v.contentDetails?.regionRestriction ?? null;
    out.push({ id: v.id, duration: v.contentDetails?.duration, embeddable: v.status?.embeddable, privacy: v.status?.privacyStatus,
      allowed: rr?.allowed ?? null, blocked: rr?.blocked ?? null });
  }
  const got = new Set((j.items ?? []).map((v) => v.id));
  for (const id of ids.slice(i, i + 50)) if (!got.has(id)) out.push({ id, missing: true });
}
fs.writeFileSync('ytregion.json', JSON.stringify(out, null, 1));
const restricted = out.filter((v) => v.allowed || v.blocked);
const caBlocked = out.filter((v) => (v.blocked && v.blocked.includes('CA')) || (v.allowed && !v.allowed.includes('CA')));
console.log('videos', out.length, 'missing', out.filter((v) => v.missing).length, 'with region rules', restricted.length, 'blocked in CA', caBlocked.length);
for (const v of restricted) console.log('RR', v.id, v.duration, 'allowed', (v.allowed ?? []).length, 'blocked', (v.blocked ?? []).length, 'CA', caBlocked.includes(v) ? 'BLOCKED' : 'ok');
const dur = (s) => { const m = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(s ?? ''); return m ? (+(m[1]??0))*86400+(+(m[2]??0))*3600+(+(m[3]??0))*60+(+(m[4]??0)) : 0; };
for (const v of out.filter((v) => dur(v.duration) > 3600)) console.log('LONG', v.id, v.duration);
