/**
 * Save My Movie Pro (plan: Claude Doc "Save My Movie paywall and freemium
 * plan", approved Dec 26–27, 2026).
 *
 * - Free: 7 AI scans a month (first month prorated), videos up to 5 min,
 *   watchlist up to 25 movies. Pro: 30 AI scans a month (fair-use cap),
 *   videos up to 10 min, no watchlist limit, scans first in the queue.
 * - One AI scan = one YouTube video the user adds movies from (paste,
 *   share or Discover Save all), whether or not Gemini runs. A video that
 *   adds no movies doesn't count; the same video twice in a month counts
 *   once. Counts reset on the 1st (Toronto time).
 * - The server owns the numbers (supabase/migrations/pro.sql, function
 *   `pro`). When the server can't be reached, or before the Pro migration
 *   is applied, the app falls back to the plan's defaults and lets scans
 *   through, so an outage never blocks saving movies.
 * - Purchases go through RevenueCat (react-native-purchases 11.x, which
 *   supports React Native 0.86). The RevenueCat user id is the Supabase
 *   user id, so Pro follows a signed-in account to other devices.
 *   Offerings: "early" ($2.99 / $26.99, for 3 months from the user's
 *   first open) and "regular" ($4.99 / $44.99). Entitlement: "pro".
 */
import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { Platform } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import Purchases, { type CustomerInfo, type PurchasesPackage } from 'react-native-purchases';
import { getSupabase } from './supabase';
import { useAuth } from './auth';
import { useStore } from './store';
import { onPaywallRequest, onProRefresh } from './paywallBus';

export const PRO_ENTITLEMENT = 'pro';
export const EARLY_OFFERING = 'early';
export const REGULAR_OFFERING = 'regular';

/** App Store product ids (one subscription group "Pro"). Prices are the
 *  fallback text when the store's own price strings haven't loaded. */
export const PRODUCTS = {
  monthlyEarly: { id: 'smm_pro_monthly_early', price: '$2.99', per: 'a month' },
  yearlyEarly: { id: 'smm_pro_yearly_early', price: '$26.99', per: 'a year' },
  monthly: { id: 'smm_pro_monthly', price: '$4.99', per: 'a month' },
  yearly: { id: 'smm_pro_yearly', price: '$44.99', per: 'a year' },
} as const;

const RC_KEY = (Platform.OS === 'ios'
  ? process.env.EXPO_PUBLIC_REVENUECAT_IOS_KEY
  : process.env.EXPO_PUBLIC_REVENUECAT_ANDROID_KEY) ?? '';

/**
 * Can Pro be bought in this build? Android builds made before the Google
 * Play subscriptions exist carry no RevenueCat key: they keep the free
 * plan's limits but never show a price or a Go Pro button that can't work.
 * The day the key is in the build, Android gets the full paywall. iPhone is
 * always true, exactly as before.
 */
export const PRO_ON_SALE = Platform.OS !== 'android' || RC_KEY.length > 0;

/**
 * Google Play names a subscription "product:base-plan" (RevenueCat), the
 * App Store just "product". Compare by the product part.
 */
function storeProductId(id: string | null | undefined): string | null {
  return id ? id.split(':')[0] : null;
}

/** Automated test builds (EXPO_PUBLIC_TEST_ACCOUNT=1, never store or
 *  TestFlight builds) skip the scan and watchlist limits, so emulator
 *  runs late in a month don't hit the paywall. */
const TEST_BUILD = process.env.EXPO_PUBLIC_TEST_ACCOUNT === '1';

const FIRST_OPEN_KEY = 'pro.firstOpen.v1';
const LAST_OPEN_DAY_KEY = 'pro.lastOpenDay.v1';
const GOOD_MOMENT_KEY = 'pro.goodMomentShown.v1';

export type PaywallReason =
  | 'scan_limit'
  | 'video_length'
  | 'watchlist_full'
  | 'watchlist_partial'
  | 'settings'
  | 'good_moment'
  | 'push';

export type PaywallRequest = { reason: PaywallReason; notAdded?: number };

export type AppEvent =
  | 'first_open' | 'app_open' | 'paywall_shown' | 'paywall_result'
  | 'scan_done' | 'scan_failed' | 'video_added';

export type ServerPlan = {
  plan: 'free' | 'pro';
  proSource: 'purchase' | 'grant' | null;
  proProduct: string | null;
  proExpiresAt: string | null;
  scansUsed: number;
  scansLimit: number;
  scansResetAt: string;
  maxVideoSeconds: number;
  freeMaxVideoSeconds: number;
  proMaxVideoSeconds: number;
  watchlistMax: number | null;
  freeScansPerMonth: number;
  proScansPerMonth: number;
  freeWatchlistMax: number;
  offerEndsAt: string;
  earlyPrice: boolean;
};

function nextMonthStart(now = new Date()): string {
  return new Date(now.getFullYear(), now.getMonth() + 1, 1).toISOString();
}

/** The plan's defaults, used until the server answers. */
function fallbackPlan(firstOpen: number): ServerPlan {
  const offerEnds = firstOpen + 90 * 86_400_000;
  return {
    plan: 'free', proSource: null, proProduct: null, proExpiresAt: null,
    scansUsed: 0, scansLimit: 7, scansResetAt: nextMonthStart(),
    maxVideoSeconds: 300, freeMaxVideoSeconds: 300, proMaxVideoSeconds: 600,
    watchlistMax: 25, freeScansPerMonth: 7, proScansPerMonth: 30, freeWatchlistMax: 25,
    offerEndsAt: new Date(offerEnds).toISOString(), earlyPrice: Date.now() < offerEnds,
  };
}

function num(v: unknown, d: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : d;
}

function fromServer(raw: unknown, fallback: ServerPlan): ServerPlan {
  const r = (raw ?? {}) as Record<string, unknown>;
  const str = (v: unknown) => (typeof v === 'string' && v ? v : null);
  return {
    plan: r.plan === 'pro' ? 'pro' : 'free',
    proSource: r.pro_source === 'purchase' || r.pro_source === 'grant' ? r.pro_source : null,
    proProduct: str(r.pro_product),
    proExpiresAt: str(r.pro_expires_at),
    scansUsed: num(r.scans_used, 0),
    scansLimit: num(r.scans_limit, fallback.scansLimit),
    scansResetAt: str(r.scans_reset_at) ?? fallback.scansResetAt,
    maxVideoSeconds: num(r.max_video_seconds, fallback.maxVideoSeconds),
    freeMaxVideoSeconds: num(r.free_max_video_seconds, 300),
    proMaxVideoSeconds: num(r.pro_max_video_seconds, 600),
    watchlistMax: r.watchlist_max === null ? null : num(r.watchlist_max, 25),
    freeScansPerMonth: num(r.free_scans_per_month, 7),
    proScansPerMonth: num(r.pro_scans_per_month, 30),
    freeWatchlistMax: num(r.free_watchlist_max, 25),
    offerEndsAt: str(r.offer_ends_at) ?? fallback.offerEndsAt,
    earlyPrice: typeof r.early_price === 'boolean' ? r.early_price : fallback.earlyPrice,
  };
}

/** "Mar 27" style date, in the phone's language. */
export function shortDate(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: d.getFullYear() !== new Date().getFullYear() ? 'numeric' : undefined });
}

/** "$2.99 a month" for a product id, using the store's price when known. */
export function priceLine(productId: string | null, packages: ProPackages): string | null {
  if (!productId) return null;
  const all = [packages.monthly, packages.yearly, packages.regularMonthly, packages.regularYearly];
  const wanted = storeProductId(productId);
  const live = all.find((p) => storeProductId(p?.product.identifier) === wanted);
  const known = Object.values(PRODUCTS).find((p) => p.id === wanted);
  if (!known && !live) return null;
  const yearly = !!live && (live === packages.yearly || live === packages.regularYearly);
  const per = known?.per ?? (yearly ? 'a year' : 'a month');
  return `${live?.product.priceString ?? known?.price} ${per}`;
}

export type ProPackages = {
  /** What the paywall sells now: early products during the 3 months, regular after. */
  monthly?: PurchasesPackage;
  yearly?: PurchasesPackage;
  /** Always the regular pair, for the crossed-out price. */
  regularMonthly?: PurchasesPackage;
  regularYearly?: PurchasesPackage;
};

interface ProApi {
  ready: boolean;
  isPro: boolean;
  /** Pro given free from the admin screen (no store purchase). */
  isGranted: boolean;
  plan: ServerPlan;
  /** False in Expo Go, before RevenueCat keys are set, or if it failed to start. */
  storeAvailable: boolean;
  packages: ProPackages;
  /** The product the user pays for, when known (RevenueCat first). */
  activeProduct: string | null;
  scansLeft: number;
  scansLimit: number;
  maxVideoSeconds: number;
  /** How many more movies fit on the watchlist (Infinity for Pro). */
  watchlistRoom: () => number;
  watchlistCount: number;
  refresh: () => Promise<void>;
  /** Before an AI scan: true when it may go ahead. Opens the paywall when
   *  not. `pending` = videos already queued and not yet counted. */
  checkScan: (youtubeId: string | null, pending?: number) => Promise<boolean>;
  /** After a video added movies: counts one AI scan. */
  recordScan: (youtubeId: string | null, via: 'paste' | 'share' | 'save_all') => Promise<void>;
  /** True when one more movie fits; opens the paywall ("watchlist full") when not. */
  guardWatchlistAdd: () => boolean;
  paywall: PaywallRequest | null;
  openPaywall: (req: PaywallRequest) => void;
  closePaywall: (result: 'closed' | 'bought') => void;
  purchase: (pkg: PurchasesPackage) => Promise<'bought' | 'unconfirmed' | 'cancelled' | 'failed'>;
  restore: () => Promise<'restored' | 'none' | 'failed'>;
  logEvent: (event: AppEvent, detail?: string | null) => void;
  /** The one-time "Pro gives you 30 AI scans a month" card after a big scan. */
  takeGoodMoment: () => Promise<boolean>;
}

const Ctx = createContext<ProApi | null>(null);

export function usePro(): ProApi {
  const v = useContext(Ctx);
  if (!v) throw new Error('usePro must be used inside ProProvider');
  return v;
}

function hasPro(info: CustomerInfo | null): boolean {
  return !!info?.entitlements?.active?.[PRO_ENTITLEMENT];
}

/** Pro given free from the admin screen shows in RevenueCat as a promo. */
function hasPromoPro(info: CustomerInfo | null): boolean {
  return info?.entitlements?.active?.[PRO_ENTITLEMENT]?.store === 'PROMOTIONAL';
}

export function ProProvider({ children }: { children: React.ReactNode }) {
  const { session } = useAuth();
  const { movies } = useStore();
  const userId = session?.user?.id ?? null;

  const [firstOpen, setFirstOpen] = useState<number>(() => Date.now());
  const [plan, setPlan] = useState<ServerPlan>(() => fallbackPlan(Date.now()));
  const [ready, setReady] = useState(false);
  const [rcConfigured, setRcConfigured] = useState(false);
  const [customerInfo, setCustomerInfo] = useState<CustomerInfo | null>(null);
  const [packages, setPackages] = useState<ProPackages>({});
  const [paywall, setPaywall] = useState<PaywallRequest | null>(null);
  const rcUserRef = useRef<string | null>(null);

  const watchlistCount = useMemo(() => movies.filter((m) => m.status === 'watchlist').length, [movies]);
  const rcPro = hasPro(customerInfo);
  const isPro = rcPro || plan.plan === 'pro';

  // Latest values for callbacks that run later (purchase flows, pushes).
  const planRef = useRef(plan);
  const watchlistCountRef = useRef(watchlistCount);
  const isProRef = useRef(isPro);
  useEffect(() => {
    planRef.current = plan;
    watchlistCountRef.current = watchlistCount;
    isProRef.current = isPro;
  }, [plan, watchlistCount, isPro]);

  // ---- usage events (app_events; anonymous id only) ---------------------
  const logEvent = useCallback((event: AppEvent, detail?: string | null) => {
    void (async () => {
      try {
        const sb = getSupabase();
        if (!sb || !userId) return;
        // user_id fills itself from the session on the server.
        await sb.from('app_events').insert({ event, detail: detail ? detail.slice(0, 40) : null });
      } catch {
        // Best effort: an event never gets in the way.
      }
    })();
  }, [userId]);

  // First open (starts the local fallback offer clock) and days opened.
  useEffect(() => {
    if (!userId) return;
    void (async () => {
      try {
        const stored = await AsyncStorage.getItem(FIRST_OPEN_KEY);
        if (!stored) {
          await AsyncStorage.setItem(FIRST_OPEN_KEY, String(Date.now()));
          logEvent('first_open');
        } else {
          const t = Number(stored);
          if (Number.isFinite(t)) setFirstOpen(t);
        }
        const today = new Date().toLocaleDateString('en-CA');
        if ((await AsyncStorage.getItem(LAST_OPEN_DAY_KEY)) !== today) {
          await AsyncStorage.setItem(LAST_OPEN_DAY_KEY, today);
          logEvent('app_open');
        }
      } catch { /* ignore */ }
    })();
  }, [userId, logEvent]);

  // iPhone or Android, saved on the account's pro_users row (Dec 30). Once
  // per launch and account; best effort, the next open tries again.
  useEffect(() => {
    if (!userId || (Platform.OS !== 'ios' && Platform.OS !== 'android')) return;
    void (async () => {
      try {
        await getSupabase()?.rpc('set_platform', { p_platform: Platform.OS });
      } catch { /* ignore */ }
    })();
  }, [userId]);

  // ---- server plan ------------------------------------------------------
  const refresh = useCallback(async () => {
    try {
      const sb = getSupabase();
      if (!sb || !userId) return;
      const { data, error } = await sb.functions.invoke('pro', { body: { action: 'status' } });
      const d = (data ?? {}) as { ok?: boolean; status?: unknown };
      if (error || !d.ok || !d.status) return;
      setPlan(fromServer(d.status, fallbackPlan(firstOpen)));
    } catch {
      // Keep the last plan.
    } finally {
      setReady(true);
    }
  }, [userId, firstOpen]);

  // Deferred a tick so the effect body itself sets no state
  // (react-hooks/set-state-in-effect); same pattern as import.tsx.
  useEffect(() => { void Promise.resolve().then(refresh); }, [refresh]);
  useEffect(() => onProRefresh(() => { void refresh(); }), [refresh]);

  // ---- RevenueCat -------------------------------------------------------
  const loadOfferings = useCallback(async () => {
    try {
      const offerings = await Purchases.getOfferings();
      const early = offerings.all[EARLY_OFFERING];
      const regular = offerings.all[REGULAR_OFFERING] ?? offerings.current ?? undefined;
      const selling = planRef.current.earlyPrice && early ? early : regular;
      setPackages({
        monthly: selling?.monthly ?? undefined,
        yearly: selling?.annual ?? undefined,
        regularMonthly: regular?.monthly ?? undefined,
        regularYearly: regular?.annual ?? undefined,
      });
    } catch {
      setPackages({});
    }
  }, []);

  useEffect(() => {
    if (!userId || !RC_KEY) return;
    let cancelled = false;
    void (async () => {
      try {
        if (!rcUserRef.current) {
          Purchases.configure({ apiKey: RC_KEY, appUserID: userId });
          // Lives as long as the app: renewals, expiries and restores land here.
          Purchases.addCustomerInfoUpdateListener((info) => setCustomerInfo(info));
          rcUserRef.current = userId;
          setRcConfigured(true);
        } else if (rcUserRef.current !== userId) {
          // Signed in (or out) to another account: Pro follows the account.
          const { customerInfo: info } = await Purchases.logIn(userId);
          rcUserRef.current = userId;
          if (!cancelled) setCustomerInfo(info);
        }
        const info = await Purchases.getCustomerInfo();
        if (!cancelled) setCustomerInfo(info);
        await loadOfferings();
      } catch {
        // Expo Go or a misconfigured key: no store, the rest still works.
      }
    })();
    return () => { cancelled = true; };
  }, [userId, loadOfferings]);

  // Early vs regular products can switch while the app runs (the user's
  // 3 months end, or the server's answer arrives after the first load).
  useEffect(() => {
    if (rcConfigured) void Promise.resolve().then(loadOfferings);
  }, [plan.earlyPrice, rcConfigured, loadOfferings]);

  // ---- limits -----------------------------------------------------------
  // Bought on this phone and the server hasn't heard yet: Pro numbers now.
  const scansLimit = isPro && plan.plan !== 'pro' ? plan.proScansPerMonth : plan.scansLimit;
  const scansLeft = Math.max(0, scansLimit - plan.scansUsed);
  const maxVideoSeconds = isPro ? plan.proMaxVideoSeconds : plan.freeMaxVideoSeconds;

  const watchlistRoom = useCallback(() => {
    if (isProRef.current || TEST_BUILD) return Infinity;
    const max = planRef.current.watchlistMax ?? planRef.current.freeWatchlistMax;
    return Math.max(0, max - watchlistCountRef.current);
  }, []);

  const openPaywall = useCallback((req: PaywallRequest) => {
    setPaywall(req);
    logEvent('paywall_shown', req.reason);
  }, [logEvent]);

  const closePaywall = useCallback((result: 'closed' | 'bought') => {
    setPaywall(null);
    logEvent('paywall_result', result);
  }, [logEvent]);

  // A tapped "Pro" push opens the paywall (see push.ts). On a cold start
  // the tap arrives before the plan has loaded, so it waits for the plan:
  // someone who is already Pro never sees the paywall.
  const [pushWaiting, setPushWaiting] = useState(false);
  useEffect(() => onPaywallRequest(() => { setPushWaiting(true); }), []);
  useEffect(() => {
    if (!pushWaiting || !ready) return;
    void Promise.resolve().then(() => {
      setPushWaiting(false);
      if (!isProRef.current && PRO_ON_SALE) openPaywall({ reason: 'push' });
    });
  }, [pushWaiting, ready, openPaywall]);

  const guardWatchlistAdd = useCallback(() => {
    if (watchlistRoom() > 0) return true;
    openPaywall({ reason: 'watchlist_full' });
    return false;
  }, [watchlistRoom, openPaywall]);

  const checkScan = useCallback(async (youtubeId: string | null, pending = 0): Promise<boolean> => {
    if (TEST_BUILD) return true;
    try {
      const sb = getSupabase();
      if (!sb || !userId || !youtubeId) return true;
      const { data, error } = await sb.rpc('scan_check', { p_youtube_id: youtubeId });
      if (error || !data) return true; // server down or not set up yet: let it through
      const d = data as Record<string, unknown>;
      setPlan((p) => fromServer(d, p));
      const used = num(d.scans_used, 0) + pending;
      if (d.already_counted === true) return true;
      if (d.allowed === true && used < num(d.scans_limit, 7)) return true;
      // Bought a moment ago and the server hasn't heard yet: allow up to the Pro cap.
      if (isProRef.current && used < num(d.pro_scans_per_month, 30)) return true;
      openPaywall({ reason: 'scan_limit' });
      return false;
    } catch {
      return true;
    }
  }, [userId, openPaywall]);

  const recordScan = useCallback(async (youtubeId: string | null, via: 'paste' | 'share' | 'save_all') => {
    try {
      const sb = getSupabase();
      if (!sb || !userId || !youtubeId) return;
      const { data, error } = await sb.rpc('record_scan', { p_youtube_id: youtubeId, p_via: via });
      if (!error && data) setPlan((p) => fromServer(data, p));
    } catch {
      // Best effort: an uncounted scan is the user's gain, never a block.
    }
  }, [userId]);

  // ---- purchases ----------------------------------------------------------
  const purchase = useCallback(async (pkg: PurchasesPackage) => {
    try {
      const { customerInfo: info } = await Purchases.purchasePackage(pkg);
      setCustomerInfo(info);
      // The webhook updates the server; ask again so the counts switch now.
      void refresh();
      // Paid, but the entitlement isn't showing yet: never tell them they
      // weren't charged (Dec 29 review).
      return hasPro(info) ? 'bought' : 'unconfirmed';
    } catch (e) {
      const err = e as { userCancelled?: boolean };
      return err?.userCancelled ? 'cancelled' : 'failed';
    }
  }, [refresh]);

  const restore = useCallback(async () => {
    try {
      const info = await Purchases.restorePurchases();
      setCustomerInfo(info);
      void refresh();
      return hasPro(info) ? 'restored' : 'none';
    } catch {
      return 'failed';
    }
  }, [refresh]);

  const takeGoodMoment = useCallback(async () => {
    if (isProRef.current || !PRO_ON_SALE) return false;
    try {
      if (await AsyncStorage.getItem(GOOD_MOMENT_KEY)) return false;
      await AsyncStorage.setItem(GOOD_MOMENT_KEY, '1');
      return true;
    } catch {
      return false;
    }
  }, []);

  const activeProduct = storeProductId(customerInfo?.entitlements?.active?.[PRO_ENTITLEMENT]?.productIdentifier
    ?? (plan.plan === 'pro' ? plan.proProduct : null));

  const value: ProApi = {
    ready,
    isPro,
    isGranted: hasPromoPro(customerInfo) || (!rcPro && plan.plan === 'pro' && plan.proSource === 'grant'),
    plan,
    storeAvailable: rcConfigured && !!(packages.monthly || packages.yearly),
    packages,
    activeProduct,
    scansLeft,
    scansLimit,
    maxVideoSeconds,
    watchlistRoom,
    watchlistCount,
    refresh,
    checkScan,
    recordScan,
    guardWatchlistAdd,
    paywall,
    openPaywall,
    closePaywall,
    purchase,
    restore,
    logEvent,
    takeGoodMoment,
  };

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
