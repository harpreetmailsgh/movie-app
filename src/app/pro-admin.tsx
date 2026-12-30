import React, { useCallback, useState } from 'react';
import {
  ActivityIndicator, Alert, KeyboardAvoidingView, Platform, Pressable, ScrollView,
  StyleSheet, Text, TextInput, View,
} from 'react-native';
import { useFocusEffect } from 'expo-router';
import { GrantLength, ProGrant, grantLengthLabel, grantPro, listGrants, revokeGrant } from '../lib/proAdmin';
import { shortDate } from '../lib/pro';

/**
 * Give Pro free (admin account only; the server checks it again).
 * Type an email, pick how long (a dropdown of 1 to 12 months, or the
 * Forever button), and the server asks RevenueCat to grant
 * Pro and sends that person a notification. An email with no account yet
 * is saved and applied (with the notification) the first time it signs
 * in. The list shows every grant with its dates and a Remove button.
 */
const MONTHS = Array.from({ length: 12 }, (_, i) => i + 1);
const monthsLabel = (n: number) => (n === 1 ? '1 month' : `${n} months`);

export default function ProAdminScreen() {
  const [email, setEmail] = useState('');
  const [duration, setDuration] = useState<GrantLength | null>(null);
  const [monthsOpen, setMonthsOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [grants, setGrants] = useState<ProGrant[] | null>(null);

  const load = useCallback(async () => {
    const r = await listGrants();
    if (r.ok) setGrants(r.data.grants);
    else { setGrants((g) => g ?? []); setMessage(r.message); }
  }, []);

  useFocusEffect(useCallback(() => { void load(); }, [load]));

  const give = async () => {
    const label = email.trim();
    if (!duration) { setMessage('Pick how long first.'); return; }
    setBusy(true);
    setMessage(null);
    const r = await grantPro(label, duration);
    setBusy(false);
    if (!r.ok) { setMessage(r.message); return; }
    setMessage(r.data.applied
      ? `${label} has Pro${r.data.revenueCat === false ? ' (saved here; RevenueCat didn’t answer, so it isn’t on RevenueCat yet)' : ''}. ${
        r.data.notified ? 'They’ve been sent a notification.' : 'No notification sent: their notifications are off.'}`
      : `Saved. ${label} gets Pro, and a notification, the first time they sign in with that email.`);
    setEmail('');
    await load();
  };

  const confirmRemove = (g: ProGrant) => {
    Alert.alert('Remove free Pro?', `${g.email} goes back to the free plan (a paid plan stays).`, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Remove',
        style: 'destructive',
        onPress: async () => {
          const r = await revokeGrant(g.id);
          if (!r.ok) Alert.alert('Not removed', r.message);
          await load();
        },
      },
    ]);
  };

  return (
    <KeyboardAvoidingView style={styles.flex} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <ScrollView contentContainerStyle={styles.page} keyboardShouldPersistTaps="handled" testID="pro-admin-screen">
        <Text style={styles.label}>Email</Text>
        <TextInput
          value={email}
          onChangeText={setEmail}
          placeholder="name@example.com"
          placeholderTextColor="rgba(255,255,255,0.55)"
          autoCapitalize="none"
          autoCorrect={false}
          keyboardType="email-address"
          style={styles.input}
          accessibilityLabel="Email"
        />
        <Text style={styles.label}>How long</Text>
        <View style={styles.durations}>
          <Pressable
            style={[styles.duration, styles.monthsBtn, typeof duration === 'number' && styles.durationOn]}
            onPress={() => setMonthsOpen((o) => !o)}
            accessibilityRole="button"
            accessibilityLabel={typeof duration === 'number' ? `${monthsLabel(duration)}, change` : 'Pick months'}
            accessibilityState={{ expanded: monthsOpen }}
            testID="pro-admin-months"
          >
            <Text style={styles.durationText}>{typeof duration === 'number' ? monthsLabel(duration) : 'Pick months'}</Text>
            <Text style={styles.chevron}>{monthsOpen ? '▲' : '▼'}</Text>
          </Pressable>
          <Pressable
            style={[styles.duration, styles.foreverBtn, duration === 'forever' && styles.durationOn]}
            onPress={() => { setDuration('forever'); setMonthsOpen(false); }}
            accessibilityRole="radio"
            accessibilityState={{ selected: duration === 'forever' }}
            testID="pro-admin-forever"
          >
            <Text style={styles.durationText}>Forever</Text>
          </Pressable>
        </View>
        {monthsOpen && (
          <View style={styles.menu} testID="pro-admin-months-list">
            {MONTHS.map((n) => (
              <Pressable
                key={n}
                style={[styles.menuRow, n === 12 && styles.menuRowLast]}
                onPress={() => { setDuration(n); setMonthsOpen(false); }}
                accessibilityRole="radio"
                accessibilityState={{ selected: duration === n }}
              >
                <Text style={styles.menuText}>{monthsLabel(n)}</Text>
                {duration === n && <Text style={styles.check}>✓</Text>}
              </Pressable>
            ))}
          </View>
        )}
        <Pressable
          style={[styles.primary, (busy || !email.trim() || !duration) && styles.disabled]}
          onPress={() => void give()}
          disabled={busy || !email.trim() || !duration}
        >
          {busy ? <ActivityIndicator color="#fff" /> : <Text style={styles.primaryText}>Give Pro free</Text>}
        </Pressable>
        {!!message && <Text style={styles.message}>{message}</Text>}

        <Text style={styles.sectionTitle}>Given Pro free</Text>
        {grants === null ? (
          <ActivityIndicator color="#fff" style={styles.spinner} />
        ) : grants.length === 0 ? (
          <Text style={styles.none}>Nobody yet</Text>
        ) : (
          grants.map((g) => (
            <View key={g.id} style={styles.row}>
              <View style={styles.rowText}>
                <Text style={styles.rowTitle}>{g.email}</Text>
                <Text style={styles.rowMeta}>{grantStatus(g)}</Text>
              </View>
              {!g.revoked_at && (
                <Pressable style={styles.remove} onPress={() => confirmRemove(g)}>
                  <Text style={styles.removeText}>Remove</Text>
                </Pressable>
              )}
            </View>
          ))
        )}

      </ScrollView>
    </KeyboardAvoidingView>
  );
}

function grantStatus(g: ProGrant): string {
  const length = grantLengthLabel(g.duration);
  if (g.revoked_at) return `${length} · removed ${shortDate(g.revoked_at)}`;
  if (!g.applied_at) return `${length} · given ${shortDate(g.granted_at)} · waiting for first sign-in`;
  return `${length} · given ${shortDate(g.granted_at)}${g.ends_at ? ` · ends ${shortDate(g.ends_at)}` : ''}`;
}

const styles = StyleSheet.create({
  flex: { flex: 1, backgroundColor: '#000' },
  page: { padding: 16, paddingBottom: 60 },
  label: { color: 'rgba(255,255,255,0.7)', fontSize: 13, fontWeight: '700', marginBottom: 6 },
  input: {
    color: '#fff', fontSize: 15, backgroundColor: '#3a3a3c', borderRadius: 12,
    borderWidth: 1, borderColor: 'rgba(255,255,255,0.28)',
    paddingHorizontal: 14, paddingVertical: 14, marginBottom: 12,
  },
  durations: { flexDirection: 'row', gap: 8, marginBottom: 12 },
  duration: { flex: 1, backgroundColor: '#2c2c2e', borderRadius: 10, paddingVertical: 12, alignItems: 'center', borderWidth: 2, borderColor: 'transparent' },
  durationOn: { borderColor: '#FF453A' },
  durationText: { color: '#fff', fontSize: 15, fontWeight: '700' },
  monthsBtn: { flex: 2, flexDirection: 'row', justifyContent: 'space-between', paddingHorizontal: 14 },
  foreverBtn: { flex: 1 },
  chevron: { color: 'rgba(255,255,255,0.7)', fontSize: 12 },
  menu: { backgroundColor: '#2c2c2e', borderRadius: 12, marginTop: -4, marginBottom: 12, overflow: 'hidden' },
  menuRow: {
    flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center',
    paddingHorizontal: 14, paddingVertical: 13, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: 'rgba(255,255,255,0.15)',
  },
  menuRowLast: { borderBottomWidth: 0 },
  menuText: { color: '#fff', fontSize: 16 },
  check: { color: '#FF453A', fontSize: 16, fontWeight: '800' },
  primary: { backgroundColor: '#FF453A', borderRadius: 12, paddingVertical: 14, alignItems: 'center' },
  primaryText: { color: '#fff', fontSize: 16, fontWeight: '800' },
  disabled: { opacity: 0.4 },
  message: { color: '#fff', fontSize: 14, marginTop: 10, lineHeight: 20 },
  sectionTitle: { color: '#fff', fontSize: 19, fontWeight: '800', marginTop: 24, marginBottom: 6 },
  spinner: { marginTop: 16 },
  none: { color: 'rgba(255,255,255,0.5)', fontSize: 13 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: '#1c1c1e' },
  rowText: { flex: 1 },
  rowTitle: { color: '#fff', fontSize: 14, fontWeight: '700' },
  rowMeta: { color: 'rgba(255,255,255,0.55)', fontSize: 12, marginTop: 2 },
  remove: { paddingHorizontal: 10, paddingVertical: 6, borderRadius: 10, borderWidth: 1, borderColor: '#ff453a' },
  removeText: { color: '#ff453a', fontSize: 13, fontWeight: '700' },
});
