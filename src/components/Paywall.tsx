import React, { useState } from 'react';
import { ActivityIndicator, Linking, Modal, Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { router } from 'expo-router';
import { PRODUCTS, PRO_ON_SALE, PaywallRequest, priceLine, shortDate, usePro } from '../lib/pro';

/**
 * The Save My Movie Pro paywall (approved wording and look, Dec 27):
 * the app's black theme with its red (#FF453A) on the button and the
 * selected plan. During each user's first 3 months: "40% off Pro today",
 * $4.99 crossed out next to $2.99/month, "Lock in this price forever.
 * Limited time only." and "This offer is available for a very limited
 * time" (no date, Harpreet Dec 28; the date stays in the renewal terms).
 * "Cancel anytime" sits under the Go Pro button (Dec 28). After that the
 * regular prices, with no sale wording. Yearly is picked by default.
 * Yearly option (Dec 29): during the offer, "Get an additional 25% off with
 * the yearly plan. That's 55% savings." (55% bold) under its price and no
 * badge; after the offer, a "Save 25%" badge.
 * Rendered once at the app root; ProProvider decides when it shows.
 */
const RED = '#FF453A';
const APPLE_EULA = 'https://www.apple.com/legal/internet-services/itunes/dev/stdeula/';

function contextLine(req: PaywallRequest, p: ReturnType<typeof usePro>): React.ReactNode {
  const free = p.plan.freeScansPerMonth;
  switch (req.reason) {
    case 'scan_limit':
      return `You’ve used your ${p.scansLimit < free ? p.scansLimit : free} free AI scans this month`;
    case 'video_length':
      return `This video is longer than ${Math.round(p.plan.freeMaxVideoSeconds / 60)} minutes. Pro scans videos up to ${Math.round(p.plan.proMaxVideoSeconds / 60)} minutes.`;
    case 'watchlist_full':
      // Harpreet's wording (Dec 28), with "Pro" in bold.
      return (
        <Text style={styles.regular}>
          Your Watchlist is full (Limit: {p.plan.freeWatchlistMax}). Delete some to add more or Go{' '}
          <Text style={styles.bold}>Pro</Text>
        </Text>
      );
    case 'watchlist_partial': {
      const n = req.notAdded ?? 0;
      return `Your watchlist is full. ${n} ${n === 1 ? 'movie wasn’t' : 'movies weren’t'} added.`;
    }
    default:
      return null;
  }
}

/**
 * The same moments on a phone where Pro can't be bought (PRO_ON_SALE false:
 * Android before its Google Play subscriptions exist). Says what the limit
 * is and when it lifts. No price, no sale, no button that can't work.
 */
function limitText(req: PaywallRequest, p: ReturnType<typeof usePro>, resetDay: string): { title: string; body: string } {
  const minutes = Math.round(p.plan.freeMaxVideoSeconds / 60);
  switch (req.reason) {
    case 'video_length':
      return { title: 'This video is too long', body: `AI scans work on videos up to ${minutes} minutes. Try a shorter one.` };
    case 'watchlist_full':
      return { title: 'Your Watchlist is full', body: `It holds ${p.plan.freeWatchlistMax} movies. Delete some or move them to Seen to add more.` };
    case 'watchlist_partial': {
      const n = req.notAdded ?? 0;
      return { title: 'Your Watchlist is full', body: `${n} ${n === 1 ? 'movie wasn’t' : 'movies weren’t'} added. Delete some or move them to Seen to add more.` };
    }
    default: {
      const back = resetDay ? `You get ${p.plan.freeScansPerMonth} more on ${resetDay}.` : '';
      return p.scansLeft > 0
        ? { title: `${p.scansLeft} of ${p.scansLimit} AI scans left`, body: back }
        : { title: 'No AI scans left this month', body: back };
    }
  }
}

function LimitDialog() {
  const pro = usePro();
  const req = pro.paywall;
  const text = req ? limitText(req, pro, shortDate(pro.plan.scansResetAt)) : null;
  const close = () => pro.closePaywall('closed');
  return (
    <Modal visible={!!req} transparent animationType="fade" onRequestClose={close}>
      <View style={styles.limitBackdrop}>
        <View style={styles.limitBox} testID="limit-dialog">
          <Text style={styles.limitTitle}>{text?.title}</Text>
          {!!text?.body && <Text style={styles.limitBody}>{text.body}</Text>}
          <Pressable style={[styles.cta, styles.limitButton]} onPress={close} accessibilityRole="button" testID="limit-ok">
            <Text style={styles.ctaText}>OK</Text>
          </Pressable>
        </View>
      </View>
    </Modal>
  );
}

export default function Paywall() {
  return PRO_ON_SALE ? <ProPaywall /> : <LimitDialog />;
}

function ProPaywall() {
  const pro = usePro();
  const insets = useSafeAreaInsets();
  const [choice, setChoice] = useState<'yearly' | 'monthly'>('yearly');
  const [busy, setBusy] = useState<'buy' | 'restore' | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [boughtLine, setBoughtLine] = useState<string | null>(null);

  const req = pro.paywall;
  const visible = !!req;
  const early = pro.plan.earlyPrice;
  const offerEnds = shortDate(pro.plan.offerEndsAt);
  const resetDay = shortDate(pro.plan.scansResetAt);

  const monthly = pro.packages.monthly;
  const yearly = pro.packages.yearly;
  const monthlyPrice = monthly?.product.priceString ?? (early ? PRODUCTS.monthlyEarly.price : PRODUCTS.monthly.price);
  const yearlyPrice = yearly?.product.priceString ?? (early ? PRODUCTS.yearlyEarly.price : PRODUCTS.yearly.price);
  const regularMonthly = pro.packages.regularMonthly?.product.priceString ?? PRODUCTS.monthly.price;
  const chosen = choice === 'yearly' ? yearly : monthly;
  const chosenLine = choice === 'yearly' ? `${yearlyPrice} a year` : `${monthlyPrice} a month`;

  const close = (result: 'closed' | 'bought') => {
    setMessage(null);
    setBoughtLine(null);
    setBusy(null);
    setChoice('yearly');
    pro.closePaywall(result);
  };

  const buy = async () => {
    if (!chosen || busy) return;
    setBusy('buy');
    setMessage(null);
    const r = await pro.purchase(chosen);
    setBusy(null);
    if (r === 'bought') {
      setBoughtLine(`Your price: ${priceLine(chosen.product.identifier, pro.packages) ?? chosenLine}, locked in.`);
    } else if (r === 'unconfirmed') {
      setMessage('Your purchase went through, but Pro isn’t showing yet. Tap Restore in a minute.');
    } else if (r === 'failed') {
      setMessage('The purchase didn’t go through. You haven’t been charged. Please try again.');
    }
  };

  const restore = async () => {
    if (busy) return;
    setBusy('restore');
    setMessage(null);
    const r = await pro.restore();
    setBusy(null);
    if (r === 'restored') {
      setBoughtLine('Your Pro plan is back on this phone.');
    } else {
      setMessage(r === 'none'
        ? `No Pro purchase was found for this ${Platform.OS === 'ios' ? 'Apple ID' : 'Google account'}.`
        : 'Couldn’t restore right now. Check your connection and try again.');
    }
  };

  const line = req ? contextLine(req, pro) : null;

  return (
    <Modal visible={visible} animationType="slide" presentationStyle="fullScreen" onRequestClose={() => close(boughtLine ? 'bought' : 'closed')}>
      <View style={[styles.root, { paddingTop: insets.top + 8, paddingBottom: insets.bottom + 12 }]}>
        <Pressable
          style={styles.close}
          onPress={() => close(boughtLine ? 'bought' : 'closed')}
          hitSlop={12}
          accessibilityRole="button"
          accessibilityLabel="Close"
          testID="paywall-close"
        >
          <Ionicons name="close" size={26} color="rgba(255,255,255,0.8)" />
        </Pressable>

        {boughtLine ? (
          <View style={styles.doneWrap} testID="paywall-done">
            {/* Centred in the space above the button; the negative margin
                makes up for the close button so it sits in the screen's middle. */}
            <View style={styles.doneBody}>
              <View style={styles.doneBadge}>
                <Ionicons name="checkmark" size={44} color="#fff" />
              </View>
              <Text style={styles.doneTitle}>You’re Pro</Text>
              <Text style={styles.doneText}>{boughtLine}</Text>
              <View style={styles.doneBenefits}>
                <Benefit text={`${pro.plan.proScansPerMonth} AI scans a month`} />
                <Benefit text={`Videos up to ${Math.round(pro.plan.proMaxVideoSeconds / 60)} minutes, and your scans go first`} />
                <Benefit text="Unlimited movies in your watchlist" />
              </View>
            </View>
            <Pressable
              style={[styles.cta, styles.doneCta]}
              onPress={() => close('bought')}
              accessibilityRole="button"
              testID="paywall-done-button"
            >
              <Text style={styles.ctaText}>Done</Text>
            </Pressable>
          </View>
        ) : (
          <ScrollView contentContainerStyle={styles.scroll} testID="paywall">
            {!!line && (
              <View style={styles.contextBox}>
                <Text style={styles.contextText}>{line}</Text>
              </View>
            )}

            {early ? (
              <>
                <Text style={styles.eyebrow}>SALE PRICE</Text>
                <Text style={styles.headline}>40% off Pro today</Text>
                <View style={styles.priceRow}>
                  <Text style={styles.strike}>{regularMonthly}</Text>
                  <Text style={styles.bigPrice}>{monthlyPrice}/month</Text>
                </View>
                <Text style={styles.sub}>Lock in this price forever. Limited time only.</Text>
              </>
            ) : (
              <>
                <Text style={styles.headline}>Save My Movie Pro</Text>
                <Text style={styles.sub}>More AI scans, longer videos and room for every movie.</Text>
              </>
            )}

            <View style={styles.benefits}>
              <Benefit text={`${pro.plan.proScansPerMonth} AI scans a month (free: ${pro.plan.freeScansPerMonth})`} />
              <Benefit text={`Scan videos up to ${Math.round(pro.plan.proMaxVideoSeconds / 60)} minutes, and your AI scans go first`} />
              <Benefit text="Add unlimited movies in watchlist" />
            </View>

            {early && <Text style={styles.offerEnds}>This offer is available for a very limited time</Text>}

            <PlanRow
              selected={choice === 'yearly'}
              onPress={() => setChoice('yearly')}
              title="Yearly"
              price={`${yearlyPrice} a year`}
              // During the early offer the line below says it all (Harpreet's
              // wording, Dec 29, 55% in bold): $26.99 a year vs $4.99 x 12 is
              // 55% off. After the offer, yearly saves 25% against monthly.
              badge={early ? null : 'Save 25%'}
              note={early ? (
                <Text style={styles.planNote}>
                  Get an additional 25% off with the yearly plan. That’s <Text style={styles.planNoteBold}>55%</Text> savings.
                </Text>
              ) : null}
              testID="paywall-yearly"
            />
            <PlanRow
              selected={choice === 'monthly'}
              onPress={() => setChoice('monthly')}
              title="Monthly"
              price={`${monthlyPrice} a month`}
              badge={early ? 'Locked in' : null}
              testID="paywall-monthly"
            />

            <Pressable
              style={[styles.cta, (!chosen || busy !== null) && styles.ctaDisabled]}
              onPress={() => void buy()}
              disabled={!chosen || busy !== null}
              accessibilityRole="button"
              testID="paywall-buy"
            >
              {busy === 'buy' ? <ActivityIndicator color="#fff" /> : <Text style={styles.ctaText}>Go Pro</Text>}
            </Pressable>
            {/* Fixed text under the button (Harpreet, Dec 28). */}
            <Text style={styles.cancelAnytime}>Cancel anytime</Text>
            {!pro.storeAvailable && (
              <Text style={styles.note}>Purchases aren’t available right now. Please try again later.</Text>
            )}
            {req?.reason === 'scan_limit' && !!resetDay && (
              <Pressable style={styles.waitBtn} onPress={() => close('closed')} accessibilityRole="button">
                <Text style={styles.waitText}>Wait until {resetDay}</Text>
              </Pressable>
            )}
            {!!message && <Text style={styles.error}>{message}</Text>}

            <Text style={styles.terms}>
              {`Renews automatically at ${chosenLine} until you cancel. Cancel anytime in your ${Platform.OS === 'ios' ? 'iPhone Settings' : 'Google Play subscriptions'}.`}
              {early && offerEnds ? ` If you cancel and subscribe again after ${offerEnds}, you’ll pay the regular price.` : ''}
            </Text>
            <View style={styles.footer}>
              <Pressable onPress={() => void restore()} disabled={busy !== null} hitSlop={8}>
                <Text style={styles.footerLink}>{busy === 'restore' ? 'Restoring…' : 'Restore'}</Text>
              </Pressable>
              {Platform.OS === 'ios' && (
                <>
                  <Text style={styles.dot}>·</Text>
                  <Pressable onPress={() => void Linking.openURL(APPLE_EULA)} hitSlop={8}>
                    <Text style={styles.footerLink}>Terms</Text>
                  </Pressable>
                </>
              )}
              <Text style={styles.dot}>·</Text>
              <Pressable onPress={() => { close('closed'); router.push('/privacy'); }} hitSlop={8}>
                <Text style={styles.footerLink}>Privacy</Text>
              </Pressable>
            </View>
          </ScrollView>
        )}
      </View>
    </Modal>
  );
}

function Benefit({ text }: { text: string }) {
  return (
    <View style={styles.benefitRow}>
      <Ionicons name="checkmark" size={18} color={RED} />
      <Text style={styles.benefitText}>{text}</Text>
    </View>
  );
}

function PlanRow({ selected, onPress, title, price, badge, note, testID }: {
  selected: boolean; onPress: () => void; title: string; price: string; badge: string | null;
  note?: React.ReactNode; testID: string;
}) {
  return (
    <Pressable
      style={[styles.plan, selected && styles.planSelected]}
      onPress={onPress}
      accessibilityRole="radio"
      accessibilityState={{ selected }}
      testID={testID}
    >
      <Ionicons name={selected ? 'radio-button-on' : 'radio-button-off'} size={22} color={selected ? RED : 'rgba(255,255,255,0.5)'} />
      <View style={styles.planText}>
        <Text style={styles.planTitle}>{title}</Text>
        <Text style={styles.planPrice}>{price}</Text>
        {note}
      </View>
      {!!badge && (
        <View style={[styles.badge, selected && styles.badgeSelected]}>
          <Text style={styles.badgeText}>{badge}</Text>
        </View>
      )}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  limitBackdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.7)', alignItems: 'center', justifyContent: 'center', padding: 28 },
  limitBox: { width: '100%', maxWidth: 360, backgroundColor: '#1c1c1e', borderRadius: 18, padding: 22 },
  limitTitle: { color: '#fff', fontSize: 20, fontWeight: '800', textAlign: 'center' },
  limitBody: { color: 'rgba(255,255,255,0.75)', fontSize: 15, lineHeight: 21, textAlign: 'center', marginTop: 10 },
  limitButton: { alignSelf: 'stretch' },
  root: { flex: 1, backgroundColor: '#000' },
  close: { alignSelf: 'flex-end', paddingHorizontal: 16, paddingVertical: 4 },
  scroll: { paddingHorizontal: 22, paddingBottom: 24 },
  contextBox: {
    backgroundColor: 'rgba(255,69,58,0.12)', borderRadius: 12, padding: 12, marginBottom: 18,
    borderWidth: 1, borderColor: 'rgba(255,69,58,0.4)',
  },
  contextText: { color: '#fff', fontSize: 15, fontWeight: '700', lineHeight: 21, textAlign: 'center' },
  regular: { fontWeight: '500' },
  bold: { fontWeight: '900' },
  eyebrow: { color: RED, fontSize: 13, fontWeight: '800', letterSpacing: 1.2, textAlign: 'center' },
  headline: { color: '#fff', fontSize: 30, fontWeight: '800', textAlign: 'center', marginTop: 6 },
  priceRow: { flexDirection: 'row', alignItems: 'baseline', justifyContent: 'center', gap: 10, marginTop: 10 },
  strike: { color: 'rgba(255,255,255,0.5)', fontSize: 20, textDecorationLine: 'line-through' },
  bigPrice: { color: '#fff', fontSize: 26, fontWeight: '800' },
  sub: { color: 'rgba(255,255,255,0.75)', fontSize: 15, textAlign: 'center', marginTop: 8, lineHeight: 21 },
  benefits: { marginTop: 22, marginBottom: 6, gap: 10 },
  benefitRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 10 },
  benefitText: { color: '#fff', fontSize: 15, lineHeight: 21, flex: 1 },
  offerEnds: { color: RED, fontSize: 14, fontWeight: '700', textAlign: 'center', marginTop: 16 },
  plan: {
    flexDirection: 'row', alignItems: 'center', gap: 12, marginTop: 12,
    backgroundColor: '#1c1c1e', borderRadius: 14, padding: 14,
    borderWidth: 2, borderColor: 'transparent',
  },
  planSelected: { borderColor: RED },
  planText: { flex: 1 },
  planTitle: { color: '#fff', fontSize: 16, fontWeight: '800' },
  planPrice: { color: 'rgba(255,255,255,0.75)', fontSize: 14, marginTop: 2 },
  planNote: { color: '#fff', fontSize: 14, lineHeight: 19, marginTop: 6 },
  planNoteBold: { fontWeight: '900' },
  badge: { backgroundColor: '#2c2c2e', borderRadius: 10, paddingHorizontal: 9, paddingVertical: 4 },
  badgeSelected: { backgroundColor: RED },
  badgeText: { color: '#fff', fontSize: 12, fontWeight: '800' },
  cta: { backgroundColor: RED, borderRadius: 14, paddingVertical: 15, alignItems: 'center', marginTop: 20 },
  ctaDisabled: { opacity: 0.45 },
  ctaText: { color: '#fff', fontSize: 17, fontWeight: '800' },
  waitBtn: { alignItems: 'center', paddingVertical: 12, marginTop: 4 },
  waitText: { color: 'rgba(255,255,255,0.8)', fontSize: 15, fontWeight: '700' },
  cancelAnytime: { color: 'rgba(255,255,255,0.85)', fontSize: 14, fontWeight: '600', textAlign: 'center', marginTop: 10 },
  note: { color: 'rgba(255,255,255,0.6)', fontSize: 13, textAlign: 'center', marginTop: 10 },
  error: { color: '#ff9f0a', fontSize: 13, textAlign: 'center', marginTop: 10 },
  terms: { color: 'rgba(255,255,255,0.5)', fontSize: 12, lineHeight: 17, textAlign: 'center', marginTop: 14 },
  footer: { flexDirection: 'row', justifyContent: 'center', alignItems: 'center', flexWrap: 'wrap', marginTop: 10, gap: 6 },
  footerLink: { color: 'rgba(255,255,255,0.75)', fontSize: 12, fontWeight: '700', textDecorationLine: 'underline' },
  dot: { color: 'rgba(255,255,255,0.4)', fontSize: 12 },
  // "You're Pro" screen: content centred, a full-width Done button like Go Pro.
  doneWrap: { flex: 1, paddingHorizontal: 22 },
  doneBody: { flex: 1, alignItems: 'center', justifyContent: 'center', marginTop: -38 },
  doneBadge: {
    width: 84, height: 84, borderRadius: 42, backgroundColor: RED,
    alignItems: 'center', justifyContent: 'center',
    shadowColor: RED, shadowOpacity: 0.55, shadowRadius: 24, shadowOffset: { width: 0, height: 0 },
  },
  doneTitle: { color: '#fff', fontSize: 30, fontWeight: '800', marginTop: 20, textAlign: 'center' },
  doneText: { color: '#fff', fontSize: 17, fontWeight: '700', marginTop: 10, textAlign: 'center', lineHeight: 23 },
  doneBenefits: {
    alignSelf: 'stretch', gap: 10, marginTop: 24,
    backgroundColor: '#1c1c1e', borderRadius: 14, padding: 16,
  },
  doneCta: { alignSelf: 'stretch', marginTop: 12 },
});
