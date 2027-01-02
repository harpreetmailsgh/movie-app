import { Platform } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import Constants from 'expo-constants';
import { router } from 'expo-router';
import * as Notifications from 'expo-notifications';
import { getSupabase } from './supabase';
import { requestPaywall, requestProRefresh } from './paywallBus';

const TOKEN_KEY = 'movieapp.pushToken.v1';

/** In-memory cache; undefined until the first attempt. */
let cachedToken: string | null | undefined;
let listenersSetUp = false;

export interface QueueIdentity {
  userId: string | null;
  pushToken: string | null;
}

let queueIdentity: QueueIdentity = { userId: null, pushToken: null };

/** Module-level setter consumed by the queue.ts Supabase mirror. */
export function setQueueIdentity(id: QueueIdentity): void {
  queueIdentity = id;
}

/** Read the identity set by setQueueIdentity (defaults to nulls). */
export function getQueueIdentity(): QueueIdentity {
  return queueIdentity;
}

/**
 * One launch's registered user+token pair; once set, repeat calls for the
 * same pair are no-ops, so the token is upserted once per launch.
 */
let registeredKey: string | null = null;

/**
 * Upserts the Expo push token to the Supabase `push_tokens` table so the
 * server can push to this device. No-op when the token is absent
 * (permission denied), Supabase isn't configured, or there's no user id
 * yet (the anonymous session is still resolving — the caller retries when
 * the session lands). Never throws; a failed registration must never break
 * launch. RLS mirrors fetch_queue: one row per token, owned by its user.
 */
export async function registerPushToken(
  userId: string | null,
  pushToken: string | null,
): Promise<void> {
  if (!pushToken || !userId) return;
  const key = `${userId}|${pushToken}`;
  if (registeredKey === key) return;
  try {
    const sb = getSupabase();
    if (!sb) return;
    const { error } = await sb.from('push_tokens').upsert(
      {
        user_id: userId,
        token: pushToken,
        platform: Platform.OS,
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'token' },
    );
    if (!error) registeredKey = key;
  } catch {
    // best-effort: registration failure is silent by design
  }
}

/**
 * Android needs Firebase (google-services.json) built into the app before a
 * phone can get a push token. app.config.js sets this flag when the file was
 * there at build time. Without it the app doesn't ask for notifications it
 * could never show. iPhone doesn't use it.
 */
const ANDROID_PUSH_READY = Constants.expoConfig?.extra?.androidPush === true;

/**
 * Android 13+ shows the "Allow notifications?" question only once the app has
 * a notification channel, so the channel comes before the permission request.
 */
async function ensureAndroidChannel(): Promise<void> {
  if (Platform.OS !== 'android') return;
  try {
    await Notifications.setNotificationChannelAsync('default', {
      name: 'Movies and news',
      importance: Notifications.AndroidImportance.DEFAULT,
    });
  } catch {
    // channel setup is best-effort
  }
}

/**
 * Returns the Expo push token, or null when permissions are denied or
 * anything else fails. Never throws, never nags — asks once via
 * requestPermissionsAsync and bows out quietly on denial.
 */
export async function getPushToken(): Promise<string | null> {
  if (cachedToken !== undefined) return cachedToken;
  if (Platform.OS === 'android' && !ANDROID_PUSH_READY) {
    cachedToken = null;
    return null;
  }
  try {
    await ensureAndroidChannel();
    const stored = await AsyncStorage.getItem(TOKEN_KEY);
    if (stored) {
      cachedToken = stored;
      return stored;
    }
    const existing = await Notifications.getPermissionsAsync();
    const status =
      existing.status === 'granted'
        ? 'granted'
        : (await Notifications.requestPermissionsAsync()).status;
    if (status !== 'granted') {
      cachedToken = null;
      return null;
    }
    // projectId is undefined in dev builds — pass through as-is.
    const projectId: string | undefined =
      Constants.expoConfig?.extra?.eas?.projectId;
    const token = await Notifications.getExpoPushTokenAsync({ projectId });
    const value = token?.data ?? null;
    cachedToken = value;
    if (value) await AsyncStorage.setItem(TOKEN_KEY, value);
    return value;
  } catch {
    cachedToken = null;
    return null;
  }
}

/**
 * One-time push setup: foreground handler and tap-to-open behaviour (the
 * Android channel is made in getPushToken). Idempotent — safe to call repeatedly.
 */
export function setupPushListeners(): void {
  if (listenersSetUp) return;
  listenersSetUp = true;
  Notifications.setNotificationHandler({
    handleNotification: async () => ({
      shouldShowBanner: true,
      shouldShowList: true,
      shouldPlaySound: false,
      shouldSetBadge: false,
    }),
  });
  // Tap a notification → open the screen its data names: 'discover' (Buzz
  // Around pushes) opens the Discover tab on Buzz Around; 'trending' (the
  // weekly Trending push) opens Discover on its Trending side, since
  // Trending now lives inside Discover; anything else (queue pushes send
  // 'watchlist', older pushes send nothing) opens the Watchlist tab;
  // 'paywall' (Pro pushes) opens Settings with the Pro paywall on top;
  // 'pro' (free Pro given) opens Settings and reloads the plan.
  Notifications.addNotificationResponseReceivedListener((response) => {
    const screen = response?.notification?.request?.content?.data?.screen;
    if (screen === 'pro') {
      // Pro given free from the admin screen: Settings shows the new plan.
      router.replace('/(tabs)/settings');
      requestProRefresh();
    } else if (screen === 'paywall') {
      // Save My Movie Pro pushes (launch day, early price ending soon).
      router.replace('/(tabs)/settings');
      requestPaywall();
    } else if (screen === 'trending') {
      router.replace('/(tabs)/discover?view=trending');
    } else if (screen === 'discover') {
      router.replace('/(tabs)/discover');
    } else {
      router.replace('/(tabs)');
    }
  });
}
