// Read-only: searches YouTube (Data API, free quota: 100 units per search)
// for time travel movie list videos to use as TestFlight test data, and
// prints id, format guess, language, embeddable, channel, logo, title.
// The key comes from the YOUTUBEKEY secret and is never printed.
const key = process.env.YT_KEY;
if (!key) { console.log('no key'); process.exit(1); }
async function api(path, params) {
  const u = new URL(`https://www.googleapis.com/youtube/v3/${path}`);
  for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
  u.searchParams.set('key', key);
  const r = await fetch(u);
  const j = await r.json();
  if (!r.ok) { console.log(`${path}: HTTP ${r.status} ${String(j?.error?.message ?? '').replaceAll(key, '***')}`); process.exit(1); }
  return j;
}
const queries = (process.env.Q ?? 'top time travel movies|time travel movies you must watch #shorts').split('|');
const ids = new Set();
for (const q of queries) {
  const s = await api('search', { part: 'snippet', q, type: 'video', maxResults: '15', relevanceLanguage: 'en', safeSearch: 'strict' });
  for (const it of s.items ?? []) ids.add(it.id.videoId);
}
const v = await api('videos', { part: 'snippet,contentDetails,status,statistics', id: [...ids].join(','), maxResults: '50' });
const chIds = [...new Set((v.items ?? []).map((x) => x.snippet.channelId))];
const ch = await api('channels', { part: 'snippet,statistics', id: chIds.join(','), maxResults: '50' });
const chMap = new Map((ch.items ?? []).map((c) => [c.id, c]));
for (const x of v.items ?? []) {
  const d = x.contentDetails.duration; const m = d.match(/PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?/) ?? [];
  const secs = (+m[1] || 0) * 3600 + (+m[2] || 0) * 60 + (+m[3] || 0);
  const c = chMap.get(x.snippet.channelId);
  console.log(['ROW', x.id, secs <= 180 ? 'short' : 'long', secs, x.snippet.defaultAudioLanguage ?? x.snippet.defaultLanguage ?? '-',
    x.status.embeddable, x.statistics.viewCount, c?.statistics?.subscriberCount ?? '?', x.snippet.channelTitle,
    `https://www.youtube.com/${c?.snippet?.customUrl ?? 'channel/' + x.snippet.channelId}`, c?.snippet?.thumbnails?.default?.url ?? '', x.snippet.title].join(' | '));
}
