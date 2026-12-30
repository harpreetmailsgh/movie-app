import { getSupabase } from './supabase';

/**
 * Admin-only calls to the `pro` server function (it checks the admin
 * account again on every call, so a changed app can't use them).
 */
export type ProGrant = {
  id: string;
  email: string;
  user_id: string | null;
  /** "1".."12" (months) or "forever"; older grants say "month" (1) or "year" (12). */
  duration: string;
  granted_at: string;
  applied_at: string | null;
  ends_at: string | null;
  revoked_at: string | null;
};

const ERRORS: Record<string, string> = {
  not_admin: 'Only the admin account can give Pro.',
  bad_email: 'That doesn’t look like an email address.',
  bad_duration: 'Pick how long first.',
  no_user: 'That account no longer exists.',
};

async function call<T>(body: Record<string, unknown>): Promise<{ ok: true; data: T } | { ok: false; message: string }> {
  try {
    const sb = getSupabase();
    if (!sb) return { ok: false, message: 'Not connected.' };
    const { data, error } = await sb.functions.invoke('pro', { body });
    const d = (data ?? {}) as { ok?: boolean; error?: string } & T;
    if (error || !d.ok) return { ok: false, message: ERRORS[d.error ?? ''] ?? 'That didn’t work. Please try again.' };
    return { ok: true, data: d };
  } catch {
    return { ok: false, message: 'That didn’t work. Check your connection and try again.' };
  }
}

export const listGrants = () => call<{ grants: ProGrant[] }>({ action: 'admin_list' });
/** What the server is sent for a length: 1 and 12 months keep their older names, so builds before the dropdown still read them. */
export function durationFor(length: GrantLength): string {
  if (length === 'forever') return 'forever';
  return length === 1 ? 'month' : length === 12 ? 'year' : String(length);
}

/** "3 months", "1 year", "forever" for a saved grant. */
export function grantLengthLabel(duration: string): string {
  if (duration === 'forever') return 'forever';
  if (duration === 'year') return '1 year';
  const n = duration === 'month' ? 1 : Number(duration);
  return n === 1 ? '1 month' : `${n} months`;
}

/** Months from 1 to 12, or forever. */
export type GrantLength = number | 'forever';

export const grantPro = (email: string, length: GrantLength) =>
  call<{ applied: boolean; revenueCat?: boolean; endsAt?: string | null; notified?: boolean }>({ action: 'admin_grant', email, duration: durationFor(length) });
export const revokeGrant = (grantId: string) => call<object>({ action: 'admin_revoke', grantId });
