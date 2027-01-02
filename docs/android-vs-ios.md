# Android and iPhone: what is shared and what isn't

Checked against the code on January 2, 2027 (version 1.7.0).

## The same on both

- All screens and logic, the server (Supabase project `movie-app`), accounts,
  free limits, Discover, the AI scan queue and the share guide (each phone
  shows its own steps).
- App id `com.harpreetmails.moviedeck`, link scheme `movierecommender`,
  update channel `production` and `runtimeVersion` `1.7.0`. An over-the-air
  update for 1.7.0 reaches both, so test a change on both first.
- Sharing from YouTube ends on the same screen:
  `movierecommender://import?sharedUrl=...` (`src/app/import.tsx`).

## Android's own parts

| Part | Where | What it does |
|---|---|---|
| Launch screen | `plugins/withAndroidApp.js`, `assets/android-splash-logo.png` | Film M on black. `expo-splash-screen` has no options in `app.json` on purpose: options there would change the iPhone launch screen too |
| Always dark | `plugins/withAndroidApp.js` | Alerts and the navigation bar stay dark on a phone set to light (the keyboard is the phone's own and keeps its color) |
| `singleTop` | `plugins/withAndroidApp.js` | Google Play cancels a purchase if the buyer leaves to a bank app and the activity is `singleTask` |
| Tablets | `plugins/withAndroidApp.js` | Keeps portrait on Android 16 |
| Share target | `plugins/withAndroidShareTarget.js`, `plugins/android/ShareActivity.java` | Takes shared text, finds the link, reuses the open app. Text without a link shows "Only YouTube videos supported". It runs in its own short task, or a second share is dropped. Back after a share that opened the app goes to the Watchlist (`import.tsx`) |
| Permissions | `app.json` `blockedPermissions` | No storage, microphone or draw-over-apps permission |
| Notification icon | `assets/android-notification-icon.png` | White on transparent, as Android requires |
| Text recognition | `modules/frame-ocr` | ML Kit 16.0.1 or later: older ones fail Google Play's 16 KB page rule |
| Bottom sheets | `src/lib/sheetInset.ts` | Filter and genre sheets keep their last button above the navigation bar. iPhone spacing unchanged |
| Add Movie on small phones | `src/app/import.tsx` `stackFetch` | Under 400 wide (or with large text) Scan with AI goes under the link field |
| Back button | every `Modal` has `onRequestClose` | Back closes sheets. The first privacy sheet is the exception: it needs Continue |

iPhone only: Sign in with Apple, the share extension, App Store purchases.

## Still missing on Android

1. **Buying Pro.** Needs, in this order: the app uploaded to Play Console
   once, a payments profile, the 4 subscriptions in Play Console
   (`smm_pro_monthly_early`, `smm_pro_yearly_early`, `smm_pro_monthly`,
   `smm_pro_yearly`, each with one base plan), a Play Store app in the
   RevenueCat project with Google service credentials, the products attached
   to entitlement `pro` and offerings `early` and `regular`, then
   RevenueCat's public Google key in the GitHub secret
   `EXPO_PUBLIC_REVENUECAT_ANDROID_KEY` and a new build. The app is ready:
   it compares Google's `product:base-plan` names by the product part, and
   the server reads subscriptions from any store.
   Over-the-air updates read the same secret (`expo-update.yml`).
2. **Notifications.** Needs a Firebase Android app for
   `com.harpreetmails.moviedeck`, its `google-services.json` in the GitHub
   secret `GOOGLE_SERVICES_JSON`, the FCM V1 service account key uploaded at
   expo.dev (Credentials > Android), and a new build.

## Building

Actions > "EAS Android Build" > Run workflow, or a commit to `master` with
`[build-android]` (makes the test `.apk`).

- `production`: signed `.aab` for Google Play. Raise `android.versionCode`
  in `app.json` before every upload after the first.
- `preview`: `.apk` to install directly on a phone.

The signing key is kept by Expo (made with the first build). Google Play
adds its own on top (Play App Signing).

## Testing

Branch `test/android-launch` (never merged) builds on GitHub runners without
Expo credits and runs the Maestro flows in `maestro-android/` on phones with
Android 9, 15 and 16 and a tablet. Test accounts are marked `test_run`.
