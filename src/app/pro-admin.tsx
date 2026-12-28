import React, { useCallback, useState } from 'react';
import {
  ActivityIndicator, Alert, KeyboardAvoidingView, Platform, Pressable, ScrollView,
  StyleSheet, Text, TextInput, View,
} from 'react-native';
import { useFocusEffect } from 'expo-router';
import { ProGrant, grantPro, listGrants, revokeGrant, sendLaunchPush } from '../lib/proAdmin';
import { shortDate } from '../lib/pro';

/**
 * Give Pro free (admin account only; the server checks it again).
 * Type an email, pick how long, and the server asks RevenueCat to grant
 * Pro and sends that person a notification. An email with no account yet
 * is saved and applied (with the notification) the first time it signs
 * in. The list shows every grant with its dates and a Remove button.
 */
const DURATIONS: { id: ProGrant['duration']; label: string }[] = [
  { id: 'month', label: '1 month' },
  { id: 'year', label: '1 year' },
  { id: 'forever', label: 'Forever' },
];

export default function ProAdminScreen() {
  const [email, setEmail] = useState('');
  const [duration, setDuration] = useState<ProGrant['duration'] | null>(null);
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

  const confirmLaunchPush = () => {
    Alert.alert(
      'Send “Pro is here” to everyone?',
      'One notification to every device with notifications on. It can only be sent once.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Send',
          onPress: async () => {
            const r = await sendLaunchPush();
            Alert.alert(r.ok ? 'Sent' : 'Not sent', r.ok ? `Sent to ${r.data.sent} of ${r.data.devices} devices.` : r.message);
          },
        },
      ],
    );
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
          {DURATIONS.map((d) => (
            <Pressable
              key={d.id}
              style={[styles.duration, duration === d.id && styles.durationOn]}
              onPress={() => setDuration(d.id)}
              accessibilityRole="radio"
              accessibilityState={{ selected: duration === d.id }}
            >
              <Text style={styles.durationText}>{d.label}</Text>
            </Pressable>
          ))}
        </View>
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

        <Text style={styles.sectionTitle}>Launch day</Text>
        <Pressable style={styles.secondaryWide} onPress={confirmLaunchPush}>
          <Text style={styles.secondaryText}>Send “Pro is here” notification</Text>
        </Pressable>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

function grantStatus(g: ProGrant): string {
  const length = g.duration === 'forever' ? 'forever' : g.duration === 'year' ? '1 year' : '1 month';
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
  duration: { flex: 1, backgroundColor: '#2c2c2e', borderRadius: 10, paddingVertical: 10, alignItems: 'center', borderWidth: 2, borderColor: 'transparent' },
  durationOn: { borderColor: '#FF453A' },
  durationText: { color: '#fff', fontSize: 14, fontWeight: '700' },
  primary: { backgroundColor: '#FF453A', borderRadius: 12, paddingVertical: 14, alignItems: 'center' },
  primaryText: { color: '#fff', fontSize: 16, fontWeight: '800' },
  disabled: { opacity: 0.4 },
  message: { color: '#fff', fontSize: 14, marginTop: 10, lineHeight: 20 },
  sectionTitle: { color: '#fff', fontSize: 19, fontWeight: '800', marginTop: 24, marginBottom: 6 },
  secondaryWide: { backgroundColor: '#2c2c2e', borderRadius: 12, paddingVertical: 14, alignItems: 'center' },
  secondaryText: { color: '#fff', fontSize: 15, fontWeight: '700' },
  spinner: { marginTop: 16 },
  none: { color: 'rgba(255,255,255,0.5)', fontSize: 13 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: '#1c1c1e' },
  rowText: { flex: 1 },
  rowTitle: { color: '#fff', fontSize: 14, fontWeight: '700' },
  rowMeta: { color: 'rgba(255,255,255,0.55)', fontSize: 12, marginTop: 2 },
  remove: { paddingHorizontal: 10, paddingVertical: 6, borderRadius: 10, borderWidth: 1, borderColor: '#ff453a' },
  removeText: { color: '#ff453a', fontSize: 13, fontWeight: '700' },
});
