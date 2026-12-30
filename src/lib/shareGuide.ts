import { Linking, Platform } from 'react-native';

/**
 * The practice Short behind "Try it now" in the YouTube share guide
 * (Harpreet's pick, Dec 30: "Top 5 BEST Supernatural Horror Movies That Will
 * TERRIFY You!"). It never uses an AI scan: the server knows the same id
 * (is_practice_video in supabase/migrations/practice_scan.sql), so change
 * both together, with the pictures in assets/guide and GUIDE_MOVIES.
 */
export const PRACTICE_YOUTUBE_ID = 'q6FOuBJ1wKI';

/** What the app's AI scan finds in it (checked Dec 30). */
export const GUIDE_MOVIES = [
  { title: 'The Exorcist', year: '1973', tint: '#601e1e' },
  { title: 'Insidious', year: '2010', tint: '#26305c' },
  { title: 'Sinister', year: '2012', tint: '#4a3c2e' },
  { title: 'Hereditary', year: '2018', tint: '#6c421c' },
  { title: 'The Conjuring', year: '2013', tint: '#284a46' },
];

/** The guide follows the phone it runs on: iPhone steps or Android steps. */
export const GUIDE_OS: 'ios' | 'android' = Platform.OS === 'android' ? 'android' : 'ios';

/** Opens the practice Short: the YouTube app when installed, else the browser. */
export function openPracticeShort(): void {
  Linking.openURL(`https://www.youtube.com/shorts/${PRACTICE_YOUTUBE_ID}`).catch(() => {});
}
