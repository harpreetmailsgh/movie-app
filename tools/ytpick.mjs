// Read-only: finds real public YouTube videos of top-movie lists per genre,
// reading YouTube's public search and watch pages (no API key). Writes
// ytpick.json with title, channel, channel logo, date, length, whether the
// owner allows embedding, and the description (to read the movie list).
import fs from 'node:fs';
const UA = { 'user-agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124 Safari/537.36', 'accept-language': 'en-US,en;q=0.9', cookie: 'CONSENT=YES+1' };
const G = {
  horror: ['top horror movies list', 'best horror movies shorts'],
  comedy: ['top comedy movies list', 'best comedy movies shorts'],
  action: ['top action movies list', 'best action movies shorts'],
  romance: ['top romance movies list', 'best romantic movies shorts'],
  psych_thriller: ['best psychological thriller movies list', 'psychological thriller movies shorts'],
  scifi: ['best sci-fi movies list', 'best sci fi movies shorts'],
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function jsonAfter(html, marker) {
  const i = html.indexOf(marker); if (i < 0) return null;
  let j = html.indexOf('{', i), depth = 0, inStr = false, esc = false;
  for (let k = j; k < html.length; k++) {
    const c = html[k];
    if (inStr) { if (esc) esc = false; else if (c === '\\') esc = true; else if (c === '"') inStr = false; continue; }
    if (c === '"') inStr = true; else if (c === '{') depth++; else if (c === '}') { depth--; if (depth === 0) { try { return JSON.parse(html.slice(j, k + 1)); } catch { return null; } } }
  }
  return null;
}
function collectIds(o, out) {
  if (!o || typeof o !== 'object') return;
  if (o.videoRenderer?.videoId) out.push({ id: o.videoRenderer.videoId, kind: 'long' });
  if (o.reelItemRenderer?.videoId) out.push({ id: o.reelItemRenderer.videoId, kind: 'short' });
  const sv = o.shortsLockupViewModel?.onTap?.innertubeCommand?.reelWatchEndpoint?.videoId;
  if (sv) out.push({ id: sv, kind: 'short' });
  for (const v of Object.values(o)) collectIds(v, out);
}
async function search(q, shorts) {
  const url = `https://www.youtube.com/results?search_query=${encodeURIComponent(q)}${shorts ? '&sp=EgIYAQ%253D%253D' : ''}`;
  const html = await (await fetch(url, { headers: UA })).text();
  const data = jsonAfter(html, 'var ytInitialData'); const ids = []; collectIds(data, ids);
  const seen = new Set(); return ids.filter((x) => !seen.has(x.id) && seen.add(x.id));
}
function findOwner(o) {
  if (!o || typeof o !== 'object') return null;
  if (o.videoOwnerRenderer) return o.videoOwnerRenderer;
  for (const v of Object.values(o)) { const r = findOwner(v); if (r) return r; }
  return null;
}
async function watch(id) {
  const html = await (await fetch(`https://www.youtube.com/watch?v=${id}`, { headers: UA })).text();
  const p = jsonAfter(html, 'var ytInitialPlayerResponse');
  const d = jsonAfter(html, 'var ytInitialData');
  if (!p?.videoDetails) return null;
  const vd = p.videoDetails, mf = p.microformat?.playerMicroformatRenderer ?? {};
  const owner = findOwner(d);
  const thumbs = owner?.thumbnail?.thumbnails ?? [];
  return {
    id, title: vd.title, channelName: vd.author, channelId: vd.channelId,
    channelLogo: (thumbs[0]?.url ?? '').replace(/^\/\//, 'https://'),
    seconds: Number(vd.lengthSeconds || 0), views: Number(vd.viewCount || 0),
    publishDate: mf.publishDate ?? mf.uploadDate ?? null,
    embeddable: p.playabilityStatus?.playableInEmbed === true, playable: p.playabilityStatus?.status,
    familySafe: mf.isFamilySafe, live: vd.isLiveContent === true,
    description: (vd.shortDescription ?? '').slice(0, 1500),
  };
}
const IDS = {
  horror: ['aoGK2ByNCDM', 'xKSZb1vpWeg', 'sZomDK_DhVY', 'jHGfiRt_EqM', 'c7GIglFBeF4', 'GTyorhbjigI'],
  comedy: ['-3YV9nsdslo', '_IpZ7yxE6kI', 'W8aUSwp_oYI', 'R9DSamkQKeY', '1tVGDNLK4OU'],
  action: ['Mgt6A1TsI78', 'bhhBXtW99IM', 'Y93a-f8WnLQ', 'Ca6W4QGW1qU', 'bMQXgObsG7Y', 'hYLpibtc4Go'],
  romance: ['YQwUBHXJyYk', 'trm-ZW8U_l4', 'VAtimfaH7Vc', 'jQaXWWnfhSY', 'U2N-cbSkXx4'],
  psych_thriller: ['zkRFmpwUy4c', 'I5n8BG8bk5Y', 'ohjRdP6oylk', '5vc82i37tcU'],
  scifi: ['NQV3SHVFJxc', 'CoretW2Dvvo', 'E-vnPD08Gjw', 'apZDoc_wr58', 'l-ziSvqQSFs', 'C8xAuN_nHNc'],
};
async function isShort(id) {
  try { const r = await fetch(`https://www.youtube.com/shorts/${id}`, { method: 'HEAD', redirect: 'manual', headers: UA }); return r.status === 200; } catch { return null; }
}
for (const [g, ids] of Object.entries(process.env.YT_WATCH ? IDS : {})) {
  for (const id of ids) {
    try {
      const w = await watch(id);
      if (!w) { console.log('NOPE', g, id); continue; }
      w.short = await isShort(id);
      console.log('VID ' + JSON.stringify({ g, ...w }));
    } catch (e) { console.log('FAIL', g, id, String(e).slice(0, 80)); }
    await sleep(500);
  }
}
