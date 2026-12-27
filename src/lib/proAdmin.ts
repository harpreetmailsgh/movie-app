import { getSupabase } from './supabase';

/**
 * Admin-only calls to the `pro` server function (it checks the admin
 * account again on every call, so a changed app can't use them).
 */
export type ProGrant = {
  id: string;
  email: string;
  user_id: string | null;
  duration: 'month' | 'year' | 'forever';
  granted_at: string;
  applied_at: string | null;
  ends_at: string | null;
  revoked_at: string | null;
};

export type FoundUser = { user_id: string; email: string | null; name: string; created_at: string };

const ERRORS: Record<string, string> = {
  not_admin: 'Only the admin account can give Pro.',
  bad_email: 'That doesn’t look like an email address.',
  bad_duration: 'Pick how long first.',
  no_user: 'That account no longer exists.',
  already_sent: 'The launch notification was already sent.',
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
export const searchUsers = (query: string) => call<{ users: FoundUser[] }>({ action: 'admin_search', query });
export const grantPro = (target: { email?: string; userId?: string }, duration: ProGrant['duration']) =>
  call<{ applied: boolean; revenueCat?: boolean; endsAt?: string | null }>({ action: 'admin_grant', ...target, duration });
export const revokeGrant = (grantId: string) => call<object>({ action: 'admin_revoke', grantId });
export const sendLaunchPush = () => call<{ devices: number; sent: number }>({ action: 'admin_launch_push' });
