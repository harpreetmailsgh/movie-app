// Read-only: for the TestFlight test videos, asks the YouTube Data API
// (free quota, about 2 units in all) for each video's channel logo and
// spoken language. The key comes from the YOUTUBEKEY secret and is never
// printed. Writes ytlogo.json and prints the results.
import { readFileSync, writeFileSync } from 'node:fs';
const key = process.env.YT_KEY;
if (!key) { console.log('no key'); process.exit(1); }
const src = readFileSync('src/lib/buzzFixture.ts', 'utf8');
const ids = [...src.matchAll(/\['[a-z_]+', '([A-Za-z0-9_-]{11})', '(?:short|long)'/g)].map((m) => m[1]);
console.log(`videos in the test list: ${ids.length}`);
async function api(path, params) {
  const u = new URL(`https://www.googleapis.com/youtube/v3/${path}`);
  for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
  u.searchParams.set('key', key);
  const r = await fetch(u);
  const j = await r.json();
  if (!r.ok) { console.log(`${path}: HTTP ${r.status} ${j?.error?.message ?? ''}`.replaceAll(key, '***')); process.exit(1); }
  return j;
}
const vids = await api('videos', { part: 'snippet', id: ids.join(','), maxResults: '50' });
const byVideo = {};
for (const it of vids.items ?? []) {
  byVideo[it.id] = { channelId: it.snippet.channelId, channel: it.snippet.channelTitle,
    lang: it.snippet.defaultAudioLanguage ?? it.snippet.defaultLanguage ?? '' };
}
const chIds = [...new Set(Object.values(byVideo).map((v) => v.channelId))];
const chs = await api('channels', { part: 'snippet', id: chIds.join(','), maxResults: '50' });
const logo = {};
for (const c of chs.items ?? []) logo[c.id] = c.snippet?.thumbnails?.default?.url ?? '';
const out = {};
for (const id of ids) {
  const v = byVideo[id];
  out[id] = v ? { logo: logo[v.channelId] ?? '', lang: v.lang, channel: v.channel } : { missing: true };
  console.log(`${id}  ${v ? `${v.lang || '-'}  ${v.channel}  ${logo[v.channelId] ?? ''}` : 'NOT FOUND'}`);
}
writeFileSync('ytlogo.json', JSON.stringify(out, null, 1));
