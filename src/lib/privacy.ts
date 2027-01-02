// Privacy policy content — the single source for the first-launch sheet
// summary and the full policy screen (src/app/privacy.tsx). The standalone
// web page (docs/privacy-policy.html in the repo) carries the same text for
// the App Store Connect and Google Play privacy-policy URL. Keep all three in step.

export const PRIVACY_LAST_UPDATED = 'January 2, 2027';

export interface PrivacySection {
  title: string;
  body: string;
}

// Dec 29: the Dec 27 draft for Pro, Discover and AI scans (Claude Doc
// "Save My Movie privacy policy (draft update)").
export const PRIVACY_SECTIONS: PrivacySection[] = [
  {
    title: 'What Save My Movie saves',
    body: "The movies and shows you add: title, year, whether each one is a movie or a TV show, genres, description, poster, whether it is on your Watchlist or in Seen, your notes, the video link it came from, and the date you added it. They are stored on your phone, and a copy is sent to our servers under a random anonymous ID a short time after you make a change. That copy lets our servers add movies found while the app is closed, and lets your list follow you if you sign in on another device. Your preferences stay on your phone only. If you send feedback from Settings, we store your message on our servers with the app version and the date, and your account ID if you are signed in. We also count how many AI scans you use each month and how many movies are on your Watchlist, so the app can apply the free plan’s limits.",
  },
  {
    title: 'Where it is stored',
    body: "On your phone, and backed up to our cloud database (Supabase) under a random anonymous identifier, so your list can be restored and synced. Movie information, posters and ratings come from TMDB and Cinemeta; no personal data is sent to them.",
  },
  {
    title: 'Signing in is optional',
    body: "The app works without an account. It creates an anonymous account automatically (no name, no email) so the backup has something to attach to. Sign in with Apple or Google is optional and only links that backup to you, so you can restore your list on a new phone. We collect no email address while you use the app anonymously. If you sign in with Google, we store the email address from your Google account. If you sign in with Apple, you can choose to hide your email, and we do not store your name.",
  },
  {
    title: 'Videos you share and AI scans',
    body: "When you paste or share a YouTube link, or tap Save all in Discover, the link is sent to our servers to find the movies in it. To do this we use AI: the link may be sent to Google’s Gemini AI service, which looks at the video and returns the movie titles. Only the video link and our request are sent to Google, never your name, email or watchlist. Under Google’s terms for the free Gemini service, Google may use what is sent to it to improve its products. We keep the link on our servers after processing, and we keep the list of movies found in each video so the same video doesn’t need to be scanned again. We do not store the video itself.",
  },
  {
    title: 'Discover',
    body: "When you save movies from a Discover video or play one, we record that it happened (the video, your anonymous ID, the type of action and the date). We use these counts to rank which videos to show everyone. They are never shown to other users.",
  },
  {
    title: 'How the app is used',
    body: "To understand how the app is doing and fix problems, we keep a small record of these events under your anonymous ID: the date you first opened the app, the days you open it (date only), when the Pro screen is shown, what led to it and whether you closed it or bought Pro, AI scans that worked or failed, and whether you added a video by sharing, pasting or Save all. We also save whether you use the iPhone or the Android version of the app. We keep this on our own servers only. It is never sold or shared with advertisers, and we use no third-party analytics.",
  },
  {
    title: 'Pro subscriptions',
    body: "If you buy Pro, Apple (or Google Play on Android) handles the payment. We never see your card or bank details. We use RevenueCat, a subscription service, to check whether you have Pro. RevenueCat receives your anonymous app ID, your purchase history (which plan, price, dates, and renewal or cancellation) and basic device information such as the app version and country. If the app owner gives you Pro for free, we store that you have Pro, until when, and the email address it was given to.",
  },
  {
    title: 'What we don’t do',
    body: "We don’t sell your personal information or share your watchlist data. The app has no ads and does no advertising or cross-app tracking. Apart from the Discover counts and usage events above, it records nothing about what you tap, and sends no marketing emails. The only other usage data it sends is for fixing failed lookups: if a movie search fails because the app’s key isn’t accepted, it sends only the service name, the error code and the app version. It does send push notifications: your device’s push token is used to tell you when your videos finish processing, for a weekly Trending notification, and for news about Pro, such as when your early-price offer is about to end. Your push token goes to Expo’s servers, which deliver the notifications. You can turn notifications off any time in your device settings. We collect no precise location, photos or contacts. To show the right country’s Trending list, the app asks ipinfo.io for your country, based on your internet connection, at most once a week. The country is saved on your phone only.",
  },
  {
    title: 'Your choices',
    body: "You can remove any movie, clear your Watchlist or Seen list in Settings, and sign out at any time. Deleting a movie in the app also removes it from our servers. Deleting the app removes the copy on your phone but leaves the server copy behind; if you never signed in, it is no longer linked to you. You can delete your account and all its data in the app: Settings, then Delete account & data. It deletes your watchlist, feedback, queued videos, Discover activity, usage events, scan counts and push token from our servers right away. Deleting your account does not cancel a Pro subscription; cancel it first, in your iPhone’s subscription settings or in Google Play on Android.",
  },
  {
    title: 'Children',
    body: "Save My Movie is not directed at children under 13, and we do not knowingly collect personal information from them.",
  },
  {
    title: 'Changes to this policy',
    body: "If this policy changes, the new version will appear here and in the app with a new date above. Continuing to use the app after a change means the updated policy applies.",
  },
  {
    title: 'Contact',
    body: "Questions about your privacy: email aitbconsulting@gmail.com, or use Send feedback in Settings.",
  },
];
