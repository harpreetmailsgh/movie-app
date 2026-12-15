import type { BuzzGenre, BuzzMovie, BuzzVideo } from './buzz';

/**
 * Test data for Buzz Around, used only by test builds made with
 * EXPO_PUBLIC_BUZZ_FIXTURE=1 (the Android emulator workflow sets it; store
 * builds never do). It stands in for the buzz_videos table before the
 * database changes are live.
 *
 * Each read after the first adds one more video at the top ("Test video
 * added after load 1", "... 2", ...), the way a video inserted on the
 * server after the app loaded would appear. The Maestro flow uses it to
 * prove the feed is read again on tab reopen, on return to the foreground
 * and on pull-to-refresh.
 */

export function isBuzzFixture(): boolean {
  const v = process.env.EXPO_PUBLIC_BUZZ_FIXTURE;
  return v === '1' || v === 'real';
}

/**
 * EXPO_PUBLIC_BUZZ_FIXTURE=real (TestFlight test channel only): real public
 * YouTube top-movie videos instead of the made-up ones, so the feed looks the
 * way it will with live data. Each was checked with YouTube's public oEmbed
 * (public and embeddable) on Dec 15, 2026. Their movie lists are left empty,
 * because reading a video's description needs the YouTube API key, so "Save
 * all" falls back to the app's usual import of that video. Channel logos also
 * need the key, so the letter circle shows. No "added after load" cards here.
 * English only: the one Hindi-dubbed video found is left out.
 */
function isRealFixture(): boolean {
  return process.env.EXPO_PUBLIC_BUZZ_FIXTURE === 'real';
}

type RealRow = [BuzzGenre, string, 'short' | 'long', string, string, string, boolean?];
// [genre, YouTube id, format, title, channel name, channel url, handpicked]
const REAL: RealRow[] = [
  ['romance', 'YQwUBHXJyYk', 'short', '5 Must-Watch Movies for Couples', 'TinyFrameTales', 'https://www.youtube.com/@TinyFrameTales', true],
  ['psych_thriller', 'zkRFmpwUy4c', 'short', '10 Essential Psychological Thrillers 🎥😧', 'IMDb', 'https://www.youtube.com/@imdb', true],
  ['horror', 'xKSZb1vpWeg', 'short', "Top 5 Horror Movies Of 2026 You Can't Miss 🎬", 'TenFold', 'https://www.youtube.com/@TenFoldshort', true],
  ['horror', 'sZomDK_DhVY', 'short', 'Top 5 Best Horror Movies of 2026 So Far 😱', 'ROOKIE DOX', 'https://www.youtube.com/@rookiedox'],
  ['horror', 'jHGfiRt_EqM', 'short', 'Must Watch 5 Horror Movies🎞️🎬', 'Lefty', 'https://www.youtube.com/@Lefty113'],
  ['horror', 'c7GIglFBeF4', 'short', 'Top 5 Most Scariest Horror Films ☠️', 'Profounder', 'https://www.youtube.com/@Profounder5'],
  ['horror', 'GTyorhbjigI', 'long', 'Top 5 Must-Watch Horror Movies That Will Keep You Up All Night! 🎃👻', 'Epic Edits', 'https://www.youtube.com/@ibnurhossainayon2152'],
  ['comedy', '-3YV9nsdslo', 'short', 'TOP 10 BEST COMEDY MOVIES OF ALL TIME', 'FaizFlicks', 'https://www.youtube.com/@Faizflicks'],
  ['comedy', '_IpZ7yxE6kI', 'short', '3 Hilarious Comedy Movies You MUST Watch This Weekend!', 'anime slayer reviews', 'https://www.youtube.com/@asreviews10'],
  ['comedy', 'W8aUSwp_oYI', 'long', 'Top 10 Comedy Movies Of All Time', 'More Top 10', 'https://www.youtube.com/@MoreTop10'],
  ['comedy', '1tVGDNLK4OU', 'long', 'Top 10 Funniest Comedy Movies (Ranked!)', 'SPIDY FF', 'https://www.youtube.com/@SPIDYFF-97'],
  ['action', 'Mgt6A1TsI78', 'short', 'Top 10 Best Action Movies of All Time (2026 Update) 🤯🔥', 'Movies Lobby', 'https://www.youtube.com/@Movieslobby-y6d'],
  ['action', 'bhhBXtW99IM', 'short', 'Top 10 best action movies 2026', 'Film Shorts 15', 'https://www.youtube.com/@Filmshorts-2M'],
  ['action', 'Ca6W4QGW1qU', 'short', "Top 5 Action Movies You Can't Miss in 2025!", 'Cnext', 'https://www.youtube.com/@cnext'],
  ['action', 'bMQXgObsG7Y', 'long', 'The 10 Best Action Movies of All Time', 'CinePrime English', 'https://www.youtube.com/@CinePrimeEnglish'],
  ['action', 'hYLpibtc4Go', 'long', 'Top 10 Action Movies That Will Blow Your Mind', 'Movie Rush', 'https://www.youtube.com/@MovieRushey'],
  ['romance', 'trm-ZW8U_l4', 'short', '5 Best Romantic Movies That Will Make You Fall in Love ❤️', '4th Cross Films', 'https://www.youtube.com/@4thcrossfilms'],
  ['romance', 'VAtimfaH7Vc', 'short', '💖 Must-Watch Romance Movies You Shouldn’t Miss!', 'Moviate', 'https://www.youtube.com/@movieate8'],
  ['romance', 'jQaXWWnfhSY', 'long', 'Top 10 Romantic Movies of All Time', 'Vintage Film Vault', 'https://www.youtube.com/@VintageFilmVault'],
  ['romance', 'U2N-cbSkXx4', 'long', 'Top 10 Romantic Movies You Must Watch', 'CopyTube', 'https://www.youtube.com/@CopyTube007'],
  ['psych_thriller', 'I5n8BG8bk5Y', 'long', '10 Most Psychological Thriller Movies of All Time', 'Spoiler FHD', 'https://www.youtube.com/@SpoilerFHD'],
  ['psych_thriller', 'ohjRdP6oylk', 'long', 'Top 10 Best Psychological Thriller Movies All Time', 'Movie Time', 'https://www.youtube.com/@MovieTime-el9ul'],
  ['psych_thriller', '5vc82i37tcU', 'long', '10 Psychological Thrillers You Need To Watch', 'Your Next Watch', 'https://www.youtube.com/@yournextwatchtv'],
  ['scifi', 'NQV3SHVFJxc', 'short', 'Top 5 Sci-Fi Movies That’ll Make You Doubt Everything 💭👁️', 'The Screen Diary', 'https://www.youtube.com/@TheScreenDiary-t4j'],
  ['scifi', 'CoretW2Dvvo', 'short', 'Top 5 Best Science Fiction Movies You Must Watch 🚀', 'TOP MOVIE', 'https://www.youtube.com/@TOPMOVIEI'],
  ['scifi', 'E-vnPD08Gjw', 'short', 'Top Sci-Fi Movies You Need to Watch', 'Alchetron', 'https://www.youtube.com/@Alchetron'],
  ['scifi', 'apZDoc_wr58', 'short', 'Top 10 Sci-Fi Movies You Must Watch Before You Die! 🚀', 'Movietime', 'https://www.youtube.com/@MovieWorld-w4t'],
  ['scifi', 'l-ziSvqQSFs', 'long', 'Top 10 Science Fiction Movies', 'Fantasy for the Ages', 'https://www.youtube.com/@FantasyfortheAges'],
  ['scifi', 'C8xAuN_nHNc', 'long', 'Top 10 Science Fiction Films of All Time', 'CineFix', 'https://www.youtube.com/@CineFix'],
];

function realList(): BuzzVideo[] {
  const now = Date.now();
  let hp = 0;
  return REAL.map(([genre, ytId, format, title, channelName, channelUrl, handpicked], i) => ({
    id: `real-${ytId}`,
    youtubeId: ytId,
    youtubeUrl: format === 'short' ? `https://www.youtube.com/shorts/${ytId}` : `https://www.youtube.com/watch?v=${ytId}`,
    format,
    genre,
    title,
    channelName,
    channelUrl,
    channelLogoUrl: '',
    thumbnailUrl: `https://i.ytimg.com/vi/${ytId}/hqdefault.jpg`,
    postedAt: null,
    // Handpicked: added 1-3 days ago. The rest: a couple are "New" (added this week).
    addedAt: new Date(now - (handpicked ? ++hp : i % 7 === 0 ? 2 : 12) * day).toISOString(),
    movies: [],
    score: REAL.length - i,
    handpicked: handpicked === true,
    language: 'en',
  }));
}


const M = (title: string, year: number, tmdbID: number, genres: string[]): BuzzMovie => ({
  title, year, tmdbID, genres, mediaType: 'movie', overview: '', posterPath: '', originalLanguage: 'English',
});

const HORROR = [
  M('The Conjuring', 2013, 138843, ['Horror']),
  M('Hereditary', 2018, 493922, ['Horror']),
  M('Get Out', 2017, 419430, ['Horror']),
  M('The Babadook', 2014, 242224, ['Horror']),
  M('It Follows', 2014, 270303, ['Horror']),
];
const COMEDY = [
  M('Superbad', 2007, 8363, ['Comedy']),
  M('The Grand Budapest Hotel', 2014, 120467, ['Comedy']),
  M('Game Night', 2018, 445571, ['Comedy']),
  M('Booksmart', 2019, 505600, ['Comedy']),
  M('The Nice Guys', 2016, 290250, ['Comedy']),
];
const ACTION = [
  M('Mad Max: Fury Road', 2015, 76341, ['Action']),
  M('John Wick', 2014, 245891, ['Action']),
  M('The Raid', 2011, 94329, ['Action']),
  M('Mission: Impossible - Fallout', 2018, 353081, ['Action']),
  M('Top Gun: Maverick', 2022, 361743, ['Action']),
];
const SCIFI = [
  M('Inception', 2010, 27205, ['Science Fiction']),
  M('Arrival', 2016, 329865, ['Science Fiction']),
  M('Interstellar', 2014, 157336, ['Science Fiction']),
  M('Ex Machina', 2015, 264660, ['Science Fiction']),
  M('Edge of Tomorrow', 2014, 137113, ['Science Fiction']),
];

const day = 86_400_000;
let n = 0;
function vid(
  genre: BuzzGenre, title: string, channel: string, format: 'short' | 'long',
  opts: { handpicked?: boolean; addedDaysAgo?: number; postedDaysAgo?: number; score?: number; movies?: BuzzMovie[] } = {},
): BuzzVideo {
  n++;
  const id = `fixture${String(n).padStart(4, '0')}`;
  const ytId = `fx${String(n).padStart(9, '0')}`;
  const now = Date.now();
  return {
    id,
    youtubeId: ytId,
    youtubeUrl: format === 'short' ? `https://www.youtube.com/shorts/${ytId}` : `https://www.youtube.com/watch?v=${ytId}`,
    format,
    genre,
    title,
    channelName: channel,
    channelUrl: `https://www.youtube.com/@${channel.replace(/\s+/g, '')}`,
    channelLogoUrl: '',
    thumbnailUrl: '',
    postedAt: new Date(now - (opts.postedDaysAgo ?? 40) * day).toISOString(),
    addedAt: new Date(now - (opts.addedDaysAgo ?? 12) * day).toISOString(),
    movies: opts.movies ?? [],
    score: opts.score ?? 3,
    handpicked: opts.handpicked === true,
    language: 'en',
  };
}

function baseList(): BuzzVideo[] {
  n = 0;
  return [
    vid('horror', '5 horror movies that ruined my sleep', 'Scare Shelf', 'short', { handpicked: true, addedDaysAgo: 1, movies: HORROR }),
    vid('horror', 'Underrated horror picks for tonight', 'Night Reels', 'short', { handpicked: true, addedDaysAgo: 4, movies: HORROR.slice(0, 3) }),
    vid('horror', 'Top 10 horror films of the decade', 'Scare Shelf', 'long', { score: 9, postedDaysAgo: 65, movies: HORROR }),
    vid('horror', 'Horror movies with the best twists', 'Scare Shelf', 'short', { score: 8, movies: HORROR }),
    vid('horror', 'Slow-burn horror you missed', 'Scare Shelf', 'short', { score: 7, movies: HORROR }),
    vid('horror', 'Horror that is actually scary', 'Fright Club', 'short', { score: 6, movies: HORROR }),
    vid('horror', 'Short horror list for beginners', 'Night Reels', 'short', { score: 5, movies: HORROR }),
    vid('comedy', 'Comedies that never get old', 'Laugh Track', 'short', { score: 8, addedDaysAgo: 2, movies: COMEDY }),
    vid('comedy', 'Best comedy movies ranked', 'Laugh Track', 'long', { score: 7, movies: COMEDY }),
    vid('comedy', 'Feel-good comedy picks', 'Couch Critic', 'short', { score: 6, movies: COMEDY }),
    vid('comedy', 'Funniest movies of all time', 'Couch Critic', 'short', { score: 5, movies: COMEDY }),
    vid('action', 'Action movies with perfect fights', 'Stunt Desk', 'short', { score: 8, movies: ACTION }),
    vid('action', 'Top action films ranked', 'Stunt Desk', 'short', { score: 7, movies: ACTION }),
    vid('psych_thriller', 'Psychological thrillers that mess with you', 'Mind Bend', 'long', { score: 6, movies: SCIFI.slice(0, 1).concat(HORROR.slice(1, 5)) }),
    vid('scifi', 'Sci-fi movies to watch next', 'Orbit Film', 'short', { score: 7, movies: SCIFI }),
    vid('scifi', 'Mind-blowing sci-fi picks', 'Orbit Film', 'short', { score: 6, movies: [] }),
  ];
}

let reads = 0;

/** One read of the test feed; every read after the first adds one more video. */
export async function fixtureBuzzVideos(): Promise<BuzzVideo[]> {
  await new Promise((r) => setTimeout(r, 300));
  if (isRealFixture()) return withAdminChanges(realList());
  reads++;
  const list = baseList();
  for (let i = 1; i < reads; i++) {
    list.unshift({
      ...vid('horror', `Test video added after load ${i}`, `Test Channel ${i}`, 'short', {
        handpicked: true, addedDaysAgo: 0, postedDaysAgo: 0, movies: HORROR.slice(0, 2),
      }),
      addedAt: new Date(Date.now() - (reads - i) * 1000).toISOString(),
    });
  }
  return withAdminChanges(list);
}

// Admin panel in test builds: adds and deletes change only this phone's test list.
const adminAdded: BuzzVideo[] = [];
const adminRemoved = new Set<string>();

function withAdminChanges(list: BuzzVideo[]): BuzzVideo[] {
  return [...adminAdded, ...list].filter((v) => !adminRemoved.has(v.id));
}

export function fixtureRemoveHandpicked(id: string): void {
  adminRemoved.add(id);
}

function youtubeIdOf(url: string): string | null {
  const m = url.trim().match(/(?:youtu\.be\/|youtube\.com\/(?:watch\?(?:.*&)?v=|shorts\/|embed\/|live\/))([A-Za-z0-9_-]{11})/);
  return m ? m[1] : null;
}

export async function fixtureAddHandpicked(
  url: string, genre: BuzzGenre,
): Promise<{ ok: true; id: string; title: string; movies: number } | { ok: false; error: string }> {
  const ytId = youtubeIdOf(url);
  if (!ytId) return { ok: false, error: 'bad_url' };
  const current = withAdminChanges(isRealFixture() ? realList() : baseList());
  if (current.some((v) => v.youtubeId === ytId)) return { ok: false, error: 'already_added' };
  if (current.filter((v) => v.handpicked && v.genre === genre).length >= 10) return { ok: false, error: 'handpicked_full' };
  let title = 'Test video';
  let channelName = 'Test channel';
  let channelUrl = '';
  if (isRealFixture()) {
    // YouTube's public oEmbed: title and channel, and whether it can play in the app.
    try {
      const r = await fetch(`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(`https://www.youtube.com/watch?v=${ytId}`)}`);
      if (r.status === 401 || r.status === 403) return { ok: false, error: 'not_embeddable' };
      if (!r.ok) return { ok: false, error: 'bad_url' };
      const j = (await r.json()) as { title?: string; author_name?: string; author_url?: string };
      title = j.title ?? title;
      channelName = j.author_name ?? channelName;
      channelUrl = j.author_url ?? '';
    } catch {
      return { ok: false, error: 'save_failed' };
    }
  }
  const short = /\/shorts\//.test(url);
  adminAdded.unshift({
    id: `added-${ytId}`,
    youtubeId: ytId,
    youtubeUrl: short ? `https://www.youtube.com/shorts/${ytId}` : `https://www.youtube.com/watch?v=${ytId}`,
    format: short ? 'short' : 'long',
    genre,
    title,
    channelName,
    channelUrl,
    channelLogoUrl: '',
    thumbnailUrl: `https://i.ytimg.com/vi/${ytId}/hqdefault.jpg`,
    postedAt: null,
    addedAt: new Date().toISOString(),
    movies: [],
    score: 0,
    handpicked: true,
    language: 'en',
  });
  return { ok: true, id: `added-${ytId}`, title, movies: 0 };
}
