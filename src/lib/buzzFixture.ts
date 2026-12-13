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
  return process.env.EXPO_PUBLIC_BUZZ_FIXTURE === '1';
}

/** Shows the admin share card in a fixture build without signing in. */
export function isBuzzFixtureAdmin(): boolean {
  return isBuzzFixture() && process.env.EXPO_PUBLIC_BUZZ_FIXTURE_ADMIN === '1';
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
    thumbnailUrl: '',
    postedAt: new Date(now - (opts.postedDaysAgo ?? 40) * day).toISOString(),
    addedAt: new Date(now - (opts.addedDaysAgo ?? 12) * day).toISOString(),
    movies: opts.movies ?? [],
    score: opts.score ?? 3,
    handpicked: opts.handpicked === true,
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
  reads++;
  await new Promise((r) => setTimeout(r, 300));
  const list = baseList();
  for (let i = 1; i < reads; i++) {
    list.unshift({
      ...vid('horror', `Test video added after load ${i}`, `Test Channel ${i}`, 'short', {
        handpicked: true, addedDaysAgo: 0, postedDaysAgo: 0, movies: HORROR.slice(0, 2),
      }),
      addedAt: new Date(Date.now() - (reads - i) * 1000).toISOString(),
    });
  }
  return list;
}
