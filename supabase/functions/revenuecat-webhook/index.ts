// Supabase Edge Function: revenuecat-webhook
//
// RevenueCat calls this on every purchase event (first purchase, renewal,
// cancellation, expiry, refund, transfer, …). It keeps pro_users in step
// so the server knows who is Pro (30 AI scans a month instead of 7,
// 10-minute videos, no watchlist limit, scans first in the queue).
//
// The app logs in to RevenueCat with the Supabase user id, so the event's
// app_user_id is that id. For each account the event names, the function
// reads the customer back from RevenueCat (GET /v1/subscribers/{id}) and
// writes what the "pro" entitlement says now, so the order events arrive
// in never matters. Without REVENUECAT_SECRET_KEY it falls back to the
// event's own expiration date.
//
// Setup (RevenueCat → Integrations → Webhooks):
//   URL:                  https://auizpgdhwelyhlrundbc.supabase.co/functions/v1/revenuecat-webhook
//   Authorization header: the same long random value as the secret below
// Secrets: REVENUECAT_WEBHOOK_AUTH (that value), REVENUECAT_SECRET_KEY,
// optional REVENUECAT_ENTITLEMENT (default "pro").
// Deploy: supabase functions deploy revenuecat-webhook --no-verify-jwt
// (RevenueCat sends its own header, not a Supabase sign-in).

// @ts-ignore - Deno-only specifier; the app's tsc cannot resolve `npm:` imports.
// eslint-disable-next-line import/no-unresolved -- Deno resolves `npm:` at runtime.
import { createClient } from "npm:@supabase/supabase-js@2";

declare const Deno: {
  env: { get(key: string): string | undefined };
  serve(handler: (req: Request) => Promise<Response> | Response): void;
};

const RC_BASE = "https://api.revenuecat.com/v1";
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

/** Constant-time compare, so the header can't be guessed byte by byte. */
function sameSecret(a: string, b: string): boolean {
  if (!a || !b || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

type ProState = { isPro: boolean; source: "purchase" | "grant" | null; product: string | null; expiresAt: string | null };

async function stateFromRevenueCat(userId: string, rcKey: string, entitlement: string): Promise<ProState | null> {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10_000);
    const res = await fetch(`${RC_BASE}/subscribers/${encodeURIComponent(userId)}`, {
      headers: { Authorization: `Bearer ${rcKey}` },
      signal: controller.signal,
    }).finally(() => clearTimeout(timer));
    if (!res.ok) return null;
    const d = await res.json();
    const ent = d?.subscriber?.entitlements?.[entitlement];
    if (!ent) return { isPro: false, source: null, product: null, expiresAt: null };
    const expires: string | null = ent.expires_date ?? null;
    const active = expires === null || new Date(expires).getTime() > Date.now();
    const product: string | null = ent.product_identifier ?? null;
    const store = product ? d?.subscriber?.subscriptions?.[product]?.store : null;
    const promotional = store === "promotional" || (product ?? "").startsWith("rc_promo");
    return {
      isPro: active,
      source: active ? (promotional ? "grant" : "purchase") : null,
      product: active ? product : null,
      expiresAt: active ? expires : null,
    };
  } catch {
    return null;
  }
}

function stateFromEvent(ev: Record<string, unknown>): ProState {
  const type = String(ev.type ?? "");
  const exp = typeof ev.expiration_at_ms === "number" ? ev.expiration_at_ms : null;
  const active = type !== "EXPIRATION" && exp !== null && exp > Date.now();
  return {
    isPro: active,
    source: active ? (ev.store === "PROMOTIONAL" ? "grant" : "purchase") : null,
    product: active && typeof ev.product_id === "string" ? ev.product_id : null,
    expiresAt: active && exp !== null ? new Date(exp).toISOString() : null,
  };
}

Deno.serve(async (req: Request): Promise<Response> => {
  try {
    const expected = Deno.env.get("REVENUECAT_WEBHOOK_AUTH") ?? "";
    const got = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "").trim();
    if (!sameSecret(got, expected.replace(/^Bearer\s+/i, "").trim())) return json({ ok: false }, 401);

    const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
    const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
    const rcKey = Deno.env.get("REVENUECAT_SECRET_KEY") ?? "";
    const entitlement = Deno.env.get("REVENUECAT_ENTITLEMENT") || "pro";
    const sb = createClient(supabaseUrl, serviceKey, { auth: { persistSession: false } });

    const body = await req.json();
    const ev = (body?.event ?? {}) as Record<string, unknown>;
    // Every account the event names: the buyer, its aliases, and both
    // sides of a transfer (Restore purchases on another account).
    const ids = new Set<string>();
    for (const v of [ev.app_user_id, ev.original_app_user_id]) if (typeof v === "string") ids.add(v);
    for (const key of ["aliases", "transferred_from", "transferred_to"]) {
      const list = ev[key];
      if (Array.isArray(list)) for (const v of list) if (typeof v === "string") ids.add(v);
    }

    let updated = 0;
    for (const id of ids) {
      // RevenueCat's own anonymous ids ($RCAnonymousID:…) aren't accounts.
      if (!UUID_RE.test(id)) continue;
      const { data: user } = await sb.auth.admin.getUserById(id);
      if (!user?.user) continue;
      const state = (rcKey ? await stateFromRevenueCat(id, rcKey, entitlement) : null) ?? stateFromEvent(ev);
      const { error } = await sb.from("pro_users").upsert({
        user_id: id,
        is_pro: state.isPro,
        pro_source: state.source,
        pro_product: state.product,
        pro_expires_at: state.expiresAt,
        pro_updated_at: new Date().toISOString(),
      }, { onConflict: "user_id" });
      if (error) console.error(`revenuecat-webhook: upsert ${id} failed: ${error.message}`);
      else updated += 1;
    }
    return json({ ok: true, updated });
  } catch (e) {
    console.error(`revenuecat-webhook: ${e instanceof Error ? e.message : e}`);
    // 500 makes RevenueCat retry later.
    return json({ ok: false }, 500);
  }
});
