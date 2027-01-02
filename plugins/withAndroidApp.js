/**
 * Android-only native settings (Jan 2, 2027, Google Play launch). Nothing in
 * here runs for iOS: every mod below is an Android mod.
 *
 * - Launch screen: black with the film M. Without it Android showed Expo's
 *   white placeholder picture, because the expo-splash-screen plugin is
 *   listed in app.json without options. (Options there would also change the
 *   iPhone's launch screen, so the Android half is called from here.)
 * - Always dark: the app is black, so alerts and the navigation bar follow
 *   dark mode even on a phone set to light.
 * - launchMode singleTop: Google Play cancels a purchase when the buyer
 *   leaves to approve it in a bank app if the activity is singleTask
 *   (RevenueCat's React Native install guide).
 * - Large screens: from Android 16 tablets ignore portrait-only unless the
 *   app opts out, as iPhone and iPad stay portrait.
 */
const { withAndroidManifest, withMainApplication, AndroidConfig } = require('@expo/config-plugins');
const path = require('path');
// The package only exports its combined iOS + Android plugin, so the Android
// half is loaded by file path.
const { withAndroidSplashScreen } = require(path.join(
  path.dirname(require.resolve('expo-splash-screen/package.json')),
  'plugin/build/withAndroidSplashScreen'
));

const RESIZE_PROPERTY = 'android.window.PROPERTY_COMPAT_ALLOW_RESTRICTED_RESIZABILITY';
const NIGHT_LINE = 'AppCompatDelegate.setDefaultNightMode(AppCompatDelegate.MODE_NIGHT_YES)';

const withManifest = (config) =>
  withAndroidManifest(config, (c) => {
    const app = AndroidConfig.Manifest.getMainApplicationOrThrow(c.modResults);
    AndroidConfig.Manifest.getMainActivityOrThrow(c.modResults).$['android:launchMode'] = 'singleTop';
    app.property = [
      ...(app.property || []).filter((p) => p.$['android:name'] !== RESIZE_PROPERTY),
      { $: { 'android:name': RESIZE_PROPERTY, 'android:value': 'true' } },
    ];
    return c;
  });

const withAlwaysDark = (config) =>
  withMainApplication(config, (c) => {
    let src = c.modResults.contents;
    if (!src.includes(NIGHT_LINE)) {
      const anchor = 'super.onCreate()\n';
      if (!src.includes(anchor)) throw new Error('[withAndroidApp] MainApplication.onCreate not found');
      src = src
        .replace('import android.app.Application\n', 'import android.app.Application\nimport androidx.appcompat.app.AppCompatDelegate\n')
        .replace(anchor, `${anchor}    ${NIGHT_LINE}\n`);
    }
    c.modResults.contents = src;
    return c;
  });

module.exports = (config, { splash } = {}) => {
  config = withManifest(config);
  config = withAlwaysDark(config);
  return splash ? withAndroidSplashScreen(config, splash) : config;
};
