// Read-only: YouTube's public oEmbed for each chosen video. 200 means public
// and embeddable; 401 means the owner turned embedding off; 404 means gone.
const IDS = {
  horror: ['aoGK2ByNCDM', 'xKSZb1vpWeg', 'sZomDK_DhVY', 'jHGfiRt_EqM', 'c7GIglFBeF4', 'GTyorhbjigI'],
  comedy: ['-3YV9nsdslo', '_IpZ7yxE6kI', 'W8aUSwp_oYI', 'R9DSamkQKeY', '1tVGDNLK4OU'],
  action: ['Mgt6A1TsI78', 'bhhBXtW99IM', 'Y93a-f8WnLQ', 'Ca6W4QGW1qU', 'bMQXgObsG7Y', 'hYLpibtc4Go'],
  romance: ['YQwUBHXJyYk', 'trm-ZW8U_l4', 'VAtimfaH7Vc', 'jQaXWWnfhSY', 'U2N-cbSkXx4'],
  psych_thriller: ['zkRFmpwUy4c', 'I5n8BG8bk5Y', 'ohjRdP6oylk', '5vc82i37tcU'],
  scifi: ['NQV3SHVFJxc', 'CoretW2Dvvo', 'E-vnPD08Gjw', 'apZDoc_wr58', 'l-ziSvqQSFs', 'C8xAuN_nHNc'],
};
for (const [g, ids] of Object.entries(IDS)) for (const id of ids) {
  const r = await fetch(`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent('https://www.youtube.com/watch?v=' + id)}`);
  let j = {}; try { j = await r.json(); } catch {}
  console.log('OE ' + JSON.stringify({ g, id, status: r.status, title: j.title, author: j.author_name, authorUrl: j.author_url, w: j.width, h: j.height, thumb: j.thumbnail_url }));
  await new Promise((s) => setTimeout(s, 300));
}
